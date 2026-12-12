import uuid

import sqlalchemy as sa
from sqlalchemy import Boolean, ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base_class import Base, TimestampMixin, UUIDPKMixin


class StudentMistake(UUIDPKMixin, TimestampMixin, Base):
    __tablename__ = "student_mistakes"

    student_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("student_profiles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    assignment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assignments.id", ondelete="SET NULL"), nullable=True, index=True
    )
    skill: Mapped[str] = mapped_column(String(32), default="grammar", server_default=sa.text("'grammar'"), nullable=False)
    topic: Mapped[str | None] = mapped_column(String(120), nullable=True)
    mistake_text: Mapped[str] = mapped_column(Text, nullable=False)
    correction_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    explanation: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_mastered: Mapped[bool] = mapped_column(Boolean, default=False, server_default=sa.text("false"), nullable=False, index=True)
    practice_count: Mapped[int] = mapped_column(Integer, default=0, server_default=sa.text("0"), nullable=False)
