import { useState, useEffect } from "react";
import {
  BookOpen,
  Sparkles,
  ArrowRight,
  ChevronLeft,
  Mic,
  PenLine,
  SpellCheck,
  ClipboardCheck,
  Loader2,
} from "lucide-react";
import toast from "react-hot-toast";
import { listWordlistSets, getWordlistSet, getWeekendArena } from "@/services/lmsService";
import { WordlistSetBrief, WordlistSetDetail, WeekendArenaOut } from "@/types";
import { VocabularyQuiz } from "@/components/VocabularyQuiz";
import { FourStageVocabTrainer } from "@/components/FourStageVocabTrainer";
import { VocabInteractiveStudio } from "@/components/VocabInteractiveStudio";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { EmptyState, LoadingRows } from "@/components/ui";

type StudyMode = "quiz" | "spelling" | "pronunciation" | "sentence" | "trainer" | "arena";

export default function StudentWordlistsPage() {
  const [sets, setSets] = useState<WordlistSetBrief[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedSet, setSelectedSet] = useState<WordlistSetDetail | null>(null);
  const [isLoadingDeck, setIsLoadingDeck] = useState(false);
  const [studyMode, setStudyMode] = useState<StudyMode>("spelling");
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

  const handleSelectSet = async (setId: string, preferredMode?: StudyMode) => {
    setIsLoadingDeck(true);
    let resolvedMode: StudyMode = preferredMode || "quiz";
    if (!preferredMode) {
      try {
        const savedMode = localStorage.getItem(`lms_vocab_mode_${setId}`) as StudyMode | null;
        if (savedMode && ["quiz", "spelling", "pronunciation", "sentence", "trainer"].includes(savedMode)) {
          resolvedMode = savedMode;
        }
      } catch {}
    }
    setStudyMode(resolvedMode);
    try {
      const detail = await getWordlistSet(setId);
      const safeItems = Array.isArray(detail?.items)
        ? detail.items
        : Array.isArray((detail as any)?.words)
          ? (detail as any).words
          : [];
      setSelectedSet({
        ...detail,
        items: safeItems,
      });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to load vocabulary deck");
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
      title: "Weekend Arena Quiz (15 Questions)",
      group_id: null,
      group_name: "Weekly Arena",
      created_by: "",
      created_at: new Date().toISOString(),
      items: arena.items,
    });
    setStudyMode("arena");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <ErrorBoundary>
      <div className="max-w-6xl mx-auto space-y-5 sm:space-y-6 pb-8 overflow-x-hidden">
        {isLoadingDeck ? (
          <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-12 flex items-center justify-center gap-2 text-sm text-[#5A626A]">
            <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
            <span>Opening vocabulary studio...</span>
          </div>
        ) : selectedSet ? (
          <div className="space-y-4">
            {/* Top Back + 4 Distinct Non-Overlapping Studio Modes */}
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={handleExitDeck}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] hover:bg-[#EFEAE0] text-xs font-bold text-[#1F242B] transition shrink-0"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>All Decks</span>
                </button>
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-bold text-[#1F242B] truncate">
                    {selectedSet.title}
                  </h2>
                  <p className="text-[11px] text-[#5A626A]">
                    {(selectedSet.items || []).length} words
                  </p>
                </div>
              </div>

              {studyMode !== "arena" && (
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-1.5 p-1.5 rounded-2xl bg-[#EFEAE0] border border-[#E5DEC9]">
                  {[
                    { id: "quiz" as const, label: "Quiz", icon: ClipboardCheck },
                    { id: "spelling" as const, label: "Missing Letters", icon: SpellCheck },
                    { id: "pronunciation" as const, label: "AI Pronunciation", icon: Mic },
                    { id: "sentence" as const, label: "AI Sentence", icon: PenLine },
                    { id: "trainer" as const, label: "4-Stage Mastery", icon: Sparkles },
                  ].map((tab) => {
                    const Icon = tab.icon;
                    const active = studyMode === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setStudyMode(tab.id);
                          try {
                            localStorage.setItem(`lms_vocab_mode_${selectedSet.id}`, tab.id);
                          } catch {}
                        }}
                        className={`min-h-[42px] px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition whitespace-nowrap ${
                          active
                            ? "bg-[#D97736] text-white shadow-xs"
                            : "bg-transparent text-[#1F242B] hover:bg-[#FFFFFF]/70"
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span>{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Active Studio Workspace */}
            <div className="rounded-2xl p-4 sm:p-6 lg:p-8 bg-[#FFFFFF] border border-[#E5DEC9] shadow-xs overflow-x-hidden">
              {studyMode === "quiz" && (
                <VocabularyQuiz
                  key={`quiz-${selectedSet.id}`}
                  setId={selectedSet.id}
                  title={selectedSet.title}
                  items={selectedSet.items || []}
                  onFinish={loadSets}
                  onExit={handleExitDeck}
                />
              )}
              {(studyMode === "spelling" || studyMode === "pronunciation" || studyMode === "sentence") && (
                <VocabInteractiveStudio
                  key={`studio-${selectedSet.id}`}
                  setId={selectedSet.id}
                  mode={studyMode}
                  title={selectedSet.title}
                  items={selectedSet.items || []}
                  onCompleteBlock={loadSets}
                />
              )}
              {studyMode === "trainer" && (
                <FourStageVocabTrainer
                  title={selectedSet.title}
                  items={selectedSet.items || []}
                  onCompleteAll={loadSets}
                />
              )}
              {studyMode === "arena" && (
                <VocabularyQuiz
                  setId={selectedSet.id}
                  title={selectedSet.title}
                  items={selectedSet.items || []}
                  onFinish={loadSets}
                  onExit={handleExitDeck}
                />
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Clean Warm-Light Studio Header */}
            <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#1F242B]">
                  Vocabulary Studio
                </h1>
                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#FDF1E8] text-[#BF6326] border border-[#E5DEC9]">
                  Quiz · Spelling · Pronunciation · AI Sentences
                </span>
              </div>
              <p className="text-xs sm:text-sm text-[#5A626A] max-w-2xl">
                Build typo-free Writing spelling with missing-letter challenges, train accurate pronunciation with AI coaching, and craft natural sentences with instant Mistake Bank saving.
              </p>
            </div>

            {/* Weekend Arena Quiz Banner */}
            {arena && arena.items && arena.items.length > 0 && (
              <div className="rounded-2xl p-4 sm:p-5 bg-[#FFFFFF] border border-[#E5DEC9] shadow-xs space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base sm:text-lg font-bold text-[#1F242B]">
                        Weekend Arena Quiz
                      </h2>
                      <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#FDF1E8] text-[#D97736] border border-[#E5DEC9]">
                        {arena.is_weekend ? "Active Now" : "Practice / Preview"}
                      </span>
                      {arena.user_attempt && (
                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                          Completed: {arena.user_attempt.score_percentage}%
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#5A626A]">
                      15-question weekly review generated from your group&apos;s vocabulary decks.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleStartArena}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs bg-[#D97736] hover:bg-[#BF6326] text-white shadow-xs transition whitespace-nowrap shrink-0"
                  >
                    <span>Start Arena</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {arena.top_performers && arena.top_performers.length > 0 && (
                  <div className="pt-2.5 border-t border-[#E5DEC9] flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-[#5A626A]">This week&apos;s leaders:</span>
                    {arena.top_performers.map((p, i) => (
                      <span
                        key={p.student_id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F7F4EE] border border-[#E5DEC9] font-medium text-[#1F242B]"
                      >
                        <span>#{i + 1}</span>
                        <span className="font-bold">{p.student_name}</span>
                        <span className="text-[10px] text-[#5A626A]">
                          ({p.score_percentage}%, {p.time_spent_seconds}s)
                        </span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Decluttered Vocabulary Deck Grid */}
            {isLoading ? (
              <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-6">
                <LoadingRows rows={4} />
              </div>
            ) : sets.length === 0 ? (
              <EmptyState
                title="No vocabulary decks assigned yet"
                description="Your teacher hasn't published any wordlists for your group yet. Check back soon!"
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {sets.map((s) => (
                  <div
                    key={s.id}
                    onClick={() => handleSelectSet(s.id)}
                    className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 hover:border-[#D97736] hover:shadow-sm cursor-pointer transition-all flex flex-col justify-between gap-4 group"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-[#D97736] flex items-center justify-center shrink-0">
                            <BookOpen className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <h3
                              className="font-bold text-[#1F242B] text-sm sm:text-base group-hover:text-[#D97736] transition truncate"
                              title={s.title}
                            >
                              {s.title}
                            </h3>
                            <span className="text-[11px] font-medium text-[#5A626A]">
                              {s.group_name || "Cohort Deck"}
                            </span>
                          </div>
                        </div>

                        <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-[#F7F4EE] text-[#1F242B] border border-[#E5DEC9] shrink-0">
                          {s.word_count} words
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#5A626A]">
                        {s.is_mastered && (
                          <span className="px-2 py-0.5 rounded-full font-bold bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                            Mastered
                          </span>
                        )}
                        {s.best_score != null && (
                          <span>
                            Best: <strong className="font-mono text-[#1F242B]">{s.best_score}%</strong>
                          </span>
                        )}
                        <span>
                          {new Date(s.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                        </span>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-[#E5DEC9] flex items-center justify-between">
                      <span className="text-xs font-bold text-[#D97736] inline-flex items-center gap-1 group-hover:translate-x-0.5 transition-transform">
                        <span>Open Studio</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                      <span className="text-[11px] font-medium text-[#5A626A]">
                        Quiz · Spelling · AI
                      </span>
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
