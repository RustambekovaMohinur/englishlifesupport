from datetime import datetime, timedelta
import logging
import uuid
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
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
from app.utils.datetimes import ensure_utc, utcnow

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
    correct_answers: int = Field(ge=0, le=500)
    total_questions: int = Field(ge=1, le=500)
    time_spent_seconds: int = Field(default=0, ge=0, le=86400)
    audio_lock_mode: str = Field(default="locked", max_length=32)
    idempotency_key: str | None = Field(default=None, max_length=128)
    answers_json: str | None = None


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


@router.get("/tests")
async def list_optional_tests(
    bucket: str | None = Query(default=None),
    group_id: str | None = Query(default=None),
    skill_type: str | None = Query(default=None),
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

    student_profile: StudentProfile | None = None
    if current_user.role == UserRole.STUDENT:
        student_profile = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        if student_profile and student_profile.group_id:
            query = query.where(
                or_(
                    OptionalListeningTest.group_id.is_(None),
                    OptionalListeningTest.group_id == student_profile.group_id,
                )
            )
        else:
            query = query.where(OptionalListeningTest.group_id.is_(None))
    elif group_id and group_id.strip():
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

    # Also compute total distinct completions per test for teacher visibility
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

    result = []
    for test, grp_name in rows:
        summary = _summarize_student_attempts(attempts_by_test.get(test.id, []))
        result.append(
            {
                "id": str(test.id),
                "title": test.title,
                "bucket": test.bucket,
                "bucket_label": BUCKET_LABELS.get(test.bucket, test.bucket),
                "skill_type": test.skill_type,
                "group_id": str(test.group_id) if test.group_id else None,
                "group_name": grp_name or "All Groups",
                "instructions": test.instructions or "",
                "file_original_name": test.file_original_name,
                "total_questions": test.total_questions,
                "audio_lock_enabled": bool(test.audio_lock_enabled),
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
    if current_user.role == UserRole.STUDENT:
        sp = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        if test.group_id is not None and (sp is None or sp.group_id != test.group_id):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This test is scoped to another group")
        if sp:
            atts = (
                await db.execute(
                    select(OptionalListeningAttempt).where(
                        OptionalListeningAttempt.test_id == test.id,
                        OptionalListeningAttempt.student_id == sp.id,
                    )
                )
            ).scalars().all()
            summary = _summarize_student_attempts(list(atts))

    return {
        "id": str(test.id),
        "title": test.title,
        "bucket": test.bucket,
        "bucket_label": BUCKET_LABELS.get(test.bucket, test.bucket),
        "skill_type": test.skill_type,
        "group_id": str(test.group_id) if test.group_id else None,
        "group_name": grp_name or "All Groups",
        "instructions": test.instructions or "",
        "html_content": test.html_content,
        "file_original_name": test.file_original_name,
        "total_questions": test.total_questions,
        "audio_lock_enabled": bool(test.audio_lock_enabled),
        "created_at": ensure_utc(test.created_at).isoformat(),
        **summary,
    }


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
    file: UploadFile | None = File(default=None),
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
        if len(raw_bytes) > 5 * 1024 * 1024:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="HTML file exceeds 5 MB limit")
        try:
            resolved_html = raw_bytes.decode("utf-8")
        except UnicodeDecodeError:
            resolved_html = raw_bytes.decode("latin-1", errors="replace")

    if not resolved_html.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please upload an .html worksheet file or paste HTML content.",
        )

    parsed_gid: uuid.UUID | None = None
    if group_id and group_id.strip() and group_id.strip().lower() not in ("all", "null", "none"):
        try:
            parsed_gid = uuid.UUID(group_id.strip())
        except ValueError:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid group_id")

    test = OptionalListeningTest(
        title=clean_title,
        bucket=norm_bucket,
        skill_type=norm_skill,
        group_id=parsed_gid,
        instructions=(instructions or "").strip(),
        html_content=resolved_html,
        file_original_name=orig_name or f"{norm_bucket}_worksheet.html",
        total_questions=max(1, min(200, int(total_questions or 10))),
        audio_lock_enabled=bool(audio_lock_enabled),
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
        "file_original_name": test.file_original_name,
        "total_questions": test.total_questions,
        "audio_lock_enabled": bool(test.audio_lock_enabled),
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
    # Soft-delete so historical student attempts & leaderboard audit trails are never destroyed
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
    Records a student's 1st try or Re-do attempt on an Optional Practice Hub test.
    - Completely isolated from mandatory Assignments & formal grades.
    - Preserves full attempt history and computes both best and latest metrics.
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

    if test.group_id is not None and profile.group_id != test.group_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This test is scoped to another group")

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
    total_q = max(1, int(body.total_questions or test.total_questions or 10))
    correct_q = max(0, min(total_q, int(body.correct_answers)))
    score_pct = round((correct_q / total_q) * 100.0, 1)
    now = utcnow()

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
        answers_json=body.answers_json,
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
