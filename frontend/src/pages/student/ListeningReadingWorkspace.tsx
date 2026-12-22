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
  Trophy,
  Users,
  Moon,
  Sun,
  ChevronLeft,
  ChevronRight,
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
  question_type?: string;
  options?: string[];
  part?: string;
}

function stripBoilerplateText(text: string): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const rawLine of lines) {
    const t = rawLine.trim();
    const low = t.toLowerCase();
    if (
      /^(listen carefully and complete all parts|listen carefully and answer|read the passage carefully and answer|complete the (notes|table|form|sentences) below\.?\s*write (one|no more than))/i.test(
        low
      ) &&
      seen.has(low)
    ) {
      continue;
    }
    if (t) seen.add(low);
    cleaned.push(rawLine);
  }
  return cleaned.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function detectQuestionWidget(q: StructuredQuestion): {
  kind: "tfng" | "ynng" | "mcq" | "blank" | "text";
  options: string[];
} {
  const qt = (q.question_type || "").toLowerCase();
  const promptLower = (q.prompt || "").toLowerCase();
  const ansLower = (q.answer || "").trim().toLowerCase();

  if (
    qt.includes("tfng") ||
    qt.includes("true_false") ||
    /true\s*\/\s*false\s*\/\s*not\s*given/i.test(promptLower) ||
    ["true", "false", "not given"].includes(ansLower)
  ) {
    return { kind: "tfng", options: ["TRUE", "FALSE", "NOT GIVEN"] };
  }
  if (
    qt.includes("ynng") ||
    qt.includes("yes_no") ||
    /yes\s*\/\s*no\s*\/\s*not\s*given/i.test(promptLower) ||
    ["yes", "no", "not given"].includes(ansLower)
  ) {
    return { kind: "ynng", options: ["YES", "NO", "NOT GIVEN"] };
  }
  if (Array.isArray(q.options) && q.options.length >= 2) {
    return { kind: "mcq", options: q.options };
  }
  if (/_{2,}|\.{3,}|\[\s*\]/.test(q.prompt || "")) {
    return { kind: "blank", options: [] };
  }
  return { kind: "text", options: [] };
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
              question_type: q.question_type ? String(q.question_type) : undefined,
              options: Array.isArray(q.options)
                ? q.options.map((o: any) => String(o).trim()).filter(Boolean)
                : undefined,
              part: q.part ? String(q.part).trim() : undefined,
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

  // Avoid displaying a redundant title echo or repeated boilerplate headers
  const cleanTitle = (a.title || "").trim().toLowerCase();
  passage = stripBoilerplateText(passage);
  instructions = stripBoilerplateText(instructions);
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

  // Mobile pane toggle for Reading ("passage" | "questions") + IELTS Night mode + Part navigation
  const [mobilePane, setMobilePane] = useState<"passage" | "questions">("passage");
  const [fontSize, setFontSize] = useState<"sm" | "base" | "lg">("base");
  const [nightMode, setNightMode] = useState(false);
  const [activePartIdx, setActivePartIdx] = useState(0);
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

  // Group structured questions into IELTS Parts (PART 1..4) BEFORE early returns
  const examParts = useMemo(() => {
    const qs = parsed?.questions || [];
    if (qs.length === 0) return [] as Array<{ label: string; items: Array<{ q: StructuredQuestion; globalIndex: number }> }>;

    const hasExplicitParts = qs.some((q) => Boolean(q.part));
    if (hasExplicitParts) {
      const grouped = new Map<string, Array<{ q: StructuredQuestion; globalIndex: number }>>();
      qs.forEach((q, idx) => {
        const key = q.part || "PART 1";
        const arr = grouped.get(key) || [];
        arr.push({ q, globalIndex: idx });
        grouped.set(key, arr);
      });
      return Array.from(grouped.entries()).map(([label, items]) => ({ label, items }));
    }

    const chunkSize = parsed?.skill === "listening" ? 10 : qs.length > 26 ? 14 : qs.length > 13 ? 13 : qs.length;
    const parts: Array<{ label: string; items: Array<{ q: StructuredQuestion; globalIndex: number }> }> = [];
    for (let start = 0; start < qs.length; start += chunkSize) {
      const partNum = parts.length + 1;
      parts.push({
        label: `PART ${partNum}`,
        items: qs.slice(start, start + chunkSize).map((q, offset) => ({ q, globalIndex: start + offset })),
      });
    }
    return parts;
  }, [parsed?.questions, parsed?.skill]);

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

  const hasStructuredPaper = parsed.questions.length > 0;
  // For Reading: always show split-screen passage on the left when passage/HTML/PDF/images exist.
  // For Listening: when structured questions exist and there are no worksheet images/PDF, render a clean
  // full-width IELTS Listening paper without dumping boilerplate text into a redundant left column.
  const hasPassageMaterial = Boolean(
    parsed.skill === "reading"
      ? parsed.passage ||
          parsed.instructions ||
          (isHtmlAttachment && Boolean(responsiveHtmlDoc)) ||
          isPdfAttachment ||
          galleryImages.length > 0
      : !hasStructuredPaper &&
          (Boolean(responsiveHtmlDoc) || isPdfAttachment || galleryImages.length > 0 || parsed.passage)
  );

  // Always render the structured Answer Sheet whenever:
  // 1. Structured questions exist, OR
  // 2. It is not an HTML attachment, OR
  // 3. The HTML attachment failed to load / returned 404.
  const showRightAnswerSheet =
    hasStructuredPaper || !isHtmlAttachment || (!loadingHtml && !responsiveHtmlDoc);

  // Warm Light vs High-Contrast Night Mode tokens
  const surfaceCard = nightMode
    ? "bg-[#18202A] border-[#293240] text-[#E6EDF3]"
    : "bg-[#FFFFFF] border-[#E5DEC9] text-[#1F242B]";
  const surfaceSubtle = nightMode
    ? "bg-[#111720] border-[#293240] text-[#E6EDF3]"
    : "bg-[#F7F4EE] border-[#E5DEC9] text-[#1F242B]";
  const textMutedCls = nightMode ? "text-[#9AA5B4]" : "text-[#5A626A]";
  const safePartIdx = examParts.length > 0 ? Math.min(activePartIdx, examParts.length - 1) : 0;
  const currentPart = examParts[safePartIdx] || null;

  return (
    <div
      className={`${
        hasPassageMaterial && showRightAnswerSheet ? "max-w-7xl" : "max-w-5xl"
      } mx-auto space-y-4 pb-12 ${nightMode ? "text-[#E6EDF3]" : ""}`}
    >
      {/* Top Sticky Bar — Compact IELTS Exam Header */}
      <div className={`rounded-2xl border p-3.5 sm:p-4 shadow-xs flex flex-wrap items-center justify-between gap-3 ${surfaceCard}`}>
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate("/student/listening-reading")}
            className={`min-h-[38px] min-w-[38px] rounded-xl border flex items-center justify-center shrink-0 transition ${surfaceSubtle}`}
            title="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#D97736] text-white uppercase">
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
            <h1 className="text-sm sm:text-lg font-bold truncate mt-0.5">
              {assignment.title}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
          {!isSubmitted && (
            <>
              {/* Font Scale A- / A / A+ */}
              <div className={`inline-flex items-center rounded-xl border overflow-hidden ${surfaceSubtle}`}>
                {(["sm", "base", "lg"] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setFontSize(sz)}
                    className={`min-h-[34px] px-2.5 text-xs font-bold transition ${
                      fontSize === sz
                        ? "bg-[#D97736] text-white"
                        : "hover:bg-[#D97736]/10"
                    }`}
                    title={`Text size ${sz}`}
                  >
                    {sz === "sm" ? "A-" : sz === "base" ? "A" : "A+"}
                  </button>
                ))}
              </div>

              {/* Night Mode Toggle */}
              <button
                type="button"
                onClick={() => setNightMode((v) => !v)}
                className={`min-h-[34px] px-2.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition ${surfaceSubtle}`}
                title="Toggle Night Mode"
              >
                {nightMode ? (
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <Moon className="w-3.5 h-3.5 text-[#5A626A]" />
                )}
                <span className="hidden sm:inline">{nightMode ? "Light" : "Night"}</span>
              </button>

              {/* Timer */}
              <div
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-mono font-bold ${
                  isTimedExam
                    ? "bg-[#FDF1E8] border-[#D97736]/40 text-[#BF6326]"
                    : surfaceSubtle
                }`}
                title={isTimedExam ? "Locked Exam Timer" : "Practice Elapsed Time"}
              >
                <Clock className="w-3.5 h-3.5 text-[#D97736]" />
                <span>{formatTimer(timerSeconds)}</span>
              </div>
            </>
          )}

          {lastSavedAt && !isSubmitted && (
            <span className={`text-[11px] hidden md:inline ${textMutedCls}`}>
              Saved {lastSavedAt}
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
            const backendExtractedAudioUrl =
              parsed.hasExtractedBackendAudio ||
              (parsed.skill === "listening" && isHtmlAttachment && !extractedHtmlAudioSrc && !loadingHtml)
                ? `/api/v1/assignments/${assignment.id}/audio`
                : null;
            const listeningAudioUrl =
              (isAudioAttachment && assignment.file_url) ||
              parsed.embeddedAudioUrl ||
              extractedHtmlAudioSrc ||
              backendExtractedAudioUrl ||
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
              return (
                <div className={`rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3 ${surfaceCard}`}>
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Headphones className="w-5 h-5 text-[#D97736] shrink-0 mt-0.5" />
                    <div className="space-y-0.5 text-xs sm:text-sm">
                      <p className="font-bold">
                        {loadingHtml
                          ? "Loading embedded Listening audio..."
                          : "Listening audio track unavailable"}
                      </p>
                      <p className={`text-xs ${textMutedCls}`}>
                        {loadingHtml
                          ? "Extracting the IELTS audio track from the attached test file."
                          : "No playable audio track was found for this task yet. Ask your teacher to re-upload the Listening file."}
                      </p>
                    </div>
                  </div>
                  {isHtmlAttachment && !loadingHtml && (
                    <button
                      type="button"
                      onClick={() => setHtmlRetryTick((n) => n + 1)}
                      className="min-h-[36px] px-3.5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Retry Audio</span>
                    </button>
                  )}
                </div>
              );
            }

            return null;
          })()}

          {/* Mobile Passage / Questions Toggle (Split-Screen Reading on mobile) */}
      {hasPassageMaterial && showRightAnswerSheet && (
        <div className="grid grid-cols-2 gap-2 lg:hidden sticky top-2 z-20 py-1">
          <button
            type="button"
            onClick={() => setMobilePane("passage")}
            className={`min-h-[42px] rounded-xl text-xs font-bold border transition ${
              mobilePane === "passage"
                ? "bg-[#D97736] text-white border-[#D97736]"
                : surfaceCard
            }`}
          >
            Reading Passage
          </button>
          <button
            type="button"
            onClick={() => setMobilePane("questions")}
            className={`min-h-[42px] rounded-xl text-xs font-bold border transition ${
              mobilePane === "questions"
                ? "bg-[#D97736] text-white border-[#D97736]"
                : surfaceCard
            }`}
          >
            Questions {parsed.questions.length > 0 ? `(${parsed.questions.length})` : ""}
          </button>
        </div>
      )}

      {/* MAIN WORKSPACE: Native Split-Screen for Reading | Full-Width IELTS Paper for Listening */}
      <div
        className={`grid grid-cols-1 ${
          hasPassageMaterial && showRightAnswerSheet ? "lg:grid-cols-12" : "lg:grid-cols-1"
        } gap-4 items-start`}
      >
        {/* LEFT PANE: Scrollable Reading Passage (with A-/A+ & Night Mode) */}
        {hasPassageMaterial && (
          <div
            className={`${
              hasPassageMaterial && showRightAnswerSheet
                ? "lg:col-span-6 lg:max-h-[72vh] lg:overflow-y-auto"
                : ""
            } ${
              hasPassageMaterial && showRightAnswerSheet && mobilePane !== "passage"
                ? "hidden lg:block"
                : "block"
            } rounded-2xl border p-4 sm:p-6 shadow-xs space-y-4 min-w-0 ${surfaceCard}`}
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-inherit flex-wrap">
              <span className={`text-xs font-bold uppercase tracking-wider ${textMutedCls}`}>
                {parsed.skill === "reading" ? "Reading Passage" : "Exam Material"}
              </span>
              {!isSubmitted && (
                <button
                  type="button"
                  onClick={() => setProofDrawActive((v) => !v)}
                  className={`min-h-[32px] px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 border transition ${
                    proofDrawActive
                      ? "bg-[#D97736] text-white border-[#D97736]"
                      : surfaceSubtle
                  }`}
                >
                  <PenTool className="w-3.5 h-3.5" />
                  <span>{proofDrawActive ? "Done Highlighting" : "Highlight"}</span>
                </button>
              )}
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
              <div className={`space-y-3.5 font-serif sm:font-sans ${proseSizeClass}`}>
                {parsed.passage
                  .split(/\n{2,}/)
                  .map((p) => p.trim())
                  .filter(Boolean)
                  .map((para, pIdx) => (
                    <p key={pIdx} className="leading-relaxed whitespace-pre-wrap">
                      {para}
                    </p>
                  ))}
              </div>
            )}

            {/* Attached HTML Material (only show iframe when loaded; never show noisy 404 boxes when structured paper exists) */}
            {isHtmlAttachment && (loadingHtml || responsiveHtmlDoc || !hasStructuredPaper) && (
              <div className="space-y-2">
                {loadingHtml ? (
                  <div className={`flex items-center justify-center gap-2 py-10 rounded-xl text-xs ${surfaceSubtle}`}>
                    <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
                    <span>Loading exam material...</span>
                  </div>
                ) : responsiveHtmlDoc ? (
                  <iframe
                    ref={htmlIframeRef}
                    srcDoc={responsiveHtmlDoc}
                    title={assignment.file_original_name || "Exam Material"}
                    sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
                    className={`w-full ${
                      showRightAnswerSheet
                        ? "h-[64vh] min-h-[420px]"
                        : "h-[76vh] min-h-[540px]"
                    } rounded-xl border border-inherit bg-white`}
                  />
                ) : (
                  <div className={`flex flex-wrap items-center justify-between gap-2 p-4 rounded-xl border text-xs ${surfaceSubtle}`}>
                    <span>Could not load attached HTML material. Tap Retry or ask your teacher to re-upload.</span>
                    <button
                      type="button"
                      onClick={() => setHtmlRetryTick((n) => n + 1)}
                      className="min-h-[34px] px-3 rounded-lg bg-[#D97736] hover:bg-[#BF6326] text-white font-bold inline-flex items-center gap-1.5"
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

            </MaterialProofOverlayCanvas>

            {/* Compact Completion Bar for Full-Width Embedded HTML Tests (when right Answer Sheet is hidden) */}
            {isHtmlAttachment && !showRightAnswerSheet && !isSubmitted && (
              <div className="pt-3 border-t border-inherit flex flex-wrap items-center justify-between gap-3">
                <p className={`text-xs ${textMutedCls}`}>
                  Complete your answers inside the test above, then click Submit test.
                </p>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleSubmit}
                  className="min-h-[42px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-sm font-bold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-60 transition"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  <span>{submitting ? "Submitting..." : "Submit test"}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* RIGHT / MAIN PANE: Native IELTS Questions (Split-Screen Reading | Full-Width Listening Paper) */}
        {showRightAnswerSheet && (
        <div
          className={`${
            hasPassageMaterial
              ? "lg:col-span-6 lg:max-h-[72vh] lg:overflow-y-auto"
              : "max-w-4xl mx-auto w-full"
          } ${hasPassageMaterial && mobilePane !== "questions" ? "hidden lg:block" : "block"} rounded-2xl border p-4 sm:p-6 shadow-xs space-y-4 min-w-0 ${surfaceCard}`}
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-inherit flex-wrap">
            <div className="flex items-center gap-2">
              <h2 className="text-sm sm:text-base font-bold">
                {currentPart && examParts.length > 1
                  ? `${currentPart.label} · Questions ${currentPart.items[0].globalIndex + 1}–${
                      currentPart.items[currentPart.items.length - 1].globalIndex + 1
                    }`
                  : parsed.questions.length > 0
                    ? `Questions (1–${parsed.questions.length})`
                    : "Answer Sheet"}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => {
                setAnswersMap({});
                setFreeResponse("");
              }}
              className={`text-[11px] font-semibold inline-flex items-center gap-1 hover:text-[#D97736] ${textMutedCls}`}
            >
              <RotateCcw className="w-3 h-3" />
              Clear
            </button>
          </div>

          {parsed.skill === "listening" && !hasPassageMaterial && parsed.instructions && (
            <div className={`rounded-xl border p-3.5 text-xs sm:text-sm leading-relaxed ${surfaceSubtle}`}>
              {parsed.instructions}
            </div>
          )}

          {annotatedFiles.length > 0 && (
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

          {/* Structured IELTS Questions List (Active Part) */}
          {parsed.questions.length > 0 && currentPart ? (
            <div className="space-y-3">
              {currentPart.items.map(({ q, globalIndex }) => {
                const qNum = globalIndex + 1;
                const widget = detectQuestionWidget(q);
                const val = answersMap[q.id] || "";
                const inputCls = nightMode
                  ? "border-[#293240] bg-[#0F141B] text-[#E6EDF3] focus:ring-[#D97736]"
                  : "border-[#E5DEC9] bg-[#FFFFFF] text-[#1F242B] focus:ring-[#D97736]";

                return (
                  <div
                    key={q.id}
                    id={`lr-q-${qNum}`}
                    className={`rounded-xl border p-3.5 sm:p-4 space-y-2.5 ${surfaceSubtle}`}
                  >
                    {widget.kind === "blank" ? (
                      <div className={`leading-relaxed font-medium flex flex-wrap items-center gap-1.5 ${proseSizeClass}`}>
                        <span className="inline-flex items-center justify-center min-w-[26px] h-[24px] px-1.5 rounded-md bg-[#D97736]/15 text-[#D97736] font-mono text-xs font-extrabold mr-1">
                          {qNum}
                        </span>
                        {q.prompt.split(/(_{2,}|\.{3,}|\[\s*\])/).map((seg, sIdx) =>
                          /^(_{2,}|\.{3,}|\[\s*\])$/.test(seg) ? (
                            <input
                              key={sIdx}
                              type="text"
                              value={val}
                              onChange={(e) =>
                                setAnswersMap((prev) => ({ ...prev, [q.id]: e.target.value }))
                              }
                              placeholder={`Answer ${qNum}`}
                              aria-label={`Question ${qNum}`}
                              className={`inline-block min-w-[140px] sm:min-w-[175px] max-w-full min-h-[38px] px-3 rounded-lg border text-sm font-semibold focus:outline-none focus:ring-2 ${inputCls}`}
                            />
                          ) : (
                            <span key={sIdx}>{seg}</span>
                          )
                        )}
                      </div>
                    ) : (
                      <>
                        <p className={`font-semibold leading-snug ${proseSizeClass}`}>
                          <span className="inline-flex items-center justify-center min-w-[26px] h-[24px] px-1.5 rounded-md bg-[#D97736]/15 text-[#D97736] font-mono text-xs font-extrabold mr-2">
                            {qNum}
                          </span>
                          {q.prompt}
                        </p>

                        {widget.kind === "tfng" || widget.kind === "ynng" || widget.kind === "mcq" ? (
                          <div className="flex flex-wrap gap-2 pt-0.5">
                            {widget.options.map((opt) => {
                              const selected = val.trim().toLowerCase() === opt.trim().toLowerCase();
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  onClick={() =>
                                    setAnswersMap((prev) => ({ ...prev, [q.id]: opt }))
                                  }
                                  className={`min-h-[38px] px-3.5 rounded-xl border text-xs font-bold transition ${
                                    selected
                                      ? "bg-[#D97736] text-white border-[#D97736] shadow-xs"
                                      : `${surfaceCard} hover:border-[#D97736]`
                                  }`}
                                >
                                  {opt}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <input
                            type="text"
                            value={val}
                            onChange={(e) =>
                              setAnswersMap((prev) => ({ ...prev, [q.id]: e.target.value }))
                            }
                            placeholder={`Type answer for Q${qNum}...`}
                            className={`w-full min-h-[42px] px-3.5 rounded-xl border text-sm focus:outline-none focus:ring-2 ${inputCls}`}
                          />
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              <label className={`text-xs font-semibold block ${textMutedCls}`}>
                Enter your numbered answers below (e.g., 1. True, 2. False, 3. ...):
              </label>
              <textarea
                rows={10}
                value={freeResponse}
                onChange={(e) => setFreeResponse(e.target.value)}
                placeholder={"1. ...\n2. ...\n3. ..."}
                className={`w-full p-3.5 rounded-xl border text-sm focus:outline-none focus:ring-2 leading-relaxed ${
                  nightMode
                    ? "border-[#293240] bg-[#0F141B] text-[#E6EDF3] focus:ring-[#D97736]"
                    : "border-[#E5DEC9] bg-[#FFFFFF] text-[#1F242B] focus:ring-[#D97736]"
                }`}
              />
            </div>
          )}
        </div>
        )}
      </div>

      {/* BOTTOM IELTS PART & QUESTION NAVIGATOR STRIP + SUBMIT TEST */}
      {showRightAnswerSheet && (
        <div className={`rounded-2xl border p-3.5 sm:p-4 shadow-sm space-y-3 ${surfaceCard}`}>
          {examParts.length > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-inherit">
              <button
                type="button"
                disabled={safePartIdx <= 0}
                onClick={() => setActivePartIdx((i) => Math.max(0, i - 1))}
                className={`min-h-[36px] px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-1 disabled:opacity-40 transition ${surfaceSubtle}`}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Previous Part</span>
              </button>

              <div className="flex flex-wrap items-center gap-1.5">
                {examParts.map((part, pIdx) => {
                  const answeredInPart = part.items.filter((it) =>
                    Boolean((answersMap[it.q.id] || "").trim())
                  ).length;
                  return (
                    <button
                      key={part.label}
                      type="button"
                      onClick={() => setActivePartIdx(pIdx)}
                      className={`min-h-[34px] px-3 rounded-xl border text-xs font-bold transition ${
                        safePartIdx === pIdx
                          ? "bg-[#D97736] text-white border-[#D97736]"
                          : `${surfaceSubtle} hover:border-[#D97736]`
                      }`}
                    >
                      {part.label} ({answeredInPart}/{part.items.length})
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={safePartIdx >= examParts.length - 1}
                onClick={() => setActivePartIdx((i) => Math.min(examParts.length - 1, i + 1))}
                className={`min-h-[36px] px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-1 disabled:opacity-40 transition ${surfaceSubtle}`}
              >
                <span>Next Part</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Numbered Question Strip (1..N) */}
            {parsed.questions.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
                {parsed.questions.map((q, idx) => {
                  const isFilled = Boolean((answersMap[q.id] || "").trim());
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        const targetPartIdx = examParts.findIndex((p) =>
                          p.items.some((it) => it.globalIndex === idx)
                        );
                        if (targetPartIdx >= 0 && targetPartIdx !== safePartIdx) {
                          setActivePartIdx(targetPartIdx);
                        }
                        window.setTimeout(() => {
                          document
                            .getElementById(`lr-q-${idx + 1}`)
                            ?.scrollIntoView({ behavior: "smooth", block: "center" });
                        }, 40);
                      }}
                      className={`min-w-[32px] h-[32px] px-1.5 rounded-lg text-xs font-mono font-bold border transition ${
                        isFilled
                          ? "bg-[#3F7A5E] text-white border-[#3F7A5E]"
                          : `${surfaceSubtle} hover:border-[#D97736]`
                      }`}
                      title={`Question ${idx + 1}`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
            ) : (
              <span className={`text-xs ${textMutedCls}`}>
                Ready when you are — submit your completed answers.
              </span>
            )}

            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className="min-h-[42px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-sm font-bold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-60 transition shrink-0"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span>{submitting ? "Submitting..." : "Submit test"}</span>
            </button>
          </div>
        </div>
      )}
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
