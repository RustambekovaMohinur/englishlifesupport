"""
AI-Assisted Reading & Listening Test Importer, Deterministic Grading Engine,
and Mistake-Only AI Error Analyzer for English Life Support.

Key guarantees:
1. Strict Pydantic validation for extracted passages, questions, and answer keys.
2. Answer keys and raw source HTML are NEVER leaked to student-facing payloads.
3. Deterministic server-side grading against authoritative teacher answer keys.
4. AI error analysis runs STRICTLY on incorrect/missed items (never invokes IELTS Writing Task 1 rubrics).
"""

from __future__ import annotations

import html as html_lib
import json
import logging
import re
from typing import Any, Literal

import httpx
from pydantic import BaseModel, Field

from app.services.ai_examiner import (
    DEFAULT_GEMINI_MODEL,
    SUPPORTED_FALLBACK_MODELS,
    get_gemini_api_key,
)

logger = logging.getLogger("app.services.practice_test_ai")

QuestionType = Literal["gap_fill", "tfng", "ynng", "mcq", "matching"]


class PassageItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    label: str = Field(default="Passage 1", max_length=64)
    title: str = Field(default="", max_length=255)
    content: str = Field(default="")


class QuestionItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    number: int = Field(..., ge=1, le=200)
    part: str = Field(default="Part 1", max_length=64)
    type: QuestionType = Field(default="gap_fill")
    prompt: str = Field(..., min_length=1)
    options: list[str] = Field(default_factory=list)
    group_instruction: str = Field(default="", max_length=400)
    word_limit: str = Field(default="", max_length=80)


class AnswerKeyEntry(BaseModel):
    accepted: list[str] = Field(default_factory=list)
    proof_hint: str = Field(default="", max_length=500)


class ExtractedTestPayload(BaseModel):
    title: str = Field(default="", max_length=255)
    skill_type: Literal["reading", "listening"] = Field(default="reading")
    instructions: str = Field(default="", max_length=600)
    passages: list[PassageItem] = Field(default_factory=list)
    questions: list[QuestionItem] = Field(default_factory=list)
    answer_key: dict[str, AnswerKeyEntry] = Field(default_factory=dict)
    embedded_audio_detected: bool = False
    embedded_audio_mime: str | None = None
    embedded_audio_size_bytes: int = 0
    embedded_audio_url: str | None = None
    extracted_audio_path: str | None = None
    extracted_audio_name: str | None = None
    ai_used: bool = False
    warnings: list[str] = Field(default_factory=list)


def extract_embedded_audio_from_html(raw_html: str) -> tuple[bytes | None, str | None, str | None]:
    """
    Safely inspects an uploaded .html worksheet for embedded audio BEFORE stripping scripts/media:
    1) Checks for inline base64 data URI: data:audio/<type>;base64,<payload>
    2) Checks for external <audio src="https://..."> or <source src="https://...">
    Returns (audio_bytes, mime_type, external_audio_url).
    """
    import base64

    if not raw_html:
        return None, None, None

    # 1. Inline base64 audio data URI (handles <audio src>, <source src>, or JS string literals)
    b64_match = re.search(
        r"data:(audio/[a-zA-Z0-9.+-]+)(?:;[a-zA-Z0-9=._-]+)*;base64,([A-Za-z0-9+/=\s]{100,})",
        raw_html,
        flags=re.IGNORECASE,
    )
    if b64_match:
        mime = b64_match.group(1).lower().strip()
        b64_str = re.sub(r"\s+", "", b64_match.group(2))
        try:
            audio_bytes = base64.b64decode(b64_str, validate=False)
            if audio_bytes and len(audio_bytes) >= 64:
                return audio_bytes, mime, None
        except Exception as exc:
            logger.warning("Failed to decode embedded base64 audio: %s", type(exc).__name__)

    # 2. External audio URL in <audio> or <source>
    url_match = re.search(
        r"<(?:audio|source)[^>]+src=[\"'](https?://[^\"']+)[\"']",
        raw_html,
        flags=re.IGNORECASE,
    )
    if url_match:
        return None, None, url_match.group(1).strip()

    return None, None, None


def strip_base64_data_uris(raw: str) -> str:
    """Strips heavy base64 data URIs ONLY from the text-extraction copy sent to AI."""
    if not raw:
        return ""
    return re.sub(
        r"data:(?:audio|video|image|font|application)/[a-zA-Z0-9.+-]+(?:;[^,;\"'\s]+)*;base64,[A-Za-z0-9+/=\s]+",
        "[EMBEDDED_MEDIA]",
        raw,
        flags=re.IGNORECASE,
    )


def extract_text_from_pdf_bytes(raw_bytes: bytes) -> str:
    """Safely extracts plain text from an uploaded PDF file using pypdf."""
    import io
    try:
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(raw_bytes))
        pages = []
        for page in reader.pages[:25]:
            txt = (page.extract_text() or "").strip()
            if txt:
                pages.append(txt)
        return "\n\n".join(pages).strip()
    except Exception as exc:
        logger.warning("PDF text extraction failed: %s", type(exc).__name__)
        return ""


def _detect_skill_type(clean_text: str, fallback: str) -> Literal["reading", "listening"]:
    lower = (clean_text or "").lower()[:2500]
    listen_hits = sum(1 for k in ("listening", "audio", "speaker", "recording", "part 1", "part 2", "part 3", "part 4", "section 1") if k in lower)
    read_hits = sum(1 for k in ("reading passage", "passage 1", "passage 2", "paragraph a", "paragraph b", "true / false / not given", "yes / no / not given") if k in lower)
    if listen_hits > read_hits:
        return "listening"
    if read_hits > listen_hits:
        return "reading"
    return "reading" if fallback == "reading" else "listening"


def strip_html_to_clean_text(raw: str) -> str:
    """Safely extracts clean readable text from uploaded HTML without executing scripts or sending base64 blobs."""
    if not raw:
        return ""
    text = strip_base64_data_uris(raw)
    # Remove script, style, noscript blocks completely
    text = re.sub(r"<(script|style|noscript)[^>]*>[\s\S]*?</\1>", "\n", text, flags=re.IGNORECASE)
    # Replace input placeholders with visible blank markers so AI sees gap-fills
    text = re.sub(r"<input[^>]*>", " [_____] ", text, flags=re.IGNORECASE)
    # Convert block tags to newlines
    text = re.sub(r"</?(p|div|br|li|tr|h[1-6]|section|article|blockquote)[^>]*>", "\n", text, flags=re.IGNORECASE)
    # Strip remaining tags
    text = re.sub(r"<[^>]+>", " ", text)
    text = html_lib.unescape(text)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in text.splitlines()]
    cleaned = "\n".join(ln for ln in lines if ln)
    return cleaned.strip()


def parse_raw_answer_key(raw_key: str) -> dict[str, AnswerKeyEntry]:
    """
    Parses teacher-supplied authoritative answer keys in common formats:
      1. library / bookshop | Para B, line 4
      Q2: TRUE | Paragraph A mentions...
      3) C
      4 - NOT GIVEN | 02:14 speaker clarifies
    """
    result: dict[str, AnswerKeyEntry] = {}
    if not raw_key or not raw_key.strip():
        return result

    auto_idx = 0
    for raw_line in raw_key.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        m = re.match(r"^(?:Q\s*)?(\d{1,3})\s*[\.\)\:\-]\s*(.+)$", line, flags=re.IGNORECASE)
        if m:
            q_num = str(int(m.group(1)))
            rest = m.group(2).strip()
        else:
            auto_idx += 1
            q_num = str(auto_idx)
            rest = line

        proof_hint = ""
        if "|" in rest:
            ans_part, proof_hint = [p.strip() for p in rest.split("|", 1)]
        else:
            ans_part = rest

        accepted = [a.strip() for a in re.split(r"\s*/\s*|\s*;\s*", ans_part) if a.strip()]
        if accepted:
            result[q_num] = AnswerKeyEntry(accepted=accepted, proof_hint=proof_hint[:500])
    return result


def _extract_json_block(text: str) -> dict[str, Any] | None:
    if not text:
        return None
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    m = re.search(r"\{[\s\S]*\}", cleaned)
    if m:
        try:
            obj = json.loads(m.group(0))
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    return None


async def _call_gemini_json(prompt: str, timeout_s: float = 28.0) -> dict[str, Any] | None:
    api_key = get_gemini_api_key()
    if not api_key:
        return None

    models = [DEFAULT_GEMINI_MODEL] + [m for m in SUPPORTED_FALLBACK_MODELS if m != DEFAULT_GEMINI_MODEL]
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.15,
            "responseMimeType": "application/json",
        },
    }
    async with httpx.AsyncClient(timeout=timeout_s) as client:
        for model in models[:3]:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
            try:
                resp = await client.post(url, json=payload)
                if resp.status_code != 200:
                    continue
                data = resp.json()
                candidates = data.get("candidates") or []
                if not candidates:
                    continue
                parts = (candidates[0].get("content") or {}).get("parts") or []
                raw_text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
                parsed = _extract_json_block(raw_text)
                if parsed is not None:
                    return parsed
            except Exception as exc:
                logger.debug("Gemini JSON call failed on model %s: %s", model, type(exc).__name__)
                continue
    return None


def _local_fallback_extract(
    clean_text: str,
    skill_type: str,
    bucket: str,
    parsed_key: dict[str, AnswerKeyEntry],
) -> ExtractedTestPayload:
    """Deterministic local extractor when Gemini is unavailable or unconfigured."""
    lines = [ln.strip() for ln in clean_text.splitlines() if ln.strip()]
    questions: list[QuestionItem] = []
    passage_lines: list[str] = []
    default_part = "Passage 1" if skill_type == "reading" else bucket.replace("_", " ").title()
    wl_match = re.search(
        r"\b(ONE WORD AND/OR A NUMBER|ONE WORD ONLY|NO MORE THAN (?:TWO|THREE|ONE) WORDS?(?: AND/OR A NUMBER)?)\b",
        clean_text,
        flags=re.IGNORECASE,
    )
    detected_word_limit = wl_match.group(1).upper() if wl_match else ""

    for ln in lines:
        m = re.match(r"^(?:Q\s*)?(\d{1,2})\s*[\.\)\:]\s+(.+)$", ln)
        if m and len(questions) < 60:
            num = int(m.group(1))
            prompt_text = m.group(2).strip()
            q_type: QuestionType = "gap_fill"
            options: list[str] = []
            lower = prompt_text.lower()
            if "true / false / not given" in lower or "tfng" in lower:
                q_type = "tfng"
                options = ["TRUE", "FALSE", "NOT GIVEN"]
            elif "yes / no / not given" in lower or "ynng" in lower:
                q_type = "ynng"
                options = ["YES", "NO", "NOT GIVEN"]
            elif re.search(r"\bA\)\s+.+\bB\)\s+", prompt_text):
                q_type = "mcq"
                options = ["A", "B", "C", "D"]
            questions.append(
                QuestionItem(
                    id=f"q_{num}",
                    number=num,
                    part=default_part,
                    type=q_type,
                    prompt=prompt_text,
                    options=options,
                    word_limit=detected_word_limit if q_type == "gap_fill" else "",
                )
            )
        else:
            passage_lines.append(ln)

    # If no numbered questions were found in text but answer key has numbers, create stub questions for teacher review
    if not questions and parsed_key:
        for k in sorted(parsed_key.keys(), key=lambda x: int(x) if x.isdigit() else 999):
            num = int(k) if k.isdigit() else len(questions) + 1
            ans_sample = (parsed_key[k].accepted[0] if parsed_key[k].accepted else "").upper()
            q_type = "gap_fill"
            opts: list[str] = []
            if ans_sample in ("TRUE", "FALSE", "NOT GIVEN"):
                q_type = "tfng"
                opts = ["TRUE", "FALSE", "NOT GIVEN"]
            elif ans_sample in ("YES", "NO", "NOT GIVEN"):
                q_type = "ynng"
                opts = ["YES", "NO", "NOT GIVEN"]
            elif ans_sample in ("A", "B", "C", "D"):
                q_type = "mcq"
                opts = ["A", "B", "C", "D"]
            questions.append(
                QuestionItem(
                    id=f"q_{num}",
                    number=num,
                    part=default_part,
                    type=q_type,
                    prompt=f"Question {num}",
                    options=opts,
                )
            )

    passages: list[PassageItem] = []
    if passage_lines:
        passages.append(
            PassageItem(
                id="p_1",
                label="Passage 1" if skill_type == "reading" else default_part,
                title=passage_lines[0][:120] if passage_lines else "",
                content="\n\n".join(passage_lines),
            )
        )

    detected_skill = _detect_skill_type(clean_text, skill_type)
    default_instructions = (
        "Read the passage carefully and answer all questions. Use the highlighter and proof tags to mark evidence."
        if detected_skill == "reading"
        else "Listen carefully and complete all parts. Write NO MORE THAN TWO WORDS AND/OR A NUMBER where indicated."
    )
    return ExtractedTestPayload(
        title=passage_lines[0][:100] if passage_lines else "",
        skill_type=detected_skill,
        instructions=default_instructions,
        passages=passages,
        questions=questions,
        answer_key=parsed_key,
        ai_used=False,
        warnings=["Extracted using local parser — please review and adjust questions before publishing."],
    )


async def extract_structured_test_from_material(
    raw_material: str,
    *,
    skill_type: str = "reading",
    bucket: str = "part_1",
    raw_answer_key: str = "",
) -> ExtractedTestPayload:
    """
    AI-assisted importer: converts uploaded .html or raw worksheet text + optional answer key
    into strictly validated structured Passages, Questions, and Teacher-Only Answer Key.
    """
    clean_text = strip_html_to_clean_text(raw_material) if "<" in (raw_material or "") else (raw_material or "").strip()
    parsed_key = parse_raw_answer_key(raw_answer_key)

    if not clean_text:
        return _local_fallback_extract("", skill_type, bucket, parsed_key)

    clipped_material = clean_text[:18000]
    clipped_key = (raw_answer_key or "")[:4000]

    prompt = f"""You are an IELTS Reading & Listening Test Structuring Engine.
Convert the raw worksheet material below into strict JSON with NO markdown and NO commentary.

Skill type: {skill_type}
Bucket: {bucket}

Return EXACTLY this JSON object shape:
{{
  "title": "Short clean test title",
  "skill_type": "reading" | "listening",
  "instructions": "Concise 1-sentence student instruction (e.g. Read the passage and answer Questions 1-13.)",
  "passages": [
    {{
      "id": "p_1",
      "label": "Passage 1" (or "Part 1" for listening),
      "title": "Section/Passage title",
      "content": "Full clean reading passage or listening context/transcript instructions (plain paragraphs, NO HTML tags)"
    }}
  ],
  "questions": [
    {{
      "id": "q_1",
      "number": 1,
      "part": "Passage 1" (or "Part 1"),
      "type": "gap_fill" | "tfng" | "ynng" | "mcq" | "matching",
      "prompt": "Clear question text (use _____ for gap-fill blanks)",
      "options": ["Option A", "Option B"] (for mcq/matching; ["TRUE","FALSE","NOT GIVEN"] for tfng; ["YES","NO","NOT GIVEN"] for ynng; [] for gap_fill),
      "group_instruction": "e.g. Write ONE WORD AND/OR A NUMBER",
      "word_limit": "e.g. ONE WORD ONLY"
    }}
  ],
  "answer_key": {{
    "1": {{
      "accepted": ["exact answer", "acceptable variant"],
      "proof_hint": "Paragraph/line/timestamp clue explaining where the answer is found"
    }}
  }}
}}

Rules:
- Extract ALL questions cleanly in numbered order.
- Never include answers inside question prompts.
- If the teacher provided an authoritative Answer Key below, use it verbatim as the source of truth for answer_key and add concise proof_hint references from the passage where possible.
- For Reading tests, keep the full reading passage intact in passages[].content.

--- RAW WORKSHEET MATERIAL ---
{clipped_material}

--- TEACHER AUTHORITATIVE ANSWER KEY (if provided) ---
{clipped_key}
"""

    ai_json = await _call_gemini_json(prompt)
    if not ai_json:
        return _local_fallback_extract(clean_text, skill_type, bucket, parsed_key)

    try:
        raw_passages = ai_json.get("passages") or []
        passages: list[PassageItem] = []
        for idx, p in enumerate(raw_passages):
            if not isinstance(p, dict):
                continue
            passages.append(
                PassageItem(
                    id=str(p.get("id") or f"p_{idx + 1}")[:64],
                    label=str(p.get("label") or (f"Passage {idx + 1}" if skill_type == "reading" else f"Part {idx + 1}"))[:64],
                    title=str(p.get("title") or "")[:255],
                    content=str(p.get("content") or ""),
                )
            )

        raw_questions = ai_json.get("questions") or []
        questions: list[QuestionItem] = []
        valid_types = {"gap_fill", "tfng", "ynng", "mcq", "matching"}
        for idx, q in enumerate(raw_questions):
            if not isinstance(q, dict):
                continue
            num = int(q.get("number") or (idx + 1))
            q_type_raw = str(q.get("type") or "gap_fill").strip().lower()
            q_type: QuestionType = q_type_raw if q_type_raw in valid_types else "gap_fill"  # type: ignore[assignment]
            opts = [str(o).strip() for o in (q.get("options") or []) if str(o).strip()]
            if q_type == "tfng" and not opts:
                opts = ["TRUE", "FALSE", "NOT GIVEN"]
            elif q_type == "ynng" and not opts:
                opts = ["YES", "NO", "NOT GIVEN"]
            prompt_str = str(q.get("prompt") or f"Question {num}").strip()
            questions.append(
                QuestionItem(
                    id=str(q.get("id") or f"q_{num}")[:64],
                    number=max(1, min(200, num)),
                    part=str(q.get("part") or (passages[0].label if passages else "Part 1"))[:64],
                    type=q_type,
                    prompt=prompt_str,
                    options=opts,
                    group_instruction=str(q.get("group_instruction") or "")[:400],
                    word_limit=str(q.get("word_limit") or "")[:80],
                )
            )

        # Merge AI answer_key with authoritative teacher answer_key (teacher wins on accepted answers!)
        merged_key: dict[str, AnswerKeyEntry] = {}
        ai_key = ai_json.get("answer_key") or {}
        if isinstance(ai_key, dict):
            for k, v in ai_key.items():
                k_str = str(k).strip()
                if isinstance(v, dict):
                    acc = [str(a).strip() for a in (v.get("accepted") or []) if str(a).strip()]
                    hint = str(v.get("proof_hint") or "").strip()[:500]
                    if acc:
                        merged_key[k_str] = AnswerKeyEntry(accepted=acc, proof_hint=hint)
                elif isinstance(v, str) and v.strip():
                    merged_key[k_str] = AnswerKeyEntry(accepted=[v.strip()], proof_hint="")

        for k_str, teacher_entry in parsed_key.items():
            existing_hint = merged_key.get(k_str).proof_hint if k_str in merged_key else ""
            merged_key[k_str] = AnswerKeyEntry(
                accepted=teacher_entry.accepted,
                proof_hint=teacher_entry.proof_hint or existing_hint,
            )

        if not questions:
            return _local_fallback_extract(clean_text, skill_type, bucket, parsed_key)

        ai_skill_raw = str(ai_json.get("skill_type") or "").strip().lower()
        resolved_skill: Literal["reading", "listening"] = (
            ai_skill_raw if ai_skill_raw in ("reading", "listening") else _detect_skill_type(clean_text, skill_type)  # type: ignore[assignment]
        )
        resolved_instructions = str(ai_json.get("instructions") or "").strip()[:600]
        if not resolved_instructions:
            resolved_instructions = (
                "Read the passage carefully and answer all questions."
                if resolved_skill == "reading"
                else "Listen carefully and complete each part."
            )

        return ExtractedTestPayload(
            title=str(ai_json.get("title") or "")[:255],
            skill_type=resolved_skill,
            instructions=resolved_instructions,
            passages=passages,
            questions=questions,
            answer_key=merged_key,
            ai_used=True,
            warnings=[],
        )
    except Exception as exc:
        logger.warning("Structured AI import validation fallback (%s)", type(exc).__name__)
        return _local_fallback_extract(clean_text, skill_type, bucket, parsed_key)


def _normalize_answer(val: str, q_type: str = "gap_fill") -> str:
    s = (val or "").strip().lower()
    s = re.sub(r"\s+", " ", s)
    s = s.strip(" .,;:!?\"'")
    if q_type == "tfng":
        if s in ("t", "true"):
            return "true"
        if s in ("f", "false"):
            return "false"
        if s in ("ng", "not given", "notgiven"):
            return "not given"
    elif q_type == "ynng":
        if s in ("y", "yes"):
            return "yes"
        if s in ("n", "no"):
            return "no"
        if s in ("ng", "not given", "notgiven"):
            return "not given"
    elif q_type == "mcq":
        # Match leading option letter if student submitted "A. something" or "A"
        m = re.match(r"^([a-z])(?:\s*[\.\)\:\-].*)?$", s)
        if m:
            return m.group(1)
    else:
        # IELTS Listening & Reading gap-fill conventions: hyphen/space equivalence & optional leading articles
        s = s.replace("-", " ")
        s = re.sub(r"\s+", " ", s).strip()
        s = re.sub(r"^(?:a|an|the)\s+", "", s).strip()
    return s


def grade_answers_deterministically(
    questions: list[dict[str, Any]],
    answer_key: dict[str, Any],
    student_answers: dict[str, str],
) -> dict[str, Any]:
    """
    Deterministic server-side grading against authoritative teacher answer_key.
    Returns per-question breakdown, correct count, total count, and accuracy %.
    """
    items: list[dict[str, Any]] = []
    correct_count = 0

    for idx, q in enumerate(questions):
        q_num = int(q.get("number") or (idx + 1))
        q_id = str(q.get("id") or f"q_{q_num}")
        q_type = str(q.get("type") or "gap_fill")
        q_part = str(q.get("part") or "Part 1")
        q_prompt = str(q.get("prompt") or f"Question {q_num}")

        # Look up student answer by question id OR question number
        raw_student = (
            student_answers.get(q_id)
            if q_id in student_answers
            else student_answers.get(str(q_num), "")
        )
        student_val = str(raw_student or "").strip()

        # Look up answer key by number OR id
        key_entry = answer_key.get(str(q_num)) or answer_key.get(q_id) or {}
        if isinstance(key_entry, str):
            accepted_list = [a.strip() for a in re.split(r"\s*/\s*", key_entry) if a.strip()]
            proof_hint = ""
        elif isinstance(key_entry, dict):
            raw_acc = key_entry.get("accepted") or []
            if isinstance(raw_acc, str):
                accepted_list = [a.strip() for a in re.split(r"\s*/\s*", raw_acc) if a.strip()]
            else:
                accepted_list = [str(a).strip() for a in raw_acc if str(a).strip()]
            proof_hint = str(key_entry.get("proof_hint") or "").strip()
        else:
            accepted_list = []
            proof_hint = ""

        norm_student = _normalize_answer(student_val, q_type)
        norm_accepted = {_normalize_answer(a, q_type) for a in accepted_list if a}
        is_correct = bool(norm_student and norm_accepted and norm_student in norm_accepted)
        if is_correct:
            correct_count += 1

        items.append(
            {
                "question_id": q_id,
                "number": q_num,
                "part": q_part,
                "type": q_type,
                "prompt": q_prompt,
                "student_answer": student_val,
                "correct_answer": " / ".join(accepted_list) if accepted_list else "",
                "is_correct": is_correct,
                "proof_hint": proof_hint,
                "ai_explanation": None,
            }
        )

    total_q = max(1, len(items))
    accuracy = round((correct_count / total_q) * 100.0, 1)
    return {
        "correct_answers": correct_count,
        "total_questions": total_q,
        "score_percentage": accuracy,
        "items": items,
    }


async def analyze_missed_questions_ai(
    *,
    skill_type: str,
    passages: list[dict[str, Any]],
    graded_items: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    Runs AI error analysis STRICTLY on incorrect/missed items.
    Explains why the student's answer is wrong and cites the relevant passage/proof hint.
    NEVER runs IELTS Writing Task 1 evaluation.
    """
    missed = [it for it in graded_items if not it.get("is_correct")]
    if not missed:
        return graded_items

    # Cap to 20 missed items per call to keep latency fast & compact
    missed_subset = missed[:20]
    passage_context = "\n\n".join(
        f"[{p.get('label', 'Passage')}] {p.get('title', '')}\n{str(p.get('content', ''))[:3500]}"
        for p in (passages or [])[:3]
    )[:9000]

    missed_payload = [
        {
            "number": m["number"],
            "type": m["type"],
            "prompt": m["prompt"],
            "student_answer": m["student_answer"] or "(blank / skipped)",
            "correct_answer": m["correct_answer"],
            "proof_hint": m.get("proof_hint") or "",
        }
        for m in missed_subset
    ]

    prompt = f"""You are an expert IELTS {skill_type.upper()} tutor reviewing ONLY the questions a student got WRONG.
Do NOT assign writing band scores or writing rubrics.
For each missed question below, give a concise, practical 1-2 sentence explanation of:
1) why the student's answer is incorrect (or skipped), and
2) why the correct answer is right, citing the exact passage evidence or proof_hint.

Return strict JSON ONLY in this exact shape:
{{
  "explanations": {{
    "1": "Concise explanation citing passage/proof..."
  }}
}}

--- PASSAGE / CONTEXT ---
{passage_context or "(Listening audio / worksheet context)"}

--- MISSED QUESTIONS ---
{json.dumps(missed_payload, ensure_ascii=False)}
"""

    ai_res = await _call_gemini_json(prompt, timeout_s=22.0)
    exp_map = (ai_res or {}).get("explanations") if isinstance(ai_res, dict) else None
    if not isinstance(exp_map, dict):
        exp_map = {}

    for item in graded_items:
        if item.get("is_correct"):
            item["ai_explanation"] = None
            continue
        q_key = str(item["number"])
        ai_text = str(exp_map.get(q_key) or "").strip()
        if not ai_text:
            # Clean deterministic fallback citing proof_hint when Gemini is unavailable
            hint = item.get("proof_hint")
            stu = item.get("student_answer") or "no answer"
            corr = item.get("correct_answer") or "the key answer"
            if hint:
                ai_text = f"You answered '{stu}', but the expected answer is '{corr}'. Evidence: {hint}."
            else:
                ai_text = f"You answered '{stu}', whereas the correct answer is '{corr}'. Review the matching section carefully for exact wording or paraphrase."
        item["ai_explanation"] = ai_text

    return graded_items
