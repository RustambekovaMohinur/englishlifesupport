import React, { useEffect, useMemo, useState } from "react";
import {
  FileCode2,
  Maximize2,
  Minimize2,
  PenLine,
  RefreshCw,
  AlertCircle,
  Columns2,
  BookOpen,
  CheckCircle2,
} from "lucide-react";
import { api } from "@/services/api";
import { Spinner } from "@/components/ui";

interface HtmlTaskSplitViewProps {
  fileUrl: string;
  fileName?: string | null;
  value: string;
  onChange: (nextValue: string) => void;
  disabled?: boolean;
  targetWords?: number;
}

/**
 * Neutralizes any anti-cheat lockouts, tab-switch/blur listeners, fullscreen traps,
 * or invigilator unlock modals inside uploaded CDI HTML templates, and hides
 * duplicate embedded writing textareas so the left pane cleanly displays the
 * task prompt & chart while the right pane provides the platform's own editor.
 */
function sanitizeHtmlForSplitPane(rawHtml: string): string {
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

  function cleanupEmbeddedChrome() {
    // Remove any anti-cheat lock screens or invigilator overlays
    var lockSelectors = [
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
      "[class*='security-overlay' i]"
    ];
    try {
      document.querySelectorAll(lockSelectors.join(",")).forEach(function (el) {
        el.style.setProperty("display", "none", "important");
      });
    } catch (e) {}

    // If the HTML template itself is a 2-pane CDI writing layout with its own right-side textarea pane,
    // hide the duplicate embedded editor pane so the left pane expands cleanly to show the prompt & chart.
    try {
      var textareas = document.querySelectorAll("textarea");
      textareas.forEach(function (ta) {
        var pane = ta.closest(
          "[class*='right' i], [id*='right' i], [class*='editor' i], [id*='editor' i], [class*='writing' i], [id*='writing' i], [class*='answer' i], [id*='answer' i], [class*='response' i], [id*='response' i]"
        );
        if (pane && pane !== document.body && pane !== document.documentElement) {
          // Only hide if the pane does NOT also contain the main prompt image/svg/canvas/table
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

      // Expand any left/prompt pane to full width inside our left split column
      document.querySelectorAll(
        "[class*='left' i], [id*='left' i], [class*='prompt' i], [id*='prompt' i], [class*='question' i], [id*='question' i], [class*='task-pane' i]"
      ).forEach(function (el) {
        if (el && el.style) {
          el.style.width = "100%";
          el.style.maxWidth = "100%";
          el.style.flex = "1 1 100%";
        }
      });

      // Hide any split divider/resizer handle from the original template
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
  setTimeout(cleanupEmbeddedChrome, 1000);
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
    background: #ffffff !important;
    color: #18181b;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  body {
    padding: 16px !important;
    box-sizing: border-box !important;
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
  [id*="lock" i], [class*="lock-screen" i], [class*="lockscreen" i], [id*="invigilator" i], [class*="invigilator" i] {
    display: none !important;
    visibility: hidden !important;
    pointer-events: none !important;
  }
</style>`;

  // Strip inline event attributes that trigger blur/visibility lockouts
  let cleaned = rawHtml
    .replace(/\sonblur\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\soncontextmenu\s*=\s*("[^"]*"|'[^']*')/gi, "")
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
  value,
  onChange,
  disabled = false,
  targetWords = 150,
}) => {
  const [rawHtml, setRawHtml] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [mobilePane, setMobilePane] = useState<"split" | "prompt" | "editor">("split");

  const fetchHtml = async () => {
    setLoading(true);
    setError(null);
    try {
      const path = normalizeApiPath(fileUrl);
      const res = await api.get<string>(path, {
        responseType: "text",
        transformResponse: [(data: string) => data],
      });
      setRawHtml(typeof res.data === "string" ? res.data : String(res.data ?? ""));
    } catch (err: any) {
      setError(err?.response?.data?.detail || "Could not load the HTML task file. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHtml();
  }, [fileUrl]);

  const sanitizedSrcDoc = useMemo(() => {
    if (!rawHtml) return "";
    return sanitizeHtmlForSplitPane(rawHtml);
  }, [rawHtml]);

  const wordCount = useMemo(() => {
    const trimmed = value.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [value]);

  const charCount = value.length;
  const reachedTarget = wordCount >= targetWords;

  return (
    <div
      className={
        isExpanded
          ? "fixed inset-0 z-50 bg-zinc-50 dark:bg-zinc-950 flex flex-col p-3 sm:p-4"
          : "rounded-2xl border border-indigo-200/80 dark:border-indigo-800/60 bg-white dark:bg-[#131B2E] shadow-sm overflow-hidden flex flex-col"
      }
    >
      {/* Top Toolbar */}
      <div className="px-3.5 sm:px-4 py-2.5 bg-gradient-to-r from-indigo-50/90 via-white to-violet-50/80 dark:from-indigo-950/50 dark:via-zinc-900 dark:to-violet-950/40 border-b border-indigo-100 dark:border-indigo-900/50 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-2xs">
            <Columns2 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-xs sm:text-sm font-bold text-zinc-900 dark:text-white truncate">
                Split-Screen Writing Workspace
              </h3>
              <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                Free Writing Mode
              </span>
            </div>
            {fileName && (
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate flex items-center gap-1">
                <FileCode2 className="w-3 h-3 shrink-0" />
                <span className="truncate">{fileName}</span>
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Mobile Pane Switcher */}
          <div className="flex lg:hidden items-center rounded-lg bg-zinc-100 dark:bg-zinc-800 p-0.5 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setMobilePane("prompt")}
              className={`px-2 py-1 rounded-md transition ${
                mobilePane === "prompt"
                  ? "bg-white dark:bg-zinc-700 text-indigo-600 dark:text-indigo-300 shadow-2xs"
                  : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              Task
            </button>
            <button
              type="button"
              onClick={() => setMobilePane("editor")}
              className={`px-2 py-1 rounded-md transition ${
                mobilePane === "editor"
                  ? "bg-white dark:bg-zinc-700 text-indigo-600 dark:text-indigo-300 shadow-2xs"
                  : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              Write
            </button>
            <button
              type="button"
              onClick={() => setMobilePane("split")}
              className={`px-2 py-1 rounded-md transition ${
                mobilePane === "split"
                  ? "bg-white dark:bg-zinc-700 text-indigo-600 dark:text-indigo-300 shadow-2xs"
                  : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              Both
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700 transition"
            title={isExpanded ? "Exit full screen" : "Expand workspace"}
          >
            {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{isExpanded ? "Exit Fullscreen" : "Expand"}</span>
          </button>
        </div>
      </div>

      {/* Split-Screen Body */}
      <div
        className={`grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200 dark:divide-zinc-800 ${
          isExpanded ? "flex-1 min-h-0" : "min-h-[540px] lg:h-[640px]"
        }`}
      >
        {/* LEFT PANE: HTML Task Prompt & Visual / Chart */}
        <div
          className={`flex flex-col min-h-[340px] lg:min-h-0 bg-white dark:bg-zinc-950 ${
            mobilePane === "editor" ? "hidden lg:flex" : "flex"
          }`}
        >
          <div className="px-3.5 py-2 bg-zinc-50 dark:bg-zinc-900/80 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5">
              <BookOpen className="w-3.5 h-3.5 text-indigo-500" />
              Task Prompt &amp; Visual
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

          <div className="flex-1 relative bg-white min-h-[300px]">
            {loading ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-zinc-500 bg-white dark:bg-zinc-900">
                <Spinner className="w-5 h-5 text-indigo-600" />
                <span>Loading task prompt &amp; chart...</span>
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
                title={fileName || "HTML Writing Task"}
                srcDoc={sanitizedSrcDoc}
                sandbox="allow-scripts"
                className="w-full h-full min-h-[340px] border-0 bg-white"
              />
            )}
          </div>
        </div>

        {/* RIGHT PANE: Student Writing Editor & Live Word Count */}
        <div
          className={`flex flex-col min-h-[340px] lg:min-h-0 bg-zinc-50/40 dark:bg-zinc-900/40 ${
            mobilePane === "prompt" ? "hidden lg:flex" : "flex"
          }`}
        >
          <div className="px-3.5 py-2 bg-zinc-50 dark:bg-zinc-900/80 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5">
              <PenLine className="w-3.5 h-3.5 text-violet-500" />
              Your Writing Response
            </span>
            <div className="flex items-center gap-2 text-xs font-mono">
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold ${
                  reachedTarget
                    ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300"
                    : "bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300"
                }`}
              >
                {reachedTarget && <CheckCircle2 className="w-3 h-3" />}
                {wordCount} {wordCount === 1 ? "word" : "words"}
                {targetWords > 0 && <span className="font-normal opacity-75">/ {targetWords}+</span>}
              </span>
              <span className="text-[11px] text-zinc-400 dark:text-zinc-500">{charCount} chars</span>
            </div>
          </div>

          <div className="flex-1 p-3 sm:p-4 flex flex-col min-h-0">
            <textarea
              value={value}
              onChange={(e) => onChange(e.target.value)}
              disabled={disabled}
              placeholder="Write your response here... Include a clear introduction, an early overview of the main trends/key features, and logically organized body paragraphs with accurate data comparisons."
              className="flex-1 w-full min-h-[280px] rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-zinc-100 p-4 leading-relaxed resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500 transition disabled:opacity-60"
              spellCheck
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span>You can switch tabs or windows freely — your draft stays safely here.</span>
              <span>AI review provides Feedback, Grammar &amp; Vocabulary upon submission.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default HtmlTaskSplitView;
