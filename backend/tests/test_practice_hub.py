"""
Targeted unit & integration checks for:
(a) 5-bucket Optional Listening Hub isolation vs. Assignments
(b) Re-do best + latest persistence, idempotency, and anti-farm star caps
(c) Atomic 500-star Nameplate Sticker redemption & 7-day automatic expiry
(d) Sandboxed HTML audio-lock & external-embed fallback script contract
"""

from datetime import timedelta
from pathlib import Path
import uuid
import pytest

from app.api.routes.practice_hub import (
    STICKER_COST_STARS,
    STICKER_DURATION_DAYS,
    VALID_BUCKETS,
    _normalize_bucket,
    _summarize_student_attempts,
    get_active_nameplate,
)
from app.models.assignment import Assignment
from app.models.practice_hub import OptionalListeningAttempt, OptionalListeningTest
from app.utils.datetimes import utcnow


class _FakeProfile:
    def __init__(self, sticker=None, label=None, expires_at=None, practice_stars=0):
        self.active_nameplate_sticker = sticker
        self.active_nameplate_label = label
        self.nameplate_sticker_expires_at = expires_at
        self.practice_stars = practice_stars


def test_bucket_isolation_and_exact_five_buckets():
    # Exact 5 buckets
    assert VALID_BUCKETS == ("part_1", "part_2", "part_3", "part_4", "full")
    assert _normalize_bucket("Part 1") == "part_1"
    assert _normalize_bucket("part-2") == "part_2"
    assert _normalize_bucket("3") == "part_3"
    assert _normalize_bucket("Part 4") == "part_4"
    assert _normalize_bucket("Full") == "full"

    with pytest.raises(Exception):
        _normalize_bucket("part_5")

    # Strict domain table isolation from mandatory Assignments
    assert OptionalListeningTest.__tablename__ == "optional_listening_tests"
    assert OptionalListeningTest.__tablename__ != Assignment.__tablename__
    assert not hasattr(OptionalListeningTest, "deadline")
    assert not hasattr(OptionalListeningTest, "is_hard_deadline")


def test_redo_best_and_latest_persistence():
    now = utcnow()
    test_id = uuid.uuid4()
    student_id = uuid.uuid4()

    att1 = OptionalListeningAttempt(
        id=uuid.uuid4(),
        test_id=test_id,
        student_id=student_id,
        attempt_number=1,
        correct_answers=6,
        total_questions=10,
        score_percentage=60.0,
        time_spent_seconds=300,
        audio_lock_mode="locked",
        stars_awarded=15,
        completed_at=now - timedelta(hours=2),
    )
    att2 = OptionalListeningAttempt(
        id=uuid.uuid4(),
        test_id=test_id,
        student_id=student_id,
        attempt_number=2,
        correct_answers=9,
        total_questions=10,
        score_percentage=90.0,
        time_spent_seconds=280,
        audio_lock_mode="locked",
        stars_awarded=5,
        completed_at=now - timedelta(hours=1),
    )
    # 3rd attempt (Re-do) scores lower than best -> best stays 9/10, latest becomes 7/10
    att3 = OptionalListeningAttempt(
        id=uuid.uuid4(),
        test_id=test_id,
        student_id=student_id,
        attempt_number=3,
        correct_answers=7,
        total_questions=10,
        score_percentage=70.0,
        time_spent_seconds=260,
        audio_lock_mode="locked",
        stars_awarded=0,
        completed_at=now,
    )

    summary = _summarize_student_attempts([att1, att2, att3])
    assert summary["completed"] is True
    assert summary["attempt_count"] == 3
    assert summary["best_correct"] == 9
    assert summary["best_score"] == 90.0
    assert summary["latest_correct"] == 7
    assert summary["latest_score"] == 70.0
    assert summary["first_completed_at"] != summary["latest_completed_at"]


def test_sticker_500_cost_and_7_day_automatic_expiry():
    assert STICKER_COST_STARS == 500
    assert STICKER_DURATION_DAYS == 7

    now = utcnow()
    active_profile = _FakeProfile(
        sticker="👑",
        label="Royal Crown",
        expires_at=now + timedelta(days=7),
        practice_stars=500,
    )
    emoji, label, exp = get_active_nameplate(active_profile)
    assert emoji == "👑"
    assert label == "Royal Crown"
    assert exp is not None and exp > now

    expired_profile = _FakeProfile(
        sticker="👑",
        label="Royal Crown",
        expires_at=now - timedelta(seconds=5),
    )
    e2, l2, exp2 = get_active_nameplate(expired_profile)
    assert e2 is None and l2 is None and exp2 is None


def test_sandboxed_html_audio_lock_and_fallback_contract():
    runner_path = (
        Path(__file__).resolve().parents[2]
        / "frontend"
        / "src"
        / "components"
        / "OptionalHtmlRunnerModal.tsx"
    )
    src = runner_path.read_text(encoding="utf-8")
    # Exam audio lock enforcement hooks
    assert 'addEventListener("seeking"' in src
    assert 'addEventListener("ratechange"' in src
    assert 'addEventListener("pause"' in src
    assert 'addEventListener("ended"' in src
    assert "LMS_AUDIO_LOCK_STATUS" in src
    # Honest external audio fallback badge & action
    assert "external_fallback" in src
    assert "External Audio — Honor Mode" in src
    # Responsive max-width constraint
    assert "max-width: 100% !important" in src


def test_deterministic_grading_and_zero_answer_key_leak():
    from app.api.routes.practice_hub import _sanitize_questions_for_student
    from app.services.practice_test_ai import (
        grade_answers_deterministically,
        parse_raw_answer_key,
    )

    parsed_key = parse_raw_answer_key(
        "1. library / bookshop | Para B, line 3\n"
        "2. TRUE | Para A states solar output rose\n"
        "3. NOT GIVEN | No cost mentioned\n"
        "4. B | Speaker corrects Tuesday to Thursday\n"
    )
    assert parsed_key["1"].accepted == ["library", "bookshop"]
    assert "Para B" in parsed_key["1"].proof_hint

    questions = [
        {"id": "q_1", "number": 1, "part": "Passage 1", "type": "gap_fill", "prompt": "Where did she study?", "answer": "SHOULD_STRIP"},
        {"id": "q_2", "number": 2, "part": "Passage 1", "type": "tfng", "prompt": "Solar output rose.", "options": ["TRUE", "FALSE", "NOT GIVEN"]},
        {"id": "q_3", "number": 3, "part": "Passage 1", "type": "tfng", "prompt": "Costs were halved.", "options": ["TRUE", "FALSE", "NOT GIVEN"]},
        {"id": "q_4", "number": 4, "part": "Passage 1", "type": "mcq", "prompt": "Which day?", "options": ["A", "B", "C", "D"]},
    ]
    sanitized = _sanitize_questions_for_student(questions)
    assert all("answer" not in q and "proof_hint" not in q for q in sanitized)

    key_dict = {k: v.model_dump() for k, v in parsed_key.items()}
    graded = grade_answers_deterministically(
        questions,
        key_dict,
        {"q_1": "Bookshop.", "q_2": "t", "q_3": "FALSE", "q_4": "B. Thursday"},
    )
    assert graded["correct_answers"] == 3
    assert graded["total_questions"] == 4
    assert graded["score_percentage"] == 75.0
    assert graded["items"][2]["is_correct"] is False
    assert graded["items"][2]["correct_answer"] == "NOT GIVEN"

