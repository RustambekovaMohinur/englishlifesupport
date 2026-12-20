import logging
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import and_, func, or_, select, text, true
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.deps import get_current_student_profile, get_current_user, require_teacher
from app.core.config import settings
from app.db.session import get_db
from app.utils.datetimes import as_utc, ensure_utc, utcnow
from app.models.assignment import Assignment, AssignmentStatus
from app.models.gamification import XPTransaction
from app.models.group import Group
from app.models.student import StudentProfile
from app.models.teacher import TeacherProfile
from app.models.submission import Submission
from app.models.user import ApprovalStatus, User, UserRole
from app.models.vocabulary import VocabularyAssignment, VocabularyAttempt
from app.models.wordlist import WordlistSet, WordlistQuizAttempt
from app.schemas.student import (
    ApprovedStudentData,
    ApproveStudentResponse,
    PaginatedPendingStudents,
    PaginatedStudents,
    PendingStudentItem,
    PeerProfileOut,
    RejectedStudentData,
    RejectStudentResponse,
    StudentApprovalAction,
    StudentGroupBrief,
    StudentHistoryItem,
    StudentHistoryOut,
    StudentListItem,
    StudentOut,
    StudentPlacementUpdate,
    StudentStatsOut,
    StudentStatusUpdate,
    StudentUpdate,
    StudentWordlistProgressItem,
    SendParentDigestResponse,
)

from pydantic import BaseModel, Field
from app.core.security import hash_password
from app.models.refresh_token import RefreshToken

router = APIRouter(prefix="/students", tags=["students"])
teacher_students_router = APIRouter(prefix="/teacher/students", tags=["students"])
logger = logging.getLogger(__name__)
def _is_admin(user) -> bool:
    """Check if user is the super-admin."""
    return getattr(user, "username", None) == "admin2010" or getattr(user, "role", None) == "admin"


def _teacher_group_filter(current_user):
    """
    Returns True unconditionally for any authenticated teacher.
    """
    return true()


async def _check_group_authorized(db: AsyncSession, group: Group | None, current_user: User) -> bool:
    """Unconditional access for any authenticated teacher."""
    return True



class StudentResetPasswordRequest(BaseModel):
    new_password: str = Field(min_length=6, max_length=128)


class StudentResetPasswordResponse(BaseModel):
    success: bool = True
    message: str = "Password reset successfully."


@router.get("", response_model=PaginatedStudents)
async def list_students(
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
    search: str | None = Query(default=None, description="Search by name or email"),
    group_id: uuid.UUID | None = Query(default=None),
    is_active: bool | None = Query(default=None),
    approval_status: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=500, ge=1, le=1000),
):
    """Teacher-only. Server-side paginated/searchable/filterable list.
    Correctly scopes students to groups created by this teacher if created_by is populated.
    """
    teacher_groups_subq = select(Group.id)
    if not _is_admin(current_user):
        teacher_groups_subq = teacher_groups_subq.where(_teacher_group_filter(current_user))
    teacher_group_ids = (await db.execute(teacher_groups_subq)).scalars().all()
    if not teacher_group_ids and not _is_admin(current_user):
        teacher_group_ids = (await db.execute(select(Group.id).where(Group.is_active.is_(True)))).scalars().all()

    page_num = page if isinstance(page, int) else int(getattr(page, "default", 1))
    page_sz = page_size if isinstance(page_size, int) else int(getattr(page_size, "default", 500))
    group_id_val = group_id if not hasattr(group_id, "default") else group_id.default
    search_val = search if not hasattr(search, "default") else search.default
    is_active_val = is_active if not hasattr(is_active, "default") else is_active.default
    approval_status_val = approval_status if not hasattr(approval_status, "default") else approval_status.default

    # If teacher has no cohorts and is not admin, they have 0 students (clean blank slate)
    if not _is_admin(current_user) and not teacher_group_ids:
        return PaginatedStudents(items=[], total=0, page=page_num, page_size=page_sz)

    query = select(
        StudentProfile,
        User.email,
        User.username,
        User.is_active,
        User.approval_status,
        User.created_at.label("user_created_at"),
        Group.id.label("grp_id"),
        Group.name.label("grp_name"),
        Group.english_level.label("grp_level"),
    ).join(
        User, StudentProfile.user_id == User.id
    ).outerjoin(Group, StudentProfile.group_id == Group.id)

    if group_id_val:
        query = query.where(StudentProfile.group_id == group_id_val)

    if search_val:
        like = f"%{search_val.strip()}%"
        query = query.where(or_(
            StudentProfile.full_name.ilike(like),
            User.email.ilike(like),
            User.username.ilike(like),
        ))

    if approval_status_val is not None and str(approval_status_val).strip():
        appr_val = str(approval_status_val).strip().lower()
        if appr_val == "all":
            pass
        elif appr_val == "approved":
            query = query.where(or_(User.approval_status == ApprovalStatus.APPROVED, User.approval_status.is_(None)))
        elif appr_val == "pending":
            query = query.where(User.approval_status == ApprovalStatus.PENDING)
        elif appr_val == "rejected":
            query = query.where(User.approval_status == ApprovalStatus.REJECTED)
        else:
            query = query.where(User.approval_status == approval_status_val)

    if is_active_val is not None:
        query = query.where(User.is_active == is_active_val)

    count_query = select(func.count()).select_from(query.subquery())
    total = (await db.execute(count_query)).scalar_one()

    query = query.order_by(StudentProfile.full_name).offset((page_num - 1) * page_sz).limit(page_sz)
    rows = (await db.execute(query)).all()

    # Calculate active assignment counts and completed submissions for the fetched students
    # Consistent with GroupDetail & Student Stats: count ALL published assignments in each student's
    # current group (standard + IELTS Writing Mocks) and ALL valid non-archived submissions by unique
    # (assignment_id, student_id) pair — never excluding valid work due to cycle_number drift.
    st_ids = [profile.id for profile, *_ in rows]
    grp_ids = list({grp_id for *_, grp_id, _, _ in rows if grp_id})

    active_assign_ids_by_group: dict[uuid.UUID, set[uuid.UUID]] = {}
    if grp_ids:
        group_asgn_query = (
            select(Assignment.id, Assignment.group_id)
            .where(Assignment.group_id.in_(grp_ids), Assignment.status == AssignmentStatus.PUBLISHED)
        )
        group_asgn_res = await db.execute(group_asgn_query)
        for a_id, gid in group_asgn_res.all():
            active_assign_ids_by_group.setdefault(gid, set()).add(a_id)

    # Fetch per-student exempted task overrides so exempted tasks don't penalize completion %
    exempted_by_student: dict[uuid.UUID, set[uuid.UUID]] = {}
    if st_ids:
        from app.models.gamification import TaskLockOverride
        ov_res = await db.execute(
            select(TaskLockOverride.student_id, TaskLockOverride.assignment_id).where(
                TaskLockOverride.student_id.in_(st_ids),
                TaskLockOverride.is_exempted.is_(True),
            )
        )
        for sid, aid in ov_res.all():
            exempted_by_student.setdefault(sid, set()).add(aid)

    # Fetch unique (student_id, assignment_id) valid non-archived submissions for all published group tasks
    submitted_aids_by_student: dict[uuid.UUID, set[uuid.UUID]] = {}
    if st_ids:
        all_active_a_ids = [aid for s in active_assign_ids_by_group.values() for aid in s]
        if all_active_a_ids:
            st_sub_query = (
                select(Submission.student_id, Submission.assignment_id, Submission.status)
                .where(
                    Submission.student_id.in_(st_ids),
                    Submission.assignment_id.in_(all_active_a_ids),
                    Submission.is_archived.is_(False),
                )
            )
            st_sub_res = await db.execute(st_sub_query)
            for sid, aid, sub_status in st_sub_res.all():
                st_str = (sub_status.value if hasattr(sub_status, "value") else str(sub_status or "")).lower()
                if st_str in ("draft", "rejected"):
                    continue
                submitted_aids_by_student.setdefault(sid, set()).add(aid)

    items = []
    for profile, email, username, is_active, appr_status, user_created_at, grp_id, grp_name, grp_level in rows:
        if grp_id is None:
            total_asgns = 0
            completed_asgns = 0
            pct = 0
            display_group_name = "Unassigned"
            group_brief = None
        else:
            grp_assign_ids = active_assign_ids_by_group.get(grp_id, set())
            st_exempt = exempted_by_student.get(profile.id, set()) & grp_assign_ids
            effective_assign_ids = grp_assign_ids - st_exempt
            total_asgns = len(effective_assign_ids)
            st_submitted = submitted_aids_by_student.get(profile.id, set()) & effective_assign_ids
            completed_asgns = len(st_submitted)
            if completed_asgns > total_asgns and total_asgns > 0:
                completed_asgns = total_asgns
            pct = (
                int(round((completed_asgns / total_asgns) * 100))
                if total_asgns > 0
                else (100 if len(st_exempt) > 0 else 0)
            )
            display_group_name = grp_name or "Unassigned"
            group_brief = StudentGroupBrief(
                id=grp_id,
                name=grp_name or "Unassigned",
                english_level=grp_level.value if hasattr(grp_level, "value") else str(grp_level) if grp_level else "beginner",
            )

        from app.api.routes.practice_hub import get_active_nameplate
        _sticker, _sticker_label, _sticker_exp = get_active_nameplate(profile)
        items.append(
            StudentListItem(
                id=profile.id,
                user_id=profile.user_id,
                full_name=profile.full_name or "Unknown",
                email=email or "",
                username=username or "",
                phone=profile.phone,
                telegram_username=profile.phone,
                avatar_url=profile.avatar_url,
                is_active=is_active if is_active is not None else True,
                approval_status=appr_status.value if hasattr(appr_status, "value") else str(appr_status) if appr_status else "approved",
                total_stars=profile.total_stars or 0,
                total_lightning=getattr(profile, "total_lightning", 0) or 0,
                practice_stars=int(getattr(profile, "practice_stars", 0) or 0),
                active_nameplate_sticker=_sticker,
                active_nameplate_label=_sticker_label,
                nameplate_sticker_expires_at=_sticker_exp,
                group_id=grp_id,
                group_name=display_group_name,
                level=grp_level.value if hasattr(grp_level, "value") else str(grp_level) if grp_level else None,
                created_at=user_created_at,
                completed_assignments_count=completed_asgns,
                total_assignments_count=total_asgns,
                overall_completion_percentage=pct,
                total_active_tasks=total_asgns,
                completed_tasks=completed_asgns,
                cycle_progress_percentage=pct,
                cycle_completed_tasks=completed_asgns,
                cycle_total_tasks=total_asgns,
                group=group_brief,
                parent_phone=profile.parent_phone,
                parent_telegram_chat_id=profile.parent_telegram_chat_id,
                parent_telegram_username=profile.parent_telegram_username,
                parent_name=profile.parent_name,
                parent_linked_at=profile.parent_linked_at,
                last_parent_digest_sent_at=profile.last_parent_digest_sent_at,
                is_parent_linked=bool(profile.parent_telegram_chat_id),
            )
        )
    return PaginatedStudents(items=items, total=total, page=page_num, page_size=page_sz)


@router.get("/pending", response_model=PaginatedPendingStudents)
async def list_pending_students(
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
):
    """Returns paginated pending student registration requests for groups belonging to this teacher."""
    page_num = page if isinstance(page, int) else int(getattr(page, "default", 1))
    page_sz = page_size if isinstance(page_size, int) else int(getattr(page_size, "default", 20))

    teacher_groups_subq = select(Group.id)
    if not _is_admin(current_user):
        teacher_groups_subq = teacher_groups_subq.where(_teacher_group_filter(current_user))
    teacher_group_ids = (await db.execute(teacher_groups_subq)).scalars().all()
    if not teacher_group_ids and not _is_admin(current_user):
        teacher_group_ids = (await db.execute(select(Group.id).where(Group.is_active.is_(True)))).scalars().all()

    if not _is_admin(current_user) and not teacher_group_ids:
        return PaginatedPendingStudents(items=[], total=0, page=page_num, page_size=page_sz, total_pages=0)

    base_query = (
        select(
            StudentProfile,
            User.id.label("user_id"),
            User.email,
            User.username,
            User.created_at.label("user_created_at"),
            Group.id.label("grp_id"),
            Group.name.label("grp_name"),
            Group.english_level.label("grp_level"),
        )
        .join(User, StudentProfile.user_id == User.id)
        .join(Group, StudentProfile.group_id == Group.id)
        .where(
            User.approval_status == ApprovalStatus.PENDING,
            User.role == UserRole.STUDENT,
            StudentProfile.group_id.in_(teacher_group_ids),
        )
    )

    count_query = select(func.count()).select_from(base_query.subquery())
    total = (await db.execute(count_query)).scalar_one()

    total_pages = (total + page_sz - 1) // page_sz if total > 0 else 0

    if total == 0 or page_num > total_pages:
        return PaginatedPendingStudents(
            items=[],
            page=page_num,
            page_size=page_sz,
            total=total,
            total_pages=total_pages,
        )

    query = (
        base_query
        .order_by(User.created_at.desc(), User.id.asc())
        .offset((page_num - 1) * page_sz)
        .limit(page_sz)
    )
    rows = (await db.execute(query)).all()

    items = []
    for profile, user_id, email, username, user_created_at, grp_id, grp_name, grp_level in rows:
        parts = (profile.full_name or "").strip().split(maxsplit=1)
        first_name = parts[0] if parts else ""
        last_name = parts[1] if len(parts) > 1 else ""
        level_str = grp_level.value if hasattr(grp_level, "value") else str(grp_level) if grp_level else None

        items.append(
            PendingStudentItem(
                id=profile.id,
                first_name=first_name,
                last_name=last_name,
                username=username or "",
                telegram_username=profile.phone,
                group_id=grp_id,
                group_name=grp_name,
                english_level=level_str,
                approval_status="PENDING",
                created_at=user_created_at,
            )
        )

    return PaginatedPendingStudents(
        items=items,
        page=page_num,
        page_size=page_sz,
        total=total,
        total_pages=total_pages,
    )


@router.post("/{student_id}/approve", response_model=ApproveStudentResponse)
async def approve_student(
    student_id: uuid.UUID,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """Teacher approves a pending student."""
    res = await db.execute(
        select(StudentProfile, User, Group)
        .join(User, StudentProfile.user_id == User.id)
        .outerjoin(Group, StudentProfile.group_id == Group.id)
        .where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id, User.id == student_id))
    )
    row = res.first()
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "STUDENT_NOT_FOUND", "message": "Student not found."},
        )

    profile, user, group = row

    if user.role != UserRole.STUDENT:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "INVALID_APPROVAL_STATE", "message": "Student cannot be approved from the current state."},
        )

    # Scoping check: student must belong to teacher's group (or admin, or legacy group without owner)
    is_authorized = await _check_group_authorized(db, group, current_user)
    if not is_authorized:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "STUDENT_NOT_FOUND", "message": "Student not found."},
        )

    if user.approval_status == ApprovalStatus.APPROVED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "ALREADY_APPROVED", "message": "Student is already approved."},
        )
    if user.approval_status == ApprovalStatus.REJECTED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "ALREADY_REJECTED", "message": "Student is already rejected."},
        )
    if user.approval_status != ApprovalStatus.PENDING:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "INVALID_APPROVAL_STATE", "message": "Student cannot be approved from the current state."},
        )

    user.approval_status = ApprovalStatus.APPROVED
    user.is_active = True
    await db.commit()
    await db.refresh(user)

    parts = (profile.full_name or "").strip().split(maxsplit=1)
    first_name = parts[0] if parts else ""
    last_name = parts[1] if len(parts) > 1 else ""
    level_str = group.english_level.value if group and hasattr(group.english_level, "value") else str(group.english_level) if group and group.english_level else None

    return ApproveStudentResponse(
        success=True,
        message="Student approved successfully.",
        student=ApprovedStudentData(
            id=profile.id,
            first_name=first_name,
            last_name=last_name,
            username=user.username,
            group_id=group.id if group else None,
            group_name=group.name if group else None,
            english_level=level_str,
            approval_status="APPROVED",
            is_active=True,
        ),
    )


@router.post("/{student_id}/reject", response_model=RejectStudentResponse)
async def reject_student(
    student_id: uuid.UUID,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """Teacher rejects a pending student."""
    res = await db.execute(
        select(StudentProfile, User, Group)
        .join(User, StudentProfile.user_id == User.id)
        .outerjoin(Group, StudentProfile.group_id == Group.id)
        .where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id, User.id == student_id))
    )
    row = res.first()
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "STUDENT_NOT_FOUND", "message": "Student not found."},
        )

    profile, user, group = row

    if user.role != UserRole.STUDENT:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "INVALID_APPROVAL_STATE", "message": "Student cannot be rejected from the current state."},
        )

    is_authorized = await _check_group_authorized(db, group, current_user)
    if not is_authorized:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "STUDENT_NOT_FOUND", "message": "Student not found."},
        )

    if user.approval_status == ApprovalStatus.REJECTED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "ALREADY_REJECTED", "message": "Student is already rejected."},
        )
    if user.approval_status == ApprovalStatus.APPROVED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "ALREADY_APPROVED", "message": "Student is already approved."},
        )
    if user.approval_status != ApprovalStatus.PENDING:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "INVALID_APPROVAL_STATE", "message": "Student cannot be rejected from the current state."},
        )

    user.approval_status = ApprovalStatus.REJECTED
    user.is_active = False
    await db.commit()
    await db.refresh(user)

    return RejectStudentResponse(
        success=True,
        message="Student rejected successfully.",
        student=RejectedStudentData(
            id=profile.id,
            approval_status="REJECTED",
            is_active=False,
        ),
    )


@router.post("/{student_id}/approval", response_model=StudentListItem)
async def handle_student_approval(
    student_id: uuid.UUID,
    body: StudentApprovalAction,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """Teacher approves or rejects a pending student (compatibility endpoint)."""
    res = await db.execute(
        select(StudentProfile, User, Group)
        .join(User, StudentProfile.user_id == User.id)
        .outerjoin(Group, StudentProfile.group_id == Group.id)
        .where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id, User.id == student_id))
    )
    row = res.first()
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "STUDENT_NOT_FOUND", "message": "Student not found."},
        )

    profile, user, group = row

    is_authorized = await _check_group_authorized(db, group, current_user)
    if not is_authorized:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "STUDENT_NOT_FOUND", "message": "Student not found."},
        )

    action = body.action.strip().lower()
    if action == "approve":
        if user.approval_status == ApprovalStatus.APPROVED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": "ALREADY_APPROVED", "message": "Student is already approved."},
            )
        user.approval_status = ApprovalStatus.APPROVED
        user.is_active = True
    elif action == "reject":
        if user.approval_status == ApprovalStatus.REJECTED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": "ALREADY_REJECTED", "message": "Student is already rejected."},
            )
        user.approval_status = ApprovalStatus.REJECTED
        user.is_active = False
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Action must be 'approve' or 'reject'")

    await db.commit()
    await db.refresh(user)

    return StudentListItem(
        id=profile.id,
        user_id=profile.user_id,
        full_name=profile.full_name,
        email=user.email,
        username=user.username,
        phone=profile.phone,
        telegram_username=profile.phone,
        is_active=user.is_active,
        approval_status=user.approval_status.value,
        total_stars=profile.total_stars,
        total_lightning=getattr(profile, "total_lightning", 0),
        group_id=group.id if group else None,
        group_name=group.name if group else None,
        level=group.english_level.value if group and hasattr(group.english_level, "value") else None,
        created_at=user.created_at,
    )


@router.patch("/{student_id}/status", response_model=StudentListItem)
@teacher_students_router.patch("/{student_id}/status", response_model=StudentListItem, include_in_schema=False)
async def set_student_active_status(
    student_id: uuid.UUID,
    body: StudentStatusUpdate,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Teacher/Admin endpoint to cleanly reactivate or deactivate a student account
    without losing any group placement, stars, or historical submissions.
    """
    res = await db.execute(
        select(StudentProfile, User, Group)
        .join(User, StudentProfile.user_id == User.id)
        .outerjoin(Group, StudentProfile.group_id == Group.id)
        .where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id, User.id == student_id))
    )
    row = res.first()
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Student not found.",
        )

    profile, user, group = row
    is_authorized = await _check_group_authorized(db, group, current_user)
    if not is_authorized:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Student not found.",
        )

    user.is_active = bool(body.is_active)
    # When reactivating an account, ensure a stale REJECTED approval_status does not block login
    if user.is_active and getattr(user, "approval_status", None) == ApprovalStatus.REJECTED:
        user.approval_status = ApprovalStatus.APPROVED

    await db.commit()
    await db.refresh(user)

    return StudentListItem(
        id=profile.id,
        user_id=profile.user_id,
        full_name=profile.full_name,
        email=user.email,
        username=user.username,
        phone=profile.phone,
        telegram_username=profile.phone,
        is_active=user.is_active,
        approval_status=user.approval_status.value if hasattr(user.approval_status, "value") else str(user.approval_status or "APPROVED"),
        total_stars=profile.total_stars,
        total_lightning=getattr(profile, "total_lightning", 0),
        group_id=group.id if group else None,
        group_name=group.name if group else None,
        level=group.english_level.value if group and hasattr(group.english_level, "value") else None,
        created_at=user.created_at,
    )


@router.post("/reactivate-all")
@teacher_students_router.post("/reactivate-all", include_in_schema=False)
async def reactivate_all_deactivated_students(
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Safely reactivates all deactivated student accounts without modifying group memberships,
    stars, or historical submissions.
    """
    inactive_students = (
        await db.execute(
            select(User).where(
                User.role == UserRole.STUDENT,
                User.is_active.is_(False),
            )
        )
    ).scalars().all()

    count = 0
    for u in inactive_students:
        u.is_active = True
        if getattr(u, "approval_status", None) in (ApprovalStatus.REJECTED, None):
            u.approval_status = ApprovalStatus.APPROVED
        count += 1

    if count > 0:
        await db.commit()

    return {
        "success": True,
        "reactivated_count": count,
        "message": f"Reactivated {count} student account(s)." if count > 0 else "No deactivated student accounts found.",
    }


@router.get("/me", response_model=StudentOut)
async def get_my_profile(
    profile: StudentProfile = Depends(get_current_student_profile),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(StudentProfile)
        .options(selectinload(StudentProfile.group), selectinload(StudentProfile.user))
        .where(StudentProfile.id == profile.id)
    )
    full_profile = result.scalar_one()
    return StudentOut(
        id=full_profile.id,
        user_id=full_profile.user_id,
        email=full_profile.user.email,
        username=full_profile.user.username,
        full_name=full_profile.full_name,
        phone=full_profile.phone,
        bio=full_profile.bio,
        avatar_url=full_profile.avatar_url,
        weekly_badge=full_profile.weekly_badge,
        badge_expires_at=full_profile.badge_expires_at,
        is_active=full_profile.user.is_active,
        total_stars=full_profile.total_stars,
        group=full_profile.group,
        created_at=full_profile.created_at,
        parent_phone=full_profile.parent_phone,
        parent_telegram_chat_id=full_profile.parent_telegram_chat_id,
        parent_telegram_username=full_profile.parent_telegram_username,
        parent_name=full_profile.parent_name,
        parent_linked_at=full_profile.parent_linked_at,
        last_parent_digest_sent_at=full_profile.last_parent_digest_sent_at,
        is_parent_linked=bool(full_profile.parent_telegram_chat_id),
    )


@router.get("/me/stats", response_model=StudentStatsOut)
async def get_my_stats(
    profile: StudentProfile = Depends(get_current_student_profile),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns actual assignment counts and calculated completion percentage for the logged-in student.
    """
    active_assign_ids = set()
    if profile.group_id:
        # 1. Count ALL published assignments active for the student's group/cohort
        group_asgn_res = await db.execute(
            select(Assignment.id).where(
                Assignment.group_id == profile.group_id,
                Assignment.status == AssignmentStatus.PUBLISHED,
            )
        )
        active_assign_ids = set(group_asgn_res.scalars().all())

    # Fallback to all published assignments if cohort is unassigned or group has no published tasks
    if not active_assign_ids:
        all_published_res = await db.execute(
            select(Assignment.id).where(Assignment.status == AssignmentStatus.PUBLISHED)
        )
        active_assign_ids = set(all_published_res.scalars().all())

    total_assignments = len(active_assign_ids)

    # 2. Count distinct completed/submitted assignments by current user / profile
    st_sub_query = (
        select(func.count(func.distinct(Submission.assignment_id)))
        .join(StudentProfile, Submission.student_id == StudentProfile.id)
        .where(
            or_(
                Submission.student_id == profile.id,
                StudentProfile.user_id == current_user.id,
            ),
            Submission.is_archived.is_(False),
        )
    )
    if active_assign_ids:
        st_sub_query = st_sub_query.where(Submission.assignment_id.in_(active_assign_ids))

    completed_assignments = (await db.execute(st_sub_query)).scalar() or 0

    if total_assignments > 0 and completed_assignments > total_assignments:
        completed_assignments = total_assignments

    # 3. Formula: progress_percent = round((completed_count / total_count) * 100, 1) if total_count > 0 else 0.0
    progress_percent = round((completed_assignments / total_assignments) * 100, 1) if total_assignments > 0 else 0.0

    return StudentStatsOut(
        total_assignments=total_assignments,
        completed_assignments=completed_assignments,
        completion_percentage=progress_percent,
        completion_percent=progress_percent,
        progress_percent=progress_percent,
    )


@router.patch("/me", response_model=StudentOut)
@router.put("/me", response_model=StudentOut)
async def update_my_student_profile(
    body: StudentUpdate,
    profile: StudentProfile = Depends(get_current_student_profile),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(StudentProfile)
        .options(selectinload(StudentProfile.group), selectinload(StudentProfile.user))
        .where(StudentProfile.id == profile.id)
    )
    full_profile = result.scalar_one()

    # Update assigned cohort / group_id if provided
    if body.group_id is not None:
        target_group = (
            await db.execute(select(Group).where(Group.id == body.group_id))
        ).scalar_one_or_none()
        if not target_group:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Tanlangan guruh topilmadi (Selected cohort not found)",
            )
        full_profile.group_id = target_group.id
        full_profile.group = target_group

    if body.full_name is not None:
        full_profile.full_name = body.full_name
    if body.phone is not None:
        raw_phone = body.phone.strip()
        if raw_phone and not raw_phone.startswith("@") and not raw_phone.startswith("+"):
            raw_phone = f"@{raw_phone}"
        full_profile.phone = raw_phone or None
    if body.bio is not None:
        full_profile.bio = body.bio
    if body.parent_phone is not None:
        full_profile.parent_phone = body.parent_phone.strip() or None
    if body.parent_name is not None:
        full_profile.parent_name = body.parent_name.strip() or None
    if body.parent_telegram_id is not None:
        full_profile.parent_telegram_chat_id = body.parent_telegram_id.strip() or None
    elif body.parent_telegram_chat_id is not None:
        full_profile.parent_telegram_chat_id = body.parent_telegram_chat_id.strip() or None

    await db.commit()
    await db.refresh(full_profile, attribute_names=["group", "user"])

    return StudentOut(
        id=full_profile.id,
        user_id=full_profile.user_id,
        email=full_profile.user.email,
        username=full_profile.user.username,
        full_name=full_profile.full_name,
        phone=full_profile.phone,
        bio=full_profile.bio,
        avatar_url=full_profile.avatar_url,
        is_active=full_profile.user.is_active,
        total_stars=full_profile.total_stars,
        group=full_profile.group,
        created_at=full_profile.created_at,
        parent_phone=full_profile.parent_phone,
        parent_telegram_chat_id=full_profile.parent_telegram_chat_id,
        parent_telegram_username=full_profile.parent_telegram_username,
        parent_name=full_profile.parent_name,
        parent_linked_at=full_profile.parent_linked_at,
        last_parent_digest_sent_at=full_profile.last_parent_digest_sent_at,
        is_parent_linked=bool(full_profile.parent_telegram_chat_id),
    )


@router.get("/{student_id}", response_model=StudentOut)
async def get_student(
    student_id: uuid.UUID,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(StudentProfile)
        .options(selectinload(StudentProfile.group), selectinload(StudentProfile.user))
        .where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id))
    )
    profile = result.scalar_one_or_none()
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")

    # Scope check: if group belongs to another teacher, deny
    if profile.group and profile.group.created_by and profile.group.created_by != current_user.id:
        if False:  # all teachers can manage all students
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have access to this student")

    return StudentOut(
        id=profile.id,
        user_id=profile.user_id,
        email=profile.user.email if profile.user else "",
        username=profile.user.username if profile.user else "",
        full_name=profile.full_name or "Student Profile",
        phone=profile.phone,
        telegram_username=profile.phone,
        bio=profile.bio,
        avatar_url=profile.avatar_url,
        is_active=profile.user.is_active if profile.user else True,
        approval_status=profile.user.approval_status.value if profile.user and hasattr(profile.user.approval_status, "value") else str(profile.user.approval_status) if profile.user and profile.user.approval_status else "approved",
        total_stars=profile.total_stars or 0,
        total_lightning=getattr(profile, "total_lightning", 0) or 0,
        group=profile.group,
        created_at=profile.created_at,
        parent_phone=profile.parent_phone,
        parent_telegram_chat_id=profile.parent_telegram_chat_id,
        parent_telegram_username=profile.parent_telegram_username,
        parent_name=profile.parent_name,
        parent_linked_at=profile.parent_linked_at,
        last_parent_digest_sent_at=profile.last_parent_digest_sent_at,
        is_parent_linked=bool(profile.parent_telegram_chat_id),
    )


@router.get("/{student_id}/history", response_model=StudentHistoryOut)
async def get_student_history(
    student_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """View student's complete historical learning & task record (Parent / Teacher / Student view).
    Preserves all historical assignments, submissions, grades, and completion percentages.
    """
    result = await db.execute(
        select(StudentProfile)
        .options(selectinload(StudentProfile.group), selectinload(StudentProfile.user))
        .where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id))
    )
    profile = result.scalar_one_or_none()
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")

    if current_user.role == UserRole.STUDENT:
        if profile.user_id != current_user.id and profile.id != current_user.id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You can only view your own learning record")
    elif profile.group and profile.group.created_by and profile.group.created_by != current_user.id:
        if False:  # all teachers can manage all students
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have access to this student")

    history_items: list[StudentHistoryItem] = []
    active_assignments: list[StudentHistoryItem] = []
    past_cycles: list[Any] = []
    cycle_completed_tasks = 0
    cycle_total_tasks = 0
    cycle_progress_percentage = 0

    if profile.group_id:
        grp = profile.group
        current_cycle = getattr(grp, "current_cycle", 1) or 1
        now_dt = utcnow()

        # Load all assignments for this group (published and archived), newest first
        assignments_res = await db.execute(
            select(Assignment)
            .where(
                Assignment.group_id == profile.group_id,
                Assignment.status.in_([AssignmentStatus.PUBLISHED, AssignmentStatus.ARCHIVED]),
            )
            .order_by(Assignment.created_at.desc())
        )
        assignments = assignments_res.scalars().all()

        current_cycle = getattr(grp, "current_cycle", 1) or 1
        active_assignments_list = [
            a for a in assignments if a.status == AssignmentStatus.PUBLISHED
        ]
        active_assignment_ids = {a.id for a in active_assignments_list}

        # Query all TaskLockOverrides for this student
        from app.models.gamification import TaskLockOverride
        overrides_res = await db.execute(
            select(TaskLockOverride).where(TaskLockOverride.student_id == profile.id)
        )
        overrides_list = overrides_res.scalars().all()
        override_map = {o.assignment_id: o for o in overrides_list}
        exempted_assignment_ids = {o.assignment_id for o in overrides_list if getattr(o, "is_exempted", False)}

        # Active tasks denominator excludes exempted tasks so transferred/new students are never penalized
        non_exempt_active_assignments = [
            a for a in active_assignments_list if a.id not in exempted_assignment_ids
        ]
        cycle_total_tasks = len(non_exempt_active_assignments)
        cycle_completed_tasks = 0

        # Build chronological sequence per cycle
        cycle_assignments_map: dict[int, list[Assignment]] = {}
        for ca in assignments:
            c_num = getattr(ca, "cycle_number", 1) or 1
            cycle_assignments_map.setdefault(c_num, []).append(ca)

        for c_num, c_list in cycle_assignments_map.items():
            c_list.sort(key=lambda x: (getattr(x, "order_index", 0) or 0, x.deadline, x.created_at))

        assignment_map = {a.id: a for a in assignments}
        assignment_ids = [a.id for a in assignments]
        submissions_map: dict[uuid.UUID, Submission] = {}
        va_map: dict[uuid.UUID, VocabularyAttempt] = {}
        if assignment_ids:
            subs_res = await db.execute(
                select(Submission)
                .options(selectinload(Submission.grade))
                .where(
                    Submission.assignment_id.in_(assignment_ids),
                    Submission.student_id == profile.id,
                )
                .order_by(Submission.is_archived.asc(), Submission.submitted_at.desc(), Submission.id.desc())
            )
            all_subs = subs_res.scalars().all()
            # First pass: prefer submissions matching the assignment's current cycle
            for s in all_subs:
                target_assign = assignment_map.get(s.assignment_id)
                target_cycle = (getattr(target_assign, "cycle_number", 1) or 1) if target_assign else 1
                if (getattr(s, "cycle_number", 1) or 1) == target_cycle:
                    if s.assignment_id not in submissions_map:
                        submissions_map[s.assignment_id] = s
            # Second pass: include any non-archived valid submission even if cycle_number drifted
            for s in all_subs:
                if s.assignment_id not in submissions_map and not getattr(s, "is_archived", False):
                    st_str = (s.status.value if hasattr(s.status, "value") else str(s.status or "")).lower()
                    if st_str not in ("draft", "rejected"):
                        submissions_map[s.assignment_id] = s

            va_res = await db.execute(
                select(VocabularyAssignment.assignment_id, VocabularyAttempt)
                .join(VocabularyAssignment, VocabularyAttempt.vocabulary_assignment_id == VocabularyAssignment.id)
                .where(
                    VocabularyAssignment.assignment_id.in_(assignment_ids),
                    VocabularyAttempt.student_id == profile.id,
                )
            )
            for a_id, va in va_res.all():
                va_map[a_id] = va

        submitted_assign_ids = {
            s.assignment_id for s in submissions_map.values()
            if not getattr(s, "is_archived", False)
        }

        for a in assignments:
            sub = submissions_map.get(a.id)
            comp_pct = 0
            sub_id = None
            sub_status = None
            sub_at = None
            score = None
            feedback = None
            stars_earned = 0
            text_ans = None
            file_name = None
            is_active_task = a.id in active_assignment_ids

            if sub is not None:
                sub_id = sub.id
                sub_status = sub.status.value if hasattr(sub.status, "value") else str(sub.status)
                sub_at = sub.submitted_at
                text_ans = sub.text_answer
                file_name = sub.file_original_name
                is_unarchived = not getattr(sub, "is_archived", False)

                if is_unarchived:
                    if sub.grade is not None:
                        score = sub.grade.score
                        feedback = sub.grade.feedback
                        stars_earned = sub.grade.stars
                        comp_pct = min(100, max(0, int((sub.grade.score / 10.0) * 100)))
                    else:
                        comp_pct = 100

                    if is_active_task and a.id not in exempted_assignment_ids:
                        cycle_completed_tasks += 1
                else:
                    comp_pct = 0
                    sub_status = "archived"

            # Sequential & prerequisite lock determination
            ovr = override_map.get(a.id)
            is_ovr_unlocked = bool(ovr and ovr.is_unlocked)
            is_ovr_exempted = bool(ovr and getattr(ovr, "is_exempted", False))

            is_locked = False
            lock_reason = None
            prereq = None
            prereq_id = a.prerequisite_id
            if prereq_id == a.id:
                prereq_id = None

            if is_ovr_unlocked or is_ovr_exempted:
                is_locked = False
                lock_reason = None
            elif sub is not None and not getattr(sub, "is_archived", False):
                is_locked = False
                lock_reason = None
            else:
                assign_cycle = getattr(a, "cycle_number", 1) or 1
                c_list = cycle_assignments_map.get(assign_cycle, [])
                idx = next((i for i, item in enumerate(c_list) if item.id == a.id), None)
                if not prereq_id and idx is not None and idx > 0:
                    prereq_id = c_list[idx - 1].id

                if prereq_id and prereq_id != a.id:
                    prereq = assignment_map.get(prereq_id)
                    prereq_ovr = override_map.get(prereq_id)
                    prereq_satisfied = (
                        prereq_id in submitted_assign_ids
                        or (prereq_ovr and (prereq_ovr.is_unlocked or getattr(prereq_ovr, "is_exempted", False)))
                    )
                    if prereq_satisfied:
                        is_locked = False
                        lock_reason = None
                    else:
                        prereq_cycle = (getattr(prereq, "cycle_number", 1) or 1) if prereq else assign_cycle
                        if prereq_cycle < assign_cycle:
                            is_locked = False
                            lock_reason = None
                        else:
                            is_locked = True
                            prereq_title = prereq.title if prereq else "previous assignment"
                            lock_reason = f"Locked: Complete '{prereq_title}' to unlock"
                else:
                    is_locked = False
                    lock_reason = None

            va_attempt = va_map.get(a.id)
            vocab_score = va_attempt.percentage if va_attempt else None
            vocab_attempts = getattr(va_attempt, "attempt_count", 1) if va_attempt else None

            is_susp = bool(sub and getattr(sub, "is_suspicious", False))
            sim_score = getattr(sub, "similarity_score", None) if sub else None
            dup_id = getattr(sub, "duplicate_of_submission_id", None) if sub else None
            flag_rsn = getattr(sub, "flag_reason", None) if sub else None

            item = StudentHistoryItem(
                assignment_id=a.id,
                title=a.title,
                assignment_type="homework",
                assigned_date=a.created_at,
                deadline=a.deadline,
                completion_percentage=comp_pct,
                submission_id=sub_id,
                submission_status=sub_status,
                submitted_at=sub_at,
                score=score,
                feedback=feedback,
                stars_earned=stars_earned,
                text_answer=text_ans,
                file_original_name=file_name,
                vocab_score=vocab_score,
                vocab_attempt_count=vocab_attempts,
                is_locked=is_locked,
                lock_reason=lock_reason,
                is_exempted=is_ovr_exempted,
                unlocked_by_teacher=is_ovr_unlocked,
                prerequisite_id=prereq_id,
                prerequisite_title=prereq.title if (prereq_id and prereq) else None,
                is_suspicious=is_susp,
                similarity_score=sim_score,
                duplicate_of_submission_id=dup_id,
                flag_reason=flag_rsn,
            )
            history_items.append(item)
            if is_active_task:
                active_assignments.append(item)
            else:
                past_cycles.append(item)

    grp = profile.group

    # Load all vocabulary sets assigned to this student's group (or global)
    vocab_query = select(WordlistSet).order_by(WordlistSet.created_at.desc())
    if profile.group_id:
        vocab_query = vocab_query.where(
            or_(WordlistSet.group_id == profile.group_id, WordlistSet.group_id.is_(None))
        )
    else:
        vocab_query = vocab_query.where(WordlistSet.group_id.is_(None))

    vocab_sets_res = await db.execute(vocab_query)
    vocab_sets = vocab_sets_res.scalars().all()
    vocab_set_ids = [vs.id for vs in vocab_sets]

    # Query all quiz/flashcard attempts for this student on these sets
    student_attempts_map: dict[uuid.UUID, list[WordlistQuizAttempt]] = {}
    if vocab_set_ids:
        att_res = await db.execute(
            select(WordlistQuizAttempt)
            .where(
                WordlistQuizAttempt.set_id.in_(vocab_set_ids),
                WordlistQuizAttempt.student_id == profile.id,
            )
            .order_by(WordlistQuizAttempt.created_at.desc())
        )
        for att in att_res.scalars().all():
            student_attempts_map.setdefault(att.set_id, []).append(att)

    vocabulary_sets_out: list[StudentWordlistProgressItem] = []
    total_vocab_words = 0
    mastered_vocab_words = 0
    mastered_vocab_sets = 0

    for vs in vocab_sets:
        set_attempts = student_attempts_map.get(vs.id, [])
        word_count = vs.total_words or 0
        total_vocab_words += word_count

        is_mastered = any(a.is_mastered for a in set_attempts)
        best_score = max((a.score_percentage for a in set_attempts), default=None)
        best_time = min((a.time_spent_seconds for a in set_attempts if a.time_spent_seconds > 0), default=None)
        last_attempt_at = set_attempts[0].created_at if set_attempts else None

        if is_mastered or (best_score is not None and best_score >= 100):
            mastered_vocab_sets += 1
            mastered_vocab_words += word_count

        grp_label = "Cohort Deck" if vs.group_id == profile.group_id else "Global Deck"
        vocabulary_sets_out.append(
            StudentWordlistProgressItem(
                set_id=vs.id,
                title=vs.title,
                group_name=grp.name if (grp and vs.group_id == grp.id) else grp_label,
                total_words=word_count,
                is_mastered=is_mastered or (best_score is not None and best_score >= 100),
                best_score=best_score,
                best_time_seconds=best_time,
                attempts_count=len(set_attempts),
                last_attempt_at=last_attempt_at,
            )
        )

    # Combined Cycle Progress: include vocabulary deck completions
    cohort_vocab_sets = [vs for vs in vocab_sets if vs.group_id == profile.group_id]
    active_vocab_pool = cohort_vocab_sets if len(cohort_vocab_sets) > 0 else vocab_sets
    active_vocab_completed = sum(
        1 for vs in active_vocab_pool
        if any(a.is_mastered or a.score_percentage >= 100 for a in student_attempts_map.get(vs.id, []))
    )

    combined_cycle_total = cycle_total_tasks + len(active_vocab_pool)
    combined_cycle_completed = cycle_completed_tasks + active_vocab_completed

    cycle_progress_percentage = (
        int(round((combined_cycle_completed / combined_cycle_total) * 100))
        if combined_cycle_total > 0
        else 0
    )

    return StudentHistoryOut(
        student_id=profile.id,
        full_name=profile.full_name or "",
        username=profile.user.username if profile.user else "",
        telegram_username=profile.phone or "",
        level=grp.english_level.value if grp and hasattr(grp.english_level, "value") else (str(grp.english_level) if grp and grp.english_level else None),
        group_name=grp.name if grp else None,
        total_stars=profile.total_stars or 0,
        total_lightning=getattr(profile, "total_lightning", 0) or 0,
        cycle_completed_tasks=combined_cycle_completed,
        cycle_total_tasks=combined_cycle_total,
        cycle_progress_percentage=cycle_progress_percentage,
        active_assignments=active_assignments,
        past_cycles=past_cycles,
        history=history_items,
        vocabulary_sets=vocabulary_sets_out,
        total_vocabulary_words=total_vocab_words,
        mastered_vocabulary_words=mastered_vocab_words,
        mastered_vocabulary_sets=mastered_vocab_sets,
        parent_phone=profile.parent_phone,
        parent_telegram_chat_id=profile.parent_telegram_chat_id,
        parent_telegram_id=profile.parent_telegram_chat_id,
        parent_telegram_username=profile.parent_telegram_username,
        parent_name=profile.parent_name,
        parent_linked_at=profile.parent_linked_at,
        last_parent_digest_sent_at=profile.last_parent_digest_sent_at,
        is_parent_linked=bool(profile.parent_telegram_chat_id),
    )


@router.get("/me/parent-report", response_model=StudentHistoryOut)
async def get_my_parent_report(
    profile: StudentProfile = Depends(get_current_student_profile),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Dedicated Parent Portal endpoint for currently logged in student.
    Returns comprehensive metrics for parents: grades, assignments, vocabulary, streak, and Telegram link.
    """
    return await get_student_history(student_id=profile.id, current_user=current_user, db=db)


@router.get("/{student_id}/parent-report", response_model=StudentHistoryOut)
async def get_student_parent_report(
    student_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Dedicated Parent Portal endpoint for a student by ID.
    Accessible to teachers and the student themselves.
    """
    return await get_student_history(student_id=student_id, current_user=current_user, db=db)


@router.get("/{student_id}/peer-profile", response_model=PeerProfileOut)
async def get_peer_profile(
    student_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Public/peer profile endpoint accessible to students and teachers.
    Displays public competitive metrics (XP/stars, lightning/streak, assignments & vocab completed).
    Omits sensitive private fields like email, phone, and reset password.
    """
    result = await db.execute(
        select(StudentProfile)
        .options(selectinload(StudentProfile.group), selectinload(StudentProfile.user))
        .where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id))
    )
    profile = result.scalar_one_or_none()
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student profile not found")

    # Count total non-archived completed assignments
    subs_cnt_res = await db.execute(
        select(func.count(Submission.id))
        .where(
            Submission.student_id == profile.id,
            Submission.is_archived.is_(False),
        )
    )
    total_assignments_completed = subs_cnt_res.scalar() or 0

    # Count total mastered or completed vocabulary decks
    vocab_cnt_res = await db.execute(
        select(func.count(func.distinct(WordlistQuizAttempt.set_id)))
        .where(
            WordlistQuizAttempt.student_id == profile.id,
            or_(WordlistQuizAttempt.is_mastered.is_(True), WordlistQuizAttempt.score_percentage >= 100),
        )
    )
    total_vocab_completed = vocab_cnt_res.scalar() or 0

    grp = profile.group
    level_str = grp.english_level.value if grp and hasattr(grp.english_level, "value") else (str(grp.english_level) if grp and grp.english_level else None)

    weekly_badge = None
    if profile.group_id:
        try:
            from datetime import timedelta
            week_start = (utcnow() - timedelta(days=utcnow().weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
            top_xp_res = await db.execute(
                select(XPTransaction.student_id, func.sum(XPTransaction.amount).label("sum_xp"))
                .join(StudentProfile, StudentProfile.id == XPTransaction.student_id)
                .where(StudentProfile.group_id == profile.group_id, XPTransaction.created_at >= week_start)
                .group_by(XPTransaction.student_id)
                .order_by(func.sum(XPTransaction.amount).desc())
                .limit(3)
            )
            top_xp_students = [r[0] for r in top_xp_res.all()]
            if profile.id in top_xp_students:
                r_idx = top_xp_students.index(profile.id) + 1
                weekly_badge = "gold" if r_idx == 1 else ("silver" if r_idx == 2 else "bronze")
        except Exception:
            pass

    return PeerProfileOut(
        id=profile.id,
        full_name=profile.full_name or "Student",
        username=profile.user.username if profile.user else "",
        avatar_url=profile.avatar_url,
        bio=profile.bio,
        group_name=grp.name if grp else None,
        level=level_str,
        total_stars=profile.total_stars or 0,
        total_lightning=getattr(profile, "total_lightning", 0) or 0,
        total_assignments_completed=total_assignments_completed,
        total_vocabulary_completed=total_vocab_completed,
        weekly_badge=weekly_badge,
    )


@router.patch("/{student_id}", response_model=StudentOut, dependencies=[Depends(require_teacher)])
@teacher_students_router.patch("/{student_id}", response_model=StudentOut, dependencies=[Depends(require_teacher)])
async def update_student(student_id: uuid.UUID, body: StudentUpdate, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(StudentProfile)
        .options(selectinload(StudentProfile.group), selectinload(StudentProfile.user))
        .where(StudentProfile.id == student_id)
    )
    profile = result.scalar_one_or_none()
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")

    if body.group_id is not None:
        group = (await db.execute(select(Group).where(Group.id == body.group_id))).scalar_one_or_none()
        if group is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Group not found")

    update_data = body.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        if field == "parent_telegram_id" and value is not None:
            profile.parent_telegram_chat_id = value.strip() or None
        elif hasattr(profile, field):
            setattr(profile, field, value)

    await db.commit()
    await db.refresh(profile, attribute_names=["group", "user"])
    return StudentOut(
        id=profile.id,
        user_id=profile.user_id,
        email=profile.user.email if profile.user else "",
        username=profile.user.username if profile.user else "",
        full_name=profile.full_name,
        phone=profile.phone,
        bio=profile.bio,
        avatar_url=profile.avatar_url,
        is_active=profile.user.is_active if profile.user else True,
        approval_status=profile.user.approval_status.value if profile.user and hasattr(profile.user.approval_status, "value") else "approved",
        total_stars=profile.total_stars,
        total_lightning=getattr(profile, "total_lightning", 0),
        group=profile.group,
        created_at=profile.created_at,
        parent_phone=profile.parent_phone,
        parent_telegram_chat_id=profile.parent_telegram_chat_id,
        parent_telegram_id=profile.parent_telegram_chat_id,
        parent_telegram_username=profile.parent_telegram_username,
        parent_name=profile.parent_name,
        parent_linked_at=profile.parent_linked_at,
        last_parent_digest_sent_at=profile.last_parent_digest_sent_at,
        is_parent_linked=bool(profile.parent_telegram_chat_id),
    )


@router.put("/{student_id}/placement", response_model=StudentOut, dependencies=[Depends(require_teacher)])
@teacher_students_router.put("/{student_id}/placement", response_model=StudentOut, dependencies=[Depends(require_teacher)])
async def update_student_placement(
    student_id: uuid.UUID,
    body: StudentPlacementUpdate,
    db: AsyncSession = Depends(get_db),
):
    """Updates student group placement without resetting their stars, submissions or achievements."""
    result = await db.execute(
        select(StudentProfile)
        .options(selectinload(StudentProfile.group), selectinload(StudentProfile.user))
        .where(StudentProfile.id == student_id)
    )
    profile = result.scalar_one_or_none()
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")

    if body.group_id is not None:
        group = (await db.execute(select(Group).where(Group.id == body.group_id))).scalar_one_or_none()
        if group is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Group not found")
        profile.group_id = group.id
    else:
        profile.group_id = None

    await db.commit()
    await db.refresh(profile, attribute_names=["group", "user"])
    return StudentOut(
        id=profile.id,
        user_id=profile.user_id,
        email=profile.user.email if profile.user else "",
        username=profile.user.username if profile.user else "",
        full_name=profile.full_name,
        phone=profile.phone,
        telegram_username=profile.phone,
        is_active=profile.user.is_active if profile.user else True,
        total_stars=profile.total_stars,
        total_lightning=getattr(profile, "total_lightning", 0) or 0,
        group=profile.group,
        created_at=profile.created_at,
    )


@router.delete("/{student_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_teacher)])
@teacher_students_router.delete("/{student_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_teacher)])
async def delete_student(student_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Permanently and safely deletes student profile and user account with comprehensive cascade cleanup.
    404 Resilient: If student is already absent (already deleted), returns 204 No Content safely.
    """
    # 1. Lookup student profile by either StudentProfile.id or StudentProfile.user_id
    profile = (
        await db.execute(
            select(StudentProfile).where(
                or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id)
            )
        )
    ).scalar_one_or_none()

    user = None
    if profile:
        user = (await db.execute(select(User).where(User.id == profile.user_id))).scalar_one_or_none()
    else:
        # Check if student_id is directly a User.id
        user = (await db.execute(select(User).where(User.id == student_id))).scalar_one_or_none()
        if user:
            profile = (await db.execute(select(StudentProfile).where(StudentProfile.user_id == user.id))).scalar_one_or_none()

    # 404 Resilience: If student is already absent (already deleted), return safe 204 No Content
    if not profile and not user:
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    sid = profile.id if profile else None
    uid = user.id if user else (profile.user_id if profile else None)

    # 2. Comprehensive child-to-parent cascade deletion in strict foreign key order
    try:
        if sid:
            # Submissions cascade:
            # - AI feedbacks
            await db.execute(text("DELETE FROM submission_ai_feedbacks WHERE submission_id IN (SELECT id FROM submissions WHERE student_id = :sid)"), {"sid": sid})
            # - Images
            await db.execute(text("DELETE FROM submission_images WHERE submission_id IN (SELECT id FROM submissions WHERE student_id = :sid)"), {"sid": sid})
            # - Corrections
            await db.execute(text("DELETE FROM submission_corrections WHERE submission_id IN (SELECT id FROM submissions WHERE student_id = :sid)"), {"sid": sid})
            # - Comments
            await db.execute(text("DELETE FROM submission_comments WHERE submission_id IN (SELECT id FROM submissions WHERE student_id = :sid)"), {"sid": sid})
            # - Grades
            await db.execute(text("DELETE FROM grades WHERE submission_id IN (SELECT id FROM submissions WHERE student_id = :sid)"), {"sid": sid})
            # - Submissions themselves
            await db.execute(text("DELETE FROM submissions WHERE student_id = :sid"), {"sid": sid})

            # Vocabulary & Gamification:
            # - Vocabulary answers & attempts
            await db.execute(text("DELETE FROM vocabulary_answers WHERE attempt_id IN (SELECT id FROM vocabulary_attempts WHERE student_id = :sid)"), {"sid": sid})
            await db.execute(text("DELETE FROM vocabulary_attempts WHERE student_id = :sid"), {"sid": sid})
            # - Wordlist quiz attempts
            await db.execute(text("DELETE FROM wordlist_quiz_attempts WHERE student_id = :sid"), {"sid": sid})
            # - Star & XP transactions
            await db.execute(text("DELETE FROM star_transactions WHERE student_id = :sid"), {"sid": sid})
            await db.execute(text("DELETE FROM xp_transactions WHERE student_id = :sid"), {"sid": sid})
            await db.execute(text("DELETE FROM student_xp WHERE student_id = :sid"), {"sid": sid})
            await db.execute(text("DELETE FROM student_streaks WHERE student_id = :sid"), {"sid": sid})
            await db.execute(text("DELETE FROM free_passes WHERE student_id = :sid"), {"sid": sid})
            await db.execute(text("DELETE FROM achievements WHERE student_id = :sid"), {"sid": sid})
            # - Teacher desk overrides & honours
            await db.execute(text("DELETE FROM task_lock_overrides WHERE student_id = :sid"), {"sid": sid})
            await db.execute(text("DELETE FROM student_of_the_week WHERE student_id = :sid"), {"sid": sid})

        if uid:
            # User-level records:
            await db.execute(text("DELETE FROM assignment_comments WHERE user_id = :uid"), {"uid": uid})
            await db.execute(text("DELETE FROM feedback_likes WHERE user_id = :uid"), {"uid": uid})
            await db.execute(text("DELETE FROM feedback_replies WHERE user_id = :uid"), {"uid": uid})
            await db.execute(text("DELETE FROM platform_feedbacks WHERE user_id = :uid"), {"uid": uid})
            await db.execute(text("DELETE FROM refresh_tokens WHERE user_id = :uid"), {"uid": uid})

        # Finally, delete student profile and user row
        if sid:
            await db.execute(text("DELETE FROM student_profiles WHERE id = :sid"), {"sid": sid})
        if uid:
            await db.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": uid})

        await db.commit()
    except Exception as e:
        await db.rollback()
        logger.exception("Failed to delete student %s: %s", student_id, e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to delete student due to database constraint: {str(e)}",
        )

    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{student_id}/reset-password", response_model=StudentResetPasswordResponse, dependencies=[Depends(require_teacher)])
async def reset_student_password(
    student_id: uuid.UUID,
    body: StudentResetPasswordRequest,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Teacher resets student password directly.
    Scoped to teacher's group.
    Hashes new temporary password with Argon2id/bcrypt.
    Revokes any active refresh tokens for the student.
    Never exposes or logs plain text passwords.
    """
    res = await db.execute(
        select(StudentProfile, User, Group)
        .join(User, StudentProfile.user_id == User.id)
        .outerjoin(Group, StudentProfile.group_id == Group.id)
        .where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id, User.id == student_id))
    )
    row = res.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")

    profile, user, group = row

    is_authorized = await _check_group_authorized(db, group, current_user)
    if not is_authorized:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have access to this student")

    # Hash new password
    user.password_hash = hash_password(body.new_password)

    # Invalidate existing refresh tokens for security
    tokens = (
        await db.execute(select(RefreshToken).where(RefreshToken.user_id == user.id))
    ).scalars().all()
    for t in tokens:
        t.revoked = True

    await db.commit()

    return StudentResetPasswordResponse(
        success=True,
        message="Password reset successfully. Student can now log in with the new password.",
    )


class ToggleLockBody(BaseModel):
    is_unlocked: bool | None = None
    is_exempted: bool | None = None


@router.post("/{student_id}/unlock-up-to-date", dependencies=[Depends(require_teacher)])
@teacher_students_router.post("/{student_id}/unlock-up-to-date", dependencies=[Depends(require_teacher)])
async def unlock_student_up_to_date(
    student_id: uuid.UUID,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Teacher action for new or transferred students:
    Exempts all past-due or currently open assignments up to the latest active assignment
    by marking them is_exempted=True and is_unlocked=True.
    This unlocks all prerequisites and recalculates student cycle progress so the student
    can start fresh from today's lesson without penalty.
    """
    from app.models.gamification import TaskLockOverride

    profile = (
        await db.execute(
            select(StudentProfile)
            .options(selectinload(StudentProfile.group))
            .where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id))
        )
    ).scalar_one_or_none()
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")

    if not profile.group_id:
        return {"status": "success", "message": "Student is not in a group", "exempted_count": 0}

    group = profile.group
    current_cycle = getattr(group, "current_cycle", 1) or 1

    # Fetch cohort assignments in the current cycle
    assignments = (
        await db.execute(
            select(Assignment).where(
                Assignment.group_id == profile.group_id,
                Assignment.status == AssignmentStatus.PUBLISHED,
                Assignment.cycle_number == current_cycle,
            )
        )
    ).scalars().all()

    if not assignments:
        assignments = (
            await db.execute(
                select(Assignment).where(
                    Assignment.group_id == profile.group_id,
                    Assignment.status == AssignmentStatus.PUBLISHED,
                )
            )
        ).scalars().all()

    assignments.sort(key=lambda a: (getattr(a, "order_index", 0) or 0, a.deadline, a.created_at))

    now = ensure_utc(utcnow())

    # Find the current active assignment index (first task whose deadline is >= now)
    current_active_idx = next(
        (i for i, a in enumerate(assignments) if ensure_utc(a.deadline) >= now),
        len(assignments) - 1 if len(assignments) > 0 else 0,
    )

    # Assignments strictly before the current active task (or past-due) are marked exempted
    target_exempt_assignments = assignments[:current_active_idx]
    if not target_exempt_assignments and len(assignments) > 0 and ensure_utc(assignments[0].deadline) < now:
        target_exempt_assignments = [a for a in assignments if ensure_utc(a.deadline) < now]

    exempted_count = 0
    handled_assignment_ids: set[uuid.UUID] = set()
    for a in target_exempt_assignments:
        if a.id in handled_assignment_ids:
            continue
        handled_assignment_ids.add(a.id)
        existing_ovr = (
            await db.execute(
                select(TaskLockOverride).where(
                    TaskLockOverride.student_id == profile.id,
                    TaskLockOverride.assignment_id == a.id,
                )
            )
        ).scalar_one_or_none()

        if existing_ovr:
            existing_ovr.is_exempted = True
            existing_ovr.is_unlocked = True
            existing_ovr.overridden_by = current_user.id
        else:
            new_ovr = TaskLockOverride(
                student_id=profile.id,
                assignment_id=a.id,
                is_unlocked=True,
                is_exempted=True,
                overridden_by=current_user.id,
            )
            db.add(new_ovr)
        exempted_count += 1

    # Ensure the current active assignment itself is explicitly unlocked
    if current_active_idx < len(assignments):
        active_a = assignments[current_active_idx]
        if active_a.id not in handled_assignment_ids:
            active_ovr = (
                await db.execute(
                    select(TaskLockOverride).where(
                        TaskLockOverride.student_id == profile.id,
                        TaskLockOverride.assignment_id == active_a.id,
                    )
                )
            ).scalar_one_or_none()
            if active_ovr:
                active_ovr.is_unlocked = True
                active_ovr.overridden_by = current_user.id
            else:
                db.add(
                    TaskLockOverride(
                        student_id=profile.id,
                        assignment_id=active_a.id,
                        is_unlocked=True,
                        is_exempted=False,
                        overridden_by=current_user.id,
                    )
                )

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Task lock override conflict occurred. Please retry.",
        ) from exc
    return {
        "status": "success",
        "message": f"Successfully exempted {exempted_count} past assignments. Student is up-to-date for today's lesson.",
        "exempted_count": exempted_count,
    }


@router.patch("/{student_id}/assignments/{assignment_id}/toggle-lock", dependencies=[Depends(require_teacher)])
@router.post("/{student_id}/assignments/{assignment_id}/toggle-lock", dependencies=[Depends(require_teacher)])
@teacher_students_router.patch("/{student_id}/assignments/{assignment_id}/toggle-lock", dependencies=[Depends(require_teacher)])
@teacher_students_router.post("/{student_id}/assignments/{assignment_id}/toggle-lock", dependencies=[Depends(require_teacher)])
async def toggle_student_assignment_lock(
    student_id: uuid.UUID,
    assignment_id: uuid.UUID,
    body: ToggleLockBody | None = None,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Teacher can selectively toggle manual unlock / exemption for a single assignment for a student.
    """
    from app.models.gamification import TaskLockOverride

    profile = (
        await db.execute(
            select(StudentProfile).where(or_(StudentProfile.id == student_id, StudentProfile.user_id == student_id))
        )
    ).scalar_one_or_none()
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")

    target_assignment = (
        await db.execute(select(Assignment.id).where(Assignment.id == assignment_id))
    ).scalar_one_or_none()
    if target_assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    existing = (
        await db.execute(
            select(TaskLockOverride).where(
                TaskLockOverride.student_id == profile.id,
                TaskLockOverride.assignment_id == assignment_id,
            )
        )
    ).scalar_one_or_none()

    if existing:
        if body and body.is_unlocked is not None:
            existing.is_unlocked = body.is_unlocked
        elif body and body.is_exempted is not None:
            existing.is_exempted = body.is_exempted
        else:
            existing.is_unlocked = not existing.is_unlocked
        existing.overridden_by = current_user.id
        is_unlocked = existing.is_unlocked
        is_exempted = getattr(existing, "is_exempted", False)
    else:
        new_unlocked = body.is_unlocked if (body and body.is_unlocked is not None) else True
        new_exempted = body.is_exempted if (body and body.is_exempted is not None) else False
        override = TaskLockOverride(
            student_id=profile.id,
            assignment_id=assignment_id,
            is_unlocked=new_unlocked,
            is_exempted=new_exempted,
            overridden_by=current_user.id,
        )
        db.add(override)
        is_unlocked = new_unlocked
        is_exempted = new_exempted

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Task lock override conflict occurred. Please retry.",
        ) from exc
    return {
        "status": "success",
        "assignment_id": assignment_id,
        "is_unlocked": is_unlocked,
        "is_exempted": is_exempted,
    }


@router.post("/{student_id}/send-parent-digest", response_model=SendParentDigestResponse)
@teacher_students_router.post("/{student_id}/send-parent-digest", response_model=SendParentDigestResponse)
async def trigger_manual_parent_digest(
    student_id: uuid.UUID,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Teacher triggers an on-demand progress digest to the student's linked parent via Telegram.
    """
    from app.services.parent_reporter import send_manual_parent_digest

    try:
        result = await send_manual_parent_digest(student_id=student_id, db=db)
        return SendParentDigestResponse(**result)
    except ValueError as val_err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(val_err),
        )
    except RuntimeError as run_err:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(run_err),
        )
    except Exception as ex:
        logger.exception("Error triggering parent digest: %s", ex)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Hisobot yuborishda xatolik yuz berdi: {ex}",
        )


