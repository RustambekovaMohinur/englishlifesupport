import { useEffect, useRef, useState } from "react";
import { Headphones, Play, Clock, CheckCircle2, Lock, AlertCircle, Volume2, Loader2 } from "lucide-react";
import { api, getAuthenticatedImageUrl } from "@/services/api";

interface ListeningExamPlayerProps {
  assignmentId: string;
  audioUrl: string;
  fileName?: string | null;
  isAlreadySubmitted?: boolean;
  onListeningFinished?: () => void;
}

interface PersistedListeningState {
  status: "idle" | "playing" | "completed";
  startedAt: number | null;
  completedAt: number | null;
  maxTimeReached: number;
}

function normalizeApiPath(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) return rawUrl;
  return rawUrl.replace(/^\/api\/v1\//, "/").replace(/^\/api\//, "/");
}

function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function ListeningExamPlayer({
  assignmentId,
  audioUrl,
  fileName,
  isAlreadySubmitted = false,
  onListeningFinished,
}: ListeningExamPlayerProps) {
  const storageKey = `lms_listening_exam_${assignmentId}`;

  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loadingAudio, setLoadingAudio] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState<number>(0);

  const [examState, setExamState] = useState<PersistedListeningState>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as PersistedListeningState;
        if (parsed && (parsed.status === "playing" || parsed.status === "completed")) {
          return parsed;
        }
      }
    } catch {
      // ignore storage errors
    }
    return { status: "idle", startedAt: null, completedAt: null, maxTimeReached: 0 };
  });

  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [antiSeekNotice, setAntiSeekNotice] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastAllowedTimeRef = useRef<number>(examState.maxTimeReached || 0);
  const isPlayingActiveRef = useRef<boolean>(false);

  // Persist state helper
  const updatePersisted = (next: PersistedListeningState) => {
    setExamState(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  // Load authenticated audio blob
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    const loadAudio = async () => {
      setLoadingAudio(true);
      setLoadError(null);
      const path = normalizeApiPath(audioUrl);
      const sep = path.includes("?") ? "&" : "?";
      const streamPath = path.includes("redirect=") ? path : `${path}${sep}redirect=false`;

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await api.get(streamPath, { responseType: "blob", timeout: 120000 });
          if (!active) return;
          const rawBlob = res.data instanceof Blob ? res.data : new Blob([res.data], { type: "audio/mpeg" });
          const safeBlob =
            !rawBlob.type || rawBlob.type === "application/octet-stream"
              ? new Blob([rawBlob], { type: "audio/mpeg" })
              : rawBlob;
          objectUrl = URL.createObjectURL(safeBlob);
          setBlobUrl(objectUrl);
          if (active) setLoadingAudio(false);
          return;
        } catch {
          if (attempt === 0) {
            await new Promise((r) => window.setTimeout(r, 500));
          }
        }
      }

      // Final fallback: direct authenticated stream URL
      if (active) {
        const direct = getAuthenticatedImageUrl(audioUrl);
        if (direct) {
          setBlobUrl(direct);
        } else {
          setLoadError("Audio faylni yuklab bo'lmadi. Qayta urinib ko'ring.");
        }
        setLoadingAudio(false);
      }
    };

    loadAudio();

    return () => {
      active = false;
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
      }
    };
  }, [audioUrl, retryTick]);

  // Live exam timer while playing
  useEffect(() => {
    if (examState.status !== "playing" || !examState.startedAt) return;
    const tick = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - (examState.startedAt || Date.now())) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [examState.status, examState.startedAt]);

  const handleStartExam = async () => {
    const audio = audioRef.current;
    if (!audio || !blobUrl) return;
    try {
      audio.playbackRate = 1.0;
      if (examState.maxTimeReached > 1 && Number.isFinite(audio.duration) && examState.maxTimeReached < audio.duration - 1) {
        audio.currentTime = examState.maxTimeReached;
        lastAllowedTimeRef.current = examState.maxTimeReached;
      } else {
        audio.currentTime = 0;
        lastAllowedTimeRef.current = 0;
      }
      isPlayingActiveRef.current = true;
      await audio.play();
      updatePersisted({
        status: "playing",
        startedAt: examState.startedAt || Date.now(),
        completedAt: null,
        maxTimeReached: lastAllowedTimeRef.current,
      });
    } catch {
      isPlayingActiveRef.current = false;
      setAntiSeekNotice("Brauzer audio ijrosini blokladi. Tugmani qayta bosing.");
    }
  };

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const t = audio.currentTime;
    // Prevent forward/backward scrubbing
    if (isPlayingActiveRef.current && Math.abs(t - lastAllowedTimeRef.current) > 2.0) {
      audio.currentTime = lastAllowedTimeRef.current;
      return;
    }
    if (t > lastAllowedTimeRef.current) {
      lastAllowedTimeRef.current = t;
    }
    setCurrentTime(t);
    if (Math.floor(t) % 5 === 0 && examState.status === "playing") {
      try {
        localStorage.setItem(
          storageKey,
          JSON.stringify({
            ...examState,
            maxTimeReached: lastAllowedTimeRef.current,
          })
        );
      } catch {
        // ignore
      }
    }
  };

  const handleSeeking = () => {
    const audio = audioRef.current;
    if (!audio || !isPlayingActiveRef.current) return;
    if (Math.abs(audio.currentTime - lastAllowedTimeRef.current) > 1.2) {
      audio.currentTime = lastAllowedTimeRef.current;
      setAntiSeekNotice("IELTS Listening rejimida oldinga yoki orqaga o'tkazib bo'lmaydi.");
      window.setTimeout(() => setAntiSeekNotice(null), 3000);
    }
  };

  const handlePause = () => {
    const audio = audioRef.current;
    if (!audio || !isPlayingActiveRef.current || audio.ended) return;
    // Immediately resume — pause is disabled during active IELTS Listening exam
    audio.play().catch(() => {
      // ignore if browser forces pause when tab hidden
    });
    setAntiSeekNotice("IELTS Listening rejimida pauza qilish taqiqlangan.");
    window.setTimeout(() => setAntiSeekNotice(null), 2500);
  };

  const handleRateChange = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.playbackRate !== 1.0) {
      audio.playbackRate = 1.0;
    }
  };

  const handleEnded = () => {
    isPlayingActiveRef.current = false;
    updatePersisted({
      status: "completed",
      startedAt: examState.startedAt,
      completedAt: Date.now(),
      maxTimeReached: duration || lastAllowedTimeRef.current,
    });
    if (onListeningFinished) {
      onListeningFinished();
    }
  };

  const progressPct = duration > 0 ? Math.min(100, Math.round((currentTime / duration) * 100)) : 0;
  const isCompleted = examState.status === "completed";
  const isPlaying = examState.status === "playing" && isPlayingActiveRef.current;
  const needsResumeAfterRefresh = examState.status === "playing" && !isPlayingActiveRef.current;

  return (
    <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-xl bg-[#EFEAE0] text-[#D97736] flex items-center justify-center shrink-0">
            <Headphones className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm sm:text-base font-bold text-[#1F242B] truncate">
                IELTS Listening Exam Mode
              </h3>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#EFEAE0] text-[#1F242B]">
                {isCompleted ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#3F7A5E]" />
                    Audio tugadi
                  </>
                ) : isPlaying ? (
                  <>
                    <Volume2 className="w-3.5 h-3.5 text-[#D97736] animate-pulse" />
                    Imtihon jarayonida
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5 text-[#D97736]" />
                    Boshlashga tayyor
                  </>
                )}
              </span>
            </div>
            {fileName && (
              <p className="text-xs text-[#5A626A] truncate mt-0.5">{fileName}</p>
            )}
          </div>
        </div>

        {(isPlaying || isCompleted) && (
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#EFEAE0] text-[#1F242B] text-xs font-mono font-semibold shrink-0">
            <Clock className="w-3.5 h-3.5 text-[#D97736]" />
            <span>{formatSeconds(elapsedSeconds)}</span>
          </div>
        )}
      </div>

      {/* Hidden native audio element — no user controls exposed */}
      {blobUrl && (
        <audio
          ref={audioRef}
          src={blobUrl}
          preload="auto"
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration || 0;
            setDuration(dur);
            if (examState.maxTimeReached > 0 && dur > 0) {
              setCurrentTime(Math.min(examState.maxTimeReached, dur));
            }
          }}
          onError={() => {
            isPlayingActiveRef.current = false;
            setLoadError("Audio ijro etishda xatolik yuz berdi. Qayta yuklash tugmasini bosing.");
          }}
          onTimeUpdate={handleTimeUpdate}
          onSeeking={handleSeeking}
          onPause={handlePause}
          onRateChange={handleRateChange}
          onEnded={handleEnded}
          className="hidden"
        />
      )}

      {loadingAudio ? (
        <div className="flex items-center justify-center gap-2 py-5 rounded-xl bg-[#F7F4EE] text-sm text-[#5A626A]">
          <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
          <span>Listening audio yuklanmoqda...</span>
        </div>
      ) : loadError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs sm:text-sm text-rose-700">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => setRetryTick((n) => n + 1)}
            className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-700 text-xs font-bold hover:bg-rose-100 transition"
          >
            Qayta yuklash
          </button>
        </div>
      ) : isCompleted ? (
        <div className="rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#1F242B]">
            <CheckCircle2 className="w-4 h-4 text-[#3F7A5E] shrink-0" />
            <span>Listening audio to'liq tinglandi (1 marta ijro qoidasi).</span>
          </div>
          <p className="text-xs text-[#5A626A]">
            {isAlreadySubmitted
              ? "Javoblaringiz topshirilgan."
              : "Endi javoblaringizni tekshirib, pastdagi tugma orqali topshiring."}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Rules banner */}
          <div className="rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] p-3.5 text-xs text-[#5A626A] leading-relaxed">
            <strong className="text-[#1F242B]">Haqiqiy IELTS qoidasi:</strong>{" "}
            Boshlaganingizdan so'ng audio to'xtovsiz <strong>1.0x</strong> tezlikda ijro etiladi. Pauza, orqaga qaytarish yoki oldinga o'tkazish o'chirilgan.
          </div>

          {/* Non-interactive locked progress bar */}
          <div className="space-y-1.5">
            <div className="w-full h-2.5 rounded-full bg-[#EFEAE0] overflow-hidden pointer-events-none select-none">
              <div
                className="h-full bg-[#D97736] transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono text-[#5A626A]">
              <span>{formatSeconds(currentTime)}</span>
              <span>{duration > 0 ? formatSeconds(duration) : "--:--"}</span>
            </div>
          </div>

          {antiSeekNotice && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#FDF1E8] border border-[#FFD6B8] text-xs font-medium text-[#9A3412]">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{antiSeekNotice}</span>
            </div>
          )}

          {!isPlaying && (
            <button
              type="button"
              onClick={handleStartExam}
              className="w-full min-h-[44px] px-5 py-3 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white font-bold text-sm flex items-center justify-center gap-2 transition-colors shadow-sm"
            >
              <Play className="w-4 h-4 fill-current" />
              {needsResumeAfterRefresh ? "Listeningni davom ettirish" : "Start Listening Exam"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
