import React, { useState } from "react";
import {
  Sparkles,
  Award,
  CheckCircle2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Volume2,
  FileText,
  Lightbulb,
  Check,
  BookMarked,
} from "lucide-react";
import toast from "react-hot-toast";
import { SubmissionAIFeedbackOut } from "@/types";
import { createStudentMistake } from "@/services/lmsService";
import { Spinner } from "@/components/ui";

interface AIFeedbackCardProps {
  feedback?: SubmissionAIFeedbackOut | null;
  submissionId: string;
  isTeacher?: boolean;
  onRetry?: () => void;
  isRetrying?: boolean;
  onApplyToGrade?: (score: number, stars: number, feedback: string) => void;
  className?: string;
}

function getBandColor(band?: number | null) {
  if (!band) return "bg-zinc-100 text-zinc-700 border-zinc-300 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700";
  if (band >= 7.5) return "bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800";
  if (band >= 6.0) return "bg-indigo-50 text-indigo-700 border-indigo-300 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800";
  if (band >= 5.0) return "bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800";
  return "bg-rose-50 text-rose-700 border-rose-300 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800";
}

function getCEFRLevel(band?: number | null): string {
  if (!band) return "Evaluating...";
  if (band >= 8.5) return "C2 · Mastery";
  if (band >= 7.0) return "C1 · Effective Operational Proficiency";
  if (band >= 5.5) return "B2 · Vantage / Upper Intermediate";
  if (band >= 4.0) return "B1 · Threshold / Intermediate";
  return "A2 · Waystage / Elementary";
}

function formatCriteriaName(key: string): string {
  const map: Record<string, string> = {
    task_achievement: "Task Achievement / Response",
    coherence_cohesion: "Coherence & Cohesion",
    lexical_resource: "Lexical Resource (Vocabulary)",
    grammatical_range: "Grammar & Accuracy",
    fluency_coherence: "Fluency & Coherence",
    pronunciation: "Pronunciation & Intonation",
  };
  return map[key] || key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export const AIFeedbackCard: React.FC<AIFeedbackCardProps> = ({
  feedback,
  submissionId: _submissionId,
  isTeacher = false,
  onRetry,
  isRetrying = false,
  onApplyToGrade,
  className = "",
}) => {
  const [showTranscript, setShowTranscript] = useState(false);
  const [showCorrections, setShowCorrections] = useState(true);
  const [savedCorrections, setSavedCorrections] = useState<Record<number, boolean>>({});
  const [savingCorrectionIdx, setSavingCorrectionIdx] = useState<number | null>(null);

  const handleSaveCorrectionToBank = async (
    idx: number,
    original: string,
    correction: string,
    explanation?: string
  ) => {
    if (savedCorrections[idx] || savingCorrectionIdx === idx) return;
    setSavingCorrectionIdx(idx);
    try {
      await createStudentMistake({
        skill: feedback?.assignment_type === "speaking" ? "speaking" : "writing",
        topic: "AI Examiner Correction",
        mistake_text: original,
        correction_text: correction,
        explanation: explanation || undefined,
      });
      setSavedCorrections((prev) => ({ ...prev, [idx]: true }));
      toast.success("Mistake Bank ga saqlandi!");
    } catch {
      toast.error("Mistake Bank ga saqlab bo'lmadi.");
    } finally {
      setSavingCorrectionIdx(null);
    }
  };

  if (!feedback) {
    return null;
  }

  // Pending State
  if (feedback.status === "pending") {
    return (
      <div
        className={`p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-indigo-50/60 via-purple-50/40 to-blue-50/60 dark:from-indigo-950/30 dark:via-purple-950/20 dark:to-blue-950/30 border border-indigo-200/80 dark:border-indigo-800/60 shadow-xs space-y-3 ${className}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-indigo-700 dark:text-indigo-300 font-semibold text-xs uppercase tracking-wider">
            <Sparkles className="w-4 h-4 animate-spin text-indigo-500" />
            <span>AI Automated Examiner</span>
          </div>
          <span className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 bg-indigo-100/70 dark:bg-indigo-900/50 px-2 py-0.5 rounded-full animate-pulse">
            Analyzing submission...
          </span>
        </div>
        <div className="flex items-center gap-3">
          <Spinner className="w-5 h-5 text-indigo-600 shrink-0" />
          <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
            Evaluating {feedback.assignment_type === "speaking" ? "spoken audio & pronunciation" : "written grammar & coherence"} against Cambridge & IELTS rubrics.
          </p>
        </div>
      </div>
    );
  }

  // Failed State
  if (feedback.status === "failed") {
    return (
      <div
        className={`p-4 rounded-2xl bg-rose-50/60 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 space-y-2.5 ${className}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400 font-semibold text-xs">
            <AlertCircle className="w-4 h-4" />
            <span>AI Evaluation Notice</span>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={isRetrying}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg bg-rose-100 hover:bg-rose-200 dark:bg-rose-900/60 dark:hover:bg-rose-800/80 text-rose-800 dark:text-rose-200 transition"
            >
              <RefreshCw className={`w-3 h-3 ${isRetrying ? "animate-spin" : ""}`} />
              <span>Retry</span>
            </button>
          )}
        </div>
        <p className="text-xs text-rose-600 dark:text-rose-300">
          {feedback.error_message || "Could not automatically generate evaluation for this submission."}
        </p>
      </div>
    );
  }

  const isSpeaking = feedback.assignment_type === "speaking";
  const criteria = feedback.criteria_scores || {};
  const anyCrit = (criteria as any) || {};
  const isWritingMode = !isSpeaking;
  const isTask2 = anyCrit.task_type === "task2";

  const writingWordCount: number | null =
    typeof anyCrit.word_count === "number" ? anyCrit.word_count : null;
  const writingMinWords: number =
    typeof anyCrit.min_word_count === "number" ? anyCrit.min_word_count : isTask2 ? 250 : 150;
  const writingUnderLimit: boolean =
    typeof anyCrit.under_word_limit === "boolean"
      ? anyCrit.under_word_limit
      : writingWordCount !== null
        ? writingWordCount < writingMinWords
        : false;
  const writingOverallBand: number | null =
    typeof anyCrit.overall_band === "number"
      ? anyCrit.overall_band
      : typeof feedback.band_score === "number"
        ? feedback.band_score
        : null;
  const writingCriteriaBands = (anyCrit.criteria_bands as Record<string, number>) || {};
  const writingCriterionRationale = (anyCrit.criterion_rationale as Record<string, string>) || {};

  const numericCriteria = isWritingMode
    ? []
    : (Object.entries(criteria).filter(
        ([, score]) => typeof score === "number" && Number.isFinite(score)
      ) as [string, number][]);

  const writingFeedbackSec = (anyCrit.feedback as {
    overview?: string;
    strengths?: string[];
    improvements?: string[];
    task_achievement?: string;
    coherence_cohesion?: string;
  }) || {};
  const writingGrammarSec = (anyCrit.grammar as {
    summary?: string;
    corrections?: Array<{ original: string; corrected?: string; correction?: string; explanation?: string; category?: string }>;
  }) || {};
  const writingVocabSec = (anyCrit.vocabulary as {
    summary?: string;
    improvements?: Array<{ word: string; suggestions: string[]; reason?: string }>;
    register_notes?: string;
  }) || {};

  const strengths = (feedback.strengths && feedback.strengths.length > 0)
    ? feedback.strengths
    : (writingFeedbackSec.strengths || []);
  const improvements = (feedback.areas_for_improvement && feedback.areas_for_improvement.length > 0)
    ? feedback.areas_for_improvement
    : (writingFeedbackSec.improvements || []);
  const corrections = (feedback.detailed_corrections && feedback.detailed_corrections.length > 0)
    ? feedback.detailed_corrections
    : (writingGrammarSec.corrections || []).map((c) => ({
        original: c.original,
        correction: c.correction || c.corrected || "",
        explanation: c.explanation || "",
      }));
  const vocabUpgrades = writingVocabSec.improvements || [];

  const premiumVocab = (anyCrit.premium_vocabulary_upgrades as Array<{ word: string; advanced: string; context: string }>) || [];
  const premiumSyntax = anyCrit.premium_syntax_analysis as string | undefined;
  const premiumPhonetics = (anyCrit.premium_phonetics as string[]) || [];
  const isStandard = isSpeaking && Boolean(anyCrit.is_standard_tier || premiumVocab.length > 0 || premiumSyntax || premiumPhonetics.length > 0);
  const isNoScoreWriting = isWritingMode;

  return (
    <section
      className={`rounded-2xl border border-indigo-200/90 dark:border-indigo-800/60 bg-white dark:bg-[#131B2E] shadow-sm overflow-hidden transition-all ${className}`}
    >
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-indigo-500/10 via-purple-500/10 to-blue-500/10 dark:from-indigo-950/40 dark:via-purple-950/30 dark:to-blue-950/40 px-4 sm:px-5 py-3.5 border-b border-indigo-100 dark:border-indigo-900/40 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-indigo-600 text-white shadow-xs">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-xs font-bold text-zinc-900 dark:text-white uppercase tracking-wider">
                {isWritingMode ? "IELTS Writing AI Examiner" : "AI Examiner Report"}
              </h4>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                {isSpeaking ? "Speaking & Audio" : isTask2 ? "Writing Task 2 · May 2023" : "Writing Task 1 · May 2023"}
              </span>
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {isWritingMode
                ? "Official May 2023 IELTS Writing Band Descriptors · Feedback, Corrections & Examiner Band"
                : "IELTS / CEFR Benchmark Assessment"}
            </p>
          </div>
        </div>

        {/* Score Pills (Speaking Only — Never Shown for Writing) */}
        {isSpeaking ? (
          <div className="flex items-center gap-2 shrink-0">
            {feedback.band_score !== null && feedback.band_score !== undefined && (
              <div
                className={`px-3 py-1 rounded-xl border text-xs font-bold flex items-center gap-1.5 shadow-2xs ${getBandColor(
                  feedback.band_score
                )}`}
              >
                <Award className="w-3.5 h-3.5" />
                <span>Band {feedback.band_score.toFixed(1)}</span>
              </div>
            )}
            {feedback.scaled_score_10 !== null && feedback.scaled_score_10 !== undefined && (
              <div className="px-2.5 py-1 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700 text-xs font-mono font-bold">
                {feedback.scaled_score_10.toFixed(1)} / 10
              </div>
            )}
          </div>
        ) : (
          onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={isRetrying}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-zinc-900/70 hover:bg-white dark:hover:bg-zinc-800 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs font-semibold transition disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isRetrying ? "animate-spin" : ""}`} />
              <span>{isRetrying ? "Refreshing..." : "Refresh Review"}</span>
            </button>
          )
        )}
      </div>

      <div className="p-4 sm:p-5 space-y-5">
        {/* CEFR Level Summary (Speaking Only) */}
        {isSpeaking && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-400 bg-zinc-50 dark:bg-zinc-900/60 p-2.5 rounded-xl border border-zinc-200/70 dark:border-zinc-800">
            <span className="font-medium">Estimated Proficiency Tier:</span>
            <span className="font-bold text-indigo-600 dark:text-indigo-400">
              {getCEFRLevel(feedback.band_score)}
            </span>
          </div>
        )}

        {/* SECTION 1 (WRITING): FEEDBACK / OVERVIEW */}
        {(feedback.overall_feedback || writingFeedbackSec.overview) && (
          <div className="space-y-2.5">
            {isNoScoreWriting && (
              <h5 className="text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                <Lightbulb className="w-3.5 h-3.5" />
                <span>1. Feedback</span>
              </h5>
            )}
            <div className="text-xs text-zinc-800 dark:text-zinc-200 leading-relaxed bg-indigo-50/40 dark:bg-indigo-950/20 p-3.5 rounded-xl border border-indigo-100 dark:border-indigo-900/30 space-y-2">
              <span className="font-bold text-indigo-900 dark:text-indigo-300 block">
                {isNoScoreWriting ? "Overall Clarity & Task Summary:" : "Examiner Overview:"}
              </span>
              <p>{feedback.overall_feedback || writingFeedbackSec.overview}</p>
              {isNoScoreWriting && (writingFeedbackSec.task_achievement || writingFeedbackSec.coherence_cohesion) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-2 border-t border-indigo-200/50 dark:border-indigo-900/40">
                  {writingFeedbackSec.task_achievement && (
                    <div className="bg-white/70 dark:bg-zinc-900/60 p-2.5 rounded-lg border border-indigo-100/80 dark:border-indigo-900/40">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300 block mb-0.5">
                        {anyCrit.task_type === "task2" ? "Task Response (Position & Ideas)" : "Task Achievement (Overview & Data)"}
                      </span>
                      <p className="text-xs text-zinc-700 dark:text-zinc-300">{writingFeedbackSec.task_achievement}</p>
                    </div>
                  )}
                  {writingFeedbackSec.coherence_cohesion && (
                    <div className="bg-white/70 dark:bg-zinc-900/60 p-2.5 rounded-lg border border-indigo-100/80 dark:border-indigo-900/40">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300 block mb-0.5">
                        Coherence & Cohesion
                      </span>
                      <p className="text-xs text-zinc-700 dark:text-zinc-300">{writingFeedbackSec.coherence_cohesion}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Criteria Breakdown Bars */}
        {numericCriteria.length > 0 && (
          <div className="space-y-2.5">
            <h5 className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Criteria Breakdown (1.0 – 9.0)
            </h5>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {numericCriteria.map(([key, val]) => {
                const pct = Math.min(100, Math.max(0, (val / 9.0) * 100));
                return (
                  <div
                    key={key}
                    className="p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/60 dark:border-zinc-800/80 space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-zinc-700 dark:text-zinc-300 truncate">
                        {formatCriteriaName(key)}
                      </span>
                      <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400 shrink-0 ml-2">
                        {val.toFixed(1)}
                      </span>
                    </div>
                    <div className="w-full bg-zinc-200 dark:bg-zinc-800 h-1.5 rounded-full overflow-hidden">
                      <div
                        className="bg-indigo-600 dark:bg-indigo-500 h-full rounded-full transition-all duration-500"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Comprehensive In-Depth AI Analysis */}
        {isStandard && (
          <div className="p-4 rounded-2xl bg-gradient-to-r from-amber-500/15 via-purple-500/10 to-indigo-500/10 dark:from-amber-950/40 dark:via-purple-950/30 dark:to-indigo-950/20 border-2 border-amber-400/60 dark:border-amber-600/50 space-y-3.5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xl shrink-0">⭐</span>
                <div className="min-w-0">
                  <h5 className="text-xs font-bold text-amber-900 dark:text-amber-200 uppercase tracking-wider flex flex-wrap items-center gap-1.5">
                    <span>Comprehensive In-Depth AI Analysis</span>
                    <span className="px-1.5 py-0.5 rounded text-[9px] bg-emerald-100 dark:bg-emerald-950/80 text-emerald-800 dark:text-emerald-200 font-bold">100% Free ✨</span>
                  </h5>
                  <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80">Advanced CEFR C1/C2 Vocabulary &amp; Stylistic Mastery</p>
                </div>
              </div>
              <span className="text-base">💎</span>
            </div>

            {premiumVocab.length > 0 && (
              <div className="space-y-1.5 bg-white/70 dark:bg-zinc-900/70 p-3 rounded-xl border border-amber-200/60 dark:border-amber-800/60">
                <p className="text-[11px] font-bold text-purple-900 dark:text-purple-300 flex items-center gap-1.5">
                  <span>🧠 C1/C2 Advanced Vocabulary Alternatives:</span>
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {premiumVocab.map((v, i) => (
                    <div key={i} className="text-xs p-2 rounded-lg bg-purple-50/50 dark:bg-purple-950/30 border border-purple-100 dark:border-purple-900/40">
                      <span className="line-through text-rose-500 font-medium">{v.word}</span>
                      <span className="text-zinc-400 mx-1">→</span>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">{v.advanced}</span>
                      <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-0.5">{v.context}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {premiumSyntax && (
              <div className="text-xs bg-white/70 dark:bg-zinc-900/70 p-3 rounded-xl border border-amber-200/60 dark:border-amber-800/60 text-zinc-700 dark:text-zinc-300">
                <span className="font-bold text-indigo-900 dark:text-indigo-300 block mb-0.5">📐 Sentence Complexity &amp; Syntax:</span>
                {premiumSyntax}
              </div>
            )}

            {premiumPhonetics.length > 0 && (
              <div className="space-y-1.5 bg-white/70 dark:bg-zinc-900/70 p-3 rounded-xl border border-amber-200/60 dark:border-amber-800/60">
                <p className="text-[11px] font-bold text-sky-900 dark:text-sky-300 flex items-center gap-1.5">
                  <span>🎙️ Phonetic Cadence &amp; Intonation Insights:</span>
                </p>
                <ul className="space-y-1 text-xs text-zinc-700 dark:text-zinc-300">
                  {premiumPhonetics.map((p, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <span className="text-sky-500 font-bold shrink-0">✨</span>
                      <span>{p}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Audio Transcription (Speaking Only) */}
        {isSpeaking && feedback.transcription && (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowTranscript((prev) => !prev)}
              className="w-full flex items-center justify-between p-3 bg-zinc-50/70 dark:bg-zinc-900/50 text-xs font-semibold text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition"
            >
              <span className="flex items-center gap-1.5">
                <Volume2 className="w-3.5 h-3.5 text-indigo-500" />
                <span>Audio Transcription</span>
              </span>
              {showTranscript ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showTranscript && (
              <div className="p-3 bg-white dark:bg-zinc-950/40 text-xs text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap leading-relaxed border-t border-zinc-200 dark:border-zinc-800 italic font-serif">
                "{feedback.transcription}"
              </div>
            )}
          </div>
        )}

        {/* Strengths & Improvements Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {/* Strengths */}
          {strengths.length > 0 && (
            <div className="p-3.5 rounded-xl bg-emerald-50/40 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/40 space-y-2">
              <h6 className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5 uppercase tracking-wider">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>What Went Well</span>
              </h6>
              <ul className="space-y-1.5">
                {strengths.map((str, idx) => (
                  <li key={idx} className="text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-1.5">
                    <Check className="w-3 h-3 text-emerald-500 shrink-0 mt-0.5" />
                    <span>{str}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Areas for Improvement */}
          {improvements.length > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-50/40 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/40 space-y-2">
              <h6 className="text-[11px] font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5 uppercase tracking-wider">
                <Lightbulb className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Areas to Improve</span>
              </h6>
              <ul className="space-y-1.5">
                {improvements.map((imp, idx) => (
                  <li key={idx} className="text-xs text-amber-900 dark:text-amber-200 flex items-start gap-1.5">
                    <span className="text-amber-500 font-bold shrink-0">→</span>
                    <span>{imp}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Detailed Corrections (Section 2: Grammar for Writing) */}
        {(isNoScoreWriting || corrections.length > 0) && (
          <div className="space-y-2">
            {isNoScoreWriting && (
              <h5 className="text-[11px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-300 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5" />
                <span>2. Errors &amp; Corrections (Teach the Right Form)</span>
              </h5>
            )}
            {isNoScoreWriting && writingGrammarSec.summary && (
              <p className="text-xs text-zinc-700 dark:text-zinc-300 bg-purple-50/40 dark:bg-purple-950/20 p-3 rounded-xl border border-purple-100 dark:border-purple-900/40 leading-relaxed">
                {writingGrammarSec.summary}
              </p>
            )}
            {corrections.length > 0 && (
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowCorrections((prev) => !prev)}
                  className="w-full flex items-center justify-between p-3 bg-zinc-50/70 dark:bg-zinc-900/50 text-xs font-semibold text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition"
                >
                  <span className="flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-purple-500" />
                    <span>Grammar &amp; Sentence Corrections ({corrections.length})</span>
                  </span>
                  {showCorrections ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
                {showCorrections && (
                  <div className="p-3 bg-white dark:bg-zinc-950/40 space-y-2.5 border-t border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800">
                    {corrections.map((c, idx) => (
                      <div key={idx} className="pt-2.5 first:pt-0 space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="line-through text-rose-700 font-mono bg-rose-50 px-1.5 py-0.5 rounded">
                              {c.original}
                            </span>
                            <span className="text-[#6B7280]">→</span>
                            <span className="text-emerald-800 font-semibold font-mono bg-emerald-50 px-1.5 py-0.5 rounded">
                              {c.correction}
                            </span>
                          </div>
                          {!isTeacher && (
                            <button
                              type="button"
                              disabled={Boolean(savedCorrections[idx]) || savingCorrectionIdx === idx}
                              onClick={() =>
                                handleSaveCorrectionToBank(idx, c.original, c.correction, c.explanation)
                              }
                              className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 border transition ${
                                savedCorrections[idx]
                                  ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                                  : "bg-[#FAF7F2] hover:bg-[#FFF4EB] border-[#E7DEC8] text-[#1F2937] hover:border-[#FF8C42]"
                              }`}
                            >
                              <BookMarked className="w-3 h-3 text-[#FF8C42]" />
                              <span>
                                {savedCorrections[idx]
                                  ? "Saved ✓"
                                  : savingCorrectionIdx === idx
                                    ? "Saving..."
                                    : "Save to Mistake Bank"}
                              </span>
                            </button>
                          )}
                        </div>
                        {c.explanation && (
                          <p className="text-[11px] text-[#6B7280] pl-1">
                            {c.explanation}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Section 3 (Writing): Vocabulary */}
        {isNoScoreWriting && (writingVocabSec.summary || vocabUpgrades.length > 0 || writingVocabSec.register_notes) && (
          <div className="space-y-2.5">
            <h5 className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              <span>3. Vocabulary</span>
            </h5>
            <div className="p-3.5 rounded-xl bg-emerald-50/40 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/40 space-y-2.5">
              {writingVocabSec.summary && (
                <p className="text-xs text-zinc-800 dark:text-zinc-200 leading-relaxed">
                  {writingVocabSec.summary}
                </p>
              )}
              {vocabUpgrades.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {vocabUpgrades.map((v, idx) => (
                    <div
                      key={idx}
                      className="p-2.5 rounded-lg bg-white/80 dark:bg-zinc-900/70 border border-emerald-100 dark:border-emerald-900/40 space-y-1 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 px-1.5 py-0.5 rounded line-through">
                          {v.word}
                        </span>
                        <span className="text-zinc-400">→</span>
                        <div className="flex flex-wrap gap-1">
                          {(v.suggestions || []).map((sug, sIdx) => (
                            <span
                              key={sIdx}
                              className="px-1.5 py-0.5 rounded bg-emerald-100/80 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200 font-semibold text-[11px]"
                            >
                              {sug}
                            </span>
                          ))}
                        </div>
                      </div>
                      {v.reason && (
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          {v.reason}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {writingVocabSec.register_notes && (
                <p className="text-[11px] text-emerald-900/80 dark:text-emerald-200/80 border-t border-emerald-200/60 dark:border-emerald-900/40 pt-2">
                  <span className="font-semibold">Academic Register &amp; Collocations:</span> {writingVocabSec.register_notes}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Final Examiner Summary Block (Writing): Word Count & Official IELTS Overall Band */}
        {isWritingMode && (writingWordCount !== null || writingOverallBand !== null) && (
          <div className="rounded-2xl border-2 border-indigo-200 dark:border-indigo-800/80 bg-gradient-to-br from-indigo-50/70 via-white to-violet-50/60 dark:from-indigo-950/40 dark:via-zinc-900 dark:to-violet-950/30 p-4 space-y-3.5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Word Count */}
              {writingWordCount !== null && (
                <div className="flex items-center gap-2.5">
                  <div className={`px-3 py-2 rounded-xl border text-xs font-mono font-bold ${
                    writingUnderLimit
                      ? "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800"
                      : "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800"
                  }`}>
                    <span className="block text-[10px] uppercase tracking-wider opacity-75 font-sans">Word Count</span>
                    <span className="text-sm">
                      {writingWordCount} words
                    </span>
                    <span className="ml-1.5 text-[10px] font-normal">
                      ({writingUnderLimit ? `Below ${writingMinWords}-word min` : `Meets ${writingMinWords}+ min`})
                    </span>
                  </div>
                </div>
              )}

              {/* IELTS Examiner Overall Band */}
              {writingOverallBand !== null && (
                <div className={`px-4 py-2 rounded-xl border-2 flex items-center gap-2.5 shadow-2xs ${getBandColor(writingOverallBand)}`}>
                  <Award className="w-5 h-5 shrink-0" />
                  <div>
                    <span className="block text-[10px] uppercase tracking-wider font-bold opacity-80">
                      IELTS Examiner Overall Band
                    </span>
                    <span className="text-base sm:text-lg font-extrabold font-mono leading-tight">
                      Band {writingOverallBand.toFixed(1)} <span className="text-xs font-semibold opacity-70">/ 9.0</span>
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* 4-Criterion Breakdown & Rationale */}
            {Object.keys(writingCriteriaBands).length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-indigo-200/60 dark:border-indigo-900/50">
                {(
                  [
                    { key: "task_achievement", label: isTask2 ? "Task Response" : "Task Achievement" },
                    { key: "coherence_cohesion", label: "Coherence & Cohesion" },
                    { key: "lexical_resource", label: "Lexical Resource" },
                    { key: "grammatical_range", label: "Grammatical Range & Accuracy" },
                  ] as const
                ).map(({ key, label }) => {
                  const score = writingCriteriaBands[key];
                  if (typeof score !== "number") return null;
                  const rationale = writingCriterionRationale[key];
                  return (
                    <div
                      key={key}
                      className="p-2.5 rounded-xl bg-white/85 dark:bg-zinc-900/70 border border-indigo-100 dark:border-indigo-900/40 space-y-1"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-zinc-800 dark:text-zinc-200">{label}</span>
                        <span className="font-mono font-extrabold text-indigo-600 dark:text-indigo-400">
                          {score.toFixed(1)}
                        </span>
                      </div>
                      {rationale && (
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug line-clamp-2">
                          {rationale}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Teacher Action: Apply to Grade / Copy Feedback */}
        {isTeacher && onApplyToGrade && (
          <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {isNoScoreWriting
                ? "Copy constructive Feedback, Grammar & Vocabulary notes into the teacher feedback field."
                : "Examiner shortcut: Auto-populate grade & feedback fields."}
            </span>
            <button
              type="button"
              onClick={() => {
                const rawScore = isNoScoreWriting
                  ? 10
                  : (feedback.scaled_score_10 ?? (feedback.band_score ? Math.round((feedback.band_score / 9.0) * 10) : 8));
                const scoreInt = Math.max(0, Math.min(10, Math.round(rawScore)));
                const stars = scoreInt;
                const fbParts = [feedback.overall_feedback || writingFeedbackSec.overview || "Good effort. Review the AI feedback, grammar, and vocabulary notes."];
                if (isNoScoreWriting && writingGrammarSec.summary) {
                  fbParts.push(`Grammar: ${writingGrammarSec.summary}`);
                }
                if (isNoScoreWriting && writingVocabSec.summary) {
                  fbParts.push(`Vocabulary: ${writingVocabSec.summary}`);
                }
                onApplyToGrade(scoreInt, stars, fbParts.join("\n\n"));
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-xs transition active:scale-95 shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isNoScoreWriting ? "Copy AI Feedback" : "Apply to Grade & Feedback"}</span>
            </button>
          </div>
        )}
      </div>
    </section>
  );
};
export default AIFeedbackCard;
