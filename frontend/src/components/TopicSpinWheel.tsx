import React, { useState, useEffect, useRef, useMemo } from "react";
import { Sparkles, RotateCcw, Check, Copy, Mic, PenTool, Shuffle, ChevronDown, ChevronUp, Inbox } from "lucide-react";
import toast from "react-hot-toast";
import { listSpinPrompts } from "@/services/lmsService";

interface TopicSpinWheelProps {
  description?: string;
  assignmentTitle?: string;
  assignmentType?: string; // e.g. "speaking", "writing", or general
  groupId?: string;
  assignmentId?: string;
  onSelectPrompt: (prompt: string, mode: "speaking" | "writing") => void;
  selectedPrompt?: string | null;
}

interface WheelPromptItem {
  promptNumber: number;
  text: string;
}

const SEGMENT_COLORS = [
  "#6366F1", // Indigo
  "#10B981", // Emerald
  "#8B5CF6", // Violet
  "#F59E0B", // Amber
  "#0EA5E9", // Sky
  "#EC4899", // Pink
  "#14B8A6", // Teal
  "#F43F5E", // Rose
];

const MAX_WHEEL_SEGMENTS = 12;

function buildWheelSlice(allItems: WheelPromptItem[], guaranteed?: WheelPromptItem): WheelPromptItem[] {
  if (allItems.length <= MAX_WHEEL_SEGMENTS) return allItems;
  const pool = guaranteed ? allItems.filter((p) => p.promptNumber !== guaranteed.promptNumber) : [...allItems];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const picked = guaranteed
    ? [guaranteed, ...pool.slice(0, MAX_WHEEL_SEGMENTS - 1)]
    : pool.slice(0, MAX_WHEEL_SEGMENTS);
  return picked.sort((a, b) => a.promptNumber - b.promptNumber);
}

export const TopicSpinWheel: React.FC<TopicSpinWheelProps> = ({
  description,
  assignmentTitle = "",
  assignmentType = "general",
  groupId,
  assignmentId,
  onSelectPrompt,
  selectedPrompt: initialPrompt,
}) => {
  const [isSpinning, setIsSpinning] = useState(false);
  const [rotationAngle, setRotationAngle] = useState(0);
  const [chosenPrompt, setChosenPrompt] = useState<string | null>(initialPrompt || null);
  const [chosenNumber, setChosenNumber] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [isOpen, setIsOpen] = useState(true);
  const [dbPrompts, setDbPrompts] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const defaultMode: "speaking" | "writing" = useMemo(() => {
    const t = (assignmentTitle + " " + assignmentType).toLowerCase();
    return t.includes("speak") || t.includes("voice") || t.includes("oral") || t.includes("pronun")
      ? "speaking"
      : "writing";
  }, [assignmentTitle, assignmentType]);

  const [activeMode, setActiveMode] = useState<"speaking" | "writing">(defaultMode);
  const isSpeaking = activeMode === "speaking";

  // Cancel RAF on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // Load strict teacher-managed prompts from database (NO hardcoded IELTS fallbacks)
  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    listSpinPrompts({
      prompt_type: activeMode,
      group_id: groupId || undefined,
      assignment_id: assignmentId || undefined,
      active_only: true,
      fallback: false,
    })
      .then((items) => {
        if (cancelled) return;
        setDbPrompts(Array.isArray(items) ? items.map((i) => i.text) : []);
      })
      .catch(() => {
        if (!cancelled) setDbPrompts([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeMode, groupId, assignmentId]);

  // All eligible prompts: 1) Teacher DB prompts for exact group/assignment, 2) Description prompts if explicitly numbered
  const allPrompts = useMemo<WheelPromptItem[]>(() => {
    if (dbPrompts.length > 0) {
      return dbPrompts.map((text, idx) => ({ promptNumber: idx + 1, text }));
    }

    const extracted: string[] = [];
    if (description) {
      try {
        const blocks = JSON.parse(description);
        if (Array.isArray(blocks)) {
          blocks.forEach((b: any) => {
            if (b.content && typeof b.content === "string") {
              b.content.split("\n").forEach((l: string) => {
                const clean = l.replace(/^\s*(\d+[.)]|[•\-*]|q\d+:?)\s*/i, "").trim();
                if (clean.length > 20 && (clean.endsWith("?") || clean.endsWith("."))) {
                  extracted.push(clean);
                }
              });
            }
          });
        }
      } catch {
        description.split("\n").forEach((l) => {
          const clean = l.replace(/^\s*(\d+[.)]|[•\-*]|q\d+:?)\s*/i, "").trim();
          if (clean.length > 20 && (clean.endsWith("?") || clean.endsWith(".") || l.match(/^\s*\d+[.)]/))) {
            extracted.push(clean);
          }
        });
      }
    }

    if (extracted.length >= 2) {
      return extracted.map((text, idx) => ({ promptNumber: idx + 1, text }));
    }

    return [];
  }, [dbPrompts, description]);

  const [wheelItems, setWheelItems] = useState<WheelPromptItem[]>([]);

  useEffect(() => {
    setWheelItems(buildWheelSlice(allPrompts));
    setRotationAngle(0);
  }, [allPrompts]);

  const numSegments = wheelItems.length;
  const segmentAngle = numSegments > 0 ? 360 / numSegments : 360;

  // Draw wheel on canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || numSegments === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(centerX, centerY) - 10;

    ctx.clearRect(0, 0, width, height);

    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.rotate((rotationAngle * Math.PI) / 180);

    for (let i = 0; i < numSegments; i++) {
      const startAngle = (i * segmentAngle * Math.PI) / 180;
      const endAngle = ((i + 1) * segmentAngle * Math.PI) / 180;

      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, radius, startAngle, endAngle);
      ctx.closePath();

      ctx.fillStyle = SEGMENT_COLORS[i % SEGMENT_COLORS.length];
      ctx.fill();

      ctx.strokeStyle = "#0F172A";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.save();
      ctx.rotate((startAngle + endAngle) / 2);
      ctx.textAlign = "right";
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "bold 11px sans-serif";
      ctx.shadowColor = "rgba(0,0,0,0.6)";
      ctx.shadowBlur = 4;

      ctx.fillText(`#${wheelItems[i].promptNumber}`, radius - 16, 4);
      ctx.restore();
    }

    ctx.beginPath();
    ctx.arc(0, 0, 22, 0, Math.PI * 2);
    ctx.fillStyle = "#0F172A";
    ctx.fill();
    ctx.strokeStyle = "#6366F1";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.restore();
  }, [rotationAngle, numSegments, segmentAngle, wheelItems]);

  const handleSpin = () => {
    if (isSpinning || allPrompts.length === 0) return;

    const pickedFromAll = allPrompts[Math.floor(Math.random() * allPrompts.length)];
    let nextWheel = wheelItems;
    let targetIndex = nextWheel.findIndex((w) => w.promptNumber === pickedFromAll.promptNumber);
    if (targetIndex === -1) {
      nextWheel = buildWheelSlice(allPrompts, pickedFromAll);
      setWheelItems(nextWheel);
      targetIndex = nextWheel.findIndex((w) => w.promptNumber === pickedFromAll.promptNumber);
    }

    const activeSegAngle = 360 / nextWheel.length;

    setIsSpinning(true);
    setChosenPrompt(null);
    setChosenNumber(null);

    const extraRounds = 5 + Math.floor(Math.random() * 3);
    const targetSegmentCenter = targetIndex * activeSegAngle + activeSegAngle / 2;
    const normalizedTarget = ((270 - targetSegmentCenter) % 360 + 360) % 360;
    const startAngle = ((rotationAngle % 360) + 360) % 360;
    let delta = normalizedTarget - startAngle;
    if (delta <= 0) delta += 360;
    const totalDistance = extraRounds * 360 + delta;

    const startTime = performance.now();
    const duration = 3000;

    const animate = (currentTime: number) => {
      const elapsed = currentTime - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const easeOut = 1 - Math.pow(1 - progress, 3);
      const currentAngle = startAngle + totalDistance * easeOut;

      setRotationAngle(currentAngle);

      if (progress < 1) {
        rafRef.current = requestAnimationFrame(animate);
      } else {
        rafRef.current = null;
        setRotationAngle(startAngle + totalDistance);
        setIsSpinning(false);
        setChosenPrompt(pickedFromAll.text);
        setChosenNumber(pickedFromAll.promptNumber);
        toast.success(`🎯 Topic Selected: Prompt #${pickedFromAll.promptNumber}!`, {
          id: "topic-selected",
        });
      }
    };

    rafRef.current = requestAnimationFrame(animate);
  };

  const handleUsePrompt = () => {
    if (!chosenPrompt) return;
    onSelectPrompt(chosenPrompt, isSpeaking ? "speaking" : "writing");
    toast.success(
      isSpeaking
        ? "🎙️ Topic pinned! Ready to record your speaking response."
        : "✍️ Topic inserted into your essay response!",
      { id: "prompt-applied" }
    );
  };

  const handleCopy = () => {
    if (!chosenPrompt) return;
    if (!navigator.clipboard?.writeText) {
      toast.error("Clipboard unavailable on this browser");
      return;
    }
    navigator.clipboard
      .writeText(chosenPrompt)
      .then(() => {
        setCopied(true);
        toast.success("Prompt copied to clipboard!");
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => toast.error("Could not copy to clipboard"));
  };

  return (
    <div id="topic-spin-wheel" className="rounded-2xl border border-indigo-200/80 dark:border-indigo-900/60 bg-gradient-to-br from-indigo-50/50 via-white to-purple-50/40 dark:from-indigo-950/20 dark:via-zinc-900 dark:to-purple-950/20 shadow-sm overflow-hidden transition-all scroll-mt-20">
      {/* Header Bar */}
      <div
        onClick={() => setIsOpen(!isOpen)}
        className="cursor-pointer px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between border-b border-indigo-100 dark:border-indigo-900/40 bg-white/60 dark:bg-zinc-900/60 gap-3"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold text-sm shrink-0">
            🎡
          </div>
          <div className="min-w-0">
            <h3 className="text-xs sm:text-sm font-bold text-zinc-900 dark:text-white flex items-center gap-1.5 flex-wrap">
              <span>{isSpeaking ? "Speaking Question" : "Writing Topic"} Spin Wheel</span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 font-mono font-semibold">
                {allPrompts.length} Prompts
              </span>
            </h3>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Spin to receive a randomized {isSpeaking ? "cue card / interview question" : "essay prompt"} from your group bank
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-end sm:self-auto shrink-0" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center bg-zinc-100 dark:bg-zinc-800 p-0.5 rounded-lg border border-zinc-200 dark:border-zinc-700">
            <button
              type="button"
              disabled={isSpinning}
              onClick={() => {
                setActiveMode("speaking");
                setChosenPrompt(null);
                setChosenNumber(null);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition cursor-pointer disabled:opacity-50 ${
                activeMode === "speaking"
                  ? "bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-400 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              }`}
            >
              <Mic className="w-3 h-3" />
              <span>Speaking</span>
            </button>
            <button
              type="button"
              disabled={isSpinning}
              onClick={() => {
                setActiveMode("writing");
                setChosenPrompt(null);
                setChosenNumber(null);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition cursor-pointer disabled:opacity-50 ${
                activeMode === "writing"
                  ? "bg-white dark:bg-zinc-900 text-purple-600 dark:text-purple-400 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              }`}
            >
              <PenTool className="w-3 h-3" />
              <span>Writing</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsOpen(!isOpen)}
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 transition cursor-pointer"
            aria-label="Toggle spin wheel"
          >
            {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {isOpen && (
        <div className="p-4 sm:p-5 space-y-4">
          {isLoading ? (
            <p className="text-xs text-center text-zinc-500 py-6">Loading group spin prompts...</p>
          ) : allPrompts.length === 0 ? (
            <div className="p-5 rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-zinc-900/40 text-center space-y-2">
              <Inbox className="w-6 h-6 mx-auto text-zinc-400" />
              <p className="text-xs sm:text-sm font-bold text-zinc-800 dark:text-zinc-200">
                No {isSpeaking ? "Speaking" : "Writing"} prompts added for your group yet
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Once your teacher adds active {activeMode} prompts for your cohort, they will appear on this wheel automatically.
              </p>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-center gap-6 justify-center">
              {/* Wheel Canvas Container */}
              <div className="relative flex flex-col items-center shrink-0">
                <div className="absolute -top-3 z-10 w-0 h-0 border-x-8 border-x-transparent border-t-[16px] border-t-rose-500 drop-shadow-md" />

                <canvas
                  ref={canvasRef}
                  width={220}
                  height={220}
                  className="rounded-full shadow-lg border-2 border-zinc-200 dark:border-zinc-700 bg-zinc-900 max-w-full"
                />

                <button
                  type="button"
                  onClick={handleSpin}
                  disabled={isSpinning}
                  className="mt-4 w-full sm:w-auto px-6 py-2.5 rounded-xl font-bold text-xs sm:text-sm bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white shadow-md shadow-indigo-500/20 flex items-center justify-center gap-2 transition active:scale-95 disabled:opacity-60 cursor-pointer"
                >
                  {isSpinning ? (
                    <>
                      <RotateCcw className="w-4 h-4 animate-spin" />
                      <span>Spinning...</span>
                    </>
                  ) : (
                    <>
                      <Shuffle className="w-4 h-4" />
                      <span>Spin the Wheel</span>
                    </>
                  )}
                </button>
              </div>

              {/* Chosen Prompt Output */}
              <div className="flex-1 w-full min-w-0 space-y-3">
                {chosenPrompt ? (
                  <div className="p-4 rounded-xl bg-white dark:bg-zinc-900 border border-indigo-200 dark:border-indigo-800/60 shadow-sm space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 flex items-center gap-1">
                        <Sparkles className="w-3 h-3" />
                        {chosenNumber ? `Prompt #${chosenNumber}` : "Selected Topic"}
                      </span>
                      <button
                        type="button"
                        onClick={handleCopy}
                        className="text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-white flex items-center gap-1 cursor-pointer"
                      >
                        {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copied ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                    <p className="text-sm font-semibold text-zinc-900 dark:text-white leading-relaxed break-words">
                      "{chosenPrompt}"
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleUsePrompt}
                        className="btn-primary text-xs py-2 px-4 flex items-center gap-1.5"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Use This Prompt</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleSpin}
                        disabled={isSpinning}
                        className="btn-secondary text-xs py-2 px-3 flex items-center gap-1.5"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Spin Again</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-5 rounded-xl border border-dashed border-indigo-200 dark:border-indigo-800/60 bg-white/50 dark:bg-zinc-900/40 text-center space-y-1.5">
                    <p className="text-xs sm:text-sm font-bold text-zinc-800 dark:text-zinc-200">
                      Click "Spin the Wheel" to get your {isSpeaking ? "speaking question" : "writing topic"}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      All {allPrompts.length} active teacher prompts for your group are included.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
