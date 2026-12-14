import json
import logging
import re
import uuid
from datetime import datetime
from typing import Any

import httpx
import sqlalchemy as sa
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_student
from app.db.session import engine, get_db
from app.models.gamification import StarTransactionReason
from app.models.mistake_bank import StudentMistake
from app.models.student import StudentProfile
from app.models.user import User
from app.services.ai_examiner import DEFAULT_GEMINI_MODEL, resolve_gemini_api_keys
from app.services.gamification_service import award_stars

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/mistake-bank", tags=["Mistake Bank"])
_MISTAKE_TABLE_READY = False


async def _ensure_mistake_table(db: AsyncSession) -> None:
    """Guarantees student_mistakes table exists in a committed DDL transaction so /mistake-bank never 500s."""
    global _MISTAKE_TABLE_READY
    if _MISTAKE_TABLE_READY:
        return
    try:
        async with engine.begin() as conn:
            await conn.run_sync(
                lambda sync_conn: StudentMistake.__table__.create(bind=sync_conn, checkfirst=True)
            )
        _MISTAKE_TABLE_READY = True
    except Exception as exc:
        logger.warning("Mistake Bank DDL create_all note: %s", exc)
        # Fallback raw DDL if dialect needs explicit IF NOT EXISTS
        try:
            async with engine.begin() as conn:
                await conn.execute(
                    sa.text(
                        """
                        CREATE TABLE IF NOT EXISTS student_mistakes (
                            id UUID PRIMARY KEY,
                            student_id UUID NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
                            assignment_id UUID NULL REFERENCES assignments(id) ON DELETE SET NULL,
                            skill VARCHAR(32) NOT NULL DEFAULT 'grammar',
                            topic VARCHAR(120) NULL,
                            mistake_text TEXT NOT NULL,
                            correction_text TEXT NULL,
                            explanation TEXT NULL,
                            is_mastered BOOLEAN NOT NULL DEFAULT FALSE,
                            practice_count INTEGER NOT NULL DEFAULT 0,
                            created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                            updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
                        )
                        """
                    )
                )
            _MISTAKE_TABLE_READY = True
        except Exception as exc2:
            logger.error("Mistake Bank fallback DDL failed: %s", exc2)


class MistakeCreate(BaseModel):
    skill: str = Field(default="grammar", max_length=32)
    topic: str | None = Field(default=None, max_length=120)
    mistake_text: str = Field(..., min_length=2, max_length=1200)
    correction_text: str | None = Field(default=None, max_length=1200)
    explanation: str | None = Field(default=None, max_length=1500)
    assignment_id: uuid.UUID | None = None


class MistakeUpdate(BaseModel):
    skill: str | None = Field(default=None, max_length=32)
    topic: str | None = Field(default=None, max_length=120)
    mistake_text: str | None = Field(default=None, min_length=2, max_length=1200)
    correction_text: str | None = Field(default=None, max_length=1200)
    explanation: str | None = Field(default=None, max_length=1500)
    is_mastered: bool | None = None


class MistakeOut(BaseModel):
    id: uuid.UUID
    student_id: uuid.UUID
    assignment_id: uuid.UUID | None = None
    skill: str
    topic: str | None = None
    mistake_text: str
    correction_text: str | None = None
    explanation: str | None = None
    is_mastered: bool
    practice_count: int
    created_at: datetime

    model_config = {"from_attributes": True}


class PracticeRequest(BaseModel):
    mistake_ids: list[uuid.UUID] | None = None
    count: int = Field(default=5, ge=1, le=8)


class PracticeQuestion(BaseModel):
    id: str
    mistake_id: str | None = None
    type: str  # "multiple_choice" | "gap_fill" | "short_fix"
    prompt: str
    options: list[str] = Field(default_factory=list)
    correct_answer: str
    explanation: str


class PracticeResponse(BaseModel):
    source: str  # "gemini" | "fallback"
    questions: list[PracticeQuestion]


class CompletePracticeRequest(BaseModel):
    mastered_mistake_ids: list[uuid.UUID] = Field(default_factory=list)
    practiced_mistake_ids: list[uuid.UUID] = Field(default_factory=list)


async def _get_student_profile(db: AsyncSession, user: User) -> StudentProfile:
    await _ensure_mistake_table(db)
    profile = await db.scalar(select(StudentProfile).where(StudentProfile.user_id == user.id))
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student profile not found.")
    return profile


def _build_fallback_questions(mistakes: list[StudentMistake], limit: int) -> list[PracticeQuestion]:
    questions: list[PracticeQuestion] = []
    for idx, m in enumerate(mistakes[:limit]):
        correct = (m.correction_text or "").strip()
        wrong = m.mistake_text.strip()
        tip = (m.explanation or "Compare the corrected structure with your original mistake.").strip()
        if correct and correct.lower() != wrong.lower():
            questions.append(
                PracticeQuestion(
                    id=f"q-{idx + 1}",
                    mistake_id=str(m.id),
                    type="multiple_choice",
                    prompt=f"Choose the grammatically accurate version for this {m.skill} item{f' ({m.topic})' if m.topic else ''}:",
                    options=[
                        correct,
                        wrong,
                        f"{wrong} (needs review)",
                    ],
                    correct_answer=correct,
                    explanation=tip,
                )
            )
        else:
            questions.append(
                PracticeQuestion(
                    id=f"q-{idx + 1}",
                    mistake_id=str(m.id),
                    type="short_fix",
                    prompt=f"Rewrite and improve this {m.skill} sentence cleanly:\n\"{wrong}\"",
                    options=[],
                    correct_answer=correct or wrong,
                    explanation=tip,
                )
            )
    return questions


async def _generate_gemini_practice(mistakes: list[StudentMistake], count: int) -> list[PracticeQuestion] | None:
    keys = resolve_gemini_api_keys()
    if not keys:
        return None

    compact_items = [
        {
            "mistake_id": str(m.id),
            "skill": m.skill,
            "topic": m.topic or "",
            "mistake": m.mistake_text[:280],
            "correction": (m.correction_text or "")[:280],
            "note": (m.explanation or "")[:240],
        }
        for m in mistakes[:8]
    ]

    prompt = (
        "You are an expert IELTS & English tutor. Generate a concise, targeted practice quiz "
        f"of {min(count, max(1, len(compact_items)))} questions directly testing the student's saved mistakes below.\n"
        "Mix types: 'multiple_choice' (with 3-4 concise options), 'gap_fill', and 'short_fix'.\n"
        "Return ONLY valid JSON with key 'questions', where each item has:\n"
        "  id (string), mistake_id (string from input), type ('multiple_choice'|'gap_fill'|'short_fix'), "
        "prompt (string), options (list of strings; empty list for gap_fill/short_fix), "
        "correct_answer (string), explanation (1-2 concise sentences).\n\n"
        f"SAVED MISTAKES:\n{json.dumps(compact_items, ensure_ascii=False)}"
    )

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{DEFAULT_GEMINI_MODEL}:generateContent"
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.3,
            "maxOutputTokens": 1200,
            "responseMimeType": "application/json",
        },
    }

    for api_key in keys[:2]:
        try:
            async with httpx.AsyncClient(timeout=18.0) as client:
                resp = await client.post(
                    url,
                    headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                    json=payload,
                )
            if resp.status_code != 200:
                continue
            data = resp.json()
            text = (
                data.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
            ).strip()
            if not text:
                continue
            # Strip markdown code fences if present
            text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE | re.DOTALL).strip()
            parsed: dict[str, Any] = json.loads(text)
            raw_qs = parsed.get("questions") or []
            validated: list[PracticeQuestion] = []
            for i, q in enumerate(raw_qs[:count]):
                if not isinstance(q, dict) or not q.get("prompt") or not q.get("correct_answer"):
                    continue
                q_type = str(q.get("type") or "multiple_choice").strip().lower()
                if q_type not in ("multiple_choice", "gap_fill", "short_fix"):
                    q_type = "multiple_choice" if q.get("options") else "short_fix"
                opts = [str(o) for o in (q.get("options") or []) if str(o).strip()]
                validated.append(
                    PracticeQuestion(
                        id=str(q.get("id") or f"ai-q-{i + 1}"),
                        mistake_id=str(q.get("mistake_id")) if q.get("mistake_id") else None,
                        type=q_type,
                        prompt=str(q["prompt"]).strip(),
                        options=opts,
                        correct_answer=str(q["correct_answer"]).strip(),
                        explanation=str(q.get("explanation") or "Review the corrected pattern carefully.").strip(),
                    )
                )
            if validated:
                return validated
        except Exception as exc:
            logger.warning("Mistake Bank Gemini practice generation attempt failed: %s", exc)
            continue

    return None


@router.get("", response_model=list[MistakeOut])
@router.get("/", response_model=list[MistakeOut], include_in_schema=False)
async def list_my_mistakes(
    skill: str | None = Query(default=None),
    is_mastered: bool | None = Query(default=None),
    current_user: User = Depends(require_student),
    db: AsyncSession = Depends(get_db),
):
    profile = await _get_student_profile(db, current_user)
    stmt = select(StudentMistake).where(StudentMistake.student_id == profile.id)
    if skill and skill.strip() and skill.lower() != "all":
        stmt = stmt.where(StudentMistake.skill == skill.strip().lower())
    if is_mastered is not None:
        stmt = stmt.where(StudentMistake.is_mastered == is_mastered)
    stmt = stmt.order_by(StudentMistake.is_mastered.asc(), StudentMistake.created_at.desc())
    rows = (await db.execute(stmt)).scalars().all()
    return [MistakeOut.model_validate(r) for r in rows]


@router.post("", response_model=MistakeOut, status_code=status.HTTP_201_CREATED)
@router.post("/", response_model=MistakeOut, status_code=status.HTTP_201_CREATED, include_in_schema=False)
async def create_mistake(
    payload: MistakeCreate,
    current_user: User = Depends(require_student),
    db: AsyncSession = Depends(get_db),
):
    profile = await _get_student_profile(db, current_user)
    skill_clean = (payload.skill or "grammar").strip().lower()[:32]
    row = StudentMistake(
        student_id=profile.id,
        assignment_id=payload.assignment_id,
        skill=skill_clean,
        topic=payload.topic.strip() if payload.topic else None,
        mistake_text=payload.mistake_text.strip(),
        correction_text=payload.correction_text.strip() if payload.correction_text else None,
        explanation=payload.explanation.strip() if payload.explanation else None,
        is_mastered=False,
        practice_count=0,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return MistakeOut.model_validate(row)


@router.patch("/{mistake_id}", response_model=MistakeOut)
async def update_mistake(
    mistake_id: uuid.UUID,
    payload: MistakeUpdate,
    current_user: User = Depends(require_student),
    db: AsyncSession = Depends(get_db),
):
    profile = await _get_student_profile(db, current_user)
    row = await db.scalar(
        select(StudentMistake).where(
            StudentMistake.id == mistake_id,
            StudentMistake.student_id == profile.id,
        )
    )
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Mistake item not found.")

    if payload.skill is not None:
        row.skill = payload.skill.strip().lower()[:32]
    if payload.topic is not None:
        row.topic = payload.topic.strip() or None
    if payload.mistake_text is not None:
        row.mistake_text = payload.mistake_text.strip()
    if payload.correction_text is not None:
        row.correction_text = payload.correction_text.strip() or None
    if payload.explanation is not None:
        row.explanation = payload.explanation.strip() or None
    if payload.is_mastered is not None:
        row.is_mastered = payload.is_mastered

    await db.commit()
    await db.refresh(row)
    return MistakeOut.model_validate(row)


@router.delete("/{mistake_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_mistake(
    mistake_id: uuid.UUID,
    current_user: User = Depends(require_student),
    db: AsyncSession = Depends(get_db),
):
    profile = await _get_student_profile(db, current_user)
    row = await db.scalar(
        select(StudentMistake).where(
            StudentMistake.id == mistake_id,
            StudentMistake.student_id == profile.id,
        )
    )
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Mistake item not found.")
    await db.delete(row)
    await db.commit()
    return None


@router.post("/practice-ai", response_model=PracticeResponse)
async def generate_ai_practice(
    payload: PracticeRequest,
    current_user: User = Depends(require_student),
    db: AsyncSession = Depends(get_db),
):
    profile = await _get_student_profile(db, current_user)
    stmt = select(StudentMistake).where(StudentMistake.student_id == profile.id)
    if payload.mistake_ids:
        stmt = stmt.where(StudentMistake.id.in_(payload.mistake_ids))
    else:
        stmt = stmt.where(StudentMistake.is_mastered == False)  # noqa: E712
    stmt = stmt.order_by(StudentMistake.practice_count.asc(), StudentMistake.created_at.desc()).limit(8)
    mistakes = list((await db.execute(stmt)).scalars().all())

    if not mistakes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Avval Mistake Bank ga kamida 1 ta o'zlashtirilmagan xato qo'shing.",
        )

    ai_questions = await _generate_gemini_practice(mistakes, payload.count)
    if ai_questions:
        return PracticeResponse(source="gemini", questions=ai_questions)

    return PracticeResponse(source="fallback", questions=_build_fallback_questions(mistakes, payload.count))


@router.post("/complete-practice")
async def complete_ai_practice(
    payload: CompletePracticeRequest,
    current_user: User = Depends(require_student),
    db: AsyncSession = Depends(get_db),
):
    profile = await _get_student_profile(db, current_user)
    target_ids = list({*payload.mastered_mistake_ids, *payload.practiced_mistake_ids})
    if not target_ids:
        return {"updated_count": 0, "mastered_count": 0}

    rows = list(
        (
            await db.execute(
                select(StudentMistake).where(
                    StudentMistake.student_id == profile.id,
                    StudentMistake.id.in_(target_ids),
                )
            )
        )
        .scalars()
        .all()
    )

    mastered_set = set(payload.mastered_mistake_ids)
    mastered_count = 0
    for r in rows:
        r.practice_count = (r.practice_count or 0) + 1
        if r.id in mastered_set:
            r.is_mastered = True
            mastered_count += 1

    bonus_stars = 0
    if mastered_count > 0:
        try:
            ref_id = f"mistake_practice_{uuid.uuid4().hex[:12]}"
            awarded = await award_stars(
                db,
                student_id=profile.id,
                amount=5,
                reason=StarTransactionReason.VOCABULARY_BONUS,
                reference_id=ref_id,
                description=f"AI Mistake Practice bonus ({mastered_count} mastered)",
            )
            if awarded:
                bonus_stars = 5
        except Exception as exc:
            logger.warning("Non-fatal star bonus error in complete_ai_practice: %s", exc)

    await db.commit()
    return {"updated_count": len(rows), "mastered_count": mastered_count, "bonus_stars": bonus_stars}
