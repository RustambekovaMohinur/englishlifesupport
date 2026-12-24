import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import and_, func, or_, select, true
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from sqlalchemy.orm import selectinload

from app.api.deps import get_current_user, require_teacher
from app.core.config import settings
from app.db.session import get_db
from app.models.assignment import Assignment, AssignmentStatus
from app.models.group import Group
from app.models.curriculum import CurriculumTemplate
from datetime import timedelta
from app.models.student import StudentProfile
from app.models.teacher import TeacherProfile
from app.models.submission import Submission
import logging
from typing import Any
from app.models.user import ApprovalStatus, User, UserRole
from app.schemas.group import (
    AssignmentItemOverview,
    GroupAssignmentHeader,
    GroupCreate,
    GroupDetailOut,
    GroupOut,
    GroupPromoteRequest,
    GroupPromoteResponse,
    GroupStudentDetail,
    GroupUpdate,
    PublishCycleRequest,
    PublishCycleResponse,
)
from app.utils.datetimes import as_utc, utcnow

from collections import defaultdict

router = APIRouter(prefix="/groups", tags=["groups"])
def _is_admin(user) -> bool:
    """Check if user is the super-admin."""
    return getattr(user, "username", None) == "admin2010" or getattr(user, "role", None) == "admin"


def _teacher_group_filter(current_user):
    """
    Returns True unconditionally for any authenticated teacher.
    """
    return true()

logger = logging.getLogger(__name__)


def _is_group_owner(group: Group, current_user: User, tp_id: uuid.UUID | None = None) -> bool:
    """Unconditional access for any authenticated teacher."""
    return True


async def _check_group_owner(db: AsyncSession, group: Group, current_user: User) -> bool:
    """Unconditional access for any authenticated teacher."""
    return True


async def _resolve_group(db: AsyncSession, group_id: Any) -> Group | None:
    """
    Robustly resolve group by UUID or name/slug.
    Tolerates UUID strings, UUID objects, and group names.
    """
    if isinstance(group_id, uuid.UUID):
        return (await db.execute(select(Group).where(Group.id == group_id))).scalar_one_or_none()

    clean_id = str(group_id).strip()
    try:
        parsed_uuid = uuid.UUID(clean_id)
        group = (await db.execute(select(Group).where(Group.id == parsed_uuid))).scalar_one_or_none()
        if group is not None:
            return group
    except (ValueError, TypeError):
        pass

    group = (await db.execute(select(Group).where(Group.name.ilike(clean_id)))).scalar_one_or_none()
    return group



async def get_active_student_counts(db: AsyncSession, group_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """
    Computes enrolled student counts for all groups directly from student_profiles.
    """
    if not group_ids:
        return {}

    res = await db.execute(
        select(StudentProfile.group_id, func.count(StudentProfile.id))
        .where(StudentProfile.group_id.in_(group_ids))
        .group_by(StudentProfile.group_id)
    )
    return {gid: count for gid, count in res.all()}


async def _to_group_out(db: AsyncSession, group: Group) -> GroupOut:
    counts_map = await get_active_student_counts(db, [group.id])
    tpl_title = None
    if getattr(group, "curriculum_template", None):
        tpl_title = group.curriculum_template.title
    elif getattr(group, "curriculum_template_id", None):
        tpl = (await db.execute(select(CurriculumTemplate.title).where(CurriculumTemplate.id == group.curriculum_template_id))).scalar_one_or_none()
        tpl_title = tpl

    teacher_id = None
    if group.created_by:
        tp = (await db.execute(
            select(TeacherProfile.id).where(
                or_(TeacherProfile.user_id == group.created_by, TeacherProfile.id == group.created_by)
            )
        )).scalar_one_or_none()
        teacher_id = tp or group.created_by

    return GroupOut(
        id=group.id,
        name=group.name,
        english_level=group.english_level,
        schedule=group.schedule,
        default_homework_time=group.default_homework_time or "20:00",
        current_cycle=getattr(group, "current_cycle", 1) or 1,
        is_active=group.is_active,
        telegram_group_chat_id=getattr(group, "telegram_group_chat_id", None),
        student_count=counts_map.get(group.id, 0),
        start_date=group.start_date,
        curriculum_template_id=group.curriculum_template_id,
        curriculum_template_title=tpl_title,
        created_at=group.created_at,
        created_by=group.created_by,
        teacher_id=teacher_id,
    )


@router.get("", response_model=list[GroupOut])
async def list_groups(
    include_archived: bool = False,
    teacher_id: str | None = None,
    created_by: str | None = None,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns all groups for the teacher panel belonging to this teacher.
    Uses batched active deduplicated student counting across all groups.
    """
    query = select(Group).order_by(Group.name)

    # Optional teacher isolation filter if requested explicitly
    filter_user_id: uuid.UUID | None = None
    filter_tp_id: uuid.UUID | None = None
    target_param = teacher_id or created_by
    if target_param and str(target_param).strip():
        try:
            parsed_id = uuid.UUID(str(target_param).strip())
            tp_record = (await db.execute(
                select(TeacherProfile).where(
                    or_(TeacherProfile.id == parsed_id, TeacherProfile.user_id == parsed_id)
                )
            )).scalar_one_or_none()
            if tp_record:
                filter_user_id = tp_record.user_id
                filter_tp_id = tp_record.id
            else:
                filter_user_id = parsed_id
        except Exception:
            pass

    # Academy teachers see all cohorts by default unless explicitly filtering by a specific teacher ID
    if filter_user_id:
        filter_clauses = [Group.created_by == filter_user_id]
        if filter_tp_id:
            filter_clauses.append(Group.created_by == filter_tp_id)
        query = query.where(or_(*filter_clauses))

    if not include_archived:
        query = query.where(Group.is_active.is_(True))
    groups = (await db.execute(query)).scalars().all()

    if not groups:
        return []

    group_ids = [g.id for g in groups]
    counts_map = await get_active_student_counts(db, group_ids)

    # Map teachers and template titles for groups in one query
    all_teachers = (await db.execute(select(TeacherProfile))).scalars().all()
    t_by_user = {t.user_id: t.id for t in all_teachers}
    t_by_id = {t.id: t.id for t in all_teachers}

    tpl_ids = [g.curriculum_template_id for g in groups if getattr(g, "curriculum_template_id", None)]
    tpl_map = {}
    if tpl_ids:
        tpl_res = await db.execute(select(CurriculumTemplate.id, CurriculumTemplate.title).where(CurriculumTemplate.id.in_(tpl_ids)))
        tpl_map = dict(tpl_res.all())

    return [
        GroupOut(
            id=g.id,
            name=g.name,
            english_level=g.english_level,
            schedule=g.schedule,
            default_homework_time=g.default_homework_time or "20:00",
            current_cycle=getattr(g, "current_cycle", 1) or 1,
            is_active=g.is_active,
            telegram_group_chat_id=getattr(g, "telegram_group_chat_id", None),
            student_count=counts_map.get(g.id, 0),
            start_date=g.start_date,
            curriculum_template_id=g.curriculum_template_id,
            curriculum_template_title=tpl_map.get(g.curriculum_template_id),
            created_at=g.created_at,
            created_by=g.created_by,
            teacher_id=t_by_user.get(g.created_by) or t_by_id.get(g.created_by) or g.created_by,
        )
        for g in groups
    ]


DUPLICATE_GROUP_NAME_MSG = (
    "Bu nomdagi guruh allaqachon mavjud. Avval eski guruh nomini o'zgartiring yoki boshqa nom tanlang"
)


async def _find_conflicting_group(
    db: AsyncSession,
    clean_name: str,
    owner_id: uuid.UUID | None,
    exclude_group_id: uuid.UUID | None = None,
) -> Group | None:
    """Find an active group with the same normalized name belonging to the same teacher (or legacy unscoped)."""
    conditions = [
        func.lower(func.trim(Group.name)) == clean_name.lower(),
        Group.is_active.is_(True),
    ]
    if owner_id is not None:
        conditions.append(Group.created_by == owner_id)
    else:
        conditions.append(Group.created_by.is_(None))
    if exclude_group_id is not None:
        conditions.append(Group.id != exclude_group_id)
    return (await db.execute(select(Group).where(*conditions))).scalars().first()


@router.post("", response_model=GroupOut, status_code=status.HTTP_201_CREATED)
async def create_group(body: GroupCreate, current_user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    clean_name = body.name.strip()
    if len(clean_name) < 2:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Guruh nomi kamida 2 ta belgidan iborat bo'lishi kerak")

    conflict = await _find_conflicting_group(db, clean_name, current_user.id)
    if conflict is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=DUPLICATE_GROUP_NAME_MSG)

    if body.curriculum_template_id is not None:
        tpl_exists = (await db.execute(select(CurriculumTemplate.id).where(CurriculumTemplate.id == body.curriculum_template_id))).scalar_one_or_none()
        if tpl_exists is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Tanlangan o'quv dasturi (curriculum template) topilmadi")

    clean_tg_id = (body.telegram_group_chat_id.strip() if body.telegram_group_chat_id else None)
    group = Group(
        name=clean_name,
        english_level=body.english_level,
        schedule=body.schedule,
        default_homework_time=getattr(body, "default_homework_time", None) or "20:00",
        telegram_group_chat_id=clean_tg_id,
        start_date=body.start_date,
        curriculum_template_id=body.curriculum_template_id,
        created_by=current_user.id,
    )
    db.add(group)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        logger.warning("create_group integrity error: %s", exc)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=DUPLICATE_GROUP_NAME_MSG)
    await db.refresh(group)
    return await _to_group_out(db, group)


@router.post("/promote-levels", response_model=GroupPromoteResponse)
async def promote_groups_levels(
    body: GroupPromoteRequest,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Atomically rename and/or promote multiple groups in a single transaction
    (e.g. Elementary -> Pre-intermediate -> Intermediate -> Upper-Intermediate -> Advanced).
    Uses temporary placeholder names first to avoid unique-constraint collisions while
    keeping every group's UUID (and all students, assignments, vocabulary, and spin prompts) intact.
    """
    requested_ids = [item.group_id for item in body.items]
    if len(set(requested_ids)) != len(requested_ids):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Har bir guruh ro'yxatda faqat bir marta ko'rsatilishi kerak")

    target_groups = (await db.execute(select(Group).where(Group.id.in_(requested_ids)))).scalars().all()
    groups_by_id = {g.id: g for g in target_groups}
    if len(groups_by_id) != len(requested_ids):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ba'zi guruhlar topilmadi")

    # Validate target names do not collide with each other (per teacher) or with untouched active groups
    seen_targets: set[tuple[str, str]] = set()
    clean_entries: list[tuple[Group, str, Any]] = []
    for item in body.items:
        g = groups_by_id[item.group_id]
        clean_name = item.name.strip()
        if len(clean_name) < 2:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Guruh nomi kamida 2 ta belgidan iborat bo'lishi kerak")
        owner_key = str(g.created_by or "")
        name_key = (owner_key, clean_name.lower())
        if name_key in seen_targets:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=DUPLICATE_GROUP_NAME_MSG)
        seen_targets.add(name_key)

        # Check conflict against groups NOT in this batch
        conflict = await _find_conflicting_group(db, clean_name, g.created_by)
        if conflict is not None and conflict.id not in groups_by_id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=DUPLICATE_GROUP_NAME_MSG)
        clean_entries.append((g, clean_name, item.english_level))

    try:
        # Phase 1: Assign unique temporary names to avoid intermediate collisions
        for g, _, _ in clean_entries:
            g.name = f"__promote_{uuid.uuid4().hex[:16]}__"
        await db.flush()

        # Phase 2: Assign final names and levels cleanly
        for g, clean_name, new_level in clean_entries:
            g.name = clean_name
            if new_level is not None:
                g.english_level = new_level
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        logger.warning("promote_groups_levels integrity error: %s", exc)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=DUPLICATE_GROUP_NAME_MSG)

    updated_out: list[GroupOut] = []
    for g, _, _ in clean_entries:
        await db.refresh(g)
        updated_out.append(await _to_group_out(db, g))

    return GroupPromoteResponse(
        success=True,
        updated_count=len(updated_out),
        groups=updated_out,
        message=f"{len(updated_out)} ta guruh muvaffaqiyatli yangilandi (barcha talabalar, vazifalar va spin savollari saqlab qolindi).",
    )


@router.get("/{group_id}", response_model=GroupOut)
async def get_group(
    group_id: str,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    group = await _resolve_group(db, group_id)
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found")
    if not await _check_group_owner(db, group, current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have permission to view this group")
    return await _to_group_out(db, group)


@router.patch("/{group_id}", response_model=GroupOut)
async def update_group(
    group_id: str,
    body: GroupUpdate,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Update a group safely (name, level, schedule, start_date, curriculum template, telegram_group_chat_id).
    Supports swap_if_exists=True to atomically swap names with a conflicting cohort without losing UUIDs.
    """
    group = await _resolve_group(db, group_id)
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found")
    if not await _check_group_owner(db, group, current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have permission to modify this group")

    update_data = body.model_dump(exclude_unset=True)
    swap_if_exists = bool(update_data.pop("swap_if_exists", False))

    if "curriculum_template_id" in update_data and update_data["curriculum_template_id"] is not None:
        tpl_exists = (await db.execute(
            select(CurriculumTemplate.id).where(CurriculumTemplate.id == update_data["curriculum_template_id"])
        )).scalar_one_or_none()
        if tpl_exists is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Tanlangan o'quv dasturi (curriculum template) topilmadi")

    if "name" in update_data and update_data["name"] is not None:
        clean_name = update_data["name"].strip()
        if len(clean_name) < 2:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Guruh nomi kamida 2 ta belgidan iborat bo'lishi kerak")

        if clean_name.lower() != (group.name or "").strip().lower():
            conflict = await _find_conflicting_group(db, clean_name, group.created_by, exclude_group_id=group.id)
            if conflict is not None:
                if swap_if_exists:
                    old_name = group.name
                    temp_name = f"__swap_{uuid.uuid4().hex[:16]}__"
                    conflict.name = temp_name
                    await db.flush()
                    group.name = clean_name
                    await db.flush()
                    conflict.name = old_name
                else:
                    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=DUPLICATE_GROUP_NAME_MSG)
            else:
                group.name = clean_name
        else:
            group.name = clean_name

    if "english_level" in update_data and update_data["english_level"] is not None:
        group.english_level = update_data["english_level"]
    if "schedule" in update_data:
        group.schedule = update_data["schedule"]
    if "default_homework_time" in update_data and update_data["default_homework_time"] is not None:
        group.default_homework_time = update_data["default_homework_time"]
    if "is_active" in update_data and update_data["is_active"] is not None:
        group.is_active = update_data["is_active"]
    if "telegram_group_chat_id" in update_data:
        raw_tg = update_data["telegram_group_chat_id"]
        group.telegram_group_chat_id = raw_tg.strip() or None if isinstance(raw_tg, str) else None
    if "start_date" in update_data:
        group.start_date = update_data["start_date"]
    if "curriculum_template_id" in update_data:
        group.curriculum_template_id = update_data["curriculum_template_id"]

    # When start_date is assigned or changed, automatically update lesson unlocking logic (start_date + lesson_offset)
    if "start_date" in update_data and group.start_date:
        assigns_res = await db.execute(
            select(Assignment).where(
                Assignment.group_id == group.id,
                Assignment.day_offset.is_not(None),
            )
        )
        for a in assigns_res.scalars().all():
            new_unlock = as_utc(group.start_date) + timedelta(days=a.day_offset)
            dl_offset = 1
            if a.deadline and a.unlock_at:
                dl_diff = (as_utc(a.deadline) - as_utc(a.unlock_at)).days
                if dl_diff > 0:
                    dl_offset = dl_diff
            a.unlock_at = new_unlock
            a.deadline = new_unlock + timedelta(days=dl_offset)

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        logger.warning("update_group integrity error for group %s: %s", group_id, exc)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=DUPLICATE_GROUP_NAME_MSG)

    await db.refresh(group)
    return await _to_group_out(db, group)


async def _build_group_detail_out(db: AsyncSession, group: Group) -> GroupDetailOut:
    """Builds GroupDetailOut including student details and assignment completion matrix."""
    group_id = group.id

    # Fetch published assignments for this group (plus shared all-groups assignments) ordered by created_at
    assignments_res = await db.execute(
        select(Assignment)
        .where(
            or_(
                Assignment.group_id == group_id,
                Assignment.description.ilike('%"all_groups": true%'),
                Assignment.description.ilike('%"all_groups":true%'),
                Assignment.description.ilike('%"scope": "all"%'),
                Assignment.description.ilike('%"scope":"all"%'),
            ),
            Assignment.status == AssignmentStatus.PUBLISHED,
        )
        .order_by(Assignment.created_at.asc())
    )
    assignments = assignments_res.scalars().all()

    # Fetch all enrolled students in this group with user details (preserving legacy records)
    students_res = await db.execute(
        select(StudentProfile, User)
        .join(User, StudentProfile.user_id == User.id)
        .where(
            StudentProfile.group_id == group_id,
            or_(User.approval_status != ApprovalStatus.REJECTED, User.approval_status.is_(None)),
            or_(User.is_active.is_(True), User.is_active.is_(None)),
        )
        .order_by(StudentProfile.full_name.asc())
    )
    student_rows = students_res.all()

    current_cycle = getattr(group, "current_cycle", 1) or 1
    now_dt = utcnow()

    # Deduplicate assignments by assignment_id (preserving both direct group_id AND visible all_groups assignments)
    deduped_assignments: list[Assignment] = []
    seen_assign_ids: set[uuid.UUID] = set()
    seen_assign_keys: set[tuple[str, str, str]] = set()
    for a in assignments:
        if a.id in seen_assign_ids:
            continue
        seen_assign_ids.add(a.id)
        dl_day = a.deadline.strftime("%Y-%m-%d") if a.deadline else ""
        a_key = (
            (a.title or "").strip().lower(),
            dl_day,
            str(a.group_id),
        )
        if a_key in seen_assign_keys:
            continue
        seen_assign_keys.add(a_key)
        deduped_assignments.append(a)
    assignments = deduped_assignments

    # Dynamic Proportional Calculation Engine:
    # Include both direct group_id assignments AND visible all_groups / shared assignments
    active_assignments = [
        a for a in assignments
        if a.status == AssignmentStatus.PUBLISHED
    ]
    active_assignment_ids = {a.id for a in active_assignments}
    total_active_tasks = len(active_assignments)

    # Fetch all submissions for these assignments and students in a single bulk query
    assignment_ids = [a.id for a in assignments]
    student_ids = [s.id for s, _ in student_rows]

    from app.services.gamification_service import get_authoritative_stars_map
    auth_stars_map = await get_authoritative_stars_map(db, student_ids)

    submissions_map: dict[tuple[uuid.UUID, uuid.UUID], Submission] = {}
    overrides_unlocked_set: set[tuple[uuid.UUID, uuid.UUID]] = set()
    overrides_exempted_set: set[tuple[uuid.UUID, uuid.UUID]] = set()
    if assignment_ids and student_ids:
        subs_res = await db.execute(
            select(Submission)
            .options(selectinload(Submission.grade))
            .where(
                Submission.assignment_id.in_(assignment_ids),
                Submission.student_id.in_(student_ids),
                Submission.is_archived == False,
            )
            .order_by(Submission.submitted_at.desc(), Submission.id.desc())
        )
        for sub in subs_res.scalars().all():
            if (sub.assignment_id, sub.student_id) not in submissions_map:
                submissions_map[(sub.assignment_id, sub.student_id)] = sub

        from app.models.gamification import TaskLockOverride
        ov_res = await db.execute(
            select(
                TaskLockOverride.assignment_id,
                TaskLockOverride.student_id,
                TaskLockOverride.is_unlocked,
                TaskLockOverride.is_exempted,
            ).where(
                TaskLockOverride.assignment_id.in_(assignment_ids),
                TaskLockOverride.student_id.in_(student_ids),
            )
        )
        for a_id, st_id, is_unl, is_exm in ov_res.all():
            if is_unl or is_exm:
                overrides_unlocked_set.add((a_id, st_id))
            if is_exm:
                overrides_exempted_set.add((a_id, st_id))

    # Fetch group wordlist sets and per-student quiz attempts in bulk (zero N+1)
    from app.models.wordlist import WordlistQuizAttempt, WordlistSet
    wl_sets_res = await db.execute(
        select(WordlistSet.id, WordlistSet.title)
        .where(WordlistSet.group_id == group_id)
        .order_by(WordlistSet.created_at.desc())
    )
    wl_sets = wl_sets_res.all()
    wl_set_ids = [r[0] for r in wl_sets]
    latest_wl_set_id = wl_sets[0][0] if wl_sets else None
    latest_wl_title = wl_sets[0][1] if wl_sets else None
    wl_total_sets = len(wl_sets)

    # Map student_id -> {set_id -> best_score_percentage}
    student_wl_scores: dict[uuid.UUID, dict[uuid.UUID, int]] = defaultdict(dict)
    if wl_set_ids and student_ids:
        wl_attempts_res = await db.execute(
            select(
                WordlistQuizAttempt.student_id,
                WordlistQuizAttempt.set_id,
                func.max(WordlistQuizAttempt.score_percentage),
            )
            .where(
                WordlistQuizAttempt.set_id.in_(wl_set_ids),
                WordlistQuizAttempt.student_id.in_(student_ids),
            )
            .group_by(WordlistQuizAttempt.student_id, WordlistQuizAttempt.set_id)
        )
        for st_id, set_id, best_sc in wl_attempts_res.all():
            student_wl_scores[st_id][set_id] = int(best_sc or 0)

    student_details: list[GroupStudentDetail] = []
    for st_profile, st_user in student_rows:
        student_assignments: list[AssignmentItemOverview] = []
        active_completed_count = 0
        active_exempted_count = 0
        overdue_count = 0

        for a in assignments:
            sub = submissions_map.get((a.id, st_profile.id))
            comp_pct = 0
            score = None
            stars = None
            has_sub = False
            sub_at = None
            a_cycle = getattr(a, "cycle_number", 1) or 1
            is_past_dl = as_utc(a.deadline) < now_dt
            is_active_cohort_task = a.id in active_assignment_ids
            is_exempted = (a.id, st_profile.id) in overrides_exempted_set

            # A submission is valid if non-archived and in any valid submitted/graded/completed/late/approved/reviewed state
            sub_status_str = (
                (sub.status.value if hasattr(sub.status, "value") else str(sub.status or "")).lower()
                if sub is not None
                else ""
            )
            valid_sub_statuses = {
                "submitted",
                "graded",
                "completed",
                "late",
                "approved",
                "reviewed",
                "pending",
            }
            is_valid_sub = (
                sub is not None
                and not getattr(sub, "is_archived", False)
                and (sub_status_str in valid_sub_statuses or (sub_status_str != "" and sub_status_str not in ("draft", "rejected")))
            )

            if is_valid_sub:
                has_sub = True
                sub_at = sub.submitted_at
                if sub.grade is not None:
                    score = sub.grade.score
                    stars = sub.grade.stars
                    comp_pct = min(100, max(0, int((sub.grade.score / 10.0) * 100)))
                else:
                    comp_pct = 100

                if is_active_cohort_task:
                    active_completed_count += 1
            else:
                comp_pct = 0
                if is_exempted and is_active_cohort_task:
                    active_exempted_count += 1
                elif is_past_dl and is_active_cohort_task:
                    overdue_count += 1

            # Strict per-student prerequisite lock: ONLY locked for THIS student if explicit prerequisite_id
            # is set (and != a.id), this student has not submitted it, and has no teacher override/exemption.
            is_locked = False
            if a.prerequisite_id and a.prerequisite_id != a.id and not has_sub:
                if (
                    (a.id, st_profile.id) not in overrides_unlocked_set
                    and (a.prerequisite_id, st_profile.id) not in overrides_unlocked_set
                ):
                    prereq_sub = submissions_map.get((a.prerequisite_id, st_profile.id))
                    prereq_active = (
                        prereq_sub is not None
                        and not getattr(prereq_sub, "is_archived", False)
                    )
                    if not prereq_active:
                        is_locked = True

            computed_status = (
                "locked"
                if is_locked
                else ("overdue" if (is_past_dl and not has_sub) else (sub.status.value if (has_sub and sub) else "not_submitted"))
            )

            student_assignments.append(
                AssignmentItemOverview(
                    assignment_id=a.id,
                    submission_id=sub.id if sub else None,
                    title=a.title,
                    deadline=a.deadline,
                    status=computed_status,
                    completion_percentage=comp_pct,
                    cycle_number=a_cycle,
                    score=score,
                    stars=stars,
                    has_submission=has_sub,
                    is_overdue=is_past_dl and not has_sub and not is_exempted,
                    is_locked=is_locked,
                    submitted_at=sub_at,
                )
            )

        effective_total_tasks = max(0, total_active_tasks - active_exempted_count)
        progress_pct = (
            int(round((active_completed_count / effective_total_tasks) * 100))
            if effective_total_tasks > 0
            else (100 if active_exempted_count > 0 else 0)
        )

        # Compute per-student wordlist submission status
        st_wl_map = student_wl_scores.get(st_profile.id, {})
        wl_completed_sets = len(st_wl_map)
        if latest_wl_set_id is not None:
            wl_submitted = latest_wl_set_id in st_wl_map
            wl_best_score = st_wl_map.get(latest_wl_set_id)
            if wl_best_score is None and st_wl_map:
                wl_best_score = max(st_wl_map.values())
        else:
            # Fallback to vocab/wordlist-titled assignments if group has no WordlistSets yet
            wl_assign_items = [
                sa_item for sa_item in student_assignments
                if any(k in (sa_item.title or "").lower() for k in ("vocab", "word", "glossary", "wordlist"))
            ]
            wl_submitted = bool(wl_assign_items and all(sa_item.has_submission for sa_item in wl_assign_items))
            wl_best_score = None

        from app.api.routes.practice_hub import get_active_nameplate
        _np_sticker, _np_label, _ = get_active_nameplate(st_profile)
        student_details.append(
            GroupStudentDetail(
                id=st_profile.id,
                student_id=st_profile.id,
                user_id=st_user.id,
                full_name=st_profile.full_name,
                username=st_user.username,
                telegram_username=st_profile.phone,
                avatar_url=st_profile.avatar_url,
                bio=st_profile.bio,
                total_stars=auth_stars_map.get(st_profile.id, st_profile.total_stars or 0),
                total_lightning=getattr(st_profile, "total_lightning", 0),
                active_nameplate_sticker=_np_sticker,
                active_nameplate_label=_np_label,
                completed_assignments_count=active_completed_count,
                total_assignments_count=effective_total_tasks,
                overall_completion_percentage=progress_pct,
                completed_cycle_count=active_completed_count,
                total_cycle_count=effective_total_tasks,
                cycle_completion_percentage=progress_pct,
                overdue_assignments_count=overdue_count,
                wordlist_submitted=wl_submitted,
                wordlist_completed_sets=wl_completed_sets,
                wordlist_total_sets=wl_total_sets,
                wordlist_latest_title=latest_wl_title,
                wordlist_best_score=wl_best_score,
                assignments=student_assignments,
            )
        )

    # Deduplicate student details per cohort: ALWAYS prioritize the active profile with real submissions
    # (so an active student account with submitted work is NEVER overwritten by a dormant 0% duplicate with old stars)
    dedup_map: dict[str, tuple[GroupStudentDetail, tuple[int, int, int, int]]] = {}
    for s in student_details:
        norm_name = " ".join((s.full_name or "").strip().lower().split())
        norm_user = (s.username or "").strip().lower()
        key = norm_name or norm_user or str(s.student_id)
        submitted_items_count = sum(1 for a in s.assignments if a.has_submission)
        has_sub = s.completed_assignments_count > 0 or submitted_items_count > 0
        rank_tuple = (
            1 if has_sub else 0,
            s.completed_assignments_count,
            submitted_items_count,
            s.total_stars or 0,
        )

        if key not in dedup_map:
            dedup_map[key] = (s, rank_tuple)
        else:
            _, existing_rank = dedup_map[key]
            if rank_tuple > existing_rank:
                dedup_map[key] = (s, rank_tuple)

    final_students = [s for s, _ in dedup_map.values()]
    final_students.sort(key=lambda x: (x.full_name or "").lower())

    # Harmonized Group Cycle Progress:
    total_active_students = len(final_students)
    cycle_denominator = total_active_students * total_active_tasks
    total_valid_cycle_submissions = sum(s.completed_cycle_count for s in final_students)
    group_cycle_pct = (
        int(round((total_valid_cycle_submissions / cycle_denominator) * 100))
        if cycle_denominator > 0
        else 0
    )

    from app.api.routes.assignments import _extract_mock_meta

    headers = []
    for a in active_assignments:
        cat_meta = _extract_mock_meta(a)
        headers.append(
            GroupAssignmentHeader(
                id=a.id,
                title=a.title,
                deadline=a.deadline,
                status=a.status.value if hasattr(a.status, "value") else str(a.status),
                cycle_number=getattr(a, "cycle_number", 1) or 1,
                prerequisite_id=a.prerequisite_id,
                unlock_at=a.unlock_at,
                day_offset=a.day_offset,
                is_locked=bool(a.unlock_at and now_dt < as_utc(a.unlock_at)),
                is_challenge=cat_meta["is_challenge"],
                is_mock=cat_meta["is_mock"],
                lr_module_type=cat_meta["lr_module_type"],
                mock_timed=cat_meta["mock_timed"],
                mock_duration_minutes=cat_meta["mock_duration_minutes"],
            )
        )

    tpl_title = None
    if getattr(group, "curriculum_template", None):
        tpl_title = group.curriculum_template.title
    elif getattr(group, "curriculum_template_id", None):
        tpl_res = await db.execute(select(CurriculumTemplate.title).where(CurriculumTemplate.id == group.curriculum_template_id))
        tpl_title = tpl_res.scalar_one_or_none()

    teacher_id = None
    if group.created_by:
        tp = (await db.execute(
            select(TeacherProfile.id).where(
                or_(TeacherProfile.user_id == group.created_by, TeacherProfile.id == group.created_by)
            )
        )).scalar_one_or_none()
        teacher_id = tp or group.created_by

    return GroupDetailOut(
        id=group.id,
        name=group.name,
        english_level=group.english_level,
        schedule=group.schedule,
        default_homework_time=group.default_homework_time or "20:00",
        current_cycle=current_cycle,
        is_active=group.is_active,
        student_count=len(final_students),
        cycle_completion_percentage=group_cycle_pct,
        start_date=group.start_date,
        curriculum_template_id=group.curriculum_template_id,
        curriculum_template_title=tpl_title,
        assignments=headers,
        students=final_students,
        created_by=group.created_by,
        teacher_id=teacher_id,
    )


@router.get("/my/matrix", response_model=GroupDetailOut)
async def get_my_group_matrix(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Enables authenticated students to view their cohort's Progress Matrix
    (matching Reference Image 3: Student Progress Table with Sticky Left Column).
    """
    # Find student profile
    profile_res = await db.execute(
        select(StudentProfile).where(StudentProfile.user_id == current_user.id)
    )
    profile = profile_res.scalar_one_or_none()
    if not profile or not profile.group_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="You are not currently enrolled in any class group.",
        )

    group = (await db.execute(select(Group).where(Group.id == profile.group_id))).scalar_one_or_none()
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found")

    from app.services.payment_service import enforce_student_payment
    await enforce_student_payment(db, profile.id, action_desc="view cohort progress matrix")

    return await _build_group_detail_out(db, group)


@router.get("/{group_id}/detail", response_model=GroupDetailOut)
async def get_group_detail(
    group_id: str,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """Teacher views full group details, including all students and their assignment completion grid."""
    group = await _resolve_group(db, group_id)
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found")

    if not await _check_group_owner(db, group, current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have access to this group")

    try:
        return await _build_group_detail_out(db, group)
    except Exception as exc:
        logger.exception("Error building group detail for group %s: %s", group_id, exc)
        return GroupDetailOut(
            id=group.id,
            name=group.name,
            english_level=group.english_level,
            schedule=group.schedule,
            default_homework_time=group.default_homework_time or "20:00",
            current_cycle=getattr(group, "current_cycle", 1) or 1,
            is_active=group.is_active,
            student_count=0,
            cycle_completion_percentage=0,
            start_date=group.start_date,
            curriculum_template_id=group.curriculum_template_id,
            curriculum_template_title=None,
            assignments=[],
            students=[],
            created_by=group.created_by,
        )


@router.post("/{group_id}/publish-cycle", response_model=PublishCycleResponse)
async def publish_group_cycle(
    group_id: uuid.UUID,
    body: PublishCycleRequest = PublishCycleRequest(),
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Publishes homework batch for a group and resets active cycle progress:
    1. Archives past cycle assignments (passed deadlines or older cycle numbers).
    2. Increments group.current_cycle += 1.
    3. Activates and assigns target/draft assignments to new cycle with status = PUBLISHED.
    4. Resets active cohort progress for all students to 0 / N Tasks (0%).
    """
    group = (await db.execute(select(Group).where(Group.id == group_id))).scalar_one_or_none()
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found")

    if not await _check_group_owner(db, group, current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have permission to modify this group")

    now_dt = utcnow()
    old_cycle = getattr(group, "current_cycle", 1) or 1
    new_cycle = old_cycle + 1

    # Fetch all assignments for this group
    asgns_res = await db.execute(
        select(Assignment).where(Assignment.group_id == group_id)
    )
    all_group_assignments = asgns_res.scalars().all()

    # Determine target assignments to include in new active cycle
    target_assignments: list[Assignment] = []
    if body.assignment_ids:
        target_ids_set = set(body.assignment_ids)
        target_assignments = [a for a in all_group_assignments if a.id in target_ids_set]
    else:
        # If specific IDs not passed:
        # First priority: All DRAFT assignments for this cohort
        drafts = [a for a in all_group_assignments if a.status == AssignmentStatus.DRAFT]
        if drafts:
            target_assignments = drafts
        else:
            # Fallback: unarchived assignments with future deadline (deadline >= now_dt)
            future_tasks = [
                a for a in all_group_assignments
                if a.status == AssignmentStatus.PUBLISHED and as_utc(a.deadline) >= now_dt
            ]
            target_assignments = future_tasks

    target_ids = {a.id for a in target_assignments}

    # 1. Archive past assignments:
    # All existing assignments for this group with passed deadlines (deadline < now_dt)
    # or older cycle numbers (cycle_number <= old_cycle) that are NOT in target_assignments
    archived_count = 0
    for a in all_group_assignments:
        if a.id not in target_ids:
            if a.status != AssignmentStatus.ARCHIVED:
                if as_utc(a.deadline) < now_dt or (getattr(a, "cycle_number", 1) or 1) <= old_cycle:
                    a.status = AssignmentStatus.ARCHIVED
                    archived_count += 1

    # 2. Increment cohort cycle
    group.current_cycle = new_cycle

    # 3. Assign all target assignments for this session to new_cycle with status = PUBLISHED
    active_count = 0
    for a in target_assignments:
        a.cycle_number = new_cycle
        a.status = AssignmentStatus.PUBLISHED
        if body.new_deadline:
            a.deadline = body.new_deadline
        active_count += 1

    await db.commit()
    await db.refresh(group)

    return PublishCycleResponse(
        success=True,
        group_id=group.id,
        new_cycle=new_cycle,
        active_tasks_count=active_count,
        archived_tasks_count=archived_count,
        message=f"Successfully published Cycle {new_cycle} with {active_count} active tasks. {archived_count} past tasks archived.",
    )


@router.post("/{group_id}/start-cycle", response_model=GroupOut)
async def start_new_homework_cycle(
    group_id: uuid.UUID,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Advances group to a new active homework cycle (e.g. Cycle 1 -> Cycle 2).
    Historical assignments, submissions, grades, and stars remain 100% preserved.
    Current cycle progress resets to 0% for the new cycle until students complete new work.
    """
    group = (await db.execute(select(Group).where(Group.id == group_id))).scalar_one_or_none()
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found")

    if not await _check_group_owner(db, group, current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have permission to modify this group")

    # Delegate to clean cycle publishing to maintain consistent archiving
    now_dt = utcnow()
    old_cycle = getattr(group, "current_cycle", 1) or 1
    new_cycle = old_cycle + 1

    asgns_res = await db.execute(
        select(Assignment).where(Assignment.group_id == group_id)
    )
    for a in asgns_res.scalars().all():
        if a.status != AssignmentStatus.ARCHIVED:
            if as_utc(a.deadline) < now_dt or (getattr(a, "cycle_number", 1) or 1) <= old_cycle:
                a.status = AssignmentStatus.ARCHIVED

    group.current_cycle = new_cycle
    await db.commit()
    await db.refresh(group)
    return await _to_group_out(db, group)


@router.delete("/{group_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_group(
    group_id: str,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """Permanently deletes the group safely."""
    group = await _resolve_group(db, group_id)
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found")

    if False:  # all teachers can manage all groups
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not have access to this group")

    await db.delete(group)
    await db.commit()
    return None
