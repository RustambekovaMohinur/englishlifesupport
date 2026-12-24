import asyncio
import json
import logging
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

logger = logging.getLogger(__name__)

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status, BackgroundTasks
from fastapi.responses import FileResponse, RedirectResponse
from sqlalchemy import and_, delete, func, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.deps import get_current_student_profile, get_current_user, require_teacher
from app.db.session import get_db
from app.models.file_blob import FileBlob
from app.models.assignment import Assignment, AssignmentStatus
from app.models.group import Group
from app.models.grade import Grade
from app.services.storage import get_storage_service
from app.services.payment_service import enforce_student_payment
from app.models.teacher import TeacherProfile
from app.models.student import StudentProfile
from app.models.submission import (
    Submission,
    SubmissionComment,
    SubmissionCorrection,
    SubmissionStatus,
)
from app.models.submission_ai_feedback import AIEvaluationStatus, SubmissionAIFeedback
from app.models.user import User, UserRole
from app.models.gamification import StarTransaction, StarTransactionReason
from app.models.vocabulary import VocabularyAssignment, VocabularyAttempt
from app.schemas.submission import (
    DuplicateCompareOut,
    GradeCreate,
    GradeOut,
    MarkCheatedRequest,
    PaginatedSubmissions,
    SubmissionAIFeedbackOut,
    SubmissionCommentCreate,
    SubmissionCommentOut,
    SubmissionCompareItem,
    SubmissionCorrectionCreate,
    SubmissionCorrectionOut,
    SubmissionOut,
    VocabAttemptOut,
)
from app.services.ai_evaluation import evaluate_submission_background
from app.services.gamification_service import (
    award_lightning,
    award_stars,
    award_xp,
    check_and_award_perfect_week,
    check_comeback_achievement,
    is_assignment_locked_for_student,
    unlock_achievement,
    update_student_streak,
)
from app.utils.datetimes import as_utc, ensure_utc, utcnow
from app.utils.files import (
    process_submission_file_concurrent,
    process_submission_image_concurrent,
    record_file_blob,
    resolve_submission_file,
    resolve_submission_file_async,
    save_submission_file,
)

router = APIRouter(prefix="/submissions", tags=["submissions"])


def _is_admin(user) -> bool:
    return getattr(user, "username", None) == "admin2010" or getattr(user, "role", None) == "admin"


def _teacher_group_filter(current_user: User):
    """
    Returns True unconditionally for any authenticated teacher.
    """
    return true()


async def _authorize_submission_access(submission: Submission, current_user: User, db: AsyncSession) -> None:
    """
    Super Admin and teachers may access any submission across all cohorts.
    A student may only access their own.
    """
    if _is_admin(current_user) or current_user.role == UserRole.TEACHER:
        return

    result = await db.execute(select(StudentProfile).where(StudentProfile.id == submission.student_id))
    student = result.scalar_one_or_none()
    if student is None or student.user_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Sizda ushbu topshiriq yoki rasmni ko'rish huquqi yo'q.",
        )


from app.models.submission import (
    Submission,
    SubmissionComment,
    SubmissionCorrection,
    SubmissionImage,
    SubmissionStatus,
)
from app.schemas.submission import (
    GradeCreate,
    GradeOut,
    PaginatedSubmissions,
    SubmissionCommentCreate,
    SubmissionCommentOut,
    SubmissionCorrectionCreate,
    SubmissionCorrectionOut,
    SubmissionImageOut,
    SubmissionOut,
)


def _detect_audio_mime_type(filename: str = "", default_mime: str = "") -> str:
    fn = (filename or "").lower().split("?")[0].split("#")[0]
    dm = (default_mime or "").lower()
    if fn.endswith(".m4a") or "m4a" in dm or fn.endswith(".mp4"):
        return "audio/mp4"
    if fn.endswith(".webm") or "webm" in dm:
        return "audio/webm"
    if fn.endswith(".mp3") or "mp3" in dm or "mpeg" in dm:
        return "audio/mpeg"
    if fn.endswith(".wav") or "wav" in dm:
        return "audio/wav"
    if fn.endswith(".ogg") or "ogg" in dm or fn.endswith(".oga"):
        return "audio/ogg"
    if fn.endswith(".aac") or "aac" in dm:
        return "audio/aac"
    if fn.endswith(".flac") or "flac" in dm:
        return "audio/flac"
    if fn.endswith(".opus") or "opus" in dm:
        return "audio/opus"
    if fn.endswith(".3gp") or "3gp" in dm:
        return "audio/3gpp"
    if "audio" in dm:
        return default_mime
    return default_mime or "application/octet-stream"


def _detect_file_mime_type(filename: str = "", default_mime: str = "") -> str:
    fn = (filename or "").lower().split("?")[0].split("#")[0]
    dm = (default_mime or "").lower()
    if fn.endswith(".jpg") or fn.endswith(".jpeg") or fn.endswith(".jfif") or "jpeg" in dm or "jpg" in dm:
        return "image/jpeg"
    if fn.endswith(".png") or "png" in dm:
        return "image/png"
    if fn.endswith(".webp") or "webp" in dm:
        return "image/webp"
    if fn.endswith(".gif") or "gif" in dm:
        return "image/gif"
    if fn.endswith(".heic") or fn.endswith(".heif") or "heic" in dm or "heif" in dm:
        return "image/heic"
    if fn.endswith(".avif") or "avif" in dm:
        return "image/avif"
    if fn.endswith(".svg") or "svg" in dm:
        return "image/svg+xml"
    if fn.endswith(".bmp") or "bmp" in dm:
        return "image/bmp"
    if fn.endswith(".pdf") or "pdf" in dm:
        return "application/pdf"
    if fn.endswith(".txt") or "text/plain" in dm:
        return "text/plain"
    if fn.endswith(".docx"):
        return "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    if fn.endswith(".doc"):
        return "application/msword"
    if fn.endswith(".pptx"):
        return "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    if fn.endswith(".xlsx"):
        return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    audio_type = _detect_audio_mime_type(filename, default_mime)
    if audio_type != "application/octet-stream":
        return audio_type
    return default_mime or "application/octet-stream"


def _sniff_image_mime_from_path(file_path, fallback_mime: str) -> str:
    """Detects real image, audio, or PDF MIME type from file magic bytes so browsers always decode accurately."""
    try:
        with open(file_path, "rb") as f:
            head = f.read(16)
        if head.startswith(b"\xff\xd8\xff"):
            return "image/jpeg"
        if head.startswith(b"\x89PNG\r\n\x1a\n"):
            return "image/png"
        if head.startswith(b"GIF87a") or head.startswith(b"GIF89a"):
            return "image/gif"
        if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
            return "image/webp"
        if head.startswith(b"BM"):
            return "image/bmp"
        if head.startswith(b"%PDF"):
            return "application/pdf"
        if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WAVE":
            return "audio/wav"
        if head.startswith(b"\x1a\x45\xdf\xa3"):
            return "audio/webm"
        if head.startswith(b"OggS"):
            return "audio/ogg"
        if head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0):
            return "audio/mpeg"
        if len(head) >= 12 and head[4:8] == b"ftyp":
            brand = head[8:16]
            if any(tag in brand for tag in (b"heic", b"heix", b"mif1", b"msf1")):
                return "image/heic"
            if b"avif" in brand:
                return "image/avif"
            if any(tag in brand for tag in (b"M4A", b"mp42", b"isom", b"3gp", b"qt")):
                return "audio/mp4"
    except Exception:
        pass
    if fallback_mime and fallback_mime != "application/octet-stream" and "/" in fallback_mime:
        return fallback_mime
    return fallback_mime or "application/octet-stream"


async def _get_submission_minimal_or_404(submission_id: uuid.UUID, db: AsyncSession) -> Submission:
    """Lightweight primary-key lookup without heavy selectinloads — used for fast media/image streaming."""
    sub = (await db.execute(select(Submission).where(Submission.id == submission_id))).scalar_one_or_none()
    if sub is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found")
    return sub


def _submission_to_out(
    sub: Submission,
    vocab_attempt: VocabAttemptOut | None = None,
    hide_duplicate_flags: bool = False,
) -> SubmissionOut:
    grade_out = None
    if sub.grade:
        grade_out = GradeOut(
            id=sub.grade.id,
            score=sub.grade.score,
            feedback=sub.grade.feedback,
            stars=sub.grade.stars,
            graded_at=sub.grade.graded_at,
        )
    corrections_out = [
        SubmissionCorrectionOut(
            id=c.id,
            submission_id=c.submission_id,
            teacher_id=c.teacher_id,
            selected_text=c.selected_text,
            correction=c.correction,
            comment=c.comment,
            error_type=c.error_type,
            created_at=c.created_at,
        )
        for c in (getattr(sub, "corrections", None) or [])
    ]
    comments_out = [
        SubmissionCommentOut(
            id=c.id,
            submission_id=c.submission_id,
            teacher_id=c.teacher_id,
            comment=c.comment,
            created_at=c.created_at,
        )
        for c in (getattr(sub, "comments", None) or [])
    ]
    images_out = []
    for img in (getattr(sub, "images", None) or []):
        # Always serve through first-party authenticated API route so browser never hits net::ERR_BLOCKED on raw B2 URLs
        final_url = f"/api/v1/submissions/{sub.id}/images/{img.id}"

        images_out.append(
            SubmissionImageOut(
                id=img.id,
                file_path=img.file_path or "",
                original_name=img.file_original_name or "scan.jpg",
                file_size=img.file_size_bytes or 0,
                order_index=img.order_index or 0,
                created_at=img.created_at,
                url=final_url,
                file_url=final_url,
            )
        )
    ai_fb = getattr(sub, "ai_feedback", None)
    ai_feedback_out = None
    if ai_fb is not None:
        ai_feedback_out = SubmissionAIFeedbackOut(
            id=ai_fb.id,
            submission_id=ai_fb.submission_id,
            assignment_type=ai_fb.assignment_type,
            band_score=ai_fb.band_score,
            scaled_score_10=ai_fb.scaled_score_10,
            overall_feedback=ai_fb.overall_feedback,
            criteria_scores=ai_fb.criteria_scores,
            strengths=ai_fb.strengths,
            areas_for_improvement=ai_fb.areas_for_improvement,
            detailed_corrections=ai_fb.detailed_corrections,
            transcription=ai_fb.transcription,
            status=ai_fb.status,
            error_message=ai_fb.error_message,
            created_at=ai_fb.created_at,
            updated_at=ai_fb.updated_at,
        )

    orig_student_name = None
    if getattr(sub, "duplicate_of", None) and sub.duplicate_of.student:
        orig_student_name = sub.duplicate_of.student.full_name

    primary_file_url = f"/api/v1/submissions/{sub.id}/file" if sub.file_path else None

    expose_dup = not hide_duplicate_flags

    extracted_proofs: str | None = None
    if sub.text_answer and "--- Proofs & Evidence Notes ---" in sub.text_answer:
        parts = sub.text_answer.split("--- Proofs & Evidence Notes ---", 1)
        if len(parts) == 2 and parts[1].strip():
            extracted_proofs = parts[1].strip()

    return SubmissionOut(
        id=sub.id,
        assignment_id=sub.assignment_id,
        assignment_title=sub.assignment.title if sub.assignment else "",
        student_id=sub.student_id,
        student_name=sub.student.full_name if sub.student else "",
        text_answer=sub.text_answer,
        proofs_notes=extracted_proofs,
        file_url=primary_file_url,
        file_original_name=sub.file_original_name,
        images=images_out,
        attachments=images_out,
        status=sub.status.value,
        is_late=bool(
            sub.status == SubmissionStatus.LATE
            or (sub.assignment and ensure_utc(sub.submitted_at) > ensure_utc(sub.assignment.deadline))
        ),
        is_relevant=getattr(sub, "is_relevant", True),
        submitted_at=sub.submitted_at,
        grade=grade_out,
        ai_feedback=ai_feedback_out,
        vocab_attempt=vocab_attempt,
        corrections=corrections_out,
        comments=comments_out,
        image_hash=getattr(sub, "image_hash", None),
        file_sha256=getattr(sub, "file_sha256", None),
        is_suspicious=bool(getattr(sub, "is_suspicious", False)) if expose_dup else False,
        similarity_score=getattr(sub, "similarity_score", None) if expose_dup else None,
        duplicate_of_submission_id=getattr(sub, "duplicate_of_submission_id", None) if expose_dup else None,
        flag_reason=getattr(sub, "flag_reason", None) if expose_dup else None,
        original_student_name=orig_student_name if expose_dup else None,
        tab_switch_count=getattr(sub, "tab_switch_count", 0) or 0,
        ai_evaluation_json=getattr(sub, "ai_evaluation_json", None),
        ai_grade_suggested=getattr(sub, "ai_grade_suggested", None),
        ai_evaluated_at=getattr(sub, "ai_evaluated_at", None),
        audio_transcript=getattr(sub, "audio_transcript", None),
        speaking_metrics_json=getattr(sub, "speaking_metrics_json", None),
        ai_speaking_evaluation_json=getattr(sub, "ai_speaking_evaluation_json", None),
        verification_code=getattr(sub, "verification_code", None),
        verification_code_matched=getattr(sub, "verification_code_matched", None),
        tampering_detected=bool(getattr(sub, "tampering_detected", False)),
    )


@router.post("", response_model=SubmissionOut, status_code=status.HTTP_201_CREATED)
@router.post("/", response_model=SubmissionOut, status_code=status.HTTP_201_CREATED)
async def submit_homework(
    background_tasks: BackgroundTasks,
    assignment_id: str = Form(...),
    text_answer: str | None = Form(default=None),
    content: str | None = Form(default=None),
    proofs_notes: str | None = Form(default=None),
    file: UploadFile | None = File(default=None),
    voice_file: UploadFile | None = File(default=None),
    audio_file: UploadFile | None = File(default=None),
    audio: UploadFile | None = File(default=None),
    doc_file: UploadFile | None = File(default=None),
    document_file: UploadFile | None = File(default=None),
    images: list[UploadFile] | None = File(default=None),
    image: UploadFile | None = File(default=None),
    image_files: list[UploadFile] | None = File(default=None),
    photos: list[UploadFile] | None = File(default=None),
    photo: UploadFile | None = File(default=None),
    storage_url: str | None = Form(default=None),
    file_url: str | None = Form(default=None),
    voice_url: str | None = Form(default=None),
    file_name: str | None = Form(default=None),
    file_type: str | None = Form(default=None),
    file_size_bytes: int | None = Form(default=None),
    tab_switch_count: int = Form(default=0),
    blur_count: int = Form(default=0),
    copy_paste_count: int = Form(default=0),
    verification_code: str | None = Form(default=None),
    profile: StudentProfile = Depends(get_current_student_profile),
    db: AsyncSession = Depends(get_db),
):
    """
    Student submits (or resubmits, before the deadline) homework for an
    assignment belonging to their own group. Text, file, audio, and/or up to 10 images accepted.
    Image #11 rejected with 400.
    """
    # Accept UUID string and parse cleanly
    clean_id = str(assignment_id).strip().strip("'\"")
    try:
        assignment_uuid = uuid.UUID(clean_id)
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid assignment_id format: '{assignment_id}'. Expected a valid UUID.",
        ) from exc

    assignment = (await db.execute(select(Assignment).where(Assignment.id == assignment_uuid))).scalar_one_or_none()
    if assignment is None or assignment.status != AssignmentStatus.PUBLISHED:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")
    from app.api.routes.assignments import _is_student_allowed_for_assignment

    if not _is_student_allowed_for_assignment(assignment, profile):
        # A student may only submit to assignments for their own group (or shared all-groups assignments).
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This assignment is not for your group")

    # Enforce strict payment verification gate (Click & Payme)
    await enforce_student_payment(db, profile.id, action_desc="submit homework")

    now = ensure_utc(utcnow())
    is_late = ensure_utc(assignment.deadline) < now

    # Enforce sequential task lock and curriculum unlock date strictly on backend
    # Overdue/past deadline coursework is permitted to allow students to catch up, but unreleased lessons are strictly 403
    is_locked, lock_reason = await is_assignment_locked_for_student(db, assignment_uuid, profile.id)
    is_future_unreleased = bool(assignment.unlock_at and now < ensure_utc(assignment.unlock_at))
    if is_future_unreleased or (is_locked and not is_late):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Task is locked: {lock_reason or 'This lesson has not been unlocked yet.'}",
        )

    # Harmonize text answer from content or text_answer + optional explicit proofs_notes
    raw_text = (content or text_answer or "").strip() or None
    clean_proofs = (proofs_notes or "").strip() or None
    if clean_proofs:
        if raw_text:
            if "--- Proofs & Evidence Notes ---" not in raw_text:
                raw_text = f"{raw_text}\n\n--- Proofs & Evidence Notes ---\n{clean_proofs}"
        else:
            raw_text = f"--- Proofs & Evidence Notes ---\n{clean_proofs}"

    # Collect and validate all image uploads across all potential form field keys
    all_images: list[UploadFile] = []
    for img_group in [images, image_files, photos]:
        if img_group:
            for img in img_group:
                if img and getattr(img, "filename", None) and len(img.filename.strip()) > 0:
                    all_images.append(img)
    for single_img in [image, photo]:
        if single_img and getattr(single_img, "filename", None) and len(single_img.filename.strip()) > 0:
            if single_img not in all_images:
                all_images.append(single_img)

    # Multi-modal file resolution: check audio_file, voice_file, audio, document_file, doc_file
    primary_file: UploadFile | None = None
    for candidate in [audio_file, voice_file, audio, document_file, doc_file]:
        if candidate is not None and getattr(candidate, "filename", None) and len(candidate.filename.strip()) > 0:
            primary_file = candidate
            break

    # If no audio or doc, check general file
    if primary_file is None and file is not None and getattr(file, "filename", None) and len(file.filename.strip()) > 0:
        if not all_images:
            primary_file = file
        else:
            # If all_images is present, only treat 'file' as primary if it's NOT the first photo passed for legacy compatibility
            first_img = all_images[0]
            is_same = (
                file.filename == first_img.filename and
                getattr(file, "size", None) == getattr(first_img, "size", None)
            )
            if not is_same:
                primary_file = file

    valid_images = all_images[:10]
    if len(all_images) > 10:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Maximum 10 images allowed per submission",
        )

    ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".jfif", ".png", ".webp", ".gif", ".svg", ".bmp", ".heic", ".heif", ".avif"}
    ALLOWED_IMAGE_MIMES = {
        "image/jpeg", "image/pjpeg", "image/png", "image/x-png", "image/webp",
        "image/gif", "image/svg+xml", "image/bmp", "image/heic", "image/heif", "image/avif",
    }
    ALLOWED_AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".ogg", ".webm", ".aac", ".flac", ".opus", ".oga", ".weba", ".3gp"}
    ALLOWED_AUDIO_MIMES = {
        "audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav",
        "audio/m4a", "audio/x-m4a", "audio/mp4", "audio/webm",
        "audio/ogg", "audio/aac", "audio/flac", "audio/opus",
        "audio/3gpp", "video/webm", "video/mp4",
    }
    ALLOWED_DOC_EXTS = {".pdf", ".docx", ".doc", ".txt", ".rtf", ".odt", ".pptx", ".ppt", ".xlsx", ".xls", ".csv"}
    ALLOWED_DOC_MIMES = {
        "application/pdf", "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "text/plain", "application/rtf", "application/vnd.oasis.opendocument.text",
        "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "text/csv", "application/csv",
    }

    # Image attachments validation
    for img in valid_images:
        ext = Path(img.filename or "").suffix.lower()
        mime = (img.content_type or "").split(";")[0].strip().lower()
        if ext not in ALLOWED_IMAGE_EXTS and mime not in ALLOWED_IMAGE_MIMES and not mime.startswith("image/"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Faqat rasm formatidagi fayllar qabul qilinadi (JPEG, PNG, WebP, HEIC). '{img.filename}' qabul qilinmaydi.",
            )

    # Validate primary_file (if provided): can be image, voice audio, or document (PDF/DOCX)
    if primary_file is not None:
        p_name = (primary_file.filename or "").lower()
        p_ext = Path(primary_file.filename or "").suffix.lower()
        p_mime = (primary_file.content_type or "").split(";")[0].strip().lower()

        is_p_img = p_ext in ALLOWED_IMAGE_EXTS or p_mime in ALLOWED_IMAGE_MIMES or p_mime.startswith("image/")
        is_p_audio = (
            p_ext in ALLOWED_AUDIO_EXTS
            or p_mime in ALLOWED_AUDIO_MIMES
            or p_mime.startswith("audio/")
            or "voice" in p_name
            or "audio" in p_name
            or p_name == "blob"
            or "recording" in p_name
        )
        is_p_doc = p_ext in ALLOWED_DOC_EXTS or p_mime in ALLOWED_DOC_MIMES or p_mime.startswith("text/") or "document" in p_mime or "pdf" in p_mime

        if not is_p_img and not is_p_audio and not is_p_doc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Fayl formati qabul qilinmaydi ('{primary_file.filename}'). Faqat rasm (JPEG, PNG, WebP), audio (MP3, WAV, WebM) yoki hujjatlar (PDF, DOCX) qabul qilinadi.",
            )

        # Normalize filename if it is "blob" or empty
        now_ts = int(utcnow().timestamp())
        if not primary_file.filename or primary_file.filename.lower() in ("blob", "audio", "recording", "voice"):
            if is_p_audio:
                ext = ".webm" if "webm" in p_mime else (".m4a" if "mp4" in p_mime or "m4a" in p_mime else ".mp3")
                primary_file.filename = f"voice_recording_{now_ts}{ext}"
            elif is_p_img:
                primary_file.filename = f"homework_image_{now_ts}.jpg"
            elif is_p_doc:
                primary_file.filename = f"homework_document_{now_ts}.pdf"

    direct_storage_url = (storage_url or file_url or voice_url or "").strip() or None

    if not raw_text and not primary_file and not valid_images and not direct_storage_url:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Provide a text answer, file, voice audio, or images")

    now = utcnow()

    curr_cycle = getattr(assignment, "cycle_number", 1) or 1

    # Query for existing submission for this student, assignment, and cycle
    stmt = (
        select(Submission)
        .options(selectinload(Submission.grade))
        .where(
            Submission.assignment_id == assignment_uuid,
            Submission.student_id == profile.id,
            Submission.cycle_number == curr_cycle,
        )
        .order_by(Submission.is_archived.asc(), Submission.submitted_at.desc(), Submission.id.desc())
        .limit(1)
    )
    existing = (await db.execute(stmt)).scalars().first()

    sub_id = existing.id if existing else uuid.uuid4()
    is_new_submission = existing is None

    # Step 1: Concurrently process and upload ALL files (audio, doc, and up to 10 images) in parallel
    upload_tasks = []
    has_primary = primary_file is not None
    if has_primary:
        upload_tasks.append(process_submission_file_concurrent(primary_file, profile.id))

    for idx, img in enumerate(valid_images):
        upload_tasks.append(process_submission_image_concurrent(img, sub_id, idx))

    upload_results = []
    if upload_tasks:
        try:
            upload_results = await asyncio.gather(*upload_tasks)
        except HTTPException:
            raise
        except Exception as e:
            logger.exception("Failed during concurrent storage upload: %s", e)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Fayl yoki rasmlarni serverga yuklashda xatolik yuz berdi. Iltimos qayta urinib ko'ring.",
            ) from e

    primary_res = upload_results[0] if has_primary else None
    image_results = upload_results[1:] if has_primary else upload_results

    # Retain existing files if no new file is uploaded
    file_path = existing.file_path if existing else None
    file_original_name = existing.file_original_name if existing else None
    file_content_type = existing.file_content_type if existing else None
    file_size = existing.file_size_bytes if existing else None

    if direct_storage_url:
        file_path = direct_storage_url
        file_original_name = file_name or "voice_recording.webm"
        file_content_type = file_type or "audio/webm"
        file_size = file_size_bytes or 0
        await record_file_blob(db, file_path, file_size, file_content_type, file_original_name, storage_backend="b2")
    elif primary_res is not None:
        file_path, file_original_name, file_content_type, file_size, backend_used = primary_res
        pri_disk_data: bytes | None = None
        if backend_used != "b2":
            try:
                from app.utils.files import get_upload_root as _get_up_root
                p_disk = _get_up_root() / file_path
                if p_disk.is_file():
                    pri_disk_data = p_disk.read_bytes()
            except Exception:
                pri_disk_data = None
        await record_file_blob(
            db, file_path, file_size, file_content_type, file_original_name,
            storage_backend=backend_used, data=pri_disk_data,
        )
    elif image_results:
        # If new images are submitted, clear old primary file reference so old doc doesn't linger
        file_path = None
        file_original_name = None
        file_content_type = None
        file_size = None

    is_late = ensure_utc(assignment.deadline) < now
    submission_status = SubmissionStatus.LATE if is_late else SubmissionStatus.SUBMITTED

    # If text_answer/content is sent, update it; otherwise retain existing
    resolved_text = raw_text if (raw_text is not None and raw_text.strip()) else (existing.text_answer if existing else raw_text)

    if existing is not None:
        existing.is_archived = False
        existing.text_answer = resolved_text
        existing.file_path = file_path
        existing.file_original_name = file_original_name
        existing.file_content_type = file_content_type
        existing.file_size_bytes = file_size
        existing.status = submission_status
        existing.submitted_at = now
        existing.tab_switch_count = max(getattr(existing, "tab_switch_count", 0) or 0, tab_switch_count)
        submission = existing
    else:
        submission = Submission(
            id=sub_id,
            assignment_id=assignment_uuid,
            student_id=profile.id,
            cycle_number=curr_cycle,
            is_archived=False,
            text_answer=resolved_text,
            file_path=file_path,
            file_original_name=file_original_name,
            file_content_type=file_content_type,
            file_size_bytes=file_size,
            status=submission_status,
            submitted_at=now,
            tab_switch_count=tab_switch_count,
        )
        db.add(submission)
    await db.flush()

    # Anti-cheat fingerprinting & duplicate cross-checking
    from app.services.anti_cheat import (
        compute_file_fingerprints_from_bytes,
        check_duplicate_submission,
    )
    from app.utils.files import get_upload_root

    uploaded_fingerprints = []
    primary_img_hash = None
    primary_sha256 = None
    primary_file_bytes: bytes | None = None
    first_image_bytes: tuple[bytes, str] | None = None

    if primary_res:
        pri_disk_path = get_upload_root() / primary_res[0]
        if pri_disk_path.is_file():
            try:
                pri_bytes = pri_disk_path.read_bytes()
                primary_file_bytes = pri_bytes
                p_hash, p_sha, p_rots = compute_file_fingerprints_from_bytes(
                    pri_bytes, filename=primary_res[1], content_type=primary_res[2]
                )
                primary_img_hash = p_hash
                primary_sha256 = p_sha
                uploaded_fingerprints.append((p_hash, p_sha, p_rots))
            except Exception as e:
                logger.warning("Error computing fingerprints for primary file: %s", e)

    if image_results:
        from app.models.submission import SubmissionImage

        # Replace previous images on update with the new batch
        if not is_new_submission:
            await db.execute(delete(SubmissionImage).where(SubmissionImage.submission_id == submission.id))

        for img_res in image_results:
            img_path, img_orig_name, img_content_type, img_size, img_order_idx, img_backend = img_res

            i_hash, i_sha, i_rots = None, None, None
            img_bytes: bytes | None = None
            img_disk_path = get_upload_root() / img_path
            if img_disk_path.is_file():
                try:
                    img_bytes = img_disk_path.read_bytes()
                    if first_image_bytes is None:
                        first_image_bytes = (img_bytes, img_content_type or "image/jpeg")
                    i_hash, i_sha, i_rots = compute_file_fingerprints_from_bytes(
                        img_bytes, filename=img_orig_name, content_type=img_content_type
                    )
                    uploaded_fingerprints.append((i_hash, i_sha, i_rots))
                    if primary_img_hash is None and i_hash is not None:
                        primary_img_hash = i_hash
                    if primary_sha256 is None and i_sha is not None:
                        primary_sha256 = i_sha
                except Exception as e:
                    logger.warning("Error computing image fingerprints: %s", e)

            await record_file_blob(
                db, img_path, img_size, img_content_type, img_orig_name,
                storage_backend=img_backend,
                data=img_bytes,
            )

            sub_img = SubmissionImage(
                submission_id=submission.id,
                file_path=img_path,
                file_original_name=img_orig_name,
                file_content_type=img_content_type,
                file_size_bytes=img_size,
                order_index=img_order_idx,
                image_hash=i_hash,
                file_sha256=i_sha,
            )
            db.add(sub_img)

    if primary_img_hash:
        submission.image_hash = primary_img_hash
    if primary_sha256:
        submission.file_sha256 = primary_sha256

    # Smart duplicate & anti-cheating cross-check:
    # - 100% identical duplicate (exact normalized text, exact file/image SHA-256 against peer OR student's own older task) -> 409 Conflict
    # - Near-duplicate photo (dHash) / text similarity -> save teacher warning flag (`possible_duplicate` + similarity)
    exact_sha_set = {fp[1] for fp in uploaded_fingerprints if fp and fp[1]}
    if exact_sha_set:
        old_own_file = (
            await db.execute(
                select(Submission.id).where(
                    Submission.student_id == profile.id,
                    Submission.assignment_id != assignment_uuid,
                    Submission.file_sha256.in_(exact_sha_set),
                ).limit(1)
            )
        ).first()
        old_own_img = None
        if not old_own_file:
            from app.models.submission import SubmissionImage as _SubImgCheck
            old_own_img = (
                await db.execute(
                    select(_SubImgCheck.id)
                    .join(Submission, Submission.id == _SubImgCheck.submission_id)
                    .where(
                        Submission.student_id == profile.id,
                        Submission.assignment_id != assignment_uuid,
                        _SubImgCheck.file_sha256.in_(exact_sha_set),
                    )
                    .limit(1)
                )
            ).first()
        if old_own_file or old_own_img:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="O'zingizning vazifangizni tashlang — eski vazifa tashlangan.",
            )

    if uploaded_fingerprints or (resolved_text and len(resolved_text.strip()) >= 40):
        try:
            is_susp, sim_score, dup_id, flag_rsn = await check_duplicate_submission(
                db, submission, uploaded_fingerprints, text_answer=resolved_text
            )
            if is_susp and dup_id is not None:
                sim_val = round(float(sim_score), 4) if sim_score is not None else 1.0
                if sim_val >= 0.9999:
                    await db.rollback()
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="O'zingizning vazifangizni tashlang — eski vazifa tashlangan.",
                    )
                submission.is_suspicious = True
                submission.similarity_score = sim_val
                submission.duplicate_of_submission_id = dup_id
                pct = int(round(sim_val * 100))
                submission.flag_reason = f"possible_duplicate ({pct}%): {flag_rsn}" if flag_rsn else f"possible_duplicate ({pct}%)"
            else:
                submission.is_suspicious = False
                submission.similarity_score = None
                submission.duplicate_of_submission_id = None
                submission.flag_reason = None
        except HTTPException:
            raise
        except Exception as e:
            logger.warning("Error during duplicate submission cross-check: %s", e)

    # Dynamic Task Verification Token & Anti-Tamper Shield inspection
    if verification_code and verification_code.strip():
        clean_vcode = verification_code.strip().upper()
        submission.verification_code = clean_vcode

        target_img_bytes = None
        target_mime = "image/jpeg"
        if primary_file_bytes and file_content_type and file_content_type.startswith("image/"):
            target_img_bytes = primary_file_bytes
            target_mime = file_content_type
        elif first_image_bytes is not None:
            target_img_bytes, target_mime = first_image_bytes

        if target_img_bytes:
            from app.services.anti_cheat import verify_handwritten_code_and_tampering
            try:
                v_res = await verify_handwritten_code_and_tampering(
                    image_bytes=target_img_bytes,
                    expected_code=clean_vcode,
                    mime_type=target_mime,
                )
                submission.verification_code_matched = v_res.get("code_matched")
                submission.tampering_detected = bool(v_res.get("tampering_detected", False))
            except Exception as e:
                logger.warning("Error running verification code inspection: %s", e)

    # Gamification calculations (non-fatal: never block homework submission on a gamification hiccup)
    try:
        async with db.begin_nested():
            if is_new_submission:
                if is_late:
                    # -20 ⭐ late/missed deadline (idempotent, only applied once per assignment)
                    await award_stars(
                        db,
                        student_id=profile.id,
                        amount=-20,
                        reason=StarTransactionReason.LATE_PENALTY,
                        reference_id=str(assignment_uuid),
                        description=f"Late submission penalty for '{assignment.title}'",
                    )
                    # Check comeback achievement if student completed a previously late task
                    await check_comeback_achievement(db, profile.id, assignment_uuid)
                else:
                    # +10 ⭐ on-time assignment completion
                    await award_stars(
                        db,
                        student_id=profile.id,
                        amount=10,
                        reason=StarTransactionReason.ON_TIME_SUBMISSION,
                        reference_id=str(assignment_uuid),
                        description=f"On-time completion for '{assignment.title}'",
                    )
                    # +25 XP for assignment completion
                    await award_xp(
                        db,
                        student_id=profile.id,
                        amount=25,
                        activity_type="assignment_completed",
                        reference_id=str(assignment_uuid),
                        description=f"XP for completing '{assignment.title}'",
                    )
                    # 100% completion awards 1 ⚡ lightning (idempotent, never duplicates)
                    await award_lightning(
                        db,
                        student_id=profile.id,
                        assignment_id=assignment_uuid,
                    )
                    # Unlock assignment completion achievement
                    await unlock_achievement(
                        db,
                        student_id=profile.id,
                        badge_key="first_assignment",
                        title="Homework Hero",
                        description="Completed and submitted an assignment on time!",
                        icon="📝",
                    )

                    # Early submission check: submitted at least 24 hours before deadline gives +5 ⭐ and Early Bird
                    if as_utc(assignment.deadline) - now >= timedelta(hours=24):
                        awarded_early = await award_stars(
                            db,
                            student_id=profile.id,
                            amount=5,
                            reason=StarTransactionReason.EARLY_SUBMISSION,
                            reference_id=str(assignment_uuid),
                            description=f"Early bird bonus for '{assignment.title}'",
                        )
                        if awarded_early:
                            await unlock_achievement(
                                db,
                                student_id=profile.id,
                                badge_key="early_bird",
                                title="Early Bird",
                                description="Submitted homework at least 24 hours before deadline!",
                                icon="🚀",
                            )

                    # Update ⚡ streak
                    await update_student_streak(db, profile.id, now.strftime("%Y-%m-%d"))

                    # Check Perfect Week
                    if profile.group_id:
                        await check_and_award_perfect_week(db, profile.id, profile.group_id)

                    # Award Practice Stars (strictly separate from formal grades) for Writing Challenges & Reading/Listening modules
                    try:
                        from app.api.routes.assignments import _extract_mock_meta
                        from app.api.routes.practice_hub import award_practice_stars_atomic
                        _meta = _extract_mock_meta(assignment)
                        if _meta.get("is_challenge"):
                            await award_practice_stars_atomic(
                                db,
                                student_id=profile.id,
                                source_type="writing_challenge",
                                source_id=str(assignment.id),
                                amount=20,
                                reason=f"Writing Challenge completed: {assignment.title}",
                                idempotency_key=f"sub_practice:{submission.id}",
                            )
                        elif _meta.get("lr_module_type") in ("reading", "listening"):
                            await award_practice_stars_atomic(
                                db,
                                student_id=profile.id,
                                source_type=str(_meta.get("lr_module_type")),
                                source_id=str(assignment.id),
                                amount=15,
                                reason=f"{str(_meta.get('lr_module_type')).capitalize()} practice completed: {assignment.title}",
                                idempotency_key=f"sub_practice:{submission.id}",
                            )
                    except Exception as ps_exc:
                        logger.warning("Non-fatal practice star award error: %s", ps_exc)
            else:
                # On resubmission/update, maintain streak without duplicating stars/XP
                await update_student_streak(db, profile.id, now.strftime("%Y-%m-%d"))
    except Exception as gam_exc:
        logger.warning("Non-fatal gamification error during submit_homework for student %s: %s", profile.id, gam_exc)

    # Record non-blocking exam integrity telemetry (tab switches, window blurs, copy/paste attempts)
    safe_tabs = max(0, int(tab_switch_count or 0))
    safe_blurs = max(0, int(blur_count or 0))
    safe_pastes = max(0, int(copy_paste_count or 0))
    if safe_tabs > 0 or safe_blurs > 0 or safe_pastes > 0:
        telemetry_parts = []
        if safe_tabs > 0:
            telemetry_parts.append(f"{safe_tabs} tab switch")
        if safe_blurs > 0:
            telemetry_parts.append(f"{safe_blurs} window blur")
        if safe_pastes > 0:
            telemetry_parts.append(f"{safe_pastes} copy/paste")
        telemetry_summary = "Integrity telemetry: " + ", ".join(telemetry_parts)
        if submission.flag_reason:
            if "Integrity telemetry:" not in submission.flag_reason:
                submission.flag_reason = f"{submission.flag_reason} | {telemetry_summary}"[:500]
        else:
            submission.flag_reason = telemetry_summary[:500]

    # Pre-create/update PENDING AI feedback row BEFORE committing so no expired ORM attributes
    # or lazy-loaded relationships are ever touched after db.commit() (prevents greenlet_spawn errors).
    submission_id = submission.id
    has_text = bool(resolved_text and len(resolved_text.strip()) > 0)
    has_audio = False
    if file_path:
        mime = (file_content_type or "").lower()
        name = (file_original_name or "").lower()
        if "audio" in mime or re.search(r"\.(mp3|wav|m4a|aac|ogg|webm)$", name):
            has_audio = True

    if has_text or has_audio:
        existing_ai_fb = (
            await db.execute(
                select(SubmissionAIFeedback).where(SubmissionAIFeedback.submission_id == submission_id)
            )
        ).scalar_one_or_none()
        if existing_ai_fb is None:
            db.add(
                SubmissionAIFeedback(
                    submission_id=submission_id,
                    assignment_type="speaking" if has_audio else "writing",
                    status=AIEvaluationStatus.PENDING.value,
                )
            )
        else:
            existing_ai_fb.assignment_type = "speaking" if has_audio else "writing"
            existing_ai_fb.status = AIEvaluationStatus.PENDING.value
            existing_ai_fb.error_message = None

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Submission conflict occurred. Please retry.",
        ) from exc

    # Reload cleanly with all required relationships eagerly loaded via selectinload
    result = await db.execute(
        select(Submission)
        .options(
            selectinload(Submission.grade),
            selectinload(Submission.assignment),
            selectinload(Submission.student),
            selectinload(Submission.corrections),
            selectinload(Submission.comments),
            selectinload(Submission.images),
            selectinload(Submission.ai_feedback),
            selectinload(Submission.duplicate_of).selectinload(Submission.student),
        )
        .where(Submission.id == submission_id)
    )
    sub = result.scalars().first()
    if not sub:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Submission not found after creation",
        )

    # Only trigger background AI Writing evaluation for Writing tasks (never Listening/Reading answer sheets or proof notes)
    assign_title_l = (assignment.title or "").lower()
    assign_desc_l = (assignment.description or "").lower()
    is_lr_assignment = (
        '"lr_module_type"' in assign_desc_l
        or '"type": "listening_reading"' in assign_desc_l
        or '"type":"listening_reading"' in assign_desc_l
        or (
            any(k in assign_title_l for k in ("listening", "reading"))
            and "writing" not in assign_title_l
        )
    )
    if has_audio or (has_text and not is_lr_assignment):
        background_tasks.add_task(evaluate_submission_background, submission_id)

    # Silent for student: never expose duplicate/anti-cheat flags in student response
    return _submission_to_out(sub, hide_duplicate_flags=True)


@router.get("", response_model=PaginatedSubmissions | list[SubmissionOut])
@router.get("/", response_model=PaginatedSubmissions | list[SubmissionOut])
async def list_submissions(
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
    group_id: uuid.UUID | None = Query(default=None),
    student_id: uuid.UUID | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status"),
    is_suspicious: bool | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    as_list: bool = Query(default=False, description="Return raw list instead of paginated object"),
):
    page_num = page if isinstance(page, int) else int(getattr(page, "default", 1))
    page_sz = page_size if isinstance(page_size, int) else int(getattr(page_size, "default", 20))
    as_list_val = bool(as_list if isinstance(as_list, bool) else getattr(as_list, "default", False))

    empty_response = [] if as_list_val else {
        "items": [],
        "total": 0,
        "page": page_num,
        "page_size": page_sz,
    }

    try:
        # Check if the current teacher's cohort list or assignment IDs list is empty
        if not _is_admin(current_user):
            teacher_groups_subq = select(Group.id).where(_teacher_group_filter(current_user))
            teacher_group_ids = (await db.execute(teacher_groups_subq)).scalars().all()
            if not teacher_group_ids:
                teacher_group_ids = (await db.execute(select(Group.id).where(Group.is_active.is_(True)))).scalars().all()
            teacher_asgn_subq = select(Assignment.id).where(Assignment.created_by == current_user.id)
            teacher_asgn_ids = (await db.execute(teacher_asgn_subq)).scalars().all()

            # Clean blank slate: teachers with no cohorts and no assignments have zero submissions
            if not teacher_group_ids and not teacher_asgn_ids:
                return empty_response

        # Safely extract and validate optional query parameters
        status_filter_val: str | None = None
        if isinstance(status_filter, str) and status_filter.strip():
            status_filter_val = status_filter.strip().lower()

        group_id_val: uuid.UUID | None = None
        if isinstance(group_id, uuid.UUID):
            group_id_val = group_id
        elif isinstance(group_id, str) and group_id.strip():
            try:
                group_id_val = uuid.UUID(group_id.strip())
            except (ValueError, TypeError):
                group_id_val = None

        sid_val: uuid.UUID | None = None
        if isinstance(student_id, uuid.UUID):
            sid_val = student_id
        elif isinstance(student_id, str) and student_id.strip():
            try:
                sid_val = uuid.UUID(student_id.strip())
            except (ValueError, TypeError):
                sid_val = None

        is_suspicious_val: bool | None = is_suspicious if isinstance(is_suspicious, bool) else None

        # Build filter criteria
        base_filters = []
        if group_id_val:
            base_filters.append(Assignment.group_id == group_id_val)
        if sid_val:
            base_filters.append(Submission.student_id == sid_val)
        if status_filter_val:
            if status_filter_val in ["suspicious", "flagged"]:
                base_filters.append(Submission.is_suspicious.is_(True))
            else:
                base_filters.append(Submission.status == status_filter_val)
        elif is_suspicious_val is True:
            base_filters.append(Submission.is_suspicious.is_(True))

        # Direct safe count query (avoiding subquery over eager-loaded relationships)
        count_stmt = (
            select(func.count(Submission.id))
            .join(Assignment, Submission.assignment_id == Assignment.id)
            .outerjoin(Group, Assignment.group_id == Group.id)
        )
        if base_filters:
            count_stmt = count_stmt.where(and_(*base_filters))

        count_res = await db.execute(count_stmt)
        total = count_res.scalar() or 0

        # Fast path if no submissions exist
        if total == 0:
            return empty_response

        # Fetch paginated rows with required eager-loaded relations
        query = (
            select(Submission)
            .options(
                selectinload(Submission.grade),
                selectinload(Submission.assignment),
                selectinload(Submission.student),
                selectinload(Submission.corrections),
                selectinload(Submission.comments),
                selectinload(Submission.images),
                selectinload(Submission.ai_feedback),
                selectinload(Submission.duplicate_of).selectinload(Submission.student),
            )
            .join(Assignment, Submission.assignment_id == Assignment.id)
            .outerjoin(Group, Assignment.group_id == Group.id)
        )
        if base_filters:
            query = query.where(and_(*base_filters))

        query = (
            query.order_by(Submission.submitted_at.desc(), Submission.id.desc())
            .offset((page_num - 1) * page_sz)
            .limit(page_sz)
        )
        submissions = (await db.execute(query)).scalars().all()

        if not submissions:
            return empty_response

        va_map = {}
        try:
            assign_ids = list({s.assignment_id for s in submissions if s.assignment_id})
            st_ids = list({s.student_id for s in submissions if s.student_id})
            if assign_ids and st_ids:
                va_res = await db.execute(
                    select(VocabularyAssignment.assignment_id, VocabularyAttempt)
                    .join(VocabularyAssignment, VocabularyAttempt.vocabulary_assignment_id == VocabularyAssignment.id)
                    .where(
                        VocabularyAssignment.assignment_id.in_(assign_ids),
                        VocabularyAttempt.student_id.in_(st_ids),
                    )
                )
                for a_id, va in va_res.all():
                    va_map[(a_id, va.student_id)] = VocabAttemptOut(
                        percentage=va.percentage or 0,
                        best_percentage=getattr(va, "best_percentage", va.percentage) or va.percentage or 0,
                        attempt_count=getattr(va, "attempt_count", 1) or 1,
                        correct_answers=va.correct_answers or 0,
                        total_questions=va.total_questions or 0,
                        is_completed=bool(va.is_completed),
                        completed_at=va.completed_at,
                    )
        except Exception as va_ex:
            logger.warning("Could not map vocab attempts: %s", va_ex)

        items = [_submission_to_out(s, vocab_attempt=va_map.get((s.assignment_id, s.student_id))) for s in submissions]
        if as_list_val:
            return items

        return {
            "items": items,
            "total": total,
            "page": page_num,
            "page_size": page_sz,
        }
    except Exception as exc:
        logger.exception("Error in list_submissions: %s", exc)
        return empty_response


@router.get("/mine", response_model=list[SubmissionOut])
async def list_my_submissions(
    profile: StudentProfile = Depends(get_current_student_profile),
    db: AsyncSession = Depends(get_db),
):
    query = (
        select(Submission)
        .options(
            selectinload(Submission.grade),
            selectinload(Submission.assignment),
            selectinload(Submission.student),
            selectinload(Submission.corrections),
            selectinload(Submission.comments),
            selectinload(Submission.images),
            selectinload(Submission.ai_feedback),
            selectinload(Submission.duplicate_of).selectinload(Submission.student),
        )
        .where(Submission.student_id == profile.id)
        .order_by(Submission.submitted_at.desc())
    )
    submissions = (await db.execute(query)).scalars().all()

    va_map = {}
    if submissions:
        assign_ids = list({s.assignment_id for s in submissions})
        va_res = await db.execute(
            select(VocabularyAssignment.assignment_id, VocabularyAttempt)
            .join(VocabularyAssignment, VocabularyAttempt.vocabulary_assignment_id == VocabularyAssignment.id)
            .where(
                VocabularyAssignment.assignment_id.in_(assign_ids),
                VocabularyAttempt.student_id == profile.id,
            )
        )
        for a_id, va in va_res.all():
            va_map[a_id] = VocabAttemptOut(
                percentage=va.percentage,
                best_percentage=getattr(va, "best_percentage", va.percentage) or va.percentage,
                attempt_count=getattr(va, "attempt_count", 1) or 1,
                correct_answers=va.correct_answers,
                total_questions=va.total_questions,
                is_completed=va.is_completed,
                completed_at=va.completed_at,
            )

    return [_submission_to_out(s, vocab_attempt=va_map.get(s.assignment_id), hide_duplicate_flags=True) for s in submissions]


async def _get_submission_or_404(submission_id: uuid.UUID, db: AsyncSession) -> Submission:
    result = await db.execute(
        select(Submission)
        .options(
            selectinload(Submission.grade),
            selectinload(Submission.assignment),
            selectinload(Submission.student),
            selectinload(Submission.corrections),
            selectinload(Submission.comments),
            selectinload(Submission.images),
            selectinload(Submission.ai_feedback),
            selectinload(Submission.duplicate_of).selectinload(Submission.student),
        )
        .where(Submission.id == submission_id)
    )
    submission = result.scalars().first()
    if submission is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found")
    return submission


@router.get("/{submission_id}", response_model=SubmissionOut)
async def get_submission(
    submission_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    submission = await _get_submission_or_404(submission_id, db)
    await _authorize_submission_access(submission, current_user, db)

    vocab_attempt_out = None
    va_res = await db.execute(
        select(VocabularyAttempt)
        .join(VocabularyAssignment, VocabularyAttempt.vocabulary_assignment_id == VocabularyAssignment.id)
        .where(
            VocabularyAssignment.assignment_id == submission.assignment_id,
            VocabularyAttempt.student_id == submission.student_id,
        )
    )
    va = va_res.scalars().first()
    if va:
        vocab_attempt_out = VocabAttemptOut(
            percentage=va.percentage,
            best_percentage=getattr(va, "best_percentage", va.percentage) or va.percentage,
            attempt_count=getattr(va, "attempt_count", 1) or 1,
            correct_answers=va.correct_answers,
            total_questions=va.total_questions,
            is_completed=va.is_completed,
            completed_at=va.completed_at,
        )

    return _submission_to_out(
        submission,
        vocab_attempt=vocab_attempt_out,
        hide_duplicate_flags=(current_user.role == UserRole.STUDENT),
    )


@router.post("/{submission_id}/evaluate-ai", response_model=SubmissionAIFeedbackOut)
async def trigger_ai_evaluation(
    submission_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Manually triggers or retries automated AI evaluation for a student's submission.
    Accessible to the owning student or the teacher.
    """
    submission = await _get_submission_or_404(submission_id, db)
    await _authorize_submission_access(submission, current_user, db)

    from app.models.submission_ai_feedback import AIEvaluationStatus, SubmissionAIFeedback

    # Determine type: speaking if audio file, else writing
    is_audio = False
    if submission.file_path:
        mime = (submission.file_content_type or "").lower()
        name = (submission.file_original_name or "").lower()
        if "audio" in mime or re.search(r"\.(mp3|wav|m4a|aac|ogg|webm)$", name):
            is_audio = True

    assign_type = "speaking" if is_audio else "writing"

    feedback_record = submission.ai_feedback
    if not feedback_record:
        feedback_record = SubmissionAIFeedback(
            submission_id=submission.id,
            assignment_type=assign_type,
            status=AIEvaluationStatus.PENDING.value,
        )
        db.add(feedback_record)
    else:
        feedback_record.assignment_type = assign_type
        feedback_record.status = AIEvaluationStatus.PENDING.value
        feedback_record.error_message = None

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="AI evaluation record already exists. Please retry.",
        ) from exc
    await db.refresh(feedback_record)

    background_tasks.add_task(evaluate_submission_background, submission.id)

    return SubmissionAIFeedbackOut(
        id=feedback_record.id,
        submission_id=feedback_record.submission_id,
        assignment_type=feedback_record.assignment_type,
        band_score=feedback_record.band_score,
        scaled_score_10=feedback_record.scaled_score_10,
        overall_feedback=feedback_record.overall_feedback,
        criteria_scores=feedback_record.criteria_scores,
        strengths=feedback_record.strengths,
        areas_for_improvement=feedback_record.areas_for_improvement,
        detailed_corrections=feedback_record.detailed_corrections,
        transcription=feedback_record.transcription,
        status=feedback_record.status,
        error_message=feedback_record.error_message,
        created_at=feedback_record.created_at,
        updated_at=feedback_record.updated_at,
    )


@router.get("/{submission_id}/file")
async def download_submission_file(
    submission_id: uuid.UUID,
    redirect: bool = Query(False, description="Whether to redirect to cloud storage or stream directly"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Streams the stored file back with explicit MIME types, CORS, and byte-range support.
    """
    submission = await _get_submission_minimal_or_404(submission_id, db)
    await _authorize_submission_access(submission, current_user, db)

    if not submission.file_path:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="This submission has no file")

    test_name = f"{submission.file_original_name or ''} {submission.file_path or ''}"
    media_type = _detect_file_mime_type(
        filename=test_name,
        default_mime=submission.file_content_type or "",
    )
    if not media_type or media_type == "application/octet-stream":
        media_type = submission.file_content_type or "application/octet-stream"

    is_previewable = (
        media_type.startswith("image/")
        or media_type.startswith("audio/")
        or media_type == "application/pdf"
    )
    disposition = "inline" if is_previewable else "attachment"
    fname = submission.file_original_name or "submission"

    if submission.file_path.startswith("http://") or submission.file_path.startswith("https://"):
        return RedirectResponse(
            url=submission.file_path,
            status_code=307,
            headers={
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
                "Access-Control-Allow-Headers": "*",
            },
        )

    if redirect:
        norm_key = submission.file_path.replace("\\", "/").lstrip("/")
        try:
            storage_service = get_storage_service()
            if getattr(storage_service, "is_configured", False):
                presigned_url = await storage_service.generate_presigned_url(
                    norm_key,
                    expires_in=7200,
                    content_type=media_type,
                    inline=is_previewable,
                )
                return RedirectResponse(
                    url=presigned_url,
                    status_code=status.HTTP_307_TEMPORARY_REDIRECT,
                    headers={
                        "Cache-Control": "private, max-age=600",
                        "Access-Control-Allow-Origin": "*",
                        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
                        "Access-Control-Allow-Headers": "*",
                    },
                )
        except Exception as e:
            logger.warning("Presigned redirect failed for submission file %s: %s", submission_id, e)

    absolute_path = await resolve_submission_file_async(
        submission.file_path, db=db, fallback_name=submission.file_original_name
    )
    media_type = _sniff_image_mime_from_path(absolute_path, media_type)
    is_previewable = (
        media_type.startswith("image/")
        or media_type.startswith("audio/")
        or media_type.startswith("video/")
        or media_type == "application/pdf"
    )
    disposition = "inline" if is_previewable else "attachment"
    return FileResponse(
        path=absolute_path,
        media_type=media_type,
        filename=fname,
        content_disposition_type=disposition,
        headers={
            "Accept-Ranges": "bytes",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "*",
            "Cache-Control": "private, max-age=86400",
        },
    )


@router.post("/{submission_id}/grade", response_model=GradeOut, dependencies=[Depends(require_teacher)])
@router.post("/{submission_id}/feedback", response_model=GradeOut, dependencies=[Depends(require_teacher)])
async def grade_submission(
    submission_id: uuid.UUID,
    body: GradeCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    submission = await _get_submission_or_404(submission_id, db)
    now = datetime.now(timezone.utc)

    if submission.grade is not None:
        submission.grade.score = body.score
        submission.grade.feedback = body.feedback
        submission.grade.stars = body.stars
        submission.grade.graded_by = current_user.id
        submission.grade.graded_at = now
        grade = submission.grade
    else:
        grade = Grade(
            submission_id=submission.id,
            score=body.score,
            feedback=body.feedback,
            stars=body.stars,
            graded_by=current_user.id,
            graded_at=now,
        )
        db.add(grade)

    submission.status = SubmissionStatus.GRADED

    student = (
        await db.execute(select(StudentProfile).where(StudentProfile.id == submission.student_id))
    ).scalar_one()

    # Track / update StarTransaction for this grade idempotently
    ref_id = f"grade_{submission.id}"
    existing_tx = (
        await db.execute(
            select(StarTransaction).where(
                StarTransaction.student_id == submission.student_id,
                StarTransaction.reason == StarTransactionReason.TEACHER_ADJUSTMENT,
                StarTransaction.reference_id == ref_id,
            )
        )
    ).scalar_one_or_none()

    assignment_title = submission.assignment.title if submission.assignment else "homework"
    if existing_tx:
        existing_tx.amount = body.stars
        existing_tx.description = f"Teacher grade stars for '{assignment_title}'"
    elif body.stars > 0:
        tx = StarTransaction(
            student_id=submission.student_id,
            amount=body.stars,
            reason=StarTransactionReason.TEACHER_ADJUSTMENT,
            reference_id=ref_id,
            description=f"Teacher grade stars for '{assignment_title}'",
        )
        db.add(tx)

    await db.flush()

    # Recompute student's total_stars safely from all transactions
    total = (
        await db.execute(
            select(func.coalesce(func.sum(StarTransaction.amount), 0)).where(
                StarTransaction.student_id == submission.student_id
            )
        )
    ).scalar_one()
    student.total_stars = max(0, int(total))

    # If grade score is 10/10 (100%), ensure lightning is awarded idempotently
    if grade.score >= 10:
        await award_lightning(
            db,
            student_id=submission.student_id,
            assignment_id=submission.assignment_id,
        )

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Grade conflict occurred. Please retry.",
        ) from exc
    await db.refresh(grade)

    # Dispatch progress notification to linked parent via Telegram
    if student.parent_telegram_chat_id:
        import asyncio
        from app.services.telegram_bot import notify_parent_submission_graded
        asyncio.create_task(
            notify_parent_submission_graded(
                chat_id=student.parent_telegram_chat_id,
                student_name=student.full_name,
                assignment_title=assignment_title,
                score=grade.score,
                stars=grade.stars,
                feedback=grade.feedback,
            )
        )

    return GradeOut(id=grade.id, score=grade.score, feedback=grade.feedback, stars=grade.stars, graded_at=grade.graded_at)


@router.post("/{submission_id}/corrections", response_model=SubmissionCorrectionOut, dependencies=[Depends(require_teacher)])
async def add_submission_correction(
    submission_id: uuid.UUID,
    body: SubmissionCorrectionCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    submission = await _get_submission_or_404(submission_id, db)
    corr = SubmissionCorrection(
        submission_id=submission.id,
        teacher_id=current_user.id,
        selected_text=body.selected_text,
        correction=body.correction,
        comment=body.comment,
        error_type=body.error_type,
    )
    db.add(corr)
    await db.commit()
    await db.refresh(corr)
    return SubmissionCorrectionOut(
        id=corr.id,
        submission_id=corr.submission_id,
        teacher_id=corr.teacher_id,
        selected_text=corr.selected_text,
        correction=corr.correction,
        comment=corr.comment,
        error_type=corr.error_type,
        created_at=corr.created_at,
    )


@router.delete("/{submission_id}/corrections/{correction_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_teacher)])
async def delete_submission_correction(
    submission_id: uuid.UUID,
    correction_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    corr = (
        await db.execute(
            select(SubmissionCorrection).where(
                SubmissionCorrection.id == correction_id,
                SubmissionCorrection.submission_id == submission_id,
            )
        )
    ).scalar_one_or_none()
    if not corr:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Correction not found")
    await db.delete(corr)
    await db.commit()


@router.post("/{submission_id}/comments", response_model=SubmissionCommentOut, dependencies=[Depends(require_teacher)])
async def add_submission_comment(
    submission_id: uuid.UUID,
    body: SubmissionCommentCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    submission = await _get_submission_or_404(submission_id, db)
    comm = SubmissionComment(
        submission_id=submission.id,
        teacher_id=current_user.id,
        comment=body.comment,
    )
    db.add(comm)
    await db.commit()
    await db.refresh(comm)
    return SubmissionCommentOut(
        id=comm.id,
        submission_id=comm.submission_id,
        teacher_id=comm.teacher_id,
        comment=comm.comment,
        created_at=comm.created_at,
    )


@router.delete("/{submission_id}/comments/{comment_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_teacher)])
async def delete_submission_comment(
    submission_id: uuid.UUID,
    comment_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    comm = (
        await db.execute(
            select(SubmissionComment).where(
                SubmissionComment.id == comment_id,
                SubmissionComment.submission_id == submission_id,
            )
        )
    ).scalar_one_or_none()
    if not comm:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Comment not found")
    await db.delete(comm)
    await db.commit()


@router.post("/{submission_id}/images", response_model=SubmissionImageOut)
async def upload_submission_image(
    submission_id: uuid.UUID,
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from app.models.submission import SubmissionImage
    from app.utils.files import save_submission_image

    submission = await _get_submission_or_404(submission_id, db)
    await _authorize_submission_access(submission, current_user, db)

    current_count = (
        await db.execute(
            select(func.count()).select_from(SubmissionImage).where(SubmissionImage.submission_id == submission_id)
        )
    ).scalar_one()
    if current_count >= 10:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Maximum 10 images allowed per submission",
        )

    img_path, img_orig_name, img_content_type, img_size = await save_submission_image(file, submission_id, db=db)
    sub_img = SubmissionImage(
        submission_id=submission_id,
        file_path=img_path,
        file_original_name=img_orig_name,
        file_content_type=img_content_type,
        file_size_bytes=img_size,
        order_index=current_count,
    )
    db.add(sub_img)
    await db.commit()
    await db.refresh(sub_img)

    return SubmissionImageOut(
        id=sub_img.id,
        file_path=sub_img.file_path,
        original_name=sub_img.file_original_name,
        file_size=sub_img.file_size_bytes,
        order_index=sub_img.order_index,
        created_at=sub_img.created_at,
    )


@router.delete("/{submission_id}/images/{image_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_submission_image(
    submission_id: uuid.UUID,
    image_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from app.models.submission import SubmissionImage

    submission = await _get_submission_minimal_or_404(submission_id, db)
    await _authorize_submission_access(submission, current_user, db)

    img = (
        await db.execute(
            select(SubmissionImage).where(
                SubmissionImage.id == image_id,
                SubmissionImage.submission_id == submission_id,
            )
        )
    ).scalar_one_or_none()
    if not img:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Image not found")

    # Clean up FileBlob and B2 object
    if img.file_path:
        blob = (await db.execute(select(FileBlob).where(FileBlob.file_path == img.file_path))).scalar_one_or_none()
        if blob:
            if blob.storage_backend == "b2" or blob.storage_key:
                try:
                    from app.services.storage import get_storage_service
                    await get_storage_service().delete_file(blob.storage_key or blob.file_path)
                except Exception:
                    pass
            await db.delete(blob)

    await db.delete(img)
    await db.commit()
    return None


@router.get("/{submission_id}/images/{image_id}")
@router.get("/{submission_id}/files/{image_id}")
async def get_submission_image(
    submission_id: uuid.UUID,
    image_id: str,
    redirect: bool = Query(False, description="Whether to redirect to cloud storage or stream directly"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from app.models.submission import SubmissionImage

    submission = await _get_submission_minimal_or_404(submission_id, db)
    await _authorize_submission_access(submission, current_user, db)

    parsed_uuid: uuid.UUID | None = None
    try:
        parsed_uuid = uuid.UUID(str(image_id))
    except (ValueError, TypeError, AttributeError):
        parsed_uuid = None

    img = None
    if parsed_uuid:
        img = (
            await db.execute(
                select(SubmissionImage).where(
                    SubmissionImage.id == parsed_uuid,
                    SubmissionImage.submission_id == submission_id,
                )
            )
        ).scalars().first()

    if not img:
        # Match by filename or partial path
        img = (
            await db.execute(
                select(SubmissionImage).where(
                    SubmissionImage.submission_id == submission_id,
                    or_(
                        SubmissionImage.file_original_name == image_id,
                        SubmissionImage.file_path.ilike(f"%{image_id}%"),
                    ),
                )
            )
        ).scalars().first()

    if not img and str(image_id).isdigit():
        idx = int(image_id)
        all_imgs = (
            await db.execute(
                select(SubmissionImage)
                .where(SubmissionImage.submission_id == submission_id)
                .order_by(SubmissionImage.created_at.asc())
            )
        ).scalars().all()
        if 0 <= idx < len(all_imgs):
            img = all_imgs[idx]

    target_path = img.file_path if img else submission.file_path
    orig_name = img.file_original_name if img else submission.file_original_name
    content_type = img.file_content_type if img else submission.file_content_type

    if not target_path:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found")

    # If already a full URL, redirect directly with CORS headers
    if target_path.startswith("http://") or target_path.startswith("https://"):
        return RedirectResponse(
            url=target_path,
            status_code=status.HTTP_307_TEMPORARY_REDIRECT,
            headers={
                "Cache-Control": "private, max-age=3600",
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
                "Access-Control-Allow-Headers": "*",
            },
        )

    media_type = _detect_file_mime_type(f"{orig_name or ''} {target_path or ''}", content_type or "")
    is_previewable = (
        media_type.startswith("image/")
        or media_type.startswith("audio/")
        or media_type.startswith("video/")
        or media_type == "application/pdf"
    )
    disposition = "inline" if is_previewable else "attachment"

    # Fast Path: Redirect to Backblaze B2 presigned URL for direct high-speed inline CDN delivery
    if redirect:
        norm_key = target_path.replace("\\", "/").lstrip("/")
        try:
            storage_service = get_storage_service()
            if getattr(storage_service, "is_configured", False):
                presigned_url = await storage_service.generate_presigned_url(
                    norm_key,
                    expires_in=7200,
                    content_type=media_type,
                    inline=is_previewable,
                )
                return RedirectResponse(
                    url=presigned_url,
                    status_code=status.HTTP_307_TEMPORARY_REDIRECT,
                    headers={
                        "Cache-Control": "private, max-age=600",
                        "Access-Control-Allow-Origin": "*",
                        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
                        "Access-Control-Allow-Headers": "*",
                    },
                )
        except Exception as e:
            logger.warning("B2 presigned redirect failed for attachment %s: %s", image_id, e)

    path = await resolve_submission_file_async(target_path, db=db, fallback_name=orig_name)
    media_type = _sniff_image_mime_from_path(path, media_type)
    is_previewable = (
        media_type.startswith("image/")
        or media_type.startswith("audio/")
        or media_type.startswith("video/")
        or media_type == "application/pdf"
    )
    disposition = "inline" if is_previewable else "attachment"
    return FileResponse(
        path=path,
        media_type=media_type,
        filename=orig_name or "attachment",
        content_disposition_type=disposition,
        headers={
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, max-age=86400, immutable",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "*",
        },
    )


@router.get(
    "/{submission_id}/compare-duplicate",
    response_model=DuplicateCompareOut,
    dependencies=[Depends(require_teacher)],
)
async def compare_duplicate_submission(
    submission_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
):
    from app.services.anti_cheat import (
        calculate_hash_similarity,
        compute_text_similarity,
        is_texture_whitelisted,
    )

    sub = await _get_submission_or_404(submission_id, db)

    orig: Submission | None = None
    computed_sim: float | None = sub.similarity_score
    if sub.duplicate_of_submission_id:
        try:
            orig = await _get_submission_or_404(sub.duplicate_of_submission_id, db)
        except HTTPException:
            orig = None

    # Fallback lookup: if duplicate_of_submission_id was unset or deleted, search for exact or high-similarity peer
    if orig is None:
        peer_stmt = (
            select(Submission)
            .options(
                selectinload(Submission.student),
                selectinload(Submission.assignment),
                selectinload(Submission.images),
            )
            .where(
                Submission.assignment_id == sub.assignment_id,
                Submission.student_id != sub.student_id,
                Submission.is_archived.is_(False),
            )
            .order_by(Submission.submitted_at.asc())
        )
        peers = (await db.execute(peer_stmt)).scalars().all()

        sub_shas: set[str] = set()
        sub_dhashes: list[str] = []
        if sub.file_sha256 and not is_texture_whitelisted(None, None, sub.file_sha256):
            sub_shas.add(sub.file_sha256)
        if sub.image_hash and not is_texture_whitelisted(sub.image_hash, None, sub.file_sha256):
            sub_dhashes.append(sub.image_hash)
        for im in (getattr(sub, "images", None) or []):
            im_sha = getattr(im, "file_sha256", None)
            im_h = getattr(im, "image_hash", None)
            if im_sha and not is_texture_whitelisted(None, None, im_sha):
                sub_shas.add(im_sha)
            if im_h and not is_texture_whitelisted(im_h, None, im_sha):
                sub_dhashes.append(im_h)

        best_peer: tuple[float, Submission] | None = None
        for peer in peers:
            if peer.duplicate_of_submission_id == sub.id:
                orig = peer
                computed_sim = peer.similarity_score or 1.0
                break

            peer_shas: set[str] = set()
            peer_dhashes: list[str] = []
            if peer.file_sha256 and not is_texture_whitelisted(None, None, peer.file_sha256):
                peer_shas.add(peer.file_sha256)
            if peer.image_hash and not is_texture_whitelisted(peer.image_hash, None, peer.file_sha256):
                peer_dhashes.append(peer.image_hash)
            for p_im in (getattr(peer, "images", None) or []):
                p_sha = getattr(p_im, "file_sha256", None)
                p_h = getattr(p_im, "image_hash", None)
                if p_sha and not is_texture_whitelisted(None, None, p_sha):
                    peer_shas.add(p_sha)
                if p_h and not is_texture_whitelisted(p_h, None, p_sha):
                    peer_dhashes.append(p_h)

            if sub_shas and peer_shas and sub_shas.intersection(peer_shas):
                orig = peer
                computed_sim = 1.0
                break

            for sh in sub_dhashes:
                for ph in peer_dhashes:
                    d_sim = calculate_hash_similarity(sh, ph)
                    if d_sim >= 0.95 and (best_peer is None or d_sim > best_peer[0]):
                        best_peer = (round(d_sim, 4), peer)

            if sub.text_answer and peer.text_answer:
                t_sim, is_copy, _ = compute_text_similarity(sub.text_answer, peer.text_answer)
                if is_copy and (best_peer is None or t_sim > best_peer[0]):
                    best_peer = (t_sim, peer)

        if orig is None and best_peer is not None:
            computed_sim, orig = best_peer

    def _build_compare_item(s: Submission) -> SubmissionCompareItem:
        # Always return first-party authenticated API URLs so browser never hits net::ERR_BLOCKED on raw B2 URLs
        img_urls = [f"/api/v1/submissions/{s.id}/images/{im.id}" for im in (getattr(s, "images", None) or [])]
        file_url = f"/api/v1/submissions/{s.id}/file" if s.file_path else None

        if not img_urls and s.file_path and file_url:
            norm_p = (s.file_original_name or s.file_path or "").lower()
            mime_l = (s.file_content_type or "").lower()
            if mime_l.startswith("image/") or any(
                norm_p.endswith(ext) for ext in [".jpg", ".jpeg", ".jfif", ".png", ".webp", ".gif", ".bmp", ".avif", ".heic", ".heif"]
            ):
                img_urls.append(file_url)

        return SubmissionCompareItem(
            submission_id=s.id,
            student_id=s.student_id,
            student_name=s.student.full_name if s.student else "Student",
            assignment_id=s.assignment_id,
            assignment_title=s.assignment.title if s.assignment else "Assignment",
            submitted_at=s.submitted_at,
            image_urls=img_urls,
            file_url=file_url,
            file_original_name=s.file_original_name,
            text_answer=s.text_answer,
            image_hash=s.image_hash,
            file_sha256=s.file_sha256,
        )

    if orig is None:
        return DuplicateCompareOut(
            current=_build_compare_item(sub),
            original=None,
            similarity_score=0.0,
            flag_reason=sub.flag_reason or "No matching peer submission was found for this assignment.",
            is_suspicious=bool(sub.is_suspicious),
        )

    orig_name = orig.student.full_name if orig.student and orig.student.full_name else "another student"
    final_sim = round(float(computed_sim), 4) if computed_sim is not None else 1.0
    pct = int(round(final_sim * 100))
    return DuplicateCompareOut(
        current=_build_compare_item(sub),
        original=_build_compare_item(orig),
        similarity_score=final_sim,
        flag_reason=sub.flag_reason or (
            f"100% identical match with {orig_name}'s submission"
            if final_sim >= 0.99
            else f"High-similarity match ({pct}%) with {orig_name}'s submission"
        ),
        is_suspicious=bool(sub.is_suspicious),
    )


@router.post(
    "/{submission_id}/mark-cheated",
    response_model=SubmissionOut,
    dependencies=[Depends(require_teacher)],
)
async def mark_submission_cheated(
    submission_id: uuid.UUID,
    body: MarkCheatedRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    sub = await _get_submission_or_404(submission_id, db)
    sub.is_suspicious = True
    now = datetime.now(timezone.utc)
    feedback_msg = (
        body.note
        or "Topshiriq rad etildi: Boshqa o'quvchidan ko'chirib olinganligi (duplicate copy) aniqlandi. Iltimos, o'zingiz mustaqil ravishda daftaringizga yozib qayta topshiring."
    )

    if sub.grade is not None:
        sub.grade.score = 0
        sub.grade.feedback = feedback_msg
        sub.grade.stars = 0
        sub.grade.graded_by = current_user.id
        sub.grade.graded_at = now
    else:
        grade = Grade(
            submission_id=sub.id,
            score=0,
            feedback=feedback_msg,
            stars=0,
            graded_by=current_user.id,
            graded_at=now,
        )
        db.add(grade)
        sub.grade = grade

    sub.status = SubmissionStatus.GRADED

    if body.penalty_stars > 0:
        await award_stars(
            db,
            student_id=sub.student_id,
            amount=-body.penalty_stars,
            reason=StarTransactionReason.TEACHER_ADJUSTMENT,
            reference_id=f"cheat_penalty_{sub.id}",
            description=f"Academic integrity penalty on '{sub.assignment.title if sub.assignment else 'task'}'",
        )

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Conflict while marking submission. Please retry.",
        ) from exc
    sub = await _get_submission_or_404(sub.id, db)
    return _submission_to_out(sub)


@router.post(
    "/{submission_id}/dismiss-flag",
    response_model=SubmissionOut,
    dependencies=[Depends(require_teacher)],
)
async def dismiss_submission_flag(
    submission_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    sub = await _get_submission_or_404(submission_id, db)
    sub.is_suspicious = False
    await db.commit()
    sub = await _get_submission_or_404(submission_id, db)
    return _submission_to_out(sub)


@router.post(
    "/{submission_id}/ai-evaluate",
    response_model=SubmissionOut,
    dependencies=[Depends(require_teacher)],
)
async def ai_evaluate_submission(
    submission_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Triggers on-demand AI writing rubric examination for the student's submission.
    Evaluates Grammar & Sentence Structure, Lexical Resource, Task Achievement, and Coherence.
    Stores structured evaluation JSON and suggested score.
    """
    sub = await _get_submission_or_404(submission_id, db)
    if not sub.text_answer or not sub.text_answer.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ushbu topshiriqda baholash uchun yozma matn (insho) mavjud emas.",
        )

    prompt_topic = sub.assignment.title if sub.assignment else "Writing Homework"
    if sub.assignment and sub.assignment.description:
        prompt_topic += f"\n{sub.assignment.description}"

    from app.services.ai_examiner import evaluate_writing_submission
    eval_result = await evaluate_writing_submission(prompt_topic, sub.text_answer)

    sub.ai_evaluation_json = json.dumps(eval_result)
    raw_suggested = eval_result.get("suggested_score")
    sub.ai_grade_suggested = float(raw_suggested) if raw_suggested is not None else None
    sub.ai_evaluated_at = utcnow()

    fb_section = eval_result.get("feedback") if isinstance(eval_result.get("feedback"), dict) else {}
    gr_section = eval_result.get("grammar") if isinstance(eval_result.get("grammar"), dict) else {}
    vc_section = eval_result.get("vocabulary") if isinstance(eval_result.get("vocabulary"), dict) else {}
    cb_section = eval_result.get("criteria_bands") if isinstance(eval_result.get("criteria_bands"), dict) else {}
    cr_section = eval_result.get("criterion_rationale") if isinstance(eval_result.get("criterion_rationale"), dict) else {}
    overall_band = eval_result.get("overall_band")

    existing_fb = (
        await db.execute(select(SubmissionAIFeedback).where(SubmissionAIFeedback.submission_id == sub.id))
    ).scalar_one_or_none()
    if existing_fb is None:
        existing_fb = SubmissionAIFeedback(submission_id=sub.id, assignment_type="writing")
        db.add(existing_fb)
    existing_fb.assignment_type = "writing"
    existing_fb.status = AIEvaluationStatus.COMPLETED.value
    existing_fb.band_score = float(overall_band) if overall_band is not None else None
    existing_fb.scaled_score_10 = (
        round((float(overall_band) / 9.0) * 10.0, 1) if overall_band is not None else None
    )
    existing_fb.overall_feedback = fb_section.get("overview") or eval_result.get("summary")
    existing_fb.strengths = fb_section.get("strengths") or []
    existing_fb.areas_for_improvement = fb_section.get("improvements") or []
    existing_fb.detailed_corrections = [
        {
            "original": c.get("original", ""),
            "correction": c.get("corrected") or c.get("correction") or "",
            "explanation": c.get("explanation", ""),
        }
        for c in (gr_section.get("corrections") or eval_result.get("grammar_corrections") or [])
        if isinstance(c, dict)
    ]
    existing_fb.criteria_scores = {
        "task_type": eval_result.get("task_type") or "task1",
        "rubric": "Official IELTS Writing Band Descriptors (May 2023)",
        "word_count": eval_result.get("word_count"),
        "min_word_count": eval_result.get("min_word_count"),
        "under_word_limit": eval_result.get("under_word_limit"),
        "overall_band": overall_band,
        "criteria_bands": cb_section,
        "criterion_rationale": cr_section,
        "feedback": fb_section,
        "grammar": gr_section,
        "vocabulary": vc_section,
    }
    existing_fb.ai_raw_response = eval_result
    existing_fb.error_message = None

    await db.commit()
    sub = await _get_submission_or_404(submission_id, db)
    return _submission_to_out(sub)


@router.post(
    "/{submission_id}/approve-ai-grade",
    response_model=SubmissionOut,
    dependencies=[Depends(require_teacher)],
)
async def approve_ai_grade(
    submission_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Teacher 1-click approve endpoint:
    Applies ai_grade_suggested to grade (scaled 0-10), marks status as GRADED,
    appends structured AI feedback into teacher_feedback, and awards stars/XP automatically.
    """
    sub = await _get_submission_or_404(submission_id, db)

    # If not evaluated yet, run evaluation first
    if not sub.ai_evaluation_json:
        if not sub.text_answer or not sub.text_answer.strip():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Ushbu topshiriqda baholash uchun yozma matn mavjud emas.",
            )
        prompt_topic = sub.assignment.title if sub.assignment else "Writing Homework"
        if sub.assignment and sub.assignment.description:
            prompt_topic += f"\n{sub.assignment.description}"

        from app.services.ai_examiner import evaluate_writing_submission
        eval_result = await evaluate_writing_submission(prompt_topic, sub.text_answer)
        sub.ai_evaluation_json = json.dumps(eval_result)
        raw_suggested = eval_result.get("suggested_score")
        sub.ai_grade_suggested = float(raw_suggested) if raw_suggested is not None else None
        sub.ai_evaluated_at = utcnow()
    else:
        try:
            eval_result = json.loads(sub.ai_evaluation_json)
        except Exception:
            eval_result = {}

    raw_score = sub.ai_grade_suggested if sub.ai_grade_suggested is not None else eval_result.get("suggested_score")
    if raw_score is not None:
        score_10 = max(0, min(10, round(float(raw_score) / 10.0)))
    elif sub.grade is not None:
        score_10 = sub.grade.score
    else:
        score_10 = 10
    stars = score_10

    fb_section = eval_result.get("feedback") if isinstance(eval_result.get("feedback"), dict) else {}
    gr_section = eval_result.get("grammar") if isinstance(eval_result.get("grammar"), dict) else {}
    vc_section = eval_result.get("vocabulary") if isinstance(eval_result.get("vocabulary"), dict) else {}
    summary = fb_section.get("overview") or eval_result.get("summary") or ""
    grammar_note = gr_section.get("summary") or ""
    vocab_note = vc_section.get("summary") or ""

    parts = [f"✨ [AI Writing Feedback]\n{summary}".strip()]
    if grammar_note:
        parts.append(f"Grammar: {grammar_note}")
    if vocab_note:
        parts.append(f"Vocabulary: {vocab_note}")
    ai_feedback_text = "\n\n".join(p for p in parts if p)

    now = datetime.now(timezone.utc)
    if sub.grade is not None:
        sub.grade.score = score_10
        sub.grade.feedback = ai_feedback_text
        sub.grade.stars = stars
        sub.grade.graded_by = current_user.id
        sub.grade.graded_at = now
        grade = sub.grade
    else:
        grade = Grade(
            submission_id=sub.id,
            score=score_10,
            feedback=ai_feedback_text,
            stars=stars,
            graded_by=current_user.id,
            graded_at=now,
        )
        db.add(grade)
        sub.grade = grade

    sub.status = SubmissionStatus.GRADED

    # Student StarTransaction and total stars update
    student = (
        await db.execute(select(StudentProfile).where(StudentProfile.id == sub.student_id))
    ).scalar_one()

    ref_id = f"grade_{sub.id}"
    existing_tx = (
        await db.execute(
            select(StarTransaction).where(
                StarTransaction.student_id == sub.student_id,
                StarTransaction.reason == StarTransactionReason.TEACHER_ADJUSTMENT,
                StarTransaction.reference_id == ref_id,
            )
        )
    ).scalar_one_or_none()

    assignment_title = sub.assignment.title if sub.assignment else "homework"
    if existing_tx:
        existing_tx.amount = stars
        existing_tx.description = f"Teacher approved AI grade stars for '{assignment_title}'"
    elif stars > 0:
        tx = StarTransaction(
            student_id=sub.student_id,
            amount=stars,
            reason=StarTransactionReason.TEACHER_ADJUSTMENT,
            reference_id=ref_id,
            description=f"Teacher approved AI grade stars for '{assignment_title}'",
        )
        db.add(tx)

    await db.flush()

    total = (
        await db.execute(
            select(func.coalesce(func.sum(StarTransaction.amount), 0)).where(
                StarTransaction.student_id == sub.student_id
            )
        )
    ).scalar_one()
    student.total_stars = max(0, int(total))

    if score_10 >= 10:
        await award_lightning(
            db,
            student_id=sub.student_id,
            assignment_id=sub.assignment_id,
        )

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Conflict while approving AI grade. Please retry.",
        ) from exc
    sub = await _get_submission_or_404(sub.id, db)

    # Dispatch progress notification to linked parent via Telegram
    if student.parent_telegram_chat_id:
        import asyncio
        from app.services.telegram_bot import notify_parent_submission_graded
        asyncio.create_task(
            notify_parent_submission_graded(
                chat_id=student.parent_telegram_chat_id,
                student_name=student.full_name,
                assignment_title=assignment_title,
                score=score_10,
                stars=stars,
                feedback="AI baholashi o'qituvchi tomonidan tasdiqlandi",
            )
        )

    return _submission_to_out(sub)


async def _get_submission_audio_bytes(sub: Submission, db: AsyncSession) -> tuple[bytes, str, str]:
    """
    Safely retrieves audio bytes, filename, and mime-type for an audio submission.
    Supports local filesystem storage, database blob resolution, and remote URLs (Backblaze B2/S3).
    """
    filename = sub.file_original_name or "recording.webm"
    mime = sub.file_content_type or "audio/webm"

    if not sub.file_path:
        return b"", filename, mime

    if sub.file_path.startswith("http://") or sub.file_path.startswith("https://"):
        try:
            import httpx
            async with httpx.AsyncClient(timeout=15.0) as client:
                res = await client.get(sub.file_path)
                if res.status_code == 200 and len(res.content) > 0:
                    return res.content, filename, mime
        except Exception as e:
            logger.warning("Could not download remote audio for submission %s: %s", sub.id, e)

    try:
        abs_path = await resolve_submission_file_async(sub.file_path, db=db, fallback_name=filename)
        from pathlib import Path
        p = Path(abs_path)
        if p.exists() and p.is_file() and p.stat().st_size > 0:
            return p.read_bytes(), filename, mime
    except Exception as e:
        logger.warning("Could not resolve local audio file for submission %s: %s", sub.id, e)

    return b"", filename, mime


@router.post(
    "/{submission_id}/ai-evaluate-speaking",
    response_model=SubmissionOut,
    dependencies=[Depends(require_teacher)],
)
async def ai_evaluate_speaking_submission_route(
    submission_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    On-demand AI Speaking Rubric Evaluation:
    Transcribes student audio recording, evaluates WPM and fluency metrics,
    identifies spoken grammar and pronunciation tips, and calculates CEFR/IELTS band and score.
    """
    sub = await _get_submission_or_404(submission_id, db)
    audio_bytes, filename, mime = await _get_submission_audio_bytes(sub, db)
    if not audio_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ushbu topshiriqda baholash uchun audio yozuv fayli topilmadi.",
        )

    prompt_topic = sub.assignment.title if sub.assignment else "English Speaking Homework"
    if sub.assignment and sub.assignment.description:
        prompt_topic += f"\n{sub.assignment.description}"

    from app.services.ai_speaking_examiner import evaluate_speaking_submission, _evaluate_speaking_locally
    try:
        try:
            eval_result = await evaluate_speaking_submission(
                audio_bytes=audio_bytes,
                filename=filename,
                mime_type=mime,
                prompt_topic=prompt_topic,
            )
        except Exception as e:
            logger.warning("Error during speaking evaluation call (%s); falling back to local heuristics.", e)
            from app.services.ai_speaking_examiner import _evaluate_speaking_locally
            eval_result = _evaluate_speaking_locally(audio_bytes, filename, mime, prompt_topic)
    except Exception as exc:
        logger.warning("Gemini AI speaking evaluation exception (%s); using local heuristic fallback.", exc)
        eval_result = _evaluate_speaking_locally(audio_bytes, filename, mime, prompt_topic)

    sub.audio_transcript = eval_result.get("transcript")
    sub.speaking_metrics_json = json.dumps({
        "words_count": eval_result.get("words_count", 0),
        "duration_seconds": eval_result.get("duration_seconds", 0),
        "wpm": eval_result.get("wpm", 0),
        "fluency_status": eval_result.get("fluency_status", "Natural & Fluent"),
        "band": eval_result.get("band", "6.5"),
        "cefr": eval_result.get("cefr", "B2"),
        "suggested_score": eval_result.get("suggested_score", 80),
    })
    sub.ai_speaking_evaluation_json = json.dumps(eval_result)
    sub.ai_grade_suggested = float(eval_result.get("suggested_score", 80))
    sub.ai_evaluated_at = utcnow()

    await db.commit()
    sub = await _get_submission_or_404(submission_id, db)
    return _submission_to_out(sub)


@router.post(
    "/{submission_id}/approve-speaking-grade",
    response_model=SubmissionOut,
    dependencies=[Depends(require_teacher)],
)
async def approve_speaking_grade_route(
    submission_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Teacher 1-click approve speaking grade endpoint:
    Applies speaking evaluation score (scaled 0-10), marks status as GRADED,
    appends formatted speaking rubric feedback (Band, WPM, fluency, summary),
    and awards stars/XP automatically.
    """
    sub = await _get_submission_or_404(submission_id, db)

    if not sub.ai_speaking_evaluation_json:
        audio_bytes, filename, mime = await _get_submission_audio_bytes(sub, db)
        if not audio_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Ushbu topshiriqda baholash uchun audio yozuv topilmadi.",
            )
        prompt_topic = sub.assignment.title if sub.assignment else "English Speaking Homework"
        if sub.assignment and sub.assignment.description:
            prompt_topic += f"\n{sub.assignment.description}"

        from app.services.ai_speaking_examiner import evaluate_speaking_submission
        try:
            eval_result = await evaluate_speaking_submission(
                audio_bytes=audio_bytes,
                filename=filename,
                mime_type=mime,
                prompt_topic=prompt_topic,
            )
        except Exception as e:
            logger.warning("Error during speaking evaluation call (%s); falling back to local heuristics.", e)
            from app.services.ai_speaking_examiner import _evaluate_speaking_locally
            eval_result = _evaluate_speaking_locally(audio_bytes, filename, mime, prompt_topic)
        sub.audio_transcript = eval_result.get("transcript")
        sub.speaking_metrics_json = json.dumps({
            "words_count": eval_result.get("words_count", 0),
            "duration_seconds": eval_result.get("duration_seconds", 0),
            "wpm": eval_result.get("wpm", 0),
            "fluency_status": eval_result.get("fluency_status", "Natural & Fluent"),
            "band": eval_result.get("band", "6.5"),
            "cefr": eval_result.get("cefr", "B2"),
            "suggested_score": eval_result.get("suggested_score", 80),
        })
        sub.ai_speaking_evaluation_json = json.dumps(eval_result)
        sub.ai_grade_suggested = float(eval_result.get("suggested_score", 80))
        sub.ai_evaluated_at = utcnow()
    else:
        try:
            eval_result = json.loads(sub.ai_speaking_evaluation_json)
        except Exception:
            eval_result = {}

    suggested_score = sub.ai_grade_suggested if sub.ai_grade_suggested is not None else float(eval_result.get("suggested_score", 80))
    score_10 = max(0, min(10, round(suggested_score / 10.0)))
    stars = score_10

    band = eval_result.get("band", "6.5")
    wpm = eval_result.get("wpm", 0)
    fluency = eval_result.get("fluency_status", "Natural & Fluent")
    summary = eval_result.get("summary", "")

    ai_feedback_text = f"🎙️ [AI Speaking Examiner - Band {band} ({int(suggested_score)}/100, {wpm} WPM - {fluency})]\n{summary}"

    tips = eval_result.get("pronunciation_and_vocab_tips") or []
    if tips:
        ai_feedback_text += "\n\nPronunciation & Vocabulary Tips:\n" + "\n".join(f"• {t}" for t in tips[:3])

    now = datetime.now(timezone.utc)
    if sub.grade is not None:
        sub.grade.score = score_10
        sub.grade.feedback = ai_feedback_text
        sub.grade.stars = stars
        sub.grade.graded_by = current_user.id
        sub.grade.graded_at = now
    else:
        grade = Grade(
            submission_id=sub.id,
            score=score_10,
            feedback=ai_feedback_text,
            stars=stars,
            graded_by=current_user.id,
            graded_at=now,
        )
        db.add(grade)
        sub.grade = grade

    sub.status = SubmissionStatus.GRADED

    # Student StarTransaction and total stars update
    student = (
        await db.execute(select(StudentProfile).where(StudentProfile.id == sub.student_id))
    ).scalar_one()

    ref_id = f"grade_{sub.id}"
    existing_tx = (
        await db.execute(
            select(StarTransaction).where(
                StarTransaction.student_id == sub.student_id,
                StarTransaction.reason == StarTransactionReason.TEACHER_ADJUSTMENT,
                StarTransaction.reference_id == ref_id,
            )
        )
    ).scalar_one_or_none()

    assignment_title = sub.assignment.title if sub.assignment else "homework"
    if existing_tx:
        existing_tx.amount = stars
        existing_tx.description = f"Teacher approved AI speaking grade stars for '{assignment_title}'"
    elif stars > 0:
        tx = StarTransaction(
            student_id=sub.student_id,
            amount=stars,
            reason=StarTransactionReason.TEACHER_ADJUSTMENT,
            reference_id=ref_id,
            description=f"Teacher approved AI speaking grade stars for '{assignment_title}'",
        )
        db.add(tx)

    await db.flush()

    total = (
        await db.execute(
            select(func.coalesce(func.sum(StarTransaction.amount), 0)).where(
                StarTransaction.student_id == sub.student_id
            )
        )
    ).scalar_one()
    student.total_stars = max(0, int(total))

    if score_10 >= 10:
        await award_lightning(
            db,
            student_id=sub.student_id,
            assignment_id=sub.assignment_id,
        )

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Conflict while approving speaking grade. Please retry.",
        ) from exc
    sub = await _get_submission_or_404(sub.id, db)

    # Dispatch progress notification to linked parent via Telegram
    if student.parent_telegram_chat_id:
        import asyncio
        from app.services.telegram_bot import notify_parent_submission_graded
        asyncio.create_task(
            notify_parent_submission_graded(
                chat_id=student.parent_telegram_chat_id,
                student_name=student.full_name,
                assignment_title=assignment_title,
                score=score_10,
                stars=stars,
                feedback="Speaking topshirig'i o'qituvchi tomonidan baholandi",
            )
        )

    return _submission_to_out(sub)


@router.post(
    "/{submission_id}/verify-code",
    response_model=SubmissionOut,
    dependencies=[Depends(require_teacher)],
)
async def verify_submission_code_route(
    submission_id: uuid.UUID,
    code: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Teacher on-demand verification code and anti-tamper inspection for notebook photos.
    """
    sub = await _get_submission_or_404(submission_id, db)
    target_code = (code or sub.verification_code or "").strip().upper()
    if not target_code:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ushbu topshiriqda tekshiruv kodi ko'rsatilmagan.",
        )

    img_bytes = None
    target_mime = "image/jpeg"

    if sub.images and len(sub.images) > 0:
        first_img = sub.images[0]
        abs_p = await resolve_submission_file_async(first_img.file_path, db=db, fallback_name=first_img.file_original_name)
        from pathlib import Path
        p = Path(abs_p)
        if p.exists() and p.is_file():
            img_bytes = p.read_bytes()
            target_mime = first_img.file_content_type or "image/jpeg"

    if not img_bytes and sub.file_path and (sub.file_content_type or "").startswith("image/"):
        abs_p = await resolve_submission_file_async(sub.file_path, db=db, fallback_name=sub.file_original_name)
        from pathlib import Path
        p = Path(abs_p)
        if p.exists() and p.is_file():
            img_bytes = p.read_bytes()
            target_mime = sub.file_content_type or "image/jpeg"

    if not img_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tekshirish uchun daftarning rasm fayli topilmadi.",
        )

    from app.services.anti_cheat import verify_handwritten_code_and_tampering
    v_res = await verify_handwritten_code_and_tampering(
        image_bytes=img_bytes,
        expected_code=target_code,
        mime_type=target_mime,
    )

    sub.verification_code = target_code
    sub.verification_code_matched = v_res.get("code_matched")
    sub.tampering_detected = bool(v_res.get("tampering_detected", False))
    if sub.tampering_detected:
        sub.is_suspicious = True
        sub.flag_reason = f"🚨 Tahrirlangan (Tampering): {v_res.get('reason')}"
    elif v_res.get("code_matched") is False and not v_res.get("is_fallback"):
        sub.is_suspicious = True
        sub.flag_reason = f"⚠️ Tekshiruv kodi mos kelmadi ({target_code}): {v_res.get('reason')}"

    await db.commit()
    sub = await _get_submission_or_404(submission_id, db)
    return _submission_to_out(sub)





