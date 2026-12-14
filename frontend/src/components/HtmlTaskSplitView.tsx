import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FileCode2,
  Maximize2,
  Minimize2,
  PenLine,
  RefreshCw,
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  RotateCcw,
  GripVertical,
  Eye,
  Type,
} from "lucide-react";
import { api } from "@/services/api";
import { useAuth } from "@/hooks/useAuth";
import { Spinner } from "@/components/ui";

type CdiContrast = "white" | "yellow-black" | "blue-white";
type CdiTextSize = "standard" | "large" | "xl";
type CdiTaskMode = "task1" | "task2";

interface HtmlTaskSplitViewProps {
  fileUrl: string;
  fileName?: string | null;
  assignmentTitle?: string | null;
  assignmentDescription?: string | null;
  studentName?: string | null;
  value: string;
  onChange: (nextValue: string) => void;
  disabled?: boolean;
  targetWords?: number;
}

function extractEmbeddedHtmlFromDescription(description?: string | null): string | null {
  const raw = (description || "").trim();
  if (!raw.startsWith("[") && !raw.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(raw);
    const blocks = Array.isArray(parsed) ? parsed : [parsed];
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
}

function detectInitialTaskMode(fileName?: string | null, title?: string | null): CdiTaskMode {
  const combined = `${fileName || ""} ${title || ""}`.toLowerCase();
  if (
    combined.includes("task 2") ||
    combined.includes("task_2") ||
    combined.includes("task2") ||
    combined.includes("essay") ||
    combined.includes("250")
  ) {
    return "task2";
  }
  return "task1";
}

function formatTimer(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Neutralizes any anti-cheat lockouts, tab-switch/blur listeners, fullscreen traps,
 * copy/cut/paste blocks, or invigilator unlock modals inside uploaded CDI HTML templates,
 * hides duplicate embedded writing textareas, and listens for live CDI contrast/text-size
 * messages from the parent workspace.
 */
function sanitizeHtmlForSplitPane(
  rawHtml: string,
  initialContrast: CdiContrast,
  initialSize: CdiTextSize,
  candidateName: string
): string {
  const safeCandidateName = JSON.stringify(candidateName || "Candidate");
  const neutralizerScript = `
<script data-lms-neutralizer="true">
(function () {
  var BLOCKED_EVENTS = {
    visibilitychange: true,
    webkitvisibilitychange: true,
    mozvisibilitychange: true,
    msvisibilitychange: true,
    blur: true,
    focusout: true,
    pagehide: true,
    beforeunload: true,
    fullscreenchange: true,
    webkitfullscreenchange: true,
    mozfullscreenchange: true,
    MSFullscreenChange: true,
    contextmenu: true,
    copy: true,
    cut: true,
    paste: true
  };

  function wrapAddEventListener(target) {
    if (!target || !target.addEventListener) return;
    var orig = target.addEventListener;
    target.addEventListener = function (type, listener, options) {
      if (typeof type === "string" && BLOCKED_EVENTS[type.toLowerCase()]) {
        return;
      }
      return orig.call(this, type, listener, options);
    };
  }

  wrapAddEventListener(window);
  wrapAddEventListener(document);
  if (typeof EventTarget !== "undefined" && EventTarget.prototype) {
    wrapAddEventListener(EventTarget.prototype);
  }

  try {
    Object.defineProperty(document, "hidden", { get: function () { return false; }, configurable: true });
    Object.defineProperty(document, "visibilityState", { get: function () { return "visible"; }, configurable: true });
  } catch (e) {}

  try {
    window.onblur = null;
    window.onbeforeunload = null;
    document.onvisibilitychange = null;
    document.oncontextmenu = null;
    document.oncopy = null;
    document.oncut = null;
    document.onpaste = null;
    Object.defineProperty(window, "onblur", { set: function () {}, get: function () { return null; }, configurable: true });
    Object.defineProperty(document, "onvisibilitychange", { set: function () {}, get: function () { return null; }, configurable: true });
  } catch (e) {}

  if (typeof Element !== "undefined" && Element.prototype) {
    Element.prototype.requestFullscreen = function () { return Promise.resolve(); };
    if ("webkitRequestFullscreen" in Element.prototype) {
      Element.prototype.webkitRequestFullscreen = function () { return Promise.resolve(); };
    }
  }

  window.alert = function () {};
  window.confirm = function () { return true; };
  window.prompt = function () { return null; };

  function applyCdiAppearance(contrast, textSize) {
    var root = document.documentElement;
    if (!root) return;
    root.setAttribute("data-cdi-contrast", contrast || "white");
    root.setAttribute("data-cdi-size", textSize || "standard");
  }

  window.addEventListener("message", function (ev) {
    if (ev && ev.data && ev.data.type === "LMS_CDI_THEME") {
      applyCdiAppearance(ev.data.contrast, ev.data.textSize);
    }
  });

  function cleanupEmbeddedChrome() {
    applyCdiAppearance("${initialContrast}", "${initialSize}");

    var candidateName = ${safeCandidateName};

    // Prefill candidate name fields & display labels from logged-in student profile
    try {
      document.querySelectorAll(
        "#candidate-name, #student-name, #name-input, input[name*='name' i], input[id*='candidate' i], #login-overlay input[type='text']"
      ).forEach(function (inp) {
        if (inp && "value" in inp && !inp.value) {
          inp.value = candidateName;
        }
      });
      document.querySelectorAll(
        "#display-name, #candidate-display, #header-candidate-name, .candidate-name"
      ).forEach(function (el) {
        if (el && !el.textContent.trim()) {
          el.textContent = candidateName;
        }
      });
    } catch (e) {}

    // Auto-hide login overlay, cheat-lock overlay, and any anti-cheat / invigilator lock screens
    var lockSelectors = [
      "#login-overlay",
      "#cheat-lock-overlay",
      "[id*='login-overlay' i]",
      "[class*='login-overlay' i]",
      "[id*='start-overlay' i]",
      "[class*='start-overlay' i]",
      "[id*='cheat-lock' i]",
      "[class*='cheat-lock' i]",
      "[id*='lock' i]",
      "[class*='lock-screen' i]",
      "[class*='lockscreen' i]",
      "[id*='invigilator' i]",
      "[class*='invigilator' i]",
      "[id*='anti-cheat' i]",
      "[class*='anti-cheat' i]",
      "[id*='anticheat' i]",
      "[class*='anticheat' i]",
      "[id*='cheat' i]",
      "[id*='violation' i]",
      "[class*='violation' i]",
      "[id*='security-overlay' i]",
      "[class*='security-overlay' i]",
      "[id*='unlock' i]",
      "[class*='unlock-modal' i]"
    ];
    try {
      document.querySelectorAll(lockSelectors.join(",")).forEach(function (el) {
        el.style.setProperty("display", "none", "important");
        el.style.setProperty("visibility", "hidden", "important");
        el.style.setProperty("pointer-events", "none", "important");
      });
    } catch (e) {}

    // Ensure the main exam prompt/workspace container is immediately visible & unblurred
    try {
      document.querySelectorAll(
        "#exam-container, #exam-workspace, #main-content, #workspace, #test-container, .exam-container, .exam-workspace, main"
      ).forEach(function (el) {
        if (!el) return;
        el.classList.remove("hidden", "d-none", "blurred", "blur", "locked");
        if (el.style) {
          if (el.style.display === "none") el.style.display = "block";
          el.style.filter = "none";
          el.style.pointerEvents = "auto";
        }
      });
      if (document.body) {
        document.body.classList.remove("locked", "overflow-hidden");
        document.body.style.filter = "none";
      }
    } catch (e) {}

    // Prevent any residual login form submission from reloading/blocking the iframe
    try {
      document.querySelectorAll("#login-overlay form, [id*='login' i] form").forEach(function (f) {
        f.onsubmit = function (ev) {
          if (ev && ev.preventDefault) ev.preventDefault();
          return false;
        };
      });
    } catch (e) {}

    // Hide duplicate embedded right-side writing panes/textareas from CDI templates
    try {
      var textareas = document.querySelectorAll("textarea");
      textareas.forEach(function (ta) {
        var pane = ta.closest(
          "[class*='right' i], [id*='right' i], [class*='editor' i], [id*='editor' i], [class*='writing' i], [id*='writing' i], [class*='answer' i], [id*='answer' i], [class*='response' i], [id*='response' i]"
        );
        if (pane && pane !== document.body && pane !== document.documentElement) {
          var hasVisual = pane.querySelector("img, svg, canvas, table");
          if (!hasVisual) {
            pane.style.setProperty("display", "none", "important");
          } else {
            ta.style.setProperty("display", "none", "important");
          }
        } else {
          ta.style.setProperty("display", "none", "important");
        }
      });

      document.querySelectorAll(
        "[class*='left' i], [id*='left' i], [class*='prompt' i], [id*='prompt' i], [class*='question' i], [id*='question' i], [class*='task-pane' i]"
      ).forEach(function (el) {
        if (el && el.style) {
          el.style.width = "100%";
          el.style.maxWidth = "100%";
          el.style.flex = "1 1 100%";
        }
      });

      document.querySelectorAll("[class*='resizer' i], [id*='resizer' i], [class*='divider' i], [class*='gutter' i]").forEach(function (el) {
        el.style.setProperty("display", "none", "important");
      });
    } catch (e) {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", cleanupEmbeddedChrome);
  } else {
    cleanupEmbeddedChrome();
  }
  window.addEventListener("load", cleanupEmbeddedChrome);
  setTimeout(cleanupEmbeddedChrome, 250);
  setTimeout(cleanupEmbeddedChrome, 900);
})();
</script>
<style data-lms-split-style="true">
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    overflow-x: hidden !important;
    overflow-y: auto !important;
    height: auto !important;
    min-height: 100% !important;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  body {
    padding: 18px !important;
    box-sizing: border-box !important;
    line-height: 1.65;
  }
  html[data-cdi-size="standard"] body { font-size: 14px !important; }
  html[data-cdi-size="large"] body { font-size: 16px !important; }
  html[data-cdi-size="xl"] body { font-size: 18px !important; }

  html[data-cdi-contrast="white"], html[data-cdi-contrast="white"] body {
    background: #ffffff !important;
    color: #111827 !important;
  }
  html[data-cdi-contrast="yellow-black"], html[data-cdi-contrast="yellow-black"] body {
    background: #09090b !important;
    color: #fde047 !important;
  }
  html[data-cdi-contrast="yellow-black"] p,
  html[data-cdi-contrast="yellow-black"] li,
  html[data-cdi-contrast="yellow-black"] h1,
  html[data-cdi-contrast="yellow-black"] h2,
  html[data-cdi-contrast="yellow-black"] h3,
  html[data-cdi-contrast="yellow-black"] h4,
  html[data-cdi-contrast="yellow-black"] span,
  html[data-cdi-contrast="yellow-black"] td,
  html[data-cdi-contrast="yellow-black"] th,
  html[data-cdi-contrast="yellow-black"] div {
    color: #fde047 !important;
    border-color: #3f3f46 !important;
  }
  html[data-cdi-contrast="yellow-black"] img,
  html[data-cdi-contrast="yellow-black"] svg,
  html[data-cdi-contrast="yellow-black"] canvas {
    background: #ffffff;
    border-radius: 8px;
    padding: 4px;
  }
  html[data-cdi-contrast="blue-white"], html[data-cdi-contrast="blue-white"] body {
    background: #f0f7ff !important;
    color: #1e3a8a !important;
  }
  html[data-cdi-contrast="blue-white"] p,
  html[data-cdi-contrast="blue-white"] li,
  html[data-cdi-contrast="blue-white"] h1,
  html[data-cdi-contrast="blue-white"] h2,
  html[data-cdi-contrast="blue-white"] h3,
  html[data-cdi-contrast="blue-white"] td,
  html[data-cdi-contrast="blue-white"] th {
    color: #1e3a8a !important;
  }

  img, svg, canvas, table {
    max-width: 100% !important;
    height: auto;
  }
  [class*="split" i], [id*="split" i], [class*="workspace" i], [class*="container" i], main {
    display: block !important;
    width: 100% !important;
    max-width: 100% !important;
    height: auto !important;
    overflow: visible !important;
  }
  #login-overlay, #cheat-lock-overlay,
  [id*="login-overlay" i], [class*="login-overlay" i],
  [id*="cheat-lock" i], [class*="cheat-lock" i],
  [id*="start-overlay" i], [class*="start-overlay" i],
  [id*="lock" i], [class*="lock-screen" i], [class*="lockscreen" i], [id*="invigilator" i], [class*="invigilator" i] {
    display: none !important;
    visibility: hidden !important;
    pointer-events: none !important;
  }
</style>`;

  let cleaned = rawHtml
    .replace(/\sonblur\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\soncontextmenu\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\soncopy\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\soncut\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\sonpaste\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\sonbeforeunload\s*=\s*("[^"]*"|'[^']*')/gi, "");

  if (/<head[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<head[^>]*>/i, (match) => `${match}\n${neutralizerScript}`);
  }
  if (/<html[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<html[^>]*>/i, (match) => `${match}\n<head>${neutralizerScript}</head>`);
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8" />${neutralizerScript}</head><body>${cleaned}</body></html>`;
}

function normalizeApiPath(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
    return rawUrl;
  }
  if (rawUrl.startsWith("/api/v1/")) {
    return rawUrl.slice("/api/v1".length);
  }
  if (rawUrl.startsWith("/api/")) {
    return rawUrl.slice("/api".length);
  }
  return rawUrl;
}

export const HtmlTaskSplitView: React.FC<HtmlTaskSplitViewProps> = ({
  fileUrl,
  fileName,
  assignmentTitle,
  assignmentDescription,
  studentName,
  value,
  onChange,
  disabled = false,
  targetWords,
}) => {
  const { user } = useAuth();
  const resolvedCandidateName = studentName || user?.full_name || "Candidate";
  const embeddedFallbackHtml = useMemo(
    () => extractEmbeddedHtmlFromDescription(assignmentDescription),
    [assignmentDescription]
  );
  const [rawHtml, setRawHtml] = useState<string | null>(embeddedFallbackHtml);
  const [loading, setLoading] = useState(!embeddedFallbackHtml);
  const [error, setError] = useState<string | null>(null);

  // CDI Interface Controls (with crash-proof localStorage timer persistence)
  const timerStorageKey = `lms_cdi_timer_${fileUrl || assignmentTitle || "default"}`;
  const [taskMode, setTaskMode] = useState<CdiTaskMode>(() =>
    detectInitialTaskMode(fileName, assignmentTitle)
  );
  const [secondsLeft, setSecondsLeft] = useState<number>(() => {
    const defaultSec = detectInitialTaskMode(fileName, assignmentTitle) === "task2" ? 40 * 60 : 20 * 60;
    try {
      const saved = localStorage.getItem(timerStorageKey);
      if (saved) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 60 * 60) {
          return parsed;
        }
      }
    } catch {
      // ignore storage errors
    }
    return defaultSec;
  });
  const [timerRunning, setTimerRunning] = useState(true);
  const [contrast, setContrast] = useState<CdiContrast>("white");
  const [textSize, setTextSize] = useState<CdiTextSize>("standard");
  const [isExpanded, setIsExpanded] = useState(false);
  const [mobilePane, setMobilePane] = useState<"split" | "prompt" | "editor">("split");

  // Draggable Center Splitter (25%–75% on desktop)
  const [leftPercent, setLeftPercent] = useState(50);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const effectiveTargetWords = targetWords ?? (taskMode === "task2" ? 250 : 150);

  // Countdown Timer (strictly non-blocking, autosaved every tick)
  useEffect(() => {
    if (!timerRunning || disabled) return;
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        const next = prev > 0 ? prev - 1 : 0;
        try {
          localStorage.setItem(timerStorageKey, String(next));
        } catch {
          // ignore
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning, disabled, timerStorageKey]);

  const handleSwitchTaskMode = (nextMode: CdiTaskMode) => {
    setTaskMode(nextMode);
    const nextSec = nextMode === "task2" ? 40 * 60 : 20 * 60;
    setSecondsLeft(nextSec);
    try {
      localStorage.setItem(timerStorageKey, String(nextSec));
    } catch {
      // ignore
    }
    setTimerRunning(true);
  };

  const fetchHtml = useCallback(async () => {
    if (embeddedFallbackHtml) {
      setRawHtml(embeddedFallbackHtml);
      setError(null);
      setLoading(false);
    } else {
      setLoading(true);
      setError(null);
    }
    try {
      const path = normalizeApiPath(fileUrl);
      const res = await api.get<string>(path, {
        responseType: "text",
        timeout: 15000,
        transformResponse: [(data: string) => data],
      });
      const content = typeof res.data === "string" ? res.data : String(res.data ?? "");
      const trimmed = content.trim();
      if (!trimmed || trimmed.startsWith("English Life LMS Attachment")) {
        if (embeddedFallbackHtml) {
          setRawHtml(embeddedFallbackHtml);
        } else {
          setError(
            "The HTML task content could not be retrieved from storage. Please ask your teacher to re-upload the .html file once so it is saved permanently."
          );
          setRawHtml(null);
        }
      } else {
        setRawHtml(content);
      }
    } catch (err: any) {
      if (embeddedFallbackHtml) {
        setRawHtml(embeddedFallbackHtml);
        setError(null);
      } else {
        const rawDetail = err?.response?.data?.detail;
        const cleanDetail =
          typeof rawDetail === "string"
            ? rawDetail
            : typeof rawDetail?.message === "string"
              ? rawDetail.message
              : "Could not load the HTML task file. Please try again.";
        setError(cleanDetail);
      }
    } finally {
      setLoading(false);
    }
  }, [fileUrl, embeddedFallbackHtml]);

  useEffect(() => {
    fetchHtml();
  }, [fetchHtml]);

  const sanitizedSrcDoc = useMemo(() => {
    if (!rawHtml) return "";
    return sanitizeHtmlForSplitPane(rawHtml, contrast, textSize, resolvedCandidateName);
  }, [rawHtml, resolvedCandidateName]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync contrast & text size live to the iframe without reloading it
  useEffect(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: "LMS_CDI_THEME", contrast, textSize },
        "*"
      );
    } catch {}
  }, [contrast, textSize]);

  // Smooth desktop horizontal drag resizing (25%–75%)
  useEffect(() => {
    if (!isDraggingSplit) return;

    const handleMove = (e: MouseEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.max(25, Math.min(75, rawPct));
      setLeftPercent(clamped);
    };

    const handleUp = () => {
      setIsDraggingSplit(false);
    };

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [isDraggingSplit]);

  const wordCount = useMemo(() => {
    const trimmed = value.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [value]);

  const reachedTarget = wordCount >= effectiveTargetWords;
  const isUnderFiveMinutes = secondsLeft <= 300;

  // Theme classes for Right Pane (Candidate Response Sheet)
  const editorThemeClasses =
    contrast === "yellow-black"
      ? "bg-[#09090b] text-[#fde047] placeholder:text-yellow-200/40 border-zinc-700"
      : contrast === "blue-white"
        ? "bg-[#f0f7ff] text-[#1e3a8a] placeholder:text-blue-900/40 border-blue-200"
        : "bg-white text-zinc-900 placeholder:text-zinc-400 border-zinc-300";

  const editorSurfaceClasses =
    contrast === "yellow-black"
      ? "bg-[#09090b] text-[#fde047]"
      : contrast === "blue-white"
        ? "bg-[#e6f0ff] text-[#1e3a8a]"
        : "bg-zinc-50 text-zinc-900";

  const editorFontSizeClass =
    textSize === "xl" ? "text-[18px]" : textSize === "large" ? "text-[16px]" : "text-[14px]";

  return (
    <div
      className={
        isExpanded
          ? "fixed inset-0 z-50 bg-zinc-950/95 flex flex-col p-2 sm:p-3"
          : "rounded-2xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-[#131B2E] shadow-md overflow-hidden flex flex-col"
      }
    >
      <div className="flex flex-col flex-1 min-h-0 rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
        {/* AUTHENTIC CDI TOP CONTROL BAR */}
        <div className="px-3 sm:px-4 py-2.5 bg-slate-900 text-slate-100 border-b border-slate-700 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          {/* Left: CDI Exam Badge + Task Mode */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-extrabold tracking-wider uppercase shrink-0">
              IELTS CDI
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-white truncate">
                  {taskMode === "task2" ? "Writing Task 2" : "Writing Task 1"}
                </span>
                <div className="hidden sm:inline-flex items-center rounded-md bg-slate-800 p-0.5 border border-slate-700 text-[10px] font-semibold">
                  <button
                    type="button"
                    onClick={() => handleSwitchTaskMode("task1")}
                    className={`px-1.5 py-0.5 rounded transition ${
                      taskMode === "task1" ? "bg-indigo-600 text-white" : "text-slate-300 hover:text-white"
                    }`}
                  >
                    T1 (20m)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchTaskMode("task2")}
                    className={`px-1.5 py-0.5 rounded transition ${
                      taskMode === "task2" ? "bg-indigo-600 text-white" : "text-slate-300 hover:text-white"
                    }`}
                  >
                    T2 (40m)
                  </button>
                </div>
              </div>
              {fileName && (
                <p className="text-[10px] text-slate-400 truncate max-w-[180px] sm:max-w-[260px] flex items-center gap-1">
                  <FileCode2 className="w-3 h-3 shrink-0" />
                  <span className="truncate">{fileName}</span>
                </p>
              )}
            </div>
          </div>

          {/* Center: Non-Blocking Countdown Timer */}
          <div className="flex items-center gap-1.5">
            <div
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-mono text-xs sm:text-sm font-bold transition ${
                isUnderFiveMinutes
                  ? "bg-rose-950/90 border-rose-500 text-rose-300 animate-pulse"
                  : "bg-slate-800 border-slate-700 text-emerald-300"
              }`}
              title="Non-blocking CDI countdown timer"
            >
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>{formatTimer(secondsLeft)}</span>
            </div>
            <button
              type="button"
              onClick={() => setTimerRunning((prev) => !prev)}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition"
              title={timerRunning ? "Pause timer" : "Resume timer"}
            >
              {timerRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => {
                setSecondsLeft(taskMode === "task2" ? 40 * 60 : 20 * 60);
                setTimerRunning(true);
              }}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition"
              title="Reset timer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Right: Contrast Theme + Text Size + Expand + Mobile Switch */}
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Contrast Switcher */}
            <div
              className="inline-flex items-center gap-1 bg-slate-800 border border-slate-700 rounded-lg px-1.5 py-1"
              title="CDI Contrast Theme"
            >
              <Eye className="w-3 h-3 text-slate-400 hidden sm:inline" />
              <button
                type="button"
                onClick={() => setContrast("white")}
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition ${
                  contrast === "white"
                    ? "bg-white text-zinc-900 shadow-2xs"
                    : "text-slate-300 hover:text-white"
                }`}
                title="Black on White"
              >
                B/W
              </button>
              <button
                type="button"
                onClick={() => setContrast("yellow-black")}
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition ${
                  contrast === "yellow-black"
                    ? "bg-yellow-400 text-zinc-950 shadow-2xs"
                    : "text-slate-300 hover:text-yellow-300"
                }`}
                title="Yellow on Black"
              >
                Y/B
              </button>
              <button
                type="button"
                onClick={() => setContrast("blue-white")}
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition ${
                  contrast === "blue-white"
                    ? "bg-sky-200 text-blue-950 shadow-2xs"
                    : "text-slate-300 hover:text-sky-200"
                }`}
                title="Blue on White"
              >
                Bl/W
              </button>
            </div>

            {/* Text Size Switcher */}
            <div
              className="inline-flex items-center gap-0.5 bg-slate-800 border border-slate-700 rounded-lg px-1.5 py-1"
              title="CDI Text Size"
            >
              <Type className="w-3 h-3 text-slate-400 hidden sm:inline mr-0.5" />
              {(
                [
                  { id: "standard", label: "Std" },
                  { id: "large", label: "Lg" },
                  { id: "xl", label: "XL" },
                ] as const
              ).map((sz) => (
                <button
                  key={sz.id}
                  type="button"
                  onClick={() => setTextSize(sz.id)}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition ${
                    textSize === sz.id
                      ? "bg-indigo-600 text-white"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  {sz.label}
                </button>
              ))}
            </div>

            {/* Mobile Pane Switcher */}
            <div className="flex lg:hidden items-center rounded-lg bg-slate-800 border border-slate-700 p-0.5 text-[10px] font-bold">
              {(["prompt", "editor", "split"] as const).map((pane) => (
                <button
                  key={pane}
                  type="button"
                  onClick={() => setMobilePane(pane)}
                  className={`px-2 py-0.5 rounded transition ${
                    mobilePane === pane ? "bg-indigo-600 text-white" : "text-slate-300"
                  }`}
                >
                  {pane === "prompt" ? "Task" : pane === "editor" ? "Write" : "Both"}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setIsExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition"
              title={isExpanded ? "Exit full screen" : "Expand CDI workspace"}
            >
              {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              <span className="hidden md:inline">{isExpanded ? "Exit" : "Expand"}</span>
            </button>
          </div>
        </div>

        {/* TWO-PANE SPLIT-SCREEN BODY WITH DRAGGABLE CENTER SPLITTER */}
        <div
          ref={splitContainerRef}
          className={`flex flex-col lg:flex-row relative select-none ${
            isExpanded ? "flex-1 min-h-0" : "min-h-[580px] lg:h-[680px]"
          }`}
        >
          {/* LEFT PANE: HTML Question, Chart / SVG / Table */}
          <div
            style={{ flexBasis: `${leftPercent}%` }}
            className={`flex flex-col min-h-[340px] lg:min-h-0 lg:shrink-0 lg:grow-0 border-b lg:border-b-0 border-zinc-200 dark:border-zinc-800 ${
              mobilePane === "editor" ? "hidden lg:flex" : "flex"
            }`}
          >
            <div className="px-3.5 py-2 bg-zinc-100 dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-indigo-500" />
                Question &amp; Visual Prompt
              </span>
              <button
                type="button"
                onClick={fetchHtml}
                disabled={loading}
                className="text-[11px] text-zinc-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400 inline-flex items-center gap-1 transition"
                title="Reload task content"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
                <span>Reload</span>
              </button>
            </div>

            <div className="flex-1 relative min-h-[300px] overflow-hidden bg-white">
              {/* Pointer-capture shield during drag so iframe doesn't swallow mousemove */}
              {isDraggingSplit && <div className="absolute inset-0 z-20 cursor-col-resize" />}

              {loading ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-zinc-500 bg-white dark:bg-zinc-900">
                  <Spinner className="w-5 h-5 text-indigo-600" />
                  <span>Loading CDI task prompt &amp; visual...</span>
                </div>
              ) : error ? (
                <div className="p-6 flex flex-col items-center justify-center text-center gap-2.5 h-full bg-rose-50/40 dark:bg-rose-950/20">
                  <AlertCircle className="w-6 h-6 text-rose-500" />
                  <p className="text-xs text-rose-700 dark:text-rose-300 max-w-sm">{error}</p>
                  <button
                    type="button"
                    onClick={fetchHtml}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition"
                  >
                    Try Again
                  </button>
                </div>
              ) : (
                <iframe
                  ref={iframeRef}
                  title={fileName || "IELTS CDI Writing Task"}
                  srcDoc={sanitizedSrcDoc}
                  sandbox="allow-scripts allow-forms allow-modals allow-popups"
                  onLoad={() => {
                    try {
                      iframeRef.current?.contentWindow?.postMessage(
                        { type: "LMS_CDI_THEME", contrast, textSize },
                        "*"
                      );
                    } catch {}
                  }}
                  className="w-full h-full min-h-[340px] border-0 bg-white"
                />
              )}
            </div>
          </div>

          {/* DRAGGABLE CENTER SPLITTER (Desktop Only) */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize task and response panes"
            onMouseDown={(e) => {
              e.preventDefault();
              setIsDraggingSplit(true);
            }}
            onDoubleClick={() => setLeftPercent(50)}
            title="Drag to resize panes (double-click to reset 50/50)"
            className={`hidden lg:flex w-2.5 shrink-0 cursor-col-resize items-center justify-center border-x border-zinc-200 dark:border-zinc-800 transition-colors ${
              isDraggingSplit
                ? "bg-indigo-500 text-white"
                : "bg-zinc-100 hover:bg-indigo-100 dark:bg-zinc-900 dark:hover:bg-indigo-950/60 text-zinc-400 hover:text-indigo-600"
            }`}
          >
            <GripVertical className="w-3.5 h-3.5" />
          </div>

          {/* RIGHT PANE: Candidate Response Sheet */}
          <div
            style={{ flexBasis: `${100 - leftPercent}%` }}
            className={`flex flex-col flex-1 min-h-[340px] lg:min-h-0 select-text ${editorSurfaceClasses} ${
              mobilePane === "prompt" ? "hidden lg:flex" : "flex"
            }`}
          >
            <div className="px-3.5 py-2 bg-zinc-100 dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
                <PenLine className="w-3.5 h-3.5 text-violet-500" />
                Candidate Response Sheet
              </span>
              <span className="text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">
                Free Writing · No Screen Lock
              </span>
            </div>

            <div className="flex-1 p-3 sm:p-4 flex flex-col min-h-0">
              <textarea
                value={value}
                onChange={(e) => onChange(e.target.value)}
                disabled={disabled}
                spellCheck={false}
                autoCorrect="off"
                autoComplete="off"
                autoCapitalize="off"
                data-gramm="false"
                data-gramm_editor="false"
                data-enable-grammarly="false"
                placeholder={
                  taskMode === "task2"
                    ? "Write your Task 2 essay here (aim for at least 250 words)..."
                    : "Write your Task 1 response here (aim for at least 150 words)..."
                }
                className={`flex-1 w-full min-h-[280px] rounded-xl border p-4 leading-relaxed resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500 transition disabled:opacity-60 font-sans ${editorThemeClasses} ${editorFontSizeClass}`}
              />
            </div>

            {/* CDI Bottom Status Bar with Live Word Count */}
            <div className="px-3.5 py-2 bg-zinc-100 dark:bg-zinc-900 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
              <div className="flex items-center gap-2 font-mono">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-bold transition ${
                    reachedTarget
                      ? "bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800"
                      : "bg-white dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700"
                  }`}
                >
                  {reachedTarget && <CheckCircle2 className="w-3.5 h-3.5" />}
                  <span>Words: {wordCount}</span>
                  <span className="font-normal opacity-75">/ {effectiveTargetWords}+</span>
                </span>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Instant AI Feedback, Grammar &amp; Vocabulary upon submit
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default HtmlTaskSplitView;
