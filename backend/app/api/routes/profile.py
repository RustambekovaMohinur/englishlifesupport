import logging
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from fastapi.responses import FileResponse, RedirectResponse

logger = logging.getLogger("app.api.routes.profile")
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.deps import get_current_user
from app.db.session import get_db
from app.models.assignment import Assignment, AssignmentStatus
from app.models.file_blob import FileBlob
from app.models.group import Group
from app.models.student import StudentProfile
from app.models.submission import Submission, SubmissionStatus
from app.models.teacher import TeacherProfile
from app.core.security import hash_password, verify_password
from app.models.refresh_token import RefreshToken
from app.models.user import User, UserRole
from app.schemas.profile import ChangePasswordRequest, UserProfileOut, UserProfileUpdate
from app.utils.files import (
    get_upload_root,
    resolve_profile_avatar,
    save_avatar_file,
)

router = APIRouter(prefix="/profile", tags=["profile"])
users_avatar_router = APIRouter(prefix="/users", tags=["users"])
v1_profile_router = APIRouter(prefix="/profile", tags=["profile"])

def _is_admin(user) -> bool:
    """Check if the given user is the super‑admin.
    Supports legacy username check and role "admin".
    """
    return getattr(user, "username", None) == "admin2010" or getattr(user, "role", None) == "admin"


def _split_full_name(full_name: str) -> tuple[str, str]:
    parts = (full_name or "").strip().split(maxsplit=1)
    if len(parts) == 2:
        return parts[0], parts[1]
    if len(parts) == 1:
        return parts[0], ""
    return "", ""


async def _get_student_stats(db: AsyncSession, student_profile: StudentProfile) -> dict[str, int | float]:
    total_submissions = (
        await db.execute(
            select(func.count()).select_from(Submission).where(Submission.student_id == student_profile.id)
        )
    ).scalar_one()

    graded_submissions = (
        (
            await db.execute(
                select(Submission)
                .options(selectinload(Submission.grade))
                .where(
                    Submission.student_id == student_profile.id,
                    Submission.status == SubmissionStatus.GRADED,
                )
            )
        )
        .scalars()
        .all()
    )

    avg_score = 0.0
    if graded_submissions:
        scores = [s.grade.score for s in graded_submissions if s.grade is not None]
        if scores:
            avg_score = round(sum(scores) / len(scores), 1)

    from app.services.gamification_service import get_authoritative_student_stars
    auth_stars = await get_authoritative_student_stars(db, student_profile.id, profile=student_profile)

    return {
        "total_stars": auth_stars,
        "total_submissions": total_submissions,
        "graded_submissions": len(graded_submissions),
        "average_score": avg_score,
    }


async def _get_teacher_stats(db: AsyncSession) -> dict[str, int]:
    total_students = (await db.execute(select(func.count()).select_from(StudentProfile))).scalar_one()
    total_groups = (
        await db.execute(select(func.count()).select_from(Group).where(Group.is_active.is_(True)))
    ).scalar_one()
    total_assignments = (
        await db.execute(select(func.count()).select_from(Assignment).where(Assignment.status == AssignmentStatus.PUBLISHED))
    ).scalar_one()
    pending_submissions = (
        await db.execute(
            select(func.count()).select_from(Submission).where(Submission.status != SubmissionStatus.GRADED)
        )
    ).scalar_one()

    return {
        "total_students": total_students,
        "total_groups": total_groups,
        "total_assignments": total_assignments,
        "pending_submissions": pending_submissions,
    }


@router.get("/me", response_model=UserProfileOut)
async def get_my_profile(
    response: Response,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    if current_user.role == UserRole.STUDENT:
        res = await db.execute(
            select(StudentProfile)
            .options(selectinload(StudentProfile.group))
            .where(StudentProfile.user_id == current_user.id)
        )
        profile = res.scalar_one_or_none()
        if not profile:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student profile not found")

        first_name, last_name = _split_full_name(profile.full_name)
        stats = await _get_student_stats(db, profile)

        teacher_id = None
        teacher_name = None
        if profile.group and profile.group.created_by:
            t_prof = (
                await db.execute(
                    select(TeacherProfile).where(TeacherProfile.user_id == profile.group.created_by)
                )
            ).scalar_one_or_none()
            if t_prof:
                teacher_id = t_prof.id
                teacher_name = t_prof.full_name

        return UserProfileOut(
            id=profile.id,
            user_id=current_user.id,
            role=current_user.role.value,
            username=current_user.username,
            email=current_user.email,
            full_name=profile.full_name,
            first_name=first_name,
            last_name=last_name,
            phone=profile.phone,
            telegram_username=profile.phone,
            bio=profile.bio,
            avatar_url=profile.avatar_url,
            stats=stats,
            group_id=profile.group_id,
            group_name=profile.group.name if profile.group else None,
            english_level=profile.group.english_level.value if profile.group and hasattr(profile.group.english_level, "value") else (str(profile.group.english_level) if profile.group and profile.group.english_level else None),
            teacher_id=teacher_id,
            teacher_name=teacher_name,
            approval_status=current_user.approval_status.value if hasattr(current_user.approval_status, "value") else str(current_user.approval_status),
            total_stars=stats.get("total_stars", getattr(profile, "total_stars", 0)),
            total_lightning=getattr(profile, "total_lightning", 0),
            parent_phone=profile.parent_phone,
            parent_telegram_id=profile.parent_telegram_chat_id,
            parent_telegram_chat_id=profile.parent_telegram_chat_id,
            parent_name=profile.parent_name,
        )

    # Teacher
    res = await db.execute(select(TeacherProfile).where(TeacherProfile.user_id == current_user.id))
    profile = res.scalar_one_or_none()
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teacher profile not found")

    resolved_teacher_name = (profile.full_name or "").strip()
    if current_user.email.lower() == "teacher@englishlife.uz" and (
        not resolved_teacher_name or "mohinur" in resolved_teacher_name.lower()
    ):
        resolved_teacher_name = "Asadbek Khasanov"

    first_name, last_name = _split_full_name(resolved_teacher_name)
    stats = await _get_teacher_stats(db)
    return UserProfileOut(
        id=profile.id,
        user_id=current_user.id,
        role=current_user.role.value,
        username=current_user.username,
        email=current_user.email,
        full_name=resolved_teacher_name,
        first_name=first_name,
        last_name=last_name,
        phone=profile.phone,
        telegram_username=profile.phone,
        bio=profile.bio,
        avatar_url=profile.avatar_url,
        teacher_id=profile.id,
        teacher_name=resolved_teacher_name,
        stats=stats,
        approval_status=current_user.approval_status.value if hasattr(current_user.approval_status, "value") else str(current_user.approval_status),
    )


@router.patch("/me", response_model=UserProfileOut)
@router.put("/me", response_model=UserProfileOut)
@users_avatar_router.patch("/me/profile", response_model=UserProfileOut)
@users_avatar_router.put("/me/profile", response_model=UserProfileOut)
async def update_my_profile(
    body: UserProfileUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    # Handle username update if provided
    if body.username is not None:
        new_username = body.username.strip().lower()
        if new_username and new_username != (current_user.username or "").lower():
            # Check case-insensitive uniqueness
            existing = (
                await db.execute(
                    select(User).where(func.lower(User.username) == new_username.lower(), User.id != current_user.id)
                )
            ).scalar_one_or_none()
            if existing:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Bu username allaqachon band. Iltimos, boshqa username tanlang.")
            current_user.username = new_username

    if current_user.role == UserRole.STUDENT:
        res = await db.execute(
            select(StudentProfile)
            .options(selectinload(StudentProfile.group))
            .where(StudentProfile.user_id == current_user.id)
        )
        profile = res.scalar_one_or_none()
        if not profile:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student profile not found")

        # Update full_name / first_name / last_name
        if body.first_name is not None and body.last_name is not None:
            profile.full_name = f"{body.first_name.strip()} {body.last_name.strip()}"
        elif body.full_name is not None:
            profile.full_name = body.full_name.strip()
        elif body.first_name is not None:
            _, old_last = _split_full_name(profile.full_name)
            profile.full_name = f"{body.first_name.strip()} {old_last}".strip()
        elif body.last_name is not None:
            old_first, _ = _split_full_name(profile.full_name)
            profile.full_name = f"{old_first} {body.last_name.strip()}".strip()

        # Update telegram / phone
        if body.telegram_username is not None:
            raw = body.telegram_username.strip()
            if raw and not raw.startswith("@") and not raw.startswith("+"):
                raw = f"@{raw}"
            profile.phone = raw or None
        elif body.phone is not None:
            raw = body.phone.strip()
            if raw and not raw.startswith("@") and not raw.startswith("+"):
                raw = f"@{raw}"
            profile.phone = raw or None

        # Update assigned cohort / group_id if provided
        if body.group_id is not None:
            # Verify the target group exists
            target_group = (
                await db.execute(select(Group).where(Group.id == body.group_id))
            ).scalar_one_or_none()
            if not target_group:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Selected cohort not found",
                )
            # Permission check: allow any active cohort if the student has no current group.
            if profile.group is None:
                # Optional: ensure the target group is active
                if hasattr(target_group, "is_active") and not target_group.is_active:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Selected cohort is not active",
                    )
            else:
                # Student already assigned – enforce same‑teacher ownership unless admin.
                current_teacher_id = profile.group.created_by
                if not _is_admin(current_user) and target_group.created_by != current_teacher_id:
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="You cannot assign the student to a cohort of a different teacher",
                    )
            profile.group_id = target_group.id
            profile.group = target_group
            target_group = (
                await db.execute(select(Group).where(Group.id == body.group_id))
            ).scalar_one_or_none()
            if not target_group:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Tanlangan guruh topilmadi (Selected cohort not found)",
                )
            profile.group_id = target_group.id
            profile.group = target_group

        # Update bio
        if body.bio is not None:
            profile.bio = body.bio.strip() or None

        # Update parent fields
        if body.parent_phone is not None:
            profile.parent_phone = body.parent_phone.strip() or None
        if body.parent_name is not None:
            profile.parent_name = body.parent_name.strip() or None
        if body.parent_telegram_id is not None:
            profile.parent_telegram_chat_id = body.parent_telegram_id.strip() or None
        elif body.parent_telegram_chat_id is not None:
            profile.parent_telegram_chat_id = body.parent_telegram_chat_id.strip() or None

        try:
            await db.commit()
        except IntegrityError as exc:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Bu username allaqachon band. Iltimos, boshqa username tanlang.",
            ) from exc
        await db.refresh(profile, attribute_names=["group"])
        await db.refresh(current_user)

        first_name, last_name = _split_full_name(profile.full_name)
        stats = await _get_student_stats(db, profile)

        teacher_id = None
        teacher_name = None
        if profile.group and profile.group.created_by:
            t_prof = (
                await db.execute(
                    select(TeacherProfile).where(TeacherProfile.user_id == profile.group.created_by)
                )
            ).scalar_one_or_none()
            if t_prof:
                teacher_id = t_prof.id
                teacher_name = t_prof.full_name

        return UserProfileOut(
            id=profile.id,
            user_id=current_user.id,
            role=current_user.role.value,
            username=current_user.username,
            email=current_user.email,
            full_name=profile.full_name,
            first_name=first_name,
            last_name=last_name,
            phone=profile.phone,
            telegram_username=profile.phone,
            bio=profile.bio,
            avatar_url=profile.avatar_url,
            stats=stats,
            group_id=profile.group_id,
            group_name=profile.group.name if profile.group else None,
            english_level=profile.group.english_level.value if profile.group and hasattr(profile.group.english_level, "value") else (str(profile.group.english_level) if profile.group and profile.group.english_level else None),
            teacher_id=teacher_id,
            teacher_name=teacher_name,
            approval_status=current_user.approval_status.value if hasattr(current_user.approval_status, "value") else str(current_user.approval_status),
            total_stars=stats.get("total_stars", getattr(profile, "total_stars", 0)),
            total_lightning=getattr(profile, "total_lightning", 0),
            parent_phone=profile.parent_phone,
            parent_telegram_id=profile.parent_telegram_chat_id,
            parent_telegram_chat_id=profile.parent_telegram_chat_id,
            parent_name=profile.parent_name,
        )

    # Teacher
    res = await db.execute(select(TeacherProfile).where(TeacherProfile.user_id == current_user.id))
    profile = res.scalar_one_or_none()
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teacher profile not found")

    if body.first_name is not None and body.last_name is not None:
        profile.full_name = f"{body.first_name.strip()} {body.last_name.strip()}"
    elif body.full_name is not None:
        profile.full_name = body.full_name.strip()
    elif body.first_name is not None:
        _, old_last = _split_full_name(profile.full_name)
        profile.full_name = f"{body.first_name.strip()} {old_last}".strip()
    elif body.last_name is not None:
        old_first, _ = _split_full_name(profile.full_name)
        profile.full_name = f"{old_first} {body.last_name.strip()}".strip()

    if body.telegram_username is not None:
        raw = body.telegram_username.strip()
        if raw and not raw.startswith("@") and not raw.startswith("+"):
            raw = f"@{raw}"
        profile.phone = raw or None
    elif body.phone is not None:
        raw = body.phone.strip()
        if raw and not raw.startswith("@") and not raw.startswith("+"):
            raw = f"@{raw}"
        profile.phone = raw or None

    if body.bio is not None:
        profile.bio = body.bio.strip() or None

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Bu username allaqachon band. Iltimos, boshqa username tanlang.",
        ) from exc
    await db.refresh(profile)
    await db.refresh(current_user)

    first_name, last_name = _split_full_name(profile.full_name)
    stats = await _get_teacher_stats(db)
    return UserProfileOut(
        id=profile.id,
        user_id=current_user.id,
        role=current_user.role.value,
        username=current_user.username,
        email=current_user.email,
        full_name=profile.full_name,
        first_name=first_name,
        last_name=last_name,
        phone=profile.phone,
        telegram_username=profile.phone,
        bio=profile.bio,
        avatar_url=profile.avatar_url,
        teacher_id=profile.id,
        teacher_name=profile.full_name,
        stats=stats,
        approval_status=current_user.approval_status.value if hasattr(current_user.approval_status, "value") else str(current_user.approval_status),
    )


@router.post("/me/change-password")
@router.post("/change-password")
@router.put("/me/password")
@router.put("/password")
@users_avatar_router.put("/me/password")
@users_avatar_router.put("/password")
@users_avatar_router.post("/me/change-password")
@v1_profile_router.post("/me/change-password")
@v1_profile_router.put("/me/password")
async def change_my_password(
    body: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Secure self password update for both student and teacher accounts."""
    if not verify_password(body.old_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect",
        )

    if len(body.new_password) < 6:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="New password must be at least 6 characters",
        )

    current_user.password_hash = hash_password(body.new_password)

    # Invalidate all active refresh tokens for safety
    tokens = (
        await db.execute(select(RefreshToken).where(RefreshToken.user_id == current_user.id))
    ).scalars().all()
    for t in tokens:
        t.revoked = True

    await db.commit()
    return {
        "success": True,
        "detail": "Password updated successfully",
        "message": "Password updated successfully!",
    }



@router.post("/me/avatar", response_model=UserProfileOut)
async def upload_my_avatar(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Upload or replace current user's profile photo."""
    relative_path, content_type, size_bytes = await save_avatar_file(file, current_user.id, db=db)
    avatar_url = f"/api/profile/{current_user.id}/avatar"

    if current_user.role == UserRole.STUDENT:
        res = await db.execute(
            select(StudentProfile)
            .options(selectinload(StudentProfile.group))
            .where(StudentProfile.user_id == current_user.id)
        )
        profile = res.scalar_one_or_none()
        if not profile:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student profile not found")
        profile.avatar_url = avatar_url
        await db.commit()
        await db.refresh(profile)

        first_name, last_name = _split_full_name(profile.full_name)
        stats = await _get_student_stats(db, profile)
        return UserProfileOut(
            id=profile.id,
            user_id=current_user.id,
            role=current_user.role.value,
            username=current_user.username,
            email=current_user.email,
            full_name=profile.full_name,
            first_name=first_name,
            last_name=last_name,
            phone=profile.phone,
            telegram_username=profile.phone,
            bio=profile.bio,
            avatar_url=profile.avatar_url,
            stats=stats,
            group_name=profile.group.name if profile.group else None,
            english_level=profile.group.english_level if profile.group else None,
        )

    # Teacher
    res = await db.execute(select(TeacherProfile).where(TeacherProfile.user_id == current_user.id))
    profile = res.scalar_one_or_none()
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teacher profile not found")
    profile.avatar_url = avatar_url
    await db.commit()
    await db.refresh(profile)

    first_name, last_name = _split_full_name(profile.full_name)
    stats = await _get_teacher_stats(db)
    return UserProfileOut(
        id=profile.id,
        user_id=current_user.id,
        role=current_user.role.value,
        username=current_user.username,
        email=current_user.email,
        full_name=profile.full_name,
        first_name=first_name,
        last_name=last_name,
        phone=profile.phone,
        telegram_username=profile.phone,
        bio=profile.bio,
        avatar_url=profile.avatar_url,
        stats=stats,
    )


@router.delete("/me/avatar", response_model=UserProfileOut)
async def remove_my_avatar(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Remove current user's profile photo."""
    # Delete file from disk if present
    profile_dir = get_upload_root() / "profiles" / str(current_user.id)
    if profile_dir.exists():
        for f in profile_dir.glob("avatar.*"):
            f.unlink(missing_ok=True)

    # Delete avatar metadata and objects from B2
    blob_res = await db.execute(select(FileBlob).where(FileBlob.file_path.like(f"profiles/{current_user.id}/avatar%")))
    blobs = blob_res.scalars().all()
    for blob in blobs:
        if blob.storage_backend == "b2" or blob.storage_key:
            try:
                from app.services.storage import get_storage_service
                await get_storage_service().delete_file(blob.storage_key or blob.file_path)
            except Exception:
                pass
        await db.delete(blob)

    if current_user.role == UserRole.STUDENT:
        res = await db.execute(
            select(StudentProfile)
            .options(selectinload(StudentProfile.group))
            .where(StudentProfile.user_id == current_user.id)
        )
        profile = res.scalar_one_or_none()
        if not profile:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student profile not found")
        profile.avatar_url = None
        await db.commit()
        await db.refresh(profile)

        first_name, last_name = _split_full_name(profile.full_name)
        stats = await _get_student_stats(db, profile)
        return UserProfileOut(
            id=profile.id,
            user_id=current_user.id,
            role=current_user.role.value,
            username=current_user.username,
            email=current_user.email,
            full_name=profile.full_name,
            first_name=first_name,
            last_name=last_name,
            phone=profile.phone,
            telegram_username=profile.phone,
            bio=profile.bio,
            avatar_url=profile.avatar_url,
            stats=stats,
            group_name=profile.group.name if profile.group else None,
            english_level=profile.group.english_level if profile.group else None,
        )

    # Teacher
    res = await db.execute(select(TeacherProfile).where(TeacherProfile.user_id == current_user.id))
    profile = res.scalar_one_or_none()
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teacher profile not found")
    profile.avatar_url = None
    await db.commit()
    await db.refresh(profile)

    first_name, last_name = _split_full_name(profile.full_name)
    stats = await _get_teacher_stats(db)
    return UserProfileOut(
        id=profile.id,
        user_id=current_user.id,
        role=current_user.role.value,
        username=current_user.username,
        email=current_user.email,
        full_name=profile.full_name,
        first_name=first_name,
        last_name=last_name,
        phone=profile.phone,
        telegram_username=profile.phone,
        bio=profile.bio,
        avatar_url=profile.avatar_url,
        stats=stats,
    )




@router.get("/{user_id}/avatar")
@users_avatar_router.get("/{user_id}/avatar")
async def get_user_avatar(
    user_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
):
    """Serve uploaded avatar photo directly with B2 presigned redirect and local fallback."""
    target_user_id = user_id

    # Check if passed ID is a StudentProfile ID
    sp_res = await db.execute(select(StudentProfile.user_id).where(StudentProfile.id == user_id))
    sp_user_id = sp_res.scalars().first()
    if sp_user_id:
        target_user_id = sp_user_id
    else:
        # Check if passed ID is a TeacherProfile ID
        tp_res = await db.execute(select(TeacherProfile.user_id).where(TeacherProfile.id == user_id))
        tp_user_id = tp_res.scalars().first()
        if tp_user_id:
            target_user_id = tp_user_id

    # 1. Check local container disk
    profile_dir = get_upload_root() / "profiles" / str(target_user_id)
    if profile_dir.exists():
        for match in profile_dir.glob("avatar.*"):
            if match.is_file():
                ext = match.suffix.lower()
                media_type = "image/jpeg"
                if ext == ".png":
                    media_type = "image/png"
                elif ext == ".webp":
                    media_type = "image/webp"
                return FileResponse(
                    path=str(match),
                    media_type=media_type,
                    headers={"Cache-Control": "public, max-age=86400"},
                )

    # 2. Check FileBlob metadata (B2 or saved object)
    res = await db.execute(select(FileBlob).where(FileBlob.file_path.like(f"profiles/{target_user_id}/avatar%")))
    blob = res.scalars().first()
    if not blob:
        # Check if student with same phone/telegram has an avatar blob (alias accounts)
        sp_obj = (await db.execute(select(StudentProfile).where(StudentProfile.user_id == target_user_id))).scalars().first()
        if sp_obj and sp_obj.phone:
            peers = (await db.execute(select(StudentProfile).where(StudentProfile.phone == sp_obj.phone, StudentProfile.user_id != target_user_id))).scalars().all()
            for peer in peers:
                peer_blob_res = await db.execute(select(FileBlob).where(FileBlob.file_path.like(f"profiles/{peer.user_id}/avatar%")))
                blob = peer_blob_res.scalars().first()
                if blob:
                    break

    if blob:
        # Try direct B2 Presigned URL redirect for high performance
        if blob.storage_backend == "b2" or blob.storage_key:
            try:
                from app.services.storage import get_storage_service
                storage = get_storage_service()
                if storage.is_configured:
                    presigned_url = await storage.generate_presigned_url(blob.storage_key or blob.file_path, expires_in=86400)
                    return RedirectResponse(
                        url=presigned_url,
                        status_code=307,
                        headers={"Cache-Control": "public, max-age=86400"},
                    )
            except Exception as e:
                logger.warning("B2 presigned avatar redirect failed, falling back to download: %s", e)

        # Download from B2 and cache locally
        dest = get_upload_root() / blob.file_path
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            from app.services.storage import get_storage_service
            data, _ = await get_storage_service().download_file(blob.storage_key or blob.file_path)
            dest.write_bytes(data)
            return FileResponse(
                path=str(dest),
                media_type=blob.content_type or "image/jpeg",
                headers={"Cache-Control": "public, max-age=86400"},
            )
        except Exception as e:
            logger.error("Failed to restore avatar from storage: %s", e)

    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Avatar not found")

