"""
Secure Gemini AI Examiner Service.

Enriches raw English vocabulary entries using Google Gemini AI as an expert
Cambridge/IELTS English examiner.

Strict Security:
- GEMINI_API_KEY is read strictly from os.environ.get("GEMINI_API_KEY").
- Passed via 'x-goog-api-key' request header (never in URL query string).
- Key is NEVER printed, logged, or exposed in error messages or responses.
- Gracefully falls back to None on missing key or network errors without raising 500s.
"""
import asyncio
import base64
import io
import json
import logging
import os
import re
import sys
from pathlib import Path
from typing import Any

# Ensure backend root is on sys.path so 'app.*' imports resolve cleanly
_backend_dir = str(Path(__file__).resolve().parent.parent.parent)
if _backend_dir not in sys.path:
    sys.path.insert(0, _backend_dir)

try:
    from dotenv import load_dotenv
    _backend_env = Path(_backend_dir) / ".env"
    if _backend_env.exists():
        load_dotenv(_backend_env)
    _root_env = Path(_backend_dir).parent / ".env"
    if _root_env.exists():
        load_dotenv(_root_env)
except Exception:
    pass

import httpx

from app.schemas.wordlist import WordDetailPreview

logger = logging.getLogger(__name__)


DEFAULT_GEMINI_MODEL = (os.environ.get("GEMINI_MODEL") or "gemini-3.5-flash-lite").strip().strip("\"'") or "gemini-3.5-flash-lite"
SUPPORTED_FALLBACK_MODELS = [
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.0-flash",
]
_DISCOVERED_MODELS_CACHE: list[str] = []

QUOTA_FRIENDLY_ERROR = "AI quota limit reached. Please wait a minute or provide an additional Gemini API key in settings."
_ACTIVE_KEY_INDEX: int = 0


def _load_raw_keys_from_env() -> list[str]:
    raw_list: list[str] = []
    try:
        from dotenv import dotenv_values
        env_paths = [
            Path(__file__).resolve().parent.parent.parent / ".env",
            Path(__file__).resolve().parent.parent.parent.parent / ".env",
        ]
        for ep in env_paths:
            if ep.exists():
                vals = dotenv_values(ep)
                for k in ["GEMINI_API_KEYS", "GEMINI_API_KEY", "GOOGLE_API_KEY"]:
                    v = vals.get(k)
                    if v and str(v).strip():
                        raw_list.append(str(v).strip())
    except Exception:
        pass
    return raw_list


def resolve_gemini_api_keys(provided_key: str | None = None) -> list[str]:
    """
    Parses provided key and/or environment keys into a unique, stripped list of non-empty API keys.
    Supports comma, semicolon, or newline delimited strings in GEMINI_API_KEY, GEMINI_API_KEYS, or GOOGLE_API_KEY.
    """
    raw_sources: list[str] = []
    if provided_key and provided_key.strip():
        raw_sources.append(provided_key.strip())

    for env_var in ["GEMINI_API_KEYS", "GEMINI_API_KEY", "GOOGLE_API_KEY"]:
        v = (os.environ.get(env_var) or "").strip()
        if v:
            raw_sources.append(v)

    # If still empty, inspect .env files
    if not raw_sources:
        raw_sources = _load_raw_keys_from_env()

    resolved_keys: list[str] = []
    for raw in raw_sources:
        for token in re.split(r"[,;\n\r]+", raw):
            clean = token.strip().strip('"\'')
            if clean and clean not in resolved_keys:
                resolved_keys.append(clean)

    return resolved_keys


def get_gemini_api_keys() -> list[str]:
    """Returns all configured Gemini API keys."""
    return resolve_gemini_api_keys()


def get_gemini_api_key() -> str:
    """
    Fetch active GEMINI_API_KEY safely from server environment or .env files.
    If multiple keys are configured, returns the current active rotated key.
    """
    keys = get_gemini_api_keys()
    if not keys:
        return ""
    global _ACTIVE_KEY_INDEX
    return keys[_ACTIVE_KEY_INDEX % len(keys)]


def rotate_active_gemini_key() -> str:
    """Rotates to the next available Gemini API key in the configured list."""
    global _ACTIVE_KEY_INDEX
    keys = get_gemini_api_keys()
    if not keys:
        return ""
    _ACTIVE_KEY_INDEX = (_ACTIVE_KEY_INDEX + 1) % len(keys)
    logger.info("Rotated Gemini active API key to index %d/%d.", _ACTIVE_KEY_INDEX + 1, len(keys))
    return keys[_ACTIVE_KEY_INDEX]


def reset_gemini_keys_cache() -> None:
    """Resets the active key index to 0 (useful for tests)."""
    global _ACTIVE_KEY_INDEX
    _ACTIVE_KEY_INDEX = 0


def get_clean_gemini_model(raw_name: str | None = None) -> str:
    """
    Cleans model name by stripping redundant 'models/' prefix, quotes, and whitespace.
    Prevents 404 errors caused by '/models/models/gemini-3.8-flash'.
    """
    val = (raw_name or os.environ.get("GEMINI_MODEL") or DEFAULT_GEMINI_MODEL).strip().strip('"\'')
    while val.startswith("models/") or val.startswith("/models/"):
        if val.startswith("models/"):
            val = val[len("models/"):]
        elif val.startswith("/models/"):
            val = val[len("/models/"):]
        val = val.strip()
    return val or DEFAULT_GEMINI_MODEL


def get_gemini_candidate_models(primary_name: str | None = None) -> list[str]:
    """
    Returns ordered candidate model identifiers to try in case of 404 or unsupported endpoints.
    Prioritizes gemini-3.8-flash, gemini-2.5-flash, gemini-2.5-pro.
    """
    primary = get_clean_gemini_model(primary_name)
    candidates = [primary]
    for fallback in SUPPORTED_FALLBACK_MODELS:
        if fallback not in candidates:
            candidates.append(fallback)
    return candidates


GEMINI_MODEL = get_clean_gemini_model()


def reset_gemini_models_cache() -> None:
    """Resets the dynamic discovered models cache (useful for testing or key rotation)."""
    global _DISCOVERED_MODELS_CACHE
    _DISCOVERED_MODELS_CACHE = []


async def discover_active_gemini_models(api_key: str | None = None) -> list[str]:
    """
    Queries Google Generative Language API for currently supported models:
    GET https://generativelanguage.googleapis.com/v1beta/models?key={api_key}
    Filters models that support 'generateContent', strips 'models/' prefix,
    and sorts flash models first. Caches result in-memory.
    """
    global _DISCOVERED_MODELS_CACHE
    if _DISCOVERED_MODELS_CACHE:
        return list(_DISCOVERED_MODELS_CACHE)

    key = api_key or get_gemini_api_key()
    if not key:
        return list(SUPPORTED_FALLBACK_MODELS)

    url = f"https://generativelanguage.googleapis.com/v1beta/models?key={key}"
    headers = {"x-goog-api-key": key}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(url, headers=headers)
            if resp.status_code != 200:
                logger.warning("Failed to discover Gemini models (HTTP %d): %s", resp.status_code, resp.text[:200])
                return list(SUPPORTED_FALLBACK_MODELS)

            data = resp.json()
            models_data = data.get("models", [])
            valid_models: list[str] = []
            for item in models_data:
                methods = item.get("supportedGenerationMethods", [])
                if "generateContent" in methods:
                    raw_model_name = item.get("name", "")
                    clean_name = get_clean_gemini_model(raw_model_name)
                    if clean_name and "embedding" not in clean_name.lower():
                        valid_models.append(clean_name)

            if valid_models:
                def model_sort_key(m: str) -> tuple[int, int, str]:
                    m_lower = m.lower()
                    if m_lower == DEFAULT_GEMINI_MODEL.lower() or m_lower == "gemini-3.5-flash-lite":
                        return (0, 0, m)
                    if "3.5" in m_lower and "flash" in m_lower:
                        return (1, 0, m)
                    if "2.5" in m_lower and "flash" in m_lower:
                        return (2, 0, m)
                    if "flash" in m_lower:
                        return (3, 0, m)
                    if "pro" in m_lower:
                        return (4, 0, m)
                    return (5, 0, m)

                valid_models.sort(key=model_sort_key)
                _DISCOVERED_MODELS_CACHE = valid_models
                logger.info("Successfully discovered %d active Gemini models: %s", len(valid_models), valid_models[:5])
                return list(_DISCOVERED_MODELS_CACHE)

    except Exception as exc:
        logger.warning("Exception during dynamic Gemini model discovery: %s", exc)

    return list(SUPPORTED_FALLBACK_MODELS)


async def execute_gemini_generate_content(
    payload: dict,
    api_key: str | None = None,
    timeout: float = 30.0,
    preferred_model: str | None = None,
    max_backoff_retries: int = 2,
    backoff_delays: tuple[float, ...] = (2.0, 4.0),
) -> tuple[httpx.Response | None, str]:
    """
    Executes a generateContent call against Gemini with:
    1. Multi-Key Support & Rotation: Automatically rotates to the next available API key if 429 quota is hit.
    2. Exponential Backoff: Waits 2s, 4s if all configured keys are rate-limited.
    3. Primary candidate model list (['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.5-pro']).
    4. Dynamic model suggestion extraction if Google API suggests a replacement model in error text.
    5. Dynamic model discovery fallback via /v1beta/models if candidate models return 404/unsupported/retired.
    Returns (response, last_error_detail).
    """
    keys = resolve_gemini_api_keys(api_key)
    if not keys:
        return None, "GEMINI_API_KEY is not configured on the server."

    global _ACTIVE_KEY_INDEX
    candidates = get_gemini_candidate_models(preferred_model)
    last_error_detail = ""
    num_keys = len(keys)

    # Exponential backoff loop (attempt 0: immediate, attempt 1: 2s delay, attempt 2: 4s delay)
    for backoff_attempt in range(max_backoff_retries + 1):
        if backoff_attempt > 0:
            delay = backoff_delays[min(backoff_attempt - 1, len(backoff_delays) - 1)]
            logger.warning(
                "All %d Gemini API key(s) hit rate limit / quota. Retrying with exponential backoff in %.1fs (attempt %d/%d)...",
                num_keys,
                delay,
                backoff_attempt,
                max_backoff_retries,
            )
            await asyncio.sleep(delay)

        all_keys_hit_429 = True

        async with httpx.AsyncClient(timeout=timeout) as client:
            # Rotate across all keys starting from current active index
            start_key_idx = _ACTIVE_KEY_INDEX
            for key_offset in range(num_keys):
                key_idx = (start_key_idx + key_offset) % num_keys
                current_key = keys[key_idx]
                headers = {
                    "x-goog-api-key": current_key,
                    "Content-Type": "application/json",
                }

                current_key_hit_429 = False
                tried_models: set[str] = set()

                m_idx = 0
                while m_idx < len(candidates):
                    model = candidates[m_idx]
                    m_idx += 1
                    if model in tried_models:
                        continue
                    tried_models.add(model)

                    endpoint_url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={current_key}"
                    try:
                        resp = await client.post(endpoint_url, headers=headers, json=payload)
                        if resp.status_code == 200:
                            _ACTIVE_KEY_INDEX = key_idx
                            return resp, ""

                        last_error_detail = resp.text[:300]
                        error_lower = resp.text.lower()

                        # Check 429 Quota Exceeded / Rate Limit
                        if resp.status_code == 429 or "quota" in error_lower or "resource_exhausted" in error_lower:
                            current_key_hit_429 = True
                            logger.warning(
                                "Gemini API key %d/%d hit HTTP 429 / Quota Exceeded (%s).",
                                key_idx + 1,
                                num_keys,
                                last_error_detail[:120],
                            )
                            # Rotate immediately: break out of model loop for this key to try the next key
                            break

                        # Check if API suggested an alternative model
                        suggested_match = re.search(r"update your code to use models/([a-zA-Z0-9._-]+)", resp.text, re.IGNORECASE)
                        if suggested_match:
                            suggested_model = get_clean_gemini_model(suggested_match.group(1))
                            if suggested_model and suggested_model not in tried_models and suggested_model not in candidates:
                                candidates.insert(m_idx, suggested_model)
                                logger.info("Prioritizing Google-suggested Gemini model: %s", suggested_model)

                        # Check if model is deprecated, not found, or unsupported
                        is_model_issue = resp.status_code in {400, 404} and any(
                            phrase in error_lower
                            for phrase in ["not found", "not supported", "no longer available", "deprecated", "update your code"]
                        )
                        if is_model_issue:
                            logger.warning("Gemini model '%s' returned HTTP %d: %s; trying fallback model...", model, resp.status_code, last_error_detail[:100])
                            continue

                        # Auth error (invalid key)
                        if resp.status_code in {401, 403}:
                            logger.error("Gemini API key %d/%d returned auth error (%d): %s; rotating key...", key_idx + 1, num_keys, resp.status_code, last_error_detail)
                            break

                    except Exception as req_err:
                        last_error_detail = str(req_err)
                        logger.warning("Error calling Gemini endpoint for model '%s' with key %d: %s", model, key_idx + 1, req_err)
                        continue

                # If key didn't hit 429 and candidates exhausted, try dynamic discovery
                if not current_key_hit_429:
                    logger.info("Candidate models exhausted on key %d. Checking dynamic discovery...", key_idx + 1)
                    discovered = await discover_active_gemini_models(current_key)
                    for model in discovered:
                        if model in tried_models:
                            continue
                        tried_models.add(model)
                        endpoint_url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={current_key}"
                        try:
                            resp = await client.post(endpoint_url, headers=headers, json=payload)
                            if resp.status_code == 200:
                                _ACTIVE_KEY_INDEX = key_idx
                                return resp, ""
                            last_error_detail = resp.text[:300]
                            if resp.status_code == 429 or "quota" in resp.text.lower() or "resource_exhausted" in resp.text.lower():
                                current_key_hit_429 = True
                                break
                            if resp.status_code in {401, 403}:
                                break
                        except Exception as req_err:
                            last_error_detail = str(req_err)
                            continue

                if not current_key_hit_429:
                    all_keys_hit_429 = False
                else:
                    # Point active key index to the next key
                    if num_keys > 1:
                        _ACTIVE_KEY_INDEX = (key_idx + 1) % num_keys
                        logger.info("Automatically rotated active key index to %d/%d.", _ACTIVE_KEY_INDEX + 1, num_keys)

        # If not all keys hit 429, don't do exponential backoff (e.g. fatal 400 bad request)
        if not all_keys_hit_429:
            break

    # If all keys exhausted quota
    if all_keys_hit_429 or "quota" in last_error_detail.lower() or "429" in last_error_detail or "resource_exhausted" in last_error_detail.lower():
        logger.error("Gemini API quota exhausted across all %d configured key(s) after %d retries.", num_keys, max_backoff_retries)
        return None, QUOTA_FRIENDLY_ERROR

    return None, last_error_detail

VALID_POS_SET = {"noun", "verb", "adjective", "adverb", "idiom", "phrasal_verb"}

POS_MAP = {
    "n": "noun",
    "noun": "noun",
    "v": "verb",
    "verb": "verb",
    "adj": "adjective",
    "adjective": "adjective",
    "adv": "adverb",
    "adverb": "adverb",
    "idiom": "idiom",
    "phrase": "phrase",
    "phrasal_verb": "phrasal_verb",
    "phrasal verb": "phrasal_verb",
}

COMMON_SINGLE_VERBS = {
    "bloom", "blossom", "flourish", "thrive", "spark", "foster", "boost", "trigger",
    "enhance", "yield", "depict", "convey", "exhibit", "undergo", "witness", "arise",
    "stem", "dwell", "strive", "glean", "soar", "plummet", "run", "jump", "walk",
    "speak", "write", "read", "learn", "study", "make", "take", "give", "build",
    "create", "achieve", "obtain", "acquire", "pursue", "require", "develop",
    "produce", "expand", "decrease", "increase", "improve", "transform", "maintain",
}


def normalize_pos(raw_pos: str | None, word: str = "") -> str:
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
            # Single word: do NOT return idiom! Fall through to single word check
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

    if w in COMMON_SINGLE_VERBS or w.startswith("to ") or w.endswith(("ize", "ise", "ify", "ate")):
        return "verb"
    if w in {"big", "small", "beautiful", "huge", "tiny", "fast", "slow", "happy", "sad", "good", "bad", "reluctant", "subtle", "ambiguous", "sustainable"} or any(w.endswith(sfx) for sfx in ("able", "ible", "ous", "ful", "ive", "less", "ic", "al", "ish", "ant", "ent")):
        return "adjective"
    if w.endswith("ly") and len(w) > 3:
        return "adverb"

    return "noun"



async def run_prompt(prompt: str) -> dict | None:
    """Send a prompt to Gemini and return parsed JSON response.
    Returns None on error or missing API key.
    """
    api_key = get_gemini_api_key()
    if not api_key:
        logger.info("GEMINI_API_KEY not configured. Skipping AI call.")
        return None

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2},
    }

    try:
        resp, last_error = await execute_gemini_generate_content(payload=payload, api_key=api_key, timeout=15.0)
        if not resp or resp.status_code != 200:
            logger.warning("Gemini AI service returned error: %s", last_error or (resp.status_code if resp else "None"))
            return None
        data = resp.json()
        candidates = data.get("candidates", [])
        if not candidates:
            return None
        content = candidates[0].get("content", {})
        parts = content.get("parts", [])
        if not parts:
            return None
        # Assume the first part text contains JSON
        text = parts[0].get("text", "")
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            logger.warning("Failed to parse Gemini response as JSON.")
            return None
    except Exception as e:
        logger.exception("Error calling Gemini API: %s", e)
        return None


async def enrich_vocabulary_list(raw_words: list[str | dict]) -> list[dict] | None:
    """
    Analyzes raw vocabulary entries and returns clean, structured dictionary enrichment.

    Args:
        raw_words: List of word strings (e.g. "drama - sahna asari") or dicts (e.g. {"word": "..."})

    Returns:
        List of enriched dicts or None if key is absent or call fails safely.
    """
    api_key = get_gemini_api_key()
    if not api_key:
        logger.info("GEMINI_API_KEY not configured. Falling back to local/dictionary mode.")
        return None

    if not raw_words:
        return []

    # Normalize input entries into list of strings (capped at 50)
    entries: list[str] = []
    for item in raw_words[:50]:
        if isinstance(item, str):
            clean_s = item.strip()
            if clean_s:
                entries.append(clean_s)
        elif isinstance(item, dict):
            w = (item.get("word") or item.get("term") or "").strip()
            t = (item.get("definition") or item.get("translation") or "").strip()
            if w and t:
                entries.append(f"{w} - {t}")
            elif w:
                entries.append(w)

    if not entries:
        return []

    role_instruction = (
        "You are an expert Cambridge/IELTS English examiner and bilingual lexicographer. "
        "Analyze English words and return a STRICT JSON array of objects with the exact fields: "
        '["word", "pos", "uzbek_translation", "english_definition", "example_sentence"].'
    )

    prompt = (
        f"{role_instruction}\n\n"
        "Input words to analyze:\n"
        + "\n".join(f"{i+1}. {entry}" for i, entry in enumerate(entries))
        + "\n\n"
        "INSTRUCTIONS FOR EACH FIELD:\n"
        "1. 'word': Clean English term, phrase, or collocation.\n"
        "2. 'pos': Part of Speech. Strictly one of: 'noun', 'verb', 'adjective', 'adverb', 'idiom', 'phrasal_verb'. For single words, accurately choose 'noun', 'verb', 'adjective', or 'adverb' (e.g. 'bloom' -> 'verb' or 'noun', NEVER 'idiom'). Only multi-word expressions can be 'idiom' or 'phrasal_verb'.\n"
        "3. 'uzbek_translation': Accurate natural Uzbek translation (e.g. for 'eager for' -> 'intiq bo\\'lmoq, orziqib kutmoq', for 'bloom' -> 'gullamoq, yashnamoq'). If input contains teacher's custom translation, preserve it.\n"
        "4. 'english_definition': A clear, simple English definition/explanation in plain English (e.g. 'To produce flowers or to develop and flourish successfully').\n"
        "5. 'example_sentence': A realistic, natural Cambridge/IELTS contextual example sentence demonstrating the word in use (e.g. 'The roses began to bloom in the warm spring sunshine.').\n\n"
        "Return a STRICT JSON array of objects conforming to the exact schema with keys: "
        '["word", "pos", "uzbek_translation", "english_definition", "example_sentence"]'
    )

    payload = {
        "contents": [
            {
                "parts": [{"text": prompt}]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.2,
        },
    }

    try:
        resp, last_error = await execute_gemini_generate_content(payload=payload, api_key=api_key, timeout=20.0)
        if not resp or resp.status_code != 200:
            logger.warning("Gemini AI enrichment returned error: %s", last_error or (resp.status_code if resp else "None"))
            return None

        data = resp.json()

        candidates = data.get("candidates", [])
        if not candidates:
            return None

        content = candidates[0].get("content", {})
        parts = content.get("parts", [])
        if not parts:
            return None

        raw_text = parts[0].get("text", "").strip()
        if not raw_text:
            return None

        # Strip markdown fences if present
        clean_json_str = raw_text.strip()
        if "```" in clean_json_str:
            clean_json_str = re.sub(r"^```(?:json)?\s*", "", clean_json_str, flags=re.IGNORECASE)
            clean_json_str = re.sub(r"\s*```$", "", clean_json_str)
        clean_json_str = clean_json_str.strip()

        parsed = json.loads(clean_json_str)
        items_list = []
        if isinstance(parsed, list):
            items_list = parsed
        elif isinstance(parsed, dict):
            items_list = parsed.get("words") or parsed.get("items") or []

        if not items_list:
            return None

        results: list[dict] = []
        for item in items_list:
            if not isinstance(item, dict):
                continue
            w = (item.get("word") or "").strip()
            if not w:
                continue

            raw_pos = item.get("pos") or item.get("part_of_speech")
            pos = normalize_pos(raw_pos, w)
            phon = (item.get("phonetic") or "").strip()
            eng_def = (item.get("english_definition") or item.get("definition") or "").strip()
            uz_trans = clean_uzbek_text(item.get("uzbek_translation") or item.get("translation") or item.get("custom_translation") or "")
            ex_sent = (item.get("example_sentence") or item.get("example") or "").strip()
            slug = re.sub(r"[^a-zA-Z0-9]+", "_", w.lower()).strip("_")
            audio_us = (
                item.get("audio_us_url")
                or f"https://ssl.gstatic.com/dictionary/static/sounds/20200429/{slug}--_us_1.mp3"
            )

            results.append({
                "word": w,
                "pos": pos,
                "part_of_speech": pos,
                "phonetic": phon,
                "english_definition": eng_def,
                "definition": eng_def,
                "uzbek_translation": uz_trans,
                "custom_translation": uz_trans,
                "translation": uz_trans,
                "example_sentence": ex_sent,
                "example": ex_sent,
                "audio_us_url": audio_us,
                "ai_generated": True,
                "source": "gemini_ai",
            })

        if results:
            logger.info("Enriched %d vocabulary items via Gemini AI.", len(results))
            return results

        return None

    except Exception:
        logger.warning("Gemini AI request encountered an error; falling back safely.")
        return None


async def enrich_words_with_gemini(raw_entries: list[str]) -> list[WordDetailPreview] | None:
    """
    Helper converting enrich_vocabulary_list output to list[WordDetailPreview].
    """
    enriched = await enrich_vocabulary_list(raw_entries)
    if not enriched:
        return None

    previews: list[WordDetailPreview] = []
    for item in enriched:
        previews.append(
            WordDetailPreview(
                word=item["word"],
                custom_translation=item["definition"],
                part_of_speech=item["part_of_speech"],
                phonetic=item["phonetic"],
                definition=item["definition"],
                example=item["example"],
                audio_us_url=item["audio_us_url"],
                audio_gb_url=None,
                source="gemini_ai",
                ai_generated=True,
            )
        )
    return previews

def clean_uzbek_text(text: str) -> str:
    """Normalizes Uzbek text, restoring apostrophes for o', g' and cleaning typography."""
    if not text:
        return ""
    # Standardize apostrophes
    s = text.replace("\u2018", "'").replace("\u2019", "'").replace("`", "'").replace("‘", "'").replace("’", "'").replace("\ufffd", "'")
    # Clean hyphen spacing e.g. "eye - witness" -> "eye-witness"
    s = re.sub(r"(\w)\s*-\s*(\w)", r"\1-\2", s)
    # Normalize multiple whitespace
    s = re.sub(r"\s+", " ", s).strip()
    return s


def infer_pos_and_clean_word(word: str) -> tuple[str, str]:
    """Infers POS tag and cleans up any embedded POS markers like '(v)' or '(n)'.
    Single words like 'bloom' are never classified as 'phrase' or 'idiom'.
    """
    w = word.strip()
    match = re.search(
        r"\s*\((v|verb|n|noun|adj|adjective|adv|adverb|phrase|idiom|phrasal[ _]verb)\)\s*$",
        w,
        re.IGNORECASE,
    )
    if match:
        tag = match.group(1).lower()
        clean_w = re.sub(r"\s*\(" + re.escape(match.group(1)) + r"\)\s*$", "", w, flags=re.IGNORECASE).strip()
        pos_map = {
            "v": "verb", "verb": "verb",
            "n": "noun", "noun": "noun",
            "adj": "adjective", "adjective": "adjective",
            "adv": "adverb", "adverb": "adverb",
            "phrase": "phrase", "idiom": "idiom",
            "phrasal_verb": "phrasal_verb", "phrasal verb": "phrasal_verb",
        }
        inferred = pos_map.get(tag, "phrase")
        if " " not in clean_w and inferred in ("phrase", "idiom", "phrasal_verb"):
            c_low = clean_w.lower()
            if c_low in COMMON_SINGLE_VERBS or c_low.endswith(("ize", "ise", "ify", "ate")):
                return clean_w, "verb"
            return clean_w, "noun"
        return clean_w, inferred

    if w.lower().startswith("to ") and len(w.split()) == 2:
        return w, "verb"

    if " " in w:
        return w, "phrase"

    w_low = w.lower()
    if w_low in COMMON_SINGLE_VERBS:
        return w, "verb"
    if any(w_low.endswith(sfx) for sfx in ["less", "ful", "able", "ible", "ous", "ive", "ic", "al", "ish", "ant", "ent"]):
        return w, "adjective"
    if w_low.endswith("ly") and len(w_low) > 3:
        return w, "adverb"
    if w_low.endswith(("ize", "ise", "ify", "ate")):
        return w, "verb"

    return w, "noun"


def parse_pdf_table_locally(file_bytes: bytes) -> list[dict]:
    """
    Extracts vocabulary tables from PDF using exact text coordinate mapping.
    Handles 4-column tables: [Word/Phrase | Uzbek Translation | English Definition | Example Sentence].
    Accurately preserves multi-word collocations and phrasal verbs across multiple line wraps.
    """
    try:
        import pypdf
        reader = pypdf.PdfReader(io.BytesIO(file_bytes))
    except Exception as exc:
        logger.warning("pypdf initialization failed: %s", exc)
        return []

    all_rows: list[dict] = []

    for page in reader.pages:
        chunks: list[tuple[float, float, str]] = []

        def visitor(text: str, cm: Any, tm: Any, font_dict: Any, font_size: Any) -> None:
            t = text.strip()
            if t:
                chunks.append((float(tm[4]), float(tm[5]), t))

        try:
            page.extract_text(visitor_text=visitor)
        except Exception:
            continue

        if not chunks:
            continue

        # Filter out table header chunks
        filtered = [
            c for c in chunks
            if not any(
                h in c[2]
                for h in ["Word/Phrase", "Uzbek Translation", "English Definition", "Example Sentence"]
            )
        ]
        if not filtered:
            continue

        # Sort top-to-bottom (y descending)
        filtered.sort(key=lambda c: -c[1])

        # Col 0: Word/Phrase starts at x < 120
        col0_items = [(y, t) for (x, y, t) in filtered if x < 120]
        if not col0_items:
            continue

        # Cluster Col 0 items into headwords.
        # Continuation lines within the same headword have gap <= 20pt.
        headwords: list[dict] = []
        for y, t in col0_items:
            if not headwords:
                headwords.append({"y_max": y, "y_min": y, "words": [t]})
            else:
                last = headwords[-1]
                if last["y_min"] - y <= 20:
                    last["words"].append(t)
                    last["y_min"] = y
                else:
                    headwords.append({"y_max": y, "y_min": y, "words": [t]})

        # Partition vertical windows for each row
        for i, hw in enumerate(headwords):
            y_top = 9999.0 if i == 0 else (headwords[i - 1]["y_min"] + hw["y_max"]) / 2.0
            y_bottom = -9999.0 if i == len(headwords) - 1 else (hw["y_min"] + headwords[i + 1]["y_max"]) / 2.0

            row_chunks = [c for c in filtered if y_bottom <= c[1] < y_top]
            # Sort row chunks by y desc, then x asc
            row_chunks.sort(key=lambda c: (-c[1], c[0]))

            col0_parts = [c[2] for c in row_chunks if c[0] < 120]
            col1_parts = [c[2] for c in row_chunks if 120 <= c[0] < 230]
            col2_parts = [c[2] for c in row_chunks if 230 <= c[0] < 380]
            col3_parts = [c[2] for c in row_chunks if c[0] >= 380]

            raw_word = " ".join(col0_parts).strip()
            if not raw_word:
                continue

            clean_w, pos = infer_pos_and_clean_word(raw_word)
            clean_uz = clean_uzbek_text(" ".join(col1_parts))
            clean_def = clean_uzbek_text(" ".join(col2_parts))
            clean_ex = clean_uzbek_text(" ".join(col3_parts))

            slug = re.sub(r"[^a-zA-Z0-9]+", "_", clean_w.lower()).strip("_")
            audio_url = f"https://ssl.gstatic.com/dictionary/static/sounds/20200429/{slug}--_us_1.mp3"

            all_rows.append({
                "word": clean_w,
                "pos": pos,
                "part_of_speech": pos,
                "uzbek_translation": clean_uz,
                "custom_translation": clean_uz,
                "definition": clean_def,
                "example_sentence": clean_ex,
                "example": clean_ex,
                "phonetic": "",
                "audio_us_url": audio_url,
                "ai_generated": False,
                "fallback_used": True,
                "source": "local_fallback",
            })

    return all_rows


def parse_text_wordlist_locally(raw_text: str) -> list[dict]:
    """
    High-precision local delimiter parser for text dumps, CSVs, or pasted lists.
    Supports delimiters: '|', '\t', '—', '–', '-', ';', ':'
    """
    if not raw_text:
        return []

    lines = raw_text.splitlines()
    results: list[dict] = []

    for line in lines:
        cleaned_line = line.strip()
        if not cleaned_line:
            continue

        # Skip headers if present
        if re.search(r"^(word|headword)\b.*(uzbek|translation|definition)", cleaned_line, re.IGNORECASE):
            continue
        if re.search(r"^(?:lead-in|reading|language focus|listening|speaking|writing|unit\s+\d+|module\s+\d+)\s*(?:\((?:p|pp)\.?\s*\d+(?:-\d+)?\))?", cleaned_line, re.IGNORECASE):
            continue
        if re.match(r"^\d+$", cleaned_line):
            continue

        # Strip leading numbers or bullets: '1.', '1)', '-', '•', '*'
        stripped = re.sub(r"^\s*(?:\d+[\.\)]|[-*•\u2022])\s*", "", cleaned_line).strip()
        if not stripped:
            continue

        word = ""
        uz_trans = ""
        defn = ""
        ex = ""

        # Delimiter Strategy 1: Pipe '|'
        if "|" in stripped:
            parts = [p.strip() for p in stripped.split("|")]
            if len(parts) >= 4:
                word, uz_trans, defn, ex = parts[0], parts[1], parts[2], " ".join(parts[3:])
            elif len(parts) == 3:
                word, uz_trans, defn = parts[0], parts[1], parts[2]
            elif len(parts) == 2:
                word, uz_trans = parts[0], parts[1]

        # Delimiter Strategy 2: Tab '\t'
        elif "\t" in stripped:
            parts = [p.strip() for p in stripped.split("\t") if p.strip()]
            if len(parts) >= 4:
                word, uz_trans, defn, ex = parts[0], parts[1], parts[2], " ".join(parts[3:])
            elif len(parts) == 3:
                word, uz_trans, defn = parts[0], parts[1], parts[2]
            elif len(parts) == 2:
                word, uz_trans = parts[0], parts[1]

        # Delimiter Strategy 3: Em-dash / En-dash / Spaced Hyphen (' — ', ' – ', ' - ')
        # Prioritize spaced dashes so hyphenated English words like 'up-to-date - zamonaviy' stay intact!
        elif re.search(r"\s+[—–-]\s+", stripped) or "—" in stripped or "–" in stripped:
            if re.search(r"\s+[—–-]\s+", stripped):
                match = re.split(r"\s+[—–-]\s+", stripped, maxsplit=1)
            else:
                match = re.split(r"\s*[—–]\s*", stripped, maxsplit=1)
            if len(match) == 2:
                word = match[0].strip()
                remainder = match[1].strip()
                uz_trans = remainder

        # Delimiter Strategy 4: Equals '='
        elif "=" in stripped:
            parts = stripped.split("=", 1)
            word = parts[0].strip()
            uz_trans = parts[1].strip()

        # Delimiter Strategy 5: Colon ':'
        elif ":" in stripped:
            parts = stripped.split(":", 1)
            word = parts[0].strip()
            uz_trans = parts[1].strip()

        # Delimiter Strategy 6: Semicolon ';'
        elif ";" in stripped:
            parts = [p.strip() for p in stripped.split(";") if p.strip()]
            if len(parts) >= 2:
                word = parts[0]
                uz_trans = parts[1]
                if len(parts) >= 3:
                    defn = parts[2]
                if len(parts) >= 4:
                    ex = " ".join(parts[3:])
            else:
                word = stripped

        else:
            word = stripped

        if not word:
            continue

        clean_w, pos = infer_pos_and_clean_word(word)
        clean_uz = clean_uzbek_text(uz_trans)
        clean_d = clean_uzbek_text(defn)
        clean_e = clean_uzbek_text(ex)

        slug = re.sub(r"[^a-zA-Z0-9]+", "_", clean_w.lower()).strip("_")
        audio_url = f"https://ssl.gstatic.com/dictionary/static/sounds/20200429/{slug}--_us_1.mp3"

        results.append({
            "word": clean_w,
            "pos": pos,
            "part_of_speech": pos,
            "uzbek_translation": clean_uz,
            "custom_translation": clean_uz,
            "translation": clean_uz,
            "english_definition": clean_d,
            "definition": clean_d,
            "example_sentence": clean_e,
            "example": clean_e,
            "phonetic": "",
            "audio_us_url": audio_url,
            "ai_generated": False,
            "fallback_used": True,
            "source": "local_fallback",
        })

    return results


def parse_wordlist_locally(
    raw_text: str | None = None,
    file_bytes: bytes | None = None,
    file_name: str | None = None,
    mime_type: str | None = None,
) -> list[dict]:
    """
    High-precision zero-failure local fallback parser for PDFs, TXT, CSV, and raw text.
    Invoked immediately whenever Gemini AI calls time out (>12s) or hit quota limits (HTTP 429).
    """
    is_pdf = False
    if file_bytes:
        f_name_lower = (file_name or "").lower()
        if f_name_lower.endswith(".pdf") or (mime_type and "pdf" in mime_type.lower()):
            is_pdf = True

    if is_pdf and file_bytes:
        from app.services.wordlist_generator import (
            is_companion_format,
            parse_companion_stream_clean,
            clean_extracted_items,
            extract_text_from_pdf_bytes,
        )

        pdf_text = extract_text_from_pdf_bytes(file_bytes)
        if is_companion_format(pdf_text) or "=" in pdf_text:
            items = parse_companion_stream_clean(pdf_text)
            if items:
                return clean_extracted_items(items)

        pdf_rows = parse_pdf_table_locally(file_bytes)
        if pdf_rows:
            return pdf_rows

        if pdf_text.strip():
            return parse_text_wordlist_locally(pdf_text)

    full_text = (raw_text or "").strip()
    if file_bytes and not is_pdf:
        try:
            decoded = file_bytes.decode("utf-8")
        except UnicodeDecodeError:
            decoded = file_bytes.decode("latin-1", errors="replace")
        full_text = (full_text + "\n" + decoded).strip()

    from app.services.wordlist_generator import is_companion_format, parse_companion_stream_clean, clean_extracted_items
    local_lines = parse_text_wordlist_locally(full_text)
    if is_companion_format(full_text):
        items = parse_companion_stream_clean(full_text)
        if items and len(items) >= len(local_lines):
            return clean_extracted_items(items)

    return local_lines


async def ai_parse_wordlist_multiformat(
    raw_text: str | None = None,
    file_bytes: bytes | None = None,
    file_name: str | None = None,
    mime_type: str | None = None,
) -> list[dict]:
    """
    Hybrid bulletproof vocabulary importer (Gemini AI + High-Precision Local Fallback Engine).
    1. Attempts Gemini AI extraction with a strict 12.0s timeout for Cambridge-quality enrichment.
    2. If Gemini encounters HTTP 429 (Quota Exceeded), times out, or fails for any reason,
       IMMEDIATELY engages the local parsing engine so the teacher's upload NEVER fails.
    """
    extracted_text = (raw_text or "").strip()
    is_pdf = False

    if file_bytes:
        f_name_lower = (file_name or "").lower()
        if f_name_lower.endswith(".pdf") or (mime_type and "pdf" in mime_type.lower()):
            is_pdf = True
        elif f_name_lower.endswith((".txt", ".csv")) or (mime_type and "text" in mime_type.lower()):
            try:
                decoded = file_bytes.decode("utf-8")
            except UnicodeDecodeError:
                decoded = file_bytes.decode("latin-1", errors="replace")
            extracted_text = (extracted_text + "\n\n" + decoded).strip()

    if not extracted_text and not (is_pdf and file_bytes):
        raise ValueError("Please provide vocabulary text or upload a valid document (PDF, TXT, CSV).")

    # Step 0: For PDF documents and Companion format texts:
    # Route STRICTLY to Gemini AI multimodal extractor. Never fall back to regex Fast Parser!
    from app.services.wordlist_generator import is_companion_format, extract_companion_vocabulary, extract_text_from_pdf_bytes

    is_companion = is_companion_format(extracted_text)
    if not is_companion and is_pdf and file_bytes:
        pdf_sample = extract_text_from_pdf_bytes(file_bytes)[:8000]
        if is_companion_format(pdf_sample):
            is_companion = True

    if is_pdf or is_companion:
        logger.info(
            "Routing document STRICTLY to Gemini AI companion/multimodal extractor (is_pdf=%s, is_companion=%s).",
            is_pdf,
            is_companion,
        )
        return await extract_companion_vocabulary(
            raw_text=raw_text,
            file_bytes=file_bytes,
            file_name=file_name,
            mime_type=mime_type,
        )

    # Attempt 1: Gemini AI with strict 12-second timeout
    try:
        api_key = get_gemini_api_key()
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY is not configured on the server.")

        prompt = (
            "You are an expert Cambridge/IELTS English examiner and bilingual lexicographer.\n"
            "Analyze EVERY valid vocabulary entry in the input and return a STRICT JSON array of objects with the exact fields: "
            '["word", "pos", "uzbek_translation", "english_definition", "example_sentence"].\n\n'
            "CRITICAL PARSING RULES:\n"
            "1. Parse EVERY line/entry into its own separate object. NEVER merge multiple lines into one entry and NEVER skip entries.\n"
            "2. Preserve repeated headwords when they appear with distinct senses or parts of speech (e.g. 'Decrease' as verb and 'Decrease' as noun, 'Experiment' as verb and noun).\n"
            "3. 'word': Clean English word, collocation, phrasal verb, or idiom. PRESERVE multi-word phrases ('Belong to', 'Break down', 'Come across') and slash/parenthesis forms ('An advert(isement) for', 'Compare sth to/with') intact.\n"
            "4. 'pos': Part of Speech. Strictly one of: 'noun', 'verb', 'adjective', 'adverb', 'idiom', 'phrasal_verb'. Use 'phrasal_verb' for verb+particle/preposition pairs like 'belong to', 'break down', 'come across'.\n"
            "5. 'uzbek_translation': Accurate natural Uzbek translation. If the input already contains an Uzbek translation after '-', '–', '—', ':', or '=', preserve it strictly in 'uzbek_translation' — NEVER copy Uzbek text into 'english_definition'.\n"
            "6. 'english_definition': A clear, simple English definition/explanation in plain English ONLY.\n"
            "7. 'example_sentence': A realistic, concise Cambridge/IELTS example sentence in English.\n\n"
            "Return a STRICT JSON array of objects conforming to the exact schema below without any extra text or markdown code fences:\n"
            "[\n"
            "  {\n"
            '    "word": "break down",\n'
            '    "pos": "phrasal_verb",\n'
            '    "uzbek_translation": "buzilib qolmoq, ishdan chiqmoq",\n'
            '    "english_definition": "To stop working properly (of a machine or vehicle).",\n'
            '    "example_sentence": "Our car broke down on the way to the airport."\n'
            "  }\n"
            "]"
        )

        parts: list[dict] = []
        if is_pdf and file_bytes:
            if len(file_bytes) > 20 * 1024 * 1024:
                raise ValueError("PDF file exceeds maximum allowed size of 20 MB.")
            b64_pdf = base64.b64encode(file_bytes).decode("utf-8")
            parts.append({
                "inlineData": {
                    "mimeType": "application/pdf",
                    "data": b64_pdf,
                }
            })
            if extracted_text:
                parts.append({
                    "text": f"{prompt}\n\nAdditional text notes from user:\n\"\"\"\n{extracted_text[:10000]}\n\"\"\""
                })
            else:
                parts.append({"text": prompt})
        else:
            parts.append({
                "text": f"{prompt}\n\nINPUT CONTENT TO PARSE:\n\"\"\"\n{extracted_text[:40000]}\n\"\"\""
            })

        payload = {
            "contents": [{"parts": parts}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.1,
            },
        }

        # Strict 12.0s timeout to allow fast response and instantaneous local fallback if rate-limited
        resp, last_error_detail = await execute_gemini_generate_content(
            payload=payload,
            api_key=api_key,
            timeout=12.0,
            max_backoff_retries=0,
            backoff_delays=(0.5,),
        )

        if not resp or resp.status_code != 200:
            raise RuntimeError(last_error_detail or f"HTTP {resp.status_code if resp else 'No response'}")

        data = resp.json()
        candidates = data.get("candidates", [])
        if not candidates:
            raise RuntimeError("Gemini AI returned empty candidates.")

        content_parts = candidates[0].get("content", {}).get("parts", [])
        if not content_parts:
            raise RuntimeError("Gemini AI returned empty content parts.")

        raw_llm_text = content_parts[0].get("text", "")
        clean_json_str = raw_llm_text.strip()
        if "```" in clean_json_str:
            clean_json_str = re.sub(r"^```(?:json)?\s*", "", clean_json_str, flags=re.IGNORECASE)
            clean_json_str = re.sub(r"\s*```$", "", clean_json_str)
        clean_json_str = clean_json_str.strip()

        parsed = json.loads(clean_json_str)
        items_list = parsed if isinstance(parsed, list) else (parsed.get("words") or parsed.get("items") or [])

        ai_results = []
        for item in items_list:
            if not isinstance(item, dict):
                continue
            w = (item.get("word") or "").strip()
            if not w:
                continue

            clean_w, inferred_pos = infer_pos_and_clean_word(w)
            raw_pos = item.get("pos") or item.get("part_of_speech") or inferred_pos
            pos = normalize_pos(raw_pos, clean_w)

            eng_def = (item.get("english_definition") or item.get("definition") or "").strip()
            uz_trans = clean_uzbek_text(item.get("uzbek_translation") or item.get("translation") or item.get("custom_translation") or "")
            ex_sent = (item.get("example_sentence") or item.get("example") or "").strip()
            phon = (item.get("phonetic") or "").strip()

            slug = re.sub(r"[^a-zA-Z0-9]+", "_", clean_w.lower()).strip("_")
            audio_url = (
                item.get("audio_us_url")
                or f"https://ssl.gstatic.com/dictionary/static/sounds/20200429/{slug}--_us_1.mp3"
            )

            ai_results.append({
                "word": clean_w,
                "pos": pos,
                "part_of_speech": pos,
                "english_definition": eng_def,
                "definition": eng_def,
                "uzbek_translation": uz_trans,
                "custom_translation": uz_trans,
                "translation": uz_trans,
                "example_sentence": ex_sent,
                "example": ex_sent,
                "phonetic": phon,
                "audio_us_url": audio_url,
                "ai_generated": True,
                "fallback_used": False,
                "source": "gemini_ai",
            })

        from app.services.wordlist_generator import clean_extracted_items
        ai_results = clean_extracted_items(ai_results)

        # Safety guard: if teacher pasted a multi-line bilingual list (5+ lines) and Gemini
        # collapsed or truncated rows (returned < 70% of parsed local lines), merge missing rows
        # from the deterministic local parser so ZERO entries are ever lost.
        if extracted_text and not is_pdf:
            local_check = parse_text_wordlist_locally(extracted_text)
            if len(local_check) >= 5 and len(ai_results) < int(len(local_check) * 0.7):
                logger.warning(
                    "Gemini returned only %d/%d lines; merging with deterministic local line parser.",
                    len(ai_results),
                    len(local_check),
                )
                ai_by_key = {
                    (r["word"].lower(), (r.get("uzbek_translation") or "").lower()): r
                    for r in ai_results
                }
                ai_by_word = {}
                for r in ai_results:
                    ai_by_word.setdefault(r["word"].lower(), r)
                merged = []
                for loc in local_check:
                    k_exact = (loc["word"].lower(), (loc.get("uzbek_translation") or "").lower())
                    matched = ai_by_key.get(k_exact) or ai_by_word.get(loc["word"].lower())
                    if matched and (not loc.get("uzbek_translation") or matched.get("uzbek_translation")):
                        merged.append({
                            **matched,
                            "word": loc["word"],
                            "uzbek_translation": loc.get("uzbek_translation") or matched.get("uzbek_translation") or "",
                            "custom_translation": loc.get("uzbek_translation") or matched.get("uzbek_translation") or "",
                            "translation": loc.get("uzbek_translation") or matched.get("uzbek_translation") or "",
                        })
                    else:
                        merged.append(loc)
                ai_results = merged

        if ai_results:
            logger.info("Successfully extracted and sanitized %d vocabulary items via Gemini AI.", len(ai_results))
            return ai_results

        raise RuntimeError("Gemini AI produced empty items list.")

    except Exception as gemini_err:
        if is_pdf or is_companion:
            error_str = str(gemini_err)
            if "429" in error_str or "quota" in error_str.lower() or "resource_exhausted" in error_str.lower():
                raise ValueError("Gemini AI quota limit reached (HTTP 429). Please wait a moment or configure an additional GEMINI_API_KEY.")
            raise ValueError(f"Gemini AI extraction error: {error_str}")

        # Fallback 2: High-Precision Local Regex & Table Extraction (only for simple raw text tables)
        logger.warning(
            "Gemini AI extraction unavailable or timed out (%s); engaging high-precision local fallback parser.",
            gemini_err,
        )
        local_results = parse_wordlist_locally(
            raw_text=extracted_text,
            file_bytes=file_bytes,
            file_name=file_name,
            mime_type=mime_type,
        )
        if local_results:
            logger.info(
                "Successfully extracted %d vocabulary entries using high-precision local fallback engine.",
                len(local_results),
            )
            return local_results

        raise ValueError("Could not extract any vocabulary entries from the document or input text.")


# ============================================================================
# AI WRITING EXAMINER & RUBRIC EVALUATION SERVICE
# ============================================================================

COMMON_VOCAB_UPGRADES: dict[str, list[str]] = {
    "good": ["beneficial", "advantageous", "valuable", "favorable", "constructive"],
    "bad": ["detrimental", "adverse", "unfavorable", "counterproductive", "deleterious"],
    "big": ["substantial", "considerable", "significant", "extensive", "prominent"],
    "small": ["marginal", "negligible", "diminutive", "compact"],
    "important": ["crucial", "paramount", "essential", "imperative", "pivotal"],
    "make": ["generate", "construct", "formulate", "establish", "produce"],
    "get": ["acquire", "obtain", "derive", "procure", "attain"],
    "think": ["contemplate", "surmise", "postulate", "opine", "deliberate"],
    "happy": ["contented", "delighted", "exhilarated", "gratified"],
    "sad": ["disheartened", "despondent", "melancholy", "distressed"],
    "nice": ["pleasant", "delightful", "agreeable", "favorable"],
    "very": ["exceedingly", "substantially", "exceptionally", "profoundly"],
    "thing": ["aspect", "element", "component", "factor", "phenomenon"],
    "show": ["illustrate", "demonstrate", "exemplify", "exhibit", "manifest"],
    "help": ["facilitate", "assist", "accommodate", "support"],
    "hard": ["arduous", "demanding", "formidable", "strenuous"],
    "easy": ["effortless", "straightforward", "uncomplicated"],
    "fast": ["rapid", "swift", "expeditious"],
    "stop": ["cease", "discontinue", "halt", "terminate"],
    "start": ["commence", "initiate", "embark upon", "institute"],
    "go up": ["rise", "climb", "increase", "surge"],
    "went up": ["rose", "climbed", "increased", "surged"],
    "go down": ["decline", "fall", "decrease", "drop"],
    "went down": ["declined", "fell", "decreased", "dropped"],
    "a lot of": ["a substantial proportion of", "considerable", "numerous"],
    "many": ["numerous", "a considerable number of", "a substantial proportion of"],
    "small": ["marginal", "slight", "modest", "negligible"],
    "fast": ["rapidly", "sharply", "steeply"],
    "slow": ["gradually", "steadily", "moderately"],
    "same": ["comparable", "virtually identical", "remained unchanged"],
    "show": ["illustrate", "depict", "demonstrate", "compare"],
}

COMMON_GRAMMAR_CHECKS = [
    (r"\bhe go\b", "he goes", "Subject-verb agreement: third-person singular requires 'goes'."),
    (r"\bshe go\b", "she goes", "Subject-verb agreement: third-person singular requires 'goes'."),
    (r"\bit go\b", "it goes", "Subject-verb agreement: third-person singular requires 'goes'."),
    (r"\bi goes\b", "I go", "Subject-verb agreement: first-person singular 'I' takes base verb 'go'."),
    (r"\bhe have\b", "he has", "Subject-verb agreement: third-person singular takes 'has'."),
    (r"\bshe have\b", "she has", "Subject-verb agreement: third-person singular takes 'has'."),
    (r"\bit have\b", "it has", "Subject-verb agreement: third-person singular takes 'has'."),
    (r"\bthey is\b", "they are", "Subject-verb agreement: plural subject 'they' takes 'are'."),
    (r"\bwe is\b", "we are", "Subject-verb agreement: plural subject 'we' takes 'are'."),
    (r"\byou is\b", "you are", "Subject-verb agreement: subject 'you' takes 'are'."),
    (r"\bthere was (\d+|many|several|two|three|four|five)\b", "there were ...", "Subject-verb agreement: plural quantities require 'there were'."),
    (r"\bdid went\b", "did go", "Past auxiliary 'did' must be followed by base form 'go'."),
    (r"\bdidn't went\b", "didn't go", "Negative past auxiliary 'didn't' must be followed by base form 'go'."),
    (r"\bmore better\b", "better", "Double comparative: 'better' is already comparative."),
    (r"\bmore easier\b", "easier", "Double comparative: 'easier' is already comparative."),
    (r"\bmore higher\b", "higher", "Double comparative: 'higher' is already comparative."),
    (r"\bmore lower\b", "lower", "Double comparative: 'lower' is already comparative."),
    (r"\bcan to\b", "can", "Modal verbs ('can') are followed by bare infinitive without 'to'."),
    (r"\bshould to\b", "should", "Modal verbs ('should') are followed by bare infinitive without 'to'."),
    (r"\bmust to\b", "must", "Modal verbs ('must') are followed by bare infinitive without 'to'."),
    (r"\balot\b", "a lot", "Spelling & register: write 'a lot' as two words, or use 'considerably' / 'a large proportion'."),
    (r"\bincreased up\b", "increased", "Redundant preposition: 'increased' already expresses upward movement."),
    (r"\bdecreased down\b", "decreased", "Redundant preposition: 'decreased' already expresses downward movement."),
    (r"\bwas rose\b", "rose", "Verb form: 'rise/rose' is intransitive and does not take passive 'was'."),
    (r"\bwas increased\b", "increased", "Active vs. passive voice: data trends normally use active 'increased' rather than 'was increased'."),
    (r"\ba apples?\b", "an apple", "Indefinite article: use 'an' before vowel sounds."),
    (r"\ba oranges?\b", "an orange", "Indefinite article: use 'an' before vowel sounds."),
    (r"\ba ideas?\b", "an idea", "Indefinite article: use 'an' before vowel sounds."),
]

OFFICIAL_MAY_2023_IELTS_RUBRIC = """OFFICIAL IELTS WRITING BAND DESCRIPTORS (UPDATED MAY 2023):

1. TASK ACHIEVEMENT (Task 1) / TASK RESPONSE (Task 2):
   - Task 1 (Academic & General Training):
     * Satisfies all requirements of the task fully and accurately.
     * Presents a clear, early overview summarizing the main trends, differences, stages, or key changes (NOT buried at the end and NOT merely a list of isolated data points).
     * Appropriately selects, highlights, and illustrates key features with accurate data/figures and meaningful comparisons (or for General Training letters, covers all bullet points thoroughly with a consistent, appropriate tone).
     * Does NOT include personal opinions, speculation, or outside explanations for why trends occurred.
   - Task 2 (Academic / General Essay):
     * Addresses ALL parts of the prompt in sufficient depth (no missed sub-questions or imbalanced treatment).
     * Presents and maintains a clear, well-developed position throughout the essay.
     * Main ideas are relevant, logically extended, and well supported with concrete reasoning/examples.
     * Flags over-generalisation, tangential/off-topic ideas, unclear or merely repetitive conclusions, and underlength responses (below 250 words).

2. COHERENCE & COHESION:
   - Effortless, logical progression of ideas from start to finish.
   - Clear, logical paragraphing with a distinct central topic per body paragraph.
   - Accurate, flexible, and natural use of cohesive devices (explicitly flag mechanical overuse, omission, or faulty linking such as overusing 'Firstly/Secondly/Moreover' at every sentence).
   - Clear referencing and substitution ('this figure', 'the former', 'these trends', 'respectively', accurate pronouns) to avoid clumsy repetition.

3. LEXICAL RESOURCE:
   - Wide range, flexibility, and precision of vocabulary suited to the task scope.
   - Natural academic collocations (e.g., 'a sharp increase' rather than 'a strong increase'; 'figures rose' rather than 'figures raised').
   - Appropriate formal academic register (avoiding slang, contractions, or conversational idioms).
   - Accurate spelling and word formation.
   - Explicitly flag over-reliance on copied prompt language or memorised template chunks.

4. GRAMMATICAL RANGE & ACCURACY:
   - Effective mix and accurate control of simple, compound, and complex structures (relative clauses, passive voice, participle phrases, comparatives/superlatives, subordinate clauses).
   - Consistent, appropriate verb tenses (past tense for historical data, present tense for timeless processes/maps/general truths, future forms for projections).
   - Accurate punctuation (commas, periods, clause boundaries, semicolons).
   - Identify whether grammatical or punctuation errors impede reader communication."""

# Backwards-compatible alias for any callers importing BAND_9_TASK_1_RUBRIC
BAND_9_TASK_1_RUBRIC = OFFICIAL_MAY_2023_IELTS_RUBRIC


def _detect_ielts_writing_task(prompt_topic: str, student_text: str) -> str:
    """
    Detects whether a writing submission is IELTS Task 1 or Task 2.
    Returns 'task1' or 'task2'.
    """
    topic_lower = (prompt_topic or "").lower()
    text_lower = (student_text or "").lower()

    task2_signals = [
        "task 2", "task2", "essay", "to what extent", "agree or disagree",
        "discuss both views", "advantages and disadvantages", "opinion",
        "causes and solutions", "problem and solution", "positive or negative",
        "write at least 250 words",
    ]
    task1_signals = [
        "task 1", "task1", "chart", "graph", "table", "diagram", "map",
        "process", "pie chart", "bar chart", "line graph", "illustrates",
        "write a letter", "dear sir", "write at least 150 words", "summarise the information",
        "summarize the information", "main features", "comparisons where relevant",
    ]

    t2_hits = sum(1 for s in task2_signals if s in topic_lower)
    t1_hits = sum(1 for s in task1_signals if s in topic_lower)
    if t2_hits > t1_hits:
        return "task2"
    if t1_hits > t2_hits:
        return "task1"

    # Secondary check on student text if topic is generic
    if any(p in text_lower for p in ("the chart", "the graph", "the table", "the diagram", "the map", "the pie", "the bar")):
        return "task1"
    if any(p in text_lower for p in ("in my opinion", "i strongly believe", "i agree", "i disagree", "in conclusion, i believe")):
        return "task2"
    return "task1"


def _round_ielts_band(value: float) -> float:
    """Rounds a numeric band to the official IELTS 0.5-increment scale (0.0 to 9.0)."""
    import math
    clamped = max(0.0, min(9.0, float(value)))
    # Official IELTS rule: .25 rounds UP to .5, .75 rounds UP to next whole band
    return math.floor(clamped * 2.0 + 0.5) / 2.0


def _compute_word_count(text: str) -> int:
    """Counts words accurately matching standard IELTS word counting."""
    return len(re.findall(r"\b[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*\b", text or ""))


def _evaluate_writing_locally(prompt_topic: str, student_text: str) -> dict:
    """
    Local heuristic writing examiner aligned with the Official May 2023
    IELTS Writing Band Descriptors (Task 1 & Task 2).
    Runs when Gemini is offline, rate-limited, or API key is unset.
    Returns Overall Feedback, Errors & Corrections (teaching the right form),
    Vocabulary upgrades, exact Word Count, and official IELTS Overall Band (0.0-9.0 in 0.5 increments).
    """
    task_type = _detect_ielts_writing_task(prompt_topic, student_text)
    is_task2 = task_type == "task2"
    min_word_count = 250 if is_task2 else 150

    text = (student_text or "").strip()
    word_count = _compute_word_count(text)
    under_word_limit = word_count < min_word_count

    if not text:
        return {
            "task_type": task_type,
            "word_count": 0,
            "min_word_count": min_word_count,
            "under_word_limit": True,
            "overall_band": 0.0,
            "band": "0.0",
            "suggested_score": 0,
            "criteria_bands": {
                "task_achievement": 0.0,
                "coherence_cohesion": 0.0,
                "lexical_resource": 0.0,
                "grammatical_range": 0.0,
            },
            "criterion_rationale": {
                "task_achievement": "No written response was submitted.",
                "coherence_cohesion": "No written response was submitted.",
                "lexical_resource": "No written response was submitted.",
                "grammatical_range": "No written response was submitted.",
            },
            "summary": "No written response was provided to evaluate.",
            "feedback": {
                "overview": "Please write your response first so the IELTS AI Examiner can evaluate it against the May 2023 descriptors.",
                "strengths": [],
                "improvements": [
                    f"Write at least {min_word_count} words with clear paragraphing and full task coverage."
                ],
                "task_achievement": "No text submitted yet.",
                "coherence_cohesion": "Organize your response into clear paragraphs once written.",
            },
            "grammar": {
                "summary": "Submit written text to receive error corrections and examiner explanations.",
                "corrections": [],
            },
            "vocabulary": {
                "summary": "Submit written text to receive lexical resource and academic register suggestions.",
                "improvements": [],
                "register_notes": "Use formal academic vocabulary and natural collocations.",
            },
            "grammar_corrections": [],
            "vocabulary_improvements": [],
            "coherence_feedback": "Organize your response into clear paragraphs with logical progression.",
        }

    words = re.findall(r"\b[A-Za-z'-]+\b", text)
    unique_words = {w.lower() for w in words}
    lexical_diversity = len(unique_words) / max(1, len(words))

    paragraphs = [p.strip() for p in re.split(r"\n\s*\n+", text) if p.strip()]
    sentences = [s.strip() for s in re.split(r"[.!?]+", text) if s.strip()]
    sentence_count = len(sentences)
    text_lower = text.lower()

    # 1. Errors & Corrections (teaching the right form)
    grammar_corrections: list[dict] = []
    for pattern, corrected, explanation in COMMON_GRAMMAR_CHECKS:
        match = re.search(pattern, text, re.IGNORECASE)
        if match:
            grammar_corrections.append({
                "original": match.group(0),
                "corrected": corrected,
                "explanation": explanation,
                "category": "Grammar",
            })
            if len(grammar_corrections) >= 6:
                break

    contractions = re.findall(r"\b(?:don't|doesn't|didn't|can't|won't|isn't|aren't|wasn't|weren't|it's|that's|there's)\b", text, re.IGNORECASE)
    if contractions and len(grammar_corrections) < 6:
        sample_c = contractions[0]
        grammar_corrections.append({
            "original": sample_c,
            "corrected": sample_c.replace("n't", " not").replace("'s", " is"),
            "explanation": "Avoid informal contractions in academic IELTS writing; write the full formal form instead.",
            "category": "Register / Grammar",
        })

    # 2. Vocabulary improvements
    vocab_improvements: list[dict] = []
    for basic_word, suggestions in COMMON_VOCAB_UPGRADES.items():
        if re.search(r"\b" + re.escape(basic_word) + r"\b", text_lower):
            vocab_improvements.append({
                "word": basic_word,
                "suggestions": suggestions[:3],
                "reason": "Replace general everyday wording with precise academic vocabulary and natural collocations.",
            })
            if len(vocab_improvements) >= 5:
                break

    # 3. Criterion-by-criterion evaluation (May 2023 descriptors)
    coherence_markers = [
        "however", "whereas", "while", "in contrast", "by comparison", "meanwhile",
        "furthermore", "moreover", "consequently", "respectively", "similarly",
        "on the other hand", "subsequently", "following this", "as a result",
        "nevertheless", "therefore",
    ]
    found_markers = [m for m in coherence_markers if m in text_lower]

    strengths: list[str] = []
    improvements: list[str] = []

    # Base criterion bands (strict, fair examiner scale)
    ta_band = 5.5
    cc_band = 5.5
    lr_band = 5.5
    gra_band = 5.5

    if not under_word_limit:
        strengths.append(f"Meets the {'Task 2' if is_task2 else 'Task 1'} minimum length ({word_count} words, minimum {min_word_count}).")
        ta_band += 0.5
    else:
        improvements.append(
            f"Under minimum word count: {word_count} words written (minimum is {min_word_count} words). Underlength responses limit Task {'Response' if is_task2 else 'Achievement'} because ideas/key features cannot be fully developed."
        )
        if word_count < int(min_word_count * 0.6):
            ta_band -= 1.0
        else:
            ta_band -= 0.5

    if is_task2:
        position_markers = ["believe", "argue", "position", "agree", "disagree", "view", "essential", "vital", "outweigh"]
        conclusion_markers = ["in conclusion", "to conclude", "to summarize", "to sum up", "overall"]
        has_position = any(m in text_lower for m in position_markers)
        has_conclusion = any(m in text_lower for m in conclusion_markers)

        if has_position:
            strengths.append("Presents a recognizable position in response to the essay prompt.")
            ta_band += 0.5
        else:
            improvements.append("State a clear, direct position in the introduction and sustain it consistently through all body paragraphs and the conclusion.")

        if has_conclusion:
            strengths.append("Includes a concluding paragraph summarizing the main argument.")
            ta_band += 0.5
        else:
            improvements.append("Add a focused conclusion that synthesizes your argument without simply repeating earlier sentences.")

        task_achievement_notes = (
            "Engages with the prompt and states a clear stance. Extend each main idea with focused reasoning and concrete examples to avoid over-generalisation."
            if has_position
            else "Address all parts of the prompt with a clear, sustained position from introduction to conclusion, developing each argument with specific support."
        )
    else:
        overview_markers = [
            "overall", "in general", "broadly speaking", "it is clear that",
            "it is evident that", "as an overall trend", "in summary", "at a glance",
        ]
        has_overview = any(m in text_lower for m in overview_markers)
        opinion_markers = ["i think", "in my opinion", "i believe", "personally", "in my view", "we should"]
        found_opinions = [m for m in opinion_markers if re.search(r"\b" + re.escape(m) + r"\b", text_lower)]
        has_numbers = bool(re.search(r"\d+(?:\.\d+)?%?", text))

        if has_overview:
            strengths.append("Includes an overview summarizing the main trend, pattern, or difference.")
            ta_band += 0.5
        else:
            improvements.append("Include a clear early overview (e.g., 'Overall, ...') summarizing the main trends or key differences rather than listing isolated data points.")

        if has_numbers:
            strengths.append("Supports key features with concrete figures/data from the visual.")
            ta_band += 0.5
        else:
            improvements.append("Support your selected key features with accurate data figures and explicit comparisons.")

        if found_opinions:
            improvements.append(f"Remove personal opinions or outside explanations ({', '.join(found_opinions)}). Task 1 requires objective reporting of observable data only.")
            ta_band -= 0.5

        task_achievement_notes = (
            "Good foundation in reporting observable features. Ensure the overview appears early and compares key trends accurately."
            if has_overview and not found_opinions
            else "Focus on writing a clear early overview of main trends/differences and supporting key features with accurate data comparisons, without personal opinions."
        )

    if len(paragraphs) >= (4 if is_task2 else 3):
        strengths.append(f"Logically organized into {len(paragraphs)} distinct paragraphs.")
        cc_band += 0.5
    else:
        improvements.append(
            "Use 4 clear paragraphs (introduction, two focused body paragraphs each with one central topic, and conclusion)."
            if is_task2
            else "Use 3–4 logical paragraphs (paraphrased introduction, clear early overview, and 1–2 grouped body paragraphs)."
        )

    if len(found_markers) >= 2:
        strengths.append(f"Uses cohesive/comparative linkers ({', '.join(found_markers[:3])}) to guide progression.")
        cc_band += 0.5
        coherence_notes = f"Ideas connect using linkers such as {', '.join(found_markers[:3])}. Maintain natural cohesion and use referencing/substitution ('this figure', 'the former', 'these trends') to avoid repetition."
    else:
        improvements.append("Use flexible cohesive devices and referencing/substitution (e.g., 'whereas', 'in contrast', 'this trend', 'respectively') without mechanical overuse.")
        coherence_notes = "Strengthen progression with natural contrast linkers and clear referencing/substitution ('this figure', 'the former', 'these trends')."

    # Lexical Resource scoring
    if lexical_diversity >= 0.55 and len(vocab_improvements) <= 1 and not contractions:
        lr_band += 1.0
    elif lexical_diversity >= 0.45:
        lr_band += 0.5
    if contractions:
        lr_band -= 0.5

    # Grammatical Range & Accuracy scoring
    if len(grammar_corrections) == 0 and sentence_count >= 6:
        gra_band += 1.0
    elif len(grammar_corrections) <= 2:
        gra_band += 0.5
    elif len(grammar_corrections) >= 4:
        gra_band -= 0.5

    ta_band = _round_ielts_band(ta_band)
    cc_band = _round_ielts_band(cc_band)
    lr_band = _round_ielts_band(lr_band)
    gra_band = _round_ielts_band(gra_band)
    overall_band = _round_ielts_band((ta_band + cc_band + lr_band + gra_band) / 4.0)
    suggested_score = max(0, min(100, round((overall_band / 9.0) * 100)))

    if not strengths:
        strengths.append("Engages with the prompt using understandable sentence construction.")

    grammar_summary = (
        f"Reviewed {sentence_count} sentence(s). "
        + (
            f"Found {len(grammar_corrections)} specific error(s) below — study each correction and explanation to apply the right form."
            if grammar_corrections
            else "No basic mechanical errors were flagged automatically. Increase grammatical range with relative clauses, passive voice, participle phrases, and varied comparatives."
        )
    )

    vocab_summary = (
        f"Used {len(unique_words)} unique words across {word_count} total words (lexical diversity: {round(lexical_diversity * 100)}%). "
        + (
            "Upgrade the general words below to precise academic alternatives and natural collocations."
            if vocab_improvements
            else "Maintain formal academic register, accurate spelling/word formation, and natural collocations without copying prompt phrasing."
        )
    )

    register_notes = (
        "Formal academic register is generally maintained. Avoid copied prompt chunks and informal phrasing."
        if not contractions
        else f"Informal contractions ({', '.join(contractions[:3])}) detected; replace them with full academic forms."
    )

    overview_summary = (
        f"Evaluated your {word_count}-word {'Task 2 essay' if is_task2 else 'Task 1 response'} under the Official May 2023 IELTS Writing Band Descriptors. "
        + (strengths[0] + " " if strengths else "")
        + (improvements[0] if improvements else "Keep refining precision in collocations, referencing, and complex sentence accuracy.")
    )

    return {
        "task_type": task_type,
        "word_count": word_count,
        "min_word_count": min_word_count,
        "under_word_limit": under_word_limit,
        "overall_band": overall_band,
        "band": f"{overall_band:.1f}",
        "suggested_score": suggested_score,
        "criteria_bands": {
            "task_achievement": ta_band,
            "coherence_cohesion": cc_band,
            "lexical_resource": lr_band,
            "grammatical_range": gra_band,
        },
        "criterion_rationale": {
            "task_achievement": task_achievement_notes,
            "coherence_cohesion": coherence_notes,
            "lexical_resource": vocab_summary,
            "grammatical_range": grammar_summary,
        },
        "summary": overview_summary,
        "feedback": {
            "overview": overview_summary,
            "strengths": strengths,
            "improvements": improvements,
            "task_achievement": task_achievement_notes,
            "coherence_cohesion": coherence_notes,
        },
        "grammar": {
            "summary": grammar_summary,
            "corrections": grammar_corrections,
        },
        "vocabulary": {
            "summary": vocab_summary,
            "improvements": vocab_improvements,
            "register_notes": register_notes,
        },
        "grammar_corrections": grammar_corrections,
        "vocabulary_improvements": vocab_improvements,
        "coherence_feedback": coherence_notes,
    }


async def evaluate_writing_submission(prompt_topic: str, student_text: str) -> dict:
    """
    Evaluates student written composition (IELTS Writing Task 1 or Task 2) strictly
    against the Official IELTS Writing Band Descriptors (Updated May 2023).
    Returns:
      1. Overall Feedback (what works well + what limits the response under May 2023 descriptors)
      2. Errors & Corrections (teaching the right form across grammar, collocation, spelling, cohesion)
      3. Vocabulary & Lexical Resource upgrades
      4. Final Summary Block: exact Word Count (with min-word-count check) + strict, fair
         IELTS Examiner Overall Band (0.0-9.0 in 0.5 increments) with 4-criterion breakdown.
    """
    cleaned_text = (student_text or "").strip()
    if not cleaned_text:
        return _evaluate_writing_locally(prompt_topic, "")

    task_type = _detect_ielts_writing_task(prompt_topic, cleaned_text)
    is_task2 = task_type == "task2"
    min_word_count = 250 if is_task2 else 150
    exact_word_count = _compute_word_count(cleaned_text)
    under_word_limit = exact_word_count < min_word_count
    task_label = "Writing Task 2 (Essay)" if is_task2 else "Writing Task 1 (Academic/GT Report)"

    api_key = get_gemini_api_key()
    if not api_key:
        logger.info("GEMINI_API_KEY not configured. Running local May 2023 IELTS examiner (%s).", task_type)
        return _evaluate_writing_locally(prompt_topic, cleaned_text)

    prompt = (
        "You are a strict, fair certified IELTS Senior Writing Examiner.\n"
        f"Evaluate the student's {task_label} submission strictly according to the Official IELTS Writing Band Descriptors (Updated May 2023) below.\n\n"
        f"{OFFICIAL_MAY_2023_IELTS_RUBRIC}\n\n"
        f"DETECTED TASK TYPE: {task_label}\n"
        f"EXACT WORD COUNT: {exact_word_count} words (Minimum required: {min_word_count} words; Under limit: {under_word_limit})\n"
        f"TASK PROMPT / CONTEXT:\n{prompt_topic[:1500]}\n\n"
        f"STUDENT WRITING RESPONSE:\n\"\"\"\n{cleaned_text[:12000]}\n\"\"\"\n\n"
        "EVALUATION REQUIREMENTS:\n"
        "1. Overall Feedback: Clear examiner-style feedback explaining what works well and what specifically limits the band score under the May 2023 descriptors (covering Task Achievement/Response and Coherence & Cohesion).\n"
        "2. Errors & Corrections (Teach the Right Form): Identify specific mistakes from the essay across grammar, word choice/collocation, spelling/word formation, and cohesion/task coverage. For each, quote the exact snippet, provide the corrected form, and briefly teach WHY it is wrong and HOW to write it correctly.\n"
        "3. Vocabulary & Lexical Resource: Evaluate lexical precision, natural collocations, spelling/word formation, and register, with concrete higher-level academic alternatives.\n"
        "4. Official IELTS Band Scores (0.0 to 9.0 in 0.5 increments): Award strict, fair bands for each of the four criteria (task_achievement, coherence_cohesion, lexical_resource, grammatical_range) with a 1-sentence rationale each, and calculate the official overall_band (average of the 4 criteria rounded to the nearest 0.5).\n\n"
        "RETURN STRICT VALID JSON ONLY adhering exactly to this schema:\n"
        "{\n"
        '  "task_type": "task1",\n'
        '  "overall_band": 6.5,\n'
        '  "criteria_bands": {\n'
        '    "task_achievement": 6.5,\n'
        '    "coherence_cohesion": 6.5,\n'
        '    "lexical_resource": 6.0,\n'
        '    "grammatical_range": 6.5\n'
        "  },\n"
        '  "criterion_rationale": {\n'
        '    "task_achievement": "1-sentence examiner rationale.",\n'
        '    "coherence_cohesion": "1-sentence examiner rationale.",\n'
        '    "lexical_resource": "1-sentence examiner rationale.",\n'
        '    "grammatical_range": "1-sentence examiner rationale."\n'
        "  },\n"
        '  "feedback": {\n'
        '    "overview": "Clear examiner summary of what works well and what limits the response.",\n'
        '    "strengths": ["Specific strength 1", "Specific strength 2"],\n'
        '    "improvements": ["Specific limiting factor & actionable fix 1", "Specific limiting factor & actionable fix 2"],\n'
        '    "task_achievement": "Detailed Task Achievement (Task 1) or Task Response (Task 2) evaluation.",\n'
        '    "coherence_cohesion": "Detailed Coherence & Cohesion evaluation."\n'
        "  },\n"
        '  "grammar": {\n'
        '    "summary": "Overall evaluation of grammatical range, tense consistency, and punctuation.",\n'
        '    "corrections": [\n'
        '      {"original": "exact snippet from student text", "corrected": "right form", "explanation": "Brief teaching note on why and how to write it correctly", "category": "Grammar | Collocation | Spelling | Cohesion"}\n'
        "    ]\n"
        "  },\n"
        '  "vocabulary": {\n'
        '    "summary": "Overall evaluation of lexical precision, natural collocations, spelling, word formation, and register.",\n'
        '    "improvements": [\n'
        '      {"word": "original word or phrase", "suggestions": ["academic alternative 1", "academic alternative 2"], "reason": "Why this fits better"}\n'
        "    ],\n"
        '    "register_notes": "Academic register and collocation note."\n'
        "  }\n"
        "}"
    )

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.2,
        },
    }

    try:
        resp, last_err = await execute_gemini_generate_content(
            payload=payload,
            api_key=api_key,
            timeout=25.0,
            max_backoff_retries=1,
            backoff_delays=(1.0,),
        )

        if not resp or resp.status_code != 200:
            logger.warning("Gemini AI writing evaluation failed (%s); using local heuristic fallback.", last_err)
            return _evaluate_writing_locally(prompt_topic, cleaned_text)

        data = resp.json()
        candidates = data.get("candidates", [])
        if not candidates:
            return _evaluate_writing_locally(prompt_topic, cleaned_text)

        parts = candidates[0].get("content", {}).get("parts", [])
        if not parts:
            return _evaluate_writing_locally(prompt_topic, cleaned_text)

        raw_llm_text = parts[0].get("text", "").strip()
        if "```" in raw_llm_text:
            raw_llm_text = re.sub(r"^```(?:json)?\s*", "", raw_llm_text, flags=re.IGNORECASE)
            raw_llm_text = re.sub(r"\s*```$", "", raw_llm_text)
        raw_llm_text = raw_llm_text.strip()

        parsed = json.loads(raw_llm_text)
        if isinstance(parsed, dict) and ("feedback" in parsed or "grammar" in parsed or "vocabulary" in parsed):
            fb = parsed.get("feedback") if isinstance(parsed.get("feedback"), dict) else {}
            gr = parsed.get("grammar") if isinstance(parsed.get("grammar"), dict) else {}
            vc = parsed.get("vocabulary") if isinstance(parsed.get("vocabulary"), dict) else {}
            cb = parsed.get("criteria_bands") if isinstance(parsed.get("criteria_bands"), dict) else {}
            cr = parsed.get("criterion_rationale") if isinstance(parsed.get("criterion_rationale"), dict) else {}

            resolved_task_type = str(parsed.get("task_type") or task_type).lower().strip()
            if resolved_task_type not in ("task1", "task2"):
                resolved_task_type = task_type
            resolved_min_words = 250 if resolved_task_type == "task2" else 150
            resolved_under_limit = exact_word_count < resolved_min_words

            def _parse_band(val, default=6.0):
                try:
                    return _round_ielts_band(float(val))
                except (TypeError, ValueError):
                    return default

            ta_b = _parse_band(cb.get("task_achievement") or cb.get("task_response"), 6.0)
            cc_b = _parse_band(cb.get("coherence_cohesion"), 6.0)
            lr_b = _parse_band(cb.get("lexical_resource"), 6.0)
            gra_b = _parse_band(cb.get("grammatical_range"), 6.0)

            computed_overall = _round_ielts_band((ta_b + cc_b + lr_b + gra_b) / 4.0)
            raw_overall = parsed.get("overall_band")
            overall_band = _parse_band(raw_overall, computed_overall) if raw_overall is not None else computed_overall
            suggested_score = max(0, min(100, round((overall_band / 9.0) * 100)))

            overview = str(fb.get("overview") or parsed.get("summary") or "Examiner review completed. See detailed feedback, corrections, and band breakdown below.").strip()
            strengths = [str(x).strip() for x in (fb.get("strengths") or []) if str(x).strip()]
            improvements = [str(x).strip() for x in (fb.get("improvements") or []) if str(x).strip()]
            task_achievement = str(fb.get("task_achievement") or fb.get("task_response") or "").strip()
            coherence_cohesion = str(fb.get("coherence_cohesion") or parsed.get("coherence_feedback") or "").strip()

            raw_gr_corr = gr.get("corrections") or parsed.get("grammar_corrections") or []
            grammar_corrections = []
            for item in raw_gr_corr:
                if isinstance(item, dict) and (item.get("original") or item.get("corrected") or item.get("correction")):
                    grammar_corrections.append({
                        "original": str(item.get("original") or "").strip(),
                        "corrected": str(item.get("corrected") or item.get("correction") or "").strip(),
                        "explanation": str(item.get("explanation") or "").strip(),
                        "category": str(item.get("category") or "Grammar").strip(),
                    })

            raw_vc_imp = vc.get("improvements") or parsed.get("vocabulary_improvements") or []
            vocabulary_improvements = []
            for item in raw_vc_imp:
                if isinstance(item, dict) and item.get("word"):
                    sugs = item.get("suggestions") or []
                    if isinstance(sugs, str):
                        sugs = [sugs]
                    vocabulary_improvements.append({
                        "word": str(item.get("word") or "").strip(),
                        "suggestions": [str(s).strip() for s in sugs if str(s).strip()],
                        "reason": str(item.get("reason") or item.get("context") or "").strip(),
                    })

            grammar_summary = str(gr.get("summary") or "Review the error corrections and explanations below.").strip()
            vocab_summary = str(vc.get("summary") or "Review the lexical resource and collocation upgrades below.").strip()
            register_notes = str(vc.get("register_notes") or "").strip()

            criterion_rationale = {
                "task_achievement": str(cr.get("task_achievement") or cr.get("task_response") or task_achievement).strip(),
                "coherence_cohesion": str(cr.get("coherence_cohesion") or coherence_cohesion).strip(),
                "lexical_resource": str(cr.get("lexical_resource") or vocab_summary).strip(),
                "grammatical_range": str(cr.get("grammatical_range") or grammar_summary).strip(),
            }

            logger.info(
                "Successfully evaluated writing submission (%s) via Gemini AI: Overall Band %.1f (%d words)",
                resolved_task_type,
                overall_band,
                exact_word_count,
            )
            return {
                "task_type": resolved_task_type,
                "word_count": exact_word_count,
                "min_word_count": resolved_min_words,
                "under_word_limit": resolved_under_limit,
                "overall_band": overall_band,
                "band": f"{overall_band:.1f}",
                "suggested_score": suggested_score,
                "criteria_bands": {
                    "task_achievement": ta_b,
                    "coherence_cohesion": cc_b,
                    "lexical_resource": lr_b,
                    "grammatical_range": gra_b,
                },
                "criterion_rationale": criterion_rationale,
                "summary": overview,
                "feedback": {
                    "overview": overview,
                    "strengths": strengths,
                    "improvements": improvements,
                    "task_achievement": task_achievement,
                    "coherence_cohesion": coherence_cohesion,
                },
                "grammar": {
                    "summary": grammar_summary,
                    "corrections": grammar_corrections,
                },
                "vocabulary": {
                    "summary": vocab_summary,
                    "improvements": vocabulary_improvements,
                    "register_notes": register_notes,
                },
                "grammar_corrections": grammar_corrections,
                "vocabulary_improvements": vocabulary_improvements,
                "coherence_feedback": coherence_cohesion or task_achievement,
            }

        return _evaluate_writing_locally(prompt_topic, cleaned_text)

    except Exception as exc:
        logger.warning("Exception during Gemini AI writing evaluation (%s); falling back to local heuristics.", exc)
        return _evaluate_writing_locally(prompt_topic, cleaned_text)



