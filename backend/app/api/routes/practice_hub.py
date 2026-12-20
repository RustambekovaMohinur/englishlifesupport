from datetime import datetime, timedelta
import json
import logging
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_student_profile, get_current_user, require_teacher
from app.db.session import get_db
from app.models.group import Group
from app.models.practice_hub import (
    OptionalListeningAttempt,
    OptionalListeningTest,
    PracticeStarLedger,
    StickerRedemption,
)
from app.models.student import StudentProfile
from app.models.user import User, UserRole
from app.services.practice_test_ai import (
    AnswerKeyEntry,
    PassageItem,
    QuestionItem,
    analyze_missed_questions_ai,
    extract_embedded_audio_from_html,
    extract_structured_test_from_material,
    extract_text_from_pdf_bytes,
    grade_answers_deterministically,
    parse_raw_answer_key,
    strip_base64_data_uris,
    strip_html_to_clean_text,
)
from app.utils.datetimes import ensure_utc, utcnow
from app.utils.files import (
    _compress_audio_file,
    _compress_video_file,
    get_upload_root,
    resolve_submission_file_async,
    save_file_blob,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/practice-hub", tags=["practice-hub"])

VALID_BUCKETS = ("part_1", "part_2", "part_3", "part_4", "full")
BUCKET_LABELS = {
    "part_1": "Part 1",
    "part_2": "Part 2",
    "part_3": "Part 3",
    "part_4": "Part 4",
    "full": "Full",
}

STICKER_COST_STARS = 500
STICKER_DURATION_DAYS = 7
DAILY_REDO_BONUS_CAP = 60

STICKER_CATALOG = [
    {"code": "crown", "emoji": "👑", "label": "Royal Crown", "cost": STICKER_COST_STARS, "duration_days": STICKER_DURATION_DAYS},
    {"code": "flame", "emoji": "🔥", "label": "Streak Flame", "cost": STICKER_COST_STARS, "duration_days": STICKER_DURATION_DAYS},
    {"code": "diamond", "emoji": "💎", "label": "Band 9 Diamond", "cost": STICKER_COST_STARS, "duration_days": STICKER_DURATION_DAYS},
    {"code": "dove", "emoji": "🕊️", "label": "Calm Dove", "cost": STICKER_COST_STARS, "duration_days": STICKER_DURATION_DAYS},
    {"code": "lightning", "emoji": "⚡", "label": "Speed Bolt", "cost": STICKER_COST_STARS, "duration_days": STICKER_DURATION_DAYS},
    {"code": "starlight", "emoji": "🌟", "label": "Gold Star", "cost": STICKER_COST_STARS, "duration_days": STICKER_DURATION_DAYS},
    {"code": "trophy", "emoji": "🏆", "label": "Listening Champ", "cost": STICKER_COST_STARS, "duration_days": STICKER_DURATION_DAYS},
]
STICKER_BY_CODE = {s["code"]: s for s in STICKER_CATALOG}

_schema_ensured = False


async def ensure_practice_hub_schema(db: AsyncSession) -> None:
    """Idempotent additive DDL so Practice Hub tables & StudentProfile columns always exist without destructive migrations."""
    global _schema_ensured
    if _schema_ensured:
        return
    try:
        dialect = db.bind.dialect.name if db.bind is not None else "postgresql"
        if dialect == "postgresql":
            await db.execute(text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS practice_stars INTEGER NOT NULL DEFAULT 0"))
            await db.execute(text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS active_nameplate_sticker VARCHAR(32)"))
            await db.execute(text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS active_nameplate_label VARCHAR(64)"))
            await db.execute(text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS nameplate_sticker_expires_at TIMESTAMP WITH TIME ZONE"))
            await db.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS optional_listening_tests (
                        id UUID PRIMARY KEY,
                        title VARCHAR(255) NOT NULL,
                        bucket VARCHAR(32) NOT NULL,
                        skill_type VARCHAR(32) NOT NULL DEFAULT 'listening',
                        group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
                        instructions TEXT,
                        html_content TEXT NOT NULL,
                        file_original_name VARCHAR(255),
                        total_questions INTEGER NOT NULL DEFAULT 10,
                        audio_lock_enabled BOOLEAN NOT NULL DEFAULT TRUE,
                        created_by UUID REFERENCES users(id) ON DELETE SET NULL,
                        is_active BOOLEAN NOT NULL DEFAULT TRUE,
                        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                        updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
                    )
                    """
                )
            )
            await db.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS optional_listening_attempts (
                        id UUID PRIMARY KEY,
                        test_id UUID NOT NULL REFERENCES optional_listening_tests(id) ON DELETE CASCADE,
                        student_id UUID NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
                        attempt_number INTEGER NOT NULL DEFAULT 1,
                        correct_answers INTEGER NOT NULL DEFAULT 0,
                        total_questions INTEGER NOT NULL DEFAULT 10,
                        score_percentage DOUBLE PRECISION NOT NULL DEFAULT 0.0,
                        time_spent_seconds INTEGER NOT NULL DEFAULT 0,
                        audio_lock_mode VARCHAR(32) NOT NULL DEFAULT 'locked',
                        stars_awarded INTEGER NOT NULL DEFAULT 0,
                        idempotency_key VARCHAR(128) UNIQUE,
                        answers_json TEXT,
                        completed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
                    )
                    """
                )
            )
            await db.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS practice_star_ledger (
                        id UUID PRIMARY KEY,
                        student_id UUID NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
                        source_type VARCHAR(32) NOT NULL,
                        source_id VARCHAR(128),
                        delta INTEGER NOT NULL,
                        reason VARCHAR(255) NOT NULL,
                        idempotency_key VARCHAR(160) UNIQUE NOT NULL,
                        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
                    )
                    """
                )
            )
            await db.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS sticker_redemptions (
                        id UUID PRIMARY KEY,
                        student_id UUID NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
                        sticker_code VARCHAR(64) NOT NULL,
                        sticker_emoji VARCHAR(32) NOT NULL,
                        sticker_label VARCHAR(64) NOT NULL,
                        cost_stars INTEGER NOT NULL DEFAULT 500,
                        redeemed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                        expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
                        idempotency_key VARCHAR(160) UNIQUE NOT NULL
                    )
                    """
                )
            )
            # Additive idempotent columns for Structured Interactive Test Engine
            for ddl in (
                "ALTER TABLE optional_listening_tests ADD COLUMN IF NOT EXISTS passages_json TEXT",
                "ALTER TABLE optional_listening_tests ADD COLUMN IF NOT EXISTS questions_json TEXT",
                "ALTER TABLE optional_listening_tests ADD COLUMN IF NOT EXISTS answer_key_json TEXT",
                "ALTER TABLE optional_listening_tests ADD COLUMN IF NOT EXISTS audio_file_path VARCHAR(512)",
                "ALTER TABLE optional_listening_tests ADD COLUMN IF NOT EXISTS audio_file_name VARCHAR(255)",
                "ALTER TABLE optional_listening_tests ADD COLUMN IF NOT EXISTS audio_url VARCHAR(1024)",
                "ALTER TABLE optional_listening_tests ADD COLUMN IF NOT EXISTS explanation_video_path VARCHAR(512)",
                "ALTER TABLE optional_listening_tests ADD COLUMN IF NOT EXISTS explanation_video_name VARCHAR(255)",
                "ALTER TABLE optional_listening_tests ADD COLUMN IF NOT EXISTS explanation_video_url VARCHAR(1024)",
                "ALTER TABLE optional_listening_attempts ADD COLUMN IF NOT EXISTS review_json TEXT",
            ):
                await db.execute(text(ddl))
            await db.commit()
        _schema_ensured = True
    except Exception as exc:
        logger.warning("ensure_practice_hub_schema non-fatal warning: %s", exc)
        try:
            await db.rollback()
        except Exception:
            pass


def get_active_nameplate(profile: StudentProfile | Any) -> tuple[str | None, str | None, datetime | None]:
    """Returns (emoji, label, expires_at) ONLY if the 7-day sticker has not expired."""
    sticker = getattr(profile, "active_nameplate_sticker", None)
    label = getattr(profile, "active_nameplate_label", None)
    exp = getattr(profile, "nameplate_sticker_expires_at", None)
    if not sticker or not exp:
        return None, None, None
    if ensure_utc(exp) <= ensure_utc(utcnow()):
        return None, None, None
    return sticker, label, ensure_utc(exp)


async def award_practice_stars_atomic(
    db: AsyncSession,
    *,
    student_id: uuid.UUID,
    source_type: str,
    source_id: str | None,
    amount: int,
    reason: str,
    idempotency_key: str,
) -> int:
    """
    Idempotently awards Practice Stars (strictly separate from formal grades).
    Returns actual stars awarded (0 if idempotency_key was already processed or amount <= 0).
    """
    if amount <= 0:
        return 0
    await ensure_practice_hub_schema(db)

    existing = (
        await db.execute(
            select(PracticeStarLedger).where(PracticeStarLedger.idempotency_key == idempotency_key)
        )
    ).scalar_one_or_none()
    if existing is not None:
        return 0

    stmt = select(StudentProfile).where(StudentProfile.id == student_id)
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        stmt = stmt.with_for_update()
    student = (await db.execute(stmt)).scalar_one_or_none()
    if student is None:
        return 0

    now = utcnow()
    entry = PracticeStarLedger(
        student_id=student.id,
        source_type=source_type,
        source_id=source_id,
        delta=amount,
        reason=reason[:250],
        idempotency_key=idempotency_key[:160],
        created_at=now,
    )
    db.add(entry)
    student.practice_stars = int(getattr(student, "practice_stars", 0) or 0) + int(amount)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        return 0
    return int(amount)


# --- Pydantic Schemas ---


class AttemptSubmitRequest(BaseModel):
    correct_answers: int | None = Field(default=None, ge=0, le=500)
    total_questions: int | None = Field(default=None, ge=1, le=500)
    time_spent_seconds: int = Field(default=0, ge=0, le=86400)
    audio_lock_mode: str = Field(default="locked", max_length=32)
    idempotency_key: str | None = Field(default=None, max_length=128)
    answers_json: str | None = None
    student_answers: dict[str, str] | None = None
    proof_bookmarks: dict[str, str] | None = None


class RedeemStickerRequest(BaseModel):
    sticker_code: str = Field(..., min_length=1, max_length=64)
    idempotency_key: str | None = Field(default=None, max_length=160)


# --- Helpers ---


def _normalize_bucket(raw: str) -> str:
    b = (raw or "").strip().lower().replace(" ", "_").replace("-", "_")
    if b in ("1", "part1", "part_1"):
        return "part_1"
    if b in ("2", "part2", "part_2"):
        return "part_2"
    if b in ("3", "part3", "part_3"):
        return "part_3"
    if b in ("4", "part4", "part_4"):
        return "part_4"
    if b in ("full", "full_test", "full_listening", "all_parts"):
        return "full"
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Invalid bucket. Must be one of: part_1, part_2, part_3, part_4, full.",
    )


def _summarize_student_attempts(attempts: list[OptionalListeningAttempt]) -> dict[str, Any]:
    if not attempts:
        return {
            "completed": False,
            "attempt_count": 0,
            "best_score": None,
            "best_correct": None,
            "latest_score": None,
            "latest_correct": None,
            "first_completed_at": None,
            "latest_completed_at": None,
        }
    ordered = sorted(attempts, key=lambda a: (a.attempt_number, ensure_utc(a.completed_at)))
    first_att = ordered[0]
    latest_att = ordered[-1]
    best_att = max(ordered, key=lambda a: (a.score_percentage, a.correct_answers, ensure_utc(a.completed_at)))
    return {
        "completed": True,
        "attempt_count": len(ordered),
        "best_score": round(float(best_att.score_percentage), 1),
        "best_correct": int(best_att.correct_answers),
        "latest_score": round(float(latest_att.score_percentage), 1),
        "latest_correct": int(latest_att.correct_answers),
        "first_completed_at": ensure_utc(first_att.completed_at).isoformat(),
        "latest_completed_at": ensure_utc(latest_att.completed_at).isoformat(),
    }


# ============================================================================
# 1. OPTIONAL .HTML LISTENING HUB (5-BUCKET ARCHITECTURE)
# ============================================================================


def _safe_json_loads(raw: str | None, fallback: Any) -> Any:
    if not raw or not raw.strip():
        return fallback
    try:
        return json.loads(raw)
    except Exception:
        return fallback


def _sanitize_questions_for_student(raw_questions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Strips any accidental answer/key/proof fields so students ONLY receive question prompts & options."""
    cleaned: list[dict[str, Any]] = []
    for idx, q in enumerate(raw_questions):
        if not isinstance(q, dict):
            continue
        cleaned.append(
            {
                "id": str(q.get("id") or f"q_{idx + 1}"),
                "number": int(q.get("number") or (idx + 1)),
                "part": str(q.get("part") or "Part 1"),
                "type": str(q.get("type") or "gap_fill"),
                "prompt": str(q.get("prompt") or f"Question {idx + 1}"),
                "options": [str(o) for o in (q.get("options") or []) if str(o).strip()],
                "group_instruction": str(q.get("group_instruction") or ""),
                "word_limit": str(q.get("word_limit") or ""),
            }
        )
    return cleaned


MAX_PRACTICE_HTML_BYTES = 30 * 1024 * 1024  # 30 MB for real IELTS .html files with embedded audio


def _audio_ext_for_mime(mime: str | None) -> str:
    m = (mime or "").lower()
    if "mpeg" in m or "mp3" in m:
        return ".mp3"
    if "wav" in m:
        return ".wav"
    if "ogg" in m:
        return ".ogg"
    if "webm" in m:
        return ".webm"
    if "mp4" in m or "m4a" in m or "aac" in m:
        return ".m4a"
    return ".mp3"


@router.post("/ai-import", dependencies=[Depends(require_teacher)])
async def ai_import_practice_test(
    skill_type: str = Form(default="reading"),
    bucket: str = Form(default="part_1"),
    raw_material: str = Form(default=""),
    raw_answer_key: str = Form(default=""),
    file: UploadFile | None = File(default=None),
    db: AsyncSession = Depends(get_db),
):
    """
    Teacher AI-Assisted IELTS Importer:
    - Accepts up to 30 MB .html / .txt / .md / .pdf files (supports real IELTS .html files with embedded audio).
    - Preserves & extracts embedded <audio> (base64 or external URL) as the test's default audio source
      while stripping heavy base64 blobs ONLY from the text copy sent to Gemini.
    """
    await ensure_practice_hub_schema(db)
    norm_skill = "reading" if (skill_type or "").strip().lower() == "reading" else "listening"
    norm_bucket = _normalize_bucket(bucket)

    material_text = (raw_material or "").strip()
    source_filename = (file.filename if file and file.filename else "worksheet.html")
    if file is not None and file.filename:
        raw_bytes = await file.read()
        if len(raw_bytes) > MAX_PRACTICE_HTML_BYTES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Uploaded file exceeds 30 MB limit",
            )
        ext = Path(file.filename).suffix.lower()
        if ext == ".pdf" or (file.content_type or "").lower() == "application/pdf":
            material_text = extract_text_from_pdf_bytes(raw_bytes)
        else:
            try:
                material_text = raw_bytes.decode("utf-8")
            except UnicodeDecodeError:
                material_text = raw_bytes.decode("latin-1", errors="replace")

    if not material_text and not (raw_answer_key or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please upload a file, paste worksheet material, or provide an answer key.",
        )

    # Extract & preserve embedded audio BEFORE stripping HTML for Gemini
    emb_bytes, emb_mime, emb_url = extract_embedded_audio_from_html(material_text)
    extracted_audio_path: str | None = None
    extracted_audio_name: str | None = None
    if emb_bytes:
        aud_dir = get_upload_root() / "practice_hub" / "audio"
        aud_dir.mkdir(parents=True, exist_ok=True)
        aud_ext = _audio_ext_for_mime(emb_mime)
        raw_aud_dest = aud_dir / f"{uuid.uuid4().hex}_raw{aud_ext}"
        raw_aud_dest.write_bytes(emb_bytes)
        final_aud, final_aud_name, final_aud_ct, _ = await _compress_audio_file(
            raw_aud_dest, aud_dir, f"{Path(source_filename).stem}_audio{aud_ext}", emb_mime or "audio/mpeg"
        )
        extracted_audio_path = str(final_aud.relative_to(get_upload_root())).replace("\\", "/")
        extracted_audio_name = final_aud_name
        final_aud_bytes = final_aud.read_bytes()
        emb_bytes = final_aud_bytes
        emb_mime = final_aud_ct
        await save_file_blob(db, extracted_audio_path, final_aud_bytes, final_aud_ct, extracted_audio_name)

    extracted = await extract_structured_test_from_material(
        material_text,
        skill_type="listening" if (emb_bytes or emb_url) else norm_skill,
        bucket=norm_bucket,
        raw_answer_key=raw_answer_key or "",
    )
    if emb_bytes or emb_url:
        extracted.skill_type = "listening"
        extracted.embedded_audio_detected = True
        extracted.embedded_audio_mime = emb_mime
        extracted.embedded_audio_size_bytes = len(emb_bytes) if emb_bytes else 0
        extracted.embedded_audio_url = emb_url
        extracted.extracted_audio_path = extracted_audio_path
        extracted.extracted_audio_name = extracted_audio_name

    return extracted.model_dump()


@router.get("/tests")
async def list_optional_tests(
    bucket: str | None = Query(default=None),
    group_id: str | None = Query(default=None),
    skill_type: str | None = Query(default=None),
    search: str | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await ensure_practice_hub_schema(db)

    query = (
        select(OptionalListeningTest, Group.name)
        .outerjoin(Group, OptionalListeningTest.group_id == Group.id)
        .where(OptionalListeningTest.is_active.is_(True))
    )

    if bucket and bucket.strip().lower() not in ("all", ""):
        query = query.where(OptionalListeningTest.bucket == _normalize_bucket(bucket))

    if skill_type and skill_type.strip().lower() in ("listening", "reading"):
        query = query.where(OptionalListeningTest.skill_type == skill_type.strip().lower())

    if search and search.strip():
        like = f"%{search.strip()}%"
        query = query.where(
            or_(
                OptionalListeningTest.title.ilike(like),
                OptionalListeningTest.instructions.ilike(like),
            )
        )

    student_profile: StudentProfile | None = None
    if current_user.role == UserRole.STUDENT:
        # Global Non-Siloed Catalog: ALL published Reading & Listening tests are available to ALL students across levels
        student_profile = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
    elif group_id and group_id.strip() and group_id.strip().lower() not in ("all", "__all__"):
        try:
            gid = uuid.UUID(group_id.strip())
            query = query.where(
                or_(
                    OptionalListeningTest.group_id.is_(None),
                    OptionalListeningTest.group_id == gid,
                )
            )
        except ValueError:
            pass

    query = query.order_by(OptionalListeningTest.created_at.desc())
    rows = (await db.execute(query)).all()

    test_ids = [t.id for t, _ in rows]
    attempts_by_test: dict[uuid.UUID, list[OptionalListeningAttempt]] = {}
    if student_profile and test_ids:
        att_rows = (
            await db.execute(
                select(OptionalListeningAttempt).where(
                    OptionalListeningAttempt.student_id == student_profile.id,
                    OptionalListeningAttempt.test_id.in_(test_ids),
                )
            )
        ).scalars().all()
        for a in att_rows:
            attempts_by_test.setdefault(a.test_id, []).append(a)

    completion_counts: dict[uuid.UUID, int] = {}
    if test_ids:
        cnt_rows = (
            await db.execute(
                select(
                    OptionalListeningAttempt.test_id,
                    func.count(func.distinct(OptionalListeningAttempt.student_id)),
                )
                .where(OptionalListeningAttempt.test_id.in_(test_ids))
                .group_by(OptionalListeningAttempt.test_id)
            )
        ).all()
        completion_counts = {tid: int(c) for tid, c in cnt_rows}

    norm_status = (status_filter or "all").strip().lower()
    result = []
    for test, grp_name in rows:
        summary = _summarize_student_attempts(attempts_by_test.get(test.id, []))
        if norm_status == "done" and not summary["completed"]:
            continue
        if norm_status in ("not_done", "not done", "pending") and summary["completed"]:
            continue
        has_structured = bool(test.questions_json and test.questions_json.strip() not in ("", "[]"))
        has_audio = bool(test.audio_file_path or test.audio_url)
        has_exp_video = bool(test.explanation_video_path or test.explanation_video_url)
        result.append(
            {
                "id": str(test.id),
                "title": test.title,
                "bucket": test.bucket,
                "bucket_label": BUCKET_LABELS.get(test.bucket, test.bucket),
                "skill_type": test.skill_type,
                "group_id": str(test.group_id) if test.group_id else None,
                "group_name": grp_name or "All Students",
                "instructions": test.instructions or "",
                "file_original_name": test.file_original_name,
                "total_questions": test.total_questions,
                "audio_lock_enabled": bool(test.audio_lock_enabled),
                "has_structured_questions": has_structured,
                "has_audio": has_audio,
                "has_explanation_video": has_exp_video,
                "unique_students_completed": completion_counts.get(test.id, 0),
                "created_at": ensure_utc(test.created_at).isoformat(),
                **summary,
            }
        )
    return result


@router.get("/tests/{test_id}")
async def get_optional_test_detail(
    test_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await ensure_practice_hub_schema(db)

    row = (
        await db.execute(
            select(OptionalListeningTest, Group.name)
            .outerjoin(Group, OptionalListeningTest.group_id == Group.id)
            .where(OptionalListeningTest.id == test_id, OptionalListeningTest.is_active.is_(True))
        )
    ).first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Optional practice test not found")

    test, grp_name = row
    summary = _summarize_student_attempts([])
    latest_review: dict[str, Any] | None = None
    attempt_history: list[dict[str, Any]] = []
    is_student = current_user.role == UserRole.STUDENT

    if is_student:
        sp = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        if sp:
            atts = (
                await db.execute(
                    select(OptionalListeningAttempt)
                    .where(
                        OptionalListeningAttempt.test_id == test.id,
                        OptionalListeningAttempt.student_id == sp.id,
                    )
                    .order_by(OptionalListeningAttempt.attempt_number.asc())
                )
            ).scalars().all()
            summary = _summarize_student_attempts(list(atts))
            for a in atts:
                attempt_history.append(
                    {
                        "id": str(a.id),
                        "attempt_number": a.attempt_number,
                        "correct_answers": a.correct_answers,
                        "total_questions": a.total_questions,
                        "score_percentage": round(float(a.score_percentage), 1),
                        "time_spent_seconds": a.time_spent_seconds,
                        "completed_at": ensure_utc(a.completed_at).isoformat(),
                        "has_review": bool(a.review_json),
                    }
                )
            if atts and atts[-1].review_json:
                latest_review = _safe_json_loads(atts[-1].review_json, None)

    passages = _safe_json_loads(test.passages_json, [])
    questions_raw = _safe_json_loads(test.questions_json, [])

    # Never leak raw uploaded HTML to student clients: if a legacy test only had html_content,
    # synthesize clean plain-text passage server-side so raw HTML source is never sent to students.
    if not passages and not questions_raw and test.html_content:
        clean_legacy = strip_html_to_clean_text(test.html_content)
        if clean_legacy:
            passages = [
                {
                    "id": "p_1",
                    "label": "Passage 1" if test.skill_type == "reading" else BUCKET_LABELS.get(test.bucket, "Part 1"),
                    "title": test.title,
                    "content": clean_legacy,
                }
            ]

    audio_stream_url = f"/api/v1/practice-hub/tests/{test.id}/audio" if test.audio_file_path else None
    has_exp_video = bool(test.explanation_video_path or test.explanation_video_url)
    can_view_video = (not is_student) or bool(summary.get("completed"))

    payload: dict[str, Any] = {
        "id": str(test.id),
        "title": test.title,
        "bucket": test.bucket,
        "bucket_label": BUCKET_LABELS.get(test.bucket, test.bucket),
        "skill_type": test.skill_type,
        "group_id": str(test.group_id) if test.group_id else None,
        "group_name": grp_name or "All Students",
        "instructions": test.instructions or "",
        "file_original_name": test.file_original_name,
        "total_questions": test.total_questions,
        "audio_lock_enabled": bool(test.audio_lock_enabled),
        "passages": passages,
        "questions": _sanitize_questions_for_student(questions_raw),
        "has_structured_questions": len(questions_raw) > 0,
        "has_audio": bool(test.audio_file_path or test.audio_url),
        "audio_stream_url": audio_stream_url,
        "audio_url": test.audio_url,
        "has_explanation_video": has_exp_video,
        "explanation_video_name": test.explanation_video_name,
        "explanation_video_url": test.explanation_video_url if can_view_video else None,
        "explanation_video_stream_url": (
            f"/api/v1/practice-hub/tests/{test.id}/explanation-video"
            if (can_view_video and test.explanation_video_path)
            else None
        ),
        "attempt_history": attempt_history,
        "latest_review": latest_review,
        "created_at": ensure_utc(test.created_at).isoformat(),
        **summary,
    }

    # STRICT SECURITY: Only teachers ever receive answer_key (never students!)
    if not is_student:
        payload["answer_key"] = _safe_json_loads(test.answer_key_json, {})

    return payload


@router.get("/tests/{test_id}/audio")
async def stream_practice_test_audio(
    test_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await ensure_practice_hub_schema(db)
    test = (
        await db.execute(
            select(OptionalListeningTest).where(
                OptionalListeningTest.id == test_id,
                OptionalListeningTest.is_active.is_(True),
            )
        )
    ).scalar_one_or_none()
    if not test or not test.audio_file_path:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Audio track not found")

    path = await resolve_submission_file_async(
        test.audio_file_path, db=db, fallback_name=test.audio_file_name or "audio.mp3"
    )
    ext = path.suffix.lower()
    mime_map = {
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".m4a": "audio/mp4",
        ".ogg": "audio/ogg",
        ".webm": "audio/webm",
        ".aac": "audio/aac",
    }
    media_type = mime_map.get(ext, "audio/mpeg")
    return FileResponse(
        path=path,
        media_type=media_type,
        filename=test.audio_file_name or "listening_audio.mp3",
        content_disposition_type="inline",
        headers={
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, max-age=3600",
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )


@router.get("/tests/{test_id}/explanation-video")
async def stream_practice_explanation_video(
    test_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await ensure_practice_hub_schema(db)
    test = (
        await db.execute(
            select(OptionalListeningTest).where(
                OptionalListeningTest.id == test_id,
                OptionalListeningTest.is_active.is_(True),
            )
        )
    ).scalar_one_or_none()
    if not test or not test.explanation_video_path:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Explanation video not found")

    if current_user.role == UserRole.STUDENT:
        sp = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        has_att = False
        if sp:
            cnt = (
                await db.execute(
                    select(func.count(OptionalListeningAttempt.id)).where(
                        OptionalListeningAttempt.test_id == test.id,
                        OptionalListeningAttempt.student_id == sp.id,
                    )
                )
            ).scalar_one()
            has_att = int(cnt or 0) > 0
        if not has_att:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Complete the test first to unlock the teacher's explanation video.",
            )

    path = await resolve_submission_file_async(
        test.explanation_video_path, db=db, fallback_name=test.explanation_video_name or "explanation.mp4"
    )
    return FileResponse(
        path=path,
        media_type="video/mp4",
        filename=test.explanation_video_name or "explanation.mp4",
        content_disposition_type="inline",
        headers={
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, max-age=3600",
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )


@router.post("/tests", status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_teacher)])
async def create_optional_test(
    title: str = Form(...),
    bucket: str = Form(...),
    skill_type: str = Form(default="listening"),
    group_id: str | None = Form(default=None),
    instructions: str | None = Form(default=""),
    total_questions: int = Form(default=10),
    audio_lock_enabled: bool = Form(default=True),
    html_content: str | None = Form(default=None),
    passages_json: str | None = Form(default=None),
    questions_json: str | None = Form(default=None),
    answer_key_json: str | None = Form(default=None),
    raw_answer_key: str | None = Form(default=None),
    audio_url: str | None = Form(default=None),
    extracted_audio_path: str | None = Form(default=None),
    extracted_audio_name: str | None = Form(default=None),
    explanation_video_url: str | None = Form(default=None),
    file: UploadFile | None = File(default=None),
    audio_file: UploadFile | None = File(default=None),
    explanation_video_file: UploadFile | None = File(default=None),
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    await ensure_practice_hub_schema(db)

    clean_title = (title or "").strip()
    if not clean_title:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Title is required")

    norm_bucket = _normalize_bucket(bucket)
    norm_skill = "reading" if (skill_type or "").strip().lower() == "reading" else "listening"

    resolved_html = (html_content or "").strip()
    orig_name: str | None = None
    if file is not None and file.filename:
        orig_name = file.filename
        raw_bytes = await file.read()
        if len(raw_bytes) > MAX_PRACTICE_HTML_BYTES:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file exceeds 30 MB limit")
        try:
            resolved_html = raw_bytes.decode("utf-8")
        except UnicodeDecodeError:
            resolved_html = raw_bytes.decode("latin-1", errors="replace")

    # Validate structured passages, questions, and answer_key with Pydantic
    validated_passages: list[dict[str, Any]] = []
    if passages_json and passages_json.strip():
        raw_p = _safe_json_loads(passages_json, [])
        if isinstance(raw_p, list):
            validated_passages = [PassageItem(**p).model_dump() for p in raw_p if isinstance(p, dict)]

    validated_questions: list[dict[str, Any]] = []
    if questions_json and questions_json.strip():
        raw_q = _safe_json_loads(questions_json, [])
        if isinstance(raw_q, list):
            validated_questions = [QuestionItem(**q).model_dump() for q in raw_q if isinstance(q, dict)]

    validated_key: dict[str, dict[str, Any]] = {}
    if answer_key_json and answer_key_json.strip():
        raw_k = _safe_json_loads(answer_key_json, {})
        if isinstance(raw_k, dict):
            for k, v in raw_k.items():
                if isinstance(v, dict):
                    validated_key[str(k)] = AnswerKeyEntry(**v).model_dump()
                elif isinstance(v, str) and v.strip():
                    validated_key[str(k)] = AnswerKeyEntry(accepted=[v.strip()]).model_dump()
    elif raw_answer_key and raw_answer_key.strip():
        parsed_k = parse_raw_answer_key(raw_answer_key)
        validated_key = {k: v.model_dump() for k, v in parsed_k.items()}

    if not validated_questions and not resolved_html.strip() and not validated_passages:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please provide structured questions/passages or upload worksheet material.",
        )

    # Save optional uploaded audio file to storage (override), OR preserve extracted/embedded HTML audio automatically
    saved_audio_path: str | None = None
    saved_audio_name: str | None = None
    resolved_audio_url: str | None = (audio_url or "").strip() or None

    if audio_file is not None and audio_file.filename:
        aud_dir = get_upload_root() / "practice_hub" / "audio"
        aud_dir.mkdir(parents=True, exist_ok=True)
        aud_ext = Path(audio_file.filename).suffix.lower() or ".mp3"
        raw_aud_dest = aud_dir / f"{uuid.uuid4().hex}_raw{aud_ext}"
        aud_bytes = await audio_file.read()
        if len(aud_bytes) > 60 * 1024 * 1024:
            raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Audio exceeds 60MB limit")
        raw_aud_dest.write_bytes(aud_bytes)
        final_aud, final_aud_name, final_aud_ct, _ = await _compress_audio_file(
            raw_aud_dest, aud_dir, Path(audio_file.filename).name, audio_file.content_type or "audio/mpeg"
        )
        saved_audio_path = str(final_aud.relative_to(get_upload_root())).replace("\\", "/")
        saved_audio_name = final_aud_name
        await save_file_blob(db, saved_audio_path, final_aud.read_bytes(), final_aud_ct, saved_audio_name)
    elif extracted_audio_path and extracted_audio_path.strip().startswith("practice_hub/audio/"):
        saved_audio_path = extracted_audio_path.strip()
        saved_audio_name = (extracted_audio_name or "embedded_audio.mp3").strip()
    elif not resolved_audio_url and resolved_html:
        emb_bytes, emb_mime, emb_url = extract_embedded_audio_from_html(resolved_html)
        if emb_bytes:
            aud_dir = get_upload_root() / "practice_hub" / "audio"
            aud_dir.mkdir(parents=True, exist_ok=True)
            aud_ext = _audio_ext_for_mime(emb_mime)
            raw_aud_dest = aud_dir / f"{uuid.uuid4().hex}_raw{aud_ext}"
            raw_aud_dest.write_bytes(emb_bytes)
            final_aud, final_aud_name, final_aud_ct, _ = await _compress_audio_file(
                raw_aud_dest, aud_dir, f"{Path(orig_name or 'listening').stem}_audio{aud_ext}", emb_mime or "audio/mpeg"
            )
            saved_audio_path = str(final_aud.relative_to(get_upload_root())).replace("\\", "/")
            saved_audio_name = final_aud_name
            await save_file_blob(db, saved_audio_path, final_aud.read_bytes(), final_aud_ct, saved_audio_name)
        elif emb_url:
            resolved_audio_url = emb_url

    # Save optional uploaded explanation video (compressed via ffmpeg before B2/DB save)
    saved_video_path: str | None = None
    saved_video_name: str | None = None
    if explanation_video_file is not None and explanation_video_file.filename:
        vid_dir = get_upload_root() / "practice_hub" / "videos"
        vid_dir.mkdir(parents=True, exist_ok=True)
        vid_ext = Path(explanation_video_file.filename).suffix.lower() or ".mp4"
        raw_vid_dest = vid_dir / f"{uuid.uuid4().hex}_raw{vid_ext}"
        vid_bytes = await explanation_video_file.read()
        if len(vid_bytes) > 200 * 1024 * 1024:
            raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Video exceeds 200MB limit")
        raw_vid_dest.write_bytes(vid_bytes)
        final_vid, final_vid_name, final_vid_ct, _ = await _compress_video_file(
            raw_vid_dest, vid_dir, Path(explanation_video_file.filename).name, explanation_video_file.content_type or "video/mp4"
        )
        saved_video_path = str(final_vid.relative_to(get_upload_root())).replace("\\", "/")
        saved_video_name = final_vid_name
        await save_file_blob(db, saved_video_path, final_vid.read_bytes(), final_vid_ct, final_vid_name)

    # Global Non-Siloed Catalog by default (group_id = None -> All Students)
    parsed_gid: uuid.UUID | None = None
    if group_id and group_id.strip() and group_id.strip().lower() not in ("all", "__all__", "null", "none"):
        try:
            parsed_gid = uuid.UUID(group_id.strip())
        except ValueError:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid group_id")

    # Persist raw .html material to disk/B2 storage (NEVER store multi-MB base64/HTML in PostgreSQL)
    db_html_content = ""
    if resolved_html:
        html_dir = get_upload_root() / "practice_hub" / "html"
        html_dir.mkdir(parents=True, exist_ok=True)
        html_dest = html_dir / f"{uuid.uuid4().hex}.html"
        html_raw_bytes = resolved_html.encode("utf-8", errors="ignore")
        html_dest.write_bytes(html_raw_bytes)
        html_rel_path = str(html_dest.relative_to(get_upload_root())).replace("\\", "/")
        await save_file_blob(db, html_rel_path, html_raw_bytes, "text/html; charset=utf-8", orig_name or "worksheet.html")
        if not validated_questions and not validated_passages:
            # Store only compact base64-stripped text fallback when no structured JSON was provided
            db_html_content = strip_base64_data_uris(resolved_html)[:8000]

    resolved_total_q = len(validated_questions) if validated_questions else max(1, min(200, int(total_questions or 10)))

    test = OptionalListeningTest(
        title=clean_title,
        bucket=norm_bucket,
        skill_type=norm_skill,
        group_id=parsed_gid,
        instructions=(instructions or "").strip(),
        html_content=db_html_content,
        file_original_name=orig_name or f"{norm_bucket}_structured.json",
        total_questions=resolved_total_q,
        audio_lock_enabled=bool(audio_lock_enabled),
        passages_json=json.dumps(validated_passages, ensure_ascii=False) if validated_passages else None,
        questions_json=json.dumps(validated_questions, ensure_ascii=False) if validated_questions else None,
        answer_key_json=json.dumps(validated_key, ensure_ascii=False) if validated_key else None,
        audio_file_path=saved_audio_path,
        audio_file_name=saved_audio_name,
        audio_url=resolved_audio_url,
        explanation_video_path=saved_video_path,
        explanation_video_name=saved_video_name,
        explanation_video_url=(explanation_video_url or "").strip() or None,
        created_by=current_user.id,
        is_active=True,
    )
    db.add(test)
    await db.commit()
    await db.refresh(test)

    return {
        "id": str(test.id),
        "title": test.title,
        "bucket": test.bucket,
        "bucket_label": BUCKET_LABELS.get(test.bucket, test.bucket),
        "skill_type": test.skill_type,
        "group_id": str(test.group_id) if test.group_id else None,
        "group_name": "All Students",
        "file_original_name": test.file_original_name,
        "total_questions": test.total_questions,
        "audio_lock_enabled": bool(test.audio_lock_enabled),
        "has_structured_questions": len(validated_questions) > 0,
        "has_audio": bool(saved_audio_path or test.audio_url),
        "has_explanation_video": bool(saved_video_path or test.explanation_video_url),
        "created_at": ensure_utc(test.created_at).isoformat(),
    }


@router.delete("/tests/{test_id}", dependencies=[Depends(require_teacher)])
async def delete_optional_test(
    test_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
):
    await ensure_practice_hub_schema(db)
    test = (await db.execute(select(OptionalListeningTest).where(OptionalListeningTest.id == test_id))).scalar_one_or_none()
    if test is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Optional practice test not found")
    test.is_active = False
    await db.commit()
    return {"success": True, "id": str(test_id)}


@router.post("/tests/{test_id}/attempts")
async def submit_optional_attempt(
    test_id: uuid.UUID,
    body: AttemptSubmitRequest,
    profile: StudentProfile = Depends(get_current_student_profile),
    db: AsyncSession = Depends(get_db),
):
    """
    Records a student's 1st try or Retake attempt on a Reading/Listening Practice Hub test.
    - When structured questions + authoritative answer_key exist, grades DETERMINISTICALLY on the server
      and runs AI Mistake Analysis STRICTLY on missed/incorrect items (zero Writing rubric leakage).
    - Preserves full attempt history and unlocks the teacher's explanation video.
    - Enforces idempotency_key + anti-farm Practice Star caps.
    """
    await ensure_practice_hub_schema(db)

    test = (
        await db.execute(
            select(OptionalListeningTest).where(
                OptionalListeningTest.id == test_id,
                OptionalListeningTest.is_active.is_(True),
            )
        )
    ).scalar_one_or_none()
    if test is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Optional practice test not found")

    idem_key = (body.idempotency_key or "").strip() or None
    if idem_key:
        existing_att = (
            await db.execute(
                select(OptionalListeningAttempt).where(OptionalListeningAttempt.idempotency_key == idem_key)
            )
        ).scalar_one_or_none()
        if existing_att is not None:
            all_atts = (
                await db.execute(
                    select(OptionalListeningAttempt).where(
                        OptionalListeningAttempt.test_id == test.id,
                        OptionalListeningAttempt.student_id == profile.id,
                    )
                )
            ).scalars().all()
            summary = _summarize_student_attempts(list(all_atts))
            return {
                "attempt_id": str(existing_att.id),
                "attempt_number": existing_att.attempt_number,
                "is_redo": existing_att.attempt_number > 1,
                "idempotent_replay": True,
                "stars_awarded": 0,
                "practice_stars_balance": int(getattr(profile, "practice_stars", 0) or 0),
                "review": _safe_json_loads(existing_att.review_json, None),
                "explanation_video_url": test.explanation_video_url,
                "explanation_video_stream_url": (
                    f"/api/v1/practice-hub/tests/{test.id}/explanation-video" if test.explanation_video_path else None
                ),
                "explanation_video_name": test.explanation_video_name,
                **summary,
            }

    prev_attempts = (
        await db.execute(
            select(OptionalListeningAttempt)
            .where(
                OptionalListeningAttempt.test_id == test.id,
                OptionalListeningAttempt.student_id == profile.id,
            )
            .order_by(OptionalListeningAttempt.attempt_number.asc())
        )
    ).scalars().all()

    attempt_num = len(prev_attempts) + 1
    now = utcnow()

    # Deterministic server-side grading when structured questions + answer_key exist
    questions_list = _safe_json_loads(test.questions_json, [])
    answer_key_map = _safe_json_loads(test.answer_key_json, {})
    passages_list = _safe_json_loads(test.passages_json, [])

    review_payload: dict[str, Any] | None = None
    stored_answers_json = body.answers_json

    if questions_list and answer_key_map and body.student_answers is not None:
        graded = grade_answers_deterministically(questions_list, answer_key_map, body.student_answers)
        graded_items = await analyze_missed_questions_ai(
            skill_type=test.skill_type or "listening",
            passages=passages_list,
            graded_items=graded["items"],
        )
        correct_q = int(graded["correct_answers"])
        total_q = int(graded["total_questions"])
        score_pct = float(graded["score_percentage"])
        review_payload = {
            "correct_answers": correct_q,
            "total_questions": total_q,
            "score_percentage": score_pct,
            "items": graded_items,
            "proof_bookmarks": body.proof_bookmarks or {},
        }
        stored_answers_json = json.dumps(
            {"student_answers": body.student_answers, "proof_bookmarks": body.proof_bookmarks or {}},
            ensure_ascii=False,
        )
    else:
        total_q = max(1, int(body.total_questions or test.total_questions or 10))
        correct_q = max(0, min(total_q, int(body.correct_answers or 0)))
        score_pct = round((correct_q / total_q) * 100.0, 1)

    # Anti-farm Practice Stars calculation
    stars_to_award = 0
    star_reason = ""
    if attempt_num == 1:
        stars_to_award = 30 if test.bucket == "full" else 15
        star_reason = f"Completed optional {BUCKET_LABELS.get(test.bucket, test.bucket)}: {test.title}"
    else:
        prev_best_correct = max((a.correct_answers for a in prev_attempts), default=0)
        if correct_q > prev_best_correct:
            day_start = ensure_utc(now).replace(hour=0, minute=0, second=0, microsecond=0)
            today_redo_for_test = (
                await db.execute(
                    select(func.count(OptionalListeningAttempt.id)).where(
                        OptionalListeningAttempt.test_id == test.id,
                        OptionalListeningAttempt.student_id == profile.id,
                        OptionalListeningAttempt.attempt_number > 1,
                        OptionalListeningAttempt.stars_awarded > 0,
                        OptionalListeningAttempt.completed_at >= day_start,
                    )
                )
            ).scalar_one()
            today_redo_stars = (
                await db.execute(
                    select(func.coalesce(func.sum(OptionalListeningAttempt.stars_awarded), 0)).where(
                        OptionalListeningAttempt.student_id == profile.id,
                        OptionalListeningAttempt.attempt_number > 1,
                        OptionalListeningAttempt.completed_at >= day_start,
                    )
                )
            ).scalar_one()
            if int(today_redo_for_test or 0) == 0 and int(today_redo_stars or 0) < DAILY_REDO_BONUS_CAP:
                stars_to_award = min(5, DAILY_REDO_BONUS_CAP - int(today_redo_stars or 0))
                star_reason = f"Re-do improvement bonus on {test.title}"

    attempt = OptionalListeningAttempt(
        test_id=test.id,
        student_id=profile.id,
        attempt_number=attempt_num,
        correct_answers=correct_q,
        total_questions=total_q,
        score_percentage=score_pct,
        time_spent_seconds=max(0, int(body.time_spent_seconds or 0)),
        audio_lock_mode=(body.audio_lock_mode or "locked")[:32],
        stars_awarded=stars_to_award,
        idempotency_key=idem_key,
        answers_json=stored_answers_json,
        review_json=json.dumps(review_payload, ensure_ascii=False) if review_payload else None,
        completed_at=now,
    )
    db.add(attempt)

    awarded = 0
    if stars_to_award > 0:
        ledger_key = f"opt_att:{idem_key}" if idem_key else f"opt_att:{test.id}:{profile.id}:{attempt_num}"
        awarded = await award_practice_stars_atomic(
            db,
            student_id=profile.id,
            source_type=test.skill_type or "listening",
            source_id=str(test.id),
            amount=stars_to_award,
            reason=star_reason,
            idempotency_key=ledger_key,
        )
        attempt.stars_awarded = awarded

    await db.commit()
    await db.refresh(profile)

    all_attempts = list(prev_attempts) + [attempt]
    summary = _summarize_student_attempts(all_attempts)

    return {
        "attempt_id": str(attempt.id),
        "attempt_number": attempt.attempt_number,
        "is_redo": attempt.attempt_number > 1,
        "idempotent_replay": False,
        "stars_awarded": awarded,
        "practice_stars_balance": int(getattr(profile, "practice_stars", 0) or 0),
        "review": review_payload,
        "explanation_video_url": test.explanation_video_url,
        "explanation_video_stream_url": (
            f"/api/v1/practice-hub/tests/{test.id}/explanation-video" if test.explanation_video_path else None
        ),
        "explanation_video_name": test.explanation_video_name,
        **summary,
    }


# ============================================================================
# 2. TEACHER SCOPED ACTIVITY VIEW (GROUP, BUCKET, STUDENT, 1ST TRY / RE-DO)
# ============================================================================


@router.get("/teacher/activity", dependencies=[Depends(require_teacher)])
async def get_teacher_practice_activity(
    group_id: str | None = Query(default=None),
    bucket: str | None = Query(default=None),
    student_id: str | None = Query(default=None),
    test_id: str | None = Query(default=None),
    attempt_type: str = Query(default="all"),  # all | first_try | redo
    limit: int = Query(default=200, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    await ensure_practice_hub_schema(db)

    query = (
        select(
            OptionalListeningAttempt,
            OptionalListeningTest.title,
            OptionalListeningTest.bucket,
            OptionalListeningTest.skill_type,
            StudentProfile,
            Group.name,
        )
        .join(OptionalListeningTest, OptionalListeningAttempt.test_id == OptionalListeningTest.id)
        .join(StudentProfile, OptionalListeningAttempt.student_id == StudentProfile.id)
        .outerjoin(Group, StudentProfile.group_id == Group.id)
    )

    if group_id and group_id.strip():
        try:
            query = query.where(StudentProfile.group_id == uuid.UUID(group_id.strip()))
        except ValueError:
            pass

    if bucket and bucket.strip().lower() not in ("all", ""):
        query = query.where(OptionalListeningTest.bucket == _normalize_bucket(bucket))

    if student_id and student_id.strip():
        try:
            query = query.where(OptionalListeningAttempt.student_id == uuid.UUID(student_id.strip()))
        except ValueError:
            pass

    if test_id and test_id.strip():
        try:
            query = query.where(OptionalListeningAttempt.test_id == uuid.UUID(test_id.strip()))
        except ValueError:
            pass

    at_norm = (attempt_type or "all").strip().lower()
    if at_norm in ("first_try", "first", "1st"):
        query = query.where(OptionalListeningAttempt.attempt_number == 1)
    elif at_norm in ("redo", "re-do", "repeat"):
        query = query.where(OptionalListeningAttempt.attempt_number > 1)

    query = query.order_by(OptionalListeningAttempt.completed_at.desc()).limit(limit)
    rows = (await db.execute(query)).all()

    items = []
    for att, test_title, test_bucket, test_skill, sp, grp_name in rows:
        sticker, sticker_label, _ = get_active_nameplate(sp)
        items.append(
            {
                "id": str(att.id),
                "test_id": str(att.test_id),
                "test_title": test_title,
                "bucket": test_bucket,
                "bucket_label": BUCKET_LABELS.get(test_bucket, test_bucket),
                "skill_type": test_skill,
                "student_id": str(sp.id),
                "student_name": sp.full_name,
                "active_nameplate_sticker": sticker,
                "active_nameplate_label": sticker_label,
                "group_id": str(sp.group_id) if sp.group_id else None,
                "group_name": grp_name or "Unassigned",
                "attempt_number": att.attempt_number,
                "attempt_label": "1st Try" if att.attempt_number == 1 else f"Re-do #{att.attempt_number - 1}",
                "is_redo": att.attempt_number > 1,
                "correct_answers": att.correct_answers,
                "total_questions": att.total_questions,
                "score_percentage": round(float(att.score_percentage), 1),
                "time_spent_seconds": att.time_spent_seconds,
                "audio_lock_mode": att.audio_lock_mode,
                "stars_awarded": att.stars_awarded,
                "completed_at": ensure_utc(att.completed_at).isoformat(),
            }
        )

    return {"items": items, "total": len(items)}


# ============================================================================
# 3. PUBLIC LISTENING LEADERBOARD (COMPETITIVE & AUDITABLE)
# ============================================================================


@router.get("/leaderboard")
async def get_public_listening_leaderboard(
    group_id: str | None = Query(default=None),
    bucket: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Ranks students primarily by:
    1) Most distinct listening tests completed (DESC)
    2) Total correct answers across completed tests (sum of best_correct per test, DESC)
    3) Most recent completion timestamp (DESC)
    """
    await ensure_practice_hub_schema(db)

    query = (
        select(
            OptionalListeningAttempt.student_id,
            OptionalListeningAttempt.test_id,
            OptionalListeningAttempt.correct_answers,
            OptionalListeningAttempt.completed_at,
            StudentProfile,
            Group.name,
        )
        .join(OptionalListeningTest, OptionalListeningAttempt.test_id == OptionalListeningTest.id)
        .join(StudentProfile, OptionalListeningAttempt.student_id == StudentProfile.id)
        .outerjoin(Group, StudentProfile.group_id == Group.id)
        .where(OptionalListeningTest.skill_type == "listening")
    )

    if group_id and group_id.strip():
        try:
            query = query.where(StudentProfile.group_id == uuid.UUID(group_id.strip()))
        except ValueError:
            pass

    if bucket and bucket.strip().lower() not in ("all", ""):
        query = query.where(OptionalListeningTest.bucket == _normalize_bucket(bucket))

    rows = (await db.execute(query)).all()

    # Aggregate per student -> per distinct test_id (best_correct) so Re-dos never double-count completions!
    per_student: dict[uuid.UUID, dict[str, Any]] = {}
    for sid, tid, correct, completed_at, sp, grp_name in rows:
        entry = per_student.get(sid)
        if entry is None:
            sticker, sticker_label, _ = get_active_nameplate(sp)
            entry = {
                "student_id": str(sid),
                "full_name": sp.full_name,
                "group_id": str(sp.group_id) if sp.group_id else None,
                "group_name": grp_name or "General",
                "active_nameplate_sticker": sticker,
                "active_nameplate_label": sticker_label,
                "best_by_test": {},
                "latest_completed_at": ensure_utc(completed_at),
            }
            per_student[sid] = entry
        prev_best = entry["best_by_test"].get(tid, -1)
        if int(correct) > prev_best:
            entry["best_by_test"][tid] = int(correct)
        comp_utc = ensure_utc(completed_at)
        if comp_utc > entry["latest_completed_at"]:
            entry["latest_completed_at"] = comp_utc

    ranked = []
    for data in per_student.values():
        tests_completed = len(data["best_by_test"])
        total_correct = sum(data["best_by_test"].values())
        ranked.append(
            {
                "student_id": data["student_id"],
                "full_name": data["full_name"],
                "group_id": data["group_id"],
                "group_name": data["group_name"],
                "active_nameplate_sticker": data["active_nameplate_sticker"],
                "active_nameplate_label": data["active_nameplate_label"],
                "tests_completed": tests_completed,
                "total_correct_answers": total_correct,
                "latest_completed_at": data["latest_completed_at"].isoformat(),
                "_sort_ts": data["latest_completed_at"].timestamp(),
            }
        )

    ranked.sort(
        key=lambda r: (
            -r["tests_completed"],
            -r["total_correct_answers"],
            -r["_sort_ts"],
            r["full_name"].lower(),
        )
    )

    out = []
    for idx, r in enumerate(ranked, start=1):
        r.pop("_sort_ts", None)
        r["rank"] = idx
        out.append(r)

    return {"items": out, "total": len(out)}


# ============================================================================
# 4. PRACTICE STARS & 7-DAY NAMEPLATE STICKER ECONOMY
# ============================================================================


@router.get("/economy/me")
async def get_my_practice_economy(
    profile: StudentProfile = Depends(get_current_student_profile),
    db: AsyncSession = Depends(get_db),
):
    await ensure_practice_hub_schema(db)

    now = ensure_utc(utcnow())
    sticker, sticker_label, exp = get_active_nameplate(profile)
    seconds_remaining = max(0, int((exp - now).total_seconds())) if exp else 0

    ledger_rows = (
        await db.execute(
            select(PracticeStarLedger)
            .where(PracticeStarLedger.student_id == profile.id)
            .order_by(PracticeStarLedger.created_at.desc())
            .limit(20)
        )
    ).scalars().all()

    return {
        "practice_stars": int(getattr(profile, "practice_stars", 0) or 0),
        "sticker_cost": STICKER_COST_STARS,
        "sticker_duration_days": STICKER_DURATION_DAYS,
        "active_nameplate_sticker": sticker,
        "active_nameplate_label": sticker_label,
        "nameplate_sticker_expires_at": exp.isoformat() if exp else None,
        "seconds_remaining": seconds_remaining,
        "catalog": STICKER_CATALOG,
        "recent_ledger": [
            {
                "id": str(l.id),
                "source_type": l.source_type,
                "delta": l.delta,
                "reason": l.reason,
                "created_at": ensure_utc(l.created_at).isoformat(),
            }
            for l in ledger_rows
        ],
    }


@router.post("/economy/redeem-sticker")
async def redeem_nameplate_sticker(
    body: RedeemStickerRequest,
    profile: StudentProfile = Depends(get_current_student_profile),
    db: AsyncSession = Depends(get_db),
):
    """
    Atomically redeems 500 Practice Stars for 1 Nameplate Sticker active for 7 days.
    Uses SELECT ... FOR UPDATE + unique idempotency_key to prevent negative balances or double-spends.
    """
    await ensure_practice_hub_schema(db)

    code = (body.sticker_code or "").strip().lower()
    sticker_info = STICKER_BY_CODE.get(code)
    if not sticker_info:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid sticker selection.")

    idem_key = (body.idempotency_key or "").strip() or f"redeem:{profile.id}:{code}:{uuid.uuid4().hex[:12]}"

    # Idempotent replay check
    existing = (
        await db.execute(select(StickerRedemption).where(StickerRedemption.idempotency_key == idem_key))
    ).scalar_one_or_none()
    if existing is not None:
        return {
            "success": True,
            "idempotent_replay": True,
            "practice_stars": int(getattr(profile, "practice_stars", 0) or 0),
            "active_nameplate_sticker": existing.sticker_emoji,
            "active_nameplate_label": existing.sticker_label,
            "nameplate_sticker_expires_at": ensure_utc(existing.expires_at).isoformat(),
            "message": f"{existing.sticker_emoji} {existing.sticker_label} is active for 7 days!",
        }

    # Row-level lock on student_profiles to prevent race-condition double spend
    stmt = select(StudentProfile).where(StudentProfile.id == profile.id)
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        stmt = stmt.with_for_update()
    locked_profile = (await db.execute(stmt)).scalar_one_or_none()
    if locked_profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student profile not found")

    current_balance = int(getattr(locked_profile, "practice_stars", 0) or 0)
    if current_balance < STICKER_COST_STARS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Not enough Practice Stars. You have {current_balance} ⭐ and need {STICKER_COST_STARS} ⭐.",
        )

    now = utcnow()
    expires_at = now + timedelta(days=STICKER_DURATION_DAYS)

    locked_profile.practice_stars = current_balance - STICKER_COST_STARS
    locked_profile.active_nameplate_sticker = sticker_info["emoji"]
    locked_profile.active_nameplate_label = sticker_info["label"]
    locked_profile.nameplate_sticker_expires_at = expires_at

    redemption = StickerRedemption(
        student_id=locked_profile.id,
        sticker_code=sticker_info["code"],
        sticker_emoji=sticker_info["emoji"],
        sticker_label=sticker_info["label"],
        cost_stars=STICKER_COST_STARS,
        redeemed_at=now,
        expires_at=expires_at,
        idempotency_key=idem_key[:160],
    )
    ledger = PracticeStarLedger(
        student_id=locked_profile.id,
        source_type="sticker_redemption",
        source_id=sticker_info["code"],
        delta=-STICKER_COST_STARS,
        reason=f"Redeemed 7-day Nameplate Sticker: {sticker_info['emoji']} {sticker_info['label']}",
        idempotency_key=f"ledger:{idem_key}"[:160],
        created_at=now,
    )
    db.add(redemption)
    db.add(ledger)

    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Duplicate redemption request detected.")

    return {
        "success": True,
        "idempotent_replay": False,
        "practice_stars": int(locked_profile.practice_stars),
        "active_nameplate_sticker": locked_profile.active_nameplate_sticker,
        "active_nameplate_label": locked_profile.active_nameplate_label,
        "nameplate_sticker_expires_at": ensure_utc(expires_at).isoformat(),
        "message": f"{sticker_info['emoji']} {sticker_info['label']} equipped for 7 days!",
    }
