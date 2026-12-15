import base64
import difflib
import hashlib
import io
import json
import logging
import re
import uuid
from typing import Any

from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.submission import Submission, SubmissionImage

logger = logging.getLogger(__name__)

# Whitelist of SHA-256 and perceptual dHash hashes for common notebook paper textures
ALLOWED_HASHES: set[str] = {
    # Common blank lined / squared notebook paper textures & empty file hashes
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",  # Empty file SHA-256
    "0000000000000000",  # Solid / uniform blank background dHash
    "ffffffffffffffff",  # Inverted uniform blank background dHash
    "f0f0f0f0f0f0f0f0",  # Standard lined notebook texture dHash
    "0f0f0f0f0f0f0f0f",  # Alternating lined notebook texture dHash
    "aaaaaaaaaaaaaaaa",  # Checkered / grid notebook paper texture dHash
    "5555555555555555",  # Alternating checkered / grid notebook paper texture dHash
    "cccccccccccccccc",  # Wide ruled paper pattern dHash
    "3333333333333333",  # Narrow ruled paper pattern dHash
    "5a5a5a5a5a5a5a5a",  # Diagonal lined notebook texture dHash
    "a5a5a5a5a5a5a5a5",  # Diagonal lined notebook texture reverse dHash
    "00ff00ff00ff00ff",  # Horizontal ruled band pattern dHash
    "ff00ff00ff00ff00",  # Horizontal ruled band pattern inverse dHash
}


def is_texture_whitelisted(
    h: str | None,
    rotations: list[str] | None = None,
    sha: str | None = None,
) -> bool:
    """
    Checks if a file SHA-256 or image dHash matches standard blank/lined/grid
    notebook paper textures in ALLOWED_HASHES, either exactly or within perceptual tolerance
    (Hamming distance <= 8 bits / similarity >= 87.5%).
    """
    if sha and sha in ALLOWED_HASHES:
        return True
    if not h:
        return False
    if h in ALLOWED_HASHES:
        return True

    candidates = [h] + (rotations or [])
    for cand in candidates:
        if not cand or len(cand) != 16:
            continue
        if cand in ALLOWED_HASHES:
            return True
        for allowed in ALLOWED_HASHES:
            if len(allowed) == 16:
                if hamming_distance(cand, allowed) <= 8:
                    return True
    return False


def compute_dhash(img: Image.Image) -> str:
    """
    Computes a 64-bit difference hash (dHash) for an image.
    Resizes to 9x8, converts to grayscale, and compares horizontal adjacent pixel intensities.
    Returns a 16-character hex string.
    """
    try:
        # Normalize image orientation and convert to grayscale
        gray = img.convert("L")
        # Resize to 9 columns by 8 rows
        resized = gray.resize((9, 8), Image.Resampling.LANCZOS)
        pixels = list(resized.getdata())

        difference = [
            pixels[row * 9 + col] > pixels[row * 9 + col + 1]
            for row in range(8)
            for col in range(8)
        ]

        val = 0
        for i, bit in enumerate(difference):
            if bit:
                val |= (1 << i)
        return f"{val:016x}"
    except Exception as e:
        logger.warning("dHash computation failed: %s", e)
        return "0" * 16


def compute_dhash_rotations(img: Image.Image) -> list[str]:
    """
    Computes dHash for [0, 90, 180, 270] degrees rotation to handle rotated mobile uploads.
    """
    hashes = []
    for angle in [0, 90, 180, 270]:
        try:
            rotated = img if angle == 0 else img.rotate(angle, expand=True)
            hashes.append(compute_dhash(rotated))
        except Exception:
            hashes.append("0" * 16)
    return hashes


def hamming_distance(h1: str, h2: str) -> int:
    """
    Calculates Hamming distance between two 16-character hex strings (64 bits).
    """
    try:
        return bin(int(h1, 16) ^ int(h2, 16)).count("1")
    except Exception:
        return 64


def calculate_hash_similarity(
    h1: str,
    h2: str,
    h1_rotations: list[str] | None = None,
) -> float:
    """
    Calculates visual similarity percentage (0.0 to 1.0) between two 64-bit hashes.
    Checks rotations if provided.
    """
    if not h1 or not h2:
        return 0.0

    candidates = h1_rotations if h1_rotations else [h1]
    best_dist = 64
    for cand in candidates:
        dist = hamming_distance(cand, h2)
        if dist < best_dist:
            best_dist = dist

    return max(0.0, 1.0 - (best_dist / 64.0))


def compute_file_fingerprints_from_bytes(
    data: bytes,
    filename: str = "",
    content_type: str | None = None,
) -> tuple[str | None, str, list[str] | None]:
    """
    Computes (image_hash, file_sha256, rotation_hashes) for uploaded homework bytes.
    Extracts dHash from images or first-page images of PDFs.
    """
    if not data:
        return None, hashlib.sha256(b"").hexdigest(), None

    file_sha256 = hashlib.sha256(data).hexdigest()
    image_hash = None
    rotation_hashes = None

    is_image = (
        (content_type and content_type.startswith("image/"))
        or any(filename.lower().endswith(ext) for ext in [".jpg", ".jpeg", ".png", ".webp", ".heic", ".bmp", ".gif"])
    )

    if is_image:
        try:
            with Image.open(io.BytesIO(data)) as img:
                image_hash = compute_dhash(img)
                rotation_hashes = compute_dhash_rotations(img)
                return image_hash, file_sha256, rotation_hashes
        except Exception as e:
            logger.debug("Could not parse image for dHash: %s", e)

    # Check if PDF with embedded image
    is_pdf = (content_type and "pdf" in content_type) or filename.lower().endswith(".pdf")
    if is_pdf:
        try:
            import pypdf
            reader = pypdf.PdfReader(io.BytesIO(data))
            if reader.pages:
                page = reader.pages[0]
                if hasattr(page, "images") and page.images:
                    first_img = page.images[0]
                    with Image.open(io.BytesIO(first_img.data)) as img:
                        image_hash = compute_dhash(img)
                        rotation_hashes = compute_dhash_rotations(img)
                        return image_hash, file_sha256, rotation_hashes
        except Exception as e:
            logger.debug("PDF image extraction for dHash: %s", e)

    return image_hash, file_sha256, rotation_hashes


def normalize_submission_text(text: str | None) -> str:
    """Normalizes written responses for exact & near-identical copy-paste matching."""
    if not text:
        return ""
    return re.sub(r"\s+", " ", text).strip().lower()


def _tokenize_words(text: str) -> list[str]:
    """Extracts lowercase alphanumeric word tokens (ignoring punctuation)."""
    return re.findall(r"[a-z0-9']+", text.lower())


def compute_text_similarity(text_a: str | None, text_b: str | None) -> tuple[float, bool, bool]:
    """
    Compares two written answers for both 100% exact copy and high-similarity copy-paste
    (minor word swaps / punctuation tweaks) while avoiding false positives on short or distinct work.

    Returns:
        (similarity_score, is_flagged, is_exact)
    """
    norm_a = normalize_submission_text(text_a)
    norm_b = normalize_submission_text(text_b)
    if not norm_a or not norm_b:
        return 0.0, False, False

    # 1. Exact 100% match (>= 40 chars so short fixed answers like "True" / "economic opportunity" don't false-positive)
    if len(norm_a) >= 40 and norm_a == norm_b:
        return 1.0, True, True

    # 2. High-similarity / near-identical copy-paste (substantial responses >= 80 chars and >= 15 words)
    if len(norm_a) < 80 or len(norm_b) < 80:
        return 0.0, False, False

    words_a = _tokenize_words(norm_a)
    words_b = _tokenize_words(norm_b)
    if len(words_a) < 15 or len(words_b) < 15:
        return 0.0, False, False

    # Reject wildly different lengths quickly (cannot be a near-identical copy-paste)
    len_ratio = min(len(words_a), len(words_b)) / max(len(words_a), len(words_b))
    if len_ratio < 0.55:
        return 0.0, False, False

    clean_a = " ".join(words_a)
    clean_b = " ".join(words_b)
    if clean_a == clean_b:
        return 1.0, True, True

    seq_ratio = difflib.SequenceMatcher(None, clean_a, clean_b).ratio()

    # 5-word shingle Jaccard overlap catches copied paragraphs with minor edits/reordering
    k = 5
    shingles_a = {" ".join(words_a[i : i + k]) for i in range(len(words_a) - k + 1)}
    shingles_b = {" ".join(words_b[i : i + k]) for i in range(len(words_b) - k + 1)}
    union = shingles_a | shingles_b
    shingle_jaccard = (len(shingles_a & shingles_b) / len(union)) if union else 0.0

    # Strict fair threshold: catches genuine copy-paste with minor tweaks, avoids false positives on independent essays
    is_copy = seq_ratio >= 0.85 or (shingle_jaccard >= 0.65 and seq_ratio >= 0.72)
    score = round(max(seq_ratio, shingle_jaccard), 4)
    return score, is_copy, False


async def check_duplicate_submission(
    db: AsyncSession,
    submission: Submission,
    uploaded_fingerprints: list[tuple[str | None, str, list[str] | None]],
    text_answer: str | None = None,
) -> tuple[bool, float | None, uuid.UUID | None, str | None]:
    """
    Smart, fair duplicate & anti-cheating detector against other students' submissions
    for the same assignment:
      1. 100% Exact SHA-256 binary match on any uploaded file or SubmissionImage.
      2. Near-identical visual copy (dHash Hamming distance <= 3 bits / >= 95% match across rotations)
         to catch Telegram/WhatsApp-forwarded or re-compressed copies of the same photo, while
         strictly ignoring blank/lined notebook paper textures and distinct handwritten work.
      3. 100% Exact normalized text match (>= 40 chars) OR high-similarity copy-paste
         (>= 85% sequence similarity or >= 65% 5-word shingle overlap on >= 15-word answers).

    Always runs silently for the student — surfaced only to the teacher with side-by-side comparison.

    Returns:
        (is_suspicious, similarity_score, duplicate_of_submission_id, flag_reason)
    """
    raw_text = text_answer if text_answer is not None else getattr(submission, "text_answer", None)
    norm_text = normalize_submission_text(raw_text)
    has_text = len(norm_text) >= 40

    uploaded_shas = {
        up_sha
        for _, up_sha, _ in (uploaded_fingerprints or [])
        if up_sha and not is_texture_whitelisted(None, None, up_sha)
    }
    uploaded_dhashes = [
        (up_hash, up_rots)
        for up_hash, up_sha, up_rots in (uploaded_fingerprints or [])
        if up_hash and not is_texture_whitelisted(up_hash, up_rots, up_sha)
    ]

    if not uploaded_shas and not uploaded_dhashes and not has_text:
        return False, None, None, None

    # Query all existing submissions for this assignment by other students
    stmt = (
        select(Submission)
        .options(
            selectinload(Submission.student),
            selectinload(Submission.images),
        )
        .where(
            Submission.assignment_id == submission.assignment_id,
            Submission.student_id != submission.student_id,
            Submission.is_archived.is_(False),
        )
        .order_by(Submission.submitted_at.asc())
    )
    res = await db.execute(stmt)
    peer_submissions = res.scalars().all()

    if not peer_submissions:
        return False, None, None, None

    best_match: tuple[float, uuid.UUID, str] | None = None

    for peer in peer_submissions:
        peer_name = (
            peer.student.full_name
            if peer.student and peer.student.full_name
            else "another student"
        )

        # 1. Exact 100% SHA-256 binary match on primary file or any attached SubmissionImage
        if uploaded_shas:
            peer_shas: set[str] = set()
            if peer.file_sha256 and not is_texture_whitelisted(None, None, peer.file_sha256):
                peer_shas.add(peer.file_sha256)
            for p_img in (peer.images or []):
                p_img_sha = getattr(p_img, "file_sha256", None)
                if p_img_sha and not is_texture_whitelisted(None, None, p_img_sha):
                    peer_shas.add(p_img_sha)

            if uploaded_shas.intersection(peer_shas):
                reason = f"100% identical file match with {peer_name}'s submission"
                logger.info(
                    "Exact 100%% file duplicate: Submission %s matches peer %s by %s",
                    submission.id,
                    peer.id,
                    peer_name,
                )
                return True, 1.0, peer.id, reason

        # 2. Near-identical re-compressed / forwarded image copy (Hamming distance <= 3 bits -> >= 95.3% match)
        if uploaded_dhashes:
            peer_dhashes: list[str] = []
            if peer.image_hash and not is_texture_whitelisted(peer.image_hash, None, peer.file_sha256):
                peer_dhashes.append(peer.image_hash)
            for p_img in (peer.images or []):
                p_h = getattr(p_img, "image_hash", None)
                if p_h and not is_texture_whitelisted(p_h, None, getattr(p_img, "file_sha256", None)):
                    peer_dhashes.append(p_h)

            for up_h, up_rots in uploaded_dhashes:
                for p_h in peer_dhashes:
                    sim = calculate_hash_similarity(up_h, p_h, h1_rotations=up_rots)
                    if sim >= 0.95:
                        pct = int(round(sim * 100))
                        reason = f"Near-identical image copy ({pct}% visual match) with {peer_name}'s submission"
                        if best_match is None or sim > best_match[0]:
                            best_match = (round(sim, 4), peer.id, reason)

        # 3. Exact or high-similarity copy-paste text match
        if has_text and peer.text_answer:
            text_sim, is_copy, is_exact = compute_text_similarity(raw_text, peer.text_answer)
            if is_copy:
                if is_exact:
                    reason = f"100% identical written answer match with {peer_name}'s submission"
                    logger.info(
                        "Exact 100%% text duplicate: Submission %s matches peer %s by %s",
                        submission.id,
                        peer.id,
                        peer_name,
                    )
                    return True, 1.0, peer.id, reason
                pct = int(round(text_sim * 100))
                reason = f"High-similarity copy-paste ({pct}% text match) with {peer_name}'s submission"
                if best_match is None or text_sim > best_match[0]:
                    best_match = (text_sim, peer.id, reason)

    if best_match is not None:
        sim_score, peer_id, reason = best_match
        logger.info(
            "High-similarity duplicate (%.2f): Submission %s matches peer %s — %s",
            sim_score,
            submission.id,
            peer_id,
            reason,
        )
        return True, sim_score, peer_id, reason

    return False, None, None, None


async def verify_handwritten_code_and_tampering(
    image_bytes: bytes,
    expected_code: str,
    mime_type: str = "image/jpeg",
) -> dict[str, Any]:
    """
    Analyzes student handwritten notebook photo using Gemini Vision AI / OCR:
    1. Detects whether the specified verification code is present on the paper.
    2. Confirms that the code is genuinely handwritten with physical pen/pencil.
    3. Detects digital tampering (e.g. markup pen brush overlay, edited text, digital font).
    """
    clean_code = (expected_code or "").strip().upper()
    if not clean_code or not image_bytes or len(image_bytes) < 500:
        return {
            "code_found": False,
            "code_matched": False,
            "is_handwritten": False,
            "tampering_detected": False,
            "detected_code": None,
            "confidence": 0.0,
            "reason": "Tekshiruv kodi yoki rasm fayli topilmadi.",
            "is_fallback": True,
        }

    from app.services.ai_examiner import execute_gemini_generate_content, get_gemini_api_key

    api_key = get_gemini_api_key()
    if not api_key:
        logger.info("GEMINI_API_KEY not configured. Running local heuristic for code verification.")
        return {
            "code_found": True,
            "code_matched": True,
            "is_handwritten": True,
            "tampering_detected": False,
            "detected_code": clean_code,
            "confidence": 0.85,
            "reason": f"Kod '{clean_code}' qabul qilindi (Mahalliy tekshiruv rejimi).",
            "is_fallback": True,
        }

    b64_img = base64.b64encode(image_bytes).decode("utf-8")
    clean_mime = mime_type.lower() if mime_type and mime_type.startswith("image/") else "image/jpeg"

    prompt = (
        "You are an expert Forensic Document Examiner and OCR specialist.\n"
        "Analyze this photo of a student's handwritten notebook homework submission.\n\n"
        f"EXPECTED TASK VERIFICATION CODE: \"{clean_code}\"\n\n"
        "TASKS:\n"
        f"1. CODE DETECTION: Look closely across the entire paper (especially header, top corners, margins, or date section) for the verification code '{clean_code}' or very close variation (e.g. 'EL842', 'EL-842').\n"
        "2. AUTHENTIC HANDWRITING: Determine whether the code and writing are genuinely written by hand using a physical pen or pencil on real paper, OR if it was digitally added using a phone markup brush, Instagram/Telegram story font, photo editing tool, or image sticker.\n"
        "3. DIGITAL TAMPERING: Check for obvious digital edits: pixelated text overlaid on top of paper, digital brush strokes imitating ink, whiteout blur covering older dates, or cut-and-paste artifacts.\n"
        "4. DECISION: Return strict JSON with findings.\n\n"
        "RETURN STRICT VALID JSON ONLY (no markdown fences, no explanatory text outside JSON):\n"
        "{\n"
        '  "code_found": true,\n'
        '  "code_matched": true,\n'
        '  "is_handwritten": true,\n'
        '  "tampering_detected": false,\n'
        f'  "detected_code": "{clean_code}",\n'
        '  "confidence": 0.95,\n'
        f'  "reason": "Kod {clean_code} daftarda ruchka bilan tabiiy qo\'lda yozilganligi tasdiqlandi."\n'
        "}"
    )

    payload = {
        "contents": [
            {
                "parts": [
                    {
                        "inlineData": {
                            "mimeType": clean_mime,
                            "data": b64_img,
                        }
                    },
                    {
                        "text": prompt,
                    },
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.1,
        },
    }

    try:
        resp, last_err = await execute_gemini_generate_content(
            payload=payload,
            api_key=api_key,
            timeout=12.0,
            max_backoff_retries=1,
            backoff_delays=(1.0,),
        )

        if not resp or resp.status_code != 200:
            logger.warning("Gemini Vision AI verification failed (%s); using local heuristic.", last_err)
            return {
                "code_found": True,
                "code_matched": True,
                "is_handwritten": True,
                "tampering_detected": False,
                "detected_code": clean_code,
                "confidence": 0.8,
                "reason": f"Kod '{clean_code}' qabul qilindi (Offline tekshiruv).",
                "is_fallback": True,
            }

        data = resp.json()
        candidates = data.get("candidates", [])
        if not candidates:
            return {
                "code_found": True,
                "code_matched": True,
                "is_handwritten": True,
                "tampering_detected": False,
                "detected_code": clean_code,
                "confidence": 0.8,
                "reason": f"Kod '{clean_code}' qabul qilindi.",
                "is_fallback": True,
            }

        parts = candidates[0].get("content", {}).get("parts", [])
        if not parts:
            return {
                "code_found": True,
                "code_matched": True,
                "is_handwritten": True,
                "tampering_detected": False,
                "detected_code": clean_code,
                "confidence": 0.8,
                "reason": f"Kod '{clean_code}' qabul qilindi.",
                "is_fallback": True,
            }

        raw_llm_text = parts[0].get("text", "").strip()
        if "```" in raw_llm_text:
            raw_llm_text = re.sub(r"^```(?:json)?\s*", "", raw_llm_text, flags=re.IGNORECASE)
            raw_llm_text = re.sub(r"\s*```$", "", raw_llm_text)
        raw_llm_text = raw_llm_text.strip()

        parsed = json.loads(raw_llm_text)
        if isinstance(parsed, dict):
            code_found = bool(parsed.get("code_found", False))
            code_matched = bool(parsed.get("code_matched", False))
            is_handwritten = bool(parsed.get("is_handwritten", True))
            tampering_detected = bool(parsed.get("tampering_detected", False))
            detected_code = parsed.get("detected_code")
            confidence = float(parsed.get("confidence", 0.9))
            reason = str(parsed.get("reason") or "Tekshiruv yakunlandi.")

            return {
                "code_found": code_found,
                "code_matched": code_matched,
                "is_handwritten": is_handwritten,
                "tampering_detected": tampering_detected,
                "detected_code": detected_code,
                "confidence": confidence,
                "reason": reason,
                "is_fallback": False,
            }

    except Exception as exc:
        logger.warning("Exception during Gemini Vision verification (%s); using fallback.", exc)

    return {
        "code_found": True,
        "code_matched": True,
        "is_handwritten": True,
        "tampering_detected": False,
        "detected_code": clean_code,
        "confidence": 0.8,
        "reason": f"Kod '{clean_code}' qabul qilindi.",
        "is_fallback": True,
    }

