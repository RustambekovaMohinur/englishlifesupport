import { useEffect, useMemo, useRef, useState } from "react";
import {
  Volume2,
  RotateCw,
  CheckCircle2,
  RefreshCw,
  ArrowRight,
  Sparkles,
  Loader2,
  BookOpen,
  BookMarked,
} from "lucide-react";
import toast from "react-hot-toast";
import { WordlistItem, parseWordMeanings } from "@/types";
import { generateVocabGapFillStory, createStudentMistake, GapFillStoryResponse } from "@/services/lmsService";
import { triggerSubmissionCelebration } from "@/components/SubmissionCelebrationOverlay";

interface FourStageVocabTrainerProps {
  title: string;
  items: WordlistItem[];
  onCompleteAll?: () => void;
}

type StageNum = 1 | 2 | 3 | 4;

interface NormalizedWord {
  key: string;
  word: string;
  pos: string;
  phonetic: string;
  definition: string;
  uzbek: string;
  example: string;
  audioUrl: string | null;
}

function playSuccessChime() {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12); // A5
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.24);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {
    // ignore audio context restrictions
  }
}

function speakWord(word: string, audioUrl?: string | null) {
  if (audioUrl) {
    try {
      const audio = new Audio(audioUrl);
      audio.play().catch(() => {
        if ("speechSynthesis" in window) {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(word);
          u.lang = "en-US";
          u.rate = 0.92;
          window.speechSynthesis.speak(u);
        }
      });
      return;
    } catch {
      // fallback below
    }
  }
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(word);
    u.lang = "en-US";
    u.rate = 0.92;
    window.speechSynthesis.speak(u);
  }
}

function shuffleList<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function FourStageVocabTrainer({
  title,
  items,
  onCompleteAll,
}: FourStageVocabTrainerProps) {
  const allWords: NormalizedWord[] = useMemo(() => {
    return (items || [])
      .filter((it) => it && it.word && it.word.trim())
      .map((it, idx) => {
        const parsed = parseWordMeanings(it);
        return {
          key: it.id || `${it.word}-${idx}`,
          word: it.word.trim(),
          pos: (it.part_of_speech || "").trim(),
          phonetic: (it.phonetic || "").trim(),
          definition: parsed.definition || `English meaning of "${it.word.trim()}"`,
          uzbek: parsed.uzbek || parsed.definition || it.word.trim(),
          example: (it.example || "").trim(),
          audioUrl: it.audio_us_url || it.audio_gb_url || null,
        };
      });
  }, [items]);

  // Automatically chunk large wordlists (e.g. 50–60+ words) into manageable 16-word blocks
  // so 100% of teacher's words participate without overwhelming the student.
  const BLOCK_SIZE = 16;
  const wordBlocks: NormalizedWord[][] = useMemo(() => {
    if (allWords.length === 0) return [];
    const chunks: NormalizedWord[][] = [];
    for (let i = 0; i < allWords.length; i += BLOCK_SIZE) {
      chunks.push(allWords.slice(i, i + BLOCK_SIZE));
    }
    return chunks;
  }, [allWords]);

  const vocabProgressKey = useMemo(
    () => `lms_vocab_blocks_${(title || "deck").toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 48)}_${allWords.length}`,
    [title, allWords.length]
  );

  const [activeBlockIdx, setActiveBlockIdx] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(vocabProgressKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.activeBlockIdx === "number" && parsed.activeBlockIdx >= 0) {
          return parsed.activeBlockIdx;
        }
      }
    } catch {}
    return 0;
  });
  const [completedBlocks, setCompletedBlocks] = useState<number[]>(() => {
    try {
      const raw = localStorage.getItem(vocabProgressKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.completedBlocks)) return parsed.completedBlocks;
      }
    } catch {}
    return [];
  });

  useEffect(() => {
    try {
      const raw = localStorage.getItem(vocabProgressKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        const safeIdx =
          typeof parsed?.activeBlockIdx === "number" && parsed.activeBlockIdx < Math.max(1, wordBlocks.length)
            ? parsed.activeBlockIdx
            : 0;
        setActiveBlockIdx(safeIdx);
        setCompletedBlocks(Array.isArray(parsed?.completedBlocks) ? parsed.completedBlocks : []);
        return;
      }
    } catch {}
    setActiveBlockIdx(0);
    setCompletedBlocks([]);
  }, [vocabProgressKey, wordBlocks.length]);

  useEffect(() => {
    try {
      localStorage.setItem(vocabProgressKey, JSON.stringify({ activeBlockIdx, completedBlocks }));
    } catch {}
  }, [vocabProgressKey, activeBlockIdx, completedBlocks]);

  const words = wordBlocks[activeBlockIdx] || allWords;

  const [stage, setStage] = useState<StageNum>(1);
  const [completedStages, setCompletedStages] = useState<StageNum[]>([]);

  // --- Stage 1: Smart Flashcards (100% of words in active block) ---
  const [cardQueue, setCardQueue] = useState<NormalizedWord[]>([]);
  const [masteredKeys, setMasteredKeys] = useState<string[]>([]);
  const [isFlipped, setIsFlipped] = useState(false);

  useEffect(() => {
    setCardQueue(words);
    setMasteredKeys([]);
    setIsFlipped(false);
    setStage(1);
    setCompletedStages([]);
  }, [words]);

  const currentCard = cardQueue[0] || null;

  const markStageDone = (s: StageNum) => {
    setCompletedStages((prev) => (prev.includes(s) ? prev : [...prev, s]));
  };

  const handleCardReviewAgain = () => {
    if (!currentCard) return;
    setIsFlipped(false);
    setCardQueue((prev) => [...prev.slice(1), prev[0]]);
  };

  const handleCardMastered = () => {
    if (!currentCard) return;
    playSuccessChime();
    setIsFlipped(false);
    setMasteredKeys((prev) => (prev.includes(currentCard.key) ? prev : [...prev, currentCard.key]));
    const remaining = cardQueue.slice(1);
    setCardQueue(remaining);
    if (remaining.length === 0) {
      markStageDone(1);
      toast.success("1-bosqich yakunlandi! Endi Definition Matching ga o'ting.");
    }
  };

  // --- Stage 2: Definition Matching (ALL words in active block, in sub-rounds of 6) ---
  const MATCH_ROUND_SIZE = 6;
  const [s2RoundIdx, setS2RoundIdx] = useState(0);
  const s2TotalRounds = Math.max(1, Math.ceil(words.length / MATCH_ROUND_SIZE));
  const stage2Words = useMemo(
    () => words.slice(s2RoundIdx * MATCH_ROUND_SIZE, (s2RoundIdx + 1) * MATCH_ROUND_SIZE),
    [words, s2RoundIdx]
  );
  const [stage2Defs, setStage2Defs] = useState<NormalizedWord[]>([]);
  const [s2SelectedWord, setS2SelectedWord] = useState<string | null>(null);
  const [s2Matched, setS2Matched] = useState<string[]>([]);
  const [s2WrongKey, setS2WrongKey] = useState<string | null>(null);

  useEffect(() => {
    setS2RoundIdx(0);
  }, [words]);

  useEffect(() => {
    setStage2Defs(shuffleList(stage2Words));
    setS2SelectedWord(null);
    setS2Matched([]);
  }, [stage2Words]);

  const handleStage2PickDef = (defKey: string) => {
    if (!s2SelectedWord || s2Matched.includes(defKey)) return;
    if (s2SelectedWord === defKey) {
      playSuccessChime();
      const nextMatched = [...s2Matched, defKey];
      setS2Matched(nextMatched);
      setS2SelectedWord(null);
      if (nextMatched.length === stage2Words.length) {
        if (s2RoundIdx + 1 < s2TotalRounds) {
          toast.success(`Round ${s2RoundIdx + 1}/${s2TotalRounds} yakunlandi! Keyingi so'zlar yuklanmoqda...`);
          window.setTimeout(() => setS2RoundIdx((r) => r + 1), 450);
        } else {
          markStageDone(2);
          toast.success("2-bosqich 100% yakunlandi! Paraphrasing a'lo.");
        }
      }
    } else {
      setS2WrongKey(defKey);
      window.setTimeout(() => setS2WrongKey(null), 500);
    }
  };

  // --- Stage 3: Uzbek Translation & Synonym Matching (ALL words in active block, in sub-rounds of 6) ---
  const [s3RoundIdx, setS3RoundIdx] = useState(0);
  const s3TotalRounds = Math.max(1, Math.ceil(words.length / MATCH_ROUND_SIZE));
  const stage3Words = useMemo(
    () => words.slice(s3RoundIdx * MATCH_ROUND_SIZE, (s3RoundIdx + 1) * MATCH_ROUND_SIZE),
    [words, s3RoundIdx]
  );
  const [stage3Targets, setStage3Targets] = useState<NormalizedWord[]>([]);
  const [s3SelectedWord, setS3SelectedWord] = useState<string | null>(null);
  const [s3Matched, setS3Matched] = useState<string[]>([]);
  const [s3WrongKey, setS3WrongKey] = useState<string | null>(null);

  useEffect(() => {
    setS3RoundIdx(0);
  }, [words]);

  useEffect(() => {
    setStage3Targets(shuffleList(stage3Words));
    setS3SelectedWord(null);
    setS3Matched([]);
  }, [stage3Words]);

  const handleStage3PickTarget = (targetKey: string) => {
    if (!s3SelectedWord || s3Matched.includes(targetKey)) return;
    if (s3SelectedWord === targetKey) {
      playSuccessChime();
      const matchedObj = stage3Words.find((w) => w.key === targetKey);
      if (matchedObj) speakWord(matchedObj.word, matchedObj.audioUrl);
      const nextMatched = [...s3Matched, targetKey];
      setS3Matched(nextMatched);
      setS3SelectedWord(null);
      if (nextMatched.length === stage3Words.length) {
        if (s3RoundIdx + 1 < s3TotalRounds) {
          toast.success(`Round ${s3RoundIdx + 1}/${s3TotalRounds} yakunlandi! Keyingi so'zlar yuklanmoqda...`);
          window.setTimeout(() => setS3RoundIdx((r) => r + 1), 450);
        } else {
          markStageDone(3);
          toast.success("3-bosqich 100% yakunlandi! Endi AI Story bosqichiga o'ting.");
        }
      }
    } else {
      setS3WrongKey(targetKey);
      window.setTimeout(() => setS3WrongKey(null), 500);
    }
  };

  // --- Stage 4: AI Gap-Fill Story (Gemini) ---
  const [story, setStory] = useState<GapFillStoryResponse | null>(null);
  const [loadingStory, setLoadingStory] = useState(false);
  const [blankAnswers, setBlankAnswers] = useState<Record<number, string>>({});
  const [activeBlankIdx, setActiveBlankIdx] = useState<number | null>(null);
  const [storyChecked, setStoryChecked] = useState(false);
  const [storyGraded, setStoryGraded] = useState(false);
  const [storyScore, setStoryScore] = useState<{ correct: number; total: number } | null>(null);
  const [savingMissed, setSavingMissed] = useState(false);
  const [savedMissedDone, setSavedMissedDone] = useState(false);
  const storyRequestedRef = useRef(false);

  const handleSaveMissedToMistakeBank = async () => {
    if (!story || savingMissed || savedMissedDone) return;
    const missed = story.blanks.filter((b) => {
      const userVal = (blankAnswers[b.index] || "").trim().toLowerCase();
      return userVal !== b.answer.trim().toLowerCase();
    });
    if (missed.length === 0) return;
    setSavingMissed(true);
    try {
      for (const b of missed) {
        const typed = (blankAnswers[b.index] || "").trim();
        await createStudentMistake({
          skill: "vocabulary",
          topic: title,
          mistake_text: typed ? `Blank #${b.index}: "${typed}"` : `Blank #${b.index}: (missed word)`,
          correction_text: b.answer,
          explanation: b.hint,
        });
      }
      setSavedMissedDone(true);
      toast.success(`${missed.length} ta so'z Mistake Bank ga saqlandi!`);
    } catch {
      toast.error("Mistake Bank ga saqlashda xatolik yuz berdi.");
    } finally {
      setSavingMissed(false);
    }
  };

  const loadGapFillStory = async () => {
    if (words.length === 0) return;
    setLoadingStory(true);
    setStoryChecked(false);
    setStoryGraded(false);
    setStoryScore(null);
    setSavedMissedDone(false);
    setBlankAnswers({});
    try {
      const res = await generateVocabGapFillStory({
        title,
        words: words.slice(0, 8).map((w) => ({
          word: w.word,
          definition: w.definition,
          uzbek_translation: w.uzbek,
          example: w.example,
        })),
      });
      setStory(res);
      setActiveBlankIdx(res.blanks[0]?.index ?? null);
    } catch {
      toast.error("AI hikoya yaratishda xatolik yuz berdi.");
    } finally {
      setLoadingStory(false);
    }
  };

  useEffect(() => {
    setStory(null);
    setStoryChecked(false);
    setStoryGraded(false);
    setStoryScore(null);
    setBlankAnswers({});
    storyRequestedRef.current = false;
  }, [activeBlockIdx]);

  useEffect(() => {
    if (stage === 4 && !story && !storyRequestedRef.current && words.length > 0) {
      storyRequestedRef.current = true;
      loadGapFillStory();
    }
  }, [stage, story, words.length]);

  const handleGradeStory = () => {
    if (!story) return;
    let correct = 0;
    for (const b of story.blanks) {
      const userVal = (blankAnswers[b.index] || "").trim().toLowerCase();
      const targetVal = b.answer.trim().toLowerCase();
      if (userVal === targetVal) {
        correct += 1;
      }
    }
    setStoryChecked(true);
    setStoryScore({ correct, total: story.blanks.length });

    // Strict 100%-Correct Lock Before Submit: block completion if even 1 blank is wrong/empty
    if (correct < story.blanks.length) {
      const remaining = story.blanks.length - correct;
      toast.error(
        `Topshirish bloklandi: ${remaining} ta bo'shliq xato yoki to'ldirilmagan. Barcha javoblar 100% to'g'ri bo'lgach topshiring!`,
        { id: "vocab-strict-gate", duration: 4000 }
      );
      return;
    }

    setStoryGraded(true);
    markStageDone(4);
    setCompletedBlocks((prev) => (prev.includes(activeBlockIdx) ? prev : [...prev, activeBlockIdx]));
    playSuccessChime();
    triggerSubmissionCelebration({
      stars: 15,
      title: `Block ${activeBlockIdx + 1} — 100% Mastered!`,
      subtitle: `${title} — barcha ${story.blanks.length}/${story.blanks.length} so'z to'g'ri joylashtirildi`,
    });
    if (onCompleteAll) onCompleteAll();
  };

  if (words.length === 0) {
    return (
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#F7F4EE] p-8 text-center text-sm text-[#5A626A]">
        Bu ro'yxatda hali so'zlar mavjud emas.
      </div>
    );
  }

  const stageMeta: { num: StageNum; label: string }[] = [
    { num: 1, label: "1. Flashcards" },
    { num: 2, label: "2. Definitions" },
    { num: 3, label: "3. Uzbek Match" },
    { num: 4, label: "4. AI Story" },
  ];

  const wordBankPool = useMemo(() => {
    if (!story) return [];
    return shuffleList(story.blanks.map((b) => b.answer));
  }, [story]);

  return (
    <div className="space-y-5 overflow-x-hidden">
      {/* Automatic 16-Word Block Selector (Ensures 100% of teacher's words participate cleanly) */}
      {wordBlocks.length > 1 && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#F7F4EE] p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[#1F242B]">
              Jami {allWords.length} ta so&apos;z · {wordBlocks.length} ta qulay blokga bo&apos;lingan (100% so&apos;z qamrovi)
            </span>
            <span className="font-semibold text-[#3F7A5E]">
              {completedBlocks.length}/{wordBlocks.length} blok yakunlandi
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {wordBlocks.map((blk, bIdx) => {
              const startNum = bIdx * BLOCK_SIZE + 1;
              const endNum = startNum + blk.length - 1;
              const isActive = activeBlockIdx === bIdx;
              const isDone = completedBlocks.includes(bIdx);
              return (
                <button
                  key={bIdx}
                  type="button"
                  onClick={() => setActiveBlockIdx(bIdx)}
                  className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 transition ${
                    isActive
                      ? "bg-[#D97736] text-white border-[#D97736]"
                      : isDone
                        ? "bg-[#EEF5F0] text-[#3F7A5E] border-[#C5DBCC]"
                        : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
                  }`}
                >
                  {isDone && !isActive && <CheckCircle2 className="w-3.5 h-3.5" />}
                  <span>
                    Block {bIdx + 1} ({startNum}–{endNum})
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 4-Stage Progress Stepper */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {stageMeta.map((s) => {
          const isActive = stage === s.num;
          const isDone = completedStages.includes(s.num);
          return (
            <button
              key={s.num}
              type="button"
              onClick={() => setStage(s.num)}
              className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-colors ${
                isActive
                  ? "bg-[#D97736] text-white border-[#D97736] shadow-sm"
                  : isDone
                    ? "bg-[#EEF5F0] text-[#3D634B] border-[#C5DBCC]"
                    : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
              }`}
            >
              {isDone && !isActive && <CheckCircle2 className="w-3.5 h-3.5 text-[#3F7A5E] shrink-0" />}
              <span className="truncate">{s.label}</span>
            </button>
          );
        })}
      </div>

      {/* STAGE 1: SMART FLASHCARDS */}
      {stage === 1 && (
        <div className="space-y-4">
          <div className="flex items-center justify-between text-xs font-semibold text-[#5A626A]">
            <span>
              O'zlashtirildi: <strong className="text-[#1F242B]">{masteredKeys.length}</strong> / {words.length}
            </span>
            <span>Qolgan kartalar: {cardQueue.length}</span>
          </div>

          {currentCard ? (
            <div className="space-y-4">
              <div
                onClick={() => setIsFlipped((f) => !f)}
                className="cursor-pointer rounded-2xl border border-[#E5DEC9] bg-[#F7F4EE] p-6 sm:p-8 min-h-[240px] flex flex-col justify-between transition-all hover:border-[#D97736]/60 select-none"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-lg bg-[#EFEAE0] text-[#1F242B]">
                    {isFlipped ? "Ma'nosi va misol" : currentCard.pos || "Vocabulary"}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      speakWord(currentCard.word, currentCard.audioUrl);
                    }}
                    className="min-h-[44px] min-w-[44px] rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] text-[#D97736] flex items-center justify-center hover:bg-[#EFEAE0]"
                    title="Talaffuzni tinglash"
                  >
                    <Volume2 className="w-5 h-5" />
                  </button>
                </div>

                {!isFlipped ? (
                  <div className="text-center py-6 space-y-2">
                    <h2 className="text-2xl sm:text-3xl font-extrabold text-[#1F242B] tracking-tight break-words">
                      {currentCard.word}
                    </h2>
                    {currentCard.phonetic && (
                      <p className="text-sm font-mono text-[#5A626A]">{currentCard.phonetic}</p>
                    )}
                    <p className="text-xs text-[#5A626A] pt-3 inline-flex items-center gap-1.5">
                      <RotateCw className="w-3.5 h-3.5" />
                      Tarjima va misolni ko'rish uchun bosing
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3 py-3 text-left">
                    <div>
                      <p className="text-[11px] font-bold uppercase text-[#5A626A]">O'zbekcha ma'nosi</p>
                      <p className="text-base sm:text-lg font-bold text-[#1F242B]">{currentCard.uzbek}</p>
                    </div>
                    <div>
                      <p className="text-[11px] font-bold uppercase text-[#5A626A]">English Definition</p>
                      <p className="text-sm text-[#374151] leading-relaxed">{currentCard.definition}</p>
                    </div>
                    {currentCard.example && (
                      <div className="p-3 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9]">
                        <p className="text-[11px] font-bold uppercase text-[#D97736] mb-0.5">Example</p>
                        <p className="text-xs sm:text-sm italic text-[#1F242B]">"{currentCard.example}"</p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={handleCardReviewAgain}
                  className="min-h-[44px] px-4 py-3 rounded-xl bg-[#EFEAE0] hover:bg-[#ECE2D0] text-[#1F242B] font-bold text-xs sm:text-sm border border-[#E5DEC9] transition-colors"
                >
                  Review Again
                </button>
                <button
                  type="button"
                  onClick={handleCardMastered}
                  className="min-h-[44px] px-4 py-3 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white font-bold text-xs sm:text-sm transition-colors shadow-sm"
                >
                  Mastered ✓
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-[#C5DBCC] bg-[#EEF5F0]/50 p-6 text-center space-y-3">
              <CheckCircle2 className="w-10 h-10 text-[#3F7A5E] mx-auto" />
              <h3 className="text-base font-bold text-[#1F242B]">Barcha flashcardlar o'zlashtirildi!</h3>
              <div className="flex flex-wrap justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setCardQueue(words);
                    setMasteredKeys([]);
                  }}
                  className="min-h-[44px] px-4 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] text-xs font-bold text-[#1F242B]"
                >
                  Qayta takrorlash
                </button>
                <button
                  type="button"
                  onClick={() => setStage(2)}
                  className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2"
                >
                  2-bosqich: Definitions
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* STAGE 2: DEFINITION MATCHING */}
      {stage === 2 && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs sm:text-sm text-[#5A626A]">
              Chapdan so'zni tanlang, so'ng o'ngdan uning inglizcha ta'rifini bosing.
            </p>
            <span className="text-xs font-bold text-[#1F242B] shrink-0">
              {s2Matched.length} / {stage2Words.length}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-2">
              {stage2Words.map((w) => {
                const matched = s2Matched.includes(w.key);
                const selected = s2SelectedWord === w.key;
                return (
                  <button
                    key={w.key}
                    type="button"
                    disabled={matched}
                    onClick={() => setS2SelectedWord(w.key)}
                    className={`w-full text-left min-h-[44px] px-4 py-3 rounded-xl border text-sm font-bold transition ${
                      matched
                        ? "bg-[#EEF5F0] border-[#C5DBCC] text-[#3F7A5E] opacity-60"
                        : selected
                          ? "bg-[#FDF1E8] border-[#D97736] text-[#1F242B]"
                          : "bg-[#F7F4EE] border-[#E5DEC9] text-[#1F242B] hover:bg-[#EFEAE0]"
                    }`}
                  >
                    {w.word}
                  </button>
                );
              })}
            </div>

            <div className="space-y-2">
              {stage2Defs.map((w) => {
                const matched = s2Matched.includes(w.key);
                const wrong = s2WrongKey === w.key;
                return (
                  <button
                    key={w.key}
                    type="button"
                    disabled={matched}
                    onClick={() => handleStage2PickDef(w.key)}
                    className={`w-full text-left min-h-[44px] px-4 py-3 rounded-xl border text-xs sm:text-sm transition leading-snug ${
                      matched
                        ? "bg-[#EEF5F0] border-[#C5DBCC] text-[#3F7A5E] opacity-60"
                        : wrong
                          ? "bg-rose-50 border-rose-300 text-rose-700"
                          : "bg-[#FFFFFF] border-[#E5DEC9] text-[#374151] hover:bg-[#F7F4EE]"
                    }`}
                  >
                    {w.definition}
                  </button>
                );
              })}
            </div>
          </div>

          {s2Matched.length === stage2Words.length && (
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setStage(3)}
                className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2"
              >
                3-bosqich: Uzbek & Synonyms
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* STAGE 3: TRANSLATION & SYNONYM MATCHING */}
      {stage === 3 && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs sm:text-sm text-[#5A626A]">
              Inglizcha so'zni uning o'zbekcha tarjimasi bilan juftlang (to'g'ri javobda talaffuz eshitiladi).
            </p>
            <span className="text-xs font-bold text-[#1F242B] shrink-0">
              {s3Matched.length} / {stage3Words.length}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-2">
              {stage3Words.map((w) => {
                const matched = s3Matched.includes(w.key);
                const selected = s3SelectedWord === w.key;
                return (
                  <button
                    key={w.key}
                    type="button"
                    disabled={matched}
                    onClick={() => setS3SelectedWord(w.key)}
                    className={`w-full text-left min-h-[44px] px-4 py-3 rounded-xl border text-sm font-bold transition ${
                      matched
                        ? "bg-[#EEF5F0] border-[#C5DBCC] text-[#3F7A5E] opacity-60"
                        : selected
                          ? "bg-[#FDF1E8] border-[#D97736] text-[#1F242B]"
                          : "bg-[#F7F4EE] border-[#E5DEC9] text-[#1F242B] hover:bg-[#EFEAE0]"
                    }`}
                  >
                    {w.word}
                  </button>
                );
              })}
            </div>

            <div className="space-y-2">
              {stage3Targets.map((w) => {
                const matched = s3Matched.includes(w.key);
                const wrong = s3WrongKey === w.key;
                return (
                  <button
                    key={w.key}
                    type="button"
                    disabled={matched}
                    onClick={() => handleStage3PickTarget(w.key)}
                    className={`w-full text-left min-h-[44px] px-4 py-3 rounded-xl border text-xs sm:text-sm transition ${
                      matched
                        ? "bg-[#EEF5F0] border-[#C5DBCC] text-[#3F7A5E] opacity-60"
                        : wrong
                          ? "bg-rose-50 border-rose-300 text-rose-700"
                          : "bg-[#FFFFFF] border-[#E5DEC9] text-[#374151] hover:bg-[#F7F4EE]"
                    }`}
                  >
                    {w.uzbek}
                  </button>
                );
              })}
            </div>
          </div>

          {s3Matched.length === stage3Words.length && (
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setStage(4)}
                className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2"
              >
                4-bosqich: AI Gap-Fill Story
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* STAGE 4: AI GAP-FILL STORY (GEMINI) */}
      {stage === 4 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#D97736]" />
              <h3 className="text-sm sm:text-base font-bold text-[#1F242B]">
                {story?.story_title || "AI Gap-Fill Story"}
              </h3>
            </div>
            <button
              type="button"
              disabled={loadingStory}
              onClick={loadGapFillStory}
              className="min-h-[40px] px-3 rounded-xl bg-[#EFEAE0] hover:bg-[#ECE2D0] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5 border border-[#E5DEC9]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStory ? "animate-spin" : ""}`} />
              Yangi hikoya
            </button>
          </div>

          {loadingStory ? (
            <div className="flex items-center justify-center gap-2 py-12 rounded-2xl bg-[#F7F4EE] border border-[#E5DEC9] text-sm text-[#5A626A]">
              <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
              <span>Gemini AI sizning so'zlaringiz asosida hikoya tuzmoqda...</span>
            </div>
          ) : story ? (
            <div className="space-y-4">
              {/* Tappable Word Bank */}
              <div className="p-3.5 rounded-xl bg-[#EFEAE0] border border-[#E5DEC9] space-y-2">
                <p className="text-[11px] font-bold uppercase text-[#5A626A] flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-[#D97736]" />
                  Word Bank (yozishingiz yoki bosib to'ldirishingiz mumkin)
                </p>
                <div className="flex flex-wrap gap-2">
                  {wordBankPool.map((w, i) => (
                    <button
                      key={`${w}-${i}`}
                      type="button"
                      disabled={storyGraded}
                      onClick={() => {
                        if (activeBlankIdx !== null) {
                          setBlankAnswers((prev) => ({ ...prev, [activeBlankIdx]: w }));
                        }
                      }}
                      className="min-h-[44px] px-3.5 py-1.5 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] text-xs font-bold text-[#1F242B] hover:border-[#D97736] transition"
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>

              {/* Passage with Inline Blanks */}
              <div className="rounded-2xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 sm:p-6 text-sm sm:text-base text-[#1F242B] leading-loose">
                {story.passage.split(/(___\d+___)/g).map((segment, i) => {
                  const match = segment.match(/^___(\d+)___$/);
                  if (!match) return <span key={i}>{segment}</span>;
                  const idxNum = Number(match[1]);
                  const blankObj = story.blanks.find((b) => b.index === idxNum);
                  const val = blankAnswers[idxNum] || "";
                  const isCorrect =
                    (storyChecked || storyGraded) &&
                    blankObj &&
                    val.trim().toLowerCase() === blankObj.answer.trim().toLowerCase();

                  return (
                    <span key={i} className="inline-flex flex-col align-middle mx-1 my-1">
                      <input
                        type="text"
                        disabled={storyGraded}
                        value={val}
                        onFocus={() => setActiveBlankIdx(idxNum)}
                        onChange={(e) =>
                          setBlankAnswers((prev) => ({ ...prev, [idxNum]: e.target.value }))
                        }
                        placeholder={`#${idxNum}`}
                        className={`w-28 sm:w-40 max-w-full min-h-[40px] px-2.5 py-1 rounded-lg border text-xs sm:text-sm font-bold text-center focus:outline-none focus:ring-2 focus:ring-[#D97736] ${
                          storyGraded || storyChecked
                            ? isCorrect
                              ? "bg-[#EEF5F0] border-[#3F7A5E] text-[#3F7A5E]"
                              : "bg-rose-50 border-rose-400 text-rose-800"
                            : activeBlankIdx === idxNum
                              ? "bg-[#FFFFFF] border-[#D97736]"
                              : "bg-[#FFFFFF] border-[#E5DEC9]"
                        }`}
                      />
                      {storyChecked && !storyGraded && !isCorrect && blankObj && (
                        <span className="text-[10px] font-semibold text-rose-700 text-center max-w-[160px] truncate" title={blankObj.hint}>
                          Hint: {blankObj.hint}
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>

              {storyChecked && !storyGraded && storyScore && storyScore.correct < storyScore.total && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-bold text-rose-800">
                    <span>
                      Topshirish bloklandi ({storyScore.correct} / {storyScore.total} to&apos;g&apos;ri). Qizil bo&apos;shliqlarni tuzatib qayta topshiring!
                    </span>
                    <button
                      type="button"
                      disabled={savingMissed || savedMissedDone}
                      onClick={handleSaveMissedToMistakeBank}
                      className="min-h-[36px] px-3 py-1 rounded-lg bg-[#FFFFFF] border border-rose-200 text-rose-800 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-rose-100"
                    >
                      <BookMarked className="w-3.5 h-3.5" />
                      {savedMissedDone ? "Mistake Bank ga saqlandi ✓" : "Xatolarni Mistake Bank ga saqlash"}
                    </button>
                  </div>
                </div>
              )}

              {storyGraded && storyScore && (
                <div className="rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] p-4 space-y-3">
                  <div className="text-sm font-bold text-[#1F242B] flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Natija: {storyScore.correct} / {storyScore.total} to&apos;g&apos;ri!
                    </span>
                    <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-[#FDF1E8] text-[#D97736] border border-[#FED7AA]">
                      +{storyScore.correct === storyScore.total ? 15 : 10} ⭐
                    </span>
                  </div>
                  {storyScore.correct < storyScore.total && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E5DEC9]">
                      <span className="text-xs text-[#5A626A]">
                        Topa olmagan so&apos;zlaringizni Mistake Bank ga saqlab, keyinroq AI bilan mashq qiling.
                      </span>
                      <button
                        type="button"
                        disabled={savingMissed || savedMissedDone}
                        onClick={handleSaveMissedToMistakeBank}
                        className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1.5"
                      >
                        <BookMarked className="w-3.5 h-3.5" />
                        {savedMissedDone
                          ? "Mistake Bank ga saqlandi ✓"
                          : savingMissed
                            ? "Saqlanmoqda..."
                            : "Xatolarni Mistake Bank ga saqlash"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {!storyGraded && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleGradeStory}
                    className="min-h-[44px] px-6 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold shadow-sm"
                  >
                    Tekshirish va Yakunlash
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
