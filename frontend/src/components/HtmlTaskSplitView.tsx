import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FileCode2,
  PenLine,
  RefreshCw,
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Clock,
  GripVertical,
  Eye,
  Type,
} from "lucide-react";
import { api, getAuthenticatedImageUrl } from "@/services/api";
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

  html, body {
    max-width: 100% !important;
    overflow-x: auto !important;
    word-break: break-word;
  }
  img, svg, canvas {
    max-width: 100% !important;
    height: auto;
  }
  table {
    max-width: 100% !important;
    display: block;
    overflow-x: auto;
  }
  [class*="split" i], [id*="split" i], [class*="workspace" i], [class*="container" i], main {
    display: block !important;
    width: 100% !important;
    max-width: 100% !important;
    height: auto !important;
    overflow-x: auto !important;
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
  // Mobile pane switcher: default to "split" (stacked) so Candidate Response Sheet is ALWAYS visible on phones
  const [mobilePane, setMobilePane] = useState<"split" | "prompt" | "editor">("split");
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);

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

    const path = normalizeApiPath(fileUrl);
    let lastErr: any = null;

    // Attempt 1 & 2: Authenticated Axios request with generous timeout for cold starts / mobile 4G
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await api.get<string>(path, {
          responseType: "text",
          timeout: 35000,
          transformResponse: [(data: string) => data],
        });
        const content = typeof res.data === "string" ? res.data : String(res.data ?? "");
        const trimmed = content.trim();
        if (trimmed && !trimmed.startsWith("English Life LMS Attachment")) {
          setRawHtml(content);
          setError(null);
          setLoading(false);
          return;
        }
        break;
      } catch (err: any) {
        lastErr = err;
        if (attempt === 0) {
          await new Promise((r) => window.setTimeout(r, 700));
        }
      }
    }

    // Attempt 3: Direct authenticated fetch fallback (bypasses axios transform edge cases)
    try {
      const directUrl = getAuthenticatedImageUrl(fileUrl);
      if (directUrl) {
        const resp = await fetch(directUrl, { credentials: "omit" });
        if (resp.ok) {
          const text = await resp.text();
          const trimmed = text.trim();
          if (trimmed && !trimmed.startsWith("English Life LMS Attachment")) {
            setRawHtml(text);
            setError(null);
            setLoading(false);
            return;
          }
        }
      }
    } catch (fetchErr) {
      lastErr = lastErr || fetchErr;
    }

    if (embeddedFallbackHtml) {
      setRawHtml(embeddedFallbackHtml);
      setError(null);
    } else {
      const rawDetail = lastErr?.response?.data?.detail;
      const cleanDetail =
        typeof rawDetail === "string"
          ? rawDetail
          : typeof rawDetail?.message === "string"
            ? rawDetail.message
            : "Could not load the HTML task file. Please tap Retry or refresh the page.";
      setError(cleanDetail);
      setRawHtml(null);
    }
    setLoading(false);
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
    <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] shadow-sm overflow-hidden flex flex-col">
      <div className="flex flex-col flex-1 min-h-0 overflow-hidden bg-[#FFFFFF]">
        {/* CLEAN WARM-LIGHT IELTS CDI TOP CONTROL BAR */}
        <div className="px-3 sm:px-4 py-2.5 bg-[#EFEAE0] text-[#1F242B] border-b border-[#E5DEC9] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          {/* Left: CDI Exam Badge + Task Mode */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="px-2 py-0.5 rounded-md bg-[#D97736] text-white text-[10px] font-extrabold tracking-wider uppercase shrink-0">
              IELTS CDI
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-[#1F242B] truncate">
                  {taskMode === "task2" ? "Writing Task 2" : "Writing Task 1"}
                </span>
                <span className="hidden sm:inline-flex text-[10px] font-bold px-2 py-0.5 rounded-md bg-[#FFFFFF] border border-[#E5DEC9] text-[#5A626A]">
                  {taskMode === "task2" ? "40m Locked Exam" : "20m Locked Exam"}
                </span>
              </div>
              {fileName && (
                <p className="text-[10px] text-[#5A626A] truncate max-w-[180px] sm:max-w-[260px] flex items-center gap-1">
                  <FileCode2 className="w-3 h-3 shrink-0 text-[#D97736]" />
                  <span className="truncate">{fileName}</span>
                </p>
              )}
            </div>
          </div>

          {/* Center: Locked IELTS Exam Countdown Timer (Student cannot pause or reset) */}
          <div className="flex items-center gap-1.5">
            <div
              className={`flex items-center gap-1.5 px-3 py-1 rounded-lg border font-mono text-xs sm:text-sm font-bold transition ${
                isUnderFiveMinutes
                  ? "bg-rose-50 border-rose-300 text-rose-700 animate-pulse"
                  : "bg-[#FFFFFF] border-[#E5DEC9] text-[#3F7A5E]"
              }`}
              title="Locked IELTS Exam Timer"
            >
              <Clock className="w-3.5 h-3.5 shrink-0 text-[#D97736]" />
              <span>{formatTimer(secondsLeft)}</span>
              <span className="text-[10px] uppercase tracking-wider opacity-75 ml-1">Locked</span>
            </div>
          </div>

          {/* Right: Contrast Theme + Text Size + Mobile Switch (Zero clutter / No Expand button) */}
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Contrast Switcher */}
            <div
              className="inline-flex items-center gap-1 bg-[#FFFFFF] border border-[#E5DEC9] rounded-lg px-1.5 py-1"
              title="CDI Contrast Theme"
            >
              <Eye className="w-3 h-3 text-[#5A626A] hidden sm:inline" />
              <button
                type="button"
                onClick={() => setContrast("white")}
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition ${
                  contrast === "white"
                    ? "bg-[#D97736] text-white"
                    : "text-[#5A626A] hover:text-[#1F242B]"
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
                    ? "bg-[#1F242B] text-yellow-300"
                    : "text-[#5A626A] hover:text-[#1F242B]"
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
                    ? "bg-[#EFEAE0] text-[#1F242B]"
                    : "text-[#5A626A] hover:text-[#1F242B]"
                }`}
                title="Soft Contrast"
              >
                Soft
              </button>
            </div>

            {/* Text Size Switcher */}
            <div
              className="inline-flex items-center gap-0.5 bg-[#FFFFFF] border border-[#E5DEC9] rounded-lg px-1.5 py-1"
              title="CDI Text Size"
            >
              <Type className="w-3 h-3 text-[#5A626A] hidden sm:inline mr-0.5" />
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
                      ? "bg-[#D97736] text-white"
                      : "text-[#5A626A] hover:text-[#1F242B]"
                  }`}
                >
                  {sz.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* MOBILE TOUCH-FRIENDLY VIEW SWITCHER (Visible on < 1024px) */}
        <div className="grid grid-cols-3 gap-1.5 p-2 bg-[#F7F4EE] border-b border-[#E5DEC9] lg:hidden">
          {(
            [
              { id: "split", label: "Both (Stacked)" },
              { id: "prompt", label: "Prompt" },
              { id: "editor", label: `Write (${wordCount}w)` },
            ] as const
          ).map((pane) => (
            <button
              key={pane.id}
              type="button"
              onClick={() => setMobilePane(pane.id)}
              className={`min-h-[40px] px-2 py-1.5 rounded-xl text-xs font-bold transition text-center ${
                mobilePane === pane.id
                  ? "bg-[#D97736] text-white shadow-xs"
                  : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
              }`}
            >
              {pane.label}
            </button>
          ))}
        </div>

        {/* TWO-PANE SPLIT-SCREEN BODY WITH DRAGGABLE CENTER SPLITTER */}
        <div
          ref={splitContainerRef}
          className="flex flex-col lg:flex-row relative w-full max-w-full min-w-0 lg:h-[680px]"
        >
          {/* LEFT PANE: HTML Question, Chart / SVG / Table */}
          <div
            style={isDesktop ? { flexBasis: `${leftPercent}%` } : undefined}
            className={`w-full max-w-full min-w-0 flex-col lg:min-h-0 lg:shrink-0 lg:grow-0 border-b lg:border-b-0 border-[#E5DEC9] ${
              mobilePane === "editor"
                ? "hidden lg:flex"
                : mobilePane === "prompt"
                  ? "flex h-[65vh] min-h-[380px] lg:h-auto"
                  : "flex h-[340px] sm:h-[400px] lg:h-auto"
            }`}
          >
            <div className="px-3.5 py-2 bg-[#F7F4EE] border-b border-[#E5DEC9] flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#1F242B] flex items-center gap-1.5 truncate">
                <BookOpen className="w-3.5 h-3.5 text-[#D97736] shrink-0" />
                <span className="truncate">Question &amp; Visual Prompt</span>
              </span>
              <button
                type="button"
                onClick={fetchHtml}
                disabled={loading}
                className="text-[11px] text-[#5A626A] hover:text-[#D97736] inline-flex items-center gap-1 transition shrink-0"
                title="Reload task content"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
                <span>Reload</span>
              </button>
            </div>

            <div className="flex-1 relative min-h-0 w-full max-w-full overflow-hidden bg-white">
              {/* Pointer-capture shield during drag so iframe doesn't swallow mousemove */}
              {isDraggingSplit && <div className="absolute inset-0 z-20 cursor-col-resize" />}

              {loading ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-[#5A626A] bg-[#FFFFFF]">
                  <Spinner className="w-5 h-5 text-[#D97736]" />
                  <span>Loading CDI task prompt &amp; visual...</span>
                </div>
              ) : error ? (
                <div className="p-6 flex flex-col items-center justify-center text-center gap-2.5 h-full bg-[#FDF1E8]">
                  <AlertCircle className="w-6 h-6 text-[#D97736]" />
                  <p className="text-xs text-[#1F242B] max-w-sm">{error}</p>
                  <button
                    type="button"
                    onClick={fetchHtml}
                    className="px-3.5 py-1.5 rounded-lg bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-semibold transition"
                  >
                    Retry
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
                  className="w-full max-w-full h-full border-0 bg-white block"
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
            className={`hidden lg:flex w-2.5 shrink-0 cursor-col-resize items-center justify-center border-x border-[#E5DEC9] transition-colors ${
              isDraggingSplit
                ? "bg-[#D97736] text-white"
                : "bg-[#EFEAE0] hover:bg-[#FDF1E8] text-[#5A626A] hover:text-[#D97736]"
            }`}
          >
            <GripVertical className="w-3.5 h-3.5" />
          </div>

          {/* RIGHT PANE: Candidate Response Sheet */}
          <div
            style={isDesktop ? { flexBasis: `${100 - leftPercent}%` } : undefined}
            className={`w-full max-w-full min-w-0 flex-col lg:flex-1 lg:min-h-0 select-text ${editorSurfaceClasses} ${
              mobilePane === "prompt" ? "hidden lg:flex" : "flex"
            }`}
          >
            <div className="px-3.5 py-2 bg-[#F7F4EE] border-b border-[#E5DEC9] flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#1F242B] flex items-center gap-1.5 truncate">
                <PenLine className="w-3.5 h-3.5 text-[#D97736] shrink-0" />
                <span className="truncate">Candidate Response Sheet</span>
              </span>
              <span className="text-[10px] font-semibold text-[#3F7A5E] shrink-0">
                Draft Auto-Saved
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
                className={`flex-1 w-full max-w-full min-h-[260px] sm:min-h-[300px] rounded-xl border p-3.5 sm:p-4 leading-relaxed resize-y lg:resize-none focus:outline-none focus:ring-2 focus:ring-[#D97736]/40 focus:border-[#D97736] transition disabled:opacity-60 font-sans ${editorThemeClasses} ${editorFontSizeClass}`}
              />
            </div>

            {/* CDI Bottom Status Bar with Live Word Count */}
            <div className="px-3.5 py-2.5 bg-[#F7F4EE] border-t border-[#E5DEC9] flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
              <div className="flex items-center gap-2 font-mono">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-bold transition ${
                    reachedTarget
                      ? "bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]"
                      : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
                  }`}
                >
                  {reachedTarget && <CheckCircle2 className="w-3.5 h-3.5" />}
                  <span>Words: {wordCount}</span>
                  <span className="font-normal opacity-75">/ {effectiveTargetWords}+</span>
                </span>
              </div>
              <span className="text-[11px] text-[#5A626A]">
                Instant AI Feedback upon submit
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default HtmlTaskSplitView;
