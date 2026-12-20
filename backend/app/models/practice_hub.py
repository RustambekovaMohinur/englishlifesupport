from datetime import datetime
import uuid

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base_class import Base, TimestampMixin, UUIDPKMixin


class OptionalListeningTest(UUIDPKMixin, TimestampMixin, Base):
    """
    Optional Practice Hub item (strictly isolated from mandatory Assignments & deadline penalties).
    Organized into 5 exact buckets: part_1, part_2, part_3, part_4, full.
    """

    __tablename__ = "optional_listening_tests"

    title: Mapped[str] = mapped_column(String(255), nullable=False)
    bucket: Mapped[str] = mapped_column(String(32), nullable=False, index=True)  # part_1 | part_2 | part_3 | part_4 | full
    skill_type: Mapped[str] = mapped_column(String(32), default="listening", nullable=False, index=True)  # listening | reading
    group_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("groups.id", ondelete="SET NULL"), nullable=True, index=True
    )
    instructions: Mapped[str | None] = mapped_column(Text, nullable=True)
    html_content: Mapped[str] = mapped_column(Text, default="", nullable=False)
    file_original_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    total_questions: Mapped[int] = mapped_column(Integer, default=10, nullable=False)
    audio_lock_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # Structured Interactive Test Engine fields (answer_key_json is strictly server/teacher-only)
    passages_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    questions_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    answer_key_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    audio_file_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    audio_file_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    audio_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    explanation_video_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    explanation_video_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    explanation_video_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False, index=True)


class OptionalListeningAttempt(UUIDPKMixin, Base):
    """
    Immutable attempt history for Optional Practice Hub tests.
    Preserves 1st try and all Re-do attempts so both best and latest metrics are auditable.
    """

    __tablename__ = "optional_listening_attempts"

    test_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("optional_listening_tests.id", ondelete="CASCADE"), nullable=False, index=True
    )
    student_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("student_profiles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    attempt_number: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    correct_answers: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_questions: Mapped[int] = mapped_column(Integer, default=10, nullable=False)
    score_percentage: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    time_spent_seconds: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    audio_lock_mode: Mapped[str] = mapped_column(String(32), default="locked", nullable=False)
    stars_awarded: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    idempotency_key: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True, index=True)
    answers_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    review_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    completed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class PracticeStarLedger(UUIDPKMixin, Base):
    """
    Auditable, idempotent ledger for Practice Stars (strictly separated from formal assignment grades).
    """

    __tablename__ = "practice_star_ledger"

    student_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("student_profiles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    source_type: Mapped[str] = mapped_column(String(32), nullable=False, index=True)  # listening | reading | writing_challenge | sticker_redemption
    source_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    delta: Mapped[int] = mapped_column(Integer, nullable=False)
    reason: Mapped[str] = mapped_column(String(255), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(160), unique=True, nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class StickerRedemption(UUIDPKMixin, Base):
    """
    Transactional record of 500-Practice-Star Nameplate Sticker redemptions with 7-day expiry.
    """

    __tablename__ = "sticker_redemptions"

    student_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("student_profiles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sticker_code: Mapped[str] = mapped_column(String(64), nullable=False)
    sticker_emoji: Mapped[str] = mapped_column(String(32), nullable=False)
    sticker_label: Mapped[str] = mapped_column(String(64), nullable=False)
    cost_stars: Mapped[int] = mapped_column(Integer, default=500, nullable=False)
    redeemed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(160), unique=True, nullable=False, index=True)
