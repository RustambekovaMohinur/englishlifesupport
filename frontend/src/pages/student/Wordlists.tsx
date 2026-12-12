import React, { useState, useEffect } from "react";
import {
  BookOpen,
  Layers,
  Sparkles,
  ArrowRight,
  Eye,
  Loader2,
  ChevronLeft,
  Trophy,
  Clock,
  CheckCircle2,
} from "lucide-react";
import toast from "react-hot-toast";
import { listWordlistSets, getWordlistSet, getWeekendArena } from "@/services/lmsService";
import { WordlistSetBrief, WordlistSetDetail, WeekendArenaOut } from "@/types";
import { FlashcardDeck } from "@/components/FlashcardDeck";
import { VocabularyQuiz } from "@/components/VocabularyQuiz";
import { MatchPairsGame } from "@/components/MatchPairsGame";
import { FourStageVocabTrainer } from "@/components/FourStageVocabTrainer";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { EmptyState, LoadingRows } from "@/components/ui";

type StudyMode = "trainer" | "flashcards" | "quiz" | "match";

export default function StudentWordlistsPage() {
  const [sets, setSets] = useState<WordlistSetBrief[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedSet, setSelectedSet] = useState<WordlistSetDetail | null>(null);
  const [isLoadingDeck, setIsLoadingDeck] = useState(false);
  const [studyMode, setStudyMode] = useState<StudyMode>("trainer");
  const [arena, setArena] = useState<WeekendArenaOut | null>(null);

  useEffect(() => {
    loadSets();
    getWeekendArena().then(setArena).catch(() => null);
  }, []);

  const loadSets = () => {
    setIsLoading(true);
    listWordlistSets()
      .then(setSets)
      .catch((err) => {
        toast.error(err?.response?.data?.detail ?? "Failed to load vocabulary decks");
      })
      .finally(() => setIsLoading(false));
  };

  const handleSelectSet = async (setId: string, mode: StudyMode = "trainer") => {
    setIsLoadingDeck(true);
    setStudyMode(mode);
    try {
      const detail = await getWordlistSet(setId);
      const safeItems = Array.isArray(detail?.items)
        ? detail.items
        : (Array.isArray((detail as any)?.words)
            ? (detail as any).words
            : []);
      setSelectedSet({
        ...detail,
        items: safeItems,
      });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to load flashcard deck");
    } finally {
      setIsLoadingDeck(false);
    }
  };

  const handleExitDeck = () => {
    setSelectedSet(null);
  };

  const handleStartArena = () => {
    if (!arena || !arena.items || arena.items.length === 0) {
      toast.error("This week's Weekend Arena questions haven't been generated yet.");
      return;
    }
    setSelectedSet({
      id: "weekend-arena",
      title: "🏆 Weekend Arena Quiz (15 Questions)",
      group_id: null,
      group_name: "Weekly Arena",
      created_by: "",
      created_at: new Date().toISOString(),
      items: arena.items,
    });
    setStudyMode("quiz");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <ErrorBoundary>
      <div className="space-y-4 sm:space-y-6 overflow-x-hidden">
        {/* If a deck is open, display the interactive Flashcard player / Quiz / Match Game */}
        {selectedSet ? (
          <div className="space-y-3 sm:space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-3">
              <button
                type="button"
                onClick={handleExitDeck}
                className="inline-flex items-center gap-1.5 min-h-[36px] text-xs font-semibold text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white transition w-fit touch-manipulation"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Back to Vocabulary Decks</span>
              </button>

              <div className="flex items-center gap-1 p-1 rounded-xl bg-[#F5EFE6] border border-[#E7DEC8] select-none overflow-x-auto max-w-full scrollbar-none w-full sm:w-auto justify-start sm:justify-center">
                <button
                  type="button"
                  onClick={() => setStudyMode("trainer")}
                  className={`flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap touch-manipulation ${
                    studyMode === "trainer"
                      ? "bg-[#FF8C42] text-white shadow-xs"
                      : "text-[#1F2937] hover:bg-[#FFFFFF]/70"
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>4-Stage Trainer</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStudyMode("flashcards")}
                  className={`flex items-center gap-1.5 min-h-[44px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap touch-manipulation ${
                    studyMode === "flashcards"
                      ? "bg-[#FFFFFF] text-[#FF8C42] shadow-xs"
                      : "text-[#4B5563] hover:text-[#1F2937]"
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Flashcards</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStudyMode("quiz")}
                  className={`flex items-center gap-1.5 min-h-[44px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap touch-manipulation ${
                    studyMode === "quiz"
                      ? "bg-[#FFFFFF] text-[#FF8C42] shadow-xs"
                      : "text-[#4B5563] hover:text-[#1F2937]"
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Practice Quiz</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStudyMode("match")}
                  className={`flex items-center gap-1.5 min-h-[44px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap touch-manipulation ${
                    studyMode === "match"
                      ? "bg-[#FFFFFF] text-[#FF8C42] shadow-xs"
                      : "text-[#4B5563] hover:text-[#1F2937]"
                  }`}
                >
                  <span>Match Pairs</span>
                </button>
              </div>
            </div>

            <div className="card p-3 sm:p-6 lg:p-8 bg-[#FFFFFF] border border-[#E7DEC8] overflow-x-hidden">
              {studyMode === "trainer" && (
                <FourStageVocabTrainer
                  title={selectedSet.title}
                  items={selectedSet.items || []}
                  onCompleteAll={loadSets}
                />
              )}
              {studyMode === "flashcards" && (
                <FlashcardDeck
                  items={selectedSet.items || []}
                  title={selectedSet.title}
                  onClose={handleExitDeck}
                />
              )}
              {studyMode === "quiz" && (
                <VocabularyQuiz
                  setId={selectedSet.id}
                  title={selectedSet.title}
                  items={selectedSet.items || []}
                  onFinish={() => {
                    loadSets();
                  }}
                  onExit={handleExitDeck}
                />
              )}
              {studyMode === "match" && (
                <MatchPairsGame
                  items={selectedSet.items || []}
                  title={selectedSet.title}
                  onExit={handleExitDeck}
                />
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3">
              <div>
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-900 dark:text-white flex items-center gap-2 flex-wrap">
                  <span>Vocabulary & Flashcards</span>
                  <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-brand-50 dark:bg-brand-950/50 text-brand-700 dark:text-brand-300 border border-brand-200 dark:border-brand-800">
                    Interactive Practice
                  </span>
                </h1>
                <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
                  Master new words, definitions, and American / British pronunciations using 3D interactive flashcard decks, bilingual quizzes, and matching games.
                </p>
              </div>
            </div>

            {/* Weekend Arena Quiz Banner */}
            {arena && arena.items && arena.items.length > 0 && (
              <div className="relative overflow-hidden rounded-2xl p-4 sm:p-5 bg-gradient-to-br from-amber-500/10 via-purple-500/10 to-indigo-500/10 border border-amber-500/30 dark:border-amber-500/20 shadow-sm space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xl">🏆</span>
                      <h2 className="text-base sm:text-lg font-black text-zinc-900 dark:text-white tracking-tight">
                        Weekend Arena Quiz
                      </h2>
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                        {arena.is_weekend ? "🔥 Active Now" : "🎯 Practice / Preview"}
                      </span>
                      {arena.user_attempt && (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                          ✅ Completed: {arena.user_attempt.score_percentage}%
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-600 dark:text-zinc-400 max-w-2xl">
                      An auto-generated 15-question quiz from this week&apos;s vocabulary lists. Top scorers and fastest finishers earn 🥇 Gold, 🥈 Silver, and 🥉 Bronze badges!
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleStartArena}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs bg-gradient-to-r from-amber-500 to-indigo-600 text-white shadow-md hover:opacity-95 transition-all whitespace-nowrap active:scale-95 shrink-0"
                  >
                    <span>🚀 Start Arena</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Top 3 Podium preview */}
                {arena.top_performers && arena.top_performers.length > 0 && (
                  <div className="pt-2 border-t border-amber-500/10 flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-zinc-500 dark:text-zinc-400">This week's leaders:</span>
                    {arena.top_performers.map((p, i) => (
                      <span
                        key={p.student_id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-zinc-800/80 border border-zinc-200/80 dark:border-zinc-700 font-medium text-zinc-800 dark:text-zinc-200"
                      >
                        <span>{i === 0 ? "🥇" : i === 1 ? "🥈" : "🥉"}</span>
                        <span className="font-bold">{p.student_name}</span>
                        <span className="text-[10px] text-zinc-400">({p.score_percentage}%, {p.time_spent_seconds}s)</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Deck List */}
            {isLoading ? (
              <div className="card p-6">
                <LoadingRows rows={4} />
              </div>
            ) : sets.length === 0 ? (
              <EmptyState
                title="No vocabulary decks assigned yet"
                description="Your teacher hasn't published any wordlists for your cohort yet. Check back soon!"
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {sets.map((s) => (
                  <div
                    key={s.id}
                    onClick={() => handleSelectSet(s.id)}
                    className="card hover:shadow-md hover:border-brand-300 dark:hover:border-brand-700 cursor-pointer transition-all flex flex-col justify-between group"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="p-2.5 rounded-2xl bg-brand-50 dark:bg-brand-950/40 text-brand-600 dark:text-brand-400 group-hover:scale-110 transition-transform">
                            <BookOpen className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="font-bold text-zinc-900 dark:text-white text-sm group-hover:text-brand-600 dark:group-hover:text-brand-400 transition truncate" title={s.title}>
                              {s.title}
                            </h3>
                            <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                              {s.group_name || "General Vocabulary"}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {s.is_mastered && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/80 flex items-center gap-1">
                              ⭐ Mastered
                            </span>
                          )}
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-800/60">
                            {s.word_count} words
                          </span>
                        </div>
                      </div>

                      {/* Stats row if attempted */}
                      {(s.best_score != null || s.best_time_seconds != null) && (
                        <div className="flex items-center gap-3 mt-3 text-[11px] text-zinc-500 dark:text-zinc-400">
                          {s.best_score != null && (
                            <span className="inline-flex items-center gap-1">
                              <span>Best Score:</span>
                              <strong className={s.best_score === 100 ? "text-emerald-600 font-bold" : "text-zinc-700 dark:text-zinc-200 font-mono"}>
                                {s.best_score}%
                              </strong>
                            </span>
                          )}
                          {s.best_time_seconds != null && (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px]">
                              ⏱️ {Math.floor(s.best_time_seconds / 60)}m {s.best_time_seconds % 60}s
                            </span>
                          )}
                        </div>
                      )}

                      <p className="text-[11px] text-zinc-400 mt-2">
                        Published: {new Date(s.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                      </p>
                    </div>

                    <div className="pt-4 mt-4 border-t border-zinc-100 dark:border-zinc-800 flex items-center justify-between">
                      <span className="text-xs font-semibold text-brand-600 dark:text-brand-400 flex items-center gap-1 group-hover:translate-x-0.5 transition-transform">
                        <span>Study Deck</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </span>

                      <div className="flex items-center gap-2 text-[11px] text-zinc-400 dark:text-zinc-500">
                        <span>🎴 Flashcards</span>
                        <span>•</span>
                        <span>📝 Quiz</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </ErrorBoundary>
  );
}
