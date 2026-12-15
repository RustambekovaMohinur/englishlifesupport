from typing import Any
import uuid
from datetime import datetime

from pydantic import BaseModel, Field, field_validator

from app.models.assignment import AssignmentStatus


class VocabWordItem(BaseModel):
    id: uuid.UUID
    english_word: str
    translation: str
    example_sentence: str | None = None

    model_config = {"from_attributes": True}


class AssignmentCreate(BaseModel):
    group_id: uuid.UUID
    title: str = Field(min_length=2, max_length=255)
    description: str = Field(min_length=1)
    deadline: datetime
    is_hard_deadline: bool = False
    status: AssignmentStatus = AssignmentStatus.DRAFT
    order_index: int = 0
    prerequisite_id: uuid.UUID | None = None
    unlock_at: datetime | None = None
    day_offset: int | None = None

    @field_validator("prerequisite_id", mode="before")
    @classmethod
    def parse_prereq_id(cls, v: Any) -> uuid.UUID | None:
        if v is None or v == "" or str(v).strip() in ("", "null", "none"):
            return None
        if isinstance(v, uuid.UUID):
            return v
        try:
            return uuid.UUID(str(v).strip())
        except Exception:
            raise ValueError("Invalid prerequisite_id UUID format")


class AssignmentUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=2, max_length=255)
    description: str | None = None
    deadline: datetime | None = None
    is_hard_deadline: bool | None = None
    group_id: uuid.UUID | None = None
    status: AssignmentStatus | None = None
    order_index: int | None = None
    prerequisite_id: uuid.UUID | None = None
    unlock_at: datetime | None = None
    day_offset: int | None = None

    @field_validator("prerequisite_id", "group_id", mode="before")
    @classmethod
    def parse_optional_uuids(cls, v: Any) -> uuid.UUID | None:
        if v is None or v == "" or str(v).strip() in ("", "null", "none"):
            return None
        if isinstance(v, uuid.UUID):
            return v
        try:
            return uuid.UUID(str(v).strip())
        except Exception:
            raise ValueError("Invalid UUID format")


class AssignmentImageOut(BaseModel):
    id: uuid.UUID
    file_path: str
    original_name: str
    file_size: int
    order_index: int = 0
    created_at: datetime

    model_config = {"from_attributes": True}


class AssignmentCommentCreate(BaseModel):
    content: str = Field(min_length=1, max_length=2000)


class AssignmentCommentUpdate(BaseModel):
    content: str = Field(min_length=1, max_length=2000)


class AssignmentCommentOut(BaseModel):
    id: uuid.UUID
    assignment_id: uuid.UUID
    user_id: uuid.UUID
    content: str
    created_at: datetime
    updated_at: datetime | None = None
    likes: int = 0
    liked_by_users: list[str] = []
    is_liked_by_me: bool = False
    user_name: str | None = None
    user_full_name: str | None = None
    user_role: str
    user_avatar_url: str | None = None
    avatar_url: str | None = None

    model_config = {"from_attributes": True}


class AssignmentOut(BaseModel):
    id: uuid.UUID
    group_id: uuid.UUID
    group_name: str
    title: str
    description: str
    deadline: datetime
    is_hard_deadline: bool = False
    status: str
    file_url: str | None = None
    file_original_name: str | None = None
    vocab_words: list[VocabWordItem] = []
    images: list[AssignmentImageOut] = []
    created_at: datetime
    submission_count: int = 0
    comment_count: int = 0
    order_index: int = 0
    cycle_number: int = 1
    prerequisite_id: uuid.UUID | None = None
    parent_digest_sent: bool = False
    parent_notification_sent: bool = False
    parent_notifications_sent_count: int = 0
    unlock_at: datetime | None = None
    day_offset: int | None = None
    is_locked: bool = False
    is_challenge: bool = False
    is_mock: bool = False
    lr_module_type: str | None = None
    is_writing_mock: bool = False
    mock_task_type: str | None = None
    mock_timed: bool | None = None
    mock_duration_minutes: int | None = None
    target_student_ids: list[str] = []
    has_explanation_video: bool = False
    explanation_video_name: str | None = None
    explanation_video_url: str | None = None
    sequence_track: str | None = None
    sequence_number: int | None = None

    model_config = {"from_attributes": True}


class AssignmentForStudent(BaseModel):
    id: uuid.UUID
    title: str
    description: str
    deadline: datetime
    is_hard_deadline: bool = False
    status: str
    file_url: str | None = None
    file_original_name: str | None = None
    vocab_words: list[VocabWordItem] = []
    images: list[AssignmentImageOut] = []
    is_past_deadline: bool = False
    is_overdue: bool = False
    is_late: bool = False
    submission_status: str | None = None  # None if not yet submitted
    score: int | None = None
    stars: int | None = None
    feedback: str | None = None
    submission_id: uuid.UUID | None = None
    order_index: int = 0
    cycle_number: int = 1
    prerequisite_id: uuid.UUID | None = None
    unlock_at: datetime | None = None
    day_offset: int | None = None
    is_locked: bool = False
    is_challenge: bool = False
    is_mock: bool = False
    lr_module_type: str | None = None
    is_writing_mock: bool = False
    mock_task_type: str | None = None
    mock_timed: bool | None = None
    mock_duration_minutes: int | None = None
    target_student_ids: list[str] = []
    has_explanation_video: bool = False
    explanation_video_name: str | None = None
    explanation_video_url: str | None = None
    explanation_video_unlocked: bool = False
    sequence_track: str | None = None
    sequence_number: int | None = None
    lock_reason: str | None = None
    is_exempted: bool = False
    unlocked_by_teacher: bool = False
    prerequisite_title: str | None = None
    comment_count: int = 0
    detailed_status: str | None = "OVERDUE / PENDING_LATE"  # e.g. 'SUBMITTED_LATE', 'OVERDUE / PENDING_LATE', 'COMPLETED_ON_TIME'
    group_id: uuid.UUID | None = None
    group_name: str | None = None
    created_at: datetime | None = None
    is_suspicious: bool = False
    similarity_score: float | None = None
    flag_reason: str | None = None

    model_config = {"from_attributes": True}


class SpinPromptCreate(BaseModel):
    prompt_type: str = Field(pattern="^(speaking|writing)$")
    text: str = Field(min_length=3, max_length=2000)
    category: str | None = None
    group_id: uuid.UUID | None = None
    assignment_id: uuid.UUID | None = None
    order_index: int = 0
    is_active: bool = True

    @field_validator("group_id", "assignment_id", mode="before")
    @classmethod
    def parse_optional_uuids(cls, v: Any) -> uuid.UUID | None:
        if v is None or v == "" or str(v).strip() in ("", "null", "none"):
            return None
        if isinstance(v, uuid.UUID):
            return v
        try:
            return uuid.UUID(str(v).strip())
        except Exception:
            raise ValueError("Invalid UUID format")


class SpinPromptBulkCreate(BaseModel):
    prompt_type: str = Field(pattern="^(speaking|writing)$")
    lines: str = Field(min_length=3, description="Multiple prompt lines separated by newlines")
    category: str | None = None
    group_id: uuid.UUID | None = None
    assignment_id: uuid.UUID | None = None

    @field_validator("group_id", "assignment_id", mode="before")
    @classmethod
    def parse_optional_uuids(cls, v: Any) -> uuid.UUID | None:
        if v is None or v == "" or str(v).strip() in ("", "null", "none"):
            return None
        if isinstance(v, uuid.UUID):
            return v
        try:
            return uuid.UUID(str(v).strip())
        except Exception:
            raise ValueError("Invalid UUID format")


class SpinPromptUpdate(BaseModel):
    text: str | None = Field(default=None, min_length=3, max_length=2000)
    category: str | None = None
    group_id: uuid.UUID | None = None
    assignment_id: uuid.UUID | None = None
    order_index: int | None = None
    is_active: bool | None = None

    @field_validator("group_id", "assignment_id", mode="before")
    @classmethod
    def parse_optional_uuids(cls, v: Any) -> uuid.UUID | None:
        if v is None or v == "" or str(v).strip() in ("", "null", "none"):
            return None
        if isinstance(v, uuid.UUID):
            return v
        try:
            return uuid.UUID(str(v).strip())
        except Exception:
            raise ValueError("Invalid UUID format")


class SpinPromptOut(BaseModel):
    id: uuid.UUID
    prompt_type: str
    text: str
    category: str | None = None
    group_id: uuid.UUID | None = None
    assignment_id: uuid.UUID | None = None
    created_by: uuid.UUID | None = None
    order_index: int = 0
    is_active: bool = True
    created_at: datetime | None = None
    updated_at: datetime | None = None

    model_config = {"from_attributes": True}
