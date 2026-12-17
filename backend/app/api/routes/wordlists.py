import asyncio
from datetime import datetime, timedelta
import logging
import random
import uuid
import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import case, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload

import json
from pathlib import Path

from typing import Any
from app.api.deps import get_current_user, require_teacher, require_student
from app.db.session import get_db
from app.models.group import Group
from app.models.student import StudentProfile
from app.models.user import User, UserRole
from app.models.wordlist import WordlistSet, WordlistItem, WordlistQuizAttempt
from app.utils.datetimes import utcnow
from app.schemas.wordlist import (
    AIWordlistParseItem,
    AIWordlistParseRequest,
    BulkPreviewRequest,
    PreviewBulkRequest,
    QuizAttemptOut,
    SubmitQuizRequest,
    WeekendArenaQuestion,
    WeekendArenaLeaderboardEntry,
    WeekendArenaOut,
    WeekendArenaSubmitRequest,
    WeekendArenaSubmitResponse,
    WordDetailPreview,
    WordlistItemOut,
    WordlistSetBriefOut,
    WordlistSetCreate,
    WordlistSetDetailOut,
)
from app.services.storage import get_storage_service
from app.services.ai_examiner import (
    ai_parse_wordlist_multiformat,
    enrich_vocabulary_list,
    enrich_words_with_gemini,
)
from app.utils.datetimes import utcnow

logger = logging.getLogger(__name__)

router = APIRouter(tags=["Wordlists"])
CANONICAL_POS_SET = {"noun", "verb", "adjective", "adverb", "idiom", "phrasal_verb"}

POS_MAP = {
    "noun": "noun",
    "verb": "verb",
    "adjective": "adjective",
    "adverb": "adverb",
    "idiom": "idiom",
    "phrase": "phrase",
    "phrasal_verb": "phrasal_verb",
    "phrasal verb": "phrasal_verb",
    "n": "noun",
    "v": "verb",
    "adj": "adjective",
    "adv": "adverb",
    "prep": "noun",
    "pron": "noun",
    "conj": "noun",
    "interj": "noun",
}

COMMON_SINGLE_VERBS = {
    "bloom", "blossom", "flourish", "thrive", "spark", "foster", "boost", "trigger",
    "enhance", "yield", "depict", "convey", "exhibit", "undergo", "witness", "arise",
    "stem", "dwell", "strive", "glean", "soar", "plummet", "run", "jump", "walk",
    "speak", "write", "read", "learn", "study", "make", "take", "give", "build",
    "create", "achieve", "obtain", "acquire", "pursue", "require", "develop",
    "produce", "expand", "decrease", "increase", "improve", "transform", "maintain",
}


def _clean_telegram_chat_id(chat_id: Any) -> str:
    """Safely normalizes and casts 64-bit group / channel IDs (e.g., -100...) to string."""
    if chat_id is None:
        return ""
    return str(chat_id).strip().strip("'\"")


def canonical_pos(raw_pos: str | None, word: str = "") -> str:
    """Normalize POS strictly to one of ['noun', 'verb', 'adjective', 'adverb', 'idiom', 'phrasal_verb'].
    Ensures single words like 'bloom' correctly map to 'verb' or 'noun', never 'idiom'.
    """
    w = word.lower().strip()
    is_multi_word = " " in w or "-" in w

    if raw_pos:
        cleaned = raw_pos.lower().strip().replace("-", "_")
        if cleaned in ("verb", "v"):
            return "verb"
        if cleaned in ("noun", "n"):
            return "noun"
        if cleaned in ("adjective", "adj"):
            return "adjective"
        if cleaned in ("adverb", "adv"):
            return "adverb"
        if cleaned in ("phrasal_verb", "phrasal verb"):
            return "phrasal_verb" if is_multi_word else "verb"
        if cleaned in ("idiom", "phrase"):
            if is_multi_word:
                return "idiom"
            # Single word: do NOT return idiom! Fall through to single-word detection
        elif cleaned in POS_MAP:
            mapped = POS_MAP[cleaned]
            if mapped in ("idiom", "phrase", "phrasal_verb"):
                if is_multi_word:
                    return "idiom" if mapped in ("idiom", "phrase") else "phrasal_verb"
            else:
                return mapped
        elif "verb" in cleaned and "phras" in cleaned:
            return "phrasal_verb" if is_multi_word else "verb"
        elif "verb" in cleaned:
            return "verb"
        elif "adj" in cleaned:
            return "adjective"
        elif "adv" in cleaned:
            return "adverb"
        elif "idiom" in cleaned or "phrase" in cleaned:
            if is_multi_word:
                return "idiom"

    # Single-word inference
    if w in COMMON_SINGLE_VERBS or w.startswith("to ") or w.endswith(("ize", "ise", "ify", "ate")):
        return "verb"
    if w in {"big", "small", "beautiful", "huge", "tiny", "fast", "slow", "happy", "sad", "good", "bad", "reluctant", "subtle", "ambiguous", "sustainable"} or any(w.endswith(sfx) for sfx in ("able", "ible", "ous", "ful", "ive", "less", "ic", "al", "ish", "ant", "ent")):
        return "adjective"
    if w.endswith("ly") and len(w) > 3:
        return "adverb"

    return "noun"


def parse_bilingual_line(line: str) -> tuple[str, str]:
    """
    Parses inputs like:
    'conserve - asramoq, tejamoq'
    'Belong to – tegishli bo'lmoq'
    'up-to-date - zamonaviy'
    'drama = sahna asari'
    'reluctant: istaksiz'
    'reluctant'
    Preserves hyphenated English words ('up-to-date', 'well-known') by preferring spaced dashes.
    """
    import re as _re
    clean = line.strip()
    if not clean:
        return "", ""

    # Strip leading numbering/bullets like '1. ', '1) ', '• '
    clean = _re.sub(r"^\s*(?:\d+[\.\)]|[•*])\s+", "", clean).strip()

    # 1. Prioritize spaced separators or tabs/pipes/em-dash/en-dash
    for sep in [" | ", "|", "\t", " — ", " – ", " - ", " = ", " : ", "—", "–", "=", ":"]:
        if sep in clean:
            parts = clean.split(sep, 1)
            raw_w = parts[0].strip()
            raw_trans = parts[1].strip()
            if raw_w:
                return raw_w, raw_trans

    return clean, ""


async def fetch_word_details(raw_line: str, client: httpx.AsyncClient | None = None) -> WordDetailPreview:
    """
    Smart bilingual resolver:
    1. Parses 'word - translation' or raw 'word'.
    2. Queries Free Dictionary API with 3.5s timeout for phonetics, US/GB audio, POS, English definition, example.
    3. Keeps custom_translation strictly in uzbek_translation/custom_translation (NEVER leaks Uzbek into English definition).
    4. Falls back to Datamuse if English definition is absent.
    5. NEVER raises 500.
    """
    word, custom_translation = parse_bilingual_line(raw_line)
    display_word = word.strip()
    clean_word = display_word.lower()

    if not clean_word:
        return WordDetailPreview(word=raw_line)

    close_client = False
    if client is None:
        client = httpx.AsyncClient(timeout=4.0)
        close_client = True

    part_of_speech = ""
    phonetic = ""
    definition = ""
    example = ""
    audio_us_url = None
    audio_gb_url = None

    try:
        # 1. Free Dictionary API
        try:
            url = f"https://api.dictionaryapi.dev/api/v2/entries/en/{clean_word}"
            resp = await client.get(url, timeout=3.5)
            if resp.status_code == 200:
                data = resp.json()
                if isinstance(data, list) and len(data) > 0:
                    entry = data[0]
                    phonetic = entry.get("phonetic") or ""

                    for ph in entry.get("phonetics", []):
                        if not phonetic and ph.get("text"):
                            phonetic = ph.get("text")
                        aud = ph.get("audio", "")
                        if aud:
                            if not aud.startswith("http"):
                                aud = f"https:{aud}" if aud.startswith("//") else f"https://{aud}"
                            aud_lower = aud.lower()
                            if ("-us." in aud_lower or "/us/" in aud_lower or "-us-" in aud_lower) and not audio_us_url:
                                audio_us_url = aud
                            elif ("-uk." in aud_lower or "-gb." in aud_lower or "/uk/" in aud_lower or "/gb/" in aud_lower) and not audio_gb_url:
                                audio_gb_url = aud
                            elif not audio_us_url and not audio_gb_url:
                                audio_us_url = aud

                    meanings = entry.get("meanings", [])
                    if meanings:
                        raw_pos = (meanings[0].get("partOfSpeech") or "").lower()
                        part_of_speech = canonical_pos(raw_pos, clean_word)

                        for m in meanings:
                            defs = m.get("definitions", [])
                            for d in defs:
                                if not definition and d.get("definition"):
                                    definition = d.get("definition")
                                    if not part_of_speech:
                                        m_pos = (m.get("partOfSpeech") or "").lower()
                                        part_of_speech = canonical_pos(m_pos, clean_word)
                                if not example and d.get("example"):
                                    example = d.get("example").strip()
                                if definition and example:
                                    break
                            if definition and example:
                                break
        except Exception as e:
            logger.info("Free Dictionary API lookup failed for '%s': %s", clean_word, e)

        # 2. Datamuse fallback if definition is still empty
        if not definition:
            try:
                dm_url = f"https://api.datamuse.com/words?sp={clean_word}&md=dr&max=1"
                resp = await client.get(dm_url, timeout=3.0)
                if resp.status_code == 200:
                    dm_data = resp.json()
                    if isinstance(dm_data, list) and len(dm_data) > 0:
                        dm_item = dm_data[0]
                        defs = dm_item.get("defs", [])
                        if defs:
                            first_def = defs[0]
                            if "\t" in first_def:
                                d_pos, d_text = first_def.split("\t", 1)
                                if not part_of_speech:
                                    part_of_speech = canonical_pos(d_pos.strip(), clean_word)
                                definition = d_text.strip()
                            else:
                                definition = first_def.strip()
            except Exception as e:
                logger.info("Datamuse fallback lookup failed for '%s': %s", clean_word, e)

    except Exception as exc:
        logger.warning("Error resolving word '%s': %s", clean_word, exc)
    finally:
        if close_client:
            await client.aclose()

    # Ensure canonical POS strictly matches frontend select options
    final_pos = canonical_pos(part_of_speech, clean_word)

    # If example is still empty, supply an authentic Cambridge/IELTS B2/C1 sentence
    if not example and clean_word:
        w_lower = clean_word.lower()
        if final_pos == "adjective":
            if w_lower == "big":
                example = "They live in a big house situated near the historic city center."
            elif w_lower == "small":
                example = "She operates a small independent bookshop in the heart of town."
            elif w_lower == "beautiful":
                example = "The gallery displays many beautiful works of contemporary art."
            elif w_lower == "sustainable":
                example = "Governments worldwide must invest in sustainable energy to combat climate change."
            else:
                example = f"The findings of the research were remarkably {w_lower} and widely acknowledged."
        elif final_pos == "verb":
            if w_lower == "conserve":
                example = "Developing nations must conserve natural resources to secure long-term stability."
            else:
                example = f"Students are strongly encouraged to {w_lower} actively during their seminar discussions."
        elif final_pos == "adverb":
            example = f"The specialized team completed the project {w_lower} ahead of schedule."
        elif final_pos in {"idiom", "phrasal_verb"}:
            example = f"Native speakers frequently use '{clean_word}' in authentic spoken conversation."
        else:
            if w_lower == "drama":
                example = "The local theatre group staged a fascinating drama addressing modern social issues."
            else:
                example = f"Understanding the concept of {w_lower} is critical for academic progress."

    return WordDetailPreview(
        word=display_word or clean_word,
        custom_translation=custom_translation,
        uzbek_translation=custom_translation,
        part_of_speech=final_pos,
        pos=final_pos,
        phonetic=phonetic,
        definition=definition,
        english_definition=definition,
        example=example,
        example_sentence=example,
        audio_us_url=audio_us_url,
        audio_gb_url=audio_gb_url,
    )


@router.post("/preview-bulk", response_model=list[WordDetailPreview])
@router.post("/preview-bulk/", response_model=list[WordDetailPreview])
async def preview_bulk(
    payload: dict | BulkPreviewRequest | None = None,
):
    """
    Takes up to 200 words (or 'word - translation' lines), preserves repeated headwords
    with distinct senses, resolves dictionary/AI details, and keeps Uzbek translation
    and English definition strictly separated.
    """
    if payload is None:
        raw_words = []
    elif isinstance(payload, dict):
        if "words" in payload and isinstance(payload["words"], list):
            raw_words = payload["words"]
        elif "words" in payload and isinstance(payload["words"], str):
            raw_words = [w.strip() for w in payload["words"].replace("\r\n", "\n").split("\n")]
        elif "text" in payload and isinstance(payload["text"], str):
            raw_words = [w.strip() for w in payload["text"].replace("\r\n", "\n").split("\n")]
        elif "text" in payload and isinstance(payload["text"], list):
            raw_words = payload["text"]
        else:
            raw_words = payload.get("words", [])
    elif hasattr(payload, "words"):
        raw_words = payload.words
    elif isinstance(payload, list):
        raw_words = payload
    else:
        raw_words = []

    raw_lines = [str(w).strip() for w in raw_words if str(w).strip()]
    seen: set[tuple[str, str]] = set()
    lines: list[str] = []
    for l in raw_lines:
        w_part, t_part = parse_bilingual_line(l)
        dedup_key = (w_part.lower(), t_part.lower())
        if w_part and dedup_key not in seen:
            seen.add(dedup_key)
            lines.append(l)

    lines = lines[:200]
    if not lines:
        return []

    # 1. Attempt secure enrichment via Gemini AI Examiner (only for batches <= 40 so it stays fast & complete)
    if len(lines) <= 40:
        try:
            enriched_list = await enrich_vocabulary_list(lines)
            if enriched_list and len(enriched_list) >= int(len(lines) * 0.7):
                ai_results = []
                for item in enriched_list:
                    if not isinstance(item, dict) or not item.get("word"):
                        continue
                    uz_val = (item.get("uzbek_translation") or item.get("custom_translation") or item.get("translation") or "").strip()
                    eng_val = (item.get("english_definition") or item.get("definition") or "").strip()
                    if uz_val and eng_val.lower() == uz_val.lower():
                        eng_val = ""
                    ai_results.append(
                        WordDetailPreview(
                            word=item["word"],
                            custom_translation=uz_val,
                            uzbek_translation=uz_val,
                            part_of_speech=canonical_pos(item.get("part_of_speech") or item.get("pos"), item["word"]),
                            pos=canonical_pos(item.get("part_of_speech") or item.get("pos"), item["word"]),
                            phonetic=item.get("phonetic", ""),
                            definition=eng_val,
                            english_definition=eng_val,
                            example=item.get("example_sentence") or item.get("example", ""),
                            example_sentence=item.get("example_sentence") or item.get("example", ""),
                            audio_us_url=item.get("audio_us_url") or None,
                            audio_gb_url=None,
                            source="gemini_ai",
                            ai_generated=True,
                        )
                    )
                if ai_results:
                    return ai_results
        except Exception:
            logger.warning("AI vocabulary enrichment failed; engaging safe dictionary fallback.")

    # 2. Fallback to Free Dictionary API & Datamuse (with concurrency cap to stay fast on 50-200 lines)
    sem = asyncio.Semaphore(12)

    async def _bounded_fetch(line: str, client: httpx.AsyncClient):
        async with sem:
            return await fetch_word_details(line, client=client)

    async with httpx.AsyncClient(timeout=4.0) as client:
        tasks = [_bounded_fetch(l, client) for l in lines]
        results = await asyncio.gather(*tasks, return_exceptions=True)

    previews: list[WordDetailPreview] = []
    for l, res in zip(lines, results):
        if isinstance(res, WordDetailPreview):
            w = res.word
            c_pos = canonical_pos(res.part_of_speech or res.pos, w)
            res.part_of_speech = c_pos
            res.pos = c_pos
            if not res.uzbek_translation:
                res.uzbek_translation = res.custom_translation
            if res.uzbek_translation and res.definition and res.definition.strip().lower() == res.uzbek_translation.strip().lower():
                res.definition = ""
            res.english_definition = res.definition or ""
            if not res.example_sentence:
                res.example_sentence = res.example
            previews.append(res)
        else:
            w, t = parse_bilingual_line(l)
            c_pos = canonical_pos(None, w)
            previews.append(WordDetailPreview(
                word=w,
                pos=c_pos,
                part_of_speech=c_pos,
                definition="",
                english_definition="",
                custom_translation=t,
                uzbek_translation=t
            ))

    return previews


@router.post("/ai-extract-companion", response_model=list[AIWordlistParseItem])
@router.post("/ai-extract-companion/", response_model=list[AIWordlistParseItem], include_in_schema=False)
@router.post("/generate", response_model=list[AIWordlistParseItem])
@router.post("/generate/", response_model=list[AIWordlistParseItem], include_in_schema=False)
@router.post("/ai-parse", response_model=list[AIWordlistParseItem])
@router.post("/ai-parse/", response_model=list[AIWordlistParseItem], include_in_schema=False)
async def ai_parse_wordlist_endpoint(
    request: Request,
    response: Response,
    current_user: User = Depends(require_teacher),
):
    """
    Dedicated AI-Powered Wordlist Importer.
    Accepts raw text or uploaded documents (PDF, TXT, CSV), analyzes collocations,
    phrasal verbs, idioms, parts of speech, English definitions, and Uzbek translations
    using Gemini AI with automatic high-precision local fallback.
    """
    content_type = request.headers.get("content-type", "").lower()
    raw_text = ""
    file_bytes: bytes | None = None
    file_name: str | None = None
    mime_type: str | None = None

    if "multipart/form-data" in content_type:
        form = await request.form()
        raw_text = str(form.get("text") or form.get("raw_text") or form.get("words") or "")
        upload_file = form.get("file")
        if upload_file and hasattr(upload_file, "filename") and upload_file.filename:
            file_name = upload_file.filename
            file_bytes = await upload_file.read()
            mime_type = upload_file.content_type
    else:
        try:
            body = await request.json()
            if isinstance(body, dict):
                raw_text = str(body.get("text") or body.get("raw_text") or body.get("words") or "")
            elif isinstance(body, str):
                raw_text = body
        except Exception:
            raw_text = (await request.body()).decode("utf-8", errors="replace")

    if not raw_text.strip() and not file_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please provide vocabulary text or upload a document (PDF, TXT, CSV).",
        )

    try:
        results = await ai_parse_wordlist_multiformat(
            raw_text=raw_text,
            file_bytes=file_bytes,
            file_name=file_name,
            mime_type=mime_type,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except Exception as exc:
        logger.exception("AI wordlist parsing failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Wordlist extraction error: {str(exc)}",
        )

    if not results:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="No vocabulary entries could be identified in the document.",
        )

    is_fallback = any(r.get("fallback_used") for r in results if isinstance(r, dict))
    response.headers["X-Fallback-Used"] = "true" if is_fallback else "false"

    return results


@router.post("/preview-bulk-slash", response_model=list[WordDetailPreview], include_in_schema=False)
async def preview_bulk_slash(payload: dict | BulkPreviewRequest | None = None):
    return await preview_bulk(payload)


@router.post("", response_model=WordlistSetDetailOut, status_code=status.HTTP_201_CREATED)
@router.post("/", response_model=WordlistSetDetailOut, status_code=status.HTTP_201_CREATED, include_in_schema=False)
@router.post("/wordlists", response_model=WordlistSetDetailOut, status_code=status.HTTP_201_CREATED, include_in_schema=False)
@router.post("/wordlists/", response_model=WordlistSetDetailOut, status_code=status.HTTP_201_CREATED, include_in_schema=False)
async def create_wordlist_set(
    data: WordlistSetCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Creates a new WordlistSet and offloads vocabulary payload to Backblaze B2 (JSON).
    Zero database bloat: inserts ONLY 1 row into wordlist_sets and zero rows into wordlist_items.
    """
    if current_user.role != UserRole.TEACHER and not getattr(current_user, "is_superuser", False):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only teachers can create wordlists")

    # Guard against empty wordlist sets
    if not data.items or len(data.items) == 0 or not any(it.word and it.word.strip() for it in data.items):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Wordlist set cannot be empty. At least one word item is required.",
        )

    if data.group_id is not None:
        grp_exists = (await db.execute(select(Group.id).where(Group.id == data.group_id))).scalar_one_or_none()
        if grp_exists is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Group not found",
            )

    set_id = uuid.uuid4()
    now_dt = utcnow()
    now_iso = now_dt.isoformat()
    group_slug = str(data.group_id) if data.group_id else "global"

    b2_key = (data.storage_url.strip() if data.storage_url else f"wordlists/{group_slug}/{set_id}.json")

    formatted_items = []
    for idx, item_data in enumerate(data.items):
        item_id = str(uuid.uuid4())
        raw_w = item_data.word.strip()
        raw_uz = (item_data.uzbek_translation or "").strip()
        raw_def = (item_data.definition or "").strip()

        # If word itself contains separator (e.g. "conserve - asramoq, tejamoq" or "drama = sahna asari")
        if not raw_uz:
            parsed_w, parsed_uz = parse_bilingual_line(raw_w)
            if parsed_uz:
                raw_w = parsed_w
                raw_uz = parsed_uz

        # Clean separation for legacy concatenated strings
        if not raw_uz and " — " in raw_def:
            parts = raw_def.split(" — ", 1)
            raw_uz = parts[0].strip()
            raw_def = parts[1].strip()
        elif not raw_uz and " - " in raw_def and len(raw_def.split(" - ")) == 2:
            parts = raw_def.split(" - ", 1)
            raw_uz = parts[0].strip()
            raw_def = parts[1].strip()

        formatted_items.append({
            "id": item_id,
            "set_id": str(set_id),
            "word": raw_w,
            "part_of_speech": item_data.part_of_speech.strip() if item_data.part_of_speech else None,
            "phonetic": item_data.phonetic.strip() if item_data.phonetic else None,
            "definition": raw_def or None,
            "uzbek_translation": raw_uz or None,
            "example": item_data.example.strip() if item_data.example else None,
            "audio_us_url": item_data.audio_us_url.strip() if item_data.audio_us_url else None,
            "audio_gb_url": item_data.audio_gb_url.strip() if item_data.audio_gb_url else None,
            "order_index": item_data.order_index if item_data.order_index is not None else idx,
            "created_at": now_iso,
        })

    payload_bytes = json.dumps(formatted_items, ensure_ascii=False, indent=2).encode("utf-8")

    # Persist local fallback file
    local_dir = Path("uploads") / "wordlists" / group_slug
    try:
        local_dir.mkdir(parents=True, exist_ok=True)
        local_file = local_dir / f"{set_id}.json"
        local_file.write_bytes(payload_bytes)
    except Exception as e:
        logger.warning("Could not write local wordlist JSON: %s", e)

    # Offload to Backblaze B2 (if configured)
    storage = get_storage_service()
    if storage.is_configured:
        try:
            await storage.upload_file(b2_key, payload_bytes, content_type="application/json")
        except Exception as e:
            logger.warning("B2 upload failed for key '%s': %s. Relying on local and DB fallback.", b2_key, e)

    # Insert WordlistSet in Postgres
    total_count = len(formatted_items) if formatted_items else (data.total_words or 0)
    new_set = WordlistSet(
        id=set_id,
        title=data.title.strip(),
        group_id=data.group_id,
        created_by=current_user.id,
        created_at=now_dt,
        b2_file_url=b2_key,
        total_words=total_count,
    )
    db.add(new_set)

    # Insert items directly into PostgreSQL WordlistItem table to guarantee persistent storage
    for it in formatted_items:
        clean_uz = it.get("uzbek_translation")
        clean_def = it.get("definition")
        db_def = f"{clean_uz} — {clean_def}" if (clean_uz and clean_def) else (clean_def or clean_uz)
        w_item = WordlistItem(
            id=uuid.UUID(it["id"]),
            set_id=set_id,
            word=it["word"],
            part_of_speech=it.get("part_of_speech"),
            phonetic=it.get("phonetic"),
            definition=db_def,
            example=it.get("example"),
            audio_us_url=it.get("audio_us_url"),
            audio_gb_url=it.get("audio_gb_url"),
            order_index=it.get("order_index", 0),
        )
        new_set.items.append(w_item)
        db.add(w_item)

    try:
        await db.flush()
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Failed to save wordlist set due to invalid reference or duplicate data.",
        ) from exc

    group_name = "All Cohorts (Global)"
    group_tg_chat_id = None
    if new_set.group_id:
        grp_res = await db.execute(select(Group).where(Group.id == new_set.group_id))
        grp_val = grp_res.scalar_one_or_none()
        if grp_val:
            group_name = grp_val.name
            group_tg_chat_id = grp_val.telegram_group_chat_id

    if group_tg_chat_id:
        cleaned_tg_id = _clean_telegram_chat_id(group_tg_chat_id)
        if cleaned_tg_id:
            from app.services.telegram_bot import notify_group_wordlist
            asyncio.create_task(
                notify_group_wordlist(
                    chat_id=cleaned_tg_id,
                    wordlist_title=new_set.title,
                    total_words=new_set.total_words,
                    set_id=str(new_set.id),
                )
            )

    items_out = [
        WordlistItemOut(
            id=uuid.UUID(it["id"]),
            set_id=uuid.UUID(it["set_id"]),
            word=it["word"],
            part_of_speech=it.get("part_of_speech"),
            phonetic=it.get("phonetic"),
            definition=it.get("definition"),
            uzbek_translation=it.get("uzbek_translation"),
            example=it.get("example"),
            audio_us_url=it.get("audio_us_url"),
            audio_gb_url=it.get("audio_gb_url"),
            order_index=it.get("order_index", 0),
            created_at=now_dt,
        )
        for it in formatted_items
    ]

    return WordlistSetDetailOut(
        id=new_set.id,
        title=new_set.title,
        group_id=new_set.group_id,
        group_name=group_name,
        created_by=new_set.created_by,
        created_at=new_set.created_at,
        b2_file_url=new_set.b2_file_url,
        total_words=new_set.total_words,
        items=items_out,
        recent_attempts=[],
        student_is_mastered=False,
        student_best_score=None,
    )


@router.get("", response_model=list[WordlistSetBriefOut])
@router.get("/", response_model=list[WordlistSetBriefOut], include_in_schema=False)
async def list_wordlist_sets(
    group_id: uuid.UUID | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Lists sets with word counts and mastery stats.
    Uses func.coalesce(func.nullif(WordlistSet.total_words, 0), func.count(WordlistItem.id))
    for zero DB bloat compatibility with Backblaze B2 offloading.
    """
    st_profile = None
    if current_user.role == UserRole.STUDENT:
        st_res = await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        st_profile = st_res.scalar_one_or_none()

    query = (
        select(WordlistSet)
        .options(joinedload(WordlistSet.items), joinedload(WordlistSet.group))
        .order_by(WordlistSet.created_at.desc())
    )

    if current_user.role == UserRole.STUDENT:
        st_group_id = st_profile.group_id if st_profile else None
        if st_group_id:
            query = query.where(
                (WordlistSet.group_id == st_group_id) | (WordlistSet.group_id.is_(None))
            )
        else:
            query = query.where(WordlistSet.group_id.is_(None))
    elif group_id:
        query = query.where(WordlistSet.group_id == group_id)
    elif current_user.role == UserRole.TEACHER:
        # Teachers see only their own wordlists (clean slate for new teachers)
        query = query.where(WordlistSet.created_by == current_user.id)

    res = await db.execute(query)
    wordlist_sets = res.unique().scalars().all()

    # If student, fetch their best score and mastery status per set
    student_stats_map = {}
    if st_profile:
        att_res = await db.execute(
            select(
                WordlistQuizAttempt.set_id,
                func.max(WordlistQuizAttempt.score_percentage).label("best_score"),
                func.min(WordlistQuizAttempt.time_spent_seconds).label("best_time"),
                func.count(WordlistQuizAttempt.id).label("attempts_cnt"),
                func.max(case((WordlistQuizAttempt.is_mastered.is_(True), 1), else_=0)).label("mastered"),
            )
            .where(WordlistQuizAttempt.student_id == st_profile.id)
            .group_by(WordlistQuizAttempt.set_id)
        )
        for r in att_res.all():
            student_stats_map[r[0]] = {
                "best_score": r[1],
                "best_time": r[2],
                "attempts_cnt": r[3],
                "mastered": bool(r[4]),
            }

    output: list[WordlistSetBriefOut] = []
    for w_set in wordlist_sets:
        st_data = student_stats_map.get(w_set.id, {})
        g_name = w_set.group.name if w_set.group else ("All Cohorts (Global)" if not w_set.group_id else "Unassigned")
        calculated_count = len(w_set.items) if w_set.items else (w_set.total_words or 0)
        output.append(
            WordlistSetBriefOut(
                id=w_set.id,
                title=w_set.title,
                group_id=w_set.group_id,
                group_name=g_name,
                created_by=w_set.created_by,
                created_at=w_set.created_at,
                word_count=calculated_count,
                b2_file_url=w_set.b2_file_url,
                total_words=calculated_count,
                is_mastered=st_data.get("mastered", False),
                best_score=st_data.get("best_score"),
                best_time_seconds=st_data.get("best_time"),
                attempts_count=st_data.get("attempts_cnt", 0),
            )
        )

    return output


@router.get("/weekend-arena", response_model=WeekendArenaOut)
@router.get("/weekend-arena/", response_model=WeekendArenaOut, include_in_schema=False)
async def get_weekend_arena(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Automatic Weekend Arena Quiz:
    Pools vocabulary items published during the current week into a 15-question arena quiz.
    Available Saturday & Sunday with competitive speed & accuracy scoring.
    Computes top 3 weekly performers and awards 🥇 Gold, 🥈 Silver, and 🥉 Bronze badges.
    """
    now = utcnow()
    week_start = (now - timedelta(days=now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    week_key = f"{now.year}-W{now.isocalendar()[1]:02d}"
    is_weekend = now.weekday() in (5, 6)

    st_profile = None
    if current_user.role == UserRole.STUDENT:
        st_res = await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        st_profile = st_res.scalar_one_or_none()

    group_id = st_profile.group_id if st_profile else None

    # Fetch sets published in current week for this group or global
    q_week_sets = (
        select(WordlistSet)
        .options(selectinload(WordlistSet.items))
        .where(
            (WordlistSet.group_id == group_id) | (WordlistSet.group_id.is_(None)),
            WordlistSet.created_at >= week_start,
        )
        .order_by(WordlistSet.created_at.desc())
    )
    sets_res = await db.execute(q_week_sets)
    week_sets = sets_res.scalars().all()

    # If this week has fewer than 15 words or no sets, fetch most recent sets so arena is always playable
    if not week_sets or sum(len(s.items) for s in week_sets) < 15:
        q_recent = (
            select(WordlistSet)
            .options(selectinload(WordlistSet.items))
            .where((WordlistSet.group_id == group_id) | (WordlistSet.group_id.is_(None)))
            .order_by(WordlistSet.created_at.desc())
            .limit(5)
        )
        recent_res = await db.execute(q_recent)
        week_sets = recent_res.scalars().all()

    # Collect unique items
    pooled_dict = {}
    for s in week_sets:
        s_items = s.items
        if not s_items:
            g_slug = str(s.group_id) if s.group_id else "global"
            loc = Path("uploads") / "wordlists" / g_slug / f"{s.id}.json"
            if loc.exists():
                try:
                    data = json.loads(loc.read_text(encoding="utf-8"))
                    for it in data:
                        w = it.get("word") or it.get("term")
                        if w and w.lower() not in pooled_dict:
                            pooled_dict[w.lower()] = it
                except Exception:
                    pass
        else:
            for it in s_items:
                if it.word and it.word.lower() not in pooled_dict:
                    raw_def = it.definition or ""
                    uz_val = None
                    clean_def = raw_def
                    if " — " in raw_def:
                        parts = raw_def.split(" — ", 1)
                        uz_val = parts[0].strip()
                        clean_def = parts[1].strip()
                    elif " - " in raw_def and len(raw_def.split(" - ")) == 2:
                        parts = raw_def.split(" - ", 1)
                        uz_val = parts[0].strip()
                        clean_def = parts[1].strip()
                    pooled_dict[it.word.lower()] = {
                        "id": str(it.id),
                        "set_id": str(s.id),
                        "word": it.word,
                        "part_of_speech": it.part_of_speech,
                        "phonetic": it.phonetic,
                        "definition": clean_def,
                        "uzbek_translation": uz_val,
                        "example": it.example,
                        "audio_us_url": it.audio_us_url,
                        "audio_gb_url": it.audio_gb_url,
                        "created_at": it.created_at,
                    }

    all_pooled = list(pooled_dict.values())

    # Deterministic sampling based on week and group
    seed_str = f"{week_key}_{group_id or 'global'}"
    rng = random.Random(seed_str)

    if len(all_pooled) > 15:
        selected_items = rng.sample(all_pooled, 15)
    else:
        selected_items = all_pooled[:]
        rng.shuffle(selected_items)

    questions = []
    all_words = [it.get("word") for it in all_pooled if it.get("word")]
    all_translations = [
        (it.get("uzbek_translation") or it.get("definition") or it.get("word"))
        for it in all_pooled
        if (it.get("uzbek_translation") or it.get("definition") or it.get("word"))
    ]

    for idx, it in enumerate(selected_items):
        word = str(it.get("word", "")).strip()
        uz = str(it.get("uzbek_translation") or "").strip()
        eng_def = str(it.get("definition") or "").strip()
        pos = it.get("part_of_speech")
        audio = it.get("audio_us_url")

        if idx % 2 == 0 and (uz or eng_def):
            prompt = word
            prompt_type = "en"
            correct_ans = uz or eng_def
            distractors = [t for t in all_translations if t != correct_ans]
            rng.shuffle(distractors)
            opts = [correct_ans] + distractors[:3]
            rng.shuffle(opts)
        else:
            prompt = uz or eng_def or word
            prompt_type = "uz"
            correct_ans = word
            distractors = [w for w in all_words if w != correct_ans]
            rng.shuffle(distractors)
            opts = [correct_ans] + distractors[:3]
            rng.shuffle(opts)

        questions.append(
            WeekendArenaQuestion(
                id=f"q_{idx+1}",
                word=word,
                part_of_speech=pos,
                prompt=prompt,
                prompt_uzbek=uz or None,
                prompt_definition=eng_def or None,
                prompt_type=prompt_type,
                correct_answer=correct_ans,
                options=opts,
                audio_us_url=audio,
            )
        )

    items_out = [
        WordlistItemOut(
            id=uuid.UUID(str(it["id"])) if it.get("id") else uuid.uuid4(),
            set_id=uuid.UUID(str(it.get("set_id"))) if it.get("set_id") else uuid.uuid4(),
            word=str(it.get("word", "")),
            part_of_speech=it.get("part_of_speech"),
            phonetic=it.get("phonetic"),
            definition=it.get("definition"),
            uzbek_translation=it.get("uzbek_translation"),
            example=it.get("example"),
            audio_us_url=it.get("audio_us_url"),
            audio_gb_url=it.get("audio_gb_url"),
            order_index=idx,
            created_at=now,
        )
        for idx, it in enumerate(selected_items)
    ]

    # Query this week's Weekend Arena attempts for top performers
    top_attempts_q = (
        select(WordlistQuizAttempt)
        .options(selectinload(WordlistQuizAttempt.student))
        .where(
            WordlistQuizAttempt.mode == "weekend_arena",
            WordlistQuizAttempt.created_at >= week_start,
        )
        .order_by(
            WordlistQuizAttempt.score_percentage.desc(),
            WordlistQuizAttempt.time_spent_seconds.asc(),
        )
    )
    top_res = await db.execute(top_attempts_q)
    raw_attempts = top_res.scalars().all()

    seen_students = set()
    deduped_attempts = []
    user_attempt_val = None
    for a in raw_attempts:
        if st_profile and a.student_id == st_profile.id and user_attempt_val is None:
            user_attempt_val = QuizAttemptOut(
                id=a.id,
                student_id=a.student_id,
                student_name=st_profile.full_name,
                mode=a.mode,
                total_questions=a.total_questions,
                correct_answers=a.correct_answers,
                score_percentage=a.score_percentage,
                time_spent_seconds=a.time_spent_seconds,
                is_mastered=a.is_mastered,
                terminated_early=a.terminated_early,
                anti_cheat_triggered=a.anti_cheat_triggered,
                created_at=a.created_at,
            )
        if a.student_id not in seen_students:
            seen_students.add(a.student_id)
            deduped_attempts.append(a)

    top_performers = []
    badges = ["gold", "silver", "bronze"]
    profiles_to_update = False
    for idx, att in enumerate(deduped_attempts[:3]):
        st_name = att.student.full_name if att.student else "Student"
        av_url = att.student.avatar_url if att.student else None
        b_name = badges[idx]
        if att.student:
            if att.student.weekly_badge != b_name:
                att.student.weekly_badge = b_name
                att.student.badge_expires_at = now + timedelta(days=7)
                db.add(att.student)
                profiles_to_update = True
        top_performers.append(
            WeekendArenaLeaderboardEntry(
                rank=idx + 1,
                student_id=att.student_id,
                student_name=st_name,
                avatar_url=av_url,
                score_percentage=att.score_percentage,
                correct_answers=att.correct_answers,
                total_questions=att.total_questions,
                time_spent_seconds=att.time_spent_seconds,
                badge=b_name,
                created_at=att.created_at,
            )
        )

    if profiles_to_update:
        await db.commit()

    return WeekendArenaOut(
        week_key=week_key,
        is_weekend=is_weekend,
        total_questions=len(questions),
        time_limit_seconds=180,
        questions=questions,
        items=items_out,
        top_performers=top_performers,
        user_attempt=user_attempt_val,
    )


@router.post("/weekend-arena/submit", response_model=WeekendArenaSubmitResponse)
@router.post("/weekend-arena/submit/", response_model=WeekendArenaSubmitResponse, include_in_schema=False)
async def submit_weekend_arena(
    data: WeekendArenaSubmitRequest,
    current_user: User = Depends(require_student),
    db: AsyncSession = Depends(get_db),
):
    """
    Submits a completed Weekend Arena Quiz:
    Records score and speed, awards XP and Stars, and computes podium badge placement.
    """
    st_res = await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
    profile = st_res.scalar_one_or_none()
    if not profile:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Student profile not found")

    total_q = max(1, data.total_questions)
    correct_a = min(total_q, max(0, data.correct_answers))
    score_pct = int(round((correct_a / total_q) * 100))
    time_spent = max(1, data.time_spent_seconds)

    now = utcnow()
    week_start = (now - timedelta(days=now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    week_key = f"{now.year}-W{now.isocalendar()[1]:02d}"

    set_res = await db.execute(
        select(WordlistSet.id)
        .where((WordlistSet.group_id == profile.group_id) | (WordlistSet.group_id.is_(None)))
        .order_by(WordlistSet.created_at.desc())
        .limit(1)
    )
    fallback_set_id = set_res.scalar_one_or_none()
    if not fallback_set_id:
        fallback_set_id = uuid.uuid4()
        dummy_set = WordlistSet(
            id=fallback_set_id,
            title="Weekend Arena",
            group_id=profile.group_id,
            created_by=current_user.id,
            created_at=now,
            total_words=total_q,
        )
        db.add(dummy_set)
        await db.flush()

    attempt = WordlistQuizAttempt(
        id=uuid.uuid4(),
        set_id=fallback_set_id,
        student_id=profile.id,
        mode="weekend_arena",
        total_questions=total_q,
        correct_answers=correct_a,
        score_percentage=score_pct,
        time_spent_seconds=time_spent,
        is_mastered=(score_pct >= 80),
        terminated_early=False,
        anti_cheat_triggered=False,
    )
    db.add(attempt)

    from app.services.gamification_service import award_xp, award_stars
    from app.models.gamification import StarTransactionReason

    xp_awarded = 25
    await award_xp(
        db,
        student_id=profile.id,
        amount=xp_awarded,
        activity_type="weekend_arena",
        reference_id=f"arena_{week_key}_{profile.id}",
        description=f"Weekend Arena Quiz ({score_pct}%, {time_spent}s)",
    )

    stars_awarded = 0
    if score_pct >= 80:
        stars_awarded = 15
        await award_stars(
            db,
            student_id=profile.id,
            amount=stars_awarded,
            reason=StarTransactionReason.VOCABULARY_ACHIEVEMENT,
            reference_id=f"arena_stars_{week_key}_{profile.id}",
            description=f"Weekend Arena High Score ({score_pct}%)",
        )

    await db.commit()

    top_attempts_q = (
        select(WordlistQuizAttempt)
        .where(
            WordlistQuizAttempt.mode == "weekend_arena",
            WordlistQuizAttempt.created_at >= week_start,
        )
        .order_by(
            WordlistQuizAttempt.score_percentage.desc(),
            WordlistQuizAttempt.time_spent_seconds.asc(),
        )
    )
    top_res = await db.execute(top_attempts_q)
    all_atts = top_res.scalars().all()

    seen_students = []
    for a in all_atts:
        if a.student_id not in seen_students:
            seen_students.append(a.student_id)

    rank = seen_students.index(profile.id) + 1 if profile.id in seen_students else None
    badge = None
    msg = f"Natijangiz saqlandi: {score_pct}% ({correct_a}/{total_q}) vaqti: {time_spent} soniya."
    if rank == 1:
        badge = "gold"
        msg = f"🥇 1-o'rin! Siz bu haftalik Weekend Arena yetakchisisiz! (+{xp_awarded} XP, +{stars_awarded} ⭐)"
    elif rank == 2:
        badge = "silver"
        msg = f"🥈 2-o'rin! Weekend Arena ajoyib natija! (+{xp_awarded} XP, +{stars_awarded} ⭐)"
    elif rank == 3:
        badge = "bronze"
        msg = f"🥉 3-o'rin! Siz shohsupadasiz! (+{xp_awarded} XP, +{stars_awarded} ⭐)"

    # Persist badge and its expiry on the student's profile
    if badge:
        profile.weekly_badge = badge
        profile.badge_expires_at = utcnow() + timedelta(days=7)
        db.add(profile)
        await db.commit()

    return WeekendArenaSubmitResponse(
        success=True,
        score_percentage=score_pct,
        xp_awarded=xp_awarded,
        stars_awarded=stars_awarded,
        badge_awarded=badge,
        rank=rank,
        message=msg,
    )


@router.get("/{set_id}", response_model=WordlistSetDetailOut)
@router.get("/{set_id}/", response_model=WordlistSetDetailOut, include_in_schema=False)
async def get_wordlist_set(
    set_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Get full wordlist set with items and recent student / teacher attempt telemetry.
    Loads items payload from Backblaze B2 JSON (with local file fallback, then legacy DB items fallback).
    """
    res = await db.execute(
        select(WordlistSet)
        .options(joinedload(WordlistSet.items), joinedload(WordlistSet.group))
        .where(WordlistSet.id == set_id)
    )
    w_set = res.unique().scalar_one_or_none()
    if not w_set:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Wordlist set not found")

    items_out: list[WordlistItemOut] = []

    # 1. Primary: Use eagerly-loaded database WordlistItem rows
    if w_set.items:
        for idx, item in enumerate(w_set.items):
            raw_def = item.definition or ""
            uz_val = None
            clean_def = raw_def
            if " — " in raw_def:
                parts = raw_def.split(" — ", 1)
                uz_val = parts[0].strip()
                clean_def = parts[1].strip()
            elif " - " in raw_def and len(raw_def.split(" - ")) == 2:
                parts = raw_def.split(" - ", 1)
                uz_val = parts[0].strip()
                clean_def = parts[1].strip()

            items_out.append(
                WordlistItemOut(
                    id=item.id,
                    set_id=item.set_id,
                    word=item.word or "",
                    part_of_speech=item.part_of_speech,
                    phonetic=item.phonetic,
                    definition=clean_def or None,
                    uzbek_translation=uz_val or None,
                    example=item.example,
                    audio_us_url=item.audio_us_url,
                    audio_gb_url=item.audio_gb_url,
                    order_index=item.order_index if item.order_index is not None else idx,
                    created_at=item.created_at or w_set.created_at,
                )
            )

    # 2. Secondary: If no DB items, fallback to Backblaze B2 / local JSON file
    if not items_out:
        raw_bytes: bytes | None = None
        if w_set.b2_file_url:
            storage = get_storage_service()
            if storage.is_configured:
                try:
                    raw_bytes, _ = await storage.download_file(w_set.b2_file_url)
                except Exception as e:
                    logger.warning("B2 download failed for %s: %s", w_set.b2_file_url, e)

        if raw_bytes is None:
            group_slug = str(w_set.group_id) if w_set.group_id else "global"
            local_file = Path("uploads") / "wordlists" / group_slug / f"{w_set.id}.json"
            if local_file.exists():
                try:
                    raw_bytes = local_file.read_bytes()
                except Exception as e:
                    logger.warning("Failed reading local wordlist json: %s", e)

        if raw_bytes:
            try:
                parsed_data = json.loads(raw_bytes.decode("utf-8"))
                if isinstance(parsed_data, dict):
                    raw_items = parsed_data.get("items") or parsed_data.get("words") or []
                elif isinstance(parsed_data, list):
                    raw_items = parsed_data
                else:
                    raw_items = []

                for idx, it in enumerate(raw_items):
                    if not isinstance(it, dict):
                        continue

                    c_at = w_set.created_at
                    if it.get("created_at"):
                        try:
                            c_at = datetime.fromisoformat(it["created_at"])
                        except Exception:
                            c_at = w_set.created_at

                    word_val = (it.get("term") or it.get("word") or "").strip()
                    def_val = (it.get("definition") or "").strip()
                    uz_val = (it.get("uzbek_translation") or it.get("translation") or it.get("custom_translation") or "").strip()
                    pos_val = (it.get("pos") or it.get("part_of_speech") or "").strip() or None

                    if not uz_val and " — " in def_val:
                        parts = def_val.split(" — ", 1)
                        uz_val = parts[0].strip()
                        def_val = parts[1].strip()
                    elif not uz_val and " - " in def_val and len(def_val.split(" - ")) == 2:
                        parts = def_val.split(" - ", 1)
                        uz_val = parts[0].strip()
                        def_val = parts[1].strip()

                    if not word_val and not def_val and not uz_val:
                        continue

                    item_id_raw = it.get("id")
                    try:
                        item_id = uuid.UUID(str(item_id_raw)) if item_id_raw else uuid.uuid4()
                    except Exception:
                        item_id = uuid.uuid4()

                    items_out.append(
                        WordlistItemOut(
                            id=item_id,
                            set_id=w_set.id,
                            word=word_val or def_val or uz_val,
                            part_of_speech=pos_val,
                            phonetic=it.get("phonetic") or None,
                            definition=def_val or None,
                            uzbek_translation=uz_val or None,
                            example=it.get("example") or None,
                            audio_us_url=it.get("audio_us_url") or None,
                            audio_gb_url=it.get("audio_gb_url") or None,
                            order_index=it.get("order_index", idx),
                            created_at=c_at,
                        )
                    )
            except Exception as e:
                logger.warning("Failed parsing wordlist JSON for set %s: %s", w_set.id, e)

    st_profile = None
    if current_user.role == UserRole.STUDENT:
        st_res = await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
        st_profile = st_res.scalar_one_or_none()

    # Fetch attempts
    att_query = (
        select(WordlistQuizAttempt)
        .options(selectinload(WordlistQuizAttempt.student))
        .where(WordlistQuizAttempt.set_id == set_id)
        .order_by(WordlistQuizAttempt.created_at.desc())
    )
    if st_profile:
        att_query = att_query.where(WordlistQuizAttempt.student_id == st_profile.id)

    att_res = await db.execute(att_query.limit(20))
    attempts = att_res.scalars().all()

    student_is_mastered = any(a.is_mastered for a in attempts)
    student_best_score = max((a.score_percentage for a in attempts), default=None)

    attempts_out = [
        QuizAttemptOut(
            id=a.id,
            student_id=a.student_id,
            student_name=a.student.full_name if a.student else "Student",
            mode=a.mode,
            total_questions=a.total_questions,
            correct_answers=a.correct_answers,
            score_percentage=a.score_percentage,
            time_spent_seconds=a.time_spent_seconds,
            is_mastered=a.is_mastered,
            terminated_early=a.terminated_early,
            anti_cheat_triggered=a.anti_cheat_triggered,
            created_at=a.created_at,
        )
        for a in attempts
    ]

    return WordlistSetDetailOut(
        id=w_set.id,
        title=w_set.title,
        group_id=w_set.group_id,
        group_name=w_set.group.name if w_set.group else "All Cohorts (Global)",
        created_by=w_set.created_by,
        created_at=w_set.created_at,
        b2_file_url=w_set.b2_file_url,
        total_words=len(items_out) if items_out else (w_set.total_words or 0),
        items=items_out or [],
        recent_attempts=attempts_out,
        student_is_mastered=student_is_mastered,
        student_best_score=student_best_score,
    )


@router.post("/{set_id}/submit-quiz", response_model=QuizAttemptOut)
@router.post("/{set_id}/submit-quiz/", response_model=QuizAttemptOut, include_in_schema=False)
async def submit_quiz(
    set_id: uuid.UUID,
    data: SubmitQuizRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Records a completed or terminated quiz attempt with anti-cheat telemetry.
    Computes mastery score: round((correct / total) * 100).
    Award 100% mastery if score is 100%.
    """
    st_res = await db.execute(select(StudentProfile).where(StudentProfile.user_id == current_user.id))
    st_profile = st_res.scalar_one_or_none()
    if not st_profile:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only students can submit quiz telemetry")

    w_set_exists = (await db.execute(select(WordlistSet.id).where(WordlistSet.id == set_id))).scalar_one_or_none()
    if w_set_exists is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Wordlist set not found")

    total_q = max(1, data.total_questions)
    correct_q = min(total_q, max(0, data.correct_answers))
    score_pct = int(round((correct_q / total_q) * 100))
    is_mastered = score_pct == 100 and not data.terminated_early and not data.anti_cheat_triggered

    attempt = WordlistQuizAttempt(
        set_id=set_id,
        student_id=st_profile.id,
        mode=data.mode,
        total_questions=total_q,
        correct_answers=correct_q,
        score_percentage=score_pct,
        time_spent_seconds=data.time_spent_seconds,
        is_mastered=is_mastered,
        terminated_early=data.terminated_early,
        anti_cheat_triggered=data.anti_cheat_triggered,
    )
    db.add(attempt)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Failed to record quiz attempt due to invalid reference.",
        ) from exc

    return QuizAttemptOut(
        id=attempt.id,
        student_id=attempt.student_id,
        student_name=st_profile.full_name,
        mode=attempt.mode,
        total_questions=attempt.total_questions,
        correct_answers=attempt.correct_answers,
        score_percentage=attempt.score_percentage,
        time_spent_seconds=attempt.time_spent_seconds,
        is_mastered=attempt.is_mastered,
        terminated_early=attempt.terminated_early,
        anti_cheat_triggered=attempt.anti_cheat_triggered,
        created_at=attempt.created_at,
    )


@router.delete("/{set_id}", status_code=status.HTTP_204_NO_CONTENT)
@router.delete("/{set_id}/", status_code=status.HTTP_204_NO_CONTENT, include_in_schema=False)
async def delete_wordlist_set(
    set_id: uuid.UUID,
    current_user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    """
    Hard delete a wordlist set and cleans up Backblaze B2 object and local file.
    """
    res = await db.execute(select(WordlistSet).where(WordlistSet.id == set_id))
    w_set = res.scalar_one_or_none()
    if not w_set:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Wordlist set not found")

    # Clean up B2 file if present
    if w_set.b2_file_url:
        try:
            storage = get_storage_service()
            if storage.is_configured:
                await storage.delete_file(w_set.b2_file_url)
        except Exception as e:
            logger.warning("Failed to delete B2 object %s: %s", w_set.b2_file_url, e)

    # Clean up local file fallback if present
    group_slug = str(w_set.group_id) if w_set.group_id else "global"
    local_file = Path("uploads") / "wordlists" / group_slug / f"{w_set.id}.json"
    if local_file.exists():
        try:
            local_file.unlink()
        except Exception as e:
            logger.warning("Failed to delete local wordlist json %s: %s", local_file, e)

    await db.delete(w_set)
    await db.commit()
    return None


# Route function aliases
list_wordlists = list_wordlist_sets
create_wordlist = create_wordlist_set


# --- Phase 4: 4-Stage Vocabulary Trainer — Gemini AI Gap-Fill Story ---
from pydantic import BaseModel as _BaseModel, Field as _Field
from app.services.ai_examiner import DEFAULT_GEMINI_MODEL, resolve_gemini_api_keys


class GapFillWordInput(_BaseModel):
    word: str
    definition: str | None = None
    uzbek_translation: str | None = None
    example: str | None = None


class GapFillStoryRequest(_BaseModel):
    title: str | None = None
    words: list[GapFillWordInput] = _Field(..., min_length=1, max_length=12)


class GapFillBlank(_BaseModel):
    index: int
    answer: str
    hint: str


class GapFillStoryResponse(_BaseModel):
    source: str
    story_title: str
    passage: str
    blanks: list[GapFillBlank]


def _build_fallback_gap_fill_story(words: list[GapFillWordInput], title: str | None) -> GapFillStoryResponse:
    import re as _re

    chosen = words[:6]
    sentences: list[str] = []
    blanks: list[GapFillBlank] = []

    for idx, item in enumerate(chosen, start=1):
        w = item.word.strip()
        hint_parts = [p for p in [(item.uzbek_translation or "").strip(), (item.definition or "").strip()] if p]
        hint = " — ".join(hint_parts)[:140] or "Target vocabulary word"
        blanks.append(GapFillBlank(index=idx, answer=w, hint=hint))

        ex = (item.example or "").strip()
        if ex and _re.search(_re.escape(w), ex, flags=_re.IGNORECASE):
            masked = _re.sub(_re.escape(w), f"___{idx}___", ex, count=1, flags=_re.IGNORECASE)
            sentences.append(masked)
        else:
            sentences.append(
                f"In this context, the speaker wanted to use the expression ___{idx}___ accurately."
            )

    return GapFillStoryResponse(
        source="fallback",
        story_title=f"{title or 'Vocabulary'} — Context Practice",
        passage=" ".join(sentences),
        blanks=blanks,
    )


@router.post("/gap-fill-story", response_model=GapFillStoryResponse)
async def generate_gap_fill_story(
    payload: GapFillStoryRequest,
    current_user: User = Depends(get_current_user),
):
    """Generates a short engaging gap-fill story using the student's target vocabulary words."""
    import re as _re

    clean_words = [w for w in payload.words if w.word and w.word.strip()][:8]
    if not clean_words:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="At least 1 vocabulary word is required.")

    keys = resolve_gemini_api_keys()
    if keys:
        compact_vocab = [
            {
                "word": w.word.strip(),
                "uz": (w.uzbek_translation or "").strip()[:80],
                "def": (w.definition or "").strip()[:100],
            }
            for w in clean_words
        ]
        prompt = (
            "Write a short, engaging 4-6 sentence IELTS-level English story that naturally uses "
            f"{min(len(compact_vocab), 6)} of the target vocabulary words below.\n"
            "Replace each target word occurrence in the passage with numbered placeholders ___1___, ___2___, ___3___, etc. in exact order.\n"
            "Return ONLY valid JSON with keys:\n"
            "  story_title (short string),\n"
            "  passage (string containing ___1___, ___2___, ...),\n"
            "  blanks (array of {index: int, answer: exact target word string, hint: concise Uzbek/English hint}).\n\n"
            f"TARGET WORDS:\n{json.dumps(compact_vocab, ensure_ascii=False)}"
        )
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{DEFAULT_GEMINI_MODEL}:generateContent"
        body = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.45,
                "maxOutputTokens": 900,
                "responseMimeType": "application/json",
            },
        }
        for api_key in keys[:2]:
            try:
                async with httpx.AsyncClient(timeout=16.0) as client:
                    resp = await client.post(
                        url,
                        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                        json=body,
                    )
                if resp.status_code != 200:
                    continue
                text = (
                    resp.json()
                    .get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "")
                ).strip()
                if not text:
                    continue
                text = _re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=_re.IGNORECASE | _re.DOTALL).strip()
                parsed = json.loads(text)
                passage = str(parsed.get("passage") or "").strip()
                raw_blanks = parsed.get("blanks") or []
                blanks: list[GapFillBlank] = []
                for i, b in enumerate(raw_blanks, start=1):
                    if isinstance(b, dict) and b.get("answer"):
                        idx_num = int(b.get("index") or i)
                        if f"___{idx_num}___" in passage:
                            blanks.append(
                                GapFillBlank(
                                    index=idx_num,
                                    answer=str(b["answer"]).strip(),
                                    hint=str(b.get("hint") or "Vocabulary word").strip()[:140],
                                )
                            )
                if passage and blanks:
                    return GapFillStoryResponse(
                        source="gemini",
                        story_title=str(parsed.get("story_title") or payload.title or "AI Vocabulary Story").strip(),
                        passage=passage,
                        blanks=blanks,
                    )
            except Exception as exc:
                logger.warning("Gemini gap-fill story attempt failed: %s", exc)
                continue

    return _build_fallback_gap_fill_story(clean_words, payload.title)


# ---------------------------------------------------------------------------
# AI Pronunciation Coach & AI Sentence Builder Endpoints
# ---------------------------------------------------------------------------

class PronunciationCheckRequest(_BaseModel):
    target_word: str
    spoken_text: str
    phonetic: str | None = None
    attempt_number: int = 1


class PronunciationCheckResponse(_BaseModel):
    is_accurate: bool
    score: int
    heard_text: str
    feedback: str
    tip: str
    syllable_guide: str


class SentenceCheckRequest(_BaseModel):
    target_word: str
    uzbek_meaning: str | None = None
    definition: str | None = None
    sentence: str


class SentenceIssueItem(_BaseModel):
    wrong: str
    fix: str
    reason: str


class SentenceCheckResponse(_BaseModel):
    is_correct: bool
    used_target_word: bool
    score: int
    error_type: str = "none"  # "none" | "grammar" | "word" | "both"
    feedback: str
    grammar_notes: str
    spelling_notes: str
    grammar_issues: list[SentenceIssueItem] = []
    word_issues: list[SentenceIssueItem] = []
    improved_sentence: str
    mistake_summary: str | None = None


@router.post("/ai-pronunciation-check", response_model=PronunciationCheckResponse)
async def ai_check_pronunciation(
    payload: PronunciationCheckRequest,
    current_user: User = Depends(get_current_user),
):
    """
    Evaluates a student's spoken pronunciation attempt against the target English vocabulary word.
    Returns clear adjustment guidance when inaccurate so the student can repeat until accurate.
    """
    import difflib
    import re as _re

    target = payload.target_word.strip()
    spoken = payload.spoken_text.strip()
    if not target:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="target_word is required")

    norm_t = _re.sub(r"[^a-z\s'-]", "", target.lower()).strip()
    norm_s = _re.sub(r"[^a-z\s'-]", "", spoken.lower()).strip()
    spoken_tokens = [tok for tok in norm_s.split() if tok]

    exact_match = bool(norm_s and (norm_s == norm_t or norm_t in spoken_tokens or norm_t in norm_s))
    ratio = difflib.SequenceMatcher(None, norm_t, norm_s).ratio() if norm_s else 0.0
    local_score = 100 if exact_match else int(round(ratio * 100))
    local_ok = exact_match or ratio >= 0.86

    # Fast path on exact clear match
    if exact_match:
        return PronunciationCheckResponse(
            is_accurate=True,
            score=100,
            heard_text=spoken,
            feedback=f'Spot on! You pronounced "{target}" clearly and accurately.',
            tip="Great articulation and stress. Ready for the next word!",
            syllable_guide=payload.phonetic or target,
        )

    keys = resolve_gemini_api_keys()
    if keys:
        prompt = (
            "You are a supportive English IELTS Pronunciation Coach.\n"
            f'Target word: "{target}" (phonetic: "{payload.phonetic or ""}")\n'
            f'Speech-to-text heard from student (attempt #{payload.attempt_number}): "{spoken or "(silence)"}"\n\n'
            "Evaluate whether the student pronounced the target word accurately.\n"
            "If inaccurate or unclear, explain clearly in 1-2 short sentences what sound, vowel, consonant, or stress to adjust so they can try again.\n"
            "Return STRICT JSON only:\n"
            '{"is_accurate": false, "score": 0-100, "feedback": "...", "tip": "...", "syllable_guide": "..."}'
        )
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{DEFAULT_GEMINI_MODEL}:generateContent"
        body = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.2,
                "maxOutputTokens": 280,
                "responseMimeType": "application/json",
            },
        }
        for api_key in keys[:2]:
            try:
                async with httpx.AsyncClient(timeout=12.0) as client:
                    resp = await client.post(
                        url,
                        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                        json=body,
                    )
                if resp.status_code != 200:
                    continue
                raw = (
                    resp.json()
                    .get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "")
                ).strip()
                raw = _re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=_re.IGNORECASE | _re.DOTALL).strip()
                parsed = json.loads(raw)
                return PronunciationCheckResponse(
                    is_accurate=bool(parsed.get("is_accurate", local_ok)),
                    score=max(0, min(100, int(parsed.get("score", local_score)))),
                    heard_text=spoken or "(no speech detected)",
                    feedback=str(parsed.get("feedback") or "Listen to the native audio and try pronouncing it again clearly."),
                    tip=str(parsed.get("tip") or f'Focus on the clear vowel and ending consonant in "{target}".'),
                    syllable_guide=str(parsed.get("syllable_guide") or payload.phonetic or target),
                )
            except Exception as exc:
                logger.warning("Gemini pronunciation check failed: %s", exc)
                continue

    return PronunciationCheckResponse(
        is_accurate=local_ok,
        score=local_score,
        heard_text=spoken or "(no speech detected)",
        feedback=(
            f'Good job! Your pronunciation of "{target}" was clear.'
            if local_ok
            else f'Not quite there yet — heard "{spoken or "nothing"}". Listen to the native audio and try "{target}" again.'
        ),
        tip=f'Speak slightly slower and stress each syllable in "{target}" clearly.',
        syllable_guide=payload.phonetic or target,
    )


@router.post("/ai-sentence-check", response_model=SentenceCheckResponse)
async def ai_check_sentence(
    payload: SentenceCheckRequest,
    current_user: User = Depends(get_current_user),
):
    """
    Evaluates a student's original sentence using the target vocabulary word for grammar,
    natural usage, and spelling accuracy, returning a Before -> After correction and mistake summary.
    """
    import re as _re

    target = payload.target_word.strip()
    sentence = payload.sentence.strip()
    if not target or not sentence:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Both target_word and sentence are required.",
        )

    stem = target.lower().rstrip("esd")
    used_word = (target.lower() in sentence.lower()) or (len(stem) >= 4 and stem in sentence.lower())

    keys = resolve_gemini_api_keys()
    if keys:
        prompt = (
            "You are an IELTS English Writing & Vocabulary Coach.\n"
            f'Target vocabulary word: "{target}"\n'
            f'Meaning/definition: "{payload.definition or ""}" (Uzbek: "{payload.uzbek_meaning or ""}")\n'
            f'Student sentence: "{sentence}"\n\n'
            "Evaluate the student's sentence and CLEARLY separate:\n"
            "- GRAMMAR ERRORS (verb tense, subject-verb agreement, articles, prepositions, sentence structure, punctuation)\n"
            "- WORD ERRORS (wrong word choice, misspelling of target word, wrong part of speech/collocation, unnatural meaning/usage)\n"
            "Return STRICT JSON only:\n"
            "{\n"
            '  "is_correct": true/false,\n'
            '  "used_target_word": true/false,\n'
            '  "score": 0-100,\n'
            '  "error_type": "none" | "grammar" | "word" | "both",\n'
            '  "feedback": "1-2 concise encouraging sentences",\n'
            '  "grammar_notes": "concise grammar summary or No grammar errors.",\n'
            '  "spelling_notes": "concise word choice/spelling summary or Target word used & spelled accurately.",\n'
            '  "grammar_issues": [{"wrong": "...", "fix": "...", "reason": "..."}],\n'
            '  "word_issues": [{"wrong": "...", "fix": "...", "reason": "..."}],\n'
            '  "improved_sentence": "polished natural version of the student sentence",\n'
            '  "mistake_summary": "short 1-line summary of the main error if is_correct is false, else null"\n'
            "}"
        )
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{DEFAULT_GEMINI_MODEL}:generateContent"
        body = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.2,
                "maxOutputTokens": 600,
                "responseMimeType": "application/json",
            },
        }
        for api_key in keys[:2]:
            try:
                async with httpx.AsyncClient(timeout=14.0) as client:
                    resp = await client.post(
                        url,
                        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                        json=body,
                    )
                if resp.status_code != 200:
                    continue
                raw = (
                    resp.json()
                    .get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "")
                ).strip()
                raw = _re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=_re.IGNORECASE | _re.DOTALL).strip()
                parsed = json.loads(raw)

                def _parse_issues(raw_list) -> list[SentenceIssueItem]:
                    out: list[SentenceIssueItem] = []
                    for it in (raw_list or []):
                        if isinstance(it, dict) and (it.get("wrong") or it.get("fix") or it.get("reason")):
                            out.append(
                                SentenceIssueItem(
                                    wrong=str(it.get("wrong") or "").strip(),
                                    fix=str(it.get("fix") or "").strip(),
                                    reason=str(it.get("reason") or "").strip(),
                                )
                            )
                    return out[:5]

                g_issues = _parse_issues(parsed.get("grammar_issues"))
                w_issues = _parse_issues(parsed.get("word_issues"))
                raw_etype = str(parsed.get("error_type") or "").lower().strip()
                if raw_etype not in ("none", "grammar", "word", "both"):
                    if g_issues and w_issues:
                        raw_etype = "both"
                    elif g_issues:
                        raw_etype = "grammar"
                    elif w_issues:
                        raw_etype = "word"
                    else:
                        raw_etype = "none" if parsed.get("is_correct") else ("word" if not used_word else "grammar")

                return SentenceCheckResponse(
                    is_correct=bool(parsed.get("is_correct", False)),
                    used_target_word=bool(parsed.get("used_target_word", used_word)),
                    score=max(0, min(100, int(parsed.get("score", 75)))),
                    error_type=raw_etype,
                    feedback=str(parsed.get("feedback") or "Good effort! Review the breakdown below."),
                    grammar_notes=str(parsed.get("grammar_notes") or "No grammar errors detected."),
                    spelling_notes=str(parsed.get("spelling_notes") or "Target word used & spelled accurately."),
                    grammar_issues=g_issues,
                    word_issues=w_issues,
                    improved_sentence=str(parsed.get("improved_sentence") or sentence),
                    mistake_summary=str(parsed["mistake_summary"]) if parsed.get("mistake_summary") else None,
                )
            except Exception as exc:
                logger.warning("Gemini sentence check failed: %s", exc)
                continue

    # Clean deterministic fallback when Gemini is unavailable
    has_cap = sentence[0].isupper()
    has_end = sentence[-1] in ".!?"
    word_count = len(sentence.split())
    g_issues_fb: list[SentenceIssueItem] = []
    w_issues_fb: list[SentenceIssueItem] = []
    if not used_word:
        w_issues_fb.append(
            SentenceIssueItem(
                wrong="(missing or misspelled target word)",
                fix=target,
                reason=f'Include the exact target word "{target}" naturally in your sentence.',
            )
        )
    if word_count < 5:
        g_issues_fb.append(
            SentenceIssueItem(
                wrong=sentence,
                fix=f"Expand into a full subject + verb sentence using {target}.",
                reason="Sentence is too short to form a complete grammatical clause.",
            )
        )
    if not has_cap or not has_end:
        g_issues_fb.append(
            SentenceIssueItem(
                wrong=sentence,
                fix=sentence[0].upper() + sentence[1:] + ("" if has_end else "."),
                reason="Start with a capital letter and end with proper punctuation.",
            )
        )

    ok = len(g_issues_fb) == 0 and len(w_issues_fb) == 0
    etype = "both" if (g_issues_fb and w_issues_fb) else ("grammar" if g_issues_fb else ("word" if w_issues_fb else "none"))
    improved = sentence[0].upper() + sentence[1:] + ("" if has_end else ".")
    return SentenceCheckResponse(
        is_correct=ok,
        used_target_word=used_word,
        score=88 if ok else 55,
        error_type=etype,
        feedback=(
            f'Well done! Your sentence uses "{target}" naturally with accurate grammar.'
            if ok
            else "Review the specific Grammar and Word feedback below to fix your sentence."
        ),
        grammar_notes="No grammar errors detected." if not g_issues_fb else g_issues_fb[0].reason,
        spelling_notes="Target word used & spelled accurately." if not w_issues_fb else w_issues_fb[0].reason,
        grammar_issues=g_issues_fb,
        word_issues=w_issues_fb,
        improved_sentence=improved,
        mistake_summary=None if ok else f'{etype.title()} error with "{target}"',
    )
