import React, { useEffect, useMemo, useState } from "react";
import { Star, Sparkles, X } from "lucide-react";

export interface CelebrationPayload {
  title?: string;
  subtitle?: string;
  stars?: number;
}

const CELEBRATE_EVENT = "lms:celebrate-submission";

/**
 * Fires the global non-blocking submission celebration overlay (snowflakes + flying star reward).
 * Safe to call right before or after route navigation because the overlay is mounted in StudentLayout.
 */
export function triggerSubmissionCelebration(payload: CelebrationPayload = {}): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<CelebrationPayload>(CELEBRATE_EVENT, {
      detail: {
        title: payload.title || "Awesome work! Submission received",
        subtitle: payload.subtitle || "Your progress has been saved and rewarded.",
        stars: payload.stars ?? 10,
      },
    })
  );
}

interface SnowflakeSpec {
  id: number;
  leftPct: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  driftPx: number;
  opacity: number;
}

export const SubmissionCelebrationOverlay: React.FC<{
  onStarsAwarded?: (stars: number) => void;
}> = ({ onStarsAwarded }) => {
  const [active, setActive] = useState<CelebrationPayload | null>(null);
  const [visible, setVisible] = useState(false);

  const snowflakes = useMemo<SnowflakeSpec[]>(
    () =>
      Array.from({ length: 30 }, (_, idx) => ({
        id: idx,
        leftPct: ((idx * 37 + 11) % 96) + 2,
        sizePx: 8 + ((idx * 5) % 10),
        durationSec: 3.4 + ((idx * 7) % 24) / 10,
        delaySec: ((idx * 13) % 18) / 10,
        driftPx: (idx % 2 === 0 ? 1 : -1) * (14 + ((idx * 9) % 24)),
        opacity: 0.45 + ((idx * 3) % 40) / 100,
      })),
    []
  );

  useEffect(() => {
    let hideTimer: number | null = null;
    let unmountTimer: number | null = null;

    const handleCelebrate = (ev: Event) => {
      const custom = ev as CustomEvent<CelebrationPayload>;
      const detail = custom.detail || {};
      const stars = typeof detail.stars === "number" ? detail.stars : 10;

      if (hideTimer) window.clearTimeout(hideTimer);
      if (unmountTimer) window.clearTimeout(unmountTimer);

      setActive({
        title: detail.title || "Awesome work! Submission received",
        subtitle: detail.subtitle || "Keep up the great momentum.",
        stars,
      });
      setVisible(true);

      if (stars > 0 && onStarsAwarded) {
        onStarsAwarded(stars);
      }

      hideTimer = window.setTimeout(() => {
        setVisible(false);
      }, 3600);

      unmountTimer = window.setTimeout(() => {
        setActive(null);
      }, 4100);
    };

    window.addEventListener(CELEBRATE_EVENT, handleCelebrate);
    return () => {
      window.removeEventListener(CELEBRATE_EVENT, handleCelebrate);
      if (hideTimer) window.clearTimeout(hideTimer);
      if (unmountTimer) window.clearTimeout(unmountTimer);
    };
  }, [onStarsAwarded]);

  if (!active) return null;

  const starsEarned = active.stars ?? 10;

  return (
    <div
      className={`fixed inset-0 z-[90] pointer-events-none overflow-hidden transition-opacity duration-500 ${
        visible ? "opacity-100" : "opacity-0"
      }`}
      aria-live="polite"
    >
      {/* Gentle Falling Snowflakes Layer (Non-Blocking) */}
      <div className="absolute inset-0 overflow-hidden">
        {snowflakes.map((flake) => (
          <span
            key={flake.id}
            className="animate-lms-snowfall absolute -top-6 select-none text-[#FF8C42]/60 dark:text-amber-200/70"
            style={
              {
                left: `${flake.leftPct}%`,
                fontSize: `${flake.sizePx}px`,
                animationDuration: `${flake.durationSec}s`,
                animationDelay: `${flake.delaySec}s`,
                opacity: flake.opacity,
                "--snow-drift": `${flake.driftPx}px`,
              } as React.CSSProperties
            }
          >
            ❄
          </span>
        ))}
      </div>

      {/* Animated Flying Star Badge toward top star counter */}
      {starsEarned > 0 && (
        <div className="fixed top-20 right-6 sm:right-12 z-[92] pointer-events-none animate-lms-star-fly">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-[#FF8C42] text-white px-4 py-2 text-sm font-extrabold shadow-lg shadow-[#FF8C42]/35 border-2 border-white">
            <Star className="w-4 h-4 fill-white text-white" />
            <span>+{starsEarned} Stars</span>
          </div>
        </div>
      )}

      {/* Non-Blocking Congratulatory Card */}
      <div className="fixed bottom-20 lg:bottom-8 right-4 left-4 sm:left-auto sm:right-6 z-[91] flex justify-center sm:justify-end">
        <div className="pointer-events-auto animate-lms-celebrate-pop w-full max-w-sm rounded-2xl bg-white dark:bg-[#161B22] border-2 border-[#FF8C42]/40 shadow-xl shadow-[#1F2937]/10 p-4 flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-[#FFF8F2] dark:bg-[#FF8C42]/15 border border-[#FED7AA] dark:border-[#FF8C42]/30 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5 text-[#FF8C42]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-bold text-[#1F2937] dark:text-white leading-snug">
                {active.title}
              </p>
              <button
                type="button"
                onClick={() => {
                  setVisible(false);
                  window.setTimeout(() => setActive(null), 250);
                }}
                className="p-1 rounded-lg text-zinc-400 hover:text-[#1F2937] hover:bg-[#F5EFE6] transition shrink-0"
                aria-label="Dismiss celebration"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#4B5563] dark:text-zinc-400 mt-0.5 leading-relaxed">
              {active.subtitle}
            </p>
            {starsEarned > 0 && (
              <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#FFF8F2] dark:bg-[#FF8C42]/15 border border-[#FED7AA] dark:border-[#FF8C42]/30 text-xs font-bold text-[#D96518] dark:text-amber-300">
                <Star className="w-3.5 h-3.5 fill-[#FF8C42] text-[#FF8C42]" />
                <span>+{starsEarned} Stars added to your balance</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SubmissionCelebrationOverlay;
