import json
import logging, asyncio
import uuid
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse, Response
from sqlalchemy import delete, func, inspect as sa_inspect, or_, select, update, true
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.base import NO_VALUE

from app.api.deps import get_current_student_profile, get_current_user, require_teacher
from app.db.session import get_db
from app.services.telegram_bot import notify_student_assignment, notify_parent_assignment, notify_group_assignment
from app.models.file_blob import FileBlob
from app.models.group import Group
from app.models.student import StudentProfile
from app.models.notification import ParentHomeworkNotification
from app.models.assignment import Assignment, AssignmentComment, AssignmentStatus
from app.models.teacher import TeacherProfile
from app.models.submission import Submission, SubmissionStatus
from app.models.user import User, UserRole
from app.models.vocabulary import VocabularyAssignment, VocabularyWord
from app.schemas.assignment import (
    AssignmentCommentCreate,
    AssignmentCommentOut,
    AssignmentCommentUpdate,
    AssignmentCreate,
    AssignmentForStudent,
    AssignmentImageOut,
    AssignmentOut,
    AssignmentUpdate,
    VocabWordItem,
)
from app.services.gamification_service import is_assignment_locked_for_student
from app.services.payment_service import enforce_student_payment
from app.utils.datetimes import as_utc, ensure_utc, utcnow
from app.utils.files import (
    parse_vocab_csv,
    resolve_submission_file,
    resolve_submission_file_async,
    save_assignment_file,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/assignments", tags=["assignments"])
teacher_assignments_router = APIRouter(prefix="/teacher/assignments", tags=["assignments"])
def _is_admin(user) -> bool:
    """Check if user is the super-admin."""
    return getattr(user, "username", None) == "admin2010" or getattr(user, "role", None) == "admin"


def _teacher_group_filter(current_user):
    """
    Returns True unconditionally for any authenticated teacher.
    """
    return true()



def _clean_telegram_chat_id(chat_id: Any) -> str:
    """Safely normalizes and casts 64-bit group / channel IDs (e.g., -100...) to string."""
    if chat_id is None:
        return ""
    return str(chat_id).strip().strip("'\"")


_pending_group_notifications: dict[str, dict[str, Any]] = {}
_group_debounce_lock = asyncio.Lock()


async def queue_debounced_group_notification(
    group_chat_id: str,
    group_name: str,
    assignment_id: str,
    assignment_title: str,
    deadline: Any,
    is_update: bool = False,
    debounce_seconds: float = 2.0,
) -> None:
    """
    Consolidates assignment notifications for the same group published or edited at once.
    Debounces by `debounce_seconds` (2.0s) to merge rapid batch operations into exactly 1 consolidated message.
    """
    cleaned_chat_id = _clean_telegram_chat_id(group_chat_id)
    if not cleaned_chat_id or not cleaned_chat_id.startswith("-"):
        return

    async with _group_debounce_lock:
        if cleaned_chat_id not in _pending_group_notifications:
            _pending_group_notifications[cleaned_chat_id] = {
                "group_name": group_name,
                "assignments": {},
                "is_update": is_update,
                "deadline": deadline,
                "task": None,
            }

        entry = _pending_group_notifications[cleaned_chat_id]
        if group_name:
            entry["group_name"] = group_name
        entry["assignments"][str(assignment_id)] = assignment_title
        if deadline:
            entry["deadline"] = deadline
        if is_update:
            entry["is_update"] = True

        prev_task = entry.get("task")
        if prev_task and not prev_task.done():
            prev_task.cancel()

        async def _dispatch_delayed():
            try:
                await asyncio.sleep(debounce_seconds)
                async with _group_debounce_lock:
                    pending = _pending_group_notifications.pop(cleaned_chat_id, None)
                if not pending:
                    return

                titles = list(pending["assignments"].values())
                if not titles:
                    return

                from app.services.telegram_bot import notify_group_assignment
                await notify_group_assignment(
                    chat_id=cleaned_chat_id,
                    assignment_titles=titles,
                    assignment_title=titles[0] if len(titles) == 1 else "",
                    due_date=pending.get("deadline"),
                    is_update=pending.get("is_update", False),
                    group_name=pending.get("group_name"),
                )
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                logger.warning("Error dispatching debounced group notification: %s", exc)

        entry["task"] = asyncio.create_task(_dispatch_delayed())


async def _get_assignment_with_relations(db: AsyncSession, assignment_id: uuid.UUID) -> Assignment | None:
    """
    Eagerly loads an Assignment and all linked relationships via selectinload.
    Completely eliminates lazy loading greenlet_spawn exceptions in async contexts.
    """
    query = (
        select(Assignment)
        .options(
            selectinload(Assignment.group),
            selectinload(Assignment.images),
            selectinload(Assignment.comments),
        )
        .where(Assignment.id == assignment_id)
    )
    return (await db.execute(query)).scalars().first()


def _extract_explanation_video_meta(description: str | Assignment | None) -> dict | None:
    """Extracts Backblaze B2 explanation video metadata stored in assignment.description JSON."""
    if description is not None and not isinstance(description, str):
        description = getattr(description, "description", None)
    raw_desc = (description or "").strip()
    if not (raw_desc.startswith("[") or raw_desc.startswith("{")):
        return None
    try:
        parsed = json.loads(raw_desc)
        blocks = parsed if isinstance(parsed, list) else [parsed]
        for blk in blocks:
            if isinstance(blk, dict) and (blk.get("explanation_video_path") or blk.get("explanation_video_url")):
                return {
                    "path": str(blk.get("explanation_video_path")) if blk.get("explanation_video_path") else None,
                    "url": str(blk.get("explanation_video_url")) if blk.get("explanation_video_url") else None,
                    "name": str(blk.get("explanation_video_name") or "Explanation Video"),
                    "content_type": str(blk.get("explanation_video_content_type") or "video/mp4"),
                }
    except Exception:
        pass
    return None


def _embed_explanation_video_in_description(
    description: str,
    video_path: str,
    video_name: str,
    content_type: str,
) -> str:
    """Persists explanation video B2 metadata cleanly inside assignment.description JSON."""
    raw_desc = (description or "").strip()
    blocks: list[dict] = []
    if raw_desc.startswith("["):
        try:
            parsed = json.loads(raw_desc)
            if isinstance(parsed, list):
                blocks = [b for b in parsed if isinstance(b, dict)]
        except Exception:
            blocks = []
    elif raw_desc.startswith("{"):
        try:
            parsed = json.loads(raw_desc)
            if isinstance(parsed, dict):
                blocks = [parsed]
        except Exception:
            blocks = []
    elif raw_desc:
        blocks = [{"type": "reading", "content": raw_desc}]

    updated = False
    for blk in blocks:
        if blk.get("type") == "explanation_video" or blk.get("explanation_video_path"):
            blk["explanation_video_path"] = video_path
            blk["explanation_video_name"] = video_name
            blk["explanation_video_content_type"] = content_type
            updated = True
            break

    if not updated:
        blocks.append({
            "type": "explanation_video",
            "explanation_video_path": video_path,
            "explanation_video_name": video_name,
            "explanation_video_content_type": content_type,
        })

    return json.dumps(blocks)


def _detect_sequence_track(assignment: Assignment | str) -> tuple[str | None, int | None]:
    """
    Detects whether an assignment is part of a numbered Reading or Listening test sequence
    (e.g., 'Reading Passage 1', 'Reading Test 2', 'Listening Test 1', 'Listening 2').
    Returns (track_name, sequence_number) or (None, None).
    """
    import re as _re
    if isinstance(assignment, str):
        title = assignment.strip()
    else:
        title = (getattr(assignment, "title", None) or "").strip()
    lower = title.lower()

    track: str | None = None
    if any(k in lower for k in ("listening", "listen")):
        track = "listening"
    elif any(k in lower for k in ("reading", "passage")):
        track = "reading"

    if not track:
        return None, None

    match = _re.search(r"(?:test|passage|part|unit|day|#|listening|reading)\s*(\d+)\b", lower)
    if not match:
        match = _re.search(r"\b(\d+)\b", lower)
    seq_num = int(match.group(1)) if match else None
    return track, seq_num


def _extract_embedded_html(description: str | None) -> str | None:
    """Returns embedded full UTF-8 HTML task content stored permanently in PostgreSQL description JSON, if any."""
    raw_desc = (description or "").strip()
    if not (raw_desc.startswith("[") or raw_desc.startswith("{")):
        return None
    try:
        parsed = json.loads(raw_desc)
        blocks = parsed if isinstance(parsed, list) else [parsed]
        for blk in blocks:
            if isinstance(blk, dict):
                html_val = blk.get("html_content")
                if isinstance(html_val, str) and html_val.strip() and "English Life LMS Attachment" not in html_val[:120]:
                    return html_val
    except Exception:
        pass
    return None


def _embed_html_in_description(description: str, html_text: str, filename: str) -> str:
    """
    Embeds uploaded .html/.htm task content permanently inside assignment.description JSON
    so HTML tasks survive ephemeral container restarts on Render even if cloud storage is unavailable.
    """
    if not html_text or not html_text.strip() or len(html_text) > 1_500_000:
        return description
    raw_desc = (description or "").strip()
    blocks: list[dict] = []
    if raw_desc.startswith("["):
        try:
            parsed = json.loads(raw_desc)
            if isinstance(parsed, list):
                blocks = [b for b in parsed if isinstance(b, dict)]
        except Exception:
            blocks = []
    elif raw_desc.startswith("{"):
        try:
            parsed = json.loads(raw_desc)
            if isinstance(parsed, dict):
                blocks = [parsed]
        except Exception:
            blocks = []
    elif raw_desc:
        blocks = [{"type": "writing", "content": raw_desc}]

    updated = False
    # Attach html_content to the existing module block (Challenge, Reading/Listening, or Mock)
    # so we NEVER inject a conflicting ielts_writing_mock block into a Challenge or Reading module.
    for blk in blocks:
        btype = str(blk.get("type") or "").lower().strip()
        if (
            btype in ("writing_challenge", "reading_module", "listening_module", "ielts_writing_mock", "ielts_mock", "html_attachment")
            or blk.get("is_challenge") is True
            or blk.get("is_lr_module") is True
            or blk.get("is_writing_mock") is True
            or blk.get("is_mock") is True
        ):
            blk["html_content"] = html_text
            blk["html_filename"] = filename
            updated = True
            break

    if not updated:
        blocks.append({
            "type": "html_attachment",
            "html_filename": filename,
            "html_content": html_text,
        })

    return json.dumps(blocks)


def _extract_mock_meta(assignment: Assignment) -> dict:
    """
    Extracts structured IELTS Mock, Writing Challenge, and Listening/Reading Studio metadata
    stored explicitly inside assignment.description JSON (zero-migration safe).
    Never guesses Challenge or Listening/Reading Studio membership from legacy title keywords
    so old regular homework never clutters dedicated studios.
    """
    is_challenge = False
    is_mock = False
    is_writing_mock = False
    lr_module_type: str | None = None
    task_type: str | None = None
    mock_timed: bool | None = None
    mock_duration_minutes: int | None = None
    target_ids: list[str] = []

    raw_desc = (getattr(assignment, "description", None) or "").strip()
    if raw_desc.startswith("[") or raw_desc.startswith("{"):
        try:
            parsed = json.loads(raw_desc)
            blocks = parsed if isinstance(parsed, list) else [parsed]
            for blk in blocks:
                if not isinstance(blk, dict):
                    continue
                btype = str(blk.get("type") or "").lower().strip()
                if btype == "writing_challenge" or blk.get("is_challenge") is True:
                    is_challenge = True
                if btype == "listening_module" or (blk.get("is_lr_module") is True and str(blk.get("lr_skill") or "").lower() == "listening"):
                    lr_module_type = "listening"
                elif btype == "reading_module" or (blk.get("is_lr_module") is True and str(blk.get("lr_skill") or "").lower() == "reading"):
                    lr_module_type = "reading"
                if btype in ("ielts_writing_mock", "ielts_mock") or blk.get("is_writing_mock") is True or blk.get("is_mock") is True:
                    is_mock = True
                    if btype == "ielts_writing_mock" or blk.get("is_writing_mock") is True:
                        is_writing_mock = True
                    if "mock_timed" in blk:
                        mock_timed = bool(blk.get("mock_timed"))
                    if blk.get("mock_duration_minutes") is not None:
                        try:
                            mock_duration_minutes = int(blk.get("mock_duration_minutes"))
                        except Exception:
                            pass
                    tt = str(blk.get("task_type") or "").lower().strip()
                    if tt in ("task1", "task2"):
                        task_type = tt
                    raw_targets = blk.get("target_student_ids") or []
                    if isinstance(raw_targets, list):
                        target_ids = [str(x).strip() for x in raw_targets if str(x).strip()]
        except Exception:
            pass

    title_lower = (getattr(assignment, "title", None) or "").lower()
    orig_name = (getattr(assignment, "file_original_name", None) or "").lower()

    if is_challenge:
        # Strict separation: a Challenge item is never mixed into IELTS Mocks or LR Studio
        is_mock = False
        is_writing_mock = False
        lr_module_type = None
    elif lr_module_type is not None:
        # Strict separation: an explicit Listening/Reading Studio module is not a Mock
        is_mock = False
        is_writing_mock = False
    else:
        if not is_mock and (orig_name.endswith(".html") or orig_name.endswith(".htm")):
            is_mock = True
            is_writing_mock = True

    if is_mock and mock_timed is None:
        mock_timed = True

    if is_writing_mock and not task_type:
        combined = f"{title_lower} {orig_name}"
        task_type = "task2" if ("task 2" in combined or "task_2" in combined or "task2" in combined or "essay" in combined) else "task1"

    return {
        "is_challenge": is_challenge,
        "is_mock": is_mock,
        "lr_module_type": lr_module_type,
        "is_writing_mock": is_writing_mock,
        "mock_task_type": task_type,
        "mock_timed": mock_timed,
        "mock_duration_minutes": mock_duration_minutes,
        "target_student_ids": target_ids,
    }


def _matches_module_scope(assignment: Assignment, scope: str | None) -> bool:
    """
    Strictly enforces module domain isolation across:
    - homework / assignments (standard homework only — excludes challenges, mocks, and listening/reading modules)
    - challenges (Writing Challenges only)
    - mocks (IELTS Mocks only)
    - listening_reading (Listening & Reading Studio modules only)
    """
    if not scope:
        return True
    s = scope.strip().lower()
    if s in ("all", "*"):
        return True
    meta = _extract_mock_meta(assignment)
    if s in ("homework", "assignment", "assignments"):
        return (
            not meta["is_challenge"]
            and not meta["is_mock"]
            and not meta["is_writing_mock"]
            and meta["lr_module_type"] is None
        )
    if s in ("challenge", "challenges", "writing_challenge"):
        return bool(meta["is_challenge"])
    if s in ("mock", "mocks", "ielts_mock"):
        return bool((meta["is_mock"] or meta["is_writing_mock"]) and not meta["is_challenge"] and meta["lr_module_type"] is None)
    if s in ("listening_reading", "lr", "listening_module", "reading_module"):
        return meta["lr_module_type"] in ("listening", "reading")
    return True


def _is_all_groups_assignment(assignment: Assignment) -> bool:
    """Returns True if the assignment was published with all-groups / global scope."""
    raw = (assignment.description or "").strip()
    if not raw or ("all_groups" not in raw and '"scope"' not in raw):
        return False
    try:
        parsed = json.loads(raw)
        blocks = parsed if isinstance(parsed, list) else ([parsed] if isinstance(parsed, dict) else [])
        for blk in blocks:
            if isinstance(blk, dict) and (
                blk.get("all_groups") is True
                or str(blk.get("scope") or "").strip().lower() == "all"
            ):
                return True
    except Exception:
        pass
    return False


def _embed_all_groups_meta_in_description(raw_desc: str) -> str:
    """Appends an all_groups scope marker to the assignment description JSON."""
    marker = {"type": "scope_meta", "all_groups": True, "scope": "all"}
    try:
        parsed = json.loads(raw_desc) if raw_desc else []
        if isinstance(parsed, list):
            if not any(isinstance(b, dict) and b.get("all_groups") is True for b in parsed):
                parsed.append(marker)
            return json.dumps(parsed)
        if isinstance(parsed, dict):
            parsed["all_groups"] = True
            parsed["scope"] = "all"
            return json.dumps(parsed)
    except Exception:
        pass
    return json.dumps([{"type": "text", "content": raw_desc}, marker]) if raw_desc else json.dumps([marker])


def _embed_audio_meta_in_description(
    raw_desc: str,
    audio_path: str | None = None,
    audio_mime: str | None = None,
    external_url: str | None = None,
) -> str:
    """Appends extracted embedded audio metadata into assignment description JSON."""
    meta: dict = {"type": "audio_meta"}
    if audio_path:
        meta["embedded_audio_path"] = audio_path
    if audio_mime:
        meta["embedded_audio_mime"] = audio_mime
    if external_url:
        meta["embedded_audio_url"] = external_url
    try:
        parsed = json.loads(raw_desc) if raw_desc else []
        if isinstance(parsed, list):
            parsed = [b for b in parsed if not (isinstance(b, dict) and b.get("type") == "audio_meta")]
            parsed.append(meta)
            return json.dumps(parsed)
        if isinstance(parsed, dict):
            parsed.update({k: v for k, v in meta.items() if k != "type"})
            return json.dumps(parsed)
    except Exception:
        pass
    return json.dumps([{"type": "text", "content": raw_desc}, meta]) if raw_desc else json.dumps([meta])


def _extract_audio_meta_from_description(raw_desc: str | None) -> dict:
    if not raw_desc or "embedded_audio_" not in raw_desc:
        return {}
    try:
        parsed = json.loads(raw_desc)
        blocks = parsed if isinstance(parsed, list) else ([parsed] if isinstance(parsed, dict) else [])
        for blk in blocks:
            if isinstance(blk, dict) and (
                blk.get("embedded_audio_path") or blk.get("embedded_audio_url")
            ):
                return blk
    except Exception:
        pass
    return {}


def _is_student_allowed_for_assignment(assignment: Assignment, profile: StudentProfile | None) -> bool:
    """
    Strictly enforces group-scoped (and optional per-student) visibility,
    while allowing shared all-groups assignments across every active student group.
    """
    if profile is None:
        return False
    if not _is_all_groups_assignment(assignment) and profile.group_id != assignment.group_id:
        return False
    meta = _extract_mock_meta(assignment)
    target_ids = meta.get("target_student_ids") or []
    if target_ids:
        return str(profile.id) in target_ids or str(profile.user_id) in target_ids
    return True


def _strip_heavy_html_for_list(raw_desc: str | None) -> str:
    """Strips bulky embedded html_content blobs from list responses so list endpoints stay fast and cacheable."""
    if not raw_desc or "html_content" not in raw_desc:
        return raw_desc or ""
    try:
        parsed = json.loads(raw_desc)
        if isinstance(parsed, list):
            cleaned = []
            changed = False
            for blk in parsed:
                if isinstance(blk, dict) and blk.get("html_content"):
                    b2 = {k: v for k, v in blk.items() if k != "html_content"}
                    b2["has_embedded_html"] = True
                    cleaned.append(b2)
                    changed = True
                else:
                    cleaned.append(blk)
            return json.dumps(cleaned) if changed else raw_desc
        if isinstance(parsed, dict) and parsed.get("html_content"):
            b2 = {k: v for k, v in parsed.items() if k != "html_content"}
            b2["has_embedded_html"] = True
            return json.dumps(b2)
    except Exception:
        pass
    return raw_desc


def _assignment_to_out(assignment: Assignment, group_name: str, sub_count: int, vocab_words: list[VocabularyWord] | None = None, parent_notifs_count: int = 0, compact_list: bool = False) -> AssignmentOut:
    vocab_items = [
        VocabWordItem(
            id=w.id,
            english_word=w.english_word,
            translation=w.translation,
            example_sentence=w.example_sentence,
        )
        for w in (vocab_words or [])
    ]

    # Safe inspection of relationships without triggering lazy-load greenlet exceptions
    insp = sa_inspect(assignment)

    raw_images = []
    if insp is not None and "images" in insp.attrs and insp.attrs.images.loaded_value is not NO_VALUE:
        raw_images = assignment.images or []

    images_out = [
        AssignmentImageOut(
            id=img.id,
            file_path=img.file_path,
            original_name=img.file_original_name,
            file_size=img.file_size_bytes,
            order_index=img.order_index,
            created_at=img.created_at,
        )
        for img in raw_images
    ]

    comment_count = 0
    if insp is not None and "comments" in insp.attrs and insp.attrs.comments.loaded_value is not NO_VALUE:
        comment_count = len(assignment.comments or [])

    now_chk = ensure_utc(utcnow())
    assign_unlock = getattr(assignment, "unlock_at", None)
    is_locked_calc = bool(assign_unlock and now_chk < ensure_utc(assign_unlock))
    mock_meta = _extract_mock_meta(assignment)
    video_meta = _extract_explanation_video_meta(assignment.description)
    seq_track, seq_num = _detect_sequence_track(assignment)

    has_embedded_html = bool(_extract_embedded_html(assignment.description))
    resolved_file_url = f"/api/assignments/{assignment.id}/file" if (assignment.file_path or has_embedded_html) else None
    resolved_file_name = assignment.file_original_name or ("ielts_writing_task.html" if has_embedded_html else None)

    return AssignmentOut(
        id=assignment.id,
        group_id=assignment.group_id,
        group_name=group_name,
        title=assignment.title,
        description=_strip_heavy_html_for_list(assignment.description) if compact_list else assignment.description,
        deadline=assignment.deadline,
        is_hard_deadline=bool(getattr(assignment, "is_hard_deadline", False)),
        status=assignment.status.value if hasattr(assignment.status, "value") else str(assignment.status),
        file_url=resolved_file_url,
        file_original_name=resolved_file_name,
        vocab_words=vocab_items,
        images=images_out,
        created_at=assignment.created_at,
        submission_count=sub_count,
        comment_count=comment_count,
        order_index=getattr(assignment, "order_index", 0) or 0,
        cycle_number=getattr(assignment, "cycle_number", 1) or 1,
        prerequisite_id=getattr(assignment, "prerequisite_id", None),
        unlock_at=assign_unlock,
        day_offset=getattr(assignment, "day_offset", None),
        is_locked=is_locked_calc,
        is_challenge=mock_meta["is_challenge"],
        is_mock=mock_meta["is_mock"],
        lr_module_type=mock_meta["lr_module_type"],
        is_writing_mock=mock_meta["is_writing_mock"],
        mock_task_type=mock_meta["mock_task_type"],
        mock_timed=mock_meta["mock_timed"],
        mock_duration_minutes=mock_meta["mock_duration_minutes"],
        target_student_ids=mock_meta["target_student_ids"],
        parent_notification_sent=bool(parent_notifs_count > 0),
        parent_notifications_sent_count=parent_notifs_count,
        has_explanation_video=bool(video_meta),
        explanation_video_name=video_meta["name"] if video_meta else None,
        explanation_video_url=video_meta.get("url") if video_meta else None,
        sequence_track=seq_track,
        sequence_number=seq_num,
    )


@router.get("", response_model=list[AssignmentOut])
@router.get("/", response_model=list[AssignmentOut], include_in_schema=False)
@teacher_assignments_router.get("", response_model=list[AssignmentOut])
@teacher_assignments_router.get("/", response_model=list[AssignmentOut], include_in_schema=False)
async def list_assignments(
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
    group_id: str | None = Query(default=None),
    scope: str | None = Query(default=None),
):
    try:
        valid_group_uuid: uuid.UUID | None = None
        gid_str = group_id if isinstance(group_id, str) else (group_id.default if hasattr(group_id, "default") and isinstance(group_id.default, str) else None)
        if gid_str and gid_str.strip():
            try:
                valid_group_uuid = uuid.UUID(gid_str.strip())
            except (ValueError, TypeError):
                valid_group_uuid = None

        scope_str = scope if isinstance(scope, str) else (scope.default if hasattr(scope, "default") and isinstance(scope.default, str) else None)

        # Primary query: outerjoin Group so assignments without matching group or with null group aren't dropped
        query = (
            select(Assignment, Group.name)
            .options(selectinload(Assignment.images), selectinload(Assignment.comments))
            .outerjoin(Group, Assignment.group_id == Group.id)
        )

        if valid_group_uuid:
            query = query.where(Assignment.group_id == valid_group_uuid)

        query = query.order_by(Assignment.deadline.desc())
        rows = (await db.execute(query)).all()

        if scope_str:
            rows = [(a, gname) for a, gname in rows if _matches_module_scope(a, scope_str)]

        if not rows:
            return []

        asgn_ids = [a.id for a, _ in rows]

        notif_counts: dict[uuid.UUID, int] = {}
        sub_counts: dict[uuid.UUID, int] = {}
        vocab_map: dict[uuid.UUID, list] = {}

        if asgn_ids:
            # Batch fetch notification counts
            nc_res = await db.execute(
                select(ParentHomeworkNotification.assignment_id, func.count(ParentHomeworkNotification.id))
                .where(ParentHomeworkNotification.assignment_id.in_(asgn_ids))
                .group_by(ParentHomeworkNotification.assignment_id)
            )
            notif_counts = dict(nc_res.all())

            # Batch fetch submission counts (eliminates N+1 query overhead)
            sc_res = await db.execute(
                select(Submission.assignment_id, func.count(Submission.id))
                .where(Submission.assignment_id.in_(asgn_ids))
                .group_by(Submission.assignment_id)
            )
            sub_counts = dict(sc_res.all())

            # Batch fetch vocabulary associations
            va_res = await db.execute(
                select(VocabularyAssignment)
                .options(selectinload(VocabularyAssignment.words))
                .where(VocabularyAssignment.assignment_id.in_(asgn_ids))
            )
            for va in va_res.scalars().all():
                vocab_map[va.assignment_id] = va.words or []

        result = [
            _assignment_to_out(
                assignment,
                group_name or (assignment.group.name if getattr(assignment, "group", None) else "General Cohort"),
                sub_counts.get(assignment.id, 0),
                vocab_map.get(assignment.id, []),
                parent_notifs_count=notif_counts.get(assignment.id, 0),
                compact_list=True,
            )
            for assignment, group_name in rows
        ]
        return result
    except Exception as exc:
        logger.exception("Error listing teacher assignments: %s", exc)
        return []

@router.post("", response_model=AssignmentOut, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_teacher)])
@router.post("/", response_model=AssignmentOut, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_teacher)], include_in_schema=False)
async def create_assignment(
    group_id: str | None = Form(default=None),
    scope: str | None = Form(default=None),
    title: str = Form(...),
    description: str = Form(default="[]"),
    deadline: str = Form(...),
    is_hard_deadline: bool = Form(default=False),
    status_val: str = Form(default="published", alias="status"),
    order_index: int = Form(default=0),
    prerequisite_id: str | None = Form(default=None),

    file: UploadFile | None = File(default=None),
    vocab_file: UploadFile | None = File(default=None),
    images: list[UploadFile] | None = File(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Creates an assignment for a single group OR across all active groups when
    group_id is omitted/'all'/'__all__' or scope='all'.
    """
    raw_gid = (group_id or "").strip()
    is_all_groups = (
        (scope or "").strip().lower() == "all"
        or raw_gid.lower() in ("", "all", "__all__", "null", "none")
    )

    target_groups: list[Group] = []
    if is_all_groups:
        first_group = (
            await db.execute(select(Group).where(Group.is_active.is_(True)).order_by(Group.created_at.asc()).limit(1))
        ).scalar_one_or_none()
        if not first_group:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No active groups available to publish to.",
            )
        group_uuid = first_group.id
        group = first_group
        # Create ONE shared/global assignment instead of spawning N duplicate rows per group
        target_groups = [first_group]
    else:
        try:
            group_uuid = uuid.UUID(raw_gid)
        except Exception:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid group_id format: '{group_id}'",
            )
        group = (await db.execute(select(Group).where(Group.id == group_uuid))).scalar_one_or_none()
        if group is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Group not found")
        if not group.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot create assignments for an archived group",
            )
        target_groups = [group]

    clean_title = (title or "").strip()
    if not clean_title:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Assignment title cannot be empty",
        )

    clean_description = (description or "").strip() or "[]"
    if is_all_groups:
        clean_description = _embed_all_groups_meta_in_description(clean_description)

    # Resilient deadline parsing
    parsed_deadline: datetime | None = None
    if isinstance(deadline, datetime):
        parsed_deadline = deadline
    elif isinstance(deadline, str):
        try:
            parsed_deadline = datetime.fromisoformat(deadline.strip().replace("Z", "+00:00"))
        except Exception:
            try:
                from dateutil import parser as dt_parser
                parsed_deadline = dt_parser.parse(deadline.strip())
            except Exception:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid deadline format: '{deadline}'",
                )
    if not parsed_deadline:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Deadline is required",
        )

    # Prerequisite ID parsing (treating empty string, 'null', 'none' as None)
    prereq_uuid: uuid.UUID | None = None
    if prerequisite_id and prerequisite_id.strip().lower() not in ("null", "none", "undefined", ""):
        try:
            prereq_uuid = uuid.UUID(prerequisite_id.strip())
        except Exception:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid prerequisite_id format: '{prerequisite_id}'",
            )
        prereq_exists = (await db.execute(select(Assignment.id).where(Assignment.id == prereq_uuid))).scalar_one_or_none()
        if prereq_exists is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Prerequisite assignment not found",
            )

    valid_images = [img for img in (images or []) if img.filename]
    if len(valid_images) > 10:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Maximum 10 images allowed per assignment",
        )

    # Guard: if a teacher uploaded an .html/.htm/.pdf/audio file into the worksheet images slot,
    # promote it automatically to the primary `file` slot so it never renders as a broken <img>.
    _non_image_exts = (".html", ".htm", ".pdf", ".mp3", ".wav", ".m4a", ".ogg", ".aac", ".webm", ".opus")
    filtered_images = []
    for img in valid_images:
        iname = (img.filename or "").lower()
        ict = (img.content_type or "").lower()
        is_non_image = (
            iname.endswith(_non_image_exts)
            or ict.startswith(("text/html", "audio/", "application/pdf"))
        )
        if is_non_image and (file is None or not file.filename):
            file = img
        elif not is_non_image:
            filtered_images.append(img)
    valid_images = filtered_images

    assign_status = AssignmentStatus.DRAFT if status_val.lower() == "draft" else AssignmentStatus.PUBLISHED

    file_path = None
    file_orig_name = None
    file_content_type = None
    file_size = None

    if file is not None and file.filename:
        file_path, file_orig_name, file_content_type, file_size = await save_assignment_file(file, group_uuid, db=db)
        if file_orig_name and (file_orig_name.lower().endswith(".html") or file_orig_name.lower().endswith(".htm")):
            try:
                saved_disk_path = await resolve_submission_file_async(file_path, db=db, fallback_name=file_orig_name)
                html_text = saved_disk_path.read_text(encoding="utf-8", errors="replace")
                clean_description = _embed_html_in_description(clean_description, html_text, file_orig_name)
                # Extract untouched embedded audio track from .html into a dedicated persistent audio asset
                try:
                    from app.services.practice_test_ai import extract_embedded_audio_from_html
                    from app.utils.files import get_upload_root, save_file_blob

                    audio_bytes, audio_mime, ext_audio_url = extract_embedded_audio_from_html(html_text)
                    if audio_bytes and len(audio_bytes) >= 64:
                        ext_map = {
                            "audio/mpeg": ".mp3",
                            "audio/mp3": ".mp3",
                            "audio/wav": ".wav",
                            "audio/x-wav": ".wav",
                            "audio/ogg": ".ogg",
                            "audio/webm": ".webm",
                            "audio/mp4": ".m4a",
                            "audio/x-m4a": ".m4a",
                            "audio/aac": ".aac",
                        }
                        a_ext = ext_map.get((audio_mime or "").lower(), ".mp3")
                        a_dir = get_upload_root() / "assignments" / str(group_uuid)
                        a_dir.mkdir(parents=True, exist_ok=True)
                        a_filename = f"{uuid.uuid4().hex}_extracted{a_ext}"
                        a_dest = a_dir / a_filename
                        a_dest.write_bytes(audio_bytes)
                        a_rel_path = str(a_dest.relative_to(get_upload_root())).replace("\\", "/")
                        await save_file_blob(
                            db,
                            a_rel_path,
                            audio_bytes,
                            audio_mime or "audio/mpeg",
                            f"extracted_audio{a_ext}",
                        )
                        clean_description = _embed_audio_meta_in_description(
                            clean_description,
                            audio_path=a_rel_path,
                            audio_mime=audio_mime or "audio/mpeg",
                        )
                    elif ext_audio_url:
                        clean_description = _embed_audio_meta_in_description(
                            clean_description,
                            external_url=ext_audio_url,
                        )
                except Exception as a_exc:
                    logger.warning("Embedded HTML audio extraction skipped for assignment: %s", a_exc)
            except Exception as exc:
                logger.warning("Could not embed HTML task content in description: %s", exc)

    # 100% Identical Duplicate / Stale Assignment Guard
    import hashlib

    def _norm_assign_text(t: str | None, d: str | None) -> str:
        t_clean = re.sub(r"\s+", " ", (t or "").strip().lower())
        d_raw = (d or "").strip()
        try:
            parsed_d = json.loads(d_raw) if d_raw else []
            blocks_d = parsed_d if isinstance(parsed_d, list) else [parsed_d]
            parts_d: list[str] = []
            for blk in blocks_d:
                if not isinstance(blk, dict):
                    continue
                if blk.get("type") in ("scope_meta", "audio_meta", "explanation_video"):
                    continue
                for fld in ("content", "passage", "instructions"):
                    v = blk.get(fld)
                    if isinstance(v, str) and v.strip():
                        parts_d.append(re.sub(r"\s+", " ", v.strip().lower()))
                if isinstance(blk.get("questions"), list):
                    for q in blk["questions"]:
                        if isinstance(q, dict):
                            parts_d.append(re.sub(r"\s+", " ", str(q.get("prompt") or q.get("question") or "").strip().lower()))
            d_clean = "|".join(parts_d)
        except Exception:
            d_clean = re.sub(r"\s+", " ", d_raw.lower())
        return f"{t_clean}::{d_clean}"

    new_fp = hashlib.sha256(_norm_assign_text(clean_title, clean_description).encode("utf-8")).hexdigest()
    existing_candidates = (
        await db.execute(
            select(Assignment).where(
                Assignment.group_id == group_uuid,
                Assignment.status == AssignmentStatus.PUBLISHED,
                func.lower(func.trim(Assignment.title)) == clean_title.lower(),
            )
        )
    ).scalars().all()
    for ex in existing_candidates:
        ex_fp = hashlib.sha256(_norm_assign_text(ex.title, ex.description).encode("utf-8")).hexdigest()
        same_file = (ex.file_original_name or "").strip().lower() == (file_orig_name or "").strip().lower()
        if ex_fp == new_fp and same_file:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="O'zingizning vazifangizni tashlang — eski vazifa tashlangan (100% bir xil topshiriq allaqachon mavjud).",
            )

    created_assignments: list[Assignment] = []
    for grp in target_groups:
        a_row = Assignment(
            group_id=grp.id,
            title=clean_title,
            description=clean_description,
            deadline=parsed_deadline,
            is_hard_deadline=is_hard_deadline,
            status=assign_status,
            order_index=order_index,
            cycle_number=getattr(grp, "current_cycle", 1) or 1,
            prerequisite_id=prereq_uuid if grp.id == group_uuid else None,
            file_path=file_path,
            file_original_name=file_orig_name,
            file_content_type=file_content_type,
            file_size_bytes=file_size,
            created_by=current_user.id,
        )
        db.add(a_row)
        created_assignments.append(a_row)
    await db.flush()
    assignment = created_assignments[0]

    # Save images ONCE and attach references to all created assignments
    from app.models.assignment import AssignmentImage
    from app.utils.files import save_assignment_image

    saved_img_metas: list[tuple[str, str, str, int, int]] = []
    for idx, img_file in enumerate(valid_images):
        img_path, img_orig_name, img_content_type, img_size = await save_assignment_image(img_file, assignment.id, db=db)
        saved_img_metas.append((img_path, img_orig_name, img_content_type, img_size, idx))

    for a_row in created_assignments:
        for img_path, img_orig_name, img_content_type, img_size, idx in saved_img_metas:
            assign_img = AssignmentImage(
                assignment_id=a_row.id,
                file_path=img_path,
                file_original_name=img_orig_name,
                file_content_type=img_content_type,
                file_size_bytes=img_size,
                order_index=idx,
            )
            db.add(assign_img)

    vocab_words = []
    if vocab_file is not None and vocab_file.filename:
        content_bytes = await vocab_file.read()
        csv_text = content_bytes.decode("utf-8-sig", errors="replace")
        pairs = parse_vocab_csv(csv_text)

        vocab_assign = VocabularyAssignment(
            teacher_id=current_user.id,
            group_id=group_uuid,
            assignment_id=assignment.id,
            title=f"Vocabulary: {assignment.title}",
            description=f"Vocabulary for assignment: {assignment.title}",
            deadline=parsed_deadline,
            is_active=True,
        )
        db.add(vocab_assign)
        await db.flush()

        for word, translation in pairs:
            vw = VocabularyWord(
                vocabulary_assignment_id=vocab_assign.id,
                english_word=word,
                translation=translation,
            )
            db.add(vw)
            vocab_words.append(vw)

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid assignment reference or duplicate data",
        ) from exc

    reloaded = await _get_assignment_with_relations(db, assignment.id)
    if reloaded is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to load newly created assignment",
        )

    group_name = reloaded.group.name if reloaded.group else group.name

    # ---- Notification ----
    # Send async Telegram notifications without blocking the API response
    # Pre-extract all required data in current active session to avoid closed DB session in background task
    target_group_chat_id = (
        getattr(reloaded.group, "telegram_group_chat_id", None)
        or getattr(group, "telegram_group_chat_id", None)
    )
    assign_title = reloaded.title
    assign_deadline = reloaded.deadline
    assign_id = str(reloaded.id)
    group_id_val = reloaded.group_id

    # Fetch parents of students in the group who have linked Telegram
    stu_res = await db.execute(
        select(StudentProfile)
        .where(
            StudentProfile.group_id == group_id_val,
            StudentProfile.parent_telegram_chat_id.isnot(None),
        )
    )
    students = stu_res.scalars().all()
    parent_notifications = [
        (s.parent_telegram_chat_id, s.full_name)
        for s in students
        if s.parent_telegram_chat_id
    ]

    import asyncio
    from app.services.telegram_bot import (
        notify_parent_assignment,
        notify_group_assignment,
    )

    async def _notify_creation():
        # 1. Debounced Group chat notification
        cleaned_group_chat_id = _clean_telegram_chat_id(target_group_chat_id)
        if cleaned_group_chat_id and cleaned_group_chat_id.startswith("-"):
            try:
                await queue_debounced_group_notification(
                    group_chat_id=cleaned_group_chat_id,
                    group_name=group_name,
                    assignment_id=assign_id,
                    assignment_title=assign_title,
                    deadline=assign_deadline,
                    is_update=False,
                )
            except Exception as ex:
                logger.warning("Failed to queue group assignment notification: %s", ex)

        # 2. Parent notifications (strictly for private PMs, never to group chat IDs)
        seen_parent_chats = set()
        for p_chat_id, stu_name in parent_notifications:
            cleaned_p_chat_id = _clean_telegram_chat_id(p_chat_id)
            if not cleaned_p_chat_id:
                continue
            # If the ID is a group ID (starts with '-') or equals the class group chat ID, skip parent message template
            if cleaned_p_chat_id.startswith("-") or (cleaned_group_chat_id and cleaned_p_chat_id == cleaned_group_chat_id):
                continue
            if cleaned_p_chat_id in seen_parent_chats:
                continue
            seen_parent_chats.add(cleaned_p_chat_id)
            try:
                await notify_parent_assignment(
                    chat_id=cleaned_p_chat_id,
                    student_name=stu_name,
                    assignment_title=assign_title,
                    due_date=assign_deadline,
                    is_update=False,
                    group_name=group_name,
                )
            except Exception as ex:
                logger.warning("Failed to notify parent %s: %s", p_chat_id, ex)

    asyncio.create_task(_notify_creation())
    return _assignment_to_out(reloaded, group_name, 0, vocab_words)


async def _build_student_assignments(
    db: AsyncSession,
    profile: StudentProfile,
    assignments: list[Assignment],
    is_past_view: bool = False,
) -> list[AssignmentForStudent]:
    if not assignments:
        return []

    assign_ids = [a.id for a in assignments]
    assign_map = {a.id: a for a in assignments}

    # Identify any prerequisite IDs that might reside outside the currently loaded assignments (e.g. past cycles or prior assignments)
    explicit_prereq_ids = {
        a.prerequisite_id for a in assignments
        if a.prerequisite_id and a.prerequisite_id != a.id
    }

    # Ensure all published cohort assignments for these cycles are known so N-1 prerequisites are resolved
    cycles_in_view = {getattr(a, "cycle_number", 1) or 1 for a in assignments}
    if profile.group_id:
        cohort_published = (
            await db.execute(
                select(Assignment).where(
                    Assignment.group_id == profile.group_id,
                    Assignment.status == AssignmentStatus.PUBLISHED,
                    Assignment.cycle_number.in_(cycles_in_view),
                )
            )
        ).scalars().all()
    else:
        cohort_published = assignments

    cycle_assignments_map: dict[int, list[Assignment]] = {}
    for ca in cohort_published:
        assign_map[ca.id] = ca
        c_num = getattr(ca, "cycle_number", 1) or 1
        cycle_assignments_map.setdefault(c_num, []).append(ca)

    for c_num, c_list in cycle_assignments_map.items():
        c_list.sort(key=lambda x: (getattr(x, "order_index", 0) or 0, x.deadline, x.created_at))

    missing_prereq_ids = explicit_prereq_ids - set(assign_map.keys())
    if missing_prereq_ids:
        extra_assigns = (
            await db.execute(
                select(Assignment).where(Assignment.id.in_(missing_prereq_ids))
            )
        ).scalars().all()
        for ea in extra_assigns:
            assign_map[ea.id] = ea

    all_query_assign_ids = list(set(assign_map.keys()) | explicit_prereq_ids)

    # Batch 1: Submissions for this student (all relevant assignments)
    subs = (
        await db.execute(
            select(Submission)
            .options(selectinload(Submission.grade))
            .where(
                Submission.assignment_id.in_(all_query_assign_ids),
                Submission.student_id == profile.id,
                Submission.is_archived.is_(False),
            )
            .order_by(Submission.submitted_at.desc(), Submission.id.desc())
        )
    ).scalars().all()

    # Build active submission map and record all submitted assignment IDs
    sub_map = {}
    submitted_assign_ids = set()
    for s in subs:
        target_assign = assign_map.get(s.assignment_id)
        target_cycle = (getattr(target_assign, "cycle_number", 1) or 1) if target_assign else 1
        sub_cycle = getattr(s, "cycle_number", 1) or 1
        if sub_cycle == target_cycle:
            submitted_assign_ids.add(s.assignment_id)
            if s.assignment_id not in sub_map:
                sub_map[s.assignment_id] = s

    # Batch 2: Vocabulary assignments with words
    vocabs = (
        await db.execute(
            select(VocabularyAssignment)
            .options(selectinload(VocabularyAssignment.words))
            .where(VocabularyAssignment.assignment_id.in_(assign_ids))
        )
    ).scalars().all()
    vocab_map = {v.assignment_id: v for v in vocabs}

    # Batch 3: TaskLockOverrides for this student
    from app.models.gamification import TaskLockOverride
    overrides = (
        await db.execute(
            select(TaskLockOverride)
            .where(
                TaskLockOverride.student_id == profile.id,
            )
        )
    ).scalars().all()
    override_map = {o.assignment_id: o for o in overrides}

    result = []
    now = ensure_utc(utcnow())
    for assignment in assignments:
        submission = sub_map.get(assignment.id)
        score = None
        stars = None
        feedback = None
        submission_id = None
        if submission:
            submission_id = submission.id
            if submission.grade:
                score = submission.grade.score
                stars = submission.grade.stars
                feedback = submission.grade.feedback

        vocab_assoc = vocab_map.get(assignment.id)
        vocab_words = vocab_assoc.words if vocab_assoc else []
        vocab_items = [
            VocabWordItem(
                id=w.id,
                english_word=w.english_word,
                translation=w.translation,
                example_sentence=w.example_sentence,
            )
            for w in vocab_words
        ]

        insp = sa_inspect(assignment)
        raw_images = []
        if insp is not None and "images" in insp.attrs and insp.attrs.images.loaded_value is not NO_VALUE:
            raw_images = assignment.images or []

        images_out = [
            AssignmentImageOut(
                id=img.id,
                file_path=img.file_path,
                original_name=img.file_original_name,
                file_size=img.file_size_bytes,
                order_index=img.order_index,
                created_at=img.created_at,
            )
            for img in raw_images
        ]

        # Sequential & prerequisite lock evaluation
        ovr = override_map.get(assignment.id)
        is_ovr_unlocked = bool(ovr and ovr.is_unlocked)
        is_ovr_exempted = bool(ovr and getattr(ovr, "is_exempted", False))

        is_locked = False
        lock_reason = None
        prereq = None
        prereq_id = assignment.prerequisite_id
        if prereq_id == assignment.id:
            prereq_id = None

        if is_ovr_unlocked or is_ovr_exempted:
            is_locked = False
            lock_reason = None
        elif submission is not None:
            # If THIS student has already submitted this task, it can never be locked!
            is_locked = False
            lock_reason = None
        else:
            # Strict per-student explicit prerequisite check (NO implicit N-1 chain locking!)
            assign_cycle = getattr(assignment, "cycle_number", 1) or 1

            if prereq_id and prereq_id != assignment.id:
                prereq = assign_map.get(prereq_id)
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
                # Sequential 1 -> 2 -> 3 progression specifically for numbered Reading & Listening tests
                # (strictly per-student; Test 1 is unlocked initially, Test N unlocks after Test N-1 is submitted)
                seq_track_cur, seq_num_cur = _detect_sequence_track(assignment)
                if seq_track_cur in ("reading", "listening") and seq_num_cur is not None and seq_num_cur > 1:
                    same_track_prev = [
                        cand for cand in assign_map.values()
                        if cand.id != assignment.id
                        and (getattr(cand, "cycle_number", 1) or 1) == assign_cycle
                        and _detect_sequence_track(cand)[0] == seq_track_cur
                        and _detect_sequence_track(cand)[1] is not None
                        and _detect_sequence_track(cand)[1] < seq_num_cur
                    ]
                    if same_track_prev:
                        same_track_prev.sort(key=lambda c: _detect_sequence_track(c)[1] or 0)
                        prev_test = same_track_prev[-1]
                        prev_ovr = override_map.get(prev_test.id)
                        prev_done = (
                            prev_test.id in submitted_assign_ids
                            or (prev_ovr and (prev_ovr.is_unlocked or getattr(prev_ovr, "is_exempted", False)))
                        )
                        if not prev_done:
                            is_locked = True
                            prereq_id = prev_test.id
                            prereq = prev_test
                            lock_reason = f"Locked: Complete '{prev_test.title}' first to unlock"
                        else:
                            is_locked = False
                            lock_reason = None
                    else:
                        is_locked = False
                        lock_reason = None
                else:
                    is_locked = False
                    lock_reason = None

        # Check time-based / curriculum-offset release (respects teacher unlock/exemption override!)
        if not is_locked and submission is None and not is_ovr_unlocked and not is_ovr_exempted:
            assign_unlock_at = getattr(assignment, "unlock_at", None)
            if assign_unlock_at and now < ensure_utc(assign_unlock_at):
                is_locked = True
                unlock_str = ensure_utc(assign_unlock_at).strftime("%b %d, %Y at %H:%M")
                day_lbl = f" (Day {assignment.day_offset})" if getattr(assignment, "day_offset", None) is not None else ""
                lock_reason = f"Locked: Available on {unlock_str}{day_lbl}"
            elif getattr(assignment, "day_offset", None) is not None and getattr(assignment.group, "start_date", None):
                calc_unlock = ensure_utc(assignment.group.start_date) + timedelta(days=assignment.day_offset)
                if now < calc_unlock:
                    is_locked = True
                    unlock_str = calc_unlock.strftime("%b %d, %Y")
                    lock_reason = f"Locked: Day {assignment.day_offset} lesson unlocks on {unlock_str}"

        deadline_utc = ensure_utc(assignment.deadline)
        is_past_dl = deadline_utc < now
        is_overdue = is_past_dl and (submission is None)

        comment_cnt = 0
        if insp is not None and "comments" in insp.attrs and insp.attrs.comments.loaded_value is not NO_VALUE:
            comment_cnt = len(assignment.comments or [])

        # Determine detailed_status & is_late
        is_late = False
        detailed_status = "OVERDUE / PENDING_LATE" if is_past_dl else None
        if is_past_view or is_past_dl:
            if submission is not None:
                sub_time = ensure_utc(submission.submitted_at) if getattr(submission, "submitted_at", None) else now
                is_sub_late = (
                    getattr(submission, "status", None) == SubmissionStatus.LATE
                    or sub_time > deadline_utc
                )
                is_late = is_sub_late
                if is_sub_late:
                    detailed_status = "SUBMITTED_LATE"
                else:
                    detailed_status = "COMPLETED_ON_TIME"
            else:
                is_late = True
                detailed_status = "OVERDUE / PENDING_LATE"
        elif submission is not None:
            sub_time = ensure_utc(submission.submitted_at) if getattr(submission, "submitted_at", None) else now
            is_sub_late = (
                getattr(submission, "status", None) == SubmissionStatus.LATE
                or sub_time > deadline_utc
            )
            is_late = is_sub_late
            if is_sub_late:
                detailed_status = "SUBMITTED_LATE"
            else:
                detailed_status = "COMPLETED_ON_TIME"

        mock_meta = _extract_mock_meta(assignment)
        exp_video = _extract_explanation_video_meta(assignment.description)
        seq_track, seq_num = _detect_sequence_track(assignment)
        has_embedded_html = bool(_extract_embedded_html(assignment.description))
        result.append(
            AssignmentForStudent(
                id=assignment.id,
                title=assignment.title,
                description=_strip_heavy_html_for_list(assignment.description),
                deadline=assignment.deadline,
                is_hard_deadline=bool(getattr(assignment, "is_hard_deadline", False)),
                status=assignment.status.value if hasattr(assignment.status, "value") else str(assignment.status),
                file_url=f"/api/assignments/{assignment.id}/file" if (assignment.file_path or has_embedded_html) else None,
                file_original_name=assignment.file_original_name or ("ielts_writing_task.html" if has_embedded_html else None),
                vocab_words=vocab_items,
                images=images_out,
                is_past_deadline=is_past_dl,
                is_overdue=is_overdue,
                is_late=is_late,
                submission_status=submission.status.value if submission else None,
                score=score,
                stars=stars,
                feedback=feedback,
                submission_id=submission_id,
                order_index=getattr(assignment, "order_index", 0) or 0,
                prerequisite_id=prereq_id,
                prerequisite_title=prereq.title if (prereq_id and prereq) else None,
                unlock_at=getattr(assignment, "unlock_at", None),
                day_offset=getattr(assignment, "day_offset", None),
                is_locked=is_locked,
                is_challenge=mock_meta["is_challenge"],
                is_mock=mock_meta["is_mock"],
                lr_module_type=mock_meta["lr_module_type"],
                is_writing_mock=mock_meta["is_writing_mock"],
                mock_task_type=mock_meta["mock_task_type"],
                mock_timed=mock_meta["mock_timed"],
                mock_duration_minutes=mock_meta["mock_duration_minutes"],
                target_student_ids=mock_meta["target_student_ids"],
                has_explanation_video=bool(exp_video),
                explanation_video_name=exp_video["name"] if exp_video else None,
                explanation_video_url=(exp_video.get("url") if (exp_video and submission is not None) else None),
                explanation_video_unlocked=bool(exp_video and submission is not None),
                sequence_track=seq_track,
                sequence_number=seq_num,
                lock_reason=lock_reason,
                is_exempted=is_ovr_exempted,
                unlocked_by_teacher=is_ovr_unlocked,
                comment_count=comment_cnt,
                detailed_status=detailed_status,
                group_id=assignment.group_id,
                group_name=assignment.group.name if getattr(assignment, "group", None) else None,
                created_at=assignment.created_at,
                # Keep duplicate flags silent for students (visible only to teachers)
                is_suspicious=False,
                similarity_score=None,
                flag_reason=None,
            )
        )
    return result


@router.get("/mine", response_model=list[AssignmentForStudent])
async def list_my_assignments(
    profile: StudentProfile = Depends(get_current_student_profile),
    db: AsyncSession = Depends(get_db),
    scope: str | None = Query(default=None),
):
    await enforce_student_payment(db, profile.id, action_desc="access active coursework")
    """
    Student-only: returns ACTIVE assignments for the student's own group.
    Supports optional module `scope` filtering ('homework', 'challenges', 'mocks', 'listening_reading').
    """
    if profile.group_id is None:
        return []

    try:
        from app.services.gamification_service import check_and_apply_overdue_penalties
        await check_and_apply_overdue_penalties(db, profile.id)
    except Exception as e:
        logger.warning(f"Error applying overdue penalties in list_my_assignments: {e}")

    try:
        scope_str = scope if isinstance(scope, str) else (scope.default if hasattr(scope, "default") and isinstance(scope.default, str) else None)
        now = ensure_utc(utcnow())
        assignments = (
            await db.execute(
                select(Assignment)
                .options(selectinload(Assignment.images), selectinload(Assignment.comments))
                .where(
                    or_(
                        Assignment.group_id == profile.group_id,
                        Assignment.description.ilike('%"all_groups": true%'),
                        Assignment.description.ilike('%"all_groups":true%'),
                        Assignment.description.ilike('%"scope": "all"%'),
                        Assignment.description.ilike('%"scope":"all"%'),
                    ),
                    Assignment.status == AssignmentStatus.PUBLISHED,
                    Assignment.deadline >= now,
                )
                .order_by(Assignment.deadline.asc())
            )
        ).scalars().all()

        assignments = [
            a for a in assignments
            if _is_student_allowed_for_assignment(a, profile) and _matches_module_scope(a, scope_str)
        ]

        return await _build_student_assignments(db, profile, assignments, is_past_view=False)
    except Exception as e:
        logger.exception("Error in list_my_assignments for student %s: %s", profile.id, e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to load assignments: {str(e)}",
        )


@router.get("/past-deadlines", response_model=list[AssignmentForStudent])
async def list_past_deadline_assignments(
    profile: StudentProfile = Depends(get_current_student_profile),
    db: AsyncSession = Depends(get_db),
    scope: str | None = Query(default=None),
):
    await enforce_student_payment(db, profile.id, action_desc="access past coursework")
    """
    Student-only: returns assignments belonging to the student's cohort where:
    now_utc() > assignment.deadline.
    Supports optional module `scope` filtering ('homework', 'challenges', 'mocks', 'listening_reading').
    """
    if profile.group_id is None:
        return []

    try:
        from app.services.gamification_service import check_and_apply_overdue_penalties
        await check_and_apply_overdue_penalties(db, profile.id)
    except Exception as e:
        logger.warning(f"Error applying overdue penalties in list_past_deadline_assignments: {e}")

    try:
        scope_str = scope if isinstance(scope, str) else (scope.default if hasattr(scope, "default") and isinstance(scope.default, str) else None)
        now = ensure_utc(utcnow())
        assignments = (
            await db.execute(
                select(Assignment)
                .options(selectinload(Assignment.images), selectinload(Assignment.comments))
                .where(
                    or_(
                        Assignment.group_id == profile.group_id,
                        Assignment.description.ilike('%"all_groups": true%'),
                        Assignment.description.ilike('%"all_groups":true%'),
                        Assignment.description.ilike('%"scope": "all"%'),
                        Assignment.description.ilike('%"scope":"all"%'),
                    ),
                    Assignment.status == AssignmentStatus.PUBLISHED,
                    Assignment.deadline < now,
                )
                .order_by(Assignment.deadline.desc())
            )
        ).scalars().all()

        assignments = [
            a for a in assignments
            if _is_student_allowed_for_assignment(a, profile) and _matches_module_scope(a, scope_str)
        ]

        return await _build_student_assignments(db, profile, assignments, is_past_view=True)
    except Exception as e:
        logger.exception("Error in list_past_deadline_assignments for student %s: %s", profile.id, e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to load past deadline assignments: {str(e)}",
        )


@router.get("/{assignment_id}", response_model=AssignmentForStudent | AssignmentOut)
@router.get("/student/{assignment_id}", response_model=AssignmentForStudent)
@router.get("/{assignment_id}/student", response_model=AssignmentForStudent)
async def get_assignment(
    assignment_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns assignment details.
    For students: returns AssignmentForStudent with complete submission, grade, and lock status.
    Critically, allows past-deadline assignments without 404/403 errors so students can catch up.
    For teachers/admins: returns AssignmentOut.
    """
    assignment = await _get_assignment_with_relations(db, assignment_id)

    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    # Security check & student-specific representation
    if current_user.role == UserRole.STUDENT:
        student_profile = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        if not _is_student_allowed_for_assignment(assignment, student_profile):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to this assignment")
        await enforce_student_payment(db, student_profile.id, action_desc="access this coursework assignment")
        if assignment.status != AssignmentStatus.PUBLISHED:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

        now = ensure_utc(utcnow())
        deadline_utc = ensure_utc(assignment.deadline)
        is_past = deadline_utc < now
        student_items = await _build_student_assignments(db, student_profile, [assignment], is_past_view=is_past)
        if not student_items:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")
        return student_items[0]

    # Teacher / Admin response
    sub_count = (
        await db.execute(select(func.count()).select_from(Submission).where(Submission.assignment_id == assignment.id))
    ).scalar_one()

    vocab_words = []
    vocab_assoc = (
        await db.execute(
            select(VocabularyAssignment)
            .options(selectinload(VocabularyAssignment.words))
            .where(VocabularyAssignment.assignment_id == assignment.id)
        )
    ).scalar_one_or_none()
    if vocab_assoc:
        vocab_words = vocab_assoc.words

    group_name = assignment.group.name if assignment.group else (
        (await db.execute(select(Group.name).where(Group.id == assignment.group_id))).scalar_one_or_none() or ""
    )
    p_count = (
        await db.execute(
            select(func.count()).select_from(ParentHomeworkNotification).where(ParentHomeworkNotification.assignment_id == assignment.id)
        )
    ).scalar_one()
    return _assignment_to_out(assignment, group_name, sub_count, vocab_words, parent_notifs_count=p_count)


async def get_assignment_for_student(
    assignment_id: uuid.UUID,
    current_user: User,
    db: AsyncSession,
) -> AssignmentForStudent:
    """Helper satisfying the specification to retrieve an assignment specifically for a student."""
    return await get_assignment(assignment_id, current_user, db)


def _build_content_disposition(disposition: str, filename: str) -> str:
    """Builds a strictly Latin-1-safe RFC 5987 Content-Disposition header (never raises UnicodeEncodeError)."""
    from urllib.parse import quote

    clean = (filename or "file").replace("\r", "").replace("\n", "").replace('"', "'")
    ascii_fallback = clean.encode("ascii", "ignore").decode("ascii").strip()
    if not ascii_fallback or ascii_fallback.startswith("."):
        ext = Path(clean).suffix.encode("ascii", "ignore").decode("ascii") or ".html"
        ascii_fallback = f"task_file{ext}"
    utf8_encoded = quote(clean, safe="")
    return f'{disposition}; filename="{ascii_fallback}"; filename*=UTF-8\'\'{utf8_encoded}'


@router.get("/{assignment_id}/file")
@router.get("/{assignment_id}/file/", include_in_schema=False)
@teacher_assignments_router.get("/{assignment_id}/file", include_in_schema=False)
async def download_assignment_file(
    assignment_id: uuid.UUID,
    redirect: bool = Query(False, description="Optional flag for streaming compatibility"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Streams teacher attached homework file back to authenticated teacher or
    authorized student in that assignment's group.
    For HTML tasks (.html/.htm), serves inline text/html; charset=utf-8 from
    disk/cloud storage OR directly from permanently embedded PostgreSQL html_content.
    """
    assignment = (await db.execute(select(Assignment).where(Assignment.id == assignment_id))).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    if current_user.role == UserRole.STUDENT:
        student_profile = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        if not _is_student_allowed_for_assignment(assignment, student_profile):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
        status_str = (
            assignment.status.value if hasattr(assignment.status, "value") else str(assignment.status)
        ).lower()
        if status_str != "published":
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found")

    embedded_html = _extract_embedded_html(assignment.description)
    orig_name_lower = (assignment.file_original_name or "").lower()
    is_html_file = (
        orig_name_lower.endswith(".html")
        or orig_name_lower.endswith(".htm")
        or (assignment.file_content_type or "").lower().startswith("text/html")
        or bool(embedded_html)
    )

    if is_html_file:
        safe_filename = assignment.file_original_name or "ielts_writing_task.html"
        html_headers = {
            "Content-Disposition": _build_content_disposition("inline", safe_filename),
            "Cache-Control": "private, max-age=300",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "*",
        }
        # 1. Try local disk / cloud storage / DB FileBlob first if file_path is set
        if assignment.file_path:
            try:
                path = await resolve_submission_file_async(
                    assignment.file_path,
                    db=db,
                    fallback_name=safe_filename,
                )
                raw_text = path.read_text(encoding="utf-8", errors="replace")
                if raw_text.strip() and "English Life LMS Attachment" not in raw_text[:120]:
                    return Response(
                        content=raw_text,
                        media_type="text/html; charset=utf-8",
                        headers=html_headers,
                    )
            except Exception as exc:
                logger.info("HTML disk/B2 lookup missed for assignment %s (%s); checking DB html_content.", assignment_id, exc)

        # 2. Serve permanently embedded HTML content stored in PostgreSQL
        if embedded_html:
            return Response(
                content=embedded_html,
                media_type="text/html; charset=utf-8",
                headers=html_headers,
            )

        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="HTML task file is missing from storage. Please ask your teacher to re-upload the HTML file.",
        )

    if not assignment.file_path:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found")

    path = await resolve_submission_file_async(assignment.file_path, db=db, fallback_name=assignment.file_original_name)
    from app.api.routes.submissions import _sniff_image_mime_from_path
    media_type = _sniff_image_mime_from_path(path, assignment.file_content_type or "application/octet-stream")
    is_previewable = (
        media_type.startswith("image/")
        or media_type.startswith("audio/")
        or media_type.startswith("video/")
        or media_type == "application/pdf"
    )
    return FileResponse(
        path=path,
        media_type=media_type,
        filename=assignment.file_original_name or "assignment_file",
        content_disposition_type="inline" if is_previewable else "attachment",
        headers={
            "Accept-Ranges": "bytes",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "*",
        },
    )


@router.get("/{assignment_id}/audio")
@router.get("/{assignment_id}/audio/", include_in_schema=False)
async def stream_assignment_extracted_audio(
    assignment_id: uuid.UUID,
    redirect: bool = Query(False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Streams the extracted embedded audio track for an assignment (from B2/local disk,
    or extracted on-the-fly from an attached .html file if not yet materialized).
    """
    assignment = (
        await db.execute(
            select(Assignment)
            .options(selectinload(Assignment.images))
            .where(Assignment.id == assignment_id)
        )
    ).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    if current_user.role == UserRole.STUDENT:
        student_profile = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        if not _is_student_allowed_for_assignment(assignment, student_profile):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    audio_meta = _extract_audio_meta_from_description(assignment.description)
    audio_path = audio_meta.get("embedded_audio_path")
    audio_mime = audio_meta.get("embedded_audio_mime") or "audio/mpeg"

    if audio_path:
        path = await resolve_submission_file_async(audio_path, db=db, fallback_name="listening_audio.mp3")
        return FileResponse(
            path=path,
            media_type=audio_mime,
            filename="listening_audio.mp3",
            content_disposition_type="inline",
            headers={
                "Accept-Ranges": "bytes",
                "Cross-Origin-Resource-Policy": "cross-origin",
                "Access-Control-Allow-Origin": "*",
            },
        )

    # Fallback: extract untouched audio bytes directly from attached .html (file_path or legacy assignment_images)
    html_candidates: list[tuple[str, str | None]] = []
    if assignment.file_path and (assignment.file_original_name or "").lower().endswith((".html", ".htm")):
        html_candidates.append((assignment.file_path, assignment.file_original_name))
    for im in assignment.images or []:
        if im.file_path and (im.file_original_name or "").lower().endswith((".html", ".htm")):
            html_candidates.append((im.file_path, im.file_original_name))

    from app.services.practice_test_ai import extract_embedded_audio_from_html
    for rel_p, orig_n in html_candidates:
        try:
            p = await resolve_submission_file_async(rel_p, db=db, fallback_name=orig_n)
            raw_html = p.read_text(encoding="utf-8", errors="replace")
            a_bytes, a_mime, _ext_url = extract_embedded_audio_from_html(raw_html)
            if a_bytes and len(a_bytes) >= 64:
                return Response(
                    content=a_bytes,
                    media_type=a_mime or "audio/mpeg",
                    headers={
                        "Accept-Ranges": "bytes",
                        "Cross-Origin-Resource-Policy": "cross-origin",
                        "Access-Control-Allow-Origin": "*",
                    },
                )
        except Exception:
            continue

    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="No embedded listening audio track found for this assignment.",
    )


@router.post("/{assignment_id}/explanation-video", response_model=AssignmentOut, dependencies=[Depends(require_teacher)])
@teacher_assignments_router.post("/{assignment_id}/explanation-video", response_model=AssignmentOut, dependencies=[Depends(require_teacher)], include_in_schema=False)
async def upload_assignment_explanation_video(
    assignment_id: uuid.UUID,
    video: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Teacher-only: compresses and uploads an explanation video to Backblaze B2 storage.
    Stored privately and streamed ONLY after student submission via GET /{assignment_id}/explanation-video.
    """
    from app.utils.files import save_explanation_video

    assignment = await _get_assignment_with_relations(db, assignment_id)
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    rel_path, orig_name, content_type, _size = await save_explanation_video(video, assignment.group_id, db=db)
    assignment.description = _embed_explanation_video_in_description(
        assignment.description,
        rel_path,
        orig_name,
        content_type,
    )
    await db.commit()
    assignment = await _get_assignment_with_relations(db, assignment_id)
    sub_count = (
        await db.execute(select(func.count()).select_from(Submission).where(Submission.assignment_id == assignment.id))
    ).scalar_one()
    group_name = assignment.group.name if assignment.group else ""
    return _assignment_to_out(assignment, group_name, sub_count, [])


@router.post("/{assignment_id}/explanation-video-link", response_model=AssignmentOut, dependencies=[Depends(require_teacher)])
@teacher_assignments_router.post("/{assignment_id}/explanation-video-link", response_model=AssignmentOut, dependencies=[Depends(require_teacher)], include_in_schema=False)
async def set_assignment_explanation_video_link(
    assignment_id: uuid.UUID,
    url: str = Form(...),
    name: str | None = Form(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Teacher-only: attaches an external explanation video link (YouTube, Vimeo, Loom, etc.)
    which remains hidden from students until AFTER they submit the assignment.
    """
    clean_url = (url or "").strip()
    if not (clean_url.startswith("http://") or clean_url.startswith("https://")):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Please enter a valid http(s) video URL.")

    assignment = await _get_assignment_with_relations(db, assignment_id)
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    raw_desc = (assignment.description or "").strip()
    blocks: list[dict] = []
    if raw_desc.startswith("["):
        try:
            parsed = json.loads(raw_desc)
            if isinstance(parsed, list):
                blocks = [b for b in parsed if isinstance(b, dict)]
        except Exception:
            blocks = []
    elif raw_desc.startswith("{"):
        try:
            parsed = json.loads(raw_desc)
            if isinstance(parsed, dict):
                blocks = [parsed]
        except Exception:
            blocks = []
    elif raw_desc:
        blocks = [{"type": "reading", "content": raw_desc}]

    updated = False
    label = (name or "").strip() or "Explanation Video"
    for blk in blocks:
        if blk.get("type") == "explanation_video" or blk.get("explanation_video_path") or blk.get("explanation_video_url"):
            blk["type"] = "explanation_video"
            blk["explanation_video_url"] = clean_url
            blk["explanation_video_name"] = label
            blk.pop("explanation_video_path", None)
            updated = True
            break
    if not updated:
        blocks.append({
            "type": "explanation_video",
            "explanation_video_url": clean_url,
            "explanation_video_name": label,
        })

    assignment.description = json.dumps(blocks)
    await db.commit()
    assignment = await _get_assignment_with_relations(db, assignment_id)
    sub_count = (
        await db.execute(select(func.count()).select_from(Submission).where(Submission.assignment_id == assignment.id))
    ).scalar_one()
    group_name = assignment.group.name if assignment.group else ""
    return _assignment_to_out(assignment, group_name, sub_count, [])


@router.get("/{assignment_id}/explanation-video")
@teacher_assignments_router.get("/{assignment_id}/explanation-video", include_in_schema=False)
async def stream_assignment_explanation_video(
    assignment_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Authenticated & Gated Explanation Video Streaming:
    - Teachers/Admins can always preview.
    - Students MUST belong to the assignment's group AND have submitted the assignment first
      (403 Forbidden before submission — zero early answer leaks, zero raw public URLs).
    """
    assignment = (await db.execute(select(Assignment).where(Assignment.id == assignment_id))).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    exp_video = _extract_explanation_video_meta(assignment.description)
    if not exp_video:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No explanation video uploaded for this assignment")

    if current_user.role == UserRole.STUDENT:
        student_profile = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        if not _is_student_allowed_for_assignment(assignment, student_profile):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

        has_sub = (
            await db.execute(
                select(Submission.id).where(
                    Submission.assignment_id == assignment.id,
                    Submission.student_id == student_profile.id,
                    Submission.is_archived.is_(False),
                ).limit(1)
            )
        ).scalar_one_or_none()
        if has_sub is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Submit your assignment first to unlock the teacher explanation video.",
            )

    path = await resolve_submission_file_async(
        exp_video["path"],
        db=db,
        fallback_name=exp_video["name"],
    )
    return FileResponse(
        path=path,
        media_type=exp_video["content_type"] or "video/mp4",
        filename=exp_video["name"] or "explanation.mp4",
        content_disposition_type="inline",
    )


@router.put("/{assignment_id}", response_model=AssignmentOut, dependencies=[Depends(require_teacher)])
@router.put("/{assignment_id}/", response_model=AssignmentOut, dependencies=[Depends(require_teacher)], include_in_schema=False)
@teacher_assignments_router.put("/{assignment_id}", response_model=AssignmentOut, dependencies=[Depends(require_teacher)])
@teacher_assignments_router.put("/{assignment_id}/", response_model=AssignmentOut, dependencies=[Depends(require_teacher)], include_in_schema=False)
async def edit_assignment_in_place(
    assignment_id: uuid.UUID,
    title: str = Form(...),
    description: str = Form(default="[]"),
    deadline: str = Form(...),
    is_hard_deadline: bool | None = Form(default=None),
    status_val: str = Form(default="published", alias="status"),
    order_index: int = Form(default=0),
    prerequisite_id: str | None = Form(default=None),
    file: UploadFile | None = File(default=None),
    vocab_file: UploadFile | None = File(default=None),
    images: list[UploadFile] | None = File(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Full in-place assignment editing. Preserves exact assignment ID and all linked
    submissions, grades, corrections, stars, comments.
    """
    clean_title = (title or "").strip()
    if not clean_title:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Assignment title cannot be empty",
        )

    clean_description = (description or "").strip() or "[]"

    # Resilient deadline parsing
    parsed_deadline: datetime | None = None
    if isinstance(deadline, datetime):
        parsed_deadline = deadline
    elif isinstance(deadline, str):
        try:
            parsed_deadline = datetime.fromisoformat(deadline.strip().replace("Z", "+00:00"))
        except Exception:
            try:
                from dateutil import parser as dt_parser
                parsed_deadline = dt_parser.parse(deadline.strip())
            except Exception:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid deadline format: '{deadline}'",
                )
    if not parsed_deadline:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Deadline is required",
        )

    # Prerequisite ID parsing (treating empty string, 'null', 'none' as None)
    prereq_uuid: uuid.UUID | None = None
    if prerequisite_id and prerequisite_id.strip().lower() not in ("null", "none", "undefined", ""):
        try:
            prereq_uuid = uuid.UUID(prerequisite_id.strip())
        except Exception:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid prerequisite_id format: '{prerequisite_id}'",
            )
        if prereq_uuid == assignment_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Assignment cannot be its own prerequisite",
            )
        prereq_exists = (await db.execute(select(Assignment.id).where(Assignment.id == prereq_uuid))).scalar_one_or_none()
        if prereq_exists is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Prerequisite assignment not found",
            )

    assignment = (
        await db.execute(
            select(Assignment)
            .options(selectinload(Assignment.images), selectinload(Assignment.comments))
            .where(Assignment.id == assignment_id)
        )
    ).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    assign_status = AssignmentStatus.DRAFT if status_val.lower() == "draft" else (
        AssignmentStatus.ARCHIVED if status_val.lower() == "archived" else AssignmentStatus.PUBLISHED
    )

    now = utcnow()
    new_dl_utc = as_utc(parsed_deadline)
    old_dl_utc = as_utc(assignment.deadline)

    # Detect cycle rollover:
    # If the new deadline is in the future compared to now AND
    # (either the previous deadline was in the past OR the deadline changed forward to a new date)
    if new_dl_utc > now and (old_dl_utc <= now or new_dl_utc > old_dl_utc):
        old_cycle = getattr(assignment, "cycle_number", 1) or 1
        new_cycle = old_cycle + 1
        assignment.cycle_number = new_cycle

        # Also update group's current_cycle if group is behind
        grp = (await db.execute(select(Group).where(Group.id == assignment.group_id))).scalar_one_or_none()
        if grp and (getattr(grp, "current_cycle", 1) or 1) < new_cycle:
            grp.current_cycle = new_cycle

        # Mark previous cycle submissions as archived, preserving 100% of their historical data
        await db.execute(
            update(Submission)
            .where(
                Submission.assignment_id == assignment.id,
                Submission.cycle_number < new_cycle,
            )
            .values(is_archived=True)
        )

    # Mark prior submissions for this updated assignment as archived,
    # requiring students to submit fresh work while preserving 100% of historical stars and feedback logs.
    await db.execute(
        update(Submission)
        .where(Submission.assignment_id == assignment.id)
        .values(is_archived=True)
    )

    was_all_groups = _is_all_groups_assignment(assignment)
    prev_audio_meta = _extract_audio_meta_from_description(assignment.description)

    assignment.updated_at = now
    assignment.title = clean_title
    assignment.description = clean_description
    if was_all_groups and not _is_all_groups_assignment(assignment):
        assignment.description = _embed_all_groups_meta_in_description(assignment.description)
    if prev_audio_meta and not _extract_audio_meta_from_description(assignment.description):
        assignment.description = _embed_audio_meta_in_description(
            assignment.description,
            audio_path=prev_audio_meta.get("embedded_audio_path"),
            audio_mime=prev_audio_meta.get("embedded_audio_mime"),
            external_url=prev_audio_meta.get("embedded_audio_url"),
        )
    assignment.deadline = parsed_deadline
    if is_hard_deadline is not None:
        assignment.is_hard_deadline = is_hard_deadline
    assignment.status = assign_status
    assignment.order_index = order_index
    assignment.prerequisite_id = prereq_uuid

    # Auto-promote non-image files (.html/.htm/.pdf/audio) if accidentally sent in `images`
    valid_images = [img for img in (images or []) if img.filename]
    _non_image_exts = (".html", ".htm", ".pdf", ".mp3", ".wav", ".m4a", ".ogg", ".aac", ".webm", ".opus")
    filtered_edit_images = []
    for img in valid_images:
        iname = (img.filename or "").lower()
        ict = (img.content_type or "").lower()
        is_non_image = (
            iname.endswith(_non_image_exts)
            or ict.startswith(("text/html", "audio/", "application/pdf"))
        )
        if is_non_image and (file is None or not file.filename):
            file = img
        elif not is_non_image:
            filtered_edit_images.append(img)
    valid_images = filtered_edit_images

    # Handle file replacement if a new one is uploaded
    if file is not None and file.filename:
        file_path, file_orig_name, file_content_type, file_size = await save_assignment_file(file, assignment.group_id, db=db)
        assignment.file_path = file_path
        assignment.file_original_name = file_orig_name
        assignment.file_content_type = file_content_type
        assignment.file_size_bytes = file_size
        if file_orig_name and (file_orig_name.lower().endswith(".html") or file_orig_name.lower().endswith(".htm")):
            try:
                saved_disk_path = await resolve_submission_file_async(file_path, db=db, fallback_name=file_orig_name)
                html_text = saved_disk_path.read_text(encoding="utf-8", errors="replace")
                assignment.description = _embed_html_in_description(assignment.description, html_text, file_orig_name)
                try:
                    from app.services.practice_test_ai import extract_embedded_audio_from_html
                    from app.utils.files import get_upload_root, save_file_blob

                    audio_bytes, audio_mime, ext_audio_url = extract_embedded_audio_from_html(html_text)
                    if audio_bytes and len(audio_bytes) >= 64:
                        ext_map = {
                            "audio/mpeg": ".mp3",
                            "audio/mp3": ".mp3",
                            "audio/wav": ".wav",
                            "audio/x-wav": ".wav",
                            "audio/ogg": ".ogg",
                            "audio/webm": ".webm",
                            "audio/mp4": ".m4a",
                            "audio/x-m4a": ".m4a",
                            "audio/aac": ".aac",
                        }
                        a_ext = ext_map.get((audio_mime or "").lower(), ".mp3")
                        a_dir = get_upload_root() / "assignments" / str(assignment.group_id)
                        a_dir.mkdir(parents=True, exist_ok=True)
                        a_dest = a_dir / f"{uuid.uuid4().hex}_extracted{a_ext}"
                        a_dest.write_bytes(audio_bytes)
                        a_rel_path = str(a_dest.relative_to(get_upload_root())).replace("\\", "/")
                        await save_file_blob(
                            db,
                            a_rel_path,
                            audio_bytes,
                            audio_mime or "audio/mpeg",
                            f"extracted_audio{a_ext}",
                        )
                        assignment.description = _embed_audio_meta_in_description(
                            assignment.description,
                            audio_path=a_rel_path,
                            audio_mime=audio_mime or "audio/mpeg",
                        )
                    elif ext_audio_url:
                        assignment.description = _embed_audio_meta_in_description(
                            assignment.description,
                            external_url=ext_audio_url,
                        )
                except Exception as a_exc:
                    logger.warning("Embedded HTML audio extraction skipped on edit: %s", a_exc)
            except Exception as exc:
                logger.warning("Could not embed updated HTML task content in description: %s", exc)

    # Handle additional images if provided
    if valid_images:
        from app.models.assignment import AssignmentImage
        from app.utils.files import save_assignment_image

        current_count = len(assignment.images or [])
        if current_count + len(valid_images) > 10:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Maximum 10 images allowed per assignment. Currently has {current_count}.",
            )

        for idx, img_file in enumerate(valid_images):
            img_path, img_orig_name, img_content_type, img_size = await save_assignment_image(img_file, assignment.id, db=db)
            assign_img = AssignmentImage(
                assignment_id=assignment.id,
                file_path=img_path,
                file_original_name=img_orig_name,
                file_content_type=img_content_type,
                file_size_bytes=img_size,
                order_index=current_count + idx,
            )
            db.add(assign_img)

    # Handle vocab replacement/append
    vocab_words = []
    if vocab_file is not None and vocab_file.filename:
        content_bytes = await vocab_file.read()
        csv_text = content_bytes.decode("utf-8-sig", errors="replace")
        pairs = parse_vocab_csv(csv_text)

        vocab_assign = (
            await db.execute(
                select(VocabularyAssignment)
                .options(selectinload(VocabularyAssignment.words))
                .where(VocabularyAssignment.assignment_id == assignment.id)
            )
        ).scalar_one_or_none()

        if not vocab_assign:
            vocab_assign = VocabularyAssignment(
                teacher_id=current_user.id,
                group_id=assignment.group_id,
                assignment_id=assignment.id,
                title=f"Vocabulary: {assignment.title}",
                description=f"Vocabulary for assignment: {assignment.title}",
                deadline=parsed_deadline,
                is_active=True,
            )
            db.add(vocab_assign)
            await db.flush()

        for word, translation in pairs:
            vw = VocabularyWord(
                vocabulary_assignment_id=vocab_assign.id,
                english_word=word,
                translation=translation,
            )
            db.add(vw)
            vocab_words.append(vw)
    else:
        vocab_assoc = (
            await db.execute(
                select(VocabularyAssignment)
                .options(selectinload(VocabularyAssignment.words))
                .where(VocabularyAssignment.assignment_id == assignment.id)
            )
        ).scalar_one_or_none()
        if vocab_assoc:
            vocab_words = vocab_assoc.words

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid assignment reference or database constraint violation",
        ) from exc

    reloaded = await _get_assignment_with_relations(db, assignment.id)
    if reloaded is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to load updated assignment",
        )

    sub_count = (
        await db.execute(select(func.count()).select_from(Submission).where(Submission.assignment_id == assignment.id))
    ).scalar_one()

    group_name = reloaded.group.name if reloaded.group else (
        (await db.execute(select(Group.name).where(Group.id == assignment.group_id))).scalar_one_or_none() or ""
    )

    target_group_chat_id = getattr(reloaded.group, "telegram_group_chat_id", None)
    cleaned_group_chat_id = _clean_telegram_chat_id(target_group_chat_id)
    if cleaned_group_chat_id and cleaned_group_chat_id.startswith("-") and reloaded.status == AssignmentStatus.PUBLISHED:
        asyncio.create_task(
            queue_debounced_group_notification(
                group_chat_id=cleaned_group_chat_id,
                group_name=group_name,
                assignment_id=str(reloaded.id),
                assignment_title=reloaded.title,
                deadline=reloaded.deadline,
                is_update=True,
            )
        )

    return _assignment_to_out(reloaded, group_name, sub_count, vocab_words)


@router.patch("/{assignment_id}", response_model=AssignmentOut, dependencies=[Depends(require_teacher)])
@router.patch("/{assignment_id}/", response_model=AssignmentOut, dependencies=[Depends(require_teacher)], include_in_schema=False)
@teacher_assignments_router.patch("/{assignment_id}", response_model=AssignmentOut, dependencies=[Depends(require_teacher)])
@teacher_assignments_router.patch("/{assignment_id}/", response_model=AssignmentOut, dependencies=[Depends(require_teacher)], include_in_schema=False)
async def update_assignment(
    assignment_id: uuid.UUID,
    body: AssignmentUpdate,
    db: AsyncSession = Depends(get_db),
):
    assignment = (await db.execute(select(Assignment).where(Assignment.id == assignment_id))).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    update_data = body.model_dump(exclude_unset=True)
    if "group_id" in update_data and update_data["group_id"] is not None:
        grp_exists = (await db.execute(select(Group.id).where(Group.id == update_data["group_id"]))).scalar_one_or_none()
        if grp_exists is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found")
    if "prerequisite_id" in update_data and update_data["prerequisite_id"] is not None:
        if update_data["prerequisite_id"] == assignment_id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Assignment cannot be its own prerequisite")
        prereq_exists = (await db.execute(select(Assignment.id).where(Assignment.id == update_data["prerequisite_id"]))).scalar_one_or_none()
        if prereq_exists is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prerequisite assignment not found")

    if "status" in update_data and update_data["status"] is not None:
        val = update_data["status"]
        if str(val).lower() == "published":
            assignment.status = AssignmentStatus.PUBLISHED
        elif str(val).lower() == "archived":
            assignment.status = AssignmentStatus.ARCHIVED
        else:
            assignment.status = AssignmentStatus.DRAFT
        del update_data["status"]

    if "deadline" in update_data and update_data["deadline"] is not None:
        update_data["deadline"] = ensure_utc(update_data["deadline"])

    for field, value in update_data.items():
        setattr(assignment, field, value)

    now = utcnow()
    assignment.updated_at = now
    # If a teacher extends/updates the deadline into the future, ensure the assignment is published
    # and never archive existing student submissions on a simple deadline extension.
    if assignment.deadline and ensure_utc(assignment.deadline) > ensure_utc(now):
        if assignment.status == AssignmentStatus.ARCHIVED and "status" not in body.model_dump(exclude_unset=True):
            assignment.status = AssignmentStatus.PUBLISHED

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid assignment reference or database constraint violation",
        ) from exc

    reloaded = await _get_assignment_with_relations(db, assignment.id)
    if reloaded is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to load updated assignment",
        )

    sub_count = (
        await db.execute(select(func.count()).select_from(Submission).where(Submission.assignment_id == assignment.id))
    ).scalar_one()

    vocab_words = []
    vocab_assoc = (
        await db.execute(
            select(VocabularyAssignment)
            .options(selectinload(VocabularyAssignment.words))
            .where(VocabularyAssignment.assignment_id == assignment.id)
        )
    ).scalar_one_or_none()
    if vocab_assoc:
        vocab_words = vocab_assoc.words

    group_name = reloaded.group.name if reloaded.group else (
        (await db.execute(select(Group.name).where(Group.id == assignment.group_id))).scalar_one_or_none() or ""
    )

    target_group_chat_id = getattr(reloaded.group, "telegram_group_chat_id", None)
    cleaned_group_chat_id = _clean_telegram_chat_id(target_group_chat_id)
    if cleaned_group_chat_id and cleaned_group_chat_id.startswith("-") and reloaded.status == AssignmentStatus.PUBLISHED:
        asyncio.create_task(
            queue_debounced_group_notification(
                group_chat_id=cleaned_group_chat_id,
                group_name=group_name,
                assignment_id=str(reloaded.id),
                assignment_title=reloaded.title,
                deadline=reloaded.deadline,
                is_update=True,
            )
        )

    return _assignment_to_out(reloaded, group_name, sub_count, vocab_words)


@router.delete("/{assignment_id}", dependencies=[Depends(require_teacher)])
@router.delete("/{assignment_id}/", dependencies=[Depends(require_teacher)], include_in_schema=False)
@teacher_assignments_router.delete("/{assignment_id}", dependencies=[Depends(require_teacher)], include_in_schema=False)
async def delete_assignment(assignment_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    assignment = (await db.execute(select(Assignment).where(Assignment.id == assignment_id))).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    # Clear prerequisite links pointing to this assignment so deletion never violates FK constraints
    await db.execute(
        update(Assignment)
        .where(Assignment.prerequisite_id == assignment.id)
        .values(prerequisite_id=None)
    )
    await db.execute(
        delete(ParentHomeworkNotification).where(ParentHomeworkNotification.assignment_id == assignment.id)
    )
    # Hard-delete associated submissions first to ensure clean cascade purge
    await db.execute(
        delete(Submission).where(Submission.assignment_id == assignment.id)
    )

    # Permanently delete the assignment itself
    await db.delete(assignment)
    await db.commit()
    return {"success": True, "message": "Assignment permanently deleted"}


@router.post("/{assignment_id}/images", response_model=AssignmentImageOut, dependencies=[Depends(require_teacher)])
async def upload_assignment_image(
    assignment_id: uuid.UUID,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
):
    from app.models.assignment import AssignmentImage
    from app.utils.files import save_assignment_image

    assignment = (await db.execute(select(Assignment).where(Assignment.id == assignment_id))).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    current_count = (
        await db.execute(
            select(func.count()).select_from(AssignmentImage).where(AssignmentImage.assignment_id == assignment_id)
        )
    ).scalar_one()
    if current_count >= 10:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Maximum 10 images allowed per assignment",
        )

    img_path, img_orig_name, img_content_type, img_size = await save_assignment_image(file, assignment_id, db=db)
    assign_img = AssignmentImage(
        assignment_id=assignment_id,
        file_path=img_path,
        file_original_name=img_orig_name,
        file_content_type=img_content_type,
        file_size_bytes=img_size,
        order_index=current_count,
    )
    db.add(assign_img)
    await db.commit()
    await db.refresh(assign_img)

    return AssignmentImageOut(
        id=assign_img.id,
        file_path=assign_img.file_path,
        original_name=assign_img.file_original_name,
        file_size=assign_img.file_size_bytes,
        order_index=assign_img.order_index,
        created_at=assign_img.created_at,
    )


@router.delete("/{assignment_id}/images/{image_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_teacher)])
async def delete_assignment_image(
    assignment_id: uuid.UUID,
    image_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
):
    from app.models.assignment import AssignmentImage

    img = (
        await db.execute(
            select(AssignmentImage).where(
                AssignmentImage.id == image_id,
                AssignmentImage.assignment_id == assignment_id,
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


@router.get("/{assignment_id}/images/{image_id}")
async def get_assignment_image(
    assignment_id: uuid.UUID,
    image_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from app.models.assignment import AssignmentImage

    assignment = (await db.execute(select(Assignment).where(Assignment.id == assignment_id))).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    if current_user.role == UserRole.STUDENT:
        student_profile = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        if not _is_student_allowed_for_assignment(assignment, student_profile):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
        if assignment.status != AssignmentStatus.PUBLISHED:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    img = (
        await db.execute(
            select(AssignmentImage).where(
                AssignmentImage.id == image_id,
                AssignmentImage.assignment_id == assignment_id,
            )
        )
    ).scalar_one_or_none()
    if not img:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Image not found")

    path = await resolve_submission_file_async(img.file_path, db=db, fallback_name=img.file_original_name)
    from app.api.routes.submissions import _sniff_image_mime_from_path
    media_type = _sniff_image_mime_from_path(path, img.file_content_type or "image/jpeg")
    return FileResponse(
        path=path,
        media_type=media_type,
        filename=img.file_original_name,
        content_disposition_type="inline",
        headers={
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, max-age=86400, immutable",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "*",
        },
    )


async def _verify_assignment_access(
    assignment_id_str: str, current_user: User, db: AsyncSession
) -> tuple[uuid.UUID, Assignment]:
    try:
        a_id = uuid.UUID(str(assignment_id_str)) if isinstance(assignment_id_str, str) else assignment_id_str
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Invalid assignment ID format")

    assignment_res = await db.execute(select(Assignment).where(Assignment.id == a_id))
    assignment = assignment_res.scalar_one_or_none()
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")

    # Role-based authorization gate
    user_role_str = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if user_role_str in ["teacher", "admin", "superadmin"] or current_user.role == UserRole.TEACHER:
        return a_id, assignment

    # Strict Group Privacy Isolation Gate for students
    if user_role_str == "student" or current_user.role == UserRole.STUDENT:
        sp_res = await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        sp = sp_res.scalar_one_or_none()
        if not sp:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Student profile not found",
            )
        if not _is_student_allowed_for_assignment(assignment, sp):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied. You are not enrolled in this cohort.",
            )
        if assignment.status != AssignmentStatus.PUBLISHED:
            raise HTTPException(status_code=404, detail="Assignment not found")

    return a_id, assignment


def _format_comment_out(c: AssignmentComment, current_user_id: uuid.UUID) -> AssignmentCommentOut:
    insp = sa_inspect(c)
    u = c.user if (insp is not None and "user" in insp.attrs and insp.attrs.user.loaded_value is not NO_VALUE) else None
    display_name = "User"
    role_str = "student"
    if u:
        u_insp = sa_inspect(u)
        sp = u.student_profile if (u_insp is not None and "student_profile" in u_insp.attrs and u_insp.attrs.student_profile.loaded_value is not NO_VALUE) else None
        tp = u.teacher_profile if (u_insp is not None and "teacher_profile" in u_insp.attrs and u_insp.attrs.teacher_profile.loaded_value is not NO_VALUE) else None
        display_name = (
            (sp.full_name if sp and sp.full_name else None)
            or (tp.full_name if tp and tp.full_name else None)
            or f"{getattr(u, 'first_name', '')} {getattr(u, 'last_name', '')}".strip()
            or getattr(u, "full_name", None)
            or u.username
        )
        role_str = u.role.value if hasattr(u.role, "value") else str(u.role)
        avatar_val = (
            (sp.avatar_url if sp and sp.avatar_url else None)
            or (tp.avatar_url if tp and tp.avatar_url else None)
            or f"/api/profile/{u.id}/avatar"
        )
    else:
        avatar_val = None

    liked_by = [str(uid) for uid in (c.liked_by_users or [])]
    is_liked = str(current_user_id) in liked_by

    return AssignmentCommentOut(
        id=c.id,
        assignment_id=c.assignment_id,
        user_id=c.user_id,
        user_name=display_name,
        user_full_name=display_name,
        user_role=role_str,
        content=c.content,
        created_at=c.created_at,
        updated_at=c.updated_at,
        likes=c.likes or len(liked_by),
        liked_by_users=liked_by,
        is_liked_by_me=is_liked,
        user_avatar_url=avatar_val,
        avatar_url=avatar_val,
    )


@router.get("/{assignment_id}/comments", response_model=list[AssignmentCommentOut])
async def list_assignment_comments(
    assignment_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    a_id, assignment = await _verify_assignment_access(assignment_id, current_user, db)

    comments = (
        await db.execute(
            select(AssignmentComment)
            .options(
                selectinload(AssignmentComment.user).selectinload(User.student_profile),
                selectinload(AssignmentComment.user).selectinload(User.teacher_profile),
            )
            .where(AssignmentComment.assignment_id == a_id)
            .order_by(AssignmentComment.created_at.asc())
        )
    ).scalars().all()

    return [_format_comment_out(c, current_user.id) for c in comments]


@router.post("/{assignment_id}/comments", response_model=AssignmentCommentOut)
async def create_assignment_comment(
    assignment_id: str,
    payload: AssignmentCommentCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    content_clean = payload.content.strip() if payload.content else ""
    if not content_clean:
        raise HTTPException(status_code=400, detail="Comment content cannot be empty")

    a_id, assignment = await _verify_assignment_access(assignment_id, current_user, db)

    # Idempotency & Debounce: check for duplicate comment posted within last 3 seconds
    recent = (
        await db.execute(
            select(AssignmentComment)
            .options(
                selectinload(AssignmentComment.user).selectinload(User.student_profile),
                selectinload(AssignmentComment.user).selectinload(User.teacher_profile),
            )
            .where(
                AssignmentComment.assignment_id == a_id,
                AssignmentComment.user_id == current_user.id,
                AssignmentComment.content == content_clean,
                AssignmentComment.created_at >= utcnow() - timedelta(seconds=3),
            )
        )
    ).scalars().first()
    if recent:
        return _format_comment_out(recent, current_user.id)

    new_comment = AssignmentComment(
        id=uuid.uuid4(),
        assignment_id=a_id,
        user_id=current_user.id,
        content=content_clean,
        likes=0,
        liked_by_users=[],
    )
    db.add(new_comment)
    await db.commit()

    refetched = (
        await db.execute(
            select(AssignmentComment)
            .options(
                selectinload(AssignmentComment.user).selectinload(User.student_profile),
                selectinload(AssignmentComment.user).selectinload(User.teacher_profile),
            )
            .where(AssignmentComment.id == new_comment.id)
        )
    ).scalars().first()

    if not refetched:
        raise HTTPException(status_code=500, detail="Failed to retrieve created comment")

    return _format_comment_out(refetched, current_user.id)


@router.put("/{assignment_id}/comments/{comment_id}", response_model=AssignmentCommentOut)
async def update_assignment_comment(
    assignment_id: str,
    comment_id: str,
    payload: AssignmentCommentUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    content_clean = payload.content.strip() if payload.content else ""
    if not content_clean:
        raise HTTPException(status_code=400, detail="Comment content cannot be empty")

    a_id, assignment = await _verify_assignment_access(assignment_id, current_user, db)

    try:
        c_id = uuid.UUID(str(comment_id)) if isinstance(comment_id, str) else comment_id
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Invalid comment ID format")

    comment = (
        await db.execute(
            select(AssignmentComment)
            .options(
                selectinload(AssignmentComment.user).selectinload(User.student_profile),
                selectinload(AssignmentComment.user).selectinload(User.teacher_profile),
            )
            .where(AssignmentComment.id == c_id, AssignmentComment.assignment_id == a_id)
        )
    ).scalar_one_or_none()

    if not comment:
        raise HTTPException(status_code=404, detail="Comment not found")

    if comment.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the comment author can edit this comment")

    comment.content = content_clean
    comment.updated_at = utcnow()
    await db.commit()

    refetched = (
        await db.execute(
            select(AssignmentComment)
            .options(
                selectinload(AssignmentComment.user).selectinload(User.student_profile),
                selectinload(AssignmentComment.user).selectinload(User.teacher_profile),
            )
            .where(AssignmentComment.id == comment.id)
        )
    ).scalar_one()

    return _format_comment_out(refetched, current_user.id)


@router.delete("/{assignment_id}/comments/{comment_id}")
async def delete_assignment_comment(
    assignment_id: str,
    comment_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    a_id, assignment = await _verify_assignment_access(assignment_id, current_user, db)

    try:
        c_id = uuid.UUID(str(comment_id)) if isinstance(comment_id, str) else comment_id
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Invalid comment ID format")

    comment = (
        await db.execute(
            select(AssignmentComment)
            .where(AssignmentComment.id == c_id, AssignmentComment.assignment_id == a_id)
        )
    ).scalar_one_or_none()

    if not comment:
        raise HTTPException(status_code=404, detail="Comment not found")

    if comment.user_id != current_user.id and current_user.role != UserRole.TEACHER:
        raise HTTPException(status_code=403, detail="Permission denied to delete this comment")

    await db.delete(comment)
    await db.commit()
    return {"success": True, "message": "Comment deleted successfully"}


@router.post("/{assignment_id}/comments/{comment_id}/like", response_model=AssignmentCommentOut)
async def toggle_like_assignment_comment(
    assignment_id: str,
    comment_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    a_id, assignment = await _verify_assignment_access(assignment_id, current_user, db)

    try:
        c_id = uuid.UUID(str(comment_id)) if isinstance(comment_id, str) else comment_id
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Invalid comment ID format")

    comment = (
        await db.execute(
            select(AssignmentComment)
            .options(
                selectinload(AssignmentComment.user).selectinload(User.student_profile),
                selectinload(AssignmentComment.user).selectinload(User.teacher_profile),
            )
            .where(AssignmentComment.id == c_id, AssignmentComment.assignment_id == a_id)
        )
    ).scalar_one_or_none()

    if not comment:
        raise HTTPException(status_code=404, detail="Comment not found")

    liked_by = [str(uid) for uid in (comment.liked_by_users or [])]
    user_id_str = str(current_user.id)

    if user_id_str in liked_by:
        liked_by.remove(user_id_str)
    else:
        liked_by.append(user_id_str)

    comment.liked_by_users = liked_by
    comment.likes = len(liked_by)
    await db.commit()

    refetched = (
        await db.execute(
            select(AssignmentComment)
            .options(
                selectinload(AssignmentComment.user).selectinload(User.student_profile),
                selectinload(AssignmentComment.user).selectinload(User.teacher_profile),
            )
            .where(AssignmentComment.id == comment.id)
        )
    ).scalar_one()

    return _format_comment_out(refetched, current_user.id)


@router.post("/{assignment_id}/notify-parents-missing", dependencies=[Depends(require_teacher)])
async def notify_parents_missing_homework(
    assignment_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
):
    """
    Teacher on-demand trigger to check missing/incomplete homework
    and send alerts to parents via Telegram (@EnglishLife_edu_bot) and SMS with deduplication.
    """
    from app.services.notifications import check_and_send_missing_homework_alerts

    result = await check_and_send_missing_homework_alerts(db, assignment_id=assignment_id)
    notified_total = result.get("total_alerts_sent", 0)
    tg_sent = result.get("telegram_notifications_sent", 0)
    sms_sent = result.get("sms_notifications_sent", 0)
    msg = f"Ota-onalarga {notified_total} ta xabarnoma yuborildi ({tg_sent} Telegram, {sms_sent} SMS)."
    return {
        "success": True,
        "message": msg,
        "notified_count": notified_total,
        "details": result,
    }


def _extract_structured_questions_for_grading(raw_desc: str | None) -> list[dict]:
    """Extracts structured questions + expected answers from assignment description JSON."""
    if not raw_desc:
        return []
    try:
        parsed = json.loads(raw_desc)
    except Exception:
        return []
    blocks = parsed if isinstance(parsed, list) else ([parsed] if isinstance(parsed, dict) else [])
    questions: list[dict] = []
    answer_key_map: dict[str, str] = {}

    for blk in blocks:
        if not isinstance(blk, dict):
            continue
        ak = blk.get("answer_key") or blk.get("correct_answers")
        if isinstance(ak, dict):
            for k, v in ak.items():
                if v is not None and str(v).strip():
                    answer_key_map[str(k).strip().lower()] = str(v).strip()
        elif isinstance(ak, list):
            for idx, v in enumerate(ak, start=1):
                if v is not None and str(v).strip():
                    answer_key_map[f"q_{idx}"] = str(v).strip()
                    answer_key_map[str(idx)] = str(v).strip()

        raw_qs = blk.get("questions")
        if isinstance(raw_qs, list) and raw_qs:
            for idx, q in enumerate(raw_qs, start=1):
                if not isinstance(q, dict):
                    continue
                qid = str(q.get("id") or f"q_{idx}")
                prompt = str(q.get("prompt") or q.get("question") or f"Question {idx}").strip()
                expected = str(
                    q.get("answer")
                    or q.get("correct_answer")
                    or q.get("expected_answer")
                    or answer_key_map.get(qid.lower())
                    or answer_key_map.get(str(idx))
                    or ""
                ).strip()
                questions.append(
                    {
                        "number": idx,
                        "question_id": qid,
                        "prompt": prompt,
                        "expected_answer": expected,
                    }
                )
    return questions


def _normalize_grade_token(val: str) -> str:
    return re.sub(r"\s+", " ", (val or "").strip().lower()).strip(".,;:!?\"'")


def _answer_matches_key(student_answer: str, expected_answer: str) -> bool:
    s_norm = _normalize_grade_token(student_answer)
    if not s_norm:
        return False
    # Support multi-accepted answers separated by "/" or "|"
    accepted = [_normalize_grade_token(part) for part in re.split(r"\s*[|/]\s*", expected_answer) if part.strip()]
    return s_norm in accepted


def _auto_grade_submission_text(text_answer: str | None, questions: list[dict]) -> dict:
    """Computes deterministic right/wrong breakdown from student's submitted text_answer."""
    total_q = len(questions)
    if total_q == 0:
        return {
            "has_answer_key": False,
            "correct_count": 0,
            "incorrect_count": 0,
            "total_questions": 0,
            "graded_questions": 0,
            "score_percent": None,
            "items": [],
        }

    answers_by_num: dict[int, str] = {}
    if text_answer:
        for ln in text_answer.splitlines():
            clean_ln = ln.strip()
            if not clean_ln or clean_ln.startswith("---"):
                continue
            m = re.match(r"^Q(\d+)(?:\.[^:]*)?:\s*(.*)$", clean_ln, flags=re.IGNORECASE)
            if m:
                q_num = int(m.group(1))
                val = m.group(2).strip()
                if val.lower() == "(no answer)":
                    val = ""
                answers_by_num[q_num] = val

    items: list[dict] = []
    graded_questions = 0
    correct_count = 0
    incorrect_count = 0

    for q in questions:
        num = q["number"]
        student_val = answers_by_num.get(num, "")
        expected = q["expected_answer"]
        is_correct: bool | None = None
        if expected:
            graded_questions += 1
            if _answer_matches_key(student_val, expected):
                is_correct = True
                correct_count += 1
            else:
                is_correct = False
                incorrect_count += 1
        items.append(
            {
                "number": num,
                "question_id": q["question_id"],
                "prompt": q["prompt"],
                "student_answer": student_val,
                "expected_answer": expected or None,
                "is_correct": is_correct,
            }
        )

    score_percent = (
        round((correct_count / graded_questions) * 100.0, 1)
        if graded_questions > 0
        else None
    )
    return {
        "has_answer_key": graded_questions > 0,
        "correct_count": correct_count,
        "incorrect_count": incorrect_count,
        "total_questions": total_q,
        "graded_questions": graded_questions,
        "score_percent": score_percent,
        "items": items,
    }


def _format_privacy_safe_name(full_name: str | None) -> str:
    parts = [p for p in (full_name or "").strip().split() if p]
    if not parts:
        return "Student"
    if len(parts) == 1:
        return parts[0]
    return f"{parts[0]} {parts[-1][0].upper()}."


@router.get("/{assignment_id}/leaderboard")
@router.get("/{assignment_id}/leaderboard/", include_in_schema=False)
async def get_assignment_leaderboard(
    assignment_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns ranked assignment leaderboard + current student's authoritative auto-grade breakdown.
    Respects single-group isolation and shared all_groups / scope='all' assignments.
    """
    from app.models.grade import Grade

    assignment = (
        await db.execute(select(Assignment).where(Assignment.id == assignment_id))
    ).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    current_student_profile: StudentProfile | None = None
    if current_user.role == UserRole.STUDENT:
        current_student_profile = (
            await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        ).scalar_one_or_none()
        if not _is_student_allowed_for_assignment(assignment, current_student_profile):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    questions = _extract_structured_questions_for_grading(assignment.description)
    is_global = _is_all_groups_assignment(assignment)

    # Fetch submissions for this assignment joined with StudentProfile & optional Grade
    rows = (
        await db.execute(
            select(Submission, StudentProfile, Grade)
            .join(StudentProfile, Submission.student_id == StudentProfile.id)
            .outerjoin(Grade, Grade.submission_id == Submission.id)
            .where(Submission.assignment_id == assignment_id)
            .order_by(Submission.submitted_at.desc())
        )
    ).all()

    # Keep latest submission per student
    latest_by_student: dict[uuid.UUID, tuple[Submission, StudentProfile, Grade | None]] = {}
    for sub, sp, gr in rows:
        if not is_global and sp.group_id != assignment.group_id:
            continue
        if sp.id not in latest_by_student:
            latest_by_student[sp.id] = (sub, sp, gr)

    entries: list[dict] = []
    my_result: dict | None = None

    for sp_id, (sub, sp, gr) in latest_by_student.items():
        auto = _auto_grade_submission_text(sub.text_answer, questions)
        is_me = bool(current_student_profile and sp_id == current_student_profile.id)

        if auto["has_answer_key"]:
            correct_count = auto["correct_count"]
            total_q = auto["graded_questions"]
            accuracy_percent = auto["score_percent"] or 0.0
            score_display = float(correct_count)
        elif gr is not None and gr.score is not None:
            correct_count = None
            total_q = len(questions) if questions else 10
            score_display = float(gr.score)
            accuracy_percent = round(min(100.0, max(0.0, (float(gr.score) / 10.0) * 100.0)), 1)
        else:
            correct_count = None
            total_q = len(questions)
            score_display = None
            accuracy_percent = None

        if is_me:
            my_result = {
                **auto,
                "teacher_score": float(gr.score) if (gr is not None and gr.score is not None) else None,
                "teacher_feedback": gr.feedback if gr is not None else None,
                "pending_grading": (not auto["has_answer_key"]) and (gr is None or gr.score is None),
            }

        entries.append(
            {
                "student_id": str(sp_id),
                "student_name": _format_privacy_safe_name(sp.full_name),
                "score": score_display,
                "correct_count": correct_count,
                "total_questions": total_q,
                "accuracy_percent": accuracy_percent,
                "submitted_at": sub.submitted_at.isoformat() if sub.submitted_at else None,
                "is_current_user": is_me,
                "_sort_acc": accuracy_percent if accuracy_percent is not None else -1.0,
                "_sort_correct": correct_count if correct_count is not None else -1,
                "_sort_ts": sub.submitted_at.timestamp() if sub.submitted_at else float("inf"),
            }
        )

    entries.sort(key=lambda e: (-e["_sort_acc"], -e["_sort_correct"], e["_sort_ts"]))
    ranked_entries: list[dict] = []
    for idx, e in enumerate(entries, start=1):
        ranked_entries.append(
            {
                "rank": idx,
                "student_name": e["student_name"],
                "score": e["score"],
                "correct_count": e["correct_count"],
                "total_questions": e["total_questions"],
                "accuracy_percent": e["accuracy_percent"],
                "submitted_at": e["submitted_at"],
                "is_current_user": e["is_current_user"],
            }
        )

    return {
        "assignment_id": str(assignment.id),
        "assignment_title": assignment.title,
        "has_answer_key": any(bool(q["expected_answer"]) for q in questions),
        "total_participants": len(ranked_entries),
        "entries": ranked_entries,
        "my_result": my_result,
    }
