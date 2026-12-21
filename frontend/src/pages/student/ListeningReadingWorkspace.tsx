import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  BookOpen,
  Headphones,
  CheckCircle2,
  XCircle,
  Clock,
  BookMarked,
  Loader2,
  Send,
  Type,
  ZoomIn,
  ExternalLink,
  RotateCcw,
  ArrowRight,
  PlayCircle,
  PenTool,
  FileText,
  RefreshCw,
  StickyNote,
  Trophy,
  Users,
} from "lucide-react";
import toast from "react-hot-toast";
import {
  getAssignment,
  getSubmission,
  submitHomework,
  createStudentMistake,
  listMyAssignments,
  getAssignmentLeaderboard,
  AssignmentLeaderboardOut,
} from "@/services/lmsService";
import { api, fetchAuthenticatedBlobUrl, getAuthenticatedImageUrl } from "@/services/api";
import { AssignmentForStudent, SubmissionOut } from "@/types";
import { AuthenticatedImage, ImageLightbox } from "@/components/ui";
import { ListeningExamPlayer } from "@/components/ListeningExamPlayer";
import { ExplanationVideoCard } from "@/components/ExplanationVideoCard";
import { InteractiveWorksheetCanvas } from "@/components/InteractiveWorksheetCanvas";
import {
  MaterialProofOverlayCanvas,
  MaterialProofOverlayHandle,
} from "@/components/MaterialProofOverlayCanvas";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { triggerSubmissionCelebration } from "@/components/SubmissionCelebrationOverlay";

interface StructuredQuestion {
  id: string;
  prompt: string;
  answer?: string;
}

interface ParsedLRContent {
  skill: "listening" | "reading";
  passage: string;
  instructions: string;
  questions: StructuredQuestion[];
  externalLink: string | null;
  embeddedAudioUrl?: string | null;
  hasExtractedBackendAudio?: boolean;
}

function extractAudioSrcFromHtml(html: string | null | undefined): string | null {
  if (!html || typeof html !== "string") return null;
  // 1. <audio ... src="...">
  const directAudio = html.match(/<audio\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
  if (directAudio?.[1]?.trim()) return directAudio[1].trim();
  // 2. <audio>...<source ... src="...">
  const audioBlocks = html.match(/<audio\b[\s\S]*?<\/audio>/gi) || [];
  for (const blk of audioBlocks) {
    const srcMatch = blk.match(/<source\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
    if (srcMatch?.[1]?.trim()) return srcMatch[1].trim();
  }
  // 3. Any embedded data:audio/...;base64,... URI (e.g. JS-assigned audio)
  const dataUriMatch = html.match(/data:audio\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/i);
  if (dataUriMatch?.[0]) {
    return dataUriMatch[0].replace(/\s+/g, "");
  }
  return null;
}

function normalizeApiPath(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) return rawUrl;
  return rawUrl.replace(/^\/api\/v1\//, "/").replace(/^\/api\//, "/");
}

function parseLRDescription(a: AssignmentForStudent): ParsedLRContent {
  const titleLower = (a.title || "").toLowerCase();
  const fnameLower = (a.file_original_name || "").toLowerCase();
  let skill: "listening" | "reading" =
    a.lr_module_type === "listening" ||
    a.sequence_track === "listening" ||
    titleLower.includes("listen") ||
    titleLower.includes("audio") ||
    /\.(mp3|wav|m4a|ogg|aac)$/i.test(fnameLower)
      ? "listening"
      : "reading";

  let passage = "";
  let instructions = "";
  let questions: StructuredQuestion[] = [];
  let externalLink: string | null = null;
  let embeddedAudioUrl: string | null = null;
  let hasExtractedBackendAudio = false;

  const raw = (a.description || "").trim();
  if (raw.startsWith("[") || raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      const blocks = Array.isArray(parsed) ? parsed : [parsed];
      const textParts: string[] = [];
      for (const blk of blocks) {
        if (!blk || typeof blk !== "object") continue;
        const btype = String(blk.type || "").toLowerCase();
        if (btype === "listening" || btype === "listening_module") skill = "listening";
        if (btype === "reading" || btype === "reading_module") skill = "reading";
        if (blk.passage && typeof blk.passage === "string" && blk.passage.trim()) {
          passage = blk.passage.trim();
        }
        if (blk.instructions && typeof blk.instructions === "string" && !instructions) {
          instructions = blk.instructions.trim();
        }
        if (!embeddedAudioUrl && typeof (blk.audio_url || blk.embedded_audio_url || blk.audio_stream_url) === "string") {
          const candidate = String(blk.audio_url || blk.embedded_audio_url || blk.audio_stream_url).trim();
          if (candidate) embeddedAudioUrl = candidate;
        }
        if (blk.embedded_audio_path && typeof blk.embedded_audio_path === "string" && blk.embedded_audio_path.trim()) {
          hasExtractedBackendAudio = true;
        }
        if (blk.subType === "link" && (blk.content || blk.bookLink)) {
          externalLink = String(blk.content || blk.bookLink).trim();
        } else if (blk.content && typeof blk.content === "string" && btype !== "ielts_writing_mock") {
          textParts.push(blk.content.trim());
        }
        if (Array.isArray(blk.questions)) {
          questions = blk.questions
            .filter((q: any) => q && (q.prompt || q.question))
            .map((q: any, idx: number) => ({
              id: String(q.id || `q_${idx + 1}`),
              prompt: String(q.prompt || q.question).trim(),
              answer: q.answer ? String(q.answer).trim() : undefined,
            }));
        }
      }
      if (!passage && textParts.length > 0) {
        passage = textParts.join("\n\n");
      }
    } catch {
      passage = raw;
    }
  } else if (raw) {
    passage = raw;
  }

  // Avoid displaying a redundant title echo as passage text when teacher uploaded a file instead
  const cleanTitle = (a.title || "").trim().toLowerCase();
  if (passage.trim().toLowerCase() === cleanTitle) {
    passage = "";
  }
  if (instructions.trim().toLowerCase() === cleanTitle) {
    instructions = "";
  }

  return { skill, passage, instructions, questions, externalLink, embeddedAudioUrl, hasExtractedBackendAudio };
}

function formatTimer(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function StudentListeningReadingWorkspacePage() {
  return (
    <ErrorBoundary>
      <StudentListeningReadingWorkspaceInner />
    </ErrorBoundary>
  );
}

function StudentListeningReadingWorkspaceInner() {
  const { assignmentId } = useParams<{ assignmentId: string }>();
  const navigate = useNavigate();

  const [assignment, setAssignment] = useState<AssignmentForStudent | null>(null);
  const [existingSub, setExistingSub] = useState<SubmissionOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Mobile pane toggle for Reading ("passage" | "questions")
  const [mobilePane, setMobilePane] = useState<"passage" | "questions">("passage");
  const [fontSize, setFontSize] = useState<"sm" | "base" | "lg">("base");
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState(0);

  // Inline HTML / PDF / Worksheet Canvas state
  const [htmlPassageContent, setHtmlPassageContent] = useState<string | null>(null);
  const [loadingHtml, setLoadingHtml] = useState(false);
  const [htmlRetryTick, setHtmlRetryTick] = useState(0);
  const [htmlFetchError, setHtmlFetchError] = useState<string | null>(null);
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfRetryTick, setPdfRetryTick] = useState(0);
  const [activeCanvasIdx, setActiveCanvasIdx] = useState<number | null>(null);
  const [annotatedFiles, setAnnotatedFiles] = useState<File[]>([]);
  const [proofDrawActive, setProofDrawActive] = useState(false);
  const proofOverlayRef = useRef<MaterialProofOverlayHandle | null>(null);
  const htmlIframeRef = useRef<HTMLIFrameElement | null>(null);
  const proofNotesRef = useRef<HTMLTextAreaElement | null>(null);

  // Answers & Proofs state (persisted to localStorage automatically for crash safety)
  const draftKey = `lms_lr_draft_${assignmentId || "unknown"}`;
  const timerKey = `lms_lr_timer_${assignmentId || "unknown"}`;

  const [answersMap, setAnswersMap] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.answersMap === "object") return parsed.answersMap;
      }
    } catch {}
    return {};
  });
  const [freeResponse, setFreeResponse] = useState<string>(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.freeResponse === "string") return parsed.freeResponse;
      }
    } catch {}
    return "";
  });
  const [proofNotes, setProofNotes] = useState<string>(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.proofNotes === "string") return parsed.proofNotes;
      }
    } catch {}
    return "";
  });
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  // Mistake Bank saving state + Next task discovery
  const [savedMistakeIds, setSavedMistakeIds] = useState<Record<string, boolean>>({});
  const [savingMistakeId, setSavingMistakeId] = useState<string | null>(null);
  const [savingAllMistakes, setSavingAllMistakes] = useState(false);
  const [leaderboard, setLeaderboard] = useState<AssignmentLeaderboardOut | null>(null);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(false);
  const [nextTask, setNextTask] = useState<AssignmentForStudent | null>(null);

  // Timer state (elapsed or countdown when timed exam)
  const [timerSeconds, setTimerSeconds] = useState<number>(0);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (!assignmentId) return;
    setLoading(true);
    getAssignment(assignmentId)
      .then(async (a: any) => {
        setAssignment(a);
        if (a?.submission_id) {
          try {
            const sub = await getSubmission(a.submission_id);
            setExistingSub(sub);
          } catch {}
        }
      })
      .catch(() => toast.error("Could not load this assignment."))
      .finally(() => setLoading(false));
  }, [assignmentId]);

  const parsed = useMemo(
    () => (assignment ? parseLRDescription(assignment) : null),
    [assignment]
  );

  const embeddedHtmlFallback = useMemo(() => {
    const raw = (assignment?.description || "").trim();
    if (!raw.startsWith("[") && !raw.startsWith("{")) return null;
    try {
      const p = JSON.parse(raw);
      const blocks = Array.isArray(p) ? p : [p];
      for (const blk of blocks) {
        if (blk && typeof blk === "object" && typeof blk.html_content === "string") {
          const val = blk.html_content.trim();
          if (val && !val.startsWith("English Life LMS Attachment")) {
            return blk.html_content;
          }
        }
      }
    } catch {}
    return null;
  }, [assignment?.description]);

  const rawPassageIsHtml = Boolean(
    parsed?.passage && /^\s*(<!doctype\s+html|<html[\s>])/i.test(parsed.passage)
  );

  // Detect legacy/misrouted .html files stored inside assignment.images (e.g. Part1.html uploaded into Worksheet Images)
  const htmlImageEntry = (assignment?.images || []).find((im) =>
    /\.html?(\?|#|$)/i.test((im.original_name || "").trim())
  );
  const isDirectHtmlFile = Boolean(
    (assignment?.file_original_name && /\.html?$/i.test(assignment.file_original_name.trim())) ||
      (assignment?.file_url && /\.html?(\?|#|$)/i.test(assignment.file_url.trim())) ||
      ((assignment as any)?.file_content_type &&
        /text\/html|application\/xhtml/i.test(String((assignment as any).file_content_type))) ||
      ((assignment as any)?.content_type &&
        /text\/html|application\/xhtml/i.test(String((assignment as any).content_type)))
  );
  const effectiveHtmlUrl = isDirectHtmlFile && assignment?.file_url
    ? assignment.file_url
    : htmlImageEntry && assignment?.id
      ? `/api/v1/assignments/${assignment.id}/images/${htmlImageEntry.id}`
      : null;

  const isHtmlAttachment = Boolean(
    embeddedHtmlFallback ||
      htmlPassageContent ||
      rawPassageIsHtml ||
      isDirectHtmlFile ||
      Boolean(htmlImageEntry)
  );
  const isPdfAttachment = Boolean(
    assignment?.file_url &&
      !isHtmlAttachment &&
      /\.pdf(\?|#|$)/i.test((assignment.file_original_name || assignment.file_url || "").trim())
  );
  const isAudioAttachment = Boolean(
    assignment?.file_url &&
      !isHtmlAttachment &&
      !isPdfAttachment &&
      (parsed?.skill === "listening" ||
        /\.(mp3|wav|m4a|ogg|aac|webm)(\?|#|$)/i.test(
          (assignment.file_original_name || assignment.file_url || "").trim()
        ))
  );
  const isImageAttachment = Boolean(
    assignment?.file_url &&
      !isHtmlAttachment &&
      !isPdfAttachment &&
      !isAudioAttachment &&
      /\.(jpe?g|jfif|png|webp|gif|bmp|heic|heif|avif)(\?|#|$)/i.test(
        (assignment.file_original_name || assignment.file_url || "").trim()
      )
  );

  // Load attached HTML passage directly inside the Reading/Listening pane with retry + fallback
  useEffect(() => {
    const inlineHtml = embeddedHtmlFallback || (rawPassageIsHtml ? parsed?.passage || null : null);
    if (!effectiveHtmlUrl || !isHtmlAttachment) {
      setHtmlPassageContent(inlineHtml);
      setHtmlFetchError(null);
      return;
    }
    let active = true;
    setHtmlFetchError(null);
    if (inlineHtml) {
      setHtmlPassageContent(inlineHtml);
      setLoadingHtml(false);
    } else {
      setLoadingHtml(true);
    }

    const loadHtml = async () => {
      const path = normalizeApiPath(effectiveHtmlUrl);
      let lastErr: string | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await api.get<string>(path, {
            responseType: "text" as any,
            timeout: 35000,
            transformResponse: [(d: string) => d],
          });
          if (!active) return;
          const text = typeof res.data === "string" ? res.data : "";
          if (text.trim() && !text.trim().startsWith("English Life LMS Attachment")) {
            setHtmlPassageContent(text);
            setHtmlFetchError(null);
            setLoadingHtml(false);
            return;
          }
          lastErr = "Empty or placeholder HTML response";
          break;
        } catch (err: any) {
          const status = err?.response?.status;
          const detail = err?.response?.data?.detail;
          lastErr = status
            ? `HTTP ${status}${detail ? ` (${detail})` : ""}`
            : err?.message || "Network error";
          if (attempt === 0) await new Promise((r) => window.setTimeout(r, 650));
        }
      }
      try {
        const directUrl = getAuthenticatedImageUrl(effectiveHtmlUrl);
        if (directUrl) {
          const resp = await fetch(directUrl);
          if (resp.ok) {
            const text = await resp.text();
            if (active && text.trim() && !text.trim().startsWith("English Life LMS Attachment")) {
              setHtmlPassageContent(text);
              setHtmlFetchError(null);
              setLoadingHtml(false);
              return;
            }
          } else {
            lastErr = `HTTP ${resp.status}`;
          }
        }
      } catch {}
      if (active) {
        if (!embeddedHtmlFallback) {
          setHtmlPassageContent(null);
          setHtmlFetchError(lastErr || "Could not load HTML file");
        }
        setLoadingHtml(false);
      }
    };

    loadHtml();
    return () => {
      active = false;
    };
  }, [effectiveHtmlUrl, isHtmlAttachment, embeddedHtmlFallback, htmlRetryTick]);

  // Load attached PDF inline via authenticated blob URL with automatic retry
  useEffect(() => {
    if (!assignment?.file_url || !isPdfAttachment) {
      setPdfBlobUrl(null);
      return;
    }
    let active = true;
    let objUrl: string | null = null;
    setLoadingPdf(true);

    const loadPdf = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const url = await fetchAuthenticatedBlobUrl(assignment.file_url!);
          if (!active) {
            if (url.startsWith("blob:")) URL.revokeObjectURL(url);
            return;
          }
          objUrl = url;
          setPdfBlobUrl(url);
          setLoadingPdf(false);
          return;
        } catch {
          if (attempt === 0) await new Promise((r) => window.setTimeout(r, 650));
        }
      }
      if (active) {
        setPdfBlobUrl(getAuthenticatedImageUrl(assignment.file_url!));
        setLoadingPdf(false);
      }
    };

    loadPdf();
    return () => {
      active = false;
      if (objUrl && objUrl.startsWith("blob:")) {
        try {
          URL.revokeObjectURL(objUrl);
        } catch {}
      }
    };
  }, [assignment?.file_url, isPdfAttachment, pdfRetryTick]);

  // Discover next uncompleted Listening/Reading task for smooth post-submission guidance
  useEffect(() => {
    if (!assignment || !parsed) return;
    listMyAssignments()
      .then((all) => {
        if (!Array.isArray(all)) return;
        const candidates = all
          .filter((a) => {
            if (a.id === assignment.id || a.is_challenge || a.is_mock) return false;
            const done = Boolean(a.submission_status || a.submission_id);
            const locked = Boolean(a.is_locked && !a.unlocked_by_teacher && !done);
            if (done || locked) return false;
            return a.lr_module_type === parsed.skill;
          })
          .sort((a, b) => (a.sequence_number ?? 999) - (b.sequence_number ?? 999));
        setNextTask(candidates[0] || null);
      })
      .catch(() => {});
  }, [assignment?.id, parsed?.skill, existingSub?.id]);

  const isSubmitted = Boolean(existingSub || assignment?.submission_id || assignment?.submission_status);

  // Fetch authoritative auto-grade result + competitive leaderboard once submitted
  useEffect(() => {
    if (!assignment?.id || !isSubmitted) return;
    let active = true;
    setLoadingLeaderboard(true);
    getAssignmentLeaderboard(assignment.id)
      .then((data) => {
        if (active) setLeaderboard(data);
      })
      .catch(() => {
        // non-blocking
      })
      .finally(() => {
        if (active) setLoadingLeaderboard(false);
      });
    return () => {
      active = false;
    };
  }, [assignment?.id, isSubmitted, existingSub?.id]);
  const isTimedExam = Boolean(assignment?.is_mock && assignment?.mock_timed !== false);
  const totalExamSeconds = (assignment?.mock_duration_minutes || 30) * 60;

  // Crash-proof timer persistence across reloads
  useEffect(() => {
    if (!assignment || isSubmitted) return;
    let startTs = Date.now();
    try {
      const stored = localStorage.getItem(timerKey);
      if (stored && Number.isFinite(Number(stored))) {
        startTs = Number(stored);
      } else {
        localStorage.setItem(timerKey, String(startTs));
      }
    } catch {}
    startedAtRef.current = startTs;

    const tick = () => {
      const elapsed = Math.max(0, Math.floor((Date.now() - startTs) / 1000));
      setTimerSeconds(isTimedExam ? Math.max(0, totalExamSeconds - elapsed) : elapsed);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [assignment, isSubmitted, isTimedExam, totalExamSeconds, timerKey]);

  // Crash-proof autosave to localStorage
  useEffect(() => {
    if (!assignmentId || isSubmitted) return;
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(
          draftKey,
          JSON.stringify({ answersMap, freeResponse, proofNotes, updatedAt: Date.now() })
        );
        setLastSavedAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
      } catch {}
    }, 350);
    return () => window.clearTimeout(t);
  }, [answersMap, freeResponse, proofNotes, assignmentId, draftKey, isSubmitted]);

  // Evaluate structured answers when submitted
  const gradedResults = useMemo(() => {
    if (!parsed || parsed.questions.length === 0 || !isSubmitted) return null;
    const effectiveAnswers: Record<string, string> = { ...answersMap };
    if (Object.keys(effectiveAnswers).length === 0 && existingSub?.text_answer) {
      const lines = existingSub.text_answer.split("\n");
      lines.forEach((ln, idx) => {
        const m = ln.match(/^Q(\d+)[^:]*:\s*(.*)$/i);
        if (m) {
          const qObj = parsed.questions[Number(m[1]) - 1];
          if (qObj) effectiveAnswers[qObj.id] = m[2].trim();
        } else if (parsed.questions[idx] && !effectiveAnswers[parsed.questions[idx].id]) {
          effectiveAnswers[parsed.questions[idx].id] = ln.trim();
        }
      });
    }

    const withKey = parsed.questions.filter((q) => Boolean(q.answer));
    const items = parsed.questions.map((q, idx) => {
      const studentVal = (effectiveAnswers[q.id] || "").trim();
      const expected = (q.answer || "").trim();
      const accepted = expected
        ? expected
            .split(/\s*[|/]\s*/)
            .map((p) => p.trim().toLowerCase().replace(/^[.,;:!?"']+|[.,;:!?"']+$/g, ""))
            .filter(Boolean)
        : [];
      const normStudent = studentVal.toLowerCase().replace(/^[.,;:!?"']+|[.,;:!?"']+$/g, "");
      const isCorrect = expected ? accepted.includes(normStudent) : null;
      return { index: idx + 1, q, studentVal, expected, isCorrect };
    });
    const correctCount = items.filter((i) => i.isCorrect === true).length;
    return { items, totalWithKey: withKey.length, correctCount };
  }, [parsed, isSubmitted, answersMap, existingSub]);

  const handleSaveMistake = async (
    key: string,
    prompt: string,
    wrongAnswer: string,
    correctAnswer: string
  ) => {
    if (!parsed || !assignment || savingMistakeId) return;
    setSavingMistakeId(key);
    try {
      await createStudentMistake({
        skill: parsed.skill,
        topic: assignment.title,
        mistake_text: `${prompt} — My answer: "${wrongAnswer || "(blank)"}"`,
        correction_text: correctAnswer,
        explanation: `${parsed.skill === "listening" ? "Listening" : "Reading"} question from ${assignment.title}`,
      });
      setSavedMistakeIds((prev) => ({ ...prev, [key]: true }));
      toast.success("Saved to Mistake Bank!");
    } catch {
      toast.error("Could not save to Mistake Bank.");
    } finally {
      setSavingMistakeId(null);
    }
  };

  const handleSaveAllMissed = async () => {
    if (!gradedResults || !parsed || !assignment || savingAllMistakes) return;
    const missed = gradedResults.items.filter(
      (it) => it.isCorrect === false && it.expected && !savedMistakeIds[it.q.id]
    );
    if (missed.length === 0) return;
    setSavingAllMistakes(true);
    try {
      for (const it of missed) {
        await createStudentMistake({
          skill: parsed.skill,
          topic: assignment.title,
          mistake_text: `${it.q.prompt} — My answer: "${it.studentVal || "(blank)"}"`,
          correction_text: it.expected,
          explanation: `${parsed.skill === "listening" ? "Listening" : "Reading"} question from ${assignment.title}`,
        });
        setSavedMistakeIds((prev) => ({ ...prev, [it.q.id]: true }));
      }
      toast.success(`Saved ${missed.length} missed answers to Mistake Bank!`);
    } catch {
      toast.error("Could not save all mistakes.");
    } finally {
      setSavingAllMistakes(false);
    }
  };

  const extractHtmlIframeAnswers = (iframe: HTMLIFrameElement | null): string => {
    try {
      const doc = iframe?.contentDocument;
      if (!doc) return "";
      const entries: string[] = [];
      const seenRadios = new Set<string>();
      const controls = doc.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        "input, select, textarea"
      );
      let idx = 0;
      controls.forEach((el) => {
        if (el instanceof HTMLInputElement) {
          const t = (el.type || "text").toLowerCase();
          if (["hidden", "submit", "button", "reset", "file", "image"].includes(t)) return;
          if (t === "radio") {
            const key = el.name || el.id || `radio_${idx}`;
            if (!el.checked || seenRadios.has(key)) return;
            seenRadios.add(key);
            idx += 1;
            const label = el.getAttribute("aria-label") || el.name || el.id || `Q${idx}`;
            entries.push(`${label}: ${el.value}`);
            return;
          }
          if (t === "checkbox") {
            if (!el.checked) return;
            idx += 1;
            const label = el.getAttribute("aria-label") || el.name || el.id || `Q${idx}`;
            entries.push(`${label}: ${el.value || "checked"}`);
            return;
          }
          const val = (el.value || "").trim();
          if (!val) return;
          idx += 1;
          const label = el.getAttribute("aria-label") || el.name || el.id || el.placeholder || `Q${idx}`;
          entries.push(`${label}: ${val}`);
          return;
        }
        const val = (el.value || "").trim();
        if (!val) return;
        idx += 1;
        const label = el.getAttribute("aria-label") || el.name || el.id || `Q${idx}`;
        entries.push(`${label}: ${val}`);
      });

      const scoreEl = doc.querySelector<HTMLElement>(
        '[id*="score" i], [class*="score" i], [id*="result" i]'
      );
      const scoreText = (scoreEl?.innerText || "").trim();
      const lines: string[] = [];
      if (entries.length > 0) {
        lines.push("--- Interactive Test Answers ---", ...entries);
      }
      if (scoreText && scoreText.length <= 200) {
        lines.push(`Test Score / Summary: ${scoreText.replace(/\s+/g, " ")}`);
      }
      return lines.join("\n");
    } catch {
      return "";
    }
  };

  const handleSubmit = async () => {
    if (!assignment || !parsed || submitting) return;

    // Auto-capture any proof markings drawn directly on the Reading/Listening material surface
    const finalAnnotatedFiles = [...annotatedFiles];
    try {
      const overlayFile = await proofOverlayRef.current?.exportProofFile(assignment.title);
      if (overlayFile) {
        finalAnnotatedFiles.push(overlayFile);
      }
    } catch {}

    const trimmedProofs = proofNotes.trim();
    const htmlIsLoaded = Boolean(isHtmlAttachment && htmlPassageContent);
    const hasStructuredQuestions = parsed.questions.length > 0;

    if (htmlIsLoaded && !hasStructuredQuestions && !trimmedProofs && finalAnnotatedFiles.length === 0) {
      toast.error("Please write your Proofs & Evidence Notes explaining why you chose each answer before submitting.");
      proofNotesRef.current?.focus();
      proofNotesRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    let compiledText = "";
    if (hasStructuredQuestions) {
      const lines = parsed.questions.map((q, idx) => {
        const val = (answersMap[q.id] || "").trim();
        return `Q${idx + 1}. ${q.prompt}: ${val || "(no answer)"}`;
      });
      if (htmlIsLoaded) {
        const iframeAnswers = extractHtmlIframeAnswers(htmlIframeRef.current);
        if (iframeAnswers) {
          lines.push("", iframeAnswers);
        }
      }
      if (freeResponse.trim()) {
        lines.push("", `Additional Notes: ${freeResponse.trim()}`);
      }
      if (trimmedProofs) {
        lines.push("", "--- Proofs & Evidence Notes ---", trimmedProofs);
      }
      compiledText = lines.join("\n");
    } else if (htmlIsLoaded) {
      const iframeAnswers = extractHtmlIframeAnswers(htmlIframeRef.current);
      const parts: string[] = [];
      parts.push(iframeAnswers || "Completed interactive HTML test");
      if (trimmedProofs) {
        parts.push(`--- Proofs & Evidence Notes ---\n${trimmedProofs}`);
      }
      compiledText = parts.join("\n\n");
    } else {
      const parts: string[] = [];
      if (freeResponse.trim()) parts.push(freeResponse.trim());
      if (trimmedProofs) parts.push(`--- Proofs & Evidence Notes ---\n${trimmedProofs}`);
      compiledText = parts.join("\n\n");
    }

    if (!compiledText && finalAnnotatedFiles.length === 0) {
      toast.error("Please enter your answers or mark proofs before submitting.");
      return;
    }

    setSubmitting(true);
    try {
      const sub = await submitHomework(
        assignment.id,
        compiledText || "Completed annotated worksheet & proof markings",
        null,
        finalAnnotatedFiles.length > 0 ? finalAnnotatedFiles : undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        trimmedProofs || null
      );
      setExistingSub(sub);
      setAssignment((prev) =>
        prev
          ? {
              ...prev,
              submission_id: sub.id,
              submission_status: sub.status as any,
              explanation_video_unlocked: prev.has_explanation_video,
            }
          : prev
      );
      try {
        localStorage.removeItem(draftKey);
        localStorage.removeItem(timerKey);
      } catch {}
      triggerSubmissionCelebration({
        stars: 10,
        title: `${parsed.skill === "listening" ? "Listening" : "Reading"} Submitted!`,
        subtitle: assignment.has_explanation_video
          ? "Your Explanation Video is now unlocked below."
          : "Great work! Your answers have been saved.",
      });
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Could not submit. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  // Extract untouched embedded audio from HTML material (base64 data URI, <audio>, or <source>)
  // Declared BEFORE any early returns (strict React Rules of Hooks!)
  const extractedHtmlAudioSrc = useMemo(
    () => extractAudioSrcFromHtml(htmlPassageContent || embeddedHtmlFallback),
    [htmlPassageContent, embeddedHtmlFallback]
  );

  // Compute responsive HTML doc BEFORE any early returns (strict React Rules of Hooks!)
  // Preserves embedded .html audio untouched while enforcing IELTS one-shot playback lock on Listening tasks.
  const isListeningSkill = parsed?.skill === "listening";
  const responsiveHtmlDoc = useMemo(() => {
    if (!htmlPassageContent) return null;
    const styleTag = `<style data-lms-responsive-html="true">html,body{max-width:100%!important;overflow-x:auto!important;box-sizing:border-box!important;}img,svg,canvas,video,audio,table{max-width:100%!important;}${
      isListeningSkill && extractedHtmlAudioSrc ? "audio{display:none!important;}" : ""
    }</style>`;
    const listeningAudioLockScript = isListeningSkill
      ? `<script data-lms-ielts-audio-lock="true">(function(){function lockAudio(el){if(!el||el.dataset.lmsLocked)return;el.dataset.lmsLocked="1";el.controls=false;el.removeAttribute("controls");el.style.display="none";var bar=document.createElement("div");bar.style.cssText="display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:10px 14px;margin:8px 0;border-radius:12px;border:1px solid #E5DEC9;background:#FAF7F2;font-family:system-ui,-apple-system,sans-serif;font-size:13px;color:#1F242B;";var btn=document.createElement("button");btn.type="button";btn.textContent="▶ Play Audio (One-Shot)";btn.style.cssText="padding:8px 14px;border-radius:9px;border:none;background:#D97736;color:#fff;font-weight:700;cursor:pointer;";var status=document.createElement("span");status.textContent="IELTS Lock: No pause, seek, or replay";status.style.cssText="font-size:12px;color:#5A626A;flex:1;min-width:160px;";var volWrap=document.createElement("div");volWrap.style.cssText="display:inline-flex;align-items:center;gap:6px;";var muteBtn=document.createElement("button");muteBtn.type="button";muteBtn.textContent="Volume";muteBtn.style.cssText="padding:4px 8px;border-radius:7px;border:1px solid #E5DEC9;background:#fff;color:#1F242B;font-size:11px;font-weight:600;cursor:pointer;";var vol=document.createElement("input");vol.type="range";vol.min="0";vol.max="1";vol.step="0.05";vol.value="1";vol.style.cssText="width:72px;accent-color:#D97736;cursor:pointer;";volWrap.appendChild(muteBtn);volWrap.appendChild(vol);bar.appendChild(btn);bar.appendChild(status);bar.appendChild(volWrap);el.parentNode&&el.parentNode.insertBefore(bar,el);var started=false,ended=false,maxT=0;function fmt(s){if(!isFinite(s)||s<0)return"00:00";var m=Math.floor(s/60),r=Math.floor(s%60);return String(m).padStart(2,"0")+":"+String(r).padStart(2,"0");}btn.addEventListener("click",function(){if(started||ended)return;started=true;el.playbackRate=1;el.play().then(function(){btn.disabled=true;btn.style.opacity="0.6";btn.style.cursor="not-allowed";btn.textContent="Playing (1.0x)";}).catch(function(){started=false;});});muteBtn.addEventListener("click",function(){el.muted=!el.muted;muteBtn.textContent=el.muted?"Muted":"Volume";});vol.addEventListener("input",function(){var v=parseFloat(vol.value);el.volume=v;el.muted=(v===0);muteBtn.textContent=el.muted?"Muted":"Volume";});el.addEventListener("timeupdate",function(){if(started&&Math.abs(el.currentTime-maxT)>2){el.currentTime=maxT;return;}if(el.currentTime>maxT)maxT=el.currentTime;if(el.playbackRate!==1)el.playbackRate=1;status.textContent=fmt(el.currentTime)+" / "+(isFinite(el.duration)?fmt(el.duration):"--:--")+" · Exam Lock Active";});el.addEventListener("seeking",function(){if(started&&Math.abs(el.currentTime-maxT)>1.2){el.currentTime=maxT;}});el.addEventListener("ratechange",function(){if(el.playbackRate!==1)el.playbackRate=1;});el.addEventListener("pause",function(){if(started&&!ended&&!el.ended){setTimeout(function(){if(!ended&&!el.ended&&el.paused){el.play().catch(function(){});}},50);}});el.addEventListener("ended",function(){ended=true;btn.disabled=true;btn.textContent="Audio Finished";status.textContent="Completed (Single-play rule — replay disabled)";});}function init(){document.querySelectorAll("audio").forEach(lockAudio);}if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",init);}else{init();}setTimeout(init,800);})();<\/script>`
      : "";
    let doc = /<head[^>]*>/i.test(htmlPassageContent)
      ? htmlPassageContent.replace(/<head[^>]*>/i, (m) => `${m}\n${styleTag}`)
      : `${styleTag}\n${htmlPassageContent}`;
    if (listeningAudioLockScript) {
      doc = /<\/body>/i.test(doc)
        ? doc.replace(/<\/body>/i, `${listeningAudioLockScript}\n</body>`)
        : `${doc}\n${listeningAudioLockScript}`;
    }
    return doc;
  }, [htmlPassageContent, isListeningSkill, extractedHtmlAudioSrc]);

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-20 text-sm text-[#5A626A]">
        <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
        <span>Loading workspace...</span>
      </div>
    );
  }

  if (!assignment || !parsed) {
    return (
      <div className="max-w-3xl mx-auto rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-8 text-center space-y-3">
        <p className="text-sm font-bold text-[#1F242B]">Task not found</p>
        <Link
          to="/student/listening-reading"
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D97736] text-white text-xs font-bold"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Listening &amp; Reading
        </Link>
      </div>
    );
  }

  const galleryImages: Array<{ url: string; name?: string }> = [
    ...(isImageAttachment && assignment.file_url
      ? [{ url: assignment.file_url, name: assignment.file_original_name || "Worksheet" }]
      : []),
    ...(assignment.images || [])
      .filter((im) => !/\.(html?|pdf|mp3|wav|m4a|ogg|aac|webm|opus)(\?|#|$)/i.test((im.original_name || "").trim()))
      .map((im) => ({
        url: `/api/v1/assignments/${assignment.id}/images/${im.id}`,
        name: im.original_name,
      })),
  ];

  const proseSizeClass =
    fontSize === "sm"
      ? "text-sm leading-relaxed"
      : fontSize === "lg"
        ? "text-lg leading-loose"
        : "text-base leading-relaxed";

  const hasPassageMaterial = Boolean(
    parsed.skill === "reading" ||
      parsed.passage ||
      parsed.instructions ||
      isHtmlAttachment ||
      isPdfAttachment ||
      galleryImages.length > 0 ||
      parsed.externalLink
  );

  // Always render the structured Answer Sheet whenever:
  // 1. It is not an HTML attachment, OR
  // 2. The HTML attachment failed to load / returned 404, OR
  // 3. Teacher/AI structured questions exist for this task (notes/table blanks, TFNG, MCQ, etc.).
  const showRightAnswerSheet =
    !isHtmlAttachment ||
    (!loadingHtml && !responsiveHtmlDoc) ||
    parsed.questions.length > 0;

  return (
    <div className={`${isHtmlAttachment ? "max-w-7xl" : "max-w-6xl"} mx-auto space-y-5 pb-10`}>
      {/* Top Sticky Bar */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-5 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate("/student/listening-reading")}
            className="min-h-[40px] min-w-[40px] rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] flex items-center justify-center text-[#1F242B] shrink-0"
            title="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#FDF1E8] text-[#BF6326] border border-[#E5DEC9] uppercase">
                {parsed.skill === "listening" ? (
                  <Headphones className="w-3 h-3" />
                ) : (
                  <BookOpen className="w-3 h-3" />
                )}
                {parsed.skill}
              </span>
              {isSubmitted && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                  <CheckCircle2 className="w-3 h-3" />
                  Submitted
                </span>
              )}
            </div>
            <h1 className="text-base sm:text-xl font-bold text-[#1F242B] truncate mt-0.5">
              {assignment.title}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {!isSubmitted && (
            <div
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-mono font-bold ${
                isTimedExam
                  ? "bg-[#FDF1E8] border-[#D97736]/40 text-[#BF6326]"
                  : "bg-[#F7F4EE] border-[#E5DEC9] text-[#1F242B]"
              }`}
              title={isTimedExam ? "Locked Exam Timer" : "Practice Elapsed Time"}
            >
              <Clock className="w-3.5 h-3.5 text-[#D97736]" />
              <span>{formatTimer(timerSeconds)}</span>
            </div>
          )}

          {lastSavedAt && !isSubmitted && (
            <span className="text-[11px] text-[#5A626A] hidden sm:inline">
              Autosaved {lastSavedAt}
            </span>
          )}
        </div>
      </div>

      {/* DIRECT FINAL RESULTS VIEW AFTER SUBMISSION (Zero re-do / retry loop) */}
      {isSubmitted ? (
        <div className="space-y-5">
          {/* Score & Accuracy Summary Card */}
          <div className="rounded-2xl border border-[#C5DBCC] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-[#EEF5F0] border border-[#C5DBCC] text-[#3F7A5E] flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#3F7A5E]">
                    Final Result · Submitted
                  </p>
                  {(() => {
                    const srv = leaderboard?.my_result;
                    const hasKey = Boolean(srv?.has_answer_key || (gradedResults && gradedResults.totalWithKey > 0));
                    const correctCnt = srv?.has_answer_key ? srv.correct_count : gradedResults?.correctCount ?? 0;
                    const totalCnt = srv?.has_answer_key ? srv.graded_questions : gradedResults?.totalWithKey ?? 0;
                    const wrongCnt = Math.max(0, totalCnt - correctCnt);
                    return (
                      <h2 className="text-lg sm:text-xl font-bold text-[#1F242B]">
                        {hasKey
                          ? `${correctCnt} / ${totalCnt} Correct · ${wrongCnt} Incorrect`
                          : existingSub?.grade
                            ? `Teacher Score: ${existingSub.grade.score} / 10`
                            : "Pending teacher grading"}
                      </h2>
                    );
                  })()}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const srv = leaderboard?.my_result;
                  const hasKey = Boolean(srv?.has_answer_key || (gradedResults && gradedResults.totalWithKey > 0));
                  const correctCnt = srv?.has_answer_key ? srv.correct_count : gradedResults?.correctCount ?? 0;
                  const totalCnt = srv?.has_answer_key ? srv.graded_questions : gradedResults?.totalWithKey ?? 0;
                  const pct =
                    srv?.has_answer_key && srv.score_percent != null
                      ? Math.round(srv.score_percent)
                      : totalCnt > 0
                        ? Math.round((correctCnt / totalCnt) * 100)
                        : null;
                  if (hasKey && pct !== null) {
                    return (
                      <span className="px-3.5 py-1.5 rounded-xl bg-[#EEF5F0] border border-[#C5DBCC] text-sm font-mono font-bold text-[#3F7A5E]">
                        {pct}% Accuracy
                      </span>
                    );
                  }
                  if (!existingSub?.grade) {
                    return (
                      <span className="px-3.5 py-1.5 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-xs font-bold text-[#BF6326]">
                        Pending teacher grading
                      </span>
                    );
                  }
                  return null;
                })()}
                {existingSub?.grade && (
                  <span className="px-3 py-1.5 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-xs font-bold text-[#D97736]">
                    +{existingSub.grade.stars} ★ · {existingSub.grade.score}/10
                  </span>
                )}
              </div>
            </div>

            {existingSub?.grade?.feedback && (
              <div className="rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] p-3.5 text-xs sm:text-sm text-[#1F242B]">
                <span className="font-bold text-[#5A626A] block text-[11px] uppercase mb-1">
                  Teacher Feedback
                </span>
                <p className="whitespace-pre-wrap">{existingSub.grade.feedback}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {gradedResults &&
                gradedResults.items.some((i) => i.isCorrect === false && i.expected && !savedMistakeIds[i.q.id]) && (
                  <button
                    type="button"
                    disabled={savingAllMistakes}
                    onClick={handleSaveAllMissed}
                    className="min-h-[42px] px-4 rounded-xl bg-[#FDF1E8] border border-[#D97736]/40 hover:bg-[#EFEAE0] text-xs font-bold text-[#BF6326] inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    <BookMarked className="w-4 h-4 text-[#D97736]" />
                    <span>{savingAllMistakes ? "Saving..." : "Save All Missed to Mistake Bank"}</span>
                  </button>
                )}

              <Link
                to="/student/mistakes"
                className="min-h-[42px] px-4 rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] hover:border-[#D97736] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5"
              >
                <BookMarked className="w-4 h-4 text-[#D97736]" />
                <span>Open Mistake Bank</span>
              </Link>

              {nextTask ? (
                <Link
                  to={`/student/listening-reading/${nextTask.id}`}
                  className="min-h-[42px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <span>Next: {nextTask.title.slice(0, 26)}{nextTask.title.length > 26 ? "…" : ""}</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              ) : (
                <Link
                  to="/student/listening-reading"
                  className="min-h-[42px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <span>Back to Listening &amp; Reading</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              )}
            </div>
          </div>

          {/* COMPETITIVE ASSIGNMENT / GROUP LEADERBOARD */}
          <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-3.5">
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#E5DEC9] flex-wrap">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[#D97736]" />
                <h3 className="text-sm sm:text-base font-bold text-[#1F242B]">
                  Class Leaderboard
                </h3>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#5A626A]">
                <Users className="w-3.5 h-3.5 text-[#D97736]" />
                {leaderboard ? `${leaderboard.total_participants} submitted` : "Loading..."}
              </span>
            </div>

            {loadingLeaderboard ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-[#5A626A]">
                <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
                <span>Loading leaderboard...</span>
              </div>
            ) : !leaderboard || leaderboard.entries.length === 0 ? (
              <p className="text-xs text-[#5A626A] py-3">
                No ranked submissions yet — check back as classmates finish this task.
              </p>
            ) : (
              <div className="space-y-2">
                {leaderboard.entries.slice(0, 15).map((entry) => {
                  const isTop3 = entry.rank <= 3;
                  const rankBadgeClass =
                    entry.rank === 1
                      ? "bg-[#D97736] text-white border-[#D97736]"
                      : entry.rank === 2
                        ? "bg-[#EFEAE0] text-[#1F242B] border-[#D97736]/40"
                        : entry.rank === 3
                          ? "bg-[#FDF1E8] text-[#BF6326] border-[#E5DEC9]"
                          : "bg-[#F7F4EE] text-[#5A626A] border-[#E5DEC9]";
                  return (
                    <div
                      key={`${entry.rank}-${entry.student_name}-${entry.submitted_at}`}
                      className={`rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-3 ${
                        entry.is_current_user
                          ? "border-[#D97736] bg-[#FDF1E8]"
                          : "border-[#E5DEC9] bg-[#F7F4EE]/55"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-7 h-7 rounded-lg border text-xs font-mono font-extrabold inline-flex items-center justify-center shrink-0 ${rankBadgeClass}`}
                        >
                          {isTop3 ? `#${entry.rank}` : entry.rank}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs sm:text-sm font-bold text-[#1F242B] truncate">
                              {entry.student_name}
                            </span>
                            {entry.is_current_user && (
                              <span className="px-2 py-0.5 rounded-full bg-[#D97736] text-white text-[10px] font-bold">
                                You
                              </span>
                            )}
                          </div>
                          {entry.submitted_at && (
                            <p className="text-[11px] text-[#5A626A]">
                              Submitted {new Date(entry.submitted_at).toLocaleDateString()}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 text-right">
                        {entry.correct_count !== null && entry.total_questions > 0 ? (
                          <span className="text-xs font-mono font-bold text-[#1F242B]">
                            {entry.correct_count}/{entry.total_questions}
                          </span>
                        ) : entry.score !== null ? (
                          <span className="text-xs font-mono font-bold text-[#1F242B]">
                            {entry.score}/10
                          </span>
                        ) : null}
                        {entry.accuracy_percent !== null ? (
                          <span className="px-2.5 py-1 rounded-lg bg-[#EEF5F0] border border-[#C5DBCC] text-xs font-mono font-bold text-[#3F7A5E]">
                            {Math.round(entry.accuracy_percent)}%
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 rounded-lg bg-[#EFEAE0] text-[11px] font-semibold text-[#5A626A]">
                            Pending
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Per-Question Answer Review */}
          {parsed.questions.length > 0 && gradedResults ? (
            <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-3.5">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#E5DEC9]">
                <h3 className="text-sm sm:text-base font-bold text-[#1F242B]">
                  Question-by-Question Review ({parsed.questions.length})
                </h3>
                <span className="text-xs text-[#5A626A]">Read-only final submission</span>
              </div>

              <div className="space-y-2.5">
                {gradedResults.items.map((item, idx) => {
                  const isRight = item.isCorrect === true;
                  const isWrong = item.isCorrect === false;
                  return (
                    <div
                      key={item.q.id}
                      className={`rounded-xl border p-4 space-y-2 ${
                        isRight
                          ? "border-[#C5DBCC] bg-[#EEF5F0]/45"
                          : isWrong
                            ? "border-rose-300 bg-rose-50/45"
                            : "border-[#E5DEC9] bg-[#F7F4EE]/60"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs sm:text-sm font-semibold text-[#1F242B] leading-snug">
                          <span className="font-mono text-[#D97736] mr-1.5">Q{idx + 1}.</span>
                          {item.q.prompt}
                        </p>
                        {isRight ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#EEF5F0] border border-[#C5DBCC] text-[11px] font-bold text-[#3F7A5E] shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Correct
                          </span>
                        ) : isWrong ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-100 border border-rose-200 text-[11px] font-bold text-rose-700 shrink-0">
                            <XCircle className="w-3.5 h-3.5" />
                            Incorrect
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full bg-[#EFEAE0] text-[11px] font-bold text-[#5A626A] shrink-0">
                            Submitted
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <div className="rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] px-3 py-2">
                          <span className="block text-[10px] font-bold uppercase text-[#5A626A]">Your Answer</span>
                          <span className={`font-semibold ${isWrong ? "text-rose-700" : "text-[#1F242B]"}`}>
                            {item.studentVal || "(no answer)"}
                          </span>
                        </div>
                        {item.expected && (
                          <div className="rounded-lg bg-[#FFFFFF] border border-[#C5DBCC] px-3 py-2">
                            <span className="block text-[10px] font-bold uppercase text-[#3F7A5E]">
                              Correct Answer
                            </span>
                            <span className="font-semibold text-[#1F242B]">{item.expected}</span>
                          </div>
                        )}
                      </div>

                      {isWrong && item.expected && (
                        <div className="pt-1 flex justify-end">
                          <button
                            type="button"
                            disabled={Boolean(savedMistakeIds[item.q.id]) || savingMistakeId === item.q.id}
                            onClick={() =>
                              handleSaveMistake(item.q.id, item.q.prompt, item.studentVal, item.expected)
                            }
                            className="min-h-[34px] px-3 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] hover:border-[#D97736] text-[11px] font-bold text-[#1F242B] inline-flex items-center gap-1.5 disabled:opacity-60"
                          >
                            <BookMarked className="w-3.5 h-3.5 text-[#D97736]" />
                            <span>{savedMistakeIds[item.q.id] ? "Saved to Mistake Bank ✓" : "Save to Mistake Bank"}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            existingSub?.text_answer && (
              <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-2.5">
                <h3 className="text-sm sm:text-base font-bold text-[#1F242B]">
                  Your Submitted Answers &amp; Proofs
                </h3>
                <div className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 text-sm text-[#1F242B] whitespace-pre-wrap leading-relaxed">
                  {existingSub.text_answer}
                </div>
              </div>
            )
          )}
        </div>
      ) : (
        <>
          {/* LISTENING AUDIO BAR — Always render IELTS One-Shot Lock Player for Listening tasks */}
          {(() => {
            const backendExtractedAudioUrl = parsed.hasExtractedBackendAudio
              ? `/api/v1/assignments/${assignment.id}/audio`
              : null;
            const listeningAudioUrl =
              (isAudioAttachment && assignment.file_url) ||
              parsed.embeddedAudioUrl ||
              backendExtractedAudioUrl ||
              extractedHtmlAudioSrc ||
              null;

            if (listeningAudioUrl) {
              const sourceLabel =
                assignment.file_original_name ||
                htmlImageEntry?.original_name ||
                "IELTS Listening Audio Track";
              return (
                <div>
                  <ListeningExamPlayer
                    assignmentId={assignment.id}
                    audioUrl={listeningAudioUrl}
                    fileName={`${sourceLabel} (IELTS One-Shot Audio)`}
                    isAlreadySubmitted={false}
                  />
                </div>
              );
            }

            if (parsed.skill === "listening") {
              const rawHtmlFallbackUrl = effectiveHtmlUrl
                ? getAuthenticatedImageUrl(effectiveHtmlUrl)
                : assignment.file_url
                  ? getAuthenticatedImageUrl(assignment.file_url)
                  : null;
              return (
                <div className="rounded-2xl border border-[#E5DEC9] bg-[#FDF1E8] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Headphones className="w-5 h-5 text-[#D97736] shrink-0 mt-0.5" />
                    <div className="space-y-0.5 text-xs sm:text-sm">
                      <p className="font-bold text-[#1F242B]">
                        {loadingHtml
                          ? "Loading embedded Listening audio..."
                          : "Listening audio track unavailable"}
                      </p>
                      <p className="text-[#5A626A] text-xs">
                        {loadingHtml
                          ? "Extracting the IELTS audio track from the attached test file."
                          : isHtmlAttachment
                            ? `Could not extract embedded audio (${htmlFetchError || "no <audio> track found in HTML"}). Your structured Answer Sheet is still ready below.`
                            : "No audio file is attached to this Listening task yet. Ask your teacher to attach the audio or re-upload the HTML file."}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isHtmlAttachment && !loadingHtml && (
                      <button
                        type="button"
                        onClick={() => setHtmlRetryTick((n) => n + 1)}
                        className="min-h-[38px] px-3.5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Retry Audio</span>
                      </button>
                    )}
                    {rawHtmlFallbackUrl && !loadingHtml && (
                      <a
                        href={rawHtmlFallbackUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="min-h-[38px] px-3.5 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] hover:border-[#D97736] text-[#1F242B] text-xs font-bold inline-flex items-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5 text-[#D97736]" />
                        <span>Raw HTML Fallback</span>
                      </a>
                    )}
                  </div>
                </div>
              );
            }

            return null;
          })()}

          {/* Mobile Material & Proofs / Answer Sheet Toggle */}
      {hasPassageMaterial && showRightAnswerSheet && (
        <div className="grid grid-cols-2 gap-2 lg:hidden sticky top-2 z-20 bg-[#F7F4EE]/95 py-1">
          <button
            type="button"
            onClick={() => setMobilePane("passage")}
            className={`min-h-[44px] rounded-xl text-xs font-bold border transition ${
              mobilePane === "passage"
                ? "bg-[#D97736] text-white border-[#D97736]"
                : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9]"
            }`}
          >
            Material &amp; Proofs
          </button>
          <button
            type="button"
            onClick={() => setMobilePane("questions")}
            className={`min-h-[44px] rounded-xl text-xs font-bold border transition ${
              mobilePane === "questions"
                ? "bg-[#D97736] text-white border-[#D97736]"
                : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9]"
            }`}
          >
            Answer Sheet {parsed.questions.length > 0 ? `(${parsed.questions.length})` : ""}
          </button>
        </div>
      )}

      {/* MAIN SPLIT-SCREEN WORKSPACE (Left: Material & Proofs | Right: Dedicated Answer Sheet) */}
      <div
        className={`grid grid-cols-1 ${
          hasPassageMaterial && showRightAnswerSheet ? "lg:grid-cols-12" : "lg:grid-cols-1"
        } gap-5 items-start`}
      >
        {/* LEFT PANE: Reading Passage / Attached HTML / PDF / Worksheet Images + Proofs */}
        {hasPassageMaterial && (
          <div
            className={`${
              hasPassageMaterial && showRightAnswerSheet ? "lg:col-span-7" : ""
            } ${
              hasPassageMaterial && showRightAnswerSheet && mobilePane !== "passage"
                ? "hidden lg:block"
                : "block"
            } rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-6 shadow-xs space-y-4 min-w-0`}
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E5DEC9] flex-wrap">
              <span className="text-xs font-bold uppercase tracking-wider text-[#5A626A]">
                {parsed.skill === "reading" ? "Reading Material & Proofs" : "Task Material & Proofs"}
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                {!isSubmitted && (
                  <button
                    type="button"
                    onClick={() => setProofDrawActive((v) => !v)}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 border transition ${
                      proofDrawActive
                        ? "bg-[#D97736] text-white border-[#D97736]"
                        : "bg-[#FDF1E8] text-[#BF6326] border-[#E5DEC9] hover:border-[#D97736]"
                    }`}
                  >
                    <PenTool className="w-3.5 h-3.5" />
                    <span>{proofDrawActive ? "Done Marking" : "Mark Proofs"}</span>
                  </button>
                )}
                {parsed.passage && (
                  <div className="flex items-center gap-1">
                    <Type className="w-3.5 h-3.5 text-[#5A626A] mr-1" />
                    {(["sm", "base", "lg"] as const).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => setFontSize(sz)}
                        className={`min-h-[32px] px-2 rounded-lg text-[11px] font-bold border transition ${
                          fontSize === sz
                            ? "bg-[#D97736] text-white border-[#D97736]"
                            : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9]"
                        }`}
                      >
                        {sz === "sm" ? "A-" : sz === "base" ? "A" : "A+"}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <MaterialProofOverlayCanvas
              ref={proofOverlayRef}
              storageKey={`lms_lr_proof_overlay_${assignment.id}`}
              active={proofDrawActive}
              passageText={parsed.passage || parsed.instructions}
            >

            {parsed.instructions && parsed.instructions !== parsed.passage && (
              <div className="rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] p-3.5 text-xs sm:text-sm text-[#1F242B]">
                {parsed.instructions}
              </div>
            )}

            {parsed.passage && !rawPassageIsHtml && (
              <div className={`text-[#1F242B] whitespace-pre-wrap font-serif sm:font-sans ${proseSizeClass}`}>
                {parsed.passage}
              </div>
            )}

            {/* Attached HTML Reading Material (rendered cleanly without Writing Task 1 box) */}
            {isHtmlAttachment && (
              <div className="space-y-2">
                {loadingHtml ? (
                  <div className="flex items-center justify-center gap-2 py-10 rounded-xl bg-[#F7F4EE] text-xs text-[#5A626A]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
                    <span>Loading reading passage...</span>
                  </div>
                ) : responsiveHtmlDoc ? (
                  <iframe
                    ref={htmlIframeRef}
                    srcDoc={responsiveHtmlDoc}
                    title={assignment.file_original_name || "Reading Passage"}
                    sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
                    className={`w-full ${
                      showRightAnswerSheet
                        ? "h-[65vh] min-h-[420px]"
                        : "h-[78vh] min-h-[540px]"
                    } rounded-xl border border-[#E5DEC9] bg-white`}
                  />
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 p-4 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-xs text-[#5A626A]">
                    <span>
                      {parsed.questions.length > 0
                        ? `Attached HTML worksheet is missing from storage (${htmlFetchError || "HTTP 404"}) — please ask your teacher to re-upload the HTML file. Your structured Answer Sheet (Q1–Q${parsed.questions.length}) is ready.`
                        : `Attached HTML material could not be loaded (${htmlFetchError || "HTTP 404"}). Please ask your teacher to re-upload the HTML file or tap Retry.`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setHtmlRetryTick((n) => n + 1)}
                      className="min-h-[36px] px-3 rounded-lg bg-[#D97736] hover:bg-[#BF6326] text-white font-bold inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Attached PDF Reading Material */}
            {isPdfAttachment && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#5A626A]">
                  <FileText className="w-4 h-4 text-[#D97736]" />
                  <span>{assignment.file_original_name || "Reading PDF"}</span>
                </div>
                {loadingPdf ? (
                  <div className="flex items-center justify-center gap-2 py-10 rounded-xl bg-[#F7F4EE] text-xs text-[#5A626A]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
                    <span>Loading PDF document...</span>
                  </div>
                ) : pdfBlobUrl ? (
                  <iframe
                    src={pdfBlobUrl}
                    title={assignment.file_original_name || "PDF Document"}
                    className="w-full h-[65vh] min-h-[420px] rounded-xl border border-[#E5DEC9] bg-white"
                  />
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 p-4 rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] text-xs text-[#5A626A]">
                    <span>Could not preview PDF document.</span>
                    <button
                      type="button"
                      onClick={() => setPdfRetryTick((n) => n + 1)}
                      className="min-h-[36px] px-3 rounded-lg bg-[#D97736] hover:bg-[#BF6326] text-white font-bold inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Attached Worksheet Images + Direct In-App Draw/Annotate Canvas */}
            {galleryImages.length > 0 && (
              <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-xs font-bold text-[#5A626A] uppercase">
                    Worksheet Images ({galleryImages.length})
                  </p>
                  {!isSubmitted && (
                    <button
                      type="button"
                      onClick={() =>
                        setActiveCanvasIdx((prev) => (prev === null ? 0 : null))
                      }
                      className={`min-h-[36px] px-3 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border transition ${
                        activeCanvasIdx !== null
                          ? "bg-[#D97736] text-white border-[#D97736]"
                          : "bg-[#FDF1E8] text-[#BF6326] border-[#E5DEC9] hover:border-[#D97736]"
                      }`}
                    >
                      <PenTool className="w-3.5 h-3.5" />
                      <span>
                        {activeCanvasIdx !== null ? "Hide Drawing Canvas" : "Draw / Annotate on Worksheet"}
                      </span>
                    </button>
                  )}
                </div>

                {activeCanvasIdx !== null && galleryImages[activeCanvasIdx] ? (
                  <div className="space-y-2">
                    {galleryImages.length > 1 && (
                      <div className="flex flex-wrap gap-1.5">
                        {galleryImages.map((_, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setActiveCanvasIdx(idx)}
                            className={`px-3 py-1 rounded-lg text-xs font-bold border ${
                              activeCanvasIdx === idx
                                ? "bg-[#D97736] text-white border-[#D97736]"
                                : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9]"
                            }`}
                          >
                            Page {idx + 1}
                          </button>
                        ))}
                      </div>
                    )}
                    <InteractiveWorksheetCanvas
                      imageUrl={galleryImages[activeCanvasIdx].url}
                      imageName={galleryImages[activeCanvasIdx].name}
                      onAttachCanvasImage={(file) => {
                        setAnnotatedFiles((prev) => [...prev, file]);
                      }}
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {galleryImages.map((im, idx) => (
                      <div
                        key={idx}
                        onClick={() => {
                          setLightboxIdx(idx);
                          setLightboxOpen(true);
                        }}
                        className="relative group rounded-xl overflow-hidden border border-[#E5DEC9] bg-[#F7F4EE] cursor-pointer aspect-[4/3]"
                      >
                        <AuthenticatedImage
                          url={im.url}
                          alt={im.name || `Page ${idx + 1}`}
                          className="w-full h-full object-contain"
                        />
                        <div className="absolute bottom-2 right-2 px-2.5 py-1 rounded-lg bg-[#1F242B]/75 text-white text-[11px] font-semibold inline-flex items-center gap-1">
                          <ZoomIn className="w-3.5 h-3.5" />
                          Zoom
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {parsed.externalLink && (
              <a
                href={parsed.externalLink}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[#D97736] hover:underline"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open Attached Resource Link
              </a>
            )}
            </MaterialProofOverlayCanvas>

            {/* Proofs & Evidence Notes Pad (always visible; required for embedded HTML tests so teacher sees why each answer was chosen) */}
            {!isSubmitted && (
              <div className="pt-3 border-t border-[#E5DEC9] space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label
                    htmlFor="lr-proofs-notes"
                    className="text-xs sm:text-sm font-bold text-[#1F242B] inline-flex items-center gap-1.5"
                  >
                    <StickyNote className="w-4 h-4 text-[#D97736]" />
                    <span>
                      Proofs &amp; Evidence Notes{" "}
                      {isHtmlAttachment ? (
                        <span className="text-[#D97736]">(Required)</span>
                      ) : (
                        <span className="text-[#5A626A] font-semibold">(Optional)</span>
                      )}
                    </span>
                  </label>
                  {proofNotes.trim() && (
                    <button
                      type="button"
                      onClick={() => setProofNotes("")}
                      className="text-[11px] font-semibold text-[#5A626A] hover:text-[#1F242B]"
                    >
                      Clear Proofs
                    </button>
                  )}
                </div>
                {isHtmlAttachment && (
                  <p className="text-xs text-[#5A626A]">
                    Explain why you chose each answer in the test above (keywords, line numbers, paraphrases, or audio cues). Both your test answers and your proofs will be sent to your teacher.
                  </p>
                )}
                <textarea
                  id="lr-proofs-notes"
                  ref={proofNotesRef}
                  rows={isHtmlAttachment ? 4 : 3}
                  value={proofNotes}
                  onChange={(e) => setProofNotes(e.target.value)}
                  placeholder={
                    isHtmlAttachment
                      ? "Explain why you chose each answer (e.g. 'Q1: Para B, line 4 — rising costs; Q2: speaker corrected Tuesday to Thursday')..."
                      : "Write line numbers, keyword proofs, or paraphrases here (e.g. 'Q1: Para B, line 4 — rising costs') while keeping your final answers in the Answer Sheet..."
                  }
                  className="w-full p-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs sm:text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
                />
              </div>
            )}

            {/* Compact Completion Bar for Full-Width Embedded HTML Tests (when right Answer Sheet is hidden) */}
            {isHtmlAttachment && !showRightAnswerSheet && (
              <div className="pt-3 border-t border-[#E5DEC9] flex flex-wrap items-center justify-between gap-3">
                {!isSubmitted ? (
                  <>
                    <p className="text-xs text-[#5A626A]">
                      Complete your answers inside the test above and write your Proofs &amp; Evidence Notes, then submit to your teacher.
                    </p>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleSubmit}
                      className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-sm font-bold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-60 transition"
                    >
                      {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                      <span>{submitting ? "Submitting..." : "Submit Test & Proofs"}</span>
                    </button>
                  </>
                ) : (
                  <div className="w-full rounded-2xl bg-[#EEF5F0] border border-[#C5DBCC] p-4 flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs sm:text-sm font-bold text-[#3F7A5E]">
                      Submitted successfully!
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {assignment.has_explanation_video && (
                        <button
                          type="button"
                          onClick={() =>
                            document
                              .getElementById("lr-explanation-video")
                              ?.scrollIntoView({ behavior: "smooth", block: "center" })
                          }
                          className="min-h-[40px] px-3.5 rounded-xl bg-[#FFFFFF] border border-[#C5DBCC] text-xs font-bold text-[#3F7A5E] inline-flex items-center gap-1.5 hover:bg-[#F7F4EE]"
                        >
                          <PlayCircle className="w-4 h-4" />
                          <span>Watch Explanation Video</span>
                        </button>
                      )}
                      {nextTask ? (
                        <Link
                          to={`/student/listening-reading/${nextTask.id}`}
                          className="min-h-[40px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5"
                        >
                          <span>
                            Next: {nextTask.title.slice(0, 26)}
                            {nextTask.title.length > 26 ? "…" : ""}
                          </span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </Link>
                      ) : (
                        <Link
                          to="/student/results"
                          className="min-h-[40px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5"
                        >
                          <span>My Results</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </Link>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* RIGHT PANE: Dedicated Separate Answer Sheet (hidden by default for embedded HTML tests) */}
        {showRightAnswerSheet && (
        <div
          className={`${
            hasPassageMaterial ? "lg:col-span-5 lg:sticky lg:top-4" : ""
          } ${hasPassageMaterial && mobilePane !== "questions" ? "hidden lg:block" : "block"} rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-6 shadow-xs space-y-4 min-w-0`}
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E5DEC9]">
            <h2 className="text-sm sm:text-base font-bold text-[#1F242B]">
              {parsed.questions.length > 0
                ? `Answer Sheet (${parsed.questions.length} Questions)`
                : "Answer Sheet"}
            </h2>
            {!isSubmitted && (
              <button
                type="button"
                onClick={() => {
                  setAnswersMap({});
                  setFreeResponse("");
                }}
                className="text-[11px] font-semibold text-[#5A626A] hover:text-[#1F242B] inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                Clear
              </button>
            )}
          </div>

          {annotatedFiles.length > 0 && !isSubmitted && (
            <div className="rounded-xl bg-[#EEF5F0] border border-[#C5DBCC] px-3.5 py-2.5 text-xs font-semibold text-[#3F7A5E] flex items-center justify-between gap-2">
              <span>{annotatedFiles.length} annotated worksheet sheet(s) ready to submit</span>
              <button
                type="button"
                onClick={() => setAnnotatedFiles([])}
                className="underline text-[#1F242B]"
              >
                Clear
              </button>
            </div>
          )}

          {/* Auto-Graded Summary Banner after Submission */}
          {isSubmitted && gradedResults && gradedResults.totalWithKey > 0 && (
            <div className="rounded-xl border border-[#C5DBCC] bg-[#EEF5F0] p-4 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase text-[#3F7A5E]">Auto-Check Result</p>
                <p className="text-lg font-bold text-[#1F242B]">
                  {gradedResults.correctCount} / {gradedResults.totalWithKey} correct
                </p>
              </div>
              <span className="px-3 py-1 rounded-full bg-[#FFFFFF] border border-[#C5DBCC] text-xs font-bold text-[#3F7A5E]">
                {Math.round((gradedResults.correctCount / gradedResults.totalWithKey) * 100)}%
              </span>
            </div>
          )}

          {/* Live Answered Progress & Question Navigator Pills */}
          {parsed.questions.length > 0 && (
            <div className="space-y-2.5">
              {(() => {
                const answeredCount = parsed.questions.filter((q) => Boolean((answersMap[q.id] || "").trim())).length;
                const pct = Math.round((answeredCount / parsed.questions.length) * 100);
                return !isSubmitted ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-[#5A626A]">
                      <span>Progress: {answeredCount} / {parsed.questions.length} answered</span>
                      <span className="font-mono text-[#1F242B]">{pct}%</span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-[#EFEAE0] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#3F7A5E] transition-all duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                ) : null;
              })()}

              <div className="flex flex-wrap gap-1.5">
                {parsed.questions.map((q, idx) => {
                  const gradedItem = gradedResults?.items[idx];
                  const isFilled = Boolean((answersMap[q.id] || "").trim());
                  const pillClass = isSubmitted
                    ? gradedItem?.isCorrect === true
                      ? "bg-[#3F7A5E] text-white border-[#3F7A5E]"
                      : gradedItem?.isCorrect === false
                        ? "bg-rose-600 text-white border-rose-600"
                        : "bg-[#EFEAE0] text-[#1F242B] border-[#E5DEC9]"
                    : isFilled
                      ? "bg-[#3F7A5E] text-white border-[#3F7A5E]"
                      : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:border-[#D97736]";
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        document.getElementById(`lr-q-${idx + 1}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
                      }}
                      className={`min-w-[34px] h-[34px] px-2 rounded-lg text-xs font-mono font-bold border transition ${pillClass}`}
                      title={`Jump to Question ${idx + 1}`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Structured Questions List */}
          {parsed.questions.length > 0 ? (
            <div className="space-y-3">
              {parsed.questions.map((q, idx) => {
                const gradedItem = gradedResults?.items[idx];
                const isWrong = gradedItem?.isCorrect === false;
                const isRight = gradedItem?.isCorrect === true;

                return (
                  <div
                    key={q.id}
                    id={`lr-q-${idx + 1}`}
                    className={`rounded-xl border p-3.5 space-y-2 ${
                      isRight
                        ? "border-[#C5DBCC] bg-[#EEF5F0]/50"
                        : isWrong
                          ? "border-rose-300 bg-rose-50/50"
                          : "border-[#E5DEC9] bg-[#F7F4EE]/60"
                    }`}
                  >
                    <p className="text-xs sm:text-sm font-semibold text-[#1F242B] leading-snug">
                      <span className="font-mono text-[#D97736] mr-1.5">Q{idx + 1}.</span>
                      {q.prompt}
                    </p>
                    <input
                      type="text"
                      disabled={isSubmitted}
                      value={isSubmitted && gradedItem ? gradedItem.studentVal : answersMap[q.id] || ""}
                      onChange={(e) =>
                        setAnswersMap((prev) => ({ ...prev, [q.id]: e.target.value }))
                      }
                      placeholder="Type your answer..."
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736] disabled:bg-[#F7F4EE]"
                    />

                    {isSubmitted && isRight && (
                      <p className="text-xs font-bold text-[#3F7A5E] inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Correct!
                      </p>
                    )}

                    {isSubmitted && isWrong && gradedItem?.expected && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <p className="text-xs font-bold text-rose-700 inline-flex items-center gap-1">
                          <XCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>Correct answer: {gradedItem.expected}</span>
                        </p>
                        <button
                          type="button"
                          disabled={Boolean(savedMistakeIds[q.id]) || savingMistakeId === q.id}
                          onClick={() =>
                            handleSaveMistake(q.id, q.prompt, gradedItem.studentVal, gradedItem.expected)
                          }
                          className="min-h-[34px] px-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] hover:border-[#D97736] text-[11px] font-bold text-[#1F242B] inline-flex items-center gap-1 disabled:opacity-60"
                        >
                          <BookMarked className="w-3.5 h-3.5 text-[#D97736]" />
                          <span>{savedMistakeIds[q.id] ? "Saved ✓" : "Save to Mistake Bank"}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              <label className="text-xs font-semibold text-[#5A626A] block">
                Enter your numbered answers below (e.g., 1. True, 2. False, 3. ...):
              </label>
              <textarea
                rows={10}
                disabled={isSubmitted}
                value={isSubmitted && existingSub?.text_answer ? existingSub.text_answer : freeResponse}
                onChange={(e) => setFreeResponse(e.target.value)}
                placeholder={"1. ...\n2. ...\n3. ..."}
                className="w-full p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736] leading-relaxed disabled:bg-[#F7F4EE]"
              />
            </div>
          )}

          {!isSubmitted ? (
            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className="w-full min-h-[48px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-sm font-bold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-60 transition"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span>{submitting ? "Submitting..." : "Submit Answers"}</span>
            </button>
          ) : (
            <div className="rounded-2xl bg-[#EEF5F0] border border-[#C5DBCC] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs sm:text-sm font-bold text-[#3F7A5E]">
                  Submitted successfully! Next steps:
                </span>
                {gradedResults && gradedResults.items.some((i) => i.isCorrect === false && i.expected && !savedMistakeIds[i.q.id]) && (
                  <button
                    type="button"
                    disabled={savingAllMistakes}
                    onClick={handleSaveAllMissed}
                    className="min-h-[36px] px-3 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] hover:border-[#D97736] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    <BookMarked className="w-3.5 h-3.5 text-[#D97736]" />
                    <span>{savingAllMistakes ? "Saving..." : "Save All Missed to Mistake Bank"}</span>
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {assignment.has_explanation_video && (
                  <button
                    type="button"
                    onClick={() =>
                      document.getElementById("lr-explanation-video")?.scrollIntoView({ behavior: "smooth", block: "center" })
                    }
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#FFFFFF] border border-[#C5DBCC] text-xs font-bold text-[#3F7A5E] inline-flex items-center gap-1.5 hover:bg-[#F7F4EE]"
                  >
                    <PlayCircle className="w-4 h-4" />
                    <span>Watch Explanation Video</span>
                  </button>
                )}
                <Link
                  to="/student/mistakes"
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5 hover:border-[#D97736]"
                >
                  <BookMarked className="w-3.5 h-3.5 text-[#D97736]" />
                  <span>Mistake Bank</span>
                </Link>
                {nextTask ? (
                  <Link
                    to={`/student/listening-reading/${nextTask.id}`}
                    className="min-h-[40px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <span>Next: {nextTask.title.slice(0, 26)}{nextTask.title.length > 26 ? "…" : ""}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                ) : (
                  <Link
                    to="/student/results"
                    className="min-h-[40px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <span>My Results</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                )}
              </div>
            </div>
          )}
        </div>
        )}
      </div>
        </>
      )}

      {/* Post-Submission Explanation Video */}
      {assignment.has_explanation_video && (
        <div id="lr-explanation-video">
          <ExplanationVideoCard
            assignmentId={assignment.id}
            videoName={assignment.explanation_video_name}
            videoUrl={assignment.explanation_video_url}
            unlocked={Boolean(isSubmitted || assignment.explanation_video_unlocked)}
          />
        </div>
      )}

      {galleryImages.length > 0 && (
        <ImageLightbox
          isOpen={lightboxOpen}
          images={galleryImages}
          initialIndex={lightboxIdx}
          onClose={() => setLightboxOpen(false)}
        />
      )}
    </div>
  );
}
