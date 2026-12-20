import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field, field_validator


class StudentGroupBrief(BaseModel):
    id: uuid.UUID
    name: str
    english_level: str

    model_config = {"from_attributes": True}


class StudentOut(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    email: str
    username: str = ""
    full_name: str
    phone: str | None = None
    telegram_username: str | None = None
    bio: str | None = None
    weekly_badge: str | None = None
    badge_expires_at: str | None = None
    is_active: bool
    approval_status: str = "approved"
    total_stars: int
    total_lightning: int = 0
    group: StudentGroupBrief | None = None
    created_at: datetime
    parent_phone: str | None = None
    parent_telegram_chat_id: str | None = None
    parent_telegram_id: str | None = None
    parent_telegram_username: str | None = None
    parent_name: str | None = None
    parent_linked_at: datetime | None = None
    last_parent_digest_sent_at: datetime | None = None
    is_parent_linked: bool = False
    is_premium: bool = False
    premium_plan: str = "free"
    premium_expires_at: datetime | None = None
    custom_badge: str | None = None
    profile_bg_theme: str = "default"
    can_write_notes: bool = False
    can_private_chat: bool = False
    can_create_groups: bool = False

    model_config = {"from_attributes": True}


class StudentListItem(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID | None = None
    full_name: str
    email: str
    username: str = ""
    phone: str | None = None
    telegram_username: str | None = None
    is_active: bool = True
    approval_status: str = "approved"
    total_stars: int = 0
    total_lightning: int = 0
    practice_stars: int = 0
    active_nameplate_sticker: str | None = None
    active_nameplate_label: str | None = None
    nameplate_sticker_expires_at: datetime | None = None
    avatar_url: str | None = None
    group_id: uuid.UUID | None = None
    group_name: str | None = "Unassigned"
    level: str | None = None
    created_at: datetime | None = None
    completed_assignments_count: int = 0
    total_assignments_count: int = 0
    overall_completion_percentage: int = 0
    total_active_tasks: int = 0
    completed_tasks: int = 0
    cycle_progress_percentage: int = 0
    cycle_completed_tasks: int = 0
    cycle_total_tasks: int = 0
    group: StudentGroupBrief | None = None
    parent_phone: str | None = None
    parent_telegram_chat_id: str | None = None
    parent_telegram_id: str | None = None
    parent_telegram_username: str | None = None
    parent_name: str | None = None
    parent_linked_at: datetime | None = None
    last_parent_digest_sent_at: datetime | None = None
    is_parent_linked: bool = False

    model_config = {"from_attributes": True}


class StudentUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    bio: str | None = Field(default=None, max_length=2000)
    group_id: uuid.UUID | None = None
    parent_phone: str | None = Field(default=None, max_length=32)
    parent_telegram_id: str | None = Field(default=None, max_length=64)
    parent_telegram_chat_id: str | None = Field(default=None, max_length=64)
    parent_name: str | None = Field(default=None, max_length=255)

    @field_validator("group_id", mode="before")
    @classmethod
    def parse_group_id(cls, v: Any) -> uuid.UUID | None:
        if v is None or v == "" or str(v).strip() in ("", "null", "none"):
            return None
        if isinstance(v, uuid.UUID):
            return v
        try:
            return uuid.UUID(str(v).strip())
        except Exception:
            raise ValueError("Invalid group_id UUID format")
    is_premium: bool | None = None
    premium_plan: str | None = Field(default=None, max_length=32)
    premium_expires_at: datetime | None = None
    custom_badge: str | None = Field(default=None, max_length=16)
    profile_bg_theme: str | None = Field(default=None, max_length=64)
    can_write_notes: bool | None = None
    can_private_chat: bool | None = None
    can_create_groups: bool | None = None


class StudentStatusUpdate(BaseModel):
    is_active: bool


class StudentPlacementUpdate(BaseModel):
    group_id: uuid.UUID | None = None

    @field_validator("group_id", mode="before")
    @classmethod
    def parse_group_id(cls, v: Any) -> uuid.UUID | None:
        if v is None or v == "" or str(v).strip() in ("", "null", "none"):
            return None
        if isinstance(v, uuid.UUID):
            return v
        try:
            return uuid.UUID(str(v).strip())
        except Exception:
            raise ValueError("Invalid group_id UUID format")



class StudentApprovalAction(BaseModel):
    action: str = Field(description="approve or reject")


class PendingStudentItem(BaseModel):
    id: uuid.UUID
    first_name: str
    last_name: str
    username: str
    telegram_username: str | None = None
    group_id: uuid.UUID | None = None
    group_name: str | None = None
    english_level: str | None = None
    approval_status: str = "PENDING"
    created_at: datetime | None = None

    model_config = {"from_attributes": True}


class PaginatedPendingStudents(BaseModel):
    items: list[PendingStudentItem]
    page: int
    page_size: int
    total: int
    total_pages: int = 0


class ApprovedStudentData(BaseModel):
    id: uuid.UUID
    first_name: str
    last_name: str
    username: str
    group_id: uuid.UUID | None = None
    group_name: str | None = None
    english_level: str | None = None
    approval_status: str = "APPROVED"
    is_active: bool = True


class ApproveStudentResponse(BaseModel):
    success: bool = True
    message: str = "Student approved successfully."
    student: ApprovedStudentData


class RejectedStudentData(BaseModel):
    id: uuid.UUID
    approval_status: str = "REJECTED"
    is_active: bool = False


class RejectStudentResponse(BaseModel):
    success: bool = True
    message: str = "Student rejected successfully."
    student: RejectedStudentData


class PaginatedStudents(BaseModel):
    items: list[StudentListItem]
    total: int
    page: int
    page_size: int

class StudentStatsOut(BaseModel):
    total_assignments: int
    completed_assignments: int
    completion_percentage: float | int
    completion_percent: float | int = 0.0
    progress_percent: float = 0.0



class StudentHistoryItem(BaseModel):
    assignment_id: uuid.UUID
    title: str
    assignment_type: str = "assignment"
    assigned_date: datetime
    deadline: datetime
    completion_percentage: int
    submission_id: uuid.UUID | None = None
    submission_status: str | None = None
    submitted_at: datetime | None = None
    score: int | None = None
    feedback: str | None = None
    stars_earned: int = 0
    text_answer: str | None = None
    file_original_name: str | None = None
    vocab_score: float | None = None
    vocab_attempt_count: int | None = None
    is_locked: bool = False
    lock_reason: str | None = None
    is_exempted: bool = False
    unlocked_by_teacher: bool = False
    prerequisite_id: uuid.UUID | None = None
    prerequisite_title: str | None = None
    is_suspicious: bool = False
    similarity_score: float | None = None
    duplicate_of_submission_id: uuid.UUID | None = None
    flag_reason: str | None = None


class StudentWordlistProgressItem(BaseModel):
    set_id: uuid.UUID
    title: str
    group_name: str | None = None
    total_words: int = 0
    is_mastered: bool = False
    best_score: int | None = None
    best_time_seconds: int | None = None
    attempts_count: int = 0
    last_attempt_at: datetime | None = None

    class Config:
        from_attributes = True


class PeerProfileOut(BaseModel):
    id: uuid.UUID
    full_name: str
    username: str
    avatar_url: str | None = None
    bio: str | None = None
    group_name: str | None = None
    level: str | None = None
    total_stars: int = 0
    total_lightning: int = 0
    total_assignments_completed: int = 0
    total_vocabulary_completed: int = 0
    weekly_badge: str | None = None

    class Config:
        from_attributes = True


class StudentHistoryOut(BaseModel):
    student_id: uuid.UUID
    full_name: str
    username: str
    telegram_username: str | None = None
    level: str | None = None
    group_name: str | None = None
    total_stars: int = 0
    total_lightning: int = 0
    cycle_completed_tasks: int = 0
    cycle_total_tasks: int = 0
    cycle_progress_percentage: int = 0
    active_assignments: list[StudentHistoryItem] = Field(default_factory=list)
    past_cycles: list[Any] = Field(default_factory=list)
    history: list[StudentHistoryItem] = Field(default_factory=list)
    total_vocabulary_words: int = 0
    mastered_vocabulary_words: int = 0
    mastered_vocabulary_sets: int = 0
    parent_phone: str | None = None
    parent_phone: str | None = None
    parent_telegram_chat_id: str | None = None
    parent_telegram_id: str | None = None
    parent_telegram_username: str | None = None
    parent_name: str | None = None
    parent_linked_at: datetime | None = None
    last_parent_digest_sent_at: datetime | None = None
    is_parent_linked: bool = False


class ParentLinkInfo(BaseModel):
    student_id: uuid.UUID
    bot_username: str
    telegram_link: str
    is_parent_linked: bool = False
    parent_phone: str | None = None
    parent_telegram_chat_id: str | None = None
    parent_telegram_id: str | None = None
    parent_telegram_username: str | None = None
    parent_name: str | None = None
    parent_linked_at: datetime | None = None
    last_parent_digest_sent_at: datetime | None = None


class SendParentDigestResponse(BaseModel):
    success: bool
    message: str
    recipient_chat_id: str | None = None
    digest_preview: str | None = None


class StudentLinkInfo(BaseModel):
    student_id: uuid.UUID
    bot_username: str
    telegram_link: str
    is_student_linked: bool = False
    can_link_student: bool = False
    premium_plan: str = "free"
    student_telegram_chat_id: str | None = None

