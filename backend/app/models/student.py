from datetime import datetime
import uuid

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship, synonym

from app.db.base_class import Base, TimestampMixin, UUIDPKMixin


class StudentProfile(UUIDPKMixin, TimestampMixin, Base):
    __tablename__ = "student_profiles"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False
    )
    full_name: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    group_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("groups.id", ondelete="SET NULL"), nullable=True, index=True
    )
    total_stars: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_lightning: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    practice_stars: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    active_nameplate_sticker: Mapped[str | None] = mapped_column(String(32), nullable=True)
    active_nameplate_label: Mapped[str | None] = mapped_column(String(64), nullable=True)
    nameplate_sticker_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    bio: Mapped[str | None] = mapped_column(String, nullable=True)
    avatar_url: Mapped[str | None] = mapped_column(String(512), nullable=True)

    # Parent notification bot fields
    parent_phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    parent_telegram_chat_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    parent_telegram_id = synonym("parent_telegram_chat_id")
    parent_telegram_username: Mapped[str | None] = mapped_column(String(255), nullable=True)
    parent_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    parent_linked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_parent_digest_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    weekly_badge: Mapped[str | None] = mapped_column(String(16), nullable=True)
    badge_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Premium & Social Ecosystem fields
    is_premium: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    premium_plan: Mapped[str] = mapped_column(String(32), default="free", nullable=False)
    premium_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    custom_badge: Mapped[str | None] = mapped_column(String(16), nullable=True)
    profile_bg_theme: Mapped[str] = mapped_column(String(64), default="default", nullable=False)
    can_write_notes: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    can_private_chat: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    can_create_groups: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    user: Mapped["User"] = relationship(back_populates="student_profile")
    group: Mapped["Group | None"] = relationship(back_populates="students")
    submissions: Mapped[list["Submission"]] = relationship(back_populates="student", cascade="all, delete-orphan")

    @property
    def telegram_username(self) -> str | None:
        return self.phone

    @telegram_username.setter
    def telegram_username(self, value: str | None) -> None:
        self.phone = value

    @property
    def is_parent_linked(self) -> bool:
        return bool(self.parent_telegram_chat_id)

