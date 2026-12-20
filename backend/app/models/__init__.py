from app.models.payment import (  # noqa: F401
    PaymentTransaction,
)
from app.models.chat import (  # noqa: F401
    PrivateMessage,
    AIChatMessage,
)
from app.models.file_blob import FileBlob  # noqa: F401
from app.models.social import (  # noqa: F401
    PublicNote,
    NoteLike,
    StudyGroup,
    StudyGroupMember,
)
"""
Import every model module here so that:
1. `Base.metadata` (used by Alembic autogenerate) knows about all tables.
2. SQLAlchemy can resolve the string-based relationship() references
   between models regardless of import order elsewhere in the app.
"""
from app.db.base_class import Base  # noqa: F401
from app.models.user import User, UserRole  # noqa: F401
from app.models.refresh_token import RefreshToken  # noqa: F401
from app.models.teacher import TeacherProfile  # noqa: F401
from app.models.group import Group, EnglishLevel  # noqa: F401
from app.models.student import StudentProfile  # noqa: F401
from app.models.practice_hub import (  # noqa: F401
    OptionalListeningAttempt,
    OptionalListeningTest,
    PracticeStarLedger,
    StickerRedemption,
)
from app.models.notification import ParentHomeworkNotification  # noqa: F401
from app.models.curriculum import CurriculumTemplate, CurriculumItem  # noqa: F401
from app.models.assignment import Assignment, AssignmentComment, AssignmentImage, SpinPrompt  # noqa: F401
from app.models.feedback import FeedbackLike, FeedbackReply, PlatformFeedback  # noqa: F401
from app.models.submission import (  # noqa: F401
    Submission,
    SubmissionComment,
    SubmissionCorrection,
    SubmissionStatus,
)
from app.models.grade import Grade  # noqa: F401
from app.models.submission_ai_feedback import (  # noqa: F401
    AIEvaluationStatus,
    SubmissionAIFeedback,
)
from app.models.vocabulary import (  # noqa: F401
    VocabularyAnswer,
    VocabularyAssignment,
    VocabularyAttempt,
    VocabularyWord,
)
from app.models.gamification import (  # noqa: F401
    Achievement,
    FreePass,
    StarTransaction,
    StarTransactionReason,
    StudentOfTheWeek,
    StudentStreak,
    StudentXP,
    TaskLockOverride,
    XPTransaction,
)
from app.models.wordlist import (  # noqa: F401
    WordlistItem,
    WordlistQuizAttempt,
    WordlistSet,
)
from app.models.mistake_bank import StudentMistake  # noqa: F401

__all__ = [
    "Base",
    "User",
    "UserRole",
    "RefreshToken",
    "TeacherProfile",
    "Group",
    "EnglishLevel",
    "StudentProfile",
    "ParentHomeworkNotification",
    "CurriculumTemplate",
    "CurriculumItem",
    "Assignment",
    "AssignmentComment",
    "AssignmentImage",
    "PlatformFeedback",
    "FeedbackReply",
    "FeedbackLike",
    "Submission",
    "SubmissionStatus",
    "SubmissionCorrection",
    "SubmissionComment",
    "Grade",
    "VocabularyAssignment",
    "VocabularyWord",
    "VocabularyAttempt",
    "VocabularyAnswer",
    "StarTransaction",
    "StarTransactionReason",
    "FreePass",
    "StudentStreak",
    "StudentXP",
    "XPTransaction",
    "Achievement",
    "TaskLockOverride",
    "StudentOfTheWeek",
    "WordlistSet",
    "WordlistItem",
    "WordlistQuizAttempt",
    "PublicNote",
    "PrivateMessage",
    "AIChatMessage",
    "PaymentTransaction",
    "NoteLike",
    "StudyGroup",
    "StudyGroupMember",
    "FileBlob",
    "StudentMistake",
]
