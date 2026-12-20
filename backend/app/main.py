import asyncio
import logging
import os
import sys
from pathlib import Path

# Ensure backend directory is on sys.path so app imports work whether started from repo root or backend/
_backend_dir = str(Path(__file__).resolve().parent.parent)
if _backend_dir not in sys.path:
    sys.path.insert(0, _backend_dir)

from fastapi import FastAPI, HTTPException, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession
from sqlalchemy.orm import sessionmaker

from app.db.base_class import Base
from app.db.session import AsyncSessionLocal, engine

# Explicitly import all database models to register them with Base.metadata before any DDL or create_all executes
import app.models  # noqa: F401
from app.models import (  # noqa: F401
    Achievement,
    AIChatMessage,
    Assignment,
    AssignmentComment,
    AssignmentImage,
    CurriculumItem,
    CurriculumTemplate,
    EnglishLevel,
    FeedbackLike,
    FeedbackReply,
    FileBlob,
    FreePass,
    Grade,
    Group,
    NoteLike,
    ParentHomeworkNotification,
    PaymentTransaction,
    PlatformFeedback,
    PrivateMessage,
    PublicNote,
    RefreshToken,
    StarTransaction,
    StarTransactionReason,
    StudentOfTheWeek,
    StudentMistake,
    StudentProfile,
    StudentStreak,
    StudentXP,
    SpinPrompt,
    StudyGroup,
    StudyGroupMember,
    Submission,
    SubmissionAIFeedback,
    SubmissionComment,
    SubmissionCorrection,
    SubmissionStatus,
    TaskLockOverride,
    TeacherProfile,
    User,
    UserRole,
    VocabularyAnswer,
    VocabularyAssignment,
    VocabularyAttempt,
    VocabularyWord,
    WordlistItem,
    WordlistQuizAttempt,
    WordlistSet,
    XPTransaction,
)

from app.api.routes import payments, chat, assignments, auth, curriculum, dashboard, feedback, gamification, groups, mistake_bank, practice_hub, premium, profile, social, spin_prompts, storage, students, submissions, teachers, telegram, wordlists
from app.api.routes.vocab_recovery import router as vocab_recovery_router
from app.core.config import settings
from app.core.rate_limit import limiter
from app.core.security import hash_password

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("english_life")
# Build timestamp: 2026-10-12T13:38:00

app = FastAPI(
    title="English Life LMS API",
    version="1.0.0",
    docs_url="/docs",
    openapi_url="/openapi.json",
    redoc_url="/redoc",
)

# CORS middleware configured at app initialization to echo requesting origin cleanly (including Vercel)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=".*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["*"],
)
# vocab_recovery router moved later

# ---------- Automated Vocabulary Recovery on Startup ----------
async def _recover_orphan_vocab() -> None:
    """Fix VocabularyAssignment rows missing a group_id using their linked Assignment."""
    try:
        async with AsyncSessionLocal() as session:
            stmt = select(VocabularyAssignment).where(VocabularyAssignment.group_id == None, VocabularyAssignment.assignment_id != None)
            result = await session.execute(stmt)
            vocab_assignments = result.scalars().all()
            updated = 0
            for va in vocab_assignments:
                assignment = await session.get(Assignment, va.assignment_id)
                if assignment and assignment.group_id:
                    await session.execute(
                        update(VocabularyAssignment)
                        .where(VocabularyAssignment.id == va.id)
                        .values(group_id=assignment.group_id)
                    )
                    updated += 1
            if updated:
                await session.commit()
            logger.info(f"[startup] Recovered {updated} orphan VocabularyAssignment records")
    except Exception as e:
        logger.error(f"Startup vocab recovery skipped: {e}")


async def _relink_groups_to_bootstrap_teacher() -> None:
    """
    Idempotent startup migration: ensures all groups and assignments whose
    created_by references an old or missing user UUID are re-linked to the
    current bootstrap teacher (teacher@englishlife.uz).

    This fixes the case where Render provisions a fresh DB (new user UUIDs)
    but the data was originally created under different UUIDs in another DB.

    Safe to run on every restart — only updates rows where created_by does
    NOT point to a currently-existing user.
    """
    try:
        async with AsyncSessionLocal() as session:
            bootstrap_email = settings.BOOTSTRAP_TEACHER_EMAIL
            if not bootstrap_email:
                return

            # Find the bootstrap teacher user in THIS database
            teacher_row = (await session.execute(
                select(User).where(User.email == bootstrap_email)
            )).scalar_one_or_none()
            if not teacher_row:
                logger.warning(f"[startup] Bootstrap teacher {bootstrap_email!r} not found — skipping group re-link")
                return

            teacher_user_id = teacher_row.id
            logger.info(f"[startup] Bootstrap teacher user.id = {teacher_user_id}")

            # Find all users that actually exist
            existing_user_ids = set(
                r for (r,) in (await session.execute(select(User.id))).all()
            )

            # Groups whose created_by points to a non-existent user (or is NULL)
            all_groups = (await session.execute(select(Group))).scalars().all()
            groups_to_fix = [
                g for g in all_groups
                if g.created_by is None or g.created_by not in existing_user_ids
            ]
            if groups_to_fix:
                group_ids_to_fix = [g.id for g in groups_to_fix]
                await session.execute(
                    update(Group)
                    .where(Group.id.in_(group_ids_to_fix))
                    .values(created_by=teacher_user_id)
                )
                logger.info(f"[startup] Re-linked {len(groups_to_fix)} groups to teacher {teacher_user_id}")

            # Assignments whose created_by points to a non-existent user
            all_assignments = (await session.execute(select(Assignment))).scalars().all()
            assignments_to_fix = [
                a for a in all_assignments
                if a.created_by is None or a.created_by not in existing_user_ids
            ]
            if assignments_to_fix:
                assignment_ids_to_fix = [a.id for a in assignments_to_fix]
                await session.execute(
                    update(Assignment)
                    .where(Assignment.id.in_(assignment_ids_to_fix))
                    .values(created_by=teacher_user_id)
                )
                logger.info(f"[startup] Re-linked {len(assignments_to_fix)} assignments to teacher {teacher_user_id}")

            if groups_to_fix or assignments_to_fix:
                await session.commit()
                logger.info("[startup] Group/assignment re-link committed successfully")
            else:
                logger.info("[startup] All groups/assignments already correctly linked — no changes needed")

    except Exception as e:
        logger.error(f"[startup] Group re-link migration skipped: {e}", exc_info=True)


# End of automated recovery hook

from starlette.middleware.base import BaseHTTPMiddleware


def get_cors_headers(request: Request) -> dict[str, str]:
    """
    Ensure every error response includes explicit CORS headers matching the request origin.
    This guarantees browsers will never block error payloads with a generic 'Network Error'.
    """
    origin = request.headers.get("origin")
    headers: dict[str, str] = {
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": "*",
        "Access-Control-Allow-Headers": "*",
        "Access-Control-Expose-Headers": "Content-Disposition, Content-Length, Content-Type",
    }
    if origin:
        headers["Access-Control-Allow-Origin"] = origin
    else:
        headers["Access-Control-Allow-Origin"] = "*"
        headers.pop("Access-Control-Allow-Credentials", None)
    return headers


# Catch-all OPTIONS middleware class: directly short-circuits any preflight request with 200 OK
# and guarantees CORS headers are present even on error responses (429/500/503).
class PreflightOptionsMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if request.method == "OPTIONS":
            origin = request.headers.get("origin")
            headers = {
                "Access-Control-Allow-Origin": origin or "*",
                "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS, PATCH, HEAD",
                "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers", "*"),
                "Access-Control-Max-Age": "86400",
            }
            if origin:
                headers["Access-Control-Allow-Credentials"] = "true"
            return Response(status_code=200, headers=headers)
        response = await call_next(request)
        if "access-control-allow-origin" not in {k.lower() for k in response.headers.keys()}:
            for k, v in get_cors_headers(request).items():
                response.headers[k] = v
        return response


@app.get("/api/docs", include_in_schema=False)
@app.get("/api/v1/docs", include_in_schema=False)
async def api_docs_redirect():
    from fastapi.responses import RedirectResponse
    return RedirectResponse(url="/docs")


@app.get("/api/openapi.json", include_in_schema=False)
@app.get("/api/v1/openapi.json", include_in_schema=False)
async def api_openapi_redirect():
    from fastapi.responses import RedirectResponse
    return RedirectResponse(url="/openapi.json")


@app.exception_handler(RateLimitExceeded)
async def rate_limit_handler(request: Request, exc: RateLimitExceeded):
    return JSONResponse(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        content={"detail": "Too many requests. Please try again shortly."},
        headers=get_cors_headers(request),
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={"detail": "Validation error", "errors": exc.errors()},
        headers=get_cors_headers(request),
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    headers = get_cors_headers(request)
    if exc.headers:
        headers.update(exc.headers)
    if isinstance(exc.detail, dict) and "code" in exc.detail:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "success": False,
                "error": {
                    "code": exc.detail["code"],
                    "message": exc.detail.get("message", ""),
                },
                "detail": exc.detail.get("message", ""),
            },
            headers=headers,
        )
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
        headers=headers,
    )


@app.exception_handler(ValueError)
async def value_error_handler(request: Request, exc: ValueError):
    headers = get_cors_headers(request)
    return JSONResponse(
        status_code=status.HTTP_400_BAD_REQUEST,
        content={"detail": str(exc) or "Invalid parameter format"},
        headers=headers,
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
    headers = get_cors_headers(request)
    if settings.ENVIRONMENT == "production":
        return JSONResponse(status_code=500, content={"detail": f"Internal server error: {type(exc).__name__}"}, headers=headers)
    return JSONResponse(status_code=500, content={"detail": f"Internal server error: {exc}"}, headers=headers)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    if request.method == "OPTIONS":
        return await call_next(request)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    if settings.ENVIRONMENT == "production":
        response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
    return response


@app.middleware("http")
async def api_v1_compatibility_middleware(request: Request, call_next):
    path = request.url.path
    if path in ("/docs", "/redoc", "/openapi.json"):
        return await call_next(request)
    if (
        path.startswith("/api/")
        and not path.startswith("/api/v1/")
        and not path.startswith("/api/docs")
        and not path.startswith("/api/health")
        and not path.startswith("/api/openapi.json")
    ):
        request.scope["path"] = "/api/v1" + path[4:]
    return await call_next(request)


# Add preflight short-circuit middleware
app.add_middleware(PreflightOptionsMiddleware)

app.state.limiter = limiter


app.include_router(vocab_recovery_router, prefix="/api/v1", tags=["admin"])
app.include_router(auth.router, prefix="/api/v1")
app.include_router(students.router, prefix="/api/v1")
app.include_router(students.teacher_students_router, prefix="/api/v1")
app.include_router(teachers.router, prefix="/api/v1")
app.include_router(groups.router, prefix="/api/v1")
app.include_router(assignments.router, prefix="/api/v1")
app.include_router(assignments.teacher_assignments_router, prefix="/api/v1")
app.include_router(submissions.router, prefix="/api/v1")
app.include_router(dashboard.router, prefix="/api/v1")
app.include_router(gamification.router, prefix="/api/v1")
app.include_router(profile.router, prefix="/api/v1")
app.include_router(profile.users_avatar_router, prefix="/api/v1")
# v1_profile_router now has same prefix as router – skip to avoid duplicate routes
app.include_router(feedback.router, prefix="/api/v1")
app.include_router(wordlists.router, prefix="/api/v1/wordlists", tags=["Wordlists"])
app.include_router(storage.router, prefix="/api/v1")
app.include_router(telegram.router, prefix="/api/v1")
app.include_router(curriculum.router, prefix="/api/v1")
app.include_router(premium.router, prefix="/api/v1")
app.include_router(social.router, prefix="/api/v1")
app.include_router(chat.router, prefix="/api/v1")
app.include_router(payments.router, prefix="/api/v1")
app.include_router(spin_prompts.router, prefix="/api/v1")
app.include_router(mistake_bank.router, prefix="/api/v1")
app.include_router(practice_hub.router, prefix="/api/v1")

# Dual-mount media, submissions, assignments, spin_prompts, mistake_bank, and practice_hub on both /api/v1 and /api for seamless frontend compatibility
app.include_router(submissions.router, prefix="/api")
app.include_router(assignments.router, prefix="/api")
app.include_router(spin_prompts.router, prefix="/api")
app.include_router(mistake_bank.router, prefix="/api")
app.include_router(practice_hub.router, prefix="/api")


@app.get("/")
@app.get("/health")
@app.get("/api/health")
async def health_check():
    return {"status": "ok", "service": "English Life LMS API"}


@app.get("/api/wordlists-ping")
@app.get("/wordlists-ping")
async def wordlists_ping():
    return {"status": "ok", "routes": "mounted"}



async def bootstrap_teacher_account(max_retries: int = 5, retry_delay: float = 2.0):
    """
    Ensures exactly one teacher account exists on first run, using the
    credentials from environment variables. This is the ONLY way a teacher
    account is created - there is no public "register as teacher" endpoint.
    Safe to run on every startup: it's a no-op once a teacher exists.
    """
    for attempt in range(1, max_retries + 1):
        try:
            async with AsyncSessionLocal() as db:
                # Look up by email (not role) to avoid clobbering other teachers
                existing = await db.execute(
                    select(User).where(User.email == settings.BOOTSTRAP_TEACHER_EMAIL)
                )
                teacher = existing.scalars().first()
                if teacher is not None:
                    # Ensure correct role and credentials
                    teacher.role = UserRole.TEACHER
                    if not teacher.username:
                        teacher.username = "teacher"
                    teacher.password_hash = hash_password(settings.BOOTSTRAP_TEACHER_PASSWORD)
                    # Ensure TeacherProfile exists
                    tp = (await db.execute(
                        select(TeacherProfile).where(TeacherProfile.user_id == teacher.id)
                    )).scalars().first()
                    if tp is None:
                        db.add(TeacherProfile(user_id=teacher.id, full_name=settings.BOOTSTRAP_TEACHER_NAME))
                    await db.commit()
                    logger.info("Teacher account verified: %s", settings.BOOTSTRAP_TEACHER_EMAIL)
                    return

                teacher_user = User(
                    email=settings.BOOTSTRAP_TEACHER_EMAIL,
                    username="teacher",
                    password_hash=hash_password(settings.BOOTSTRAP_TEACHER_PASSWORD),
                    role=UserRole.TEACHER,
                )
                db.add(teacher_user)
                await db.flush()

                db.add(TeacherProfile(user_id=teacher_user.id, full_name=settings.BOOTSTRAP_TEACHER_NAME))
                await db.commit()
                logger.info("Bootstrapped initial teacher account: %s", settings.BOOTSTRAP_TEACHER_EMAIL)
                return
        except Exception as exc:
            logger.warning("Attempt %d/%d to bootstrap teacher account: %s", attempt, max_retries, exc)
            if attempt < max_retries:
                await asyncio.sleep(retry_delay)
            else:
                logger.exception("Could not bootstrap teacher account after %d attempts: %s", max_retries, exc)


async def bootstrap_admin_account(max_retries: int = 5, retry_delay: float = 2.0):
    """
    Ensures master Super Admin account (admin2010 / admin17) exists in the database
    with associated TeacherProfile.
    """
    for attempt in range(1, max_retries + 1):
        try:
            async with AsyncSessionLocal() as db:
                from app.models.user import ApprovalStatus, User, UserRole
                from app.models.teacher import TeacherProfile

                existing = await db.execute(
                    select(User).where(
                        or_(
                            func.lower(User.username) == "admin2010",
                            func.lower(User.email) == "admin2010@englishlife.uz",
                        )
                    )
                )
                admin_user = existing.scalars().first()
                if admin_user is not None:
                    admin_user.role = UserRole.TEACHER
                    admin_user.is_active = True
                    admin_user.approval_status = ApprovalStatus.APPROVED
                    admin_user.password_hash = hash_password("admin17")
                    tp = (await db.execute(
                        select(TeacherProfile).where(TeacherProfile.user_id == admin_user.id)
                    )).scalars().first()
                    if tp is None:
                        db.add(TeacherProfile(user_id=admin_user.id, full_name="Super Admin"))
                    await db.commit()
                    logger.info("Admin account verified: admin2010")
                    return

                import uuid
                admin_id = uuid.UUID("00000000-0000-0000-0000-000000000001")
                existing_uuid = (await db.execute(select(User).where(User.id == admin_id))).scalar_one_or_none()
                if existing_uuid:
                    admin_id = uuid.uuid4()

                admin_user = User(
                    id=admin_id,
                    username="admin2010",
                    email="admin2010@englishlife.uz",
                    password_hash=hash_password("admin17"),
                    role=UserRole.TEACHER,
                    is_active=True,
                    approval_status=ApprovalStatus.APPROVED,
                )
                db.add(admin_user)
                await db.flush()

                db.add(TeacherProfile(user_id=admin_user.id, full_name="Super Admin"))
                await db.commit()
                logger.info("Bootstrapped initial admin account: admin2010")
                return
        except Exception as exc:
            logger.warning("Attempt %d/%d to bootstrap admin account: %s", attempt, max_retries, exc)
            if attempt < max_retries:
                await asyncio.sleep(retry_delay)
            else:
                logger.exception("Could not bootstrap admin account after %d attempts: %s", max_retries, exc)


async def _run_startup_tasks():
    """Executes DB table verification, migrations, and teacher bootstrap in the background without blocking HTTP serving."""
    # 1. Ensure wordlist and other metadata tables exist safely without blocking
    try:
        from app.db.base_class import Base
        from app.db.session import engine
        from app.models.wordlist import WordlistSet, WordlistItem  # noqa: F401

        async def _init_models():
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
                try:
                    import sqlalchemy as sa
                    if conn.dialect.name == "postgresql":
                        await conn.execute(sa.text("ALTER TABLE wordlist_sets ADD COLUMN IF NOT EXISTS b2_file_url TEXT"))
                        await conn.execute(sa.text("ALTER TABLE wordlist_sets ADD COLUMN IF NOT EXISTS total_words INTEGER DEFAULT 0"))
                        await conn.execute(sa.text("ALTER TABLE task_lock_overrides ADD COLUMN IF NOT EXISTS is_exempted BOOLEAN NOT NULL DEFAULT FALSE"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS image_hash VARCHAR(64)"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS file_sha256 VARCHAR(64)"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS is_suspicious BOOLEAN NOT NULL DEFAULT FALSE"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS similarity_score DOUBLE PRECISION"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS duplicate_of_submission_id UUID"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS flag_reason VARCHAR(500)"))
                        await conn.execute(sa.text("ALTER TABLE submission_images ADD COLUMN IF NOT EXISTS image_hash VARCHAR(64)"))
                        await conn.execute(sa.text("ALTER TABLE submission_images ADD COLUMN IF NOT EXISTS file_sha256 VARCHAR(64)"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS parent_telegram_chat_id VARCHAR(64)"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS parent_telegram_id VARCHAR(64)"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS parent_telegram_username VARCHAR(255)"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS parent_name VARCHAR(255)"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS parent_linked_at TIMESTAMP WITH TIME ZONE"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS last_parent_digest_sent_at TIMESTAMP WITH TIME ZONE"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS practice_stars INTEGER NOT NULL DEFAULT 0"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS active_nameplate_sticker VARCHAR(32)"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS active_nameplate_label VARCHAR(64)"))
                        await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS nameplate_sticker_expires_at TIMESTAMP WITH TIME ZONE"))
                        await conn.execute(sa.text("ALTER TABLE assignments ADD COLUMN IF NOT EXISTS parent_digest_sent BOOLEAN NOT NULL DEFAULT FALSE"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS tab_switch_count BIGINT NOT NULL DEFAULT 0"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS ai_evaluation_json TEXT"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS ai_grade_suggested DOUBLE PRECISION"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS ai_evaluated_at TIMESTAMP WITH TIME ZONE"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS audio_transcript TEXT"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS speaking_metrics_json TEXT"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS ai_speaking_evaluation_json TEXT"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS verification_code VARCHAR(32)"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS verification_code_matched BOOLEAN"))
                        await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN IF NOT EXISTS tampering_detected BOOLEAN NOT NULL DEFAULT FALSE"))
                        await conn.execute(sa.text("ALTER TABLE groups ADD COLUMN IF NOT EXISTS telegram_group_chat_id VARCHAR(64)"))
                        # Replace rigid global uq_groups_name with per-teacher active case-insensitive uniqueness
                        try:
                            await conn.execute(sa.text("ALTER TABLE groups DROP CONSTRAINT IF EXISTS uq_groups_name"))
                            await conn.execute(sa.text("DROP INDEX IF EXISTS uq_groups_name"))
                            await conn.execute(sa.text("""
                                CREATE UNIQUE INDEX IF NOT EXISTS uq_groups_teacher_lower_name
                                ON groups (
                                    COALESCE(created_by, '00000000-0000-0000-0000-000000000000'::uuid),
                                    LOWER(TRIM(name))
                                )
                                WHERE is_active = TRUE
                            """))
                        except Exception as grp_idx_err:
                            logger.debug("Group unique index migration note: %s", grp_idx_err)
                        # Ensure spin_prompts table exists
                        await conn.execute(sa.text("""
                            CREATE TABLE IF NOT EXISTS spin_prompts (
                                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                                prompt_type VARCHAR(20) NOT NULL,
                                text TEXT NOT NULL,
                                category VARCHAR(100),
                                group_id UUID REFERENCES groups(id) ON DELETE CASCADE,
                                assignment_id UUID REFERENCES assignments(id) ON DELETE CASCADE,
                                created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                                order_index INTEGER NOT NULL DEFAULT 0,
                                created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
                                updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
                            )
                        """))
                        await conn.execute(sa.text("CREATE INDEX IF NOT EXISTS ix_spin_prompts_prompt_type ON spin_prompts(prompt_type)"))
                        await conn.execute(sa.text("CREATE INDEX IF NOT EXISTS ix_spin_prompts_group_id ON spin_prompts(group_id)"))
                        await conn.execute(sa.text("CREATE INDEX IF NOT EXISTS ix_spin_prompts_assignment_id ON spin_prompts(assignment_id)"))
                        await conn.execute(sa.text("CREATE INDEX IF NOT EXISTS ix_spin_prompts_is_active ON spin_prompts(is_active)"))
                        # Ensure PostgreSQL english_level enum has CEFR and IELTS values
                        for val in [
                            "a1", "a2", "b1", "b2", "c1", "c2",
                            "cefr_a1", "cefr_a2", "cefr_b1", "cefr_b2", "cefr_c1", "cefr_c2",
                            "ielts", "ielts_foundation", "ielts_graduation",
                            "ielts_5_5", "ielts_6_0", "ielts_6_5", "ielts_7_0", "ielts_7_5_plus",
                        ]:
                            try:
                                await conn.execute(sa.text(f"ALTER TYPE english_level ADD VALUE IF NOT EXISTS '{val}'"))
                            except Exception:
                                pass
                    else:
                        res = await conn.execute(sa.text("PRAGMA table_info(wordlist_sets)"))
                        cols = [r[1] for r in res.fetchall()]
                        if "b2_file_url" not in cols:
                            await conn.execute(sa.text("ALTER TABLE wordlist_sets ADD COLUMN b2_file_url TEXT"))
                        if "total_words" not in cols:
                            await conn.execute(sa.text("ALTER TABLE wordlist_sets ADD COLUMN total_words INTEGER DEFAULT 0"))
                        res_ovr = await conn.execute(sa.text("PRAGMA table_info(task_lock_overrides)"))
                        ovr_cols = [r[1] for r in res_ovr.fetchall()]
                        if "is_exempted" not in ovr_cols:
                            await conn.execute(sa.text("ALTER TABLE task_lock_overrides ADD COLUMN is_exempted BOOLEAN NOT NULL DEFAULT 0"))

                        res_sub = await conn.execute(sa.text("PRAGMA table_info(submissions)"))
                        sub_cols = [r[1] for r in res_sub.fetchall()]
                        if "image_hash" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN image_hash VARCHAR(64)"))
                        if "file_sha256" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN file_sha256 VARCHAR(64)"))
                        if "is_suspicious" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN is_suspicious BOOLEAN NOT NULL DEFAULT 0"))
                        if "similarity_score" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN similarity_score FLOAT"))
                        if "duplicate_of_submission_id" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN duplicate_of_submission_id TEXT"))
                        if "flag_reason" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN flag_reason VARCHAR(500)"))
                        if "tab_switch_count" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN tab_switch_count BIGINT NOT NULL DEFAULT 0"))
                        if "ai_evaluation_json" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN ai_evaluation_json TEXT"))
                        if "ai_grade_suggested" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN ai_grade_suggested FLOAT"))
                        if "ai_evaluated_at" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN ai_evaluated_at TIMESTAMP"))
                        if "audio_transcript" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN audio_transcript TEXT"))
                        if "speaking_metrics_json" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN speaking_metrics_json TEXT"))
                        if "ai_speaking_evaluation_json" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN ai_speaking_evaluation_json TEXT"))
                        if "verification_code" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN verification_code VARCHAR(32)"))
                        if "verification_code_matched" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN verification_code_matched BOOLEAN"))
                        if "tampering_detected" not in sub_cols:
                            await conn.execute(sa.text("ALTER TABLE submissions ADD COLUMN tampering_detected BOOLEAN NOT NULL DEFAULT 0"))

                        res_simg = await conn.execute(sa.text("PRAGMA table_info(submission_images)"))
                        simg_cols = [r[1] for r in res_simg.fetchall()]
                        if "image_hash" not in simg_cols:
                            await conn.execute(sa.text("ALTER TABLE submission_images ADD COLUMN image_hash VARCHAR(64)"))
                        if "file_sha256" not in simg_cols:
                            await conn.execute(sa.text("ALTER TABLE submission_images ADD COLUMN file_sha256 VARCHAR(64)"))

                        res_sp = await conn.execute(sa.text("PRAGMA table_info(student_profiles)"))
                        sp_cols = [r[1] for r in res_sp.fetchall()]
                        if "parent_telegram_chat_id" not in sp_cols:
                            await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN parent_telegram_chat_id VARCHAR(64)"))
                        if "parent_telegram_username" not in sp_cols:
                            await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN parent_telegram_username VARCHAR(255)"))
                        if "parent_name" not in sp_cols:
                            await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN parent_name VARCHAR(255)"))
                        if "parent_linked_at" not in sp_cols:
                            await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN parent_linked_at TIMESTAMP"))
                        if "last_parent_digest_sent_at" not in sp_cols:
                            await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN last_parent_digest_sent_at TIMESTAMP"))
                        if "parent_telegram_id" not in sp_cols:
                            await conn.execute(sa.text("ALTER TABLE student_profiles ADD COLUMN parent_telegram_id VARCHAR(64)"))

                        res_as = await conn.execute(sa.text("PRAGMA table_info(assignments)"))
                        as_cols = [r[1] for r in res_as.fetchall()]
                        if "parent_digest_sent" not in as_cols:
                            await conn.execute(sa.text("ALTER TABLE assignments ADD COLUMN parent_digest_sent BOOLEAN NOT NULL DEFAULT 0"))

                        res_grp = await conn.execute(sa.text("PRAGMA table_info(groups)"))
                        grp_cols = [r[1] for r in res_grp.fetchall()]
                        if "telegram_group_chat_id" not in grp_cols:
                            await conn.execute(sa.text("ALTER TABLE groups ADD COLUMN telegram_group_chat_id VARCHAR(64)"))
                except Exception as ex:
                    logger.debug("Column check note: %s", ex)

        await asyncio.wait_for(_init_models(), timeout=8.0)
        logger.info("Database metadata verified.")
    except Exception as exc:
        logger.warning("Startup metadata create_all check: %s", exc)

    # 2. Ensure database schema is migrated before application queries tables
    if os.environ.get("RUN_MIGRATIONS_ON_STARTUP") == "true":
        try:
            from pathlib import Path
            from alembic.config import Config
            from alembic import command

            def _run_migrations():
                backend_dir = Path(__file__).resolve().parents[1]
                alembic_ini_path = backend_dir / "alembic.ini"
                alembic_cfg = Config(str(alembic_ini_path))
                alembic_cfg.set_main_option("script_location", str(backend_dir / "alembic"))
                command.upgrade(alembic_cfg, "head")

            try:
                await asyncio.wait_for(asyncio.to_thread(_run_migrations), timeout=10.0)
                logger.info("Database schema is up to date (alembic upgrade head).")
            except asyncio.TimeoutError:
                logger.warning("Startup migration check timed out; continuing startup.")
        except Exception as exc:
            logger.warning("Startup database migration check note: %s", exc)

    # 3. Bootstrap initial teacher account (guarded by timeout so startup never deadlocks)
    try:
        await asyncio.wait_for(bootstrap_teacher_account(max_retries=3, retry_delay=1.0), timeout=10.0)
    except asyncio.TimeoutError:
        logger.warning("bootstrap_teacher_account timed out; server continuing startup.")
    except Exception as exc:
        logger.exception("Error during bootstrap_teacher_account execution: %s", exc)

    # 3b. Bootstrap master admin account
    try:
        await asyncio.wait_for(bootstrap_admin_account(max_retries=3, retry_delay=1.0), timeout=10.0)
    except asyncio.TimeoutError:
        logger.warning("bootstrap_admin_account timed out; server continuing startup.")
    except Exception as exc:
        logger.exception("Error during bootstrap_admin_account execution: %s", exc)

    # 4. Auto-register Telegram Bot webhook on server startup (guarded by timeout)
    try:
        from app.services.telegram_bot import set_telegram_webhook
        res = await asyncio.wait_for(set_telegram_webhook(), timeout=8.0)
        logger.info("Telegram webhook auto-registration result: %s", res)
    except Exception as exc:
        logger.warning("Telegram webhook auto-registration note: %s", exc)

    # 5. Automated vocabulary recovery & teacher group re-linking (non-blocking)
    try:
        await asyncio.wait_for(_recover_orphan_vocab(), timeout=6.0)
    except Exception as exc:
        logger.warning("Startup vocab recovery note: %s", exc)
    try:
        await asyncio.wait_for(_relink_groups_to_bootstrap_teacher(), timeout=6.0)
    except Exception as exc:
        logger.warning("Startup group re-link note: %s", exc)


@app.on_event("startup")
async def startup_event():
    # In test environment, ensure a fresh SQLite database file
    if settings.ENVIRONMENT == "test":
        db_path_str = settings.DATABASE_URL.split('/')[-1]
        db_path = Path(db_path_str)
        if db_path.exists():
            db_path.unlink()
            logger.info("Deleted existing test SQLite DB to ensure clean state")

    # Launch background DB warmup/migration task so FastAPI accepts HTTP requests immediately
    asyncio.create_task(_run_startup_tasks())

    # Log registered preview-bulk routes
    for route in app.routes:
        if "preview-bulk" in getattr(route, "path", ""):
            methods = list(getattr(route, "methods", []))
            logger.info("[ROUTE MATCH]: %s -> %s", methods, route.path)
    # Launch background parent notification reporter loop
    from app.services.parent_reporter import start_parent_reporter_loop
    asyncio.create_task(start_parent_reporter_loop())
    from app.services.notifications import start_missing_homework_notification_loop
    asyncio.create_task(start_missing_homework_notification_loop())
    from app.services.class_reminder_scheduler import start_class_reminder_loop
    asyncio.create_task(start_class_reminder_loop())


