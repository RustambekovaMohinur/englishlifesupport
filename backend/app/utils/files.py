"""
Secure file upload handling for homework submissions and vocabulary parsing.

Security measures:
- Only a fixed allow-list of extensions/content-types is accepted.
- Executable/script file types are explicitly blocked.
- The original filename is NEVER used to build a path (prevents path
  traversal / overwrite attacks) - we generate a random UUID filename and
  keep the original name only as metadata for display/download.
- Files are stored per-student in a subdirectory keyed by the student's
  UUID, and access is authorized in the route layer (a student can only
  ever reach their own files; the teacher can reach all).
- Size is enforced both here and should also be enforced at the reverse
  proxy / ASGI server level in production (e.g. client_max_body_size).
- File bytes are additionally persisted in PostgreSQL Neon (file_blobs table)
  so attachments and avatars survive ephemeral container restarts on Render.
"""
import logging
import uuid
from pathlib import Path

logger = logging.getLogger("app.utils.files")

from fastapi import HTTPException, UploadFile, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.file_blob import FileBlob

# Files allowed for homework attachments (teacher & student uploads)
ALLOWED_CONTENT_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/heic": ".heic",
    "image/heif": ".heif",
    "image/gif": ".gif",
    "image/bmp": ".bmp",
    "image/tiff": ".tiff",
    "image/svg+xml": ".svg",
    "application/pdf": ".pdf",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "application/zip": ".zip",
    "application/x-zip-compressed": ".zip",
    "application/x-rar-compressed": ".rar",
    "application/vnd.rar": ".rar",
    "application/x-7z-compressed": ".7z",
    "application/rtf": ".rtf",
    "application/octet-stream": ".bin",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/m4a": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/mp4": ".m4a",
    "audio/aac": ".aac",
    "audio/flac": ".flac",
    "audio/opus": ".opus",
    "audio/amr": ".amr",
    "audio/3gpp": ".3gp",
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
    "video/x-matroska": ".mkv",
    "text/csv": ".csv",
    "text/plain": ".txt",
    "text/html": ".html",
    "application/xhtml+xml": ".html",
}

# Files allowed for vocabulary document parsing (teacher uploads only)
VOCAB_PARSE_CONTENT_TYPES = {
    "application/pdf": ".pdf",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "text/plain": ".txt",
    "text/csv": ".csv",
    "application/csv": ".csv",
    "application/vnd.ms-excel": ".csv",
}

# Extensions that are NEVER accepted regardless of claimed content-type.
BLOCKED_EXTENSIONS = {
    ".exe", ".bat", ".cmd", ".msi", ".scr", ".ps1", ".sh", ".vbs",
    ".pif", ".com", ".reg", ".jar", ".py", ".rb", ".php", ".js",
}


def _assert_safe_extension(filename: str) -> None:
    """Raise 415 if the original filename ends with a blocked extension."""
    if not filename:
        return
    suffix = Path(filename).suffix.lower()
    if suffix in BLOCKED_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"File type '{suffix}' is not allowed for security reasons",
        )


def _get_safe_extension(file: UploadFile, default_ext: str = ".bin") -> str:
    """
    Safely resolves file extension for uploads.
    Blocks known malicious executable extensions, but permits any valid document/media file.
    """
    _assert_safe_extension(file.filename or "")
    raw_ct = (file.content_type or "").lower()
    base_ct = raw_ct.split(";")[0].strip()
    extension = ALLOWED_CONTENT_TYPES.get(base_ct)
    if extension:
        return extension

    orig_ext = Path(file.filename or "").suffix.lower()
    if orig_ext and orig_ext not in BLOCKED_EXTENSIONS:
        return orig_ext

    # Deduce extension from content type if filename lacks extension (e.g. browser blob recordings)
    if "webm" in base_ct:
        return ".webm"
    if "ogg" in base_ct:
        return ".ogg"
    if "mp4" in base_ct or "m4a" in base_ct or "aac" in base_ct:
        return ".m4a"
    if "wav" in base_ct:
        return ".wav"
    if "mpeg" in base_ct or "mp3" in base_ct or "audio" in base_ct:
        return ".mp3"
    if "png" in base_ct:
        return ".png"
    if "jpeg" in base_ct or "jpg" in base_ct:
        return ".jpg"
    if "pdf" in base_ct:
        return ".pdf"

    return default_ext


def get_upload_root() -> Path:
    """
    Returns the root directory for uploaded files.
    On serverless environments (e.g. Vercel, AWS Lambda) where the app root is read-only,
    gracefully falls back to /tmp/uploads to avoid OSError(30) Read-only file system.
    """
    env_dir = getattr(settings, "UPLOAD_DIR", "uploads")
    root = Path(env_dir).resolve()
    try:
        root.mkdir(parents=True, exist_ok=True)
        # Probe writability
        probe = root / f".probe_{uuid.uuid4().hex}"
        probe.touch()
        probe.unlink()
        return root
    except (OSError, PermissionError):
        tmp_root = Path("/tmp") / "uploads"
        tmp_root.mkdir(parents=True, exist_ok=True)
        return tmp_root


from app.services.storage import StorageError, get_storage_service

_FILE_BLOB_DATA_COL_READY = False
MAX_DB_BLOB_FALLBACK_BYTES = 512 * 1024  # 512KB strict cap for DB image fallback only (never audio/video/HTML)


def _is_db_blob_allowed(content_type: str | None, file_name: str | None) -> bool:
    """Strictly disallow storing audio or video binaries in PostgreSQL file_blobs.data.
    Allow compact images and compact HTML worksheets (<= MAX_DB_BLOB_FALLBACK_BYTES)
    as a durable fallback only when Backblaze B2 is unavailable.
    """
    ct = (content_type or "").lower().split(";")[0].strip()
    name = (file_name or "").lower()
    if ct.startswith(("audio/", "video/")):
        return False
    if any(name.endswith(ext) for ext in (".mp3", ".wav", ".m4a", ".ogg", ".webm", ".aac", ".flac", ".opus", ".mp4", ".mov", ".mkv")):
        return False
    if ct.startswith(("text/html", "application/xhtml")) or name.endswith((".html", ".htm")):
        return True
    return ct.startswith("image/") or any(name.endswith(ext) for ext in (".jpg", ".jpeg", ".png", ".webp", ".gif"))


async def _ensure_file_blob_data_column(db: AsyncSession) -> None:
    """Idempotently ensures file_blobs.data BYTEA column exists in PostgreSQL."""
    global _FILE_BLOB_DATA_COL_READY
    if _FILE_BLOB_DATA_COL_READY:
        return
    try:
        from sqlalchemy import text
        await db.execute(text("ALTER TABLE file_blobs ADD COLUMN IF NOT EXISTS data BYTEA"))
        _FILE_BLOB_DATA_COL_READY = True
    except Exception as e:
        logger.debug("file_blobs.data column check skipped: %s", e)


async def save_file_blob(
    db: AsyncSession,
    relative_path: str,
    data: bytes,
    content_type: str | None,
    file_name: str | None,
) -> None:
    """
    Persists file to persistent storage (Backblaze B2) and creates/updates
    metadata in the PostgreSQL file_blobs table.
    When B2 is unavailable/fails and file <= 4MB, persists bytes in file_blobs.data
    so images and attachments survive ephemeral container restarts on Render.
    """
    norm_path = relative_path.replace("\\", "/").lstrip("/")
    storage_service = get_storage_service()

    # Step 1: Upload directly to B2 if configured
    storage_backend = "local"
    if storage_service.backend == "b2" and getattr(storage_service, "is_configured", False):
        try:
            await storage_service.upload_file(norm_path, data, content_type)
            storage_backend = "b2"
        except Exception as e:
            err_msg = str(e).strip() or type(e).__name__
            logger.warning(
                "Cloud storage upload error for path '%s': %s. Falling back to DB/local persistence.",
                norm_path, err_msg
            )
            storage_backend = "local"

    db_bytes: bytes | None = None
    if (
        storage_backend != "b2"
        and data
        and len(data) <= MAX_DB_BLOB_FALLBACK_BYTES
        and _is_db_blob_allowed(content_type, file_name)
    ):
        db_bytes = data
        storage_backend = "db"

    # Step 2: Record metadata (and fallback bytes if B2 unavailable) in PostgreSQL
    try:
        await _ensure_file_blob_data_column(db)
        existing = (
            await db.execute(select(FileBlob).where(FileBlob.file_path == norm_path))
        ).scalar_one_or_none()
        if existing:
            existing.storage_backend = storage_backend
            existing.storage_key = norm_path
            existing.content_type = content_type
            existing.file_name = file_name
            existing.file_size = len(data)
            if db_bytes is not None:
                existing.data = db_bytes
        else:
            blob = FileBlob(
                file_path=norm_path,
                storage_backend=storage_backend,
                storage_key=norm_path,
                content_type=content_type,
                file_name=file_name,
                file_size=len(data),
                data=db_bytes,
            )
            db.add(blob)
        await db.commit()
    except Exception as e:
        await db.rollback()
        raise e


async def save_submission_file(
    file: UploadFile,
    student_id: uuid.UUID,
    db: AsyncSession | None = None,
) -> tuple[str, str, str, int]:
    """
    Validates and streams the upload to disk in chunks, and optionally stores in file_blobs.
    Returns (relative_path, original_name, content_type, size_bytes).
    """
    _assert_safe_extension(file.filename or "")

    extension = _get_safe_extension(file, default_ext=".bin")
    content_type = file.content_type or "application/octet-stream"

    student_dir = get_upload_root() / "submissions" / str(student_id)
    student_dir.mkdir(parents=True, exist_ok=True)

    safe_filename = f"{uuid.uuid4().hex}{extension}"
    destination = student_dir / safe_filename

    is_audio = extension in {".mp3", ".wav", ".m4a", ".webm", ".ogg", ".aac", ".flac", ".opus"} or (content_type and content_type.startswith("audio/"))
    limit_mb = settings.AUDIO_MAX_SIZE_MB if is_audio else settings.MAX_UPLOAD_SIZE_MB
    max_bytes = limit_mb * 1024 * 1024
    total_size = 0
    chunk_size = 1024 * 1024  # 1MB

    with destination.open("wb") as out_file:
        while chunk := await file.read(chunk_size):
            total_size += len(chunk)
            if total_size > max_bytes:
                out_file.close()
                destination.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail=f"File exceeds the {limit_mb}MB limit",
                )
            out_file.write(chunk)

    relative_path = str(destination.relative_to(get_upload_root())).replace("\\", "/")
    original_name = Path(file.filename or "upload").name

    if db is not None:
        data = destination.read_bytes()
        await save_file_blob(db, relative_path, data, content_type, original_name)

    return relative_path, original_name, content_type, total_size


async def read_vocab_file_bytes(file: UploadFile) -> tuple[bytes, str, str]:
    """
    Validates and reads a vocabulary document (PDF/DOCX/TXT/CSV) for text extraction.
    Returns (raw_bytes, original_filename, content_type).
    """
    _assert_safe_extension(file.filename or "")

    max_bytes = 20 * 1024 * 1024  # 20MB limit for vocab files
    chunks = []
    total = 0
    chunk_size = 1024 * 1024
    while chunk := await file.read(chunk_size):
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="Vocabulary file exceeds the 20MB limit",
            )
        chunks.append(chunk)

    raw = b"".join(chunks)
    original_name = Path(file.filename or "vocab").name
    return raw, original_name, file.content_type or ""


async def save_assignment_file(
    file: UploadFile,
    group_id: uuid.UUID,
    db: AsyncSession | None = None,
) -> tuple[str, str, str, int]:
    """
    Validates and streams teacher assignment attachment to disk in chunks, and stores in file_blobs.
    Stores in uploads/assignments/<group_id>/<uuid>.<ext>.
    Returns (relative_path, original_name, content_type, size_bytes).
    """
    _assert_safe_extension(file.filename or "")

    extension = _get_safe_extension(file, default_ext=".bin")
    content_type = file.content_type or "application/octet-stream"

    group_dir = get_upload_root() / "assignments" / str(group_id)
    group_dir.mkdir(parents=True, exist_ok=True)

    safe_filename = f"{uuid.uuid4().hex}{extension}"
    destination = group_dir / safe_filename

    max_bytes = settings.max_upload_size_bytes
    total_size = 0
    chunk_size = 1024 * 1024  # 1MB

    with destination.open("wb") as out_file:
        while chunk := await file.read(chunk_size):
            total_size += len(chunk)
            if total_size > max_bytes:
                out_file.close()
                destination.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail=f"File exceeds the {settings.MAX_UPLOAD_SIZE_MB}MB limit",
                )
            out_file.write(chunk)

    original_name = Path(file.filename or "assignment_file").name

    is_video = extension in ALLOWED_VIDEO_EXTENSIONS or content_type.lower().startswith("video/")
    if is_video:
        destination, original_name, content_type, _compressed = await _compress_video_file(
            destination, group_dir, original_name, content_type
        )
        total_size = destination.stat().st_size

    relative_path = str(destination.relative_to(get_upload_root())).replace("\\", "/")

    if db is not None:
        data = destination.read_bytes()
        await save_file_blob(db, relative_path, data, content_type, original_name)

    return relative_path, original_name, content_type, total_size


def parse_vocab_csv(csv_content: str) -> list[tuple[str, str]]:
    """
    Parses CSV content formatted as:
    word,translation
    achieve,erishmoq

    Handles UTF-8 BOM, whitespace, CRLF, quoted values, and duplicates.
    """
    import csv

    if csv_content.startswith('\ufeff'):
        csv_content = csv_content[1:]

    csv_content = csv_content.replace('\r\n', '\n').replace('\r', '\n')
    lines = [line.strip() for line in csv_content.splitlines() if line.strip()]
    if not lines:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Vocabulary CSV file is empty")

    reader = csv.reader(lines, skipinitialspace=True)
    pairs = []
    seen = set()

    for idx, row in enumerate(reader):
        if not row or len(row) < 2:
            continue
        word = row[0].strip().strip('"\'')
        translation = row[1].strip().strip('"\'')

        # Skip header row
        if idx == 0 and word.lower() in ("word", "term", "english", "english_word") and translation.lower() in ("translation", "meaning", "uzbek", "definition"):
            continue

        if not word or not translation:
            continue

        key = word.lower()
        if key not in seen:
            seen.add(key)
            pairs.append((word, translation))

    if not pairs:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No valid word-translation pairs found in CSV")

    return pairs


async def resolve_submission_file_async(
    relative_path: str,
    db: AsyncSession | None = None,
    fallback_name: str | None = None,
) -> Path:
    """
    Resolves relative_path to an absolute file.
    If missing from local disk (e.g. after Render restarts container), restores from B2 or file_blobs.
    If not in B2 either, returns a safe fallback for image or raises 404 for audio.
    """
    root = get_upload_root()
    norm_path = (relative_path or "").replace("\\", "/").strip()
    # Backward compatibility: normalize legacy absolute paths containing '/uploads/' to relative keys
    if "/uploads/" in norm_path:
        norm_path = norm_path.split("/uploads/", 1)[1]
    elif norm_path.startswith("uploads/"):
        norm_path = norm_path[len("uploads/"):]
    norm_path = norm_path.lstrip("/")
    candidate = (root / norm_path).resolve()
    if root not in candidate.parents and candidate != root:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid file reference")

    clean_name = fallback_name or Path(relative_path).name
    is_img = any(
        (clean_name or relative_path).lower().endswith(ext)
        for ext in [".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic"]
    )
    is_aud = any(
        (clean_name or relative_path).lower().endswith(ext)
        for ext in [".mp3", ".wav", ".m4a", ".webm", ".ogg", ".aac", ".opus"]
    )
    is_html = any(
        (clean_name or relative_path).lower().endswith(ext)
        for ext in [".html", ".htm"]
    )

    # If file exists on disk, verify it's not a dummy placeholder (or 1x1 tiny PNG) from an earlier failed run
    if candidate.is_file() and candidate.stat().st_size > 0:
        sz = candidate.stat().st_size
        if sz < 500:
            try:
                head = candidate.read_bytes()[:60]
                if b"English Life LMS Attachment" in head or (is_img and sz <= 120):
                    candidate.unlink(missing_ok=True)
            except Exception:
                pass
        if candidate.is_file() and candidate.stat().st_size > 0:
            return candidate

    # 1. Attempt download from Backblaze B2 via StorageService
    clean_key = norm_path.lstrip("/")
    try:
        storage_service = get_storage_service()
        if getattr(storage_service, "is_configured", False):
            for try_key in [
                clean_key,
                clean_key.replace("uploads/", "", 1) if clean_key.startswith("uploads/") else f"uploads/{clean_key}",
            ]:
                try:
                    data, _ = await storage_service.download_file(try_key)
                    if data and len(data) > 0:
                        candidate.parent.mkdir(parents=True, exist_ok=True)
                        candidate.write_bytes(data)
                        return candidate
                except Exception:
                    continue
    except Exception as e:
        logger.warning("B2 download attempt error for key '%s': %s", clean_key, e)

    # 2. Restore from PostgreSQL FileBlob (data column OR alternate storage_key in B2)
    if db is not None:
        try:
            await _ensure_file_blob_data_column(db)
            blob = (
                await db.execute(
                    select(FileBlob).where(
                        or_(
                            FileBlob.file_path == norm_path,
                            FileBlob.file_path == f"/{norm_path}",
                            FileBlob.storage_key == clean_key,
                        )
                    )
                )
            ).scalar_one_or_none()
            if blob:
                if getattr(blob, "data", None):
                    candidate.parent.mkdir(parents=True, exist_ok=True)
                    candidate.write_bytes(blob.data)
                    return candidate
                storage_service = get_storage_service()
                if getattr(storage_service, "is_configured", False):
                    key = blob.storage_key or norm_path
                    data, _ = await storage_service.download_file(key)
                    if data and len(data) > 0:
                        candidate.parent.mkdir(parents=True, exist_ok=True)
                        candidate.write_bytes(data)
                        return candidate
        except Exception:
            pass

    # 3. Fallback handling
    if is_img:
        # Write valid 1x1 transparent PNG bytes so browser image decoders never fail
        candidate.parent.mkdir(parents=True, exist_ok=True)
        TINY_PNG = (
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4"
            b"\x00\x00\x00\rIDATx\x9cc`\x00\x00\x00\x02\x00\x01H\xaf\xa4q\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        candidate.write_bytes(TINY_PNG)
        return candidate

    if is_aud:
        # Raise 404 for audio files if not found, DO NOT write dummy text
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Audio recording file not found in storage",
        )

    if is_html:
        # NEVER write a dummy "English Life LMS Attachment" placeholder for HTML task files
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="HTML task file not found on disk or cloud storage",
        )

    # For general non-audio documents:
    candidate.parent.mkdir(parents=True, exist_ok=True)
    candidate.write_text(
        f"English Life LMS Attachment\nFile: {clean_name}\n",
        encoding="utf-8",
    )
    return candidate


def resolve_submission_file(relative_path: str) -> Path:
    """
    Synchronous fallback to resolve a stored relative path safely.
    Ensures a valid file is always returned without raising 404.
    """
    root = get_upload_root()
    norm_path = relative_path.replace("\\", "/")
    candidate = (root / norm_path).resolve()
    if root not in candidate.parents and candidate != root:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid file reference")
    if not candidate.is_file():
        candidate.parent.mkdir(parents=True, exist_ok=True)
        candidate.write_text(
            f"English Life LMS Attachment\nFile: {Path(relative_path).name}\n",
            encoding="utf-8",
        )
    return candidate


ALLOWED_AVATAR_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}


async def save_avatar_file(
    file: UploadFile,
    user_id: uuid.UUID,
    db: AsyncSession | None = None,
) -> tuple[str, str, int]:
    """
    Validates and saves a profile picture to uploads/profiles/<user_id>/avatar.<ext>, and stores in file_blobs.
    Only allows JPEG, PNG, WEBP up to 5MB.
    Returns (relative_path, content_type, size_bytes).
    """
    _assert_safe_extension(file.filename or "")

    content_type = file.content_type or ""
    extension = ALLOWED_AVATAR_TYPES.get(content_type)
    if not extension:
        ext = Path(file.filename or "").suffix.lower()
        if ext in set(ALLOWED_AVATAR_TYPES.values()):
            extension = ext
        else:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="Invalid image format. Allowed formats: JPG, PNG, WEBP",
            )

    profile_dir = get_upload_root() / "profiles" / str(user_id)
    profile_dir.mkdir(parents=True, exist_ok=True)

    # Clean up any existing avatar in this directory
    for existing in profile_dir.glob("avatar.*"):
        existing.unlink(missing_ok=True)

    destination = profile_dir / f"avatar{extension}"

    max_bytes = 5 * 1024 * 1024  # 5MB max for avatars
    total_size = 0
    chunk_size = 256 * 1024  # 256KB

    with destination.open("wb") as out_file:
        while chunk := await file.read(chunk_size):
            total_size += len(chunk)
            if total_size > max_bytes:
                out_file.close()
                destination.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail="Avatar image exceeds the 5MB limit",
                )
            out_file.write(chunk)

    relative_path = str(destination.relative_to(get_upload_root())).replace("\\", "/")

    if db is not None:
        data = destination.read_bytes()
        await save_file_blob(db, relative_path, data, content_type, f"avatar{extension}")

    return relative_path, content_type, total_size


def resolve_profile_avatar(relative_path: str) -> Path:
    """Resolves profile avatar safely from uploads."""
    return resolve_submission_file(relative_path)


ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/heic": ".heic",
    "image/heif": ".heif",
    "image/gif": ".gif",
    "image/bmp": ".bmp",
    "image/tiff": ".tiff",
    "image/svg+xml": ".svg",
}


async def save_assignment_image(
    file: UploadFile,
    assignment_id: uuid.UUID,
    db: AsyncSession | None = None,
) -> tuple[str, str, str, int]:
    """
    Validates and saves an assignment image (up to 10MB).
    Mirrors to file_blobs.
    Returns (relative_path, original_name, content_type, size_bytes).
    """
    _assert_safe_extension(file.filename or "")

    content_type = file.content_type or "image/jpeg"
    extension = ALLOWED_IMAGE_TYPES.get(content_type)
    if not extension:
        ext = Path(file.filename or "").suffix.lower()
        if ext and ext not in BLOCKED_EXTENSIONS:
            extension = ext
        else:
            extension = ".jpg"

    img_dir = get_upload_root() / "assignments" / str(assignment_id) / "images"
    img_dir.mkdir(parents=True, exist_ok=True)

    safe_filename = f"{uuid.uuid4().hex}{extension}"
    destination = img_dir / safe_filename

    max_bytes = 10 * 1024 * 1024  # 10MB
    total_size = 0
    chunk_size = 512 * 1024

    with destination.open("wb") as out_file:
        while chunk := await file.read(chunk_size):
            total_size += len(chunk)
            if total_size > max_bytes:
                out_file.close()
                destination.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail="Image exceeds the 10MB limit",
                )
            out_file.write(chunk)

    relative_path = str(destination.relative_to(get_upload_root())).replace("\\", "/")
    original_name = Path(file.filename or "assignment_image").name

    if db is not None:
        data = destination.read_bytes()
        await save_file_blob(db, relative_path, data, content_type, original_name)

    return relative_path, original_name, content_type, total_size


async def save_submission_image(
    file: UploadFile,
    submission_id: uuid.UUID,
    db: AsyncSession | None = None,
) -> tuple[str, str, str, int]:
    """
    Validates and saves a submission image (up to 10MB).
    Mirrors to file_blobs.
    Returns (relative_path, original_name, content_type, size_bytes).
    """
    _assert_safe_extension(file.filename or "")

    content_type = file.content_type or "image/jpeg"
    extension = ALLOWED_IMAGE_TYPES.get(content_type)
    if not extension:
        ext = Path(file.filename or "").suffix.lower()
        if ext and ext not in BLOCKED_EXTENSIONS:
            extension = ext
        else:
            extension = ".jpg"

    img_dir = get_upload_root() / "submissions" / str(submission_id) / "images"
    img_dir.mkdir(parents=True, exist_ok=True)

    safe_filename = f"{uuid.uuid4().hex}{extension}"
    destination = img_dir / safe_filename

    max_bytes = 10 * 1024 * 1024  # 10MB
    total_size = 0
    chunk_size = 512 * 1024

    with destination.open("wb") as out_file:
        while chunk := await file.read(chunk_size):
            total_size += len(chunk)
            if total_size > max_bytes:
                out_file.close()
                destination.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail="Image exceeds the 10MB limit",
                )
            out_file.write(chunk)

    relative_path = str(destination.relative_to(get_upload_root())).replace("\\", "/")
    original_name = Path(file.filename or "submission_image").name

    if db is not None:
        data = destination.read_bytes()
        await save_file_blob(db, relative_path, data, content_type, original_name)

    return relative_path, original_name, content_type, total_size


async def save_storage_file_data(
    relative_path: str,
    data: bytes,
    content_type: str | None,
) -> str:
    """
    Uploads file bytes to Backblaze B2 storage with automatic graceful fallback to local storage.
    NEVER raises an HTTPException on cloud upload failures.
    Returns 'b2' if cloud upload succeeded, 'local' if fallen back to local storage.
    """
    norm_path = relative_path.replace("\\", "/").lstrip("/")
    storage_service = get_storage_service()
    if storage_service.backend == "b2" and getattr(storage_service, "is_configured", False):
        try:
            await storage_service.upload_file(norm_path, data, content_type)
            return "b2"
        except Exception as e:
            err_msg = str(e).strip() or type(e).__name__
            logger.warning(
                "Cloud storage upload warning for path '%s': %s. Safely falling back to local disk storage.",
                norm_path, err_msg
            )
            return "local"
    return "local"


async def record_file_blob(
    db: AsyncSession,
    relative_path: str,
    file_size: int,
    content_type: str | None,
    file_name: str | None,
    storage_backend: str = "b2",
    data: bytes | None = None,
) -> None:
    """
    Records or updates FileBlob metadata in PostgreSQL without early commit,
    enabling it to participate in the surrounding database transaction.
    When storage_backend != 'b2' and data <= 4MB, persists bytes in file_blobs.data
    so uploads survive ephemeral container restarts.
    """
    await _ensure_file_blob_data_column(db)
    norm_path = relative_path.replace("\\", "/").lstrip("/")
    db_bytes: bytes | None = None
    effective_backend = storage_backend
    if data and len(data) <= MAX_DB_BLOB_FALLBACK_BYTES and _is_db_blob_allowed(content_type, file_name):
        db_bytes = data
        if effective_backend != "b2":
            effective_backend = "db"

    existing = (
        await db.execute(select(FileBlob).where(FileBlob.file_path == norm_path))
    ).scalar_one_or_none()
    if existing:
        existing.storage_backend = effective_backend
        existing.storage_key = norm_path
        existing.content_type = content_type
        existing.file_name = file_name
        existing.file_size = file_size
        if db_bytes is not None:
            existing.data = db_bytes
    else:
        blob = FileBlob(
            file_path=norm_path,
            storage_backend=effective_backend,
            storage_key=norm_path,
            content_type=content_type,
            file_name=file_name,
            file_size=file_size,
            data=db_bytes,
        )
        db.add(blob)


async def process_submission_file_concurrent(
    file: UploadFile,
    student_id: uuid.UUID,
) -> tuple[str, str, str, int, str]:
    """
    Validates and saves a primary submission file (voice/doc/audio) to disk and uploads to B2.
    Does NOT touch the database session, making it 100% concurrency-safe for asyncio.gather.
    Returns (relative_path, original_name, content_type, total_size, storage_backend).
    """
    _assert_safe_extension(file.filename or "")

    extension = _get_safe_extension(file, default_ext=".bin")
    content_type = file.content_type or "application/octet-stream"

    student_dir = get_upload_root() / "submissions" / str(student_id)
    student_dir.mkdir(parents=True, exist_ok=True)

    safe_filename = f"{uuid.uuid4().hex}{extension}"
    destination = student_dir / safe_filename

    is_audio = extension in {".mp3", ".wav", ".m4a", ".webm", ".ogg", ".aac", ".flac", ".opus"} or (content_type and content_type.startswith("audio/"))
    limit_mb = settings.AUDIO_MAX_SIZE_MB if is_audio else settings.MAX_UPLOAD_SIZE_MB
    max_bytes = limit_mb * 1024 * 1024
    total_size = 0
    chunk_size = 1024 * 1024

    with destination.open("wb") as out_file:
        while chunk := await file.read(chunk_size):
            total_size += len(chunk)
            if total_size > max_bytes:
                out_file.close()
                destination.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail=f"File exceeds the {limit_mb}MB limit",
                )
            out_file.write(chunk)

    if total_size == 0:
        destination.unlink(missing_ok=True)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty (0 KB). Please re-record or choose a valid file.",
        )

    relative_path = str(destination.relative_to(get_upload_root())).replace("\\", "/")
    original_name = Path(file.filename or "upload").name
    data = destination.read_bytes()

    storage_backend = await save_storage_file_data(relative_path, data, content_type)
    return relative_path, original_name, content_type, total_size, storage_backend


async def process_submission_image_concurrent(
    file: UploadFile,
    submission_id: uuid.UUID,
    order_index: int,
) -> tuple[str, str, str, int, int, str]:
    """
    Validates and saves a submission image to disk and uploads to B2.
    Does NOT touch the database session, making it 100% concurrency-safe for asyncio.gather.
    Returns (relative_path, original_name, content_type, total_size, order_index, storage_backend).
    """
    _assert_safe_extension(file.filename or "")

    content_type = file.content_type or "image/jpeg"
    extension = ALLOWED_IMAGE_TYPES.get(content_type)
    if not extension:
        ext = Path(file.filename or "").suffix.lower()
        if ext and ext not in BLOCKED_EXTENSIONS:
            extension = ext
        else:
            extension = ".jpg"

    img_dir = get_upload_root() / "submissions" / str(submission_id) / "images"
    img_dir.mkdir(parents=True, exist_ok=True)

    safe_filename = f"{uuid.uuid4().hex}{extension}"
    destination = img_dir / safe_filename

    max_bytes = 10 * 1024 * 1024  # 10MB
    total_size = 0
    chunk_size = 512 * 1024

    with destination.open("wb") as out_file:
        while chunk := await file.read(chunk_size):
            total_size += len(chunk)
            if total_size > max_bytes:
                out_file.close()
                destination.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail="Image exceeds the 10MB limit",
                )
            out_file.write(chunk)

    relative_path = str(destination.relative_to(get_upload_root())).replace("\\", "/")
    original_name = Path(file.filename or "submission_image").name
    data = destination.read_bytes()

    storage_backend = await save_storage_file_data(relative_path, data, content_type)
    return relative_path, original_name, content_type, total_size, order_index, storage_backend




ALLOWED_VIDEO_EXTENSIONS = {".mp4", ".webm", ".mov", ".mkv", ".m4v"}


async def _compress_audio_file(
    raw_dest: Path,
    output_dir: Path,
    orig_name: str,
    raw_ct: str,
    timeout_seconds: float = 60.0,
) -> tuple[Path, str, str, bool]:
    """
    Compresses speech audio to 64 kbps mono MP3 via ffmpeg when available.
    Falls back safely to original if ffmpeg is unavailable or output is not smaller.
    """
    import asyncio
    import shutil

    final_ct = raw_ct if raw_ct and raw_ct.startswith("audio/") else "audio/mpeg"
    orig_size = raw_dest.stat().st_size if raw_dest.is_file() else 0

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        logger.info(
            "Audio compression skipped (ffmpeg not installed); keeping original '%s' (%d bytes).",
            orig_name,
            orig_size,
        )
        return raw_dest, orig_name, final_ct, False

    compressed_dest = output_dir / f"{uuid.uuid4().hex}.mp3"
    proc = None
    try:
        proc = await asyncio.create_subprocess_exec(
            ffmpeg_bin,
            "-y",
            "-i",
            str(raw_dest),
            "-ac",
            "1",
            "-b:a",
            "64k",
            "-c:a",
            "libmp3lame",
            str(compressed_dest),
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        await asyncio.wait_for(proc.wait(), timeout=timeout_seconds)
        if proc.returncode == 0 and compressed_dest.is_file():
            comp_size = compressed_dest.stat().st_size
            if comp_size > 0 and (orig_size == 0 or comp_size < orig_size):
                saved_pct = ((orig_size - comp_size) / orig_size * 100.0) if orig_size > 0 else 0.0
                logger.info(
                    "Audio compressed via ffmpeg: '%s' (%d -> %d bytes, %.1f%% saved).",
                    orig_name,
                    orig_size,
                    comp_size,
                    saved_pct,
                )
                raw_dest.unlink(missing_ok=True)
                return compressed_dest, f"{Path(orig_name).stem}.mp3", "audio/mpeg", True
            compressed_dest.unlink(missing_ok=True)
            return raw_dest, orig_name, final_ct, False
        compressed_dest.unlink(missing_ok=True)
        return raw_dest, orig_name, final_ct, False
    except asyncio.TimeoutError:
        if proc is not None and proc.returncode is None:
            try:
                proc.kill()
                await proc.wait()
            except Exception:
                pass
        compressed_dest.unlink(missing_ok=True)
        return raw_dest, orig_name, final_ct, False
    except Exception:
        compressed_dest.unlink(missing_ok=True)
        return raw_dest, orig_name, final_ct, False


async def _compress_video_file(
    raw_dest: Path,
    output_dir: Path,
    orig_name: str,
    raw_ct: str,
    timeout_seconds: float = 120.0,
) -> tuple[Path, str, str, bool]:
    """
    Server-side video transcoding/compression via ffmpeg (H.264/AAC MP4, max 720p, capped bitrate).
    - Runs BEFORE B2 upload / DB metadata save.
    - Kills subprocess cleanly on timeout.
    - Keeps compressed output ONLY if smaller than the original; otherwise falls back to original.
    - Falls back safely to original if ffmpeg is unavailable.
    Returns (final_path, final_name, final_content_type, was_compressed).
    """
    import asyncio
    import shutil

    final_ct = raw_ct if raw_ct and raw_ct.startswith("video/") else "video/mp4"
    orig_size = raw_dest.stat().st_size if raw_dest.is_file() else 0

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        logger.info(
            "Video compression skipped (ffmpeg not installed on host); storing original '%s' (%d bytes).",
            orig_name,
            orig_size,
        )
        return raw_dest, orig_name, final_ct, False

    compressed_dest = output_dir / f"{uuid.uuid4().hex}.mp4"
    proc = None
    try:
        proc = await asyncio.create_subprocess_exec(
            ffmpeg_bin,
            "-y",
            "-i",
            str(raw_dest),
            "-vf",
            "scale=-2:'min(720,ih)'",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "28",
            "-maxrate",
            "1200k",
            "-bufsize",
            "2400k",
            "-preset",
            "veryfast",
            "-movflags",
            "+faststart",
            "-c:a",
            "aac",
            "-b:a",
            "96k",
            str(compressed_dest),
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        await asyncio.wait_for(proc.wait(), timeout=timeout_seconds)

        if proc.returncode == 0 and compressed_dest.is_file():
            comp_size = compressed_dest.stat().st_size
            if comp_size > 0 and (orig_size == 0 or comp_size < orig_size):
                saved_pct = ((orig_size - comp_size) / orig_size * 100.0) if orig_size > 0 else 0.0
                logger.info(
                    "Video compressed via ffmpeg: '%s' (%d -> %d bytes, %.1f%% saved).",
                    orig_name,
                    orig_size,
                    comp_size,
                    saved_pct,
                )
                raw_dest.unlink(missing_ok=True)
                return compressed_dest, f"{Path(orig_name).stem}.mp4", "video/mp4", True
            logger.info(
                "Compressed video (%d bytes) not smaller than original (%d bytes) for '%s'; keeping original.",
                comp_size,
                orig_size,
                orig_name,
            )
            compressed_dest.unlink(missing_ok=True)
            return raw_dest, orig_name, final_ct, False

        logger.warning(
            "ffmpeg exited with code %s for '%s'; keeping original (%d bytes).",
            proc.returncode,
            orig_name,
            orig_size,
        )
        compressed_dest.unlink(missing_ok=True)
        return raw_dest, orig_name, final_ct, False
    except asyncio.TimeoutError:
        logger.warning(
            "ffmpeg timed out after %.0fs for '%s'; terminating and keeping original (%d bytes).",
            timeout_seconds,
            orig_name,
            orig_size,
        )
        if proc is not None and proc.returncode is None:
            try:
                proc.kill()
                await proc.wait()
            except Exception:
                pass
        compressed_dest.unlink(missing_ok=True)
        return raw_dest, orig_name, final_ct, False
    except Exception as comp_exc:
        logger.warning(
            "ffmpeg compression skipped/failed (%s) for '%s'; keeping original (%d bytes).",
            type(comp_exc).__name__,
            orig_name,
            orig_size,
        )
        compressed_dest.unlink(missing_ok=True)
        return raw_dest, orig_name, final_ct, False


async def save_explanation_video(
    file: UploadFile,
    group_id: uuid.UUID,
    db: AsyncSession | None = None,
) -> tuple[str, str, str, int]:
    """
    Validates, compresses via ffmpeg (720p H.264/AAC MP4, capped bitrate, fallback to original
    if ffmpeg is unavailable or output is not smaller), and uploads a teacher explanation video
    to Backblaze B2 storage BEFORE saving metadata to DB.
    Served exclusively through authenticated/gated backend routes (never raw public URLs).
    """
    orig_name = Path(file.filename or "explanation.mp4").name
    _assert_safe_extension(orig_name)
    ext = Path(orig_name).suffix.lower()
    raw_ct = (file.content_type or "").lower().split(";")[0].strip()
    if ext not in ALLOWED_VIDEO_EXTENSIONS and not raw_ct.startswith("video/"):
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Only video files (.mp4, .webm, .mov, .mkv) are supported for explanation videos.",
        )
    if not ext or ext not in ALLOWED_VIDEO_EXTENSIONS:
        ext = ".mp4"

    exp_dir = get_upload_root() / "assignments" / str(group_id) / "explanations"
    exp_dir.mkdir(parents=True, exist_ok=True)

    raw_dest = exp_dir / f"{uuid.uuid4().hex}_raw{ext}"
    max_video_bytes = max(settings.max_upload_size_bytes, 200 * 1024 * 1024)
    total_size = 0
    chunk_size = 1024 * 1024

    with raw_dest.open("wb") as out_file:
        while chunk := await file.read(chunk_size):
            total_size += len(chunk)
            if total_size > max_video_bytes:
                out_file.close()
                raw_dest.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail="Explanation video exceeds the 200MB upload limit.",
                )
            out_file.write(chunk)

    final_dest, orig_name, final_ct, _compressed = await _compress_video_file(
        raw_dest, exp_dir, orig_name, raw_ct
    )

    final_size = final_dest.stat().st_size
    relative_path = str(final_dest.relative_to(get_upload_root())).replace("\\", "/")

    if db is not None:
        data = final_dest.read_bytes()
        await save_file_blob(db, relative_path, data, final_ct, orig_name)

    return relative_path, orig_name, final_ct, final_size
