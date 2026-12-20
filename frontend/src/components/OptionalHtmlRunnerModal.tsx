import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Lock,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  Loader2,
  FileCode2,
  Star,
  Highlighter,
  Eraser,
  Maximize2,
  Minimize2,
  Clock,
} from "lucide-react";
import toast from "react-hot-toast";
import {
  OptionalTestDetail,
  AttemptSubmitResult,
  submitOptionalAttempt,
} from "@/services/practiceHubService";
import { triggerSubmissionCelebration } from "@/components/SubmissionCelebrationOverlay";

interface OptionalHtmlRunnerModalProps {
  test: OptionalTestDetail;
  onClose: () => void;
  onCompleted: (result: AttemptSubmitResult) => void;
}

type AudioLockMode = "locked" | "external_fallback" | "no_audio";

/**
 * Wraps teacher-uploaded .html Reading/Listening worksheets with:
 * 1) Responsive max-width: 100% constraints (zero horizontal page overflow)
 * 2) Non-destructive preservation of built-in highlight, check answers, and submit buttons
 * 3) Exam-Style HTML5 <audio>/<video> lock (blocks pause, seek/scrub, playbackRate != 1, replay after ended)
 * 4) Honest status reporting via postMessage when external embeds cannot be DOM-locked.
 */
export function buildSandboxedWorksheetHtml(rawHtml: string, audioLockEnabled: boolean): string {
  const injectedHead = `
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style data-lms-optional-style="true">
  html, body {
    max-width: 100% !important;
    overflow-x: auto !important;
    box-sizing: border-box !important;
    word-break: break-word;
  }
  img, svg, canvas, video, audio {
    max-width: 100% !important;
  }
  table {
    max-width: 100% !important;
    display: block;
    overflow-x: auto;
  }
  mark[data-lms-hl="true"] {
    background: #FDE68A !important;
    color: #1F242B !important;
    padding: 0 2px;
    border-radius: 3px;
    cursor: pointer;
  }
  body.lms-highlight-mode {
    cursor: text;
  }
</style>
<script data-lms-audio-guard="true">
(function() {
  var LOCK_ENABLED = ${audioLockEnabled ? "true" : "false"};
  var lockedElements = new WeakSet();
  var lockedCount = 0;

  function enforceExamLock(el) {
    if (!LOCK_ENABLED || !el || lockedElements.has(el)) return;
    lockedElements.add(el);
    lockedCount += 1;

    var hasStarted = false;
    var hasEnded = false;
    var maxReached = 0;

    try {
      el.disableRemotePlayback = true;
      if (el.controlsList && el.controlsList.add) {
        el.controlsList.add("nodownload");
        el.controlsList.add("noplaybackrate");
      }
      el.playbackRate = 1.0;
    } catch (e) {}

    el.addEventListener("play", function() {
      if (hasEnded) {
        try {
          el.pause();
          el.currentTime = el.duration || maxReached;
        } catch (e) {}
        return;
      }
      hasStarted = true;
      if (el.playbackRate !== 1.0) el.playbackRate = 1.0;
    });

    el.addEventListener("timeupdate", function() {
      if (!el.seeking && el.currentTime > maxReached) {
        maxReached = el.currentTime;
      }
      if (el.playbackRate !== 1.0) {
        el.playbackRate = 1.0;
      }
    });

    el.addEventListener("seeking", function() {
      if (hasStarted && Math.abs(el.currentTime - maxReached) > 0.75) {
        try { el.currentTime = maxReached; } catch (e) {}
      }
    });

    el.addEventListener("ratechange", function() {
      if (el.playbackRate !== 1.0) {
        try { el.playbackRate = 1.0; } catch (e) {}
      }
    });

    el.addEventListener("pause", function() {
      if (hasStarted && !hasEnded && !el.ended) {
        setTimeout(function() {
          if (!hasEnded && !el.ended && el.paused) {
            try { el.play(); } catch (e) {}
          }
        }, 40);
      }
    });

    el.addEventListener("ended", function() {
      hasEnded = true;
      try { el.controls = false; } catch (e) {}
    });

    el.addEventListener("error", function() {
      try {
        window.parent.postMessage({ type: "LMS_AUDIO_MEDIA_ERROR" }, "*");
      } catch (e) {}
    });
  }

  function scanAndReport() {
    var mediaEls = document.querySelectorAll("audio, video");
    for (var i = 0; i < mediaEls.length; i++) {
      enforceExamLock(mediaEls[i]);
    }
    var externalEmbeds = document.querySelectorAll(
      'iframe[src*="youtube"], iframe[src*="youtu.be"], iframe[src*="soundcloud"], iframe[src*="vimeo"], iframe[src*="drive.google"], embed, object'
    ).length;

    var mode = "no_audio";
    if (externalEmbeds > 0 && lockedCount === 0) {
      mode = "external_fallback";
    } else if (lockedCount > 0) {
      mode = "locked";
    }

    try {
      window.parent.postMessage({
        type: "LMS_AUDIO_LOCK_STATUS",
        mode: mode,
        lockedCount: lockedCount,
        externalEmbeds: externalEmbeds
      }, "*");
    } catch (e) {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scanAndReport);
  } else {
    scanAndReport();
  }
  window.addEventListener("load", scanAndReport);
  setTimeout(scanAndReport, 800);

  try {
    var mo = new MutationObserver(function() { scanAndReport(); });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}

  // Fallback Reading/Listening Highlighter + Live Zoom Bridge (non-destructive)
  var highlightActive = false;

  function reportHighlightCount() {
    try {
      var count = document.querySelectorAll('mark[data-lms-hl="true"]').length;
      window.parent.postMessage({ type: "LMS_HIGHLIGHT_COUNT", count: count }, "*");
    } catch (e) {}
  }

  function unwrapMark(markEl) {
    if (!markEl || !markEl.parentNode) return;
    var parent = markEl.parentNode;
    while (markEl.firstChild) {
      parent.insertBefore(markEl.firstChild, markEl);
    }
    parent.removeChild(markEl);
    try { parent.normalize(); } catch (e) {}
  }

  function clearAllMarks() {
    var marks = document.querySelectorAll('mark[data-lms-hl="true"]');
    for (var i = 0; i < marks.length; i++) {
      unwrapMark(marks[i]);
    }
    reportHighlightCount();
  }

  function tryHighlightSelection() {
    if (!highlightActive) return;
    try {
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return;
      var text = sel.toString();
      if (!text || !text.trim()) return;
      var range = sel.getRangeAt(0);
      var ancestor = range.commonAncestorContainer;
      var el = ancestor.nodeType === 1 ? ancestor : ancestor.parentElement;
      if (el && el.closest && el.closest("input, textarea, select, button")) return;

      var mark = document.createElement("mark");
      mark.setAttribute("data-lms-hl", "true");
      mark.title = "Click while Highlight is ON to remove";
      try {
        range.surroundContents(mark);
      } catch (err) {
        var frag = range.extractContents();
        mark.appendChild(frag);
        range.insertNode(mark);
      }
      sel.removeAllRanges();
      reportHighlightCount();
    } catch (e) {}
  }

  document.addEventListener("mouseup", tryHighlightSelection);
  document.addEventListener("touchend", function() {
    setTimeout(tryHighlightSelection, 30);
  });
  document.addEventListener("click", function(ev) {
    if (!highlightActive) return;
    var target = ev.target;
    if (target && target.closest) {
      var markEl = target.closest('mark[data-lms-hl="true"]');
      if (markEl) {
        unwrapMark(markEl);
        reportHighlightCount();
      }
    }
  });

  window.addEventListener("message", function(ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== "object" || msg.type !== "LMS_WORKSHEET_CMD") return;
    if (msg.action === "setHighlight") {
      highlightActive = Boolean(msg.enabled);
      if (document.body) {
        document.body.classList.toggle("lms-highlight-mode", highlightActive);
      }
    } else if (msg.action === "clearMarks") {
      clearAllMarks();
    } else if (msg.action === "setZoom") {
      var pct = Number(msg.percent);
      if (!isNaN(pct) && pct >= 70 && pct <= 160) {
        document.documentElement.style.fontSize = pct + "%";
      }
    }
  });
})();
</script>`;

  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (m) => `${m}\n${injectedHead}`);
  }
  if (/<html[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${injectedHead}</head>`);
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8" />${injectedHead}</head><body>${rawHtml}</body></html>`;
}

export const OptionalHtmlRunnerModal: React.FC<OptionalHtmlRunnerModalProps> = ({
  test,
  onClose,
  onCompleted,
}) => {
  const [audioStatus, setAudioStatus] = useState<{
    mode: AudioLockMode;
    lockedCount: number;
    externalEmbeds: number;
    mediaError: boolean;
  }>({ mode: "no_audio", lockedCount: 0, externalEmbeds: 0, mediaError: false });
  const [reloadTick, setReloadTick] = useState(0);
  const [correctAnswers, setCorrectAnswers] = useState<string>("");
  const [totalQuestions, setTotalQuestions] = useState<number>(test.total_questions || 10);
  const [submitting, setSubmitting] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [highlightEnabled, setHighlightEnabled] = useState(false);
  const [highlightCount, setHighlightCount] = useState(0);
  const [zoomPct, setZoomPct] = useState(100);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  // Unique idempotency key per modal session so double-clicks or retries never double-count or double-award stars
  const idempotencyKeyRef = useRef<string>(
    `opt_${test.id}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
  );

  const postWorksheetCmd = useCallback((payload: Record<string, unknown>) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: "LMS_WORKSHEET_CMD", ...payload },
        "*"
      );
    } catch {
      // Ignore cross-origin postMessage errors if iframe is reloading
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    postWorksheetCmd({ action: "setHighlight", enabled: highlightEnabled });
  }, [highlightEnabled, postWorksheetCmd]);

  useEffect(() => {
    postWorksheetCmd({ action: "setZoom", percent: zoomPct });
  }, [zoomPct, postWorksheetCmd]);

  useEffect(() => {
    const handleMessage = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "LMS_AUDIO_LOCK_STATUS") {
        setAudioStatus((prev) => ({
          ...prev,
          mode:
            data.mode === "locked" || data.mode === "external_fallback"
              ? data.mode
              : "no_audio",
          lockedCount: Number(data.lockedCount) || 0,
          externalEmbeds: Number(data.externalEmbeds) || 0,
        }));
      }
      if (data.type === "LMS_AUDIO_MEDIA_ERROR") {
        setAudioStatus((prev) => ({ ...prev, mediaError: true }));
      }
      if (data.type === "LMS_HIGHLIGHT_COUNT" && typeof data.count === "number") {
        setHighlightCount(Math.max(0, Math.round(data.count)));
      }
      // If a custom interactive .html worksheet emits its checked score, prefill it cleanly
      if (
        (data.type === "LMS_WORKSHEET_SCORE" || data.type === "LMS_SCORE") &&
        typeof data.correct === "number"
      ) {
        setCorrectAnswers(String(Math.max(0, Math.round(data.correct))));
        if (typeof data.total === "number" && data.total > 0) {
          setTotalQuestions(Math.round(data.total));
        }
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        if (containerRef.current?.requestFullscreen) {
          await containerRef.current.requestFullscreen();
        }
      } else if (document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Fallback gracefully if fullscreen API is restricted by browser
    }
  };

  const handleClearMarks = () => {
    postWorksheetCmd({ action: "clearMarks" });
    setHighlightCount(0);
  };

  const handleIframeLoad = () => {
    postWorksheetCmd({ action: "setHighlight", enabled: highlightEnabled });
    postWorksheetCmd({ action: "setZoom", percent: zoomPct });
    setHighlightCount(0);
  };

  const formattedElapsed = `${String(Math.floor(elapsedSeconds / 60)).padStart(2, "0")}:${String(
    elapsedSeconds % 60
  ).padStart(2, "0")}`;

  const srcDoc = useMemo(
    () => buildSandboxedWorksheetHtml(test.html_content || "", test.audio_lock_enabled),
    [test.html_content, test.audio_lock_enabled]
  );

  const handleSubmitAttempt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const parsedCorrect = Number(correctAnswers);
    if (correctAnswers.trim() === "" || isNaN(parsedCorrect) || parsedCorrect < 0 || parsedCorrect > totalQuestions) {
      toast.error(`Please enter your checked score between 0 and ${totalQuestions}.`);
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitOptionalAttempt(test.id, {
        correct_answers: Math.round(parsedCorrect),
        total_questions: totalQuestions,
        time_spent_seconds: elapsedSeconds,
        audio_lock_mode: audioStatus.mode,
        idempotency_key: idempotencyKeyRef.current,
      });

      if (res.stars_awarded > 0) {
        triggerSubmissionCelebration({
          stars: res.stars_awarded,
          title: res.is_redo ? "Re-do Improved!" : "Optional Practice Completed!",
          subtitle: `You earned +${res.stars_awarded} Practice Stars (Balance: ${res.practice_stars_balance} ⭐).`,
        });
      } else {
        toast.success(
          res.is_redo
            ? `Re-do recorded! Latest: ${res.latest_correct}/${totalQuestions} · Best: ${res.best_correct}/${totalQuestions}`
            : "Practice attempt saved!"
        );
      }
      onCompleted(res);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to save practice attempt. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-[80] h-dvh max-h-dvh flex flex-col bg-[#F7F4EE] text-[#1F242B] overflow-hidden"
    >
      {/* Top Bar */}
      <div className="px-3 sm:px-5 py-2 bg-[#EFEAE0] border-b border-[#E5DEC9] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-2 py-0.5 rounded-md bg-[#D97736] text-white text-[10px] font-extrabold uppercase tracking-wider shrink-0">
            {test.bucket_label}
          </span>
          <span className="px-2 py-0.5 rounded-md bg-[#FFFFFF] border border-[#E5DEC9] text-[10px] font-bold text-[#3F7A5E] shrink-0">
            Optional Practice
          </span>
          <h2 className="text-xs sm:text-sm font-bold text-[#1F242B] truncate">{test.title}</h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Honest Exam-Audio Lock Status Badge */}
          {audioStatus.mediaError ? (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-bold">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>Audio metadata missing / failed to load</span>
              <button
                type="button"
                onClick={() => {
                  setAudioStatus((prev) => ({ ...prev, mediaError: false }));
                  setReloadTick((n) => n + 1);
                }}
                className="underline ml-1"
              >
                Retry
              </button>
            </div>
          ) : audioStatus.mode === "locked" ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EEF5F0] border border-[#C5DBCC] text-[#3F7A5E] text-[11px] font-bold">
              <Lock className="w-3 h-3 shrink-0" />
              <span>Exam Audio Locked ({audioStatus.lockedCount})</span>
            </span>
          ) : audioStatus.mode === "external_fallback" ? (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#FDF1E8] border border-[#D97736]/40 text-[#BF6326] text-[11px] font-bold">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>External Audio — Honor Mode</span>
              <button
                type="button"
                onClick={() => setReloadTick((n) => n + 1)}
                className="underline ml-1 hover:text-[#1F242B]"
              >
                Reload
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[#5A626A] text-[11px] font-semibold">
              <FileCode2 className="w-3 h-3 text-[#D97736]" />
              <span>Interactive HTML</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => setReloadTick((n) => n + 1)}
            className="min-h-[34px] px-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] hover:bg-[#F7F4EE] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1"
            title="Reload worksheet"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Reload</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[34px] px-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] hover:bg-rose-50 hover:text-rose-700 text-xs font-bold text-[#1F242B] inline-flex items-center gap-1"
          >
            <X className="w-4 h-4" />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* Fallback Reading & Listening Tools Bar */}
      <div className="px-3 sm:px-5 py-1.5 bg-[#F7F4EE] border-b border-[#E5DEC9] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setHighlightEnabled((v) => !v)}
            aria-pressed={highlightEnabled}
            className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-bold inline-flex items-center gap-1.5 transition ${
              highlightEnabled
                ? "bg-[#FDF1E8] border-[#D97736] text-[#BF6326]"
                : "bg-[#FFFFFF] border-[#E5DEC9] text-[#1F242B] hover:bg-[#EFEAE0]"
            }`}
            title="Select text inside the worksheet to highlight. Click a highlight while ON to remove."
          >
            <Highlighter className="w-3.5 h-3.5 shrink-0" />
            <span>{highlightEnabled ? "Highlight: ON" : "Highlight"}</span>
          </button>

          <button
            type="button"
            onClick={handleClearMarks}
            disabled={highlightCount === 0}
            className="min-h-[34px] px-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] hover:bg-[#EFEAE0] text-xs font-semibold text-[#5A626A] hover:text-[#1F242B] inline-flex items-center gap-1.5 transition disabled:opacity-45"
            title="Clear all fallback highlights"
          >
            <Eraser className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden xs:inline">Clear Marks</span>
            {highlightCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[#EFEAE0] text-[#1F242B] text-[10px] font-bold">
                {highlightCount}
              </span>
            )}
          </button>

          <div
            className="inline-flex items-center rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] overflow-hidden"
            role="group"
            aria-label="Text zoom controls"
          >
            <button
              type="button"
              onClick={() => setZoomPct((z) => Math.max(85, z - 10))}
              disabled={zoomPct <= 85}
              className="min-h-[34px] px-2.5 text-xs font-bold text-[#1F242B] hover:bg-[#EFEAE0] disabled:opacity-40"
              title="Decrease font size"
            >
              A-
            </button>
            <button
              type="button"
              onClick={() => setZoomPct(100)}
              className="min-h-[34px] px-2 text-[11px] font-mono font-bold text-[#5A626A] border-x border-[#E5DEC9] hover:bg-[#EFEAE0]"
              title="Reset zoom to 100%"
            >
              {zoomPct}%
            </button>
            <button
              type="button"
              onClick={() => setZoomPct((z) => Math.min(140, z + 10))}
              disabled={zoomPct >= 140}
              className="min-h-[34px] px-2.5 text-xs font-bold text-[#1F242B] hover:bg-[#EFEAE0] disabled:opacity-40"
              title="Increase font size"
            >
              A+
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[11px] font-mono font-bold text-[#5A626A]">
            <Clock className="w-3 h-3 text-[#D97736]" />
            <span>{formattedElapsed}</span>
          </span>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            className="min-h-[34px] px-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] hover:bg-[#EFEAE0] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5"
            title={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">{isFullscreen ? "Exit Full" : "Fullscreen"}</span>
          </button>
        </div>
      </div>

      {/* Sandboxed Responsive Interactive Worksheet Container */}
      <div
        className={`flex-1 min-h-0 w-full max-w-full overflow-hidden bg-[#F7F4EE] ${
          isFullscreen ? "p-0" : "p-0 sm:p-3"
        }`}
      >
        <div
          className={`w-full h-full mx-auto overflow-hidden bg-[#FFFFFF] ${
            isFullscreen
              ? ""
              : "max-w-[1140px] sm:rounded-2xl sm:border sm:border-[#E5DEC9] sm:shadow-sm"
          }`}
        >
          <iframe
            ref={iframeRef}
            key={`${test.id}-${reloadTick}`}
            title={test.title}
            srcDoc={srcDoc}
            onLoad={handleIframeLoad}
            sandbox="allow-scripts allow-forms allow-modals allow-popups"
            className="w-full max-w-full h-full border-0 block bg-white"
          />
        </div>
      </div>

      {/* Bottom Completion & Practice Star Submission Bar */}
      <form
        onSubmit={handleSubmitAttempt}
        className="px-3 sm:px-5 py-2.5 bg-[#EFEAE0] border-t border-[#E5DEC9] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0"
      >
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#5A626A]">
          <span className="font-bold text-[#1F242B]">
            {test.completed ? `Re-do Attempt #${test.attempt_count + 1}` : "1st Try Completion"}
          </span>
          <span>·</span>
          <span>Check your answers inside the worksheet, then submit your score:</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 bg-[#FFFFFF] border border-[#E5DEC9] rounded-xl px-3 py-1.5">
            <label htmlFor="opt-correct-input" className="text-xs font-bold text-[#5A626A]">
              Correct:
            </label>
            <input
              id="opt-correct-input"
              type="number"
              min={0}
              max={totalQuestions}
              required
              value={correctAnswers}
              onChange={(e) => setCorrectAnswers(e.target.value)}
              placeholder="0"
              className="w-14 text-center font-mono font-bold text-sm text-[#1F242B] focus:outline-none"
            />
            <span className="text-xs font-mono text-[#5A626A]">/ {totalQuestions}</span>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 transition disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            <span>{test.completed ? "Save Re-do" : "Mark Completed / Submit"}</span>
            {!test.completed && (
              <span className="inline-flex items-center gap-0.5 ml-0.5 text-[11px] bg-white/20 px-1.5 py-0.5 rounded-md">
                <Star className="w-3 h-3 fill-current" />+{test.bucket === "full" ? 30 : 15}
              </span>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
