import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import asc, desc, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_teacher
from app.db.session import get_db
from app.models.assignment import Assignment, SpinPrompt
from app.models.group import Group
from app.models.user import User, UserRole
from app.schemas.assignment import (
    SpinPromptBulkCreate,
    SpinPromptCreate,
    SpinPromptOut,
    SpinPromptUpdate,
)

router = APIRouter(prefix="/spin-prompts", tags=["spin-prompts"])
logger = logging.getLogger(__name__)

# Optional teacher-triggered seed bank (NEVER returned automatically as student fallback)
DEFAULT_SPEAKING_PROMPTS = [
    ("Describe a memorable journey you took with your family or friends. Where did you go and what happened?", "IELTS Speaking Part 2 / Cue Card"),
    ("Talk about a teacher or mentor who had a strong positive influence on your life. Why do you respect them?", "IELTS Speaking Part 2 / Cue Card"),
    ("Describe an interesting skill or hobby you would love to learn in the future. How would it help you?", "IELTS Speaking Part 2 / Cue Card"),
    ("Do you think artificial intelligence will replace human teachers in the future? Explain your viewpoint.", "IELTS Speaking Part 3 / Discussion"),
    ("Describe a traditional holiday or celebration in your culture. How do people celebrate it?", "IELTS Speaking Part 1 / Everyday"),
    ("Talk about a difficult decision you had to make recently. What was the outcome and what did you learn?", "IELTS Speaking Part 2 / Cue Card"),
    ("Describe a book, movie, or speech that changed the way you think about the world.", "IELTS Speaking Part 2 / Cue Card"),
    ("What are the advantages and disadvantages of living in a bustling big city versus a quiet countryside?", "IELTS Speaking Part 3 / Discussion"),
    ("How important is it for people to maintain a healthy work-life balance in modern society?", "IELTS Speaking Part 3 / Discussion"),
    ("Describe your favorite childhood memory. Why has it stayed with you for so long?", "IELTS Speaking Part 1 / Everyday"),
]

DEFAULT_WRITING_PROMPTS = [
    ("Some people believe that university education should be completely free for all citizens. To what extent do you agree or disagree?", "IELTS Writing Task 2 / Opinion Essay"),
    ("Modern technology makes people more connected, yet many feel more isolated than ever. Discuss both views and give your opinion.", "IELTS Writing Task 2 / Discussion Essay"),
    ("Governments should invest more money in public transport systems rather than building new highways. Discuss the benefits.", "IELTS Writing Task 2 / Opinion Essay"),
    ("Children nowadays spend excessive hours on digital screens. What problems does this cause, and what solutions can parents implement?", "IELTS Writing Task 2 / Problem & Solution"),
    ("Is it better for high school graduates to take a gap year before entering university? Discuss the pros and cons.", "IELTS Writing Task 2 / Advantages & Disadvantages"),
    ("Some argue that success in life is determined by hard work, while others believe luck plays the main role. What is your perspective?", "IELTS Writing Task 2 / Discussion Essay"),
    ("Tourism brings great economic benefits to local communities, but also causes environmental harm. How can this balance be maintained?", "IELTS Writing Task 2 / Problem & Solution"),
    ("Write an essay discussing whether remote work will become the standard way of working across global industries.", "IELTS Writing Task 2 / Opinion Essay"),
    ("The rise of fast fashion has negative environmental consequences. Who should take responsibility: consumers or governments?", "IELTS Writing Task 2 / Opinion Essay"),
    ("Many traditional cultural customs are fading due to globalization. Is this a positive or negative development?", "IELTS Writing Task 2 / Opinion Essay"),
]


async def _resolve_creator_user_id(db: AsyncSession, current_user: User) -> uuid.UUID:
    """Resolve a persisted user.id for created_by FK (handles synthetic admin2010 fallback)."""
    existing = await db.get(User, current_user.id)
    if existing:
        return existing.id
    teacher_user = (
        await db.execute(select(User.id).where(User.role.in_([UserRole.TEACHER, UserRole.ADMIN])).limit(1))
    ).scalar_one_or_none()
    if teacher_user:
        return teacher_user
    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Creator user record not found")


async def _resolve_exact_group_id(db: AsyncSession, group_ref: str | None) -> uuid.UUID | None:
    """Resolve group strictly by UUID or exact normalized group name (LOWER(TRIM(name)))."""
    if not group_ref or not str(group_ref).strip():
        return None
    clean_ref = str(group_ref).strip()
    try:
        parsed_uuid = uuid.UUID(clean_ref)
        grp = await db.get(Group, parsed_uuid)
        return grp.id if grp else parsed_uuid
    except (ValueError, TypeError, AttributeError):
        pass

    norm = clean_ref.lower()
    grp = (
        await db.execute(
            select(Group).where(func.lower(func.trim(Group.name)) == norm)
        )
    ).scalars().first()
    return grp.id if grp else None


@router.get("", response_model=list[SpinPromptOut])
async def list_spin_prompts(
    prompt_type: str | None = Query(default=None, regex="^(speaking|writing)$"),
    group_id: str | None = Query(default=None),
    assignment_id: uuid.UUID | None = Query(default=None),
    active_only: bool = Query(default=True),
    fallback: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    List spin prompts with strict teacher-group scoping:
    - Students ONLY receive active prompts belonging to their exact group (by UUID or normalized group name)
      or explicitly scoped to the requested assignment_id.
    - NEVER leaks prompts from other groups and NEVER returns hardcoded IELTS defaults.
    - If a group has 0 prompts for the selected skill, returns [] so the UI displays a clean empty state.
    - Teachers managing prompts can filter by group_id (exact group) or omit group_id to view global/all prompts.
    """
    role_str = str(getattr(current_user, "role", "")).lower()
    is_student = "student" in role_str

    resolved_group_id: uuid.UUID | None = None
    if is_student:
        # Students are strictly bound to their enrolled group
        from app.models.student import StudentProfile
        sp = (
            await db.execute(
                select(StudentProfile).where(StudentProfile.user_id == current_user.id)
            )
        ).scalar_one_or_none()
        if sp and sp.group_id:
            resolved_group_id = sp.group_id
        elif group_id:
            resolved_group_id = await _resolve_exact_group_id(db, group_id)
        # Always enforce active_only for students
        active_only = True
    else:
        if group_id:
            resolved_group_id = await _resolve_exact_group_id(db, group_id)
            if resolved_group_id is None:
                return []

    conditions = []
    if prompt_type:
        conditions.append(SpinPrompt.prompt_type == prompt_type)
    if active_only:
        conditions.append(SpinPrompt.is_active.is_(True))

    # 1. If assignment_id is specified, check assignment-scoped prompts first
    if assignment_id:
        stmt = (
            select(SpinPrompt)
            .where(*conditions, SpinPrompt.assignment_id == assignment_id)
            .order_by(asc(SpinPrompt.order_index), desc(SpinPrompt.created_at))
        )
        items = list((await db.execute(stmt)).scalars().all())
        if items:
            return items

    # 2. Strict group-scoped prompts (exact group UUID match)
    if resolved_group_id is not None:
        stmt = (
            select(SpinPrompt)
            .where(
                *conditions,
                SpinPrompt.group_id == resolved_group_id,
                SpinPrompt.assignment_id.is_(None),
            )
            .order_by(asc(SpinPrompt.order_index), desc(SpinPrompt.created_at))
        )
        items = list((await db.execute(stmt)).scalars().all())
        return items

    # 3. Students without a group receive empty list (no fake defaults, no other groups' prompts)
    if is_student:
        return []

    # 4. Teacher management view without group_id filter: return global (group_id IS NULL) prompts
    #    when active_only=True or fallback=False? For Teacher Manager ("All Cohorts"), return global prompts
    #    so teachers clearly distinguish global vs cohort-specific prompts.
    global_cond = list(conditions)
    global_cond.append(SpinPrompt.group_id.is_(None))
    global_cond.append(SpinPrompt.assignment_id.is_(None))

    stmt = (
        select(SpinPrompt)
        .where(*global_cond)
        .order_by(asc(SpinPrompt.order_index), desc(SpinPrompt.created_at))
    )
    return list((await db.execute(stmt)).scalars().all())


@router.post("", response_model=SpinPromptOut, status_code=status.HTTP_201_CREATED)
async def create_spin_prompt(
    body: SpinPromptCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """Teacher creates an individual speaking question or writing topic."""
    resolved_group_id = body.group_id
    if resolved_group_id:
        grp = await db.get(Group, resolved_group_id)
        if not grp:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Selected group not found")

    resolved_assignment_id = body.assignment_id
    if resolved_assignment_id:
        asgn = await db.get(Assignment, resolved_assignment_id)
        if not asgn:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Selected assignment not found")

    creator_id = await _resolve_creator_user_id(db, current_user)
    now = datetime.now(timezone.utc)
    prompt = SpinPrompt(
        prompt_type=body.prompt_type,
        text=body.text.strip(),
        category=body.category.strip() if body.category else None,
        group_id=resolved_group_id,
        assignment_id=resolved_assignment_id,
        created_by=creator_id,
        is_active=body.is_active,
        order_index=body.order_index,
        created_at=now,
        updated_at=now,
    )
    db.add(prompt)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        logger.warning("create_spin_prompt integrity error: %s", exc)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Could not save spin prompt due to invalid reference")
    await db.refresh(prompt)
    return prompt


@router.post("/bulk", response_model=list[SpinPromptOut], status_code=status.HTTP_201_CREATED)
async def bulk_create_spin_prompts(
    body: SpinPromptBulkCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Teacher bulk pastes multiple lines of questions or topics.
    Parses each line, strips leading numbering (e.g. '1. ', '• ', 'Q: '), and saves.
    """
    resolved_group_id = body.group_id
    if resolved_group_id:
        grp = await db.get(Group, resolved_group_id)
        if not grp:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Selected group not found")

    resolved_assignment_id = body.assignment_id
    if resolved_assignment_id:
        asgn = await db.get(Assignment, resolved_assignment_id)
        if not asgn:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Selected assignment not found")

    creator_id = await _resolve_creator_user_id(db, current_user)
    raw_lines = body.lines.split("\n")
    created_items: list[SpinPrompt] = []
    now = datetime.now(timezone.utc)

    for idx, line in enumerate(raw_lines):
        clean_line = line.strip()
        clean_text = re.sub(r"^(\d+[\.\)]|[•\-\*]|q\d+:?)\s*", "", clean_line, flags=re.IGNORECASE).strip()
        if len(clean_text) >= 3:
            p = SpinPrompt(
                prompt_type=body.prompt_type,
                text=clean_text,
                category=body.category.strip() if body.category else None,
                group_id=resolved_group_id,
                assignment_id=resolved_assignment_id,
                created_by=creator_id,
                is_active=True,
                order_index=idx,
                created_at=now,
                updated_at=now,
            )
            db.add(p)
            created_items.append(p)

    if not created_items:
        raise HTTPException(status_code=400, detail="No valid non-empty prompt lines were provided.")

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        logger.warning("bulk_create_spin_prompts integrity error: %s", exc)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Could not save bulk spin prompts")
    for item in created_items:
        await db.refresh(item)

    return created_items


@router.patch("/{prompt_id}", response_model=SpinPromptOut)
async def update_spin_prompt(
    prompt_id: uuid.UUID,
    body: SpinPromptUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """Teacher updates a prompt's text, category, active state, or order."""
    prompt = await db.get(SpinPrompt, prompt_id)
    if not prompt:
        raise HTTPException(status_code=404, detail="Spin prompt not found")

    if body.group_id is not None:
        grp = await db.get(Group, body.group_id)
        if not grp:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Selected group not found")
        prompt.group_id = body.group_id

    if body.assignment_id is not None:
        asgn = await db.get(Assignment, body.assignment_id)
        if not asgn:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Selected assignment not found")
        prompt.assignment_id = body.assignment_id

    if body.text is not None:
        prompt.text = body.text.strip()
    if body.category is not None:
        prompt.category = body.category.strip() or None
    if body.order_index is not None:
        prompt.order_index = body.order_index
    if body.is_active is not None:
        prompt.is_active = body.is_active

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        logger.warning("update_spin_prompt integrity error: %s", exc)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Could not update spin prompt")
    await db.refresh(prompt)
    return prompt


@router.delete("/{prompt_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_spin_prompt(
    prompt_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """Teacher deletes a spin prompt."""
    prompt = await db.get(SpinPrompt, prompt_id)
    if not prompt:
        raise HTTPException(status_code=404, detail="Spin prompt not found")

    await db.delete(prompt)
    await db.commit()
    return None


@router.post("/seed-defaults", response_model=dict[str, Any])
async def seed_default_spin_prompts(
    group_id: uuid.UUID | None = None,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_teacher),
):
    """
    Optional explicit teacher-triggered action to seed standard IELTS prompts
    into a selected group (deduplicated so repeated clicks never create duplicates).
    """
    if group_id is not None:
        grp = await db.get(Group, group_id)
        if not grp:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Selected group not found")

    creator_id = await _resolve_creator_user_id(db, current_user)

    existing_stmt = select(SpinPrompt.prompt_type, SpinPrompt.text).where(
        SpinPrompt.group_id == group_id if group_id is not None else SpinPrompt.group_id.is_(None),
        SpinPrompt.assignment_id.is_(None),
    )
    existing_pairs = {(pt, (txt or "").strip().lower()) for pt, txt in (await db.execute(existing_stmt)).all()}

    speaking_count = 0
    writing_count = 0

    for idx, (txt, cat) in enumerate(DEFAULT_SPEAKING_PROMPTS):
        if ("speaking", txt.strip().lower()) in existing_pairs:
            continue
        db.add(
            SpinPrompt(
                prompt_type="speaking",
                text=txt,
                category=cat,
                group_id=group_id,
                created_by=creator_id,
                is_active=True,
                order_index=idx,
            )
        )
        speaking_count += 1

    for idx, (txt, cat) in enumerate(DEFAULT_WRITING_PROMPTS):
        if ("writing", txt.strip().lower()) in existing_pairs:
            continue
        db.add(
            SpinPrompt(
                prompt_type="writing",
                text=txt,
                category=cat,
                group_id=group_id,
                created_by=creator_id,
                is_active=True,
                order_index=idx,
            )
        )
        writing_count += 1

    await db.commit()
    return {
        "success": True,
        "message": f"Successfully added {speaking_count} Speaking Questions and {writing_count} Writing Topics.",
        "speaking_prompts_seeded": speaking_count,
        "writing_prompts_seeded": writing_count,
    }
