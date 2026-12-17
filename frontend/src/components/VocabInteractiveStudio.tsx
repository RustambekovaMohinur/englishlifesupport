import { useEffect, useMemo, useRef, useState } from "react";
import {
  Volume2,
  Mic,
  MicOff,
  CheckCircle2,
  XCircle,
  Lightbulb,
  ArrowRight,
  RotateCcw,
  Sparkles,
  BookMarked,
  Loader2,
  AlertCircle,
} from "lucide-react";
import toast from "react-hot-toast";
import { WordlistItem } from "@/types";
import {
  checkVocabPronunciation,
  checkVocabSentence,
  createStudentMistake,
  PronunciationCheckResponse,
  SentenceCheckResponse,
} from "@/services/lmsService";
import { triggerSubmissionCelebration } from "@/components/SubmissionCelebrationOverlay";

export type VocabStudioMode = "spelling" | "pronunciation" | "sentence";

interface VocabInteractiveStudioProps {
  setId?: string;
  mode: VocabStudioMode;
  title: string;
  items: WordlistItem[];
  onCompleteBlock?: () => void;
}

const BLOCK_SIZE = 15;

function getItemKey(it: WordlistItem): string {
  return String(it.id || it.word || "");
}

function speakEnglish(word: string, lang: "en-US" | "en-GB" = "en-US") {
  try {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(word);
    utter.lang = lang;
    utter.rate = 0.92;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech synthesis errors
  }
}

/**
 * Selects deterministic missing-letter indices (30-45% of alphabetic characters,
 * keeping the first letter visible so students recognize the root while training exact spelling).
 */
function pickMissingIndices(word: string): number[] {
  const letters: number[] = [];
  for (let i = 0; i < word.length; i++) {
    if (/[a-zA-Z]/.test(word[i])) letters.push(i);
  }
  if (letters.length <= 2) return letters.slice(-1);
  // Keep index 0 visible; pick ~40% of remaining letters deterministically
  const candidates = letters.slice(1);
  const targetCount = Math.max(1, Math.min(5, Math.round(candidates.length * 0.42)));
  const step = Math.max(1, Math.floor(candidates.length / targetCount));
  const picked: number[] = [];
  for (let i = 0; i < candidates.length && picked.length < targetCount; i += step) {
    picked.push(candidates[i]);
  }
  // Ensure at least the last or penultimate letter is included if short
  if (picked.length === 0 && candidates.length > 0) {
    picked.push(candidates[candidates.length - 1]);
  }
  return picked.sort((a, b) => a - b);
}

function buildLetterChips(word: string, missingIndices: number[]): string[] {
  const needed = missingIndices.map((idx) => word[idx].toLowerCase());
  const distractorsPool = "aeiourstlnmcdkpb".split("").filter((ch) => !needed.includes(ch));
  const extras = distractorsPool.slice(0, Math.min(4, Math.max(2, 6 - needed.length)));
  const combined = [...needed, ...extras];
  // Deterministic shuffle based on word length
  return combined.sort((a, b) => ((a.charCodeAt(0) * 13 + word.length) % 29) - ((b.charCodeAt(0) * 13 + word.length) % 29));
}

export function VocabInteractiveStudio({
  setId,
  mode,
  title,
  items,
  onCompleteBlock,
}: VocabInteractiveStudioProps) {
  const cleanItems = useMemo(
    () => (items || []).filter((it) => it && (it.word || "").trim()),
    [items]
  );

  // Split large decks (50-60+ words) into manageable 15-word blocks so 100% of teacher words participate
  const blocks = useMemo(() => {
    const out: WordlistItem[][] = [];
    for (let i = 0; i < cleanItems.length; i += BLOCK_SIZE) {
      out.push(cleanItems.slice(i, i + BLOCK_SIZE));
    }
    return out.length > 0 ? out : [[]];
  }, [cleanItems]);

  const storageKey = useMemo(() => {
    const slug = (setId || title || "deck").toLowerCase().replace(/[^a-z0-9]+/g, "_");
    return `lms_vocab_studio_progress_${slug}`;
  }, [setId, title]);

  const loadSavedProgress = () => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const initialSaved = useMemo(() => loadSavedProgress(), [storageKey]);

  const [blockIdx, setBlockIdx] = useState<number>(() => {
    const idx = Number(initialSaved?.blockIdx);
    return Number.isFinite(idx) && idx >= 0 ? Math.min(idx, Math.max(0, blocks.length - 1)) : 0;
  });
  const activeBlock = blocks[blockIdx] || blocks[0] || [];
  const [wordIdx, setWordIdx] = useState<number>(() => {
    const idx = Number(initialSaved?.wordIdx);
    const blk = blocks[Math.min(Number(initialSaved?.blockIdx) || 0, Math.max(0, blocks.length - 1))] || [];
    return Number.isFinite(idx) && idx >= 0 ? Math.min(idx, Math.max(0, blk.length - 1)) : 0;
  });

  // Clamp indices safely if block size changes, without resetting saved progress to 0
  useEffect(() => {
    if (blockIdx >= blocks.length) {
      setBlockIdx(Math.max(0, blocks.length - 1));
    }
  }, [blocks.length, blockIdx]);

  useEffect(() => {
    if (wordIdx >= activeBlock.length && activeBlock.length > 0) {
      setWordIdx(0);
    }
  }, [activeBlock.length, wordIdx]);

  const currentItem = activeBlock[wordIdx] || activeBlock[0] || null;

  // ---------------------------------------------------------------------------
  // MODE 1: MISSING-LETTERS SPELLING & UZBEK CHALLENGE (Anti-Typo for Writing)
  // ---------------------------------------------------------------------------
  const [spellingTarget, setSpellingTarget] = useState<"english" | "uzbek">(
    initialSaved?.spellingTarget === "uzbek" ? "uzbek" : "english"
  );
  const [filledLetters, setFilledLetters] = useState<Record<number, string>>({});
  const [spellingStatus, setSpellingStatus] = useState<"idle" | "correct" | "wrong">("idle");
  const [completedSpellingIds, setCompletedSpellingIds] = useState<Record<string, boolean>>(
    () => (initialSaved?.completedSpellingIds && typeof initialSaved.completedSpellingIds === "object" ? initialSaved.completedSpellingIds : {})
  );
  const [hintsUsed, setHintsUsed] = useState(0);

  const activeWordString = useMemo(() => {
    if (!currentItem) return "";
    if (spellingTarget === "uzbek" && (currentItem.uzbek_translation || "").trim()) {
      return currentItem.uzbek_translation!.trim();
    }
    return (currentItem.word || "").trim();
  }, [currentItem, spellingTarget]);

  const missingIndices = useMemo(() => pickMissingIndices(activeWordString), [activeWordString]);
  const letterChips = useMemo(
    () => buildLetterChips(activeWordString, missingIndices),
    [activeWordString, missingIndices]
  );

  useEffect(() => {
    setFilledLetters({});
    setSpellingStatus("idle");
  }, [wordIdx, blockIdx, spellingTarget, mode]);

  const handleTapChip = (letter: string) => {
    const nextEmpty = missingIndices.find((idx) => !(filledLetters[idx] || "").trim());
    if (nextEmpty === undefined) return;
    setFilledLetters((prev) => ({ ...prev, [nextEmpty]: letter }));
    setSpellingStatus("idle");
  };

  const handleRevealHint = () => {
    const nextEmpty =
      missingIndices.find((idx) => (filledLetters[idx] || "").toLowerCase() !== activeWordString[idx].toLowerCase());
    if (nextEmpty === undefined) return;
    setFilledLetters((prev) => ({ ...prev, [nextEmpty]: activeWordString[nextEmpty] }));
    setHintsUsed((h) => h + 1);
    setSpellingStatus("idle");
  };

  const handleCheckSpelling = () => {
    if (!currentItem || !activeWordString) return;
    const allMatch = missingIndices.every(
      (idx) => (filledLetters[idx] || "").trim().toLowerCase() === activeWordString[idx].toLowerCase()
    );
    if (allMatch) {
      setSpellingStatus("correct");
      speakEnglish(currentItem.word);
      const key = `${getItemKey(currentItem)}_${spellingTarget}`;
      setCompletedSpellingIds((prev) => {
        const next = { ...prev, [key]: true };
        const blockDone = activeBlock.every((it) => next[`${getItemKey(it)}_${spellingTarget}`]);
        if (blockDone && activeBlock.length > 0) {
          triggerSubmissionCelebration({
            stars: 10,
            title: "Spelling Block Mastered!",
            subtitle: `All ${activeBlock.length} words completed cleanly for typo-free Writing.`,
          });
          onCompleteBlock?.();
        }
        return next;
      });
    } else {
      setSpellingStatus("wrong");
    }
  };

  // ---------------------------------------------------------------------------
  // MODE 2: AI PRONUNCIATION COACH (Repeat Until Accurate)
  // ---------------------------------------------------------------------------
  const [isListening, setIsListening] = useState(false);
  const [evaluatingSpeech, setEvaluatingSpeech] = useState(false);
  const [attemptNum, setAttemptNum] = useState(1);
  const [pronResult, setPronResult] = useState<PronunciationCheckResponse | null>(null);
  const [manualSpeechInput, setManualSpeechInput] = useState("");
  const [passedPronIds, setPassedPronIds] = useState<Record<string, boolean>>(
    () => (initialSaved?.passedPronIds && typeof initialSaved.passedPronIds === "object" ? initialSaved.passedPronIds : {})
  );
  const recognitionRef = useRef<any>(null);

  const hasSpeechRecognition =
    typeof window !== "undefined" &&
    Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  useEffect(() => {
    setPronResult(null);
    setAttemptNum(1);
    setManualSpeechInput("");
    setIsListening(false);
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
    }
  }, [wordIdx, blockIdx, mode]);

  const evaluateSpokenTranscript = async (spoken: string) => {
    if (!currentItem) return;
    setEvaluatingSpeech(true);
    try {
      const res = await checkVocabPronunciation({
        target_word: currentItem.word,
        spoken_text: spoken,
        phonetic: currentItem.phonetic || undefined,
        attempt_number: attemptNum,
      });
      setPronResult(res);
      if (res.is_accurate) {
        const key = getItemKey(currentItem);
        setPassedPronIds((prev) => {
          const next = { ...prev, [key]: true };
          if (activeBlock.every((it) => next[getItemKey(it)]) && activeBlock.length > 0) {
            triggerSubmissionCelebration({
              stars: 10,
              title: "Pronunciation Block Mastered!",
              subtitle: `You pronounced all ${activeBlock.length} words accurately.`,
            });
            onCompleteBlock?.();
          }
          return next;
        });
      } else {
        setAttemptNum((n) => n + 1);
      }
    } catch {
      toast.error("Could not evaluate pronunciation right now. Please try again.");
    } finally {
      setEvaluatingSpeech(false);
    }
  };

  const handleToggleMic = () => {
    if (!currentItem) return;
    if (isListening && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
      setIsListening(false);
      return;
    }
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      toast.error("Speech recognition is not supported in this browser. Use the fallback input below.");
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = "en-US";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onstart = () => setIsListening(true);
      rec.onresult = (event: any) => {
        const transcript = event?.results?.[0]?.[0]?.transcript || "";
        setIsListening(false);
        evaluateSpokenTranscript(transcript);
      };
      rec.onerror = (ev: any) => {
        setIsListening(false);
        if (ev?.error === "not-allowed") {
          toast.error("Microphone permission denied. Please allow microphone access in your browser.");
        } else {
          toast.error("Could not hear clearly. Tap the microphone and try again.");
        }
      };
      rec.onend = () => setIsListening(false);
      recognitionRef.current = rec;
      rec.start();
    } catch {
      setIsListening(false);
      toast.error("Could not start microphone. Please try again.");
    }
  };

  // ---------------------------------------------------------------------------
  // MODE 3: AI SENTENCE BUILDER + ONE-CLICK SAVE TO MISTAKE BANK
  // ---------------------------------------------------------------------------
  const [sentenceInput, setSentenceInput] = useState("");
  const [checkingSentence, setCheckingSentence] = useState(false);
  const [sentenceResult, setSentenceResult] = useState<SentenceCheckResponse | null>(null);
  const [savingMistake, setSavingMistake] = useState(false);
  const [savedMistakeMap, setSavedMistakeMap] = useState<Record<string, boolean>>({});
  const [passedSentenceIds, setPassedSentenceIds] = useState<Record<string, boolean>>(
    () => (initialSaved?.passedSentenceIds && typeof initialSaved.passedSentenceIds === "object" ? initialSaved.passedSentenceIds : {})
  );

  // Auto-save studio progress on every change so students always resume where they left off
  useEffect(() => {
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          blockIdx,
          wordIdx,
          spellingTarget,
          completedSpellingIds,
          passedPronIds,
          passedSentenceIds,
        })
      );
    } catch {}
  }, [storageKey, blockIdx, wordIdx, spellingTarget, completedSpellingIds, passedPronIds, passedSentenceIds]);

  useEffect(() => {
    setSentenceInput("");
    setSentenceResult(null);
  }, [wordIdx, blockIdx, mode]);

  const handleCheckSentence = async () => {
    if (!currentItem || !sentenceInput.trim()) {
      toast.error("Write a sentence using the target word first.");
      return;
    }
    setCheckingSentence(true);
    try {
      const res = await checkVocabSentence({
        target_word: currentItem.word,
        uzbek_meaning: currentItem.uzbek_translation,
        definition: currentItem.definition,
        sentence: sentenceInput.trim(),
      });
      setSentenceResult(res);
      if (res.is_correct) {
        const key = getItemKey(currentItem);
        setPassedSentenceIds((prev) => ({ ...prev, [key]: true }));
      }
    } catch {
      toast.error("AI sentence check failed. Please try again.");
    } finally {
      setCheckingSentence(false);
    }
  };

  const handleSaveToMistakeBank = async () => {
    if (!currentItem || !sentenceResult) return;
    setSavingMistake(true);
    try {
      await createStudentMistake({
        skill: "vocabulary",
        topic: `${title} — ${currentItem.word}`,
        mistake_text: sentenceInput.trim() || currentItem.word,
        correction_text: sentenceResult.improved_sentence || currentItem.word,
        explanation:
          sentenceResult.mistake_summary ||
          `${sentenceResult.grammar_notes} ${sentenceResult.spelling_notes}`.trim(),
      });
      const key = getItemKey(currentItem);
      setSavedMistakeMap((prev) => ({ ...prev, [key]: true }));
      toast.success("Saved to your Mistake Bank!");
    } catch {
      toast.error("Could not save to Mistake Bank right now.");
    } finally {
      setSavingMistake(false);
    }
  };

  if (cleanItems.length === 0 || !currentItem) {
    return (
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#F7F4EE] p-8 text-center text-sm text-[#5A626A]">
        This vocabulary deck has no words yet.
      </div>
    );
  }

  const currentKey = getItemKey(currentItem);
  const isItemDone = (it: WordlistItem) =>
    mode === "spelling"
      ? Boolean(completedSpellingIds[`${getItemKey(it)}_${spellingTarget}`])
      : mode === "pronunciation"
        ? Boolean(passedPronIds[getItemKey(it)])
        : Boolean(passedSentenceIds[getItemKey(it)]);

  const handleJumpToNextUnfinished = () => {
    // Search current block first, then all blocks
    const inCurrent = activeBlock.findIndex((it, idx) => idx !== wordIdx && !isItemDone(it));
    if (inCurrent !== -1) {
      setWordIdx(inCurrent);
      return;
    }
    for (let b = 0; b < blocks.length; b++) {
      const idx = blocks[b].findIndex((it) => !isItemDone(it));
      if (idx !== -1) {
        setBlockIdx(b);
        setWordIdx(idx);
        return;
      }
    }
    toast.success("All words in this mode are mastered!");
  };

  const blockProgressCount = activeBlock.filter(isItemDone).length;
  const totalMasteredCount = cleanItems.filter(isItemDone).length;
  const progressPct = activeBlock.length > 0 ? Math.round((blockProgressCount / activeBlock.length) * 100) : 0;

  return (
    <div className="space-y-5">
      {/* Block Selector (auto-chunks large decks into 15-word sets so 100% of teacher words are covered) */}
      {blocks.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 pb-2 border-b border-[#E5DEC9]">
          <span className="text-xs font-bold text-[#5A626A] mr-1">Word Blocks:</span>
          {blocks.map((blk, i) => {
            const doneInBlock = blk.filter(isItemDone).length;
            const allBlockDone = blk.length > 0 && doneInBlock === blk.length;
            return (
              <button
                key={i}
                type="button"
                onClick={() => {
                  setBlockIdx(i);
                  const firstUndone = blk.findIndex((it) => !isItemDone(it));
                  setWordIdx(firstUndone !== -1 ? firstUndone : 0);
                }}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-bold border transition ${
                  blockIdx === i
                    ? "bg-[#D97736] text-white border-[#D97736]"
                    : allBlockDone
                      ? "bg-[#EEF5F0] text-[#3F7A5E] border-[#C5DBCC] hover:bg-[#E2EFE6]"
                      : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
                }`}
              >
                Block {i + 1} ({doneInBlock}/{blk.length})
              </button>
            );
          })}
        </div>
      )}

      {/* Progress Header */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-[#1F242B]">
              Word {wordIdx + 1} of {activeBlock.length}
              {blocks.length > 1 ? ` · Block ${blockIdx + 1}` : ""}
            </span>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
              Progress auto-saved
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-bold text-[#3F7A5E]">
              {blockProgressCount} / {activeBlock.length} mastered ({progressPct}%)
            </span>
            {totalMasteredCount > 0 && totalMasteredCount < cleanItems.length && (
              <button
                type="button"
                onClick={handleJumpToNextUnfinished}
                className="min-h-[30px] px-2.5 py-1 rounded-lg bg-[#FDF1E8] hover:bg-[#EFEAE0] border border-[#E5DEC9] text-[11px] font-bold text-[#BF6326] transition"
              >
                Jump to Next Unfinished →
              </button>
            )}
          </div>
        </div>
        <div className="w-full h-2 rounded-full bg-[#EFEAE0] overflow-hidden">
          <div
            className="h-full rounded-full bg-[#3F7A5E] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* ================================================================= */}
      {/* MODE 1: MISSING-LETTERS WORD & UZBEK CHALLENGE                    */}
      {/* ================================================================= */}
      {mode === "spelling" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#D97736]">
                Anti-Typo Writing Practice
              </p>
              <h3 className="text-base sm:text-lg font-bold text-[#1F242B]">
                Fill in the Missing Letters
              </h3>
            </div>
            <div className="inline-flex rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] p-1 text-xs font-bold">
              <button
                type="button"
                onClick={() => setSpellingTarget("english")}
                className={`min-h-[34px] px-3 rounded-lg transition ${
                  spellingTarget === "english" ? "bg-[#D97736] text-white" : "text-[#5A626A]"
                }`}
              >
                English Spelling
              </button>
              <button
                type="button"
                onClick={() => setSpellingTarget("uzbek")}
                disabled={!currentItem.uzbek_translation}
                className={`min-h-[34px] px-3 rounded-lg transition disabled:opacity-40 ${
                  spellingTarget === "uzbek" ? "bg-[#D97736] text-white" : "text-[#5A626A]"
                }`}
              >
                Uzbek Meaning
              </button>
            </div>
          </div>

          {/* Clue Box */}
          <div className="rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[#5A626A]">
                {spellingTarget === "english" ? "Uzbek Meaning & Clue" : "English Word"}
              </span>
              <button
                type="button"
                onClick={() => speakEnglish(currentItem.word)}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#FDF1E8] border border-[#E5DEC9] text-xs font-bold text-[#BF6326] inline-flex items-center gap-1.5 hover:bg-[#EFEAE0]"
              >
                <Volume2 className="w-3.5 h-3.5" />
                Listen
              </button>
            </div>
            <p className="text-base sm:text-lg font-bold text-[#1F242B]">
              {spellingTarget === "english"
                ? currentItem.uzbek_translation || currentItem.definition || "Complete the English spelling"
                : currentItem.word}
            </p>
            {currentItem.definition && spellingTarget === "english" && (
              <p className="text-xs text-[#5A626A] leading-relaxed">{currentItem.definition}</p>
            )}
          </div>

          {/* Interactive Letter Slots */}
          <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 py-2">
            {activeWordString.split("").map((ch, idx) => {
              if (ch === " ") {
                return <span key={idx} className="w-3 sm:w-4" />;
              }
              const isMissing = missingIndices.includes(idx);
              if (!isMissing) {
                return (
                  <span
                    key={idx}
                    className="w-8 h-10 sm:w-10 sm:h-12 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] flex items-center justify-center font-mono text-base sm:text-lg font-bold text-[#1F242B]"
                  >
                    {ch}
                  </span>
                );
              }
              const val = filledLetters[idx] || "";
              const isWrongSlot =
                spellingStatus === "wrong" && val.toLowerCase() !== ch.toLowerCase();
              const isRightSlot =
                spellingStatus === "correct" ||
                (spellingStatus === "wrong" && val.toLowerCase() === ch.toLowerCase());
              return (
                <input
                  key={idx}
                  type="text"
                  maxLength={1}
                  aria-label={`Letter ${idx + 1}`}
                  value={val}
                  onChange={(e) => {
                    const nextVal = e.target.value.slice(-1);
                    setFilledLetters((prev) => ({ ...prev, [idx]: nextVal }));
                    setSpellingStatus("idle");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleCheckSpelling();
                  }}
                  className={`w-9 h-10 sm:w-11 sm:h-12 rounded-xl border-2 text-center font-mono text-base sm:text-lg font-bold focus:outline-none focus:ring-2 focus:ring-[#D97736] transition ${
                    isRightSlot
                      ? "bg-[#EEF5F0] border-[#3F7A5E] text-[#3F7A5E]"
                      : isWrongSlot
                        ? "bg-rose-50 border-rose-400 text-rose-700"
                        : "bg-[#FFFFFF] border-[#D97736] text-[#1F242B]"
                  }`}
                />
              );
            })}
          </div>

          {/* Tappable Letter Chips (mobile-friendly) */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold text-[#5A626A] text-center">
              Type into the boxes or tap letters below:
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {letterChips.map((ch, idx) => (
                <button
                  key={`${ch}_${idx}`}
                  type="button"
                  onClick={() => handleTapChip(ch)}
                  className="min-w-[40px] min-h-[40px] px-3 rounded-xl bg-[#FFFFFF] hover:bg-[#FDF1E8] border border-[#E5DEC9] hover:border-[#D97736] font-mono text-sm font-bold text-[#1F242B] shadow-2xs active:scale-95 transition"
                >
                  {ch}
                </button>
              ))}
            </div>
          </div>

          {/* Feedback Banner */}
          {spellingStatus === "correct" && (
            <div className="rounded-xl bg-[#EEF5F0] border border-[#C5DBCC] p-3.5 flex items-center justify-between gap-2 text-xs sm:text-sm font-bold text-[#3F7A5E]">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Exact spelling confirmed: &ldquo;{activeWordString}&rdquo;
              </span>
              {wordIdx < activeBlock.length - 1 && (
                <button
                  type="button"
                  onClick={() => setWordIdx((i) => i + 1)}
                  className="min-h-[36px] px-3 rounded-lg bg-[#3F7A5E] text-white text-xs font-bold inline-flex items-center gap-1"
                >
                  Next
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {spellingStatus === "wrong" && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs font-semibold text-rose-700 flex items-center gap-2">
              <XCircle className="w-4 h-4 shrink-0" />
              <span>Some letters are off — check the highlighted boxes or tap Hint to reveal a letter.</span>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRevealHint}
                className="min-h-[42px] px-3.5 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] hover:border-[#D97736] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5"
              >
                <Lightbulb className="w-4 h-4 text-[#D97736]" />
                <span>Hint {hintsUsed > 0 ? `(${hintsUsed})` : ""}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFilledLetters({});
                  setSpellingStatus("idle");
                }}
                className="min-h-[42px] px-3 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] text-xs font-semibold text-[#5A626A] inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
            </div>

            <button
              type="button"
              onClick={handleCheckSpelling}
              className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 shadow-sm"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Check Spelling</span>
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE 2: AI PRONUNCIATION COACH (Repeat Until Accurate)            */}
      {/* ================================================================= */}
      {mode === "pronunciation" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 sm:p-6 space-y-5">
          <div className="text-center space-y-2">
            <span className="inline-block text-[11px] font-bold uppercase tracking-wider px-3 py-1 rounded-full bg-[#FDF1E8] border border-[#E5DEC9] text-[#BF6326]">
              AI Pronunciation Coach · Repeat Until Accurate
            </span>
            <h3 className="text-2xl sm:text-3xl font-extrabold text-[#1F242B] tracking-tight">
              {currentItem.word}
            </h3>
            {currentItem.phonetic && (
              <p className="text-sm font-mono text-[#5A626A]">{currentItem.phonetic}</p>
            )}
            {currentItem.uzbek_translation && (
              <p className="text-xs sm:text-sm font-semibold text-[#3F7A5E]">
                {currentItem.uzbek_translation}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => speakEnglish(currentItem.word, "en-US")}
                className="min-h-[42px] px-4 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] hover:border-[#D97736] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5"
              >
                <Volume2 className="w-4 h-4 text-[#D97736]" />
                Listen (US)
              </button>
              <button
                type="button"
                onClick={() => speakEnglish(currentItem.word, "en-GB")}
                className="min-h-[42px] px-4 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] hover:border-[#D97736] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5"
              >
                <Volume2 className="w-4 h-4 text-[#3F7A5E]" />
                Listen (UK)
              </button>
            </div>
          </div>

          {/* Microphone Action */}
          <div className="flex flex-col items-center gap-3 py-2">
            {hasSpeechRecognition ? (
              <button
                type="button"
                disabled={evaluatingSpeech}
                onClick={handleToggleMic}
                className={`min-h-[56px] px-7 rounded-2xl text-sm font-bold inline-flex items-center gap-2.5 shadow-sm transition ${
                  isListening
                    ? "bg-rose-600 text-white animate-pulse"
                    : "bg-[#D97736] hover:bg-[#BF6326] text-white"
                }`}
              >
                {evaluatingSpeech ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>Evaluating pronunciation...</span>
                  </>
                ) : isListening ? (
                  <>
                    <MicOff className="w-5 h-5" />
                    <span>Listening... Tap to Stop</span>
                  </>
                ) : (
                  <>
                    <Mic className="w-5 h-5" />
                    <span>{pronResult && !pronResult.is_accurate ? "Try Pronouncing Again" : "Tap to Pronounce"}</span>
                  </>
                )}
              </button>
            ) : (
              <div className="w-full max-w-md rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 space-y-2.5 text-center">
                <p className="text-xs text-[#5A626A] flex items-center justify-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-[#D97736] shrink-0" />
                  <span>Live microphone speech recognition is unavailable in this browser.</span>
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={manualSpeechInput}
                    onChange={(e) => setManualSpeechInput(e.target.value)}
                    placeholder="Type what you spoke to test AI coaching..."
                    className="flex-1 min-h-[40px] px-3 rounded-lg border border-[#E5DEC9] bg-[#F7F4EE] text-xs text-[#1F242B]"
                  />
                  <button
                    type="button"
                    disabled={evaluatingSpeech || !manualSpeechInput.trim()}
                    onClick={() => evaluateSpokenTranscript(manualSpeechInput)}
                    className="min-h-[40px] px-3.5 rounded-lg bg-[#D97736] text-white text-xs font-bold disabled:opacity-50"
                  >
                    Check
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* AI Pronunciation Coaching Feedback */}
          {pronResult && (
            <div
              className={`rounded-xl border p-4 space-y-2 ${
                pronResult.is_accurate
                  ? "bg-[#EEF5F0] border-[#C5DBCC]"
                  : "bg-[#FDF1E8] border-[#D97736]/40"
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span
                  className={`text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 ${
                    pronResult.is_accurate ? "text-[#3F7A5E]" : "text-[#BF6326]"
                  }`}
                >
                  {pronResult.is_accurate ? (
                    <CheckCircle2 className="w-4 h-4" />
                  ) : (
                    <AlertCircle className="w-4 h-4" />
                  )}
                  {pronResult.is_accurate ? "Pronounced Accurately!" : `Keep Practicing (Attempt #${attemptNum - 1})`}
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-[#FFFFFF] border border-[#E5DEC9] text-xs font-mono font-bold text-[#1F242B]">
                  {pronResult.score}%
                </span>
              </div>

              <p className="text-xs text-[#5A626A]">
                Heard: <strong className="text-[#1F242B]">&ldquo;{pronResult.heard_text}&rdquo;</strong> · Guide:{" "}
                <span className="font-mono text-[#1F242B]">{pronResult.syllable_guide}</span>
              </p>
              <p className="text-xs sm:text-sm text-[#1F242B] leading-relaxed">{pronResult.feedback}</p>
              <p className="text-xs text-[#5A626A]">
                <strong className="text-[#1F242B]">Coach Tip:</strong> {pronResult.tip}
              </p>

              {pronResult.is_accurate && wordIdx < activeBlock.length - 1 && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setWordIdx((i) => i + 1)}
                    className="min-h-[40px] px-4 rounded-xl bg-[#3F7A5E] text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <span>Next Word</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE 3: AI SENTENCE BUILDER + ONE-CLICK MISTAKE BANK              */}
      {/* ================================================================= */}
      {mode === "sentence" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 sm:p-6 space-y-4">
          <div className="rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#D97736]">
                Target Word
              </span>
              <button
                type="button"
                onClick={() => speakEnglish(currentItem.word)}
                className="min-h-[32px] px-2.5 rounded-lg bg-[#FDF1E8] border border-[#E5DEC9] text-xs font-bold text-[#BF6326] inline-flex items-center gap-1"
              >
                <Volume2 className="w-3.5 h-3.5" />
                Listen
              </button>
            </div>
            <h3 className="text-xl font-extrabold text-[#1F242B]">{currentItem.word}</h3>
            {currentItem.uzbek_translation && (
              <p className="text-xs font-semibold text-[#3F7A5E]">{currentItem.uzbek_translation}</p>
            )}
            {currentItem.definition && (
              <p className="text-xs text-[#5A626A] leading-relaxed">{currentItem.definition}</p>
            )}
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold text-[#1F242B] block">
              Write your own English sentence using &ldquo;{currentItem.word}&rdquo;:
            </label>
            <textarea
              rows={3}
              value={sentenceInput}
              onChange={(e) => setSentenceInput(e.target.value)}
              placeholder={`e.g., Write a natural IELTS-style sentence containing "${currentItem.word}"...`}
              className="w-full p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={checkingSentence || !sentenceInput.trim()}
                onClick={handleCheckSentence}
                className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 shadow-sm"
              >
                {checkingSentence ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>{checkingSentence ? "Checking with AI..." : "Check Sentence with AI"}</span>
              </button>
            </div>
          </div>

          {sentenceResult && (
            <div
              className={`rounded-xl border p-4 space-y-3 ${
                sentenceResult.is_correct
                  ? "bg-[#EEF5F0] border-[#C5DBCC]"
                  : "bg-[#FFFFFF] border-[#D97736]/50"
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 ${
                      sentenceResult.is_correct ? "text-[#3F7A5E]" : "text-[#BF6326]"
                    }`}
                  >
                    {sentenceResult.is_correct ? (
                      <CheckCircle2 className="w-4 h-4" />
                    ) : (
                      <AlertCircle className="w-4 h-4" />
                    )}
                    {sentenceResult.is_correct ? "Natural & Accurate!" : "Needs Fix"}
                  </span>

                  {/* Explicit Error Type Diagnosis Badges: Grammar Error vs Word Error */}
                  {!sentenceResult.is_correct && (sentenceResult.error_type === "grammar" || sentenceResult.error_type === "both") && (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 border border-rose-200">
                      Grammar Error
                    </span>
                  )}
                  {!sentenceResult.is_correct && (sentenceResult.error_type === "word" || sentenceResult.error_type === "both") && (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#FDF1E8] text-[#BF6326] border border-[#D97736]/40">
                      Word Error
                    </span>
                  )}
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-[#F7F4EE] border border-[#E5DEC9] text-xs font-mono font-bold text-[#1F242B]">
                  {sentenceResult.score}%
                </span>
              </div>

              <p className="text-xs sm:text-sm text-[#1F242B] leading-relaxed">{sentenceResult.feedback}</p>

              {/* Dedicated Grammar Error vs Word Error Breakdown Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div
                  className={`rounded-xl border p-3 space-y-2 ${
                    sentenceResult.grammar_issues && sentenceResult.grammar_issues.length > 0
                      ? "bg-rose-50/60 border-rose-200"
                      : "bg-[#F7F4EE] border-[#E5DEC9]"
                  }`}
                >
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-rose-700">
                    Grammar Check
                  </span>
                  {sentenceResult.grammar_issues && sentenceResult.grammar_issues.length > 0 ? (
                    <div className="space-y-1.5">
                      {sentenceResult.grammar_issues.map((iss, i) => (
                        <div key={i} className="rounded-lg bg-[#FFFFFF] border border-rose-200/80 p-2 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {iss.wrong && (
                              <span className="line-through text-rose-700 font-semibold">{iss.wrong}</span>
                            )}
                            {iss.wrong && iss.fix && <span className="text-[#5A626A]">→</span>}
                            {iss.fix && (
                              <span className="text-[#3F7A5E] font-bold">{iss.fix}</span>
                            )}
                          </div>
                          {iss.reason && <p className="text-[11px] text-[#5A626A]">{iss.reason}</p>}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[#1F242B]">{sentenceResult.grammar_notes}</p>
                  )}
                </div>

                <div
                  className={`rounded-xl border p-3 space-y-2 ${
                    sentenceResult.word_issues && sentenceResult.word_issues.length > 0
                      ? "bg-[#FDF1E8] border-[#D97736]/40"
                      : "bg-[#F7F4EE] border-[#E5DEC9]"
                  }`}
                >
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-[#BF6326]">
                    Word Choice &amp; Spelling Check
                  </span>
                  {sentenceResult.word_issues && sentenceResult.word_issues.length > 0 ? (
                    <div className="space-y-1.5">
                      {sentenceResult.word_issues.map((iss, i) => (
                        <div key={i} className="rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] p-2 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {iss.wrong && (
                              <span className="line-through text-[#BF6326] font-semibold">{iss.wrong}</span>
                            )}
                            {iss.wrong && iss.fix && <span className="text-[#5A626A]">→</span>}
                            {iss.fix && (
                              <span className="text-[#3F7A5E] font-bold">{iss.fix}</span>
                            )}
                          </div>
                          {iss.reason && <p className="text-[11px] text-[#5A626A]">{iss.reason}</p>}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[#1F242B]">{sentenceResult.spelling_notes}</p>
                  )}
                </div>
              </div>

              {sentenceResult.improved_sentence && (
                <div className="rounded-lg bg-[#EEF5F0] border border-[#C5DBCC] p-3 text-xs">
                  <span className="block text-[10px] font-bold uppercase text-[#3F7A5E] mb-0.5">
                    Improved / Natural Version
                  </span>
                  <p className="font-semibold text-[#1F242B]">{sentenceResult.improved_sentence}</p>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={savingMistake || Boolean(savedMistakeMap[currentKey])}
                  onClick={handleSaveToMistakeBank}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#FDF1E8] hover:bg-[#EFEAE0] border border-[#E5DEC9] text-xs font-bold text-[#BF6326] inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <BookMarked className="w-4 h-4 text-[#D97736]" />
                  <span>
                    {savedMistakeMap[currentKey]
                      ? "Saved to Mistake Bank ✓"
                      : savingMistake
                        ? "Saving..."
                        : "Save to Mistake Bank"}
                  </span>
                </button>

                {wordIdx < activeBlock.length - 1 && (
                  <button
                    type="button"
                    onClick={() => setWordIdx((i) => i + 1)}
                    className="min-h-[40px] px-4 rounded-xl bg-[#3F7A5E] text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <span>Next Word</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Word Navigation Bar */}
      <div className="flex items-center justify-between gap-2 pt-1">
        <button
          type="button"
          disabled={wordIdx <= 0}
          onClick={() => setWordIdx((i) => Math.max(0, i - 1))}
          className="min-h-[42px] px-4 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] hover:bg-[#F7F4EE] text-xs font-bold text-[#1F242B] disabled:opacity-40"
        >
          ← Previous
        </button>

        <div className="flex items-center gap-1 overflow-x-auto max-w-[55%] py-1">
          {activeBlock.map((it, idx) => {
            const k = getItemKey(it);
            const done =
              mode === "spelling"
                ? Boolean(completedSpellingIds[`${k}_${spellingTarget}`])
                : mode === "pronunciation"
                  ? Boolean(passedPronIds[k])
                  : Boolean(passedSentenceIds[k]);
            return (
              <button
                key={it.id || idx}
                type="button"
                onClick={() => setWordIdx(idx)}
                className={`min-w-[30px] h-[30px] rounded-lg text-[11px] font-mono font-bold border transition shrink-0 ${
                  idx === wordIdx
                    ? "bg-[#D97736] text-white border-[#D97736]"
                    : done
                      ? "bg-[#EEF5F0] text-[#3F7A5E] border-[#C5DBCC]"
                      : "bg-[#F7F4EE] text-[#5A626A] border-[#E5DEC9]"
                }`}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={wordIdx >= activeBlock.length - 1}
          onClick={() => setWordIdx((i) => Math.min(activeBlock.length - 1, i + 1))}
          className="min-h-[42px] px-4 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] hover:bg-[#F7F4EE] text-xs font-bold text-[#1F242B] disabled:opacity-40 inline-flex items-center gap-1"
        >
          <span>Next →</span>
        </button>
      </div>
    </div>
  );
}
