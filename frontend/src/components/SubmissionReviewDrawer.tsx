import React, { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import toast from "react-hot-toast";
import {
  X,
  Award,
  Star,
  CheckCircle2,
  Clock,
  AlertTriangle,
  FileText,
  Volume2,
  Image as ImageIcon,
  ExternalLink,
  ChevronRight,
  Sparkles,
  BookOpen,
} from "lucide-react";
import {
  AuthenticatedAudio,
  AuthenticatedImage,
  FileDownloadButton,
  ImageLightbox,
  Spinner,
  StatusBadge,
} from "@/components/ui";
import { getSubmission, getSubmissionFresh, gradeSubmission, triggerAIEvaluation, verifySubmissionCode } from "@/services/lmsService";
import { SubmissionOut } from "@/types";
import { AIFeedbackCard } from "./AIFeedbackCard";
import { AISpeakingExaminerCard } from "./AISpeakingExaminerCard";
import { InAppFileViewerModal } from "./InAppFileViewerModal";

interface SubmissionReviewDrawerProps {
  submissionId: string | null;
  onClose: () => void;
  onGraded?: (submissionId: string, score: number, stars: number, feedback?: string) => void;
}

export const SubmissionReviewDrawer: React.FC<SubmissionReviewDrawerProps> = ({
  submissionId,
  onClose,
  onGraded,
}) => {
  const [submission, setSubmission] = useState<SubmissionOut | null>(null);
  const [viewerFile, setViewerFile] = useState<{ url: string; name?: string | null } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [score, setScore] = useState<number>(10);
  const [stars, setStars] = useState<number>(10);
  const [feedback, setFeedback] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [isRetryingAI, setIsRetryingAI] = useState(false);

  const aiPollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const currentSubmissionIdRef = useRef<string | null>(submissionId);

  useEffect(() => {
    currentSubmissionIdRef.current = submissionId;
    if (aiPollIntervalRef.current) {
      clearInterval(aiPollIntervalRef.current);
      aiPollIntervalRef.current = null;
    }
    return () => {
      if (aiPollIntervalRef.current) {
        clearInterval(aiPollIntervalRef.current);
        aiPollIntervalRef.current = null;
      }
    };
  }, [submissionId]);

  async function handleTriggerAI() {
    if (!submission) return;
    const targetSubmissionId = submission.id;
    setIsRetryingAI(true);
    try {
      const fb = await triggerAIEvaluation(targetSubmissionId);
      if (currentSubmissionIdRef.current !== targetSubmissionId) return;
      setSubmission((prev) => (prev ? { ...prev, ai_feedback: fb } : prev));
      toast.success("AI evaluation started!");

      if (aiPollIntervalRef.current) {
        clearInterval(aiPollIntervalRef.current);
        aiPollIntervalRef.current = null;
      }

      let attempts = 0;
      aiPollIntervalRef.current = setInterval(async () => {
        if (currentSubmissionIdRef.current !== targetSubmissionId) {
          if (aiPollIntervalRef.current) {
            clearInterval(aiPollIntervalRef.current);
            aiPollIntervalRef.current = null;
          }
          return;
        }
        attempts++;
        try {
          const fresh = await getSubmissionFresh(targetSubmissionId);
          if (currentSubmissionIdRef.current !== targetSubmissionId) {
            if (aiPollIntervalRef.current) {
              clearInterval(aiPollIntervalRef.current);
              aiPollIntervalRef.current = null;
            }
            return;
          }
          if (fresh.ai_feedback && fresh.ai_feedback.status !== "pending") {
            setSubmission(fresh);
            if (aiPollIntervalRef.current) {
              clearInterval(aiPollIntervalRef.current);
              aiPollIntervalRef.current = null;
            }
          } else if (attempts >= 10) {
            if (aiPollIntervalRef.current) {
              clearInterval(aiPollIntervalRef.current);
              aiPollIntervalRef.current = null;
            }
          }
        } catch {
          if (aiPollIntervalRef.current) {
            clearInterval(aiPollIntervalRef.current);
            aiPollIntervalRef.current = null;
          }
        }
      }, 3000);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to trigger AI evaluation");
    } finally {
      setIsRetryingAI(false);
    }
  }

  function handleApplyAI(appliedScore: number, appliedStars: number, appliedFeedback: string) {
    setScore(appliedScore);
    setStars(appliedStars);
    setFeedback(appliedFeedback);
    toast.success("Applied AI evaluation to grading fields!");
  }

  useEffect(() => {
    if (!submissionId) {
      setSubmission(null);
      return;
    }

    let isMounted = true;
    setIsLoading(true);

    getSubmission(submissionId)
      .then((data) => {
        if (!isMounted) return;
        setSubmission(data);
        if (data.grade) {
          setScore(data.grade.score ?? 10);
          setStars(data.grade.stars ?? 10);
          setFeedback(data.grade.feedback ?? "");
        } else {
          setScore(10);
          setStars(10);
          setFeedback("");
        }
      })
      .catch((err) => {
        toast.error(err?.response?.data?.detail ?? "Failed to load submission details");
        onClose();
      })
      .finally(() => {
        if (isMounted) setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [submissionId]);

  if (!submissionId) return null;

  async function handleGradeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!submission) return;

    setIsSubmitting(true);
    try {
      await gradeSubmission(submission.id, {
        score: Number(score),
        stars: Number(stars),
        feedback: feedback.trim() || undefined,
      });

      toast.success("Grade & feedback saved successfully!");
      if (onGraded) {
        onGraded(submission.id, Number(score), Number(stars), feedback.trim());
      }
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to save grade");
    } finally {
      setIsSubmitting(false);
    }
  }

  const isAudio = Boolean(
    submission?.file_url &&
      (/\.(mp3|wav|m4a|aac|ogg|webm|flac|opus|3gp)(\?.*)?$/i.test(
        submission.file_original_name || submission.file_url
      ) ||
        Boolean(submission.file_content_type && submission.file_content_type.startsWith("audio/")))
  );

  const isImageFile = Boolean(
    submission?.file_url &&
      !isAudio &&
      (/\.(jpe?g|jfif|png|gif|webp|heic|heif|avif|bmp|svg)(\?.*)?$/i.test(
        submission.file_original_name || submission.file_url
      ) ||
        Boolean(submission.file_content_type && submission.file_content_type.startsWith("image/")))
  );

  return (
    <>
    <div className="fixed inset-0 z-50 overflow-hidden">
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
      />

      {/* Slide-out Drawer Panel */}
      <div className="fixed inset-y-0 right-0 flex max-w-full pointer-events-none pl-0 sm:pl-10">
        <aside className="w-screen sm:w-full sm:max-w-xl pointer-events-auto bg-white dark:bg-[#111827] shadow-2xl border-l border-zinc-200/80 dark:border-zinc-800 flex flex-col transform transition-transform animate-in slide-in-from-right duration-300">
          {/* Drawer Header */}
          <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/50 sticky top-0 z-10">
            <div className="min-w-0 pr-4">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                Submission Review
              </span>
              <h2 className="text-lg font-bold text-zinc-900 dark:text-white truncate mt-0.5">
                {submission ? submission.assignment_title : "Loading..."}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-2 min-h-[44px] min-w-[44px] rounded-xl text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition active:scale-95 flex items-center justify-center"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Drawer Body Content */}
          <div
            className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-6"
            style={{ touchAction: "pan-y", WebkitOverflowScrolling: "touch" }}
          >
            {isLoading || !submission ? (
              <div className="flex flex-col items-center justify-center h-64 space-y-3">
                <Spinner className="w-8 h-8 text-indigo-600" />
                <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  Loading student submission...
                </p>
              </div>
            ) : (
              <>
                {/* Student Info Pill Card */}
                <div className="flex items-center justify-between p-3.5 rounded-2xl bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/80 dark:border-zinc-800">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 font-bold flex items-center justify-center shrink-0">
                      {(submission.student_name || "S").charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-zinc-900 dark:text-white truncate">
                        {submission.student_name}
                      </p>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 font-mono">
                        Submitted: {format(new Date(submission.submitted_at), "MMM d, yyyy · HH:mm")}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 flex items-center gap-2">
                    <StatusBadge status={submission.status} />
                  </div>
                </div>

                {/* Submission Integrity Shield Warning Banner */}
                {submission.tab_switch_count !== undefined && submission.tab_switch_count > 0 && (
                  <div className="p-3.5 rounded-2xl bg-amber-500/10 dark:bg-amber-950/30 border border-amber-500/30 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
                      <span className="text-base shrink-0">⚠️</span>
                      <p className="font-semibold">
                        Academic Honesty: Student switched tabs {submission.tab_switch_count} times while writing
                      </p>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full font-bold bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 font-mono text-[11px] shrink-0">
                      {submission.tab_switch_count}x switches
                    </span>
                  </div>
                )}

                {/* Submission Artifacts */}
                <div className="space-y-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-indigo-500" />
                    <span>Submitted Attachments & Work</span>
                  </h3>

                  {/* Vocabulary / New Words Mastery Task */}
                  {submission.vocab_attempt && (
                    <div className="p-4 rounded-2xl bg-purple-50/60 dark:bg-purple-950/30 border border-purple-200/60 dark:border-purple-800/60 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-purple-900 dark:text-purple-300 flex items-center gap-1.5">
                          <BookOpen className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                          <span>Vocabulary & New Words Practice</span>
                        </span>
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-purple-100 dark:bg-purple-900/60 text-purple-800 dark:text-purple-200 border border-purple-300 dark:border-purple-700 font-mono">
                          New Words: {submission.vocab_attempt.percentage}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs text-purple-700 dark:text-purple-300 font-medium">
                        <span>
                          {submission.vocab_attempt.correct_answers} / {submission.vocab_attempt.total_questions} words correct
                          {submission.vocab_attempt.attempt_count > 1 && ` · Attempt ${submission.vocab_attempt.attempt_count}`}
                        </span>
                        {submission.vocab_attempt.best_percentage !== undefined && (
                          <span className="text-[11px] text-purple-600 dark:text-purple-400 font-semibold">
                            Best: {submission.vocab_attempt.best_percentage}%
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* AI Speaking Examiner Card if Audio Submission */}
                  {isAudio && (
                    <AISpeakingExaminerCard
                      submission={submission}
                      onSubmissionUpdated={(updated) => setSubmission(updated)}
                      onPreFillGrade={(s, f) => {
                        setScore(s);
                        setStars(s);
                        setFeedback(f);
                      }}
                      onApproveSuccess={(updated) => {
                        setSubmission(updated);
                        if (onGraded) {
                          onGraded(
                            updated.id,
                            updated.grade?.score ?? 10,
                            updated.grade?.stars ?? 10,
                            updated.grade?.feedback ?? undefined
                          );
                        }
                      }}
                    />
                  )}

                  {/* Image preview if primary file is an image */}
                  {submission.file_url && !isAudio && isImageFile && (
                    <div className="space-y-2 rounded-2xl border border-zinc-200/80 dark:border-zinc-800 p-4 bg-zinc-50/50 dark:bg-zinc-900/40">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5">
                          <ImageIcon className="w-4 h-4 text-purple-500" />
                          <span>{submission.file_original_name || "Submitted Image"}</span>
                        </span>
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">Click to enlarge</span>
                      </div>
                      <div
                        className="relative rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-700 cursor-pointer hover:opacity-90 transition shadow-2xs group bg-black/5 max-h-64"
                        onClick={() => setLightboxIndex(-1)}
                      >
                        <AuthenticatedImage
                          url={submission.file_url || `/api/v1/submissions/${submission.id}/file`}
                          alt={submission.file_original_name || "Submitted image"}
                          className="w-full h-full object-contain max-h-64"
                        />
                        <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                          <ExternalLink className="w-5 h-5 drop-shadow" />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* In-App Viewer & Download for non-audio, non-image attachment */}
                  {submission.file_url && !isAudio && !isImageFile && (
                    <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF]">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileText className="w-5 h-5 text-[#D97736] shrink-0" />
                        <span className="text-xs font-medium text-[#1F242B] truncate">
                          {submission.file_original_name || "Attached Homework Document"}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setViewerFile({
                              url: submission.file_url || `/submissions/${submission.id}/file`,
                              name: submission.file_original_name || "Homework Document",
                            })
                          }
                          className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold transition"
                        >
                          View in App
                        </button>
                        <FileDownloadButton
                          url={submission.file_url || `/submissions/${submission.id}/file`}
                          filename={submission.file_original_name || "homework-file"}
                          className="btn-secondary text-xs py-1.5 px-3 shrink-0"
                        >
                          Download
                        </FileDownloadButton>
                      </div>
                    </div>
                  )}

                  {/* Text Answer */}
                  {submission.text_answer && (
                    <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 p-4 bg-white dark:bg-zinc-900/60 space-y-2 shadow-2xs">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                          Written Response / Notes
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(submission.text_answer || "").then(() => toast.success("Copied to clipboard")).catch(() => {});
                          }}
                          className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                        >
                          Copy
                        </button>
                      </div>
                      <div className="text-sm text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap leading-relaxed max-h-60 overflow-y-auto font-sans p-2 rounded-lg bg-zinc-50 dark:bg-zinc-950/40 border border-zinc-100 dark:border-zinc-800">
                        {submission.text_answer}
                      </div>
                    </div>
                  )}

                  {/* Photo Scans / Uploaded Images */}
                  {((submission.images && submission.images.length > 0) || (submission.attachments && submission.attachments.length > 0)) && (
                    <div className="space-y-2 rounded-2xl border border-zinc-200/80 dark:border-zinc-800 p-4 bg-zinc-50/50 dark:bg-zinc-900/40">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5">
                          <ImageIcon className="w-4 h-4 text-purple-500" />
                          <span>Notebook Scans & Photos ({(submission.images || submission.attachments || []).length})</span>
                        </span>
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          Click to enlarge
                        </span>
                      </div>
                      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 pt-1">
                        {(submission.images && submission.images.length > 0 ? submission.images : submission.attachments || []).map((img, idx) => (
                          <div
                            key={img.id || idx}
                            onClick={() => setLightboxIndex(idx)}
                            className="aspect-square rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-700 cursor-pointer hover:opacity-90 hover:scale-[1.02] transition shadow-2xs group relative bg-black/5"
                          >
                            <AuthenticatedImage
                              url={img.url || img.file_url || `/api/v1/submissions/${submission.id}/files/${img.id}`}
                              alt={img.original_name || `Notebook scan ${idx + 1}`}
                              className="w-full h-full object-cover"
                            />
                            <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                              <ExternalLink className="w-4 h-4 drop-shadow" />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {!submission.file_url &&
                    !submission.text_answer &&
                    (!submission.images || submission.images.length === 0) &&
                    (!submission.attachments || submission.attachments.length === 0) && (
                      <div className="p-4 rounded-xl bg-zinc-100 dark:bg-zinc-800/40 text-xs text-zinc-500 text-center">
                        No direct text or attachments provided with this submission record.
                      </div>
                    )}
                </div>

                {/* AI Automated Evaluation Section */}
                {submission.ai_feedback ? (
                  <AIFeedbackCard
                    feedback={submission.ai_feedback}
                    submissionId={submission.id}
                    isTeacher={true}
                    onRetry={handleTriggerAI}
                    isRetrying={isRetryingAI}
                    onApplyToGrade={handleApplyAI}
                  />
                ) : (
                  (submission.text_answer || isAudio) && (
                    <div className="flex items-center justify-between p-3.5 rounded-2xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200/60 dark:border-indigo-800/40">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                        <div>
                          <span className="text-xs font-semibold text-zinc-900 dark:text-white block">
                            AI Examiner Evaluation
                          </span>
                          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                            Automated IELTS/CEFR scoring for {isAudio ? "speaking audio" : "written text"}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleTriggerAI}
                        disabled={isRetryingAI}
                        className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5 shrink-0"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>{isRetryingAI ? "Evaluating..." : "Run AI Review"}</span>
                      </button>
                    </div>
                  )
                )}

                {/* Teacher Evaluation & Grading Section */}
                <form
                  onSubmit={handleGradeSubmit}
                  className="rounded-2xl border border-indigo-200/80 dark:border-indigo-900/50 p-4 bg-indigo-50/20 dark:bg-indigo-950/20 space-y-4"
                >
                  <div className="flex items-center justify-between border-b border-indigo-100 dark:border-indigo-900/40 pb-2.5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-900 dark:text-indigo-300 flex items-center gap-1.5">
                      <Award className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                      <span>Teacher Evaluation</span>
                    </h3>
                    {submission.grade && (
                      <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800">
                        Previously Graded
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="label text-xs text-zinc-700 dark:text-zinc-300 flex items-center justify-between">
                        <span>Score (0 – 10) *</span>
                        <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                          {score}/10
                        </span>
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={10}
                        step={1}
                        value={score}
                        onChange={(e) => setScore(Number(e.target.value))}
                        className="input text-base font-mono font-bold tabular-nums"
                        required
                      />
                    </div>
                    <div>
                      <label className="label text-xs text-zinc-700 dark:text-zinc-300 flex items-center justify-between">
                        <span>Star Rewards *</span>
                        <span className="font-mono font-bold text-amber-500">
                          +{stars} ⭐
                        </span>
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        step={1}
                        value={stars}
                        onChange={(e) => setStars(Number(e.target.value))}
                        className="input text-base font-mono font-bold tabular-nums"
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <label className="label text-xs text-zinc-700 dark:text-zinc-300">
                      Teacher Feedback & Recommendations
                    </label>
                    <textarea
                      rows={3}
                      value={feedback}
                      onChange={(e) => setFeedback(e.target.value)}
                      placeholder="e.g. Great speaking fluency! Pay close attention to past tense verb endings."
                      className="input text-xs resize-none"
                    />
                  </div>

                  <div className="pt-2 flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="btn-secondary text-xs px-4 py-2.5 min-h-[44px] flex items-center justify-center"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="btn-primary text-xs px-5 py-2.5 min-h-[44px] font-semibold flex items-center gap-1.5 shadow-sm active:scale-95"
                    >
                      {isSubmitting ? (
                        <>
                          <Spinner className="w-3.5 h-3.5" />
                          <span>Saving...</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          <span>Save Grade</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>

        </aside>
      </div>
    </div>

    {/* Lightbox for Enlargeable Images (sibling outside transformed drawer) */}
    {lightboxIndex !== null && submission && (
      <ImageLightbox
        isOpen={lightboxIndex !== null}
        images={
          lightboxIndex === -1 && submission.file_url && isImageFile
            ? [{ url: submission.file_url || `/api/v1/submissions/${submission.id}/file`, name: submission.file_original_name || "Image" }]
            : (submission.images && submission.images.length > 0 ? submission.images : submission.attachments || []).map((img, idx) => ({
                url: img.url || img.file_url || `/api/v1/submissions/${submission.id}/images/${img.id}`,
                name: img.original_name || `Scan ${idx + 1}`,
              }))
        }
        initialIndex={lightboxIndex === -1 ? 0 : lightboxIndex}
        onClose={() => setLightboxIndex(null)}
      />
    )}
    <InAppFileViewerModal
      isOpen={Boolean(viewerFile)}
      url={viewerFile?.url || null}
      fileName={viewerFile?.name}
      onClose={() => setViewerFile(null)}
    />
    </>
  );
};
