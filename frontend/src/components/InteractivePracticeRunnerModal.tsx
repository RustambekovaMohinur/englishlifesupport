import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Lock,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Loader2,
  Moon,
  Sun,
  Highlighter,
  Eraser,
  Bookmark,
  Clock,
  Headphones,
  BookOpen,
  RotateCcw,
  Sparkles,
  Video,
  ExternalLink,
  Play,
  Volume2,
  VolumeX,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import toast from "react-hot-toast";
import {
  OptionalTestDetail,
  AttemptSubmitResult,
  GradedAttemptReview,
  submitOptionalAttempt,
} from "@/services/practiceHubService";
import { getAuthenticatedImageUrl } from "@/services/api";
import { triggerSubmissionCelebration } from "@/components/SubmissionCelebrationOverlay";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";

interface InteractivePracticeRunnerModalProps {
  test: OptionalTestDetail;
  initialViewMode?: "take" | "review";
  onClose: () => void;
  onCompleted: (result: AttemptSubmitResult) => void;
}

type FontScale = "sm" | "base" | "lg" | "xl";

const FONT_SCALES: FontScale[] = ["sm", "base", "lg", "xl"];

function toEmbedVideoUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname.includes("youtube.com") && u.searchParams.get("v")) {
      return `https://www.youtube.com/embed/${u.searchParams.get("v")}`;
    }
    if (u.hostname.includes("youtu.be")) {
      const id = u.pathname.replace("/", "").trim();
      if (id) return `https://www.youtube.com/embed/${id}`;
    }
    if (u.hostname.includes("vimeo.com")) {
      const id = u.pathname.replace("/", "").trim();
      if (id && /^\d+$/.test(id)) return `https://player.vimeo.com/video/${id}`;
    }
  } catch {}
  return null;
}

export const InteractivePracticeRunnerModal: React.FC<InteractivePracticeRunnerModalProps> = (props) => (
  <ErrorBoundary>
    <InteractivePracticeRunnerInner {...props} />
  </ErrorBoundary>
);

const InteractivePracticeRunnerInner: React.FC<InteractivePracticeRunnerModalProps> = ({
  test,
  initialViewMode = "take",
  onClose,
  onCompleted,
}) => {
  const isReading = test?.skill_type === "reading";
  const passages = Array.isArray(test?.passages) ? test.passages : [];
  const questions = Array.isArray(test?.questions) ? test.questions : [];

  const [nightMode, setNightMode] = useState(false);
  const [fontScale, setFontScale] = useState<FontScale>("base");
  const [activePassageIdx, setActivePassageIdx] = useState(0);
  const [examStarted, setExamStarted] = useState<boolean>(
    isReading || initialViewMode === "review"
  );
  const [activePartFilter, setActivePartFilter] = useState<string>("all");
  const [highlightMode, setHighlightMode] = useState(false);
  const [highlightCount, setHighlightCount] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // Answers & per-question proof/bookmark tags
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [bookmarks, setBookmarks] = useState<Record<string, string>>({});
  const [openBookmarkQ, setOpenBookmarkQ] = useState<string | null>(null);
  const [activeQId, setActiveQId] = useState<string | null>(questions[0]?.id || null);

  // Submission & graded review state
  const [submitting, setSubmitting] = useState(false);
  const [review, setReview] = useState<GradedAttemptReview | null>(
    initialViewMode === "review" && test.latest_review ? test.latest_review : null
  );
  const [lastResult, setLastResult] = useState<AttemptSubmitResult | null>(null);
  const [unlockedVideoUrl, setUnlockedVideoUrl] = useState<string | null>(test.explanation_video_url || null);
  const [unlockedVideoStream, setUnlockedVideoStream] = useState<string | null>(
    test.explanation_video_stream_url || null
  );

  // Exam Audio Lock state (Listening)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const maxAudioReachedRef = useRef<number>(0);
  const [audioStarted, setAudioStarted] = useState(false);
  const [audioEnded, setAudioEnded] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [audioRetryTick, setAudioRetryTick] = useState(0);
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioMuted, setAudioMuted] = useState(false);
  const [audioVolume, setAudioVolume] = useState(1);

  const passageContainerRef = useRef<HTMLDivElement | null>(null);
  const idempotencyKeyRef = useRef<string>(
    `struct_${test.id}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
  );

  const resolvedAudioSrc = useMemo(() => {
    if (test.audio_stream_url) {
      const base = getAuthenticatedImageUrl(test.audio_stream_url);
      return audioRetryTick > 0 ? `${base}${base.includes("?") ? "&" : "?"}r=${audioRetryTick}` : base;
    }
    if (test.audio_url) {
      return test.audio_url;
    }
    return null;
  }, [test.audio_stream_url, test.audio_url, audioRetryTick]);

  const parts = useMemo(() => {
    const seen: string[] = [];
    for (const q of questions) {
      if (q.part && !seen.includes(q.part)) seen.push(q.part);
    }
    return seen;
  }, [questions]);

  useEffect(() => {
    if (!isReading && parts.length > 1 && activePartFilter === "all") {
      setActivePartFilter(parts[0]);
    }
  }, [isReading, parts, activePartFilter]);

  const currentPartIndex = parts.indexOf(activePartFilter);

  const visibleQuestions = useMemo(() => {
    if (activePartFilter === "all") return questions;
    return questions.filter((q) => q.part === activePartFilter);
  }, [questions, activePartFilter]);

  useEffect(() => {
    if (review || !examStarted) return;
    const timer = window.setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [review, examStarted]);

  // Strict Exam Audio Lock listeners on HTML5 <audio>
  useEffect(() => {
    const el = audioRef.current;
    if (!el || !test.audio_lock_enabled) return;

    const onPlay = () => {
      if (audioEnded) {
        try {
          el.pause();
          el.currentTime = el.duration || maxAudioReachedRef.current;
        } catch {}
        return;
      }
      setAudioStarted(true);
      if (el.playbackRate !== 1.0) el.playbackRate = 1.0;
    };
    const onTimeUpdate = () => {
      if (!el.seeking && el.currentTime > maxAudioReachedRef.current) {
        maxAudioReachedRef.current = el.currentTime;
      }
      if (el.playbackRate !== 1.0) el.playbackRate = 1.0;
      setAudioCurrentTime(el.currentTime || 0);
      if (Number.isFinite(el.duration) && el.duration > 0) {
        setAudioDuration(el.duration);
      }
    };
    const onSeeking = () => {
      if (audioStarted && Math.abs(el.currentTime - maxAudioReachedRef.current) > 0.75) {
        try {
          el.currentTime = maxAudioReachedRef.current;
        } catch {}
      }
    };
    const onRateChange = () => {
      if (el.playbackRate !== 1.0) {
        try {
          el.playbackRate = 1.0;
        } catch {}
      }
    };
    const onPause = () => {
      if (audioStarted && !audioEnded && !el.ended) {
        window.setTimeout(() => {
          if (!audioEnded && !el.ended && el.paused) {
            el.play().catch(() => {});
          }
        }, 40);
      }
    };
    const onEnded = () => {
      setAudioEnded(true);
    };
    const onError = () => {
      setAudioError(true);
    };

    el.addEventListener("play", onPlay);
    el.addEventListener("timeupdate", onTimeUpdate);
    el.addEventListener("seeking", onSeeking);
    el.addEventListener("ratechange", onRateChange);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onEnded);
    el.addEventListener("error", onError);
    return () => {
      el.removeEventListener("play", onPlay);
      el.removeEventListener("timeupdate", onTimeUpdate);
      el.removeEventListener("seeking", onSeeking);
      el.removeEventListener("ratechange", onRateChange);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("error", onError);
    };
  }, [test.audio_lock_enabled, audioStarted, audioEnded, resolvedAudioSrc]);

  const handlePassageHighlight = () => {
    if (!highlightMode || !passageContainerRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    if (!sel.toString().trim()) return;
    const range = sel.getRangeAt(0);
    if (!passageContainerRef.current.contains(range.commonAncestorContainer)) return;

    const mark = document.createElement("mark");
    mark.setAttribute("data-runner-hl", "true");
    mark.className = nightMode
      ? "bg-amber-400/40 text-amber-100 px-0.5 rounded cursor-pointer"
      : "bg-amber-200 text-[#1F242B] px-0.5 rounded cursor-pointer";
    try {
      range.surroundContents(mark);
    } catch {
      const frag = range.extractContents();
      mark.appendChild(frag);
      range.insertNode(mark);
    }
    sel.removeAllRanges();
    setHighlightCount(passageContainerRef.current.querySelectorAll('mark[data-runner-hl="true"]').length);
  };

  const handleClearHighlights = () => {
    if (!passageContainerRef.current) return;
    const marks = passageContainerRef.current.querySelectorAll('mark[data-runner-hl="true"]');
    marks.forEach((m) => {
      const parent = m.parentNode;
      if (!parent) return;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      parent.removeChild(m);
      parent.normalize();
    });
    setHighlightCount(0);
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await submitOptionalAttempt(test.id, {
        student_answers: answers,
        proof_bookmarks: bookmarks,
        total_questions: questions.length || test.total_questions,
        time_spent_seconds: elapsedSeconds,
        audio_lock_mode: resolvedAudioSrc ? (test.audio_lock_enabled ? "locked" : "unlocked") : "no_audio",
        idempotency_key: idempotencyKeyRef.current,
      });

      setLastResult(res);
      if (res.review) {
        setReview(res.review);
      }
      if (res.explanation_video_url) setUnlockedVideoUrl(res.explanation_video_url);
      if (res.explanation_video_stream_url) setUnlockedVideoStream(res.explanation_video_stream_url);

      if (res.stars_awarded > 0) {
        triggerSubmissionCelebration({
          stars: res.stars_awarded,
          title: res.is_redo ? "Retake Improved!" : "Test Completed!",
          subtitle: `Score: ${res.latest_correct}/${questions.length || test.total_questions} · +${res.stars_awarded} Practice Stars`,
        });
      } else {
        toast.success(`Submitted! Score: ${res.latest_correct}/${questions.length || test.total_questions}`);
      }
      onCompleted(res);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to submit test. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetake = () => {
    setReview(null);
    setLastResult(null);
    setAnswers({});
    setBookmarks({});
    setOpenBookmarkQ(null);
    setElapsedSeconds(0);
    setExamStarted(isReading);
    setAudioStarted(false);
    setAudioEnded(false);
    maxAudioReachedRef.current = 0;
    idempotencyKeyRef.current = `struct_${test.id}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    handleClearHighlights();
  };

  const handleStartListeningExam = () => {
    setExamStarted(true);
    window.setTimeout(() => {
      if (audioRef.current) {
        audioRef.current.play().catch(() => {});
      }
    }, 60);
  };

  const formattedTime = `${String(Math.floor(elapsedSeconds / 60)).padStart(2, "0")}:${String(
    elapsedSeconds % 60
  ).padStart(2, "0")}`;

  const fontSizeClass =
    fontScale === "sm"
      ? "text-xs sm:text-sm leading-relaxed"
      : fontScale === "lg"
        ? "text-base sm:text-lg leading-loose"
        : fontScale === "xl"
          ? "text-lg sm:text-xl leading-loose"
          : "text-sm sm:text-base leading-relaxed";

  // Theme tokens (Warm Light vs High-Contrast Night Mode)
  const bgShell = nightMode ? "bg-[#0F141B] text-[#E6EDF3]" : "bg-[#F7F4EE] text-[#1F242B]";
  const bgHeader = nightMode ? "bg-[#161C24] border-[#293240]" : "bg-[#EFEAE0] border-[#E5DEC9]";
  const bgCard = nightMode ? "bg-[#18202A] border-[#293240]" : "bg-[#FFFFFF] border-[#E5DEC9]";
  const bgSubtle = nightMode ? "bg-[#111720] border-[#293240]" : "bg-[#F7F4EE] border-[#E5DEC9]";
  const textMuted = nightMode ? "text-[#9AA5B4]" : "text-[#5A626A]";

  const answeredCount = questions.filter((q) => Boolean((answers[q.id] || "").trim())).length;
  const missedItems = review ? review.items.filter((it) => !it.is_correct) : [];
  const embedVideo = unlockedVideoUrl ? toEmbedVideoUrl(unlockedVideoUrl) : null;
  const directVideoSrc = unlockedVideoStream ? getAuthenticatedImageUrl(unlockedVideoStream) : null;

  return (
    <div className={`fixed inset-0 z-[85] h-dvh max-h-dvh flex flex-col overflow-hidden ${bgShell}`}>
      {/* TOP BAR */}
      <div className={`px-3 sm:px-5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 ${bgHeader}`}>
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-2 py-0.5 rounded-md bg-[#D97736] text-white text-[10px] font-extrabold uppercase tracking-wider inline-flex items-center gap-1 shrink-0">
            {isReading ? <BookOpen className="w-3 h-3" /> : <Headphones className="w-3 h-3" />}
            {isReading ? "Reading" : "Listening"}
          </span>
          <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold shrink-0 ${bgCard}`}>
            {test.bucket_label}
          </span>
          <h2 className="text-xs sm:text-sm font-bold truncate">{test.title}</h2>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Font Scale A- / A+ */}
          <div className={`inline-flex items-center rounded-lg border overflow-hidden ${bgCard}`}>
            <button
              type="button"
              onClick={() => {
                const i = FONT_SCALES.indexOf(fontScale);
                if (i > 0) setFontScale(FONT_SCALES[i - 1]);
              }}
              disabled={fontScale === "sm"}
              className="min-h-[34px] px-2.5 text-xs font-bold disabled:opacity-40 hover:bg-[#D97736]/10"
              title="Decrease text size"
            >
              A-
            </button>
            <button
              type="button"
              onClick={() => {
                const i = FONT_SCALES.indexOf(fontScale);
                if (i < FONT_SCALES.length - 1) setFontScale(FONT_SCALES[i + 1]);
              }}
              disabled={fontScale === "xl"}
              className="min-h-[34px] px-2.5 text-xs font-bold border-l border-inherit disabled:opacity-40 hover:bg-[#D97736]/10"
              title="Increase text size"
            >
              A+
            </button>
          </div>

          {/* Night Mode Toggle */}
          <button
            type="button"
            onClick={() => setNightMode((v) => !v)}
            className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-bold inline-flex items-center gap-1 ${bgCard}`}
            title="Toggle Night Mode"
          >
            {nightMode ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5 text-[#5A626A]" />}
            <span className="hidden sm:inline">{nightMode ? "Light" : "Night"}</span>
          </button>

          {/* Reading Highlighter Toggle */}
          {isReading && !review && (
            <>
              <button
                type="button"
                onClick={() => setHighlightMode((v) => !v)}
                className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-bold inline-flex items-center gap-1 ${
                  highlightMode ? "bg-[#D97736] text-white border-[#D97736]" : bgCard
                }`}
                title="Select text in the passage to highlight"
              >
                <Highlighter className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{highlightMode ? "Highlight ON" : "Highlight"}</span>
              </button>
              {highlightCount > 0 && (
                <button
                  type="button"
                  onClick={handleClearHighlights}
                  className={`min-h-[34px] px-2 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 ${bgCard}`}
                  title="Clear highlights"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  <span>{highlightCount}</span>
                </button>
              )}
            </>
          )}

          {/* Timer */}
          <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-mono font-bold ${bgCard}`}>
            <Clock className="w-3.5 h-3.5 text-[#D97736]" />
            <span>{formattedTime}</span>
          </span>

          <button
            type="button"
            onClick={onClose}
            className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-bold inline-flex items-center gap-1 hover:text-rose-600 ${bgCard}`}
          >
            <X className="w-4 h-4" />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* MAIN BODY: EITHER GRADED REVIEW SCREEN OR ACTIVE RUNNER */}
      {review ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-4xl mx-auto space-y-6 pb-8">
            {/* Score Summary Hero */}
            <div className={`rounded-2xl border p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${bgCard}`}>
              <div className="space-y-1">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                  Graded Review {lastResult ? `· Attempt #${lastResult.attempt_number}` : ""}
                </span>
                <h3 className="text-xl sm:text-2xl font-extrabold">
                  {review.correct_answers} / {review.total_questions} Correct ({review.score_percentage}%)
                </h3>
                <p className={`text-xs sm:text-sm ${textMuted}`}>
                  {missedItems.length === 0
                    ? "Perfect score! Every question matched the authoritative answer key."
                    : `${missedItems.length} missed question${missedItems.length === 1 ? "" : "s"} analyzed below with evidence hints.`}
                </p>
              </div>
              <button
                type="button"
                onClick={handleRetake}
                className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-sm font-bold inline-flex items-center justify-center gap-2 shrink-0"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Retake Test</span>
              </button>
            </div>

            {/* AI Mistake Analysis (Strictly Missed/Incorrect Items Only) */}
            {missedItems.length > 0 && (
              <div className={`rounded-2xl border p-5 space-y-3 ${bgCard}`}>
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#D97736]" />
                  <h4 className="text-sm sm:text-base font-bold">
                    AI Mistake Analysis ({missedItems.length} Missed Item{missedItems.length === 1 ? "" : "s"})
                  </h4>
                </div>
                <div className="space-y-3">
                  {missedItems.map((m) => (
                    <div
                      key={m.question_id}
                      className={`rounded-xl border p-3.5 space-y-1.5 ${
                        nightMode ? "bg-rose-950/20 border-rose-800/40" : "bg-rose-50/50 border-rose-200"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold">
                          <span className="font-mono text-[#D97736] mr-1.5">Q{m.number}.</span>
                          {m.prompt}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-3 text-xs">
                        <span className="text-rose-600 font-semibold">
                          Your answer: <span className="font-mono">{m.student_answer || "(blank)"}</span>
                        </span>
                        <span className="text-[#3F7A5E] font-bold">
                          Correct: <span className="font-mono">{m.correct_answer}</span>
                        </span>
                      </div>
                      {m.ai_explanation && (
                        <p className="text-xs leading-relaxed pt-1">{m.ai_explanation}</p>
                      )}
                      {m.proof_hint && (
                        <p className={`text-[11px] font-semibold ${textMuted}`}>
                          Proof / Evidence: {m.proof_hint}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Full Per-Question Deterministic Breakdown */}
            <div className={`rounded-2xl border p-5 space-y-3 ${bgCard}`}>
              <h4 className="text-sm sm:text-base font-bold">All Questions Breakdown</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {review.items.map((it) => (
                  <div
                    key={it.question_id}
                    className={`rounded-xl border p-3 text-xs space-y-1 ${
                      it.is_correct
                        ? nightMode
                          ? "bg-emerald-950/20 border-emerald-800/40"
                          : "bg-[#EEF5F0]/70 border-[#C5DBCC]"
                        : nightMode
                          ? "bg-rose-950/20 border-rose-800/40"
                          : "bg-rose-50/40 border-rose-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold">Q{it.number} · {it.part}</span>
                      {it.is_correct ? (
                        <span className="inline-flex items-center gap-1 text-[#3F7A5E] font-bold">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Correct
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-rose-600 font-bold">
                          <XCircle className="w-3.5 h-3.5" /> Incorrect
                        </span>
                      )}
                    </div>
                    <p className={textMuted}>{it.prompt}</p>
                    <div className="flex flex-wrap gap-2 pt-0.5 font-mono">
                      <span>You: {it.student_answer || "—"}</span>
                      {!it.is_correct && <span className="text-[#3F7A5E] font-bold">Key: {it.correct_answer}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Teacher Explanation Video (Unlocked After Submission) */}
            {(directVideoSrc || unlockedVideoUrl) && (
              <div className={`rounded-2xl border p-5 space-y-3 ${bgCard}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm sm:text-base font-bold inline-flex items-center gap-2">
                    <Video className="w-4 h-4 text-[#D97736]" />
                    <span>Teacher Explanation Video</span>
                  </h4>
                  {unlockedVideoUrl && (
                    <a
                      href={unlockedVideoUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-bold text-[#D97736] hover:underline inline-flex items-center gap-1"
                    >
                      <span>Open Video Link</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                {directVideoSrc ? (
                  <video
                    controls
                    preload="metadata"
                    src={directVideoSrc}
                    className="w-full max-h-[420px] rounded-xl bg-black"
                  />
                ) : embedVideo ? (
                  <div className="aspect-video w-full rounded-xl overflow-hidden border border-inherit bg-black">
                    <iframe
                      src={embedVideo}
                      title="Teacher Explanation Video"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                      className="w-full h-full border-0"
                    />
                  </div>
                ) : unlockedVideoUrl ? (
                  <a
                    href={unlockedVideoUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-[#BF6326] text-xs font-bold inline-flex items-center gap-2"
                  >
                    <Play className="w-4 h-4" />
                    <span>Watch Explanation Video</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                ) : null}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className={`min-h-[42px] px-4 rounded-xl border text-xs font-bold ${bgCard}`}
              >
                Back to Catalog
              </button>
              <button
                type="button"
                onClick={handleRetake}
                className="min-h-[42px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Retake Test</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* PRE-START EXAM HEADER CARD FOR LISTENING TESTS */}
          {!isReading && !examStarted ? (
            <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-8 flex items-center justify-center">
              <div className={`max-w-xl w-full rounded-2xl border p-6 sm:p-8 space-y-5 shadow-sm ${bgCard}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-full bg-[#D97736] text-white text-xs font-extrabold uppercase tracking-wider inline-flex items-center gap-1.5">
                    <Headphones className="w-3.5 h-3.5" />
                    IELTS Listening Exam
                  </span>
                  <span className={`px-2.5 py-1 rounded-full border text-xs font-bold ${bgSubtle}`}>
                    {parts.length || 1} Part{(parts.length || 1) === 1 ? "" : "s"} · {questions.length || test.total_questions} Questions
                  </span>
                </div>

                <div className="space-y-1.5">
                  <h3 className="text-xl sm:text-2xl font-extrabold">{test.title}</h3>
                  <p className={`text-xs sm:text-sm leading-relaxed ${textMuted}`}>
                    {test.instructions ||
                      "Listen carefully and answer all questions. Once started, exam audio plays continuously without pausing, scrubbing, or replaying."}
                  </p>
                </div>

                {test.audio_lock_enabled && (
                  <div className="rounded-xl bg-[#EEF5F0] border border-[#C5DBCC] px-4 py-3 text-xs font-semibold text-[#3F7A5E] flex items-center gap-2">
                    <Lock className="w-4 h-4 shrink-0" />
                    <span>Strict Exam Audio Lock enabled — audio cannot be paused, skipped, or replayed once started.</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className={`min-h-[44px] px-4 rounded-xl border text-xs font-bold ${bgSubtle}`}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleStartListeningExam}
                    className="min-h-[44px] px-6 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-sm font-bold inline-flex items-center gap-2 shadow-sm transition"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    <span>Start test</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
          <>
          {/* ACTIVE TEST RUNNER */}
          {/* Listening Exam Audio Bar (when Listening / audio present) */}
          {!isReading && resolvedAudioSrc && (
            <div className={`px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-3 shrink-0 ${bgCard}`}>
              <div className="flex items-center gap-2 text-xs font-bold">
                <Headphones className="w-4 h-4 text-[#D97736]" />
                <span>Listening Audio</span>
                {test.audio_lock_enabled && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EEF5F0] border border-[#C5DBCC] text-[#3F7A5E] text-[10px]">
                    <Lock className="w-3 h-3" />
                    {audioEnded ? "Completed (No Replay)" : "Exam Lock Active"}
                  </span>
                )}
              </div>

              {audioError ? (
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Audio failed to load</span>
                  <button
                    type="button"
                    onClick={() => {
                      setAudioError(false);
                      setAudioRetryTick((n) => n + 1);
                    }}
                    className="underline inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Retry
                  </button>
                </div>
              ) : test.audio_lock_enabled ? (
                <div className="flex flex-wrap items-center gap-3 flex-1 max-w-2xl">
                  <audio
                    ref={audioRef}
                    src={resolvedAudioSrc}
                    preload="auto"
                    onLoadedMetadata={(e) => {
                      if (Number.isFinite(e.currentTarget.duration)) {
                        setAudioDuration(e.currentTarget.duration);
                      }
                    }}
                    className="hidden"
                  />
                  {!audioStarted && !audioEnded && (
                    <button
                      type="button"
                      onClick={() => {
                        const el = audioRef.current;
                        if (!el) return;
                        el.playbackRate = 1.0;
                        el.play().catch(() => setAudioError(true));
                      }}
                      className="min-h-[36px] px-3.5 rounded-lg bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Play Audio (One-Shot)</span>
                    </button>
                  )}
                  <div className="flex-1 min-w-[140px] space-y-1">
                    <div className="w-full h-2 rounded-full bg-[#EFEAE0] overflow-hidden pointer-events-none select-none">
                      <div
                        className="h-full bg-[#D97736] transition-all duration-300"
                        style={{
                          width: `${
                            audioDuration > 0
                              ? Math.min(100, Math.round((audioCurrentTime / audioDuration) * 100))
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                    <div className="flex justify-between text-[10px] font-mono opacity-75">
                      <span>
                        {`${String(Math.floor(audioCurrentTime / 60)).padStart(2, "0")}:${String(
                          Math.floor(audioCurrentTime % 60)
                        ).padStart(2, "0")}`}
                      </span>
                      <span>
                        {audioDuration > 0
                          ? `${String(Math.floor(audioDuration / 60)).padStart(2, "0")}:${String(
                              Math.floor(audioDuration % 60)
                            ).padStart(2, "0")}`
                          : "--:--"}
                      </span>
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const nextMuted = !audioMuted;
                        setAudioMuted(nextMuted);
                        if (audioRef.current) audioRef.current.muted = nextMuted;
                      }}
                      className={`min-h-[32px] px-2 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 ${bgSubtle}`}
                      title={audioMuted ? "Unmute" : "Mute"}
                    >
                      {audioMuted || audioVolume === 0 ? (
                        <VolumeX className="w-3.5 h-3.5 text-[#D97736]" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5 text-[#D97736]" />
                      )}
                      <span className="hidden sm:inline">{audioMuted || audioVolume === 0 ? "Muted" : "Vol"}</span>
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={audioMuted ? 0 : audioVolume}
                      aria-label="Audio volume"
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setAudioVolume(v);
                        setAudioMuted(v === 0);
                        if (audioRef.current) {
                          audioRef.current.volume = v;
                          audioRef.current.muted = v === 0;
                        }
                      }}
                      className="w-16 accent-[#D97736] cursor-pointer"
                    />
                  </div>
                </div>
              ) : (
                <audio
                  ref={audioRef}
                  src={resolvedAudioSrc}
                  controls={!audioEnded}
                  controlsList="nodownload noplaybackrate"
                  className="h-9 flex-1 max-w-xl"
                />
              )}
            </div>
          )}

          {/* Split-Screen for Reading OR Full-Width Inline for Listening */}
          <div className={`flex-1 min-h-0 grid grid-cols-1 ${isReading && passages.length > 0 ? "lg:grid-cols-12" : ""} overflow-hidden`}>
            {/* LEFT PANE: READING PASSAGE */}
            {isReading && passages.length > 0 && (
              <div className={`lg:col-span-6 min-h-0 overflow-y-auto p-4 sm:p-6 border-b lg:border-b-0 lg:border-r border-inherit ${bgCard}`}>
                {passages.length > 1 && (
                  <div className="flex flex-wrap gap-1.5 mb-4">
                    {passages.map((p, idx) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setActivePassageIdx(idx)}
                        className={`min-h-[34px] px-3 rounded-lg text-xs font-bold border transition ${
                          activePassageIdx === idx
                            ? "bg-[#D97736] text-white border-[#D97736]"
                            : bgSubtle
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}

                {passages[activePassageIdx] && (
                  <div
                    ref={passageContainerRef}
                    onMouseUp={handlePassageHighlight}
                    onTouchEnd={handlePassageHighlight}
                    className={`space-y-3 ${highlightMode ? "cursor-text select-text" : ""}`}
                  >
                    {passages[activePassageIdx].title && (
                      <h3 className="text-base sm:text-lg font-extrabold">
                        {passages[activePassageIdx].title}
                      </h3>
                    )}
                    <div className={`whitespace-pre-wrap font-serif sm:font-sans ${fontSizeClass}`}>
                      {passages[activePassageIdx].content}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* RIGHT / MAIN PANE: INTERACTIVE QUESTIONS */}
            <div className={`${isReading && passages.length > 0 ? "lg:col-span-6" : "max-w-4xl mx-auto w-full"} min-h-0 overflow-y-auto p-4 sm:p-6 space-y-4`}>
              {test.instructions && (
                <div className={`rounded-xl border p-3 text-xs ${bgSubtle}`}>
                  {test.instructions}
                </div>
              )}

              {/* Part 1–4 / Passage Filter Pills */}
              {parts.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActivePartFilter("all")}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-bold border ${
                      activePartFilter === "all" ? "bg-[#D97736] text-white border-[#D97736]" : bgCard
                    }`}
                  >
                    All Parts ({questions.length})
                  </button>
                  {parts.map((pt) => (
                    <button
                      key={pt}
                      type="button"
                      onClick={() => setActivePartFilter(pt)}
                      className={`min-h-[34px] px-3 rounded-lg text-xs font-bold border ${
                        activePartFilter === pt ? "bg-[#D97736] text-white border-[#D97736]" : bgCard
                      }`}
                    >
                      {pt}
                    </button>
                  ))}
                </div>
              )}

              {/* Non-reading context notes if passages exist */}
              {!isReading && passages.length > 0 && (
                <div className={`rounded-xl border p-4 space-y-2 ${bgCard}`}>
                  {passages.map((p) => (
                    <div key={p.id} className="space-y-1">
                      <p className="text-xs font-bold text-[#D97736] uppercase">{p.label}{p.title ? ` — ${p.title}` : ""}</p>
                      <p className={`whitespace-pre-wrap ${fontSizeClass}`}>{p.content}</p>
                    </div>
                  ))}
                </div>
              )}

              {/* Structured Questions */}
              <div className="space-y-3 pb-6">
                {visibleQuestions.map((q) => {
                  const val = answers[q.id] || "";
                  const isBookmarked = Boolean(bookmarks[q.id] !== undefined);
                  const isFocused = activeQId === q.id;

                  return (
                    <div
                      key={q.id}
                      id={`runner-q-${q.number}`}
                      onClick={() => setActiveQId(q.id)}
                      className={`rounded-2xl border p-4 space-y-2.5 transition ${bgCard} ${
                        isFocused ? "ring-2 ring-[#D97736]/40" : ""
                      }`}
                    >
                      {q.group_instruction && (
                        <p className="text-[11px] font-bold uppercase tracking-wider text-[#D97736]">
                          {q.group_instruction}
                        </p>
                      )}

                      <div className="flex items-start justify-between gap-2">
                        {q.type === "gap_fill" && /\[?_{3,}\]?/.test(q.prompt) ? (
                          <div className={`font-semibold flex-1 flex flex-wrap items-center gap-1.5 leading-loose ${fontSizeClass}`}>
                            <span className="font-mono font-extrabold text-[#D97736]">Q{q.number}.</span>
                            {(() => {
                              const [before, after] = q.prompt.split(/\[?_{3,}\]?/, 2);
                              return (
                                <>
                                  {before && <span>{before}</span>}
                                  <input
                                    type="text"
                                    value={val}
                                    onChange={(e) =>
                                      setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                                    }
                                    placeholder={`Answer ${q.number}`}
                                    className={`inline-block w-44 sm:w-52 min-h-[36px] px-3 py-1 rounded-lg border-2 border-[#D97736]/60 text-sm font-mono font-bold focus:outline-none focus:border-[#D97736] ${bgSubtle}`}
                                  />
                                  {after && <span>{after}</span>}
                                </>
                              );
                            })()}
                          </div>
                        ) : (
                          <p className={`font-semibold ${fontSizeClass}`}>
                            <span className="font-mono font-extrabold text-[#D97736] mr-2">Q{q.number}.</span>
                            {q.prompt}
                          </p>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (openBookmarkQ === q.id) {
                              setOpenBookmarkQ(null);
                            } else {
                              if (bookmarks[q.id] === undefined) {
                                setBookmarks((prev) => ({ ...prev, [q.id]: "" }));
                              }
                              setOpenBookmarkQ(q.id);
                            }
                          }}
                          className={`min-h-[32px] px-2 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1 shrink-0 ${
                            isBookmarked
                              ? "bg-[#FDF1E8] border-[#D97736] text-[#BF6326]"
                              : `${bgSubtle} ${textMuted}`
                          }`}
                          title="Tag proof note or bookmark this question"
                        >
                          <Bookmark className={`w-3.5 h-3.5 ${isBookmarked ? "fill-current" : ""}`} />
                          <span className="hidden sm:inline">{isBookmarked ? "Tagged" : "Proof"}</span>
                        </button>
                      </div>

                      {q.word_limit && (
                        <p className={`text-[11px] font-mono ${textMuted}`}>Word limit: {q.word_limit}</p>
                      )}

                      {/* Input by Question Type */}
                      {q.type === "tfng" || q.type === "ynng" || (q.type === "mcq" && q.options.length > 0) ? (
                        <div className="space-y-1.5 pt-1">
                          {(q.options.length > 0
                            ? q.options
                            : q.type === "tfng"
                              ? ["TRUE", "FALSE", "NOT GIVEN"]
                              : q.type === "ynng"
                                ? ["YES", "NO", "NOT GIVEN"]
                                : ["A", "B", "C", "D"]
                          ).map((opt) => {
                            const selected = val === opt;
                            return (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                                className={`w-full min-h-[42px] px-3.5 py-2 rounded-xl border text-left text-xs sm:text-sm font-semibold inline-flex items-center gap-2.5 transition ${
                                  selected
                                    ? "bg-[#FDF1E8] text-[#1F242B] border-[#D97736] ring-1 ring-[#D97736]"
                                    : `${bgSubtle} hover:border-[#D97736]`
                                }`}
                              >
                                <span
                                  className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                                    selected ? "border-[#D97736]" : "border-[#9CA3AF]"
                                  }`}
                                >
                                  {selected && <span className="w-2 h-2 rounded-full bg-[#D97736]" />}
                                </span>
                                <span>{opt}</span>
                              </button>
                            );
                          })}
                        </div>
                      ) : q.type === "matching" && q.options.length > 0 ? (
                        <select
                          value={val}
                          onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                          className={`w-full min-h-[42px] px-3 rounded-xl border text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#D97736] ${bgSubtle}`}
                        >
                          <option value="">Select matching option...</option>
                          {q.options.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : q.type === "gap_fill" && /\[?_{3,}\]?/.test(q.prompt) ? null : (
                        <input
                          type="text"
                          value={val}
                          onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                          placeholder="Type your answer..."
                          className={`w-full min-h-[42px] px-3.5 rounded-xl border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-[#D97736] ${bgSubtle}`}
                        />
                      )}

                      {/* Optional Per-Question Proof / Bookmark Note */}
                      {openBookmarkQ === q.id && (
                        <div className="pt-1 flex items-center gap-2">
                          <input
                            type="text"
                            value={bookmarks[q.id] || ""}
                            onChange={(e) =>
                              setBookmarks((prev) => ({ ...prev, [q.id]: e.target.value }))
                            }
                            placeholder="Optional proof tag (e.g. Para B line 4 / 01:35)..."
                            className={`flex-1 min-h-[34px] px-3 rounded-lg border text-xs ${bgSubtle}`}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setBookmarks((prev) => {
                                const next = { ...prev };
                                delete next[q.id];
                                return next;
                              });
                              setOpenBookmarkQ(null);
                            }}
                            className="text-[11px] font-semibold text-rose-600 px-2"
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Previous Part / Next Part Navigation for Multi-Part Tests */}
                {parts.length > 1 && currentPartIndex !== -1 && (
                  <div className="flex items-center justify-between gap-3 pt-2">
                    <button
                      type="button"
                      disabled={currentPartIndex <= 0}
                      onClick={() => setActivePartFilter(parts[currentPartIndex - 1])}
                      className={`min-h-[40px] px-4 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-40 ${bgCard}`}
                    >
                      <ChevronLeft className="w-4 h-4" />
                      <span>Previous Part</span>
                    </button>
                    <span className={`text-xs font-bold ${textMuted}`}>
                      {parts[currentPartIndex]} ({currentPartIndex + 1} / {parts.length})
                    </span>
                    <button
                      type="button"
                      disabled={currentPartIndex >= parts.length - 1}
                      onClick={() => setActivePartFilter(parts[currentPartIndex + 1])}
                      className={`min-h-[40px] px-4 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-40 ${bgCard}`}
                    >
                      <span>Next Part</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* BOTTOM PART 1..4 / 1..N QUESTION NAVIGATOR & SUBMIT BAR */}
          <div className={`px-3 sm:px-5 py-2.5 border-t flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0 ${bgHeader}`}>
            <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0">
              <span className={`text-[11px] font-bold shrink-0 ${textMuted}`}>
                {answeredCount}/{questions.length}
              </span>
              {(parts.length > 1 ? parts : ["__single__"]).map((partName) => {
                const groupQs =
                  partName === "__single__"
                    ? questions
                    : questions.filter((q) => q.part === partName);
                return (
                  <div key={partName} className="inline-flex items-center gap-1 shrink-0">
                    {partName !== "__single__" && (
                      <button
                        type="button"
                        onClick={() => setActivePartFilter(partName)}
                        className={`px-2 py-1 rounded-md text-[10px] font-extrabold uppercase tracking-wider mr-0.5 ${
                          activePartFilter === partName
                            ? "bg-[#D97736] text-white"
                            : `${bgCard} ${textMuted}`
                        }`}
                      >
                        {partName}
                      </button>
                    )}
                    {groupQs.map((q) => {
                      const isDone = Boolean((answers[q.id] || "").trim());
                      const isFlagged = bookmarks[q.id] !== undefined;
                      const isCurrent = activeQId === q.id;
                      return (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => {
                            if (parts.length > 1) setActivePartFilter(q.part);
                            setActiveQId(q.id);
                            window.setTimeout(() => {
                              document
                                .getElementById(`runner-q-${q.number}`)
                                ?.scrollIntoView({ behavior: "smooth", block: "center" });
                            }, 40);
                          }}
                          className={`min-w-[30px] h-[30px] px-1.5 rounded-lg text-xs font-mono font-bold border shrink-0 transition ${
                            isDone ? "bg-[#3F7A5E] text-white border-[#3F7A5E]" : bgCard
                          } ${isFlagged ? "ring-2 ring-[#D97736]" : ""} ${
                            isCurrent ? "scale-105 border-[#D97736]" : ""
                          }`}
                          title={`Question ${q.number}${isFlagged ? " (Tagged)" : ""}`}
                        >
                          {q.number}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className="min-h-[42px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 shrink-0 disabled:opacity-50 transition"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              <span>{submitting ? "Grading & Analyzing..." : "Submit test"}</span>
            </button>
          </div>
          </>
          )}
        </>
      )}
    </div>
  );
};
