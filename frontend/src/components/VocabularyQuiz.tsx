import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  HelpCircle,
  Clock,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Sparkles,
  Trophy,
  Volume2,
  ArrowRight,
  ShieldAlert,
} from "lucide-react";
import { WordlistItem, QuizAttempt, parseWordMeanings } from "@/types";
import { submitWordlistQuiz, submitWeekendArena } from "@/services/lmsService";
import toast from "react-hot-toast";

interface VocabularyQuizProps {
  setId: string;
  title: string;
  items?: WordlistItem[] | any;
  onFinish?: (attempt: QuizAttempt) => void;
  onExit?: () => void;
}

type QuizMode = "en_to_uz" | "uz_to_en" | "mixed";

interface QuizQuestion {
  item: WordlistItem;
  prompt: string;
  promptUzbek?: string;
  promptDefinition?: string;
  promptType: "en" | "uz";
  correctAnswer: string;
  options: string[];
}

export function VocabularyQuiz({ setId, title, items, onFinish, onExit }: VocabularyQuizProps) {
  // Defensive extraction: support Array, { words: [...] }, { items: [...] }, or undefined
  const rawList: any[] = useMemo(() => {
    if (Array.isArray(items)) return items;
    if (items && Array.isArray((items as any).words)) return (items as any).words;
    if (items && Array.isArray((items as any).items)) return (items as any).items;
    return [];
  }, [items]);

  const safeItems: WordlistItem[] = useMemo(() => {
    return rawList
      .map((item: any, idx: number) => {
        const { uzbek, definition } = parseWordMeanings(item);
        return {
          id: item.id || `item-${idx}`,
          set_id: item.set_id || setId,
          word: (item.term || item.word || "").trim(),
          definition,
          uzbek_translation: uzbek,
          part_of_speech: item.pos || item.part_of_speech || null,
          phonetic: item.phonetic || null,
          example: item.example_sentence || item.example || null,
          audio_us_url: item.audio_us_url || null,
          audio_gb_url: item.audio_gb_url || null,
          order_index: item.order_index ?? idx,
          created_at: item.created_at || new Date().toISOString(),
        };
      })
      .filter((i) => Boolean(i.word && (i.uzbek_translation || i.definition)));
  }, [rawList, setId]);

  const sessionStorageKey = `lms_vocab_quiz_session_${setId}`;
  const masteredStorageKey = `lms_vocab_quiz_mastered_${setId}`;
  const isArenaMode = setId === "weekend-arena";

  // Setup mode
  const [mode, setMode] = useState<QuizMode>("mixed");
  const [hasStarted, setHasStarted] = useState(false);

  // Active quiz state
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [isAnswerChecked, setIsAnswerChecked] = useState(false);
  const [correctCount, setCorrectCount] = useState(0);
  const [incorrectItems, setIncorrectItems] = useState<WordlistItem[]>([]);

  // Saved session & mastered word IDs (for save-and-resume across reloads/sessions)
  const [savedSession, setSavedSession] = useState<{
    mode: QuizMode;
    questions: QuizQuestion[];
    currentIndex: number;
    correctCount: number;
    incorrectItems: WordlistItem[];
    timeSpent: number;
  } | null>(() => {
    if (setId === "weekend-arena") return null;
    try {
      const raw = localStorage.getItem(`lms_vocab_quiz_session_${setId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.questions) && parsed.questions.length > 0 && typeof parsed.currentIndex === "number" && parsed.currentIndex < parsed.questions.length) {
        return parsed;
      }
    } catch {}
    return null;
  });

  const [masteredWordIds, setMasteredWordIds] = useState<string[]>(() => {
    if (setId === "weekend-arena") return [];
    try {
      const raw = localStorage.getItem(`lms_vocab_quiz_mastered_${setId}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  // Reload saved session/mastered state if setId changes
  useEffect(() => {
    if (isArenaMode) {
      setSavedSession(null);
      setMasteredWordIds([]);
      return;
    }
    try {
      const raw = localStorage.getItem(sessionStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.questions) && parsed.questions.length > 0 && typeof parsed.currentIndex === "number" && parsed.currentIndex < parsed.questions.length) {
          setSavedSession(parsed);
        } else {
          setSavedSession(null);
        }
      } else {
        setSavedSession(null);
      }
    } catch {
      setSavedSession(null);
    }
    try {
      const rawM = localStorage.getItem(masteredStorageKey);
      const parsedM = rawM ? JSON.parse(rawM) : [];
      setMasteredWordIds(Array.isArray(parsedM) ? parsedM : []);
    } catch {
      setMasteredWordIds([]);
    }
  }, [setId, isArenaMode, sessionStorageKey, masteredStorageKey]);

  const remainingUnmasteredItems = useMemo(() => {
    if (masteredWordIds.length === 0) return safeItems;
    const masteredSet = new Set(masteredWordIds);
    return safeItems.filter((it) => !masteredSet.has(String(it.id || it.word)));
  }, [safeItems, masteredWordIds]);

  // Telemetry & anti-cheat
  const [timeSpent, setTimeSpent] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [terminatedEarly, setTerminatedEarly] = useState(false);
  const [isFinished, setIsFinished] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<QuizAttempt | null>(null);

  // Audio trigger
  const [playingAudio, setPlayingAudio] = useState<string | null>(null);

  const timerRef = useRef<any>(null);

  // Persist active quiz session on progress changes so reloads/navigation never lose place
  useEffect(() => {
    if (isArenaMode || !hasStarted || isFinished || terminatedEarly || questions.length === 0) return;
    try {
      const payload = {
        mode,
        questions,
        currentIndex,
        correctCount,
        incorrectItems,
        timeSpent,
      };
      localStorage.setItem(sessionStorageKey, JSON.stringify(payload));
      setSavedSession(payload);
    } catch {}
  }, [isArenaMode, hasStarted, isFinished, terminatedEarly, mode, questions, currentIndex, correctCount, incorrectItems, timeSpent, sessionStorageKey]);

  // Shuffle utility
  const shuffle = <T,>(arr: T[]): T[] => [...arr].sort(() => Math.random() - 0.5);

  // Build questions list
  const buildQuestions = useCallback(
    (targetItems: WordlistItem[], selectedMode: QuizMode): QuizQuestion[] => {
      if (targetItems.length < 2) return [];

      const validItems = targetItems.filter((i) => i.word && (i.uzbek_translation || i.definition));
      const pool = validItems;

      return shuffle(validItems).map((item) => {
        // Determine prompt type based on mode
        let pType: "en" | "uz" = "en";
        if (selectedMode === "uz_to_en") pType = "uz";
        else if (selectedMode === "en_to_uz") pType = "en";
        else pType = Math.random() > 0.5 ? "en" : "uz";

        const uzbekMeaning = item.uzbek_translation || item.definition || item.word;
        const engDef = item.definition && item.definition !== item.uzbek_translation ? item.definition : "";

        // If pType is "en": prompt is English word, student chooses Uzbek translation
        // If pType is "uz": prompt is Uzbek translation (+ English definition hint), student chooses English word
        const prompt = pType === "en" ? item.word : uzbekMeaning;
        const correctAnswer = pType === "en" ? uzbekMeaning : item.word;

        // Distractors sampled from other words in the same set
        const otherChoices = pool
          .filter((x) => x.word !== item.word)
          .map((x) => (pType === "en" ? (x.uzbek_translation || x.definition || x.word) : x.word))
          .filter((val) => val !== correctAnswer);

        const chosenDistractors = shuffle(Array.from(new Set(otherChoices))).slice(0, 3);
        const allOptions = shuffle([correctAnswer, ...chosenDistractors]);

        return {
          item,
          prompt,
          promptUzbek: uzbekMeaning,
          promptDefinition: engDef,
          promptType: pType,
          correctAnswer,
          options: allOptions,
        };
      });
    },
    []
  );

  // Resume saved quiz session
  const handleResumeSavedQuiz = () => {
    if (!savedSession || !savedSession.questions.length) return;
    setQuestions(savedSession.questions);
    setMode(savedSession.mode || "mixed");
    setCurrentIndex(Math.min(savedSession.currentIndex, savedSession.questions.length - 1));
    setSelectedOption(null);
    setIsAnswerChecked(false);
    setCorrectCount(savedSession.correctCount || 0);
    setIncorrectItems(savedSession.incorrectItems || []);
    setTimeSpent(savedSession.timeSpent || 0);
    setTerminatedEarly(false);
    setIsFinished(false);
    setHasStarted(true);
  };

  // Start quiz
  const handleStartQuiz = (activeMode: QuizMode, customItems?: WordlistItem[]) => {
    const list = customItems || safeItems;
    if (list.length < 2) {
      toast.error("This set needs at least 2 words with definitions to generate a quiz.");
      return;
    }
    const qList = buildQuestions(list, activeMode);
    setQuestions(qList);
    setMode(activeMode);
    setCurrentIndex(0);
    setSelectedOption(null);
    setIsAnswerChecked(false);
    setCorrectCount(0);
    setIncorrectItems([]);
    setTimeSpent(0);
    setTerminatedEarly(false);
    setIsFinished(false);
    setHasStarted(true);
  };

  // Stopwatch timer
  useEffect(() => {
    if (hasStarted && !isFinished && !terminatedEarly) {
      timerRef.current = setInterval(() => {
        setTimeSpent((prev) => prev + 1);
      }, 1000);
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [hasStarted, isFinished, terminatedEarly]);

  // Anti-Cheat: Tab switching lock (Weekend Arena only — regular practice quizzes allow safe pause/resume)
  useEffect(() => {
    if (!isArenaMode || !hasStarted || isFinished || terminatedEarly) return;

    const isCoarsePointer = Boolean(window.matchMedia?.("(pointer: coarse)").matches);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        handleAntiCheatTrigger("Tab switching or browser minimization detected!");
      }
    };

    const handleWindowBlur = () => {
      if (isCoarsePointer) return;
      handleAntiCheatTrigger("Window lost focus or application switched!");
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    if (!isCoarsePointer) {
      window.addEventListener("blur", handleWindowBlur);
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (!isCoarsePointer) {
        window.removeEventListener("blur", handleWindowBlur);
      }
    };
  }, [hasStarted, isFinished, terminatedEarly, correctCount, currentIndex, questions.length]);

  const handleAntiCheatTrigger = async (reason: string) => {
    if (terminatedEarly || isFinished) return;
    setTerminatedEarly(true);
    setIsFinished(true);
    if (timerRef.current) clearInterval(timerRef.current);

    toast.error(`⚠️ Anti-Cheat Warning: ${reason} Your test has been terminated.`, {
      duration: 6000,
    });

    // Auto-submit early termination telemetry
    try {
      if (setId === "weekend-arena") {
        const resp = await submitWeekendArena({
          total_questions: questions.length,
          correct_answers: correctCount,
          time_spent_seconds: timeSpent,
        });
        const arenaAttempt: QuizAttempt = {
          id: `arena-${Date.now()}`,
          student_id: "",
          mode: "weekend_arena",
          total_questions: questions.length,
          correct_answers: correctCount,
          score_percentage: resp.score_percentage,
          time_spent_seconds: timeSpent,
          is_mastered: false,
          terminated_early: true,
          anti_cheat_triggered: true,
          created_at: new Date().toISOString(),
        };
        setLastAttempt(arenaAttempt);
        if (onFinish) onFinish(arenaAttempt);
        return;
      }

      const attempt = await submitWordlistQuiz(setId, {
        mode,
        total_questions: questions.length,
        correct_answers: correctCount,
        time_spent_seconds: timeSpent,
        terminated_early: true,
        anti_cheat_triggered: true,
        incorrect_word_ids: incorrectItems.map((i) => i.id || i.word),
      });
      setLastAttempt(attempt);
      if (onFinish) onFinish(attempt);
    } catch {
      // safe fallback
    }
  };

  const handleSelectOption = (opt: string) => {
    if (isAnswerChecked) return;
    setSelectedOption(opt);
  };

  const handleCheckAnswer = () => {
    if (!selectedOption || isAnswerChecked) return;
    setIsAnswerChecked(true);

    const q = questions[currentIndex];
    const isCorrect = selectedOption === q.correctAnswer;
    if (isCorrect) {
      setCorrectCount((prev) => prev + 1);
      if (!isArenaMode) {
        const wordKey = String(q.item.id || q.item.word);
        setMasteredWordIds((prev) => {
          if (prev.includes(wordKey)) return prev;
          const next = [...prev, wordKey];
          try {
            localStorage.setItem(masteredStorageKey, JSON.stringify(next));
          } catch {}
          return next;
        });
      }
    } else {
      setIncorrectItems((prev) => [...prev, q.item]);
    }
  };

  const handleNextQuestion = () => {
    if (currentIndex < questions.length - 1) {
      setCurrentIndex((prev) => prev + 1);
      setSelectedOption(null);
      setIsAnswerChecked(false);
    } else {
      // Finish test
      handleCompleteQuiz();
    }
  };

  const handleCompleteQuiz = async () => {
    setIsFinished(true);
    if (timerRef.current) clearInterval(timerRef.current);
    if (!isArenaMode) {
      try {
        localStorage.removeItem(sessionStorageKey);
      } catch {}
      setSavedSession(null);
    }

    setIsSubmitting(true);
    try {
      if (setId === "weekend-arena") {
        const resp = await submitWeekendArena({
          total_questions: questions.length,
          correct_answers: correctCount,
          time_spent_seconds: timeSpent,
        });
        toast.success(resp.message || "Weekend Arena natijangiz saqlandi!");
        const arenaAttempt: QuizAttempt = {
          id: `arena-${Date.now()}`,
          student_id: "",
          mode: "weekend_arena",
          total_questions: questions.length,
          correct_answers: correctCount,
          score_percentage: resp.score_percentage,
          time_spent_seconds: timeSpent,
          is_mastered: resp.score_percentage >= 80,
          terminated_early: false,
          anti_cheat_triggered: false,
          created_at: new Date().toISOString(),
        };
        setLastAttempt(arenaAttempt);
        if (onFinish) onFinish(arenaAttempt);
        return;
      }

      const attempt = await submitWordlistQuiz(setId, {
        mode,
        total_questions: questions.length,
        correct_answers: correctCount,
        time_spent_seconds: timeSpent,
        terminated_early: false,
        anti_cheat_triggered: false,
        incorrect_word_ids: incorrectItems.map((i) => i.id || i.word),
      });
      setLastAttempt(attempt);
      if (onFinish) onFinish(attempt);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to save quiz results.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const playWordAudio = (text: string) => {
    setPlayingAudio(text);
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US";
      u.rate = 0.9;
      u.onend = () => setPlayingAudio(null);
      u.onerror = () => setPlayingAudio(null);
      window.speechSynthesis.speak(u);
    } else {
      setPlayingAudio(null);
    }
  };

  const formatTime = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const remainder = secs % 60;
    return `${mins.toString().padStart(2, "0")}:${remainder.toString().padStart(2, "0")}`;
  };

  // =========================================================================
  // VIEW 1: PRE-QUIZ MODE SELECTION & RULES
  // =========================================================================
  if (!hasStarted) {
    return (
      <div className="max-w-xl mx-auto w-full space-y-5 sm:space-y-6 select-none px-1 sm:px-4 py-2 overflow-x-hidden">
        <div className="text-center space-y-2">
          <div className="inline-flex p-3 rounded-2xl bg-[#FDF1E8] border border-[#E5DEC9] text-[#D97736] mb-1">
            <Sparkles className="w-7 h-7 sm:w-8 sm:h-8" />
          </div>
          <h2 className="text-lg sm:text-2xl font-bold text-[#1F242B]">
            Vocabulary Mastery Quiz
          </h2>
          <p className="text-xs sm:text-sm text-[#5A626A]">
            {title} ({safeItems.length} vocabulary words)
          </p>
        </div>

        {/* Resume Where Left Off Banner */}
        {!isArenaMode && savedSession && savedSession.currentIndex > 0 && (
          <div className="p-4 rounded-2xl bg-[#FDF1E8] border border-[#D97736]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-xs sm:text-sm font-bold text-[#1F242B]">
                Resume Where You Left Off
              </p>
              <p className="text-xs text-[#5A626A]">
                Question {savedSession.currentIndex + 1} of {savedSession.questions.length} · {savedSession.correctCount} correct so far
              </p>
            </div>
            <button
              type="button"
              onClick={handleResumeSavedQuiz}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition shrink-0"
            >
              <span>Resume Quiz</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Practice Remaining Unmastered Words Banner */}
        {!isArenaMode &&
          masteredWordIds.length > 0 &&
          remainingUnmasteredItems.length >= 2 &&
          remainingUnmasteredItems.length < safeItems.length && (
            <div className="p-4 rounded-2xl bg-[#EEF5F0] border border-[#C5DBCC] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-xs sm:text-sm font-bold text-[#1F242B]">
                  {masteredWordIds.length} of {safeItems.length} words already mastered
                </p>
                <p className="text-xs text-[#3F7A5E]">
                  Focus only on the remaining {remainingUnmasteredItems.length} words without restarting from scratch.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleStartQuiz(mode, remainingUnmasteredItems)}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#3F7A5E] hover:opacity-90 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition shrink-0"
              >
                <span>Practice Remaining ({remainingUnmasteredItems.length})</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

        {/* Anti-cheat Policy Box (Weekend Arena Only) */}
        {isArenaMode ? (
          <div className="p-3.5 sm:p-4 rounded-2xl bg-[#FDF1E8] border border-[#E5DEC9] space-y-2">
            <div className="flex items-center gap-2 text-[#BF6326] font-bold text-xs sm:text-sm">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>Weekend Arena Guard Policy</span>
            </div>
            <p className="text-xs text-[#5A626A] leading-relaxed">
              Tab switching, minimizing the browser, or switching applications is <strong>prohibited</strong> during the Weekend Arena quiz.
            </p>
          </div>
        ) : (
          <div className="p-3.5 sm:p-4 rounded-2xl bg-[#F7F4EE] border border-[#E5DEC9] flex items-center justify-between gap-2 text-xs text-[#5A626A]">
            <span>Progress auto-saves after every question — leave anytime and resume where you left off.</span>
          </div>
        )}

        {/* Mode Selector */}
        <div className="space-y-2.5 sm:space-y-3">
          <label className="text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-[#5A626A]">
            Select Testing Mode:
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => setMode("en_to_uz")}
              className={`min-h-[56px] p-3 sm:p-3.5 rounded-xl border text-left transition active:scale-[0.98] ${
                mode === "en_to_uz"
                  ? "border-[#D97736] bg-[#FDF1E8] text-[#1F242B] shadow-xs"
                  : "border-[#E5DEC9] bg-[#FFFFFF] text-[#1F242B] hover:border-[#D97736]/60"
              }`}
            >
              <span className="font-bold text-xs sm:text-sm block">English ➔ Uzbek</span>
              <span className="text-[10px] sm:text-[11px] text-[#5A626A]">Read word, choose meaning</span>
            </button>

            <button
              type="button"
              onClick={() => setMode("uz_to_en")}
              className={`min-h-[56px] p-3 sm:p-3.5 rounded-xl border text-left transition active:scale-[0.98] ${
                mode === "uz_to_en"
                  ? "border-[#D97736] bg-[#FDF1E8] text-[#1F242B] shadow-xs"
                  : "border-[#E5DEC9] bg-[#FFFFFF] text-[#1F242B] hover:border-[#D97736]/60"
              }`}
            >
              <span className="font-bold text-xs sm:text-sm block">Uzbek ➔ English</span>
              <span className="text-[10px] sm:text-[11px] text-[#5A626A]">Read meaning, choose word</span>
            </button>

            <button
              type="button"
              onClick={() => setMode("mixed")}
              className={`min-h-[56px] p-3 sm:p-3.5 rounded-xl border text-left transition active:scale-[0.98] ${
                mode === "mixed"
                  ? "border-[#D97736] bg-[#FDF1E8] text-[#1F242B] shadow-xs"
                  : "border-[#E5DEC9] bg-[#FFFFFF] text-[#1F242B] hover:border-[#D97736]/60"
              }`}
            >
              <span className="font-bold text-xs sm:text-sm block">Mixed All</span>
              <span className="text-[10px] sm:text-[11px] text-[#5A626A]">Randomized bilingual quiz</span>
            </button>
          </div>
        </div>

        {/* Start Button */}
        <div className="pt-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-3">
          {onExit && (
            <button
              type="button"
              onClick={onExit}
              className="min-h-[44px] text-xs sm:text-sm py-2.5 px-4 w-full sm:w-auto rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] font-bold text-[#1F242B] transition"
            >
              Back to Decks
            </button>
          )}

          <button
            type="button"
            onClick={() => handleStartQuiz(mode)}
            className="flex-1 min-h-[44px] text-xs sm:text-sm py-3 px-5 w-full sm:w-auto rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white font-bold inline-flex items-center justify-center gap-2 transition shadow-xs"
          >
            <span>{savedSession && savedSession.currentIndex > 0 ? "Start Fresh Quiz" : "Start Quiz"}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: QUIZ COMPLETED OR TERMINATED
  // =========================================================================
  if (isFinished) {
    const totalQ = questions.length;
    const scorePct = totalQ > 0 ? Math.round((correctCount / totalQ) * 100) : 0;
    const isMastered = scorePct === 100 && !terminatedEarly;

    return (
      <div className="max-w-md mx-auto w-full space-y-5 sm:space-y-6 select-none px-2 sm:p-4 text-center overflow-x-hidden">
        <div className="space-y-3">
          {terminatedEarly ? (
            <div className="inline-flex p-3.5 sm:p-4 rounded-3xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900/60">
              <AlertTriangle className="w-10 h-10 sm:w-12 sm:h-12" />
            </div>
          ) : isMastered ? (
            <div className="inline-flex p-3.5 sm:p-4 rounded-3xl bg-amber-50 dark:bg-amber-950/50 text-amber-500 border border-amber-200 dark:border-amber-800/60 animate-bounce">
              <Trophy className="w-10 h-10 sm:w-12 sm:h-12" />
            </div>
          ) : (
            <div className="inline-flex p-3.5 sm:p-4 rounded-3xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800/60">
              <RotateCcw className="w-10 h-10 sm:w-12 sm:h-12" />
            </div>
          )}

          <h2 className="text-xl sm:text-2xl font-black text-zinc-900 dark:text-white">
            {terminatedEarly
              ? "Test Terminated Early"
              : isMastered
              ? "100% Mastery Achieved! ⭐"
              : "Incomplete / Needs 100% Mastery"}
          </h2>

          <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
            {terminatedEarly
              ? "Your test was submitted prematurely due to tab-switching."
              : isMastered
              ? "Outstanding! You scored 100% and mastered this vocabulary deck."
              : "Mastery requires 100% score. Retake incorrect words to reach mastery."}
          </p>
        </div>

        {/* Score & Time Summary Box */}
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 p-3.5 sm:p-4 rounded-2xl bg-zinc-50 dark:bg-zinc-800/40 border border-zinc-200/70 dark:border-zinc-700/60">
          <div>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 block">
              Score
            </span>
            <span
              className={`text-xl sm:text-2xl font-black font-mono ${
                isMastered
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-zinc-800 dark:text-zinc-200"
              }`}
            >
              {scorePct}%
            </span>
            <span className="text-[10px] sm:text-[11px] text-zinc-400 block">
              ({correctCount} / {totalQ} correct)
            </span>
          </div>

          <div>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 block">
              Time Spent
            </span>
            <span className="text-xl sm:text-2xl font-black font-mono text-brand-600 dark:text-brand-400">
              {formatTime(timeSpent)}
            </span>
            <span className="text-[10px] sm:text-[11px] text-zinc-400 block">forward stopwatch</span>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="space-y-2.5 pt-2">
          {!isMastered && incorrectItems.length > 0 && (
            <button
              type="button"
              onClick={() => handleStartQuiz(mode, incorrectItems)}
              className="w-full btn-primary min-h-[44px] py-3 text-xs sm:text-sm"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Retake Incorrect Words ({incorrectItems.length})</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => handleStartQuiz(mode)}
            className="w-full btn-secondary min-h-[44px] py-3 text-xs sm:text-sm"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Retake Full Quiz</span>
          </button>

          {onExit && (
            <button
              type="button"
              onClick={onExit}
              className="w-full min-h-[40px] py-2 text-xs sm:text-sm font-semibold text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white transition flex items-center justify-center"
            >
              Exit to Vocabulary Decks
            </button>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 3: LIVE ACTIVE QUESTION SCREEN
  // =========================================================================
  const currentQ = questions[currentIndex];
  if (!currentQ) return null;

  return (
    <div className="max-w-xl mx-auto w-full space-y-4 sm:space-y-6 select-none px-1 sm:px-4 py-2 overflow-x-hidden">
      {/* Top Header: Counter, Anti-cheat badge & Stopwatch */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 dark:border-zinc-800 pb-3">
        <div className="flex items-center gap-2">
          <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-brand-50 text-brand-700 dark:bg-brand-950/50 dark:text-brand-300 border border-brand-200/50 dark:border-brand-800/50">
            Q {currentIndex + 1} / {questions.length}
          </span>
          <span className="text-xs text-zinc-400 hidden sm:inline">
            ({correctCount} correct)
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          {isArenaMode ? (
            <span className="inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-semibold text-[#BF6326] bg-[#FDF1E8] px-2 py-0.5 rounded-full border border-[#E5DEC9]">
              <ShieldAlert className="w-3 h-3" />
              <span>No Tab Switch</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => {
                setHasStarted(false);
                toast.success("Progress saved! You can resume anytime.");
              }}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-[#3F7A5E] bg-[#EEF5F0] hover:bg-[#E2EFE6] px-2.5 py-1 rounded-lg border border-[#C5DBCC] transition"
            >
              <span>Save &amp; Pause</span>
            </button>
          )}

          <div className="flex items-center gap-1 text-xs font-mono font-bold text-[#1F242B] bg-[#F7F4EE] border border-[#E5DEC9] px-2.5 py-1 rounded-lg">
            <Clock className="w-3.5 h-3.5 text-[#5A626A]" />
            <span>{formatTime(timeSpent)}</span>
          </div>
        </div>
      </div>

      {/* Question Card */}
      <div className="card p-5 sm:p-8 text-center space-y-3 sm:space-y-4 bg-gradient-to-b from-white via-white to-zinc-50/60 dark:from-[#161B22] dark:via-[#161B22] dark:to-[#111827] border border-zinc-200/80 dark:border-zinc-800 shadow-md">
        <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-zinc-400 block">
          {currentQ.promptType === "en"
            ? "Choose the Uzbek meaning for:"
            : "Choose the English word for:"}
        </span>

        {currentQ.promptType === "en" ? (
          <div className="space-y-2">
            <div className="flex items-center justify-center gap-2 sm:gap-3 flex-wrap">
              <h1 className="text-2xl sm:text-4xl font-extrabold text-zinc-900 dark:text-white break-words hyphens-auto">
                {currentQ.item.word}
              </h1>

              <button
                type="button"
                onClick={() => playWordAudio(currentQ.item.word)}
                className="min-h-[36px] min-w-[36px] p-2 rounded-full bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-600 dark:text-zinc-300 transition flex items-center justify-center"
                title="Listen Pronunciation"
                aria-label="Listen Pronunciation"
              >
                <Volume2 className="w-4 h-4" />
              </button>
            </div>

            {currentQ.item.part_of_speech && (
              <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-serif italic text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40">
                ({currentQ.item.part_of_speech})
              </span>
            )}
          </div>
        ) : (
          <div className="space-y-2.5 max-w-lg mx-auto">
            <div className="inline-flex items-center justify-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/60 dark:border-emerald-800/50 text-emerald-700 dark:text-emerald-300 text-xs font-bold">
              <span>🇺🇿</span>
              <span>O'zbekcha ma'nosi</span>
            </div>

            <h1 className="text-xl sm:text-3xl font-extrabold text-zinc-900 dark:text-white break-words leading-tight">
              {currentQ.promptUzbek || currentQ.prompt}
            </h1>

            {currentQ.promptDefinition && (
              <div className="p-2 sm:p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/40 border border-zinc-200/50 dark:border-zinc-700/40 text-xs sm:text-sm text-zinc-600 dark:text-zinc-300 italic max-w-md mx-auto">
                <span className="font-semibold not-italic text-zinc-400 mr-1.5">📖 Definition:</span>
                "{currentQ.promptDefinition}"
              </div>
            )}

            {currentQ.item.part_of_speech && (
              <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-serif italic text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40">
                ({currentQ.item.part_of_speech})
              </span>
            )}
          </div>
        )}
      </div>

      {/* Multiple Choice Options (A, B, C, D) */}
      <div className="grid grid-cols-1 gap-2 sm:gap-2.5">
        {currentQ.options.map((opt, idx) => {
          const letter = String.fromCharCode(65 + idx); // A, B, C, D
          const isSelected = selectedOption === opt;
          const isCorrect = opt === currentQ.correctAnswer;

          let btnStyles =
            "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#161B22] text-zinc-800 dark:text-zinc-200 hover:border-brand-400";
          if (isAnswerChecked) {
            if (isCorrect) {
              btnStyles =
                "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 font-bold shadow-xs";
            } else if (isSelected && !isCorrect) {
              btnStyles =
                "border-rose-500 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 shadow-xs";
            } else {
              btnStyles = "opacity-40 border-zinc-200 dark:border-zinc-800";
            }
          } else if (isSelected) {
            btnStyles =
              "border-brand-600 bg-brand-50/50 dark:bg-brand-950/40 text-brand-700 dark:text-brand-300 ring-2 ring-brand-500/20";
          }

          return (
            <button
              key={idx}
              type="button"
              onClick={() => handleSelectOption(opt)}
              disabled={isAnswerChecked}
              className={`w-full flex items-center justify-between min-h-[48px] p-3 sm:p-4 rounded-xl sm:rounded-2xl border text-left transition-all text-xs sm:text-sm font-medium active:scale-[0.99] touch-manipulation ${btnStyles}`}
            >
              <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 pr-2">
                <span className="w-6 h-6 rounded-lg font-mono font-bold text-xs flex items-center justify-center bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 shrink-0">
                  {letter}
                </span>
                <span className="break-words leading-snug">{opt}</span>
              </div>

              {isAnswerChecked && isCorrect && (
                <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 ml-2" />
              )}
              {isAnswerChecked && isSelected && !isCorrect && (
                <XCircle className="w-4 h-4 text-rose-500 shrink-0 ml-2" />
              )}
            </button>
          );
        })}
      </div>

      {/* Bottom Action Controls */}
      <div className="pt-2 flex items-center justify-between gap-3">
        <span className="text-xs text-zinc-400">
          {currentIndex + 1} of {questions.length} questions
        </span>

        {!isAnswerChecked ? (
          <button
            type="button"
            onClick={handleCheckAnswer}
            disabled={!selectedOption}
            className="btn-primary min-h-[44px] py-2.5 px-5 sm:px-6 text-xs sm:text-sm shadow-sm"
          >
            Check Answer
          </button>
        ) : (
          <button
            type="button"
            onClick={handleNextQuestion}
            className="btn-primary min-h-[44px] py-2.5 px-5 sm:px-6 text-xs sm:text-sm inline-flex items-center gap-1.5 shadow-sm"
          >
            <span>{currentIndex < questions.length - 1 ? "Next Question" : "View Results"}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
}
