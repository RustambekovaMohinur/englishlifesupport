import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  Mic,
  PenTool,
  RotateCcw,
  Sparkles,
  Copy,
  Check,
  Shuffle,
  Clock,
  BookOpen,
  ArrowRight,
  Play,
  Square,
  Flame,
  Inbox,
} from "lucide-react";
import toast from "react-hot-toast";
import { Modal, Spinner } from "@/components/ui";
import { getMyUnifiedProfile, listSpinPrompts } from "@/services/lmsService";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";

interface StudentSpinPracticeModalProps {
  open: boolean;
  onClose: () => void;
  defaultMode?: "speaking" | "writing";
}

interface WheelPromptItem {
  promptNumber: number; // 1-based index in the full teacher bank
  text: string;
  category?: string | null;
}

const SEGMENT_COLORS = [
  "#6366F1", // Indigo
  "#10B981", // Emerald
  "#8B5CF6", // Purple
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
  // Fisher-Yates shuffle a copy
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const picked = guaranteed
    ? [guaranteed, ...pool.slice(0, MAX_WHEEL_SEGMENTS - 1)]
    : pool.slice(0, MAX_WHEEL_SEGMENTS);
  return picked.sort((a, b) => a.promptNumber - b.promptNumber);
}

export const StudentSpinPracticeModal: React.FC<StudentSpinPracticeModalProps> = ({
  open,
  onClose,
  defaultMode = "speaking",
}) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [activeGroupId, setActiveGroupId] = useState<string | undefined>(
    (user as any)?.group_id || (user as any)?.student_profile?.group_id || undefined
  );
  const [groupName, setGroupName] = useState<string | null>(null);
  const [mode, setMode] = useState<"speaking" | "writing">(defaultMode);
  const [allPrompts, setAllPrompts] = useState<WheelPromptItem[]>([]);
  const [wheelItems, setWheelItems] = useState<WheelPromptItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  // Wheel and chosen prompt state
  const [isSpinning, setIsSpinning] = useState(false);
  const [rotationAngle, setRotationAngle] = useState(0);
  const [chosenPrompt, setChosenPrompt] = useState<string | null>(null);
  const [chosenCategory, setChosenCategory] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Practice Interactive Tools (Timer / Scratchpad)
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [isTimerRunning, setIsTimerRunning] = useState(false);
  const [scratchpadText, setScratchpadText] = useState("");

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  // Synchronize default mode & cleanup when closing
  useEffect(() => {
    if (open) {
      setMode(defaultMode);
    } else {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setIsSpinning(false);
      setIsTimerRunning(false);
    }
  }, [open, defaultMode]);

  // Cleanup animation frame & AudioContext on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  // Resolve student's group_id & group_name
  useEffect(() => {
    if (!open) return;
    getMyUnifiedProfile()
      .then((profile) => {
        if (profile?.group_id) setActiveGroupId(profile.group_id);
        if (profile?.group_name) setGroupName(profile.group_name);
      })
      .catch(() => {});
  }, [open]);

  // Load strict teacher-configured prompts for student's group and selected skill (NO fake IELTS fallbacks)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setIsLoading(true);
    setChosenPrompt(null);
    setChosenCategory(null);

    listSpinPrompts({
      prompt_type: mode,
      group_id: activeGroupId,
      active_only: true,
      fallback: false,
    })
      .then((items) => {
        if (cancelled) return;
        const mapped: WheelPromptItem[] = Array.isArray(items)
          ? items.map((item, idx) => ({
              promptNumber: idx + 1,
              text: item.text,
              category: item.category,
            }))
          : [];
        setAllPrompts(mapped);
        setWheelItems(buildWheelSlice(mapped));
        setRotationAngle(0);
      })
      .catch(() => {
        if (cancelled) return;
        setAllPrompts([]);
        setWheelItems([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, mode, activeGroupId]);

  // Timer logic
  useEffect(() => {
    if (isTimerRunning) {
      timerIntervalRef.current = setInterval(() => {
        setTimerSeconds((prev) => prev + 1);
      }, 1000);
    } else if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    return () => {
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }
    };
  }, [isTimerRunning]);

  const numSegments = wheelItems.length;
  const segmentAngle = numSegments > 0 ? 360 / numSegments : 360;

  // Draw the animated wheel
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || numSegments === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(centerX, centerY) - 8;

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

      ctx.strokeStyle = "#111827";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Exact prompt number label on segment
      ctx.save();
      ctx.rotate((startAngle + endAngle) / 2);
      ctx.textAlign = "right";
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "bold 11px system-ui, sans-serif";
      ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
      ctx.shadowBlur = 4;
      ctx.fillText(`#${wheelItems[i].promptNumber}`, radius - 12, 4);
      ctx.restore();
    }

    ctx.restore();

    // Center hub cap
    ctx.beginPath();
    ctx.arc(centerX, centerY, 20, 0, 2 * Math.PI);
    ctx.fillStyle = "#111827";
    ctx.fill();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(centerX, centerY, 8, 0, 2 * Math.PI);
    ctx.fillStyle = "#A855F7";
    ctx.fill();
  }, [rotationAngle, numSegments, segmentAngle, wheelItems]);

  // Single reusable AudioContext tone helper (prevents browser AudioContext leak/storm)
  const playSoundEffect = (freq: number, duration = 0.06) => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch {
      // Ignore audio autoplay blocks
    }
  };

  // Spin Wheel Action: selects uniformly from ALL group prompts, guarantees exact pointer sync
  const handleSpin = () => {
    if (isSpinning || allPrompts.length === 0) return;

    // Pick uniformly from the ENTIRE teacher prompt bank
    const pickedFromAll = allPrompts[Math.floor(Math.random() * allPrompts.length)];

    // Ensure the picked prompt is present on the rendered wheel segments
    let nextWheel = wheelItems;
    let targetIdx = nextWheel.findIndex((w) => w.promptNumber === pickedFromAll.promptNumber);
    if (targetIdx === -1) {
      nextWheel = buildWheelSlice(allPrompts, pickedFromAll);
      setWheelItems(nextWheel);
      targetIdx = nextWheel.findIndex((w) => w.promptNumber === pickedFromAll.promptNumber);
    }

    const activeSegAngle = 360 / nextWheel.length;

    setIsSpinning(true);
    setChosenPrompt(null);
    setTimerSeconds(0);
    setIsTimerRunning(false);

    // 270 deg is 12 o'clock (North pointer). Segment targetIdx center is at targetIdx * activeSegAngle + activeSegAngle / 2.
    const extraSpins = 5 + Math.floor(Math.random() * 3);
    const targetSegmentCenter = targetIdx * activeSegAngle + activeSegAngle / 2;
    const normalizedTarget = ((270 - targetSegmentCenter) % 360 + 360) % 360;
    const startAngle = ((rotationAngle % 360) + 360) % 360;
    let delta = normalizedTarget - startAngle;
    if (delta <= 0) delta += 360;
    const totalDistance = 360 * extraSpins + delta;
    const duration = 2800;
    const startTime = performance.now();
    let lastSegmentBucket = Math.floor(startAngle / activeSegAngle);

    const animateWheel = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const easeOut = 1 - Math.pow(1 - progress, 3);
      const current = startAngle + totalDistance * easeOut;
      setRotationAngle(current);

      const currentBucket = Math.floor(current / activeSegAngle);
      if (currentBucket !== lastSegmentBucket) {
        lastSegmentBucket = currentBucket;
        playSoundEffect(360 + progress * 140, 0.04);
      }

      if (progress < 1) {
        rafRef.current = requestAnimationFrame(animateWheel);
      } else {
        rafRef.current = null;
        setRotationAngle(startAngle + totalDistance);
        setIsSpinning(false);
        setChosenPrompt(pickedFromAll.text);
        setChosenCategory(
          `Prompt #${pickedFromAll.promptNumber} • ${mode === "speaking" ? "Speaking Question" : "Writing Topic"}`
        );
        playSoundEffect(587, 0.16);
        toast.success(`🎡 Prompt #${pickedFromAll.promptNumber} selected!`, { icon: "🎯", id: "spin-selected" });
      }
    };

    rafRef.current = requestAnimationFrame(animateWheel);
  };

  const handleCopyPrompt = () => {
    if (!chosenPrompt) return;
    if (!navigator.clipboard?.writeText) {
      toast.error("Clipboard unavailable on this browser");
      return;
    }
    navigator.clipboard
      .writeText(chosenPrompt)
      .then(() => {
        setCopied(true);
        toast.success("Prompt copied to clipboard! 📋");
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {
        toast.error("Could not copy to clipboard");
      });
  };

  const formatTimer = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const remainingSec = sec % 60;
    return `${mins.toString().padStart(2, "0")}:${remainingSec.toString().padStart(2, "0")}`;
  };

  const wordCount = useMemo(() => {
    return scratchpadText.trim() ? scratchpadText.trim().split(/\s+/).length : 0;
  }, [scratchpadText]);

  return (
    <Modal open={open} onClose={onClose} title="🎡 Speaking & Writing Spin Practice" maxWidth="sm:max-w-3xl">
      <div className="space-y-4 -mt-1 text-zinc-900 dark:text-zinc-100">
        {/* Top Skill Mode Switcher */}
        <div className="grid grid-cols-2 p-1.5 bg-zinc-100 dark:bg-zinc-900/90 rounded-2xl border border-zinc-200 dark:border-zinc-800 gap-1.5">
          <button
            type="button"
            disabled={isSpinning}
            onClick={() => {
              setMode("speaking");
              setChosenPrompt(null);
              setTimerSeconds(0);
              setIsTimerRunning(false);
            }}
            className={`flex items-center justify-center gap-1.5 sm:gap-2 py-2.5 px-2 sm:px-3 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer disabled:opacity-50 ${
              mode === "speaking"
                ? "bg-white dark:bg-zinc-800 text-emerald-600 dark:text-emerald-400 shadow-md border border-emerald-500/20"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            <Mic className="w-4 h-4 shrink-0" />
            <span className="truncate">🎙️ Speaking</span>
          </button>

          <button
            type="button"
            disabled={isSpinning}
            onClick={() => {
              setMode("writing");
              setChosenPrompt(null);
              setTimerSeconds(0);
              setIsTimerRunning(false);
            }}
            className={`flex items-center justify-center gap-1.5 sm:gap-2 py-2.5 px-2 sm:px-3 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer disabled:opacity-50 ${
              mode === "writing"
                ? "bg-white dark:bg-zinc-800 text-purple-600 dark:text-purple-400 shadow-md border border-purple-500/20"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            <PenTool className="w-4 h-4 shrink-0" />
            <span className="truncate">✍️ Writing</span>
          </button>
        </div>

        {/* Source Badge & Bank Info */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1 text-zinc-500 dark:text-zinc-400">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className={`w-2 h-2 rounded-full shrink-0 ${allPrompts.length > 0 ? "bg-emerald-500 animate-pulse" : "bg-zinc-400"}`} />
            <span className="truncate">
              {groupName ? `${groupName} • ` : ""}
              {allPrompts.length > 0
                ? `${allPrompts.length} teacher ${mode} ${allPrompts.length === 1 ? "prompt" : "prompts"}`
                : `No ${mode} prompts configured yet`}
            </span>
          </div>

          {allPrompts.length > 0 && (
            <div className="flex items-center gap-2 shrink-0">
              {allPrompts.length > MAX_WHEEL_SEGMENTS && (
                <button
                  type="button"
                  disabled={isSpinning}
                  onClick={() => setWheelItems(buildWheelSlice(allPrompts))}
                  className="text-[11px] font-semibold text-purple-600 dark:text-purple-400 hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <Shuffle className="w-3 h-3" />
                  Shuffle wheel
                </button>
              )}
              <span className="font-mono text-[11px] bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 rounded-full">
                {wheelItems.length}/{allPrompts.length} slices
              </span>
            </div>
          )}
        </div>

        {/* Loading / Empty / Wheel Section */}
        {isLoading ? (
          <div className="p-10 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/40 flex flex-col items-center justify-center gap-3">
            <Spinner className="w-7 h-7 text-purple-600 dark:text-purple-400" />
            <p className="text-xs text-zinc-500">Loading your group's {mode} prompts...</p>
          </div>
        ) : allPrompts.length === 0 ? (
          <div className="p-6 sm:p-8 rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-zinc-900/40 text-center space-y-3">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-purple-100 dark:bg-purple-950/60 text-purple-600 dark:text-purple-400 flex items-center justify-center">
              <Inbox className="w-6 h-6" />
            </div>
            <h4 className="text-sm sm:text-base font-bold text-zinc-900 dark:text-white">
              No {mode === "speaking" ? "Speaking Questions" : "Writing Topics"} yet for your group
            </h4>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto leading-relaxed">
              Your teacher hasn't added active {mode} spin prompts for{" "}
              <strong className="text-zinc-700 dark:text-zinc-200">{groupName || "your group"}</strong> yet.
              You can try switching to {mode === "speaking" ? "Writing" : "Speaking"} or check back once your teacher adds them.
            </p>
            <div className="pt-1 flex justify-center">
              <button
                type="button"
                onClick={() => setMode(mode === "speaking" ? "writing" : "speaking")}
                className="btn-secondary text-xs py-2 px-4 rounded-xl cursor-pointer"
              >
                Switch to {mode === "speaking" ? "✍️ Writing" : "🎙️ Speaking"}
              </button>
            </div>
          </div>
        ) : (
          <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-b from-purple-500/5 via-transparent to-indigo-500/5 dark:from-purple-950/20 dark:to-indigo-950/20 border border-purple-500/20 dark:border-purple-500/30 flex flex-col items-center justify-center space-y-4">
            {/* Wheel Visual Container with Marker Pin */}
            <div className="relative flex items-center justify-center">
              {/* Top Pointer Needle */}
              <div className="absolute -top-3 z-20 flex flex-col items-center pointer-events-none">
                <div className="w-0 h-0 border-l-[9px] border-l-transparent border-r-[9px] border-r-transparent border-t-[18px] border-t-purple-600 dark:border-t-purple-400 drop-shadow-md" />
              </div>

              <canvas
                ref={canvasRef}
                width={220}
                height={220}
                className="rounded-full shadow-lg shadow-purple-500/10 border-4 border-white dark:border-zinc-800 max-w-full"
              />
            </div>

            {/* Spin Trigger Button */}
            <button
              type="button"
              disabled={isSpinning || isLoading}
              onClick={handleSpin}
              className="w-full sm:w-auto px-8 py-3 rounded-2xl font-extrabold text-sm sm:text-base bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:from-purple-700 hover:to-indigo-700 active:scale-95 text-white shadow-lg shadow-purple-600/30 flex items-center justify-center gap-2.5 transition cursor-pointer min-h-[46px] disabled:opacity-60"
            >
              {isSpinning ? (
                <>
                  <RotateCcw className="w-5 h-5 animate-spin" />
                  <span>Spinning the Wheel...</span>
                </>
              ) : (
                <>
                  <Shuffle className="w-5 h-5" />
                  <span>🎡 Spin for Random {mode === "speaking" ? "Question" : "Topic"}</span>
                </>
              )}
            </button>
          </div>
        )}

        {/* Chosen Prompt Card + Interactive Practice Tools */}
        {chosenPrompt && (
          <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-zinc-900 border-2 border-purple-500/40 shadow-md space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-extrabold uppercase tracking-wider px-2.5 py-1 rounded-full bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-300 dark:border-purple-800 flex items-center gap-1">
                  <Sparkles className="w-3 h-3" />
                  {chosenCategory || "Selected Prompt"}
                </span>
              </div>

              <button
                type="button"
                onClick={handleCopyPrompt}
                className="btn-secondary text-xs py-1.5 px-3 rounded-xl flex items-center gap-1.5 shrink-0 cursor-pointer"
                title="Copy prompt text"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? "Copied!" : "Copy"}</span>
              </button>
            </div>

            <blockquote className="text-sm sm:text-base font-bold text-zinc-900 dark:text-white leading-relaxed border-l-4 border-purple-500 pl-3 sm:pl-4 py-1 break-words">
              "{chosenPrompt}"
            </blockquote>

            {/* Interactive Mode Specific Practice Tools */}
            {mode === "speaking" ? (
              <div className="p-3 sm:p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/50 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                    <Clock className="w-4 h-4 shrink-0" />
                    <span>Speaking Timer (Aim for 1–2 mins)</span>
                  </div>
                  <div className="font-mono text-base font-extrabold text-emerald-700 dark:text-emerald-400">
                    {formatTimer(timerSeconds)}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsTimerRunning(!isTimerRunning)}
                    className={`flex-1 min-w-[140px] py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                      isTimerRunning
                        ? "bg-amber-500 hover:bg-amber-600 text-white"
                        : "bg-emerald-600 hover:bg-emerald-700 text-white"
                    }`}
                  >
                    {isTimerRunning ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{isTimerRunning ? "Pause Timer" : "Start Speaking Timer"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsTimerRunning(false);
                      setTimerSeconds(0);
                    }}
                    className="btn-secondary py-2 px-3 text-xs rounded-xl cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-3 sm:p-3.5 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-900/50 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-indigo-900 dark:text-indigo-300">
                  <span className="flex items-center gap-1.5">
                    <Flame className="w-3.5 h-3.5 text-amber-500" />
                    Quick Writing Draft Scratchpad
                  </span>
                  <span className="font-mono bg-white dark:bg-zinc-900 px-2 py-0.5 rounded-md border border-indigo-200 dark:border-indigo-800">
                    {wordCount} words
                  </span>
                </div>
                <textarea
                  rows={3}
                  value={scratchpadText}
                  onChange={(e) => setScratchpadText(e.target.value)}
                  placeholder="Outline your thesis statement, key arguments, or draft a paragraph right here..."
                  className="input text-xs sm:text-sm resize-y w-full bg-white dark:bg-zinc-900 rounded-xl p-2.5"
                />
              </div>
            )}

            {/* Quick CTA to go submit homework */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Ready to submit an official assignment?
              </span>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate("/student/assignments");
                }}
                className="text-xs font-bold text-purple-600 dark:text-purple-400 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Open Assignments</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Modal Footer */}
        <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
          <span className="min-w-0">Spin as many times as you like to practice fluency!</span>
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary text-xs px-4 py-2 rounded-xl cursor-pointer shrink-0"
          >
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
};
