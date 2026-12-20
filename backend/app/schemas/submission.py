import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field


class GradeOut(BaseModel):
    id: uuid.UUID
    score: int
    feedback: str | None
    stars: int
    graded_at: datetime

    model_config = {"from_attributes": True}


class SubmissionCorrectionCreate(BaseModel):
    selected_text: str = Field(min_length=1)
    correction: str = Field(min_length=1)
    comment: str | None = None
    error_type: str | None = Field(default=None, max_length=50)


class SubmissionCorrectionOut(BaseModel):
    id: uuid.UUID
    submission_id: uuid.UUID
    teacher_id: uuid.UUID
    selected_text: str
    correction: str
    comment: str | None = None
    error_type: str | None = None
    created_at: datetime

    model_config = {"from_attributes": True}


class SubmissionCommentCreate(BaseModel):
    comment: str = Field(min_length=1, max_length=2000)


class SubmissionCommentOut(BaseModel):
    id: uuid.UUID
    submission_id: uuid.UUID
    teacher_id: uuid.UUID
    comment: str
    created_at: datetime

    model_config = {"from_attributes": True}


class SubmissionImageOut(BaseModel):
    id: uuid.UUID
    file_path: str
    original_name: str
    file_size: int
    order_index: int = 0
    created_at: datetime
    url: str | None = None
    file_url: str | None = None

    model_config = {"from_attributes": True}


class SubmissionAIFeedbackOut(BaseModel):
    id: uuid.UUID
    submission_id: uuid.UUID
    assignment_type: str
    band_score: float | None = None
    scaled_score_10: float | None = None
    overall_feedback: str | None = None
    criteria_scores: dict[str, Any] | None = None
    strengths: list[str] | None = None
    areas_for_improvement: list[str] | None = None
    detailed_corrections: list[dict[str, Any]] | None = None
    transcription: str | None = None
    status: str
    error_message: str | None = None
    created_at: datetime
    updated_at: datetime

class VocabAttemptOut(BaseModel):
    percentage: float
    best_percentage: float = 0.0
    attempt_count: int = 1
    correct_answers: int = 0
    total_questions: int = 0
    is_completed: bool = True
    completed_at: datetime | None = None

    model_config = {"from_attributes": True}


class SubmissionOut(BaseModel):
    id: uuid.UUID
    assignment_id: uuid.UUID
    assignment_title: str
    student_id: uuid.UUID
    student_name: str
    text_answer: str | None
    proofs_notes: str | None = None
    file_url: str | None
    file_original_name: str | None
    images: list[SubmissionImageOut] = []
    attachments: list[SubmissionImageOut] = []
    status: str
    is_late: bool = False
    is_relevant: bool = True
    submitted_at: datetime
    grade: GradeOut | None = None
    ai_feedback: SubmissionAIFeedbackOut | None = None
    vocab_attempt: VocabAttemptOut | None = None
    corrections: list[SubmissionCorrectionOut] = []
    comments: list[SubmissionCommentOut] = []

    # Anti-cheat duplicate detection fields
    image_hash: str | None = None
    file_sha256: str | None = None
    is_suspicious: bool = False
    similarity_score: float | None = None
    duplicate_of_submission_id: uuid.UUID | None = None
    flag_reason: str | None = None
    original_student_name: str | None = None

    # Submission Integrity Shield & AI Examiner evaluation
    tab_switch_count: int = 0
    ai_evaluation_json: str | None = None
    ai_grade_suggested: float | None = None
    ai_evaluated_at: datetime | None = None

    # AI Speaking Examiner & Transcription
    audio_transcript: str | None = None
    speaking_metrics_json: str | None = None
    ai_speaking_evaluation_json: str | None = None

    # Dynamic Task Verification Token & Anti-Tamper Shield
    verification_code: str | None = None
    verification_code_matched: bool | None = None
    tampering_detected: bool = False

    model_config = {"from_attributes": True}


class PaginatedSubmissions(BaseModel):
    items: list[SubmissionOut]
    total: int
    page: int
    page_size: int


class GradeCreate(BaseModel):
    score: int = Field(ge=0, le=10)
    feedback: str | None = Field(default=None, max_length=2000)
    stars: int = Field(ge=0, le=100, default=5)


class SubmissionCompareItem(BaseModel):
    submission_id: uuid.UUID
    student_id: uuid.UUID
    student_name: str
    assignment_id: uuid.UUID
    assignment_title: str
    submitted_at: datetime
    image_urls: list[str] = []
    file_url: str | None = None
    file_original_name: str | None = None
    text_answer: str | None = None
    image_hash: str | None = None
    file_sha256: str | None = None


class DuplicateCompareOut(BaseModel):
    current: SubmissionCompareItem
    original: SubmissionCompareItem | None = None
    similarity_score: float = 0.0
    flag_reason: str | None = None
    is_suspicious: bool = False


class MarkCheatedRequest(BaseModel):
    penalty_stars: int = Field(default=15, ge=0, le=100)
    note: str | None = Field(default=None, max_length=1000)


