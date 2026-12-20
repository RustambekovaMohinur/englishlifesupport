import { useEffect, useState, useMemo } from "react";
import { format } from "date-fns";
import toast from "react-hot-toast";
import {
  Sparkles,
  Shield,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Lightbulb,
  Check,
  Award,
} from "lucide-react";
import {
  EmptyState,
  LoadingRows,
  Modal,
  StatusBadge,
  FileDownloadButton,
  AuthenticatedAudio,
  AuthenticatedImage,
  ImageLightbox,
  Spinner,
} from "@/components/ui";
import {
  addSubmissionComment,
  addSubmissionCorrection,
  deleteSubmissionComment,
  deleteSubmissionCorrection,
  getSubmission,
  gradeSubmission,
  listGroups,
  listSubmissions,
  evaluateSubmissionAI,
  approveAIGrade,
  verifySubmissionCode,
} from "@/services/lmsService";
import { AIWritingEvaluation, Group, SubmissionCommentOut, SubmissionCorrectionOut, SubmissionOut } from "@/types";
import StudentDetailModal from "@/components/StudentDetailModal";
import DuplicateCompareModal from "@/components/DuplicateCompareModal";
import { AISpeakingExaminerCard } from "@/components/AISpeakingExaminerCard";
import { getAuthenticatedImageUrl } from "@/services/api";
import { InAppFileViewerModal } from "@/components/InAppFileViewerModal";

const PAGE_SIZE = 15;

export default function SubmissionsPage() {
  const [submissions, setSubmissions] = useState<SubmissionOut[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupFilter, setGroupFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [grading, setGrading] = useState<SubmissionOut | null>(null);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [inspectingDuplicateId, setInspectingDuplicateId] = useState<string | null>(null);


  useEffect(() => {
    listGroups().then(setGroups).catch(() => {});
  }, []);

  function refresh() {
    setIsLoading(true);
    listSubmissions({
      group_id: groupFilter || undefined,
      status: statusFilter || undefined,
      page,
      page_size: PAGE_SIZE,
    })
      .then((res) => {
        setSubmissions(res.items);
        setTotal(res.total);
      })
      .catch(() => toast.error("Failed to load submissions"))
      .finally(() => setIsLoading(false));
  }

  useEffect(refresh, [groupFilter, statusFilter, page]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-white">Submissions</h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">Review and grade student submissions</p>
      </div>

      <div className="flex flex-wrap gap-3">
        <select
          className="input max-w-[200px]"
          value={groupFilter}
          onChange={(e) => {
            setPage(1);
            setGroupFilter(e.target.value);
          }}
        >
          <option value="">All groups</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        <select
          className="input max-w-[180px]"
          value={statusFilter}
          onChange={(e) => {
            setPage(1);
            setStatusFilter(e.target.value);
          }}
        >
          <option value="">All statuses</option>
          <option value="suspicious">🚨 Flagged / Suspicious Only</option>
          <option value="submitted">Submitted</option>
          <option value="late">Late</option>
          <option value="graded">Graded</option>
        </select>
      </div>

      <div className="card overflow-x-auto">
        {isLoading ? (
          <LoadingRows rows={8} />
        ) : submissions.length === 0 ? (
          <EmptyState title="No submissions found" description="Try a different filter." />
        ) : (
          <>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-200/80 dark:border-zinc-800 text-left bg-zinc-50/50 dark:bg-zinc-900/50">
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">Student</th>
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">Assignment</th>
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">Submitted</th>
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">Status</th>
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
                {submissions.map((s) => (
                   <tr key={s.id} className="hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40 transition">
                     <td className="py-3.5 px-4 font-medium text-zinc-900 dark:text-white">
                        <button
                          type="button"
                          onClick={() => setSelectedStudentId(s.student_id)}
                          className="text-left font-semibold hover:text-blue-600 dark:hover:text-blue-400 hover:underline decoration-dotted transition cursor-pointer"
                          title="Inspect student profile"
                        >
                          {s.student_name}
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-zinc-600 dark:text-zinc-400">
                        <div className="flex flex-col gap-1 items-start">
                          <span className="font-medium text-zinc-900 dark:text-white">{s.assignment_title}</span>
                          <div className="flex flex-wrap items-center gap-1">
                            {((s.images && s.images.length > 0) || (s.attachments && s.attachments.length > 0) || (s.file_original_name && /\.(png|jpe?g|webp|gif)$/i.test(s.file_original_name))) && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                🖼️ {((s.images || s.attachments || []).length || 1)} photo(s)
                              </span>
                            )}
                            {(s.audio_transcript || (s.file_original_name && /\.(mp3|wav|ogg|webm|m4a)$/i.test(s.file_original_name)) || s.assignment_type?.toLowerCase().includes("speak")) && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FDF1E8] dark:bg-purple-950/40 text-[#BF6326] dark:text-purple-300 border border-[#E5DEC9] dark:border-purple-800">
                                🎙️ Audio
                              </span>
                            )}
                            {(s.file_original_name && /\.pdf$/i.test(s.file_original_name)) && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                                📄 PDF
                              </span>
                            )}
                            {s.vocab_attempt && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FDF1E8] dark:bg-purple-950/40 text-[#BF6326] dark:text-purple-300 border border-[#E5DEC9] dark:border-purple-800/60 font-mono">
                                📖 Vocab: {s.vocab_attempt.percentage}%
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                    <td className="py-3.5 px-4 text-zinc-500 dark:text-zinc-400 font-mono text-xs">{format(new Date(s.submitted_at), "MMM d, HH:mm")}</td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-col gap-1.5 items-start">
                        <StatusBadge status={s.status} />
                        {s.is_suspicious && (
                          <button
                            type="button"
                            onClick={() => setInspectingDuplicateId(s.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-400 border border-rose-500/30 hover:bg-rose-500/25 transition active:scale-95 animate-pulse font-mono shadow-2xs cursor-pointer"
                            title={s.flag_reason || "Click to inspect duplicate comparison"}
                          >
                            <span>🚨 {s.similarity_score ? `${Math.round(s.similarity_score * 100)}% Match` : "Flagged Copy"}</span>
                          </button>
                        )}
                        {s.tab_switch_count !== undefined && s.tab_switch_count > 0 && (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30 font-mono shadow-2xs"
                            title={`Student switched away from the writing tab ${s.tab_switch_count} times`}
                          >
                            ⚠️ {s.tab_switch_count}x switched tabs
                          </span>
                        )}
                        {s.ai_grade_suggested !== undefined && s.ai_grade_suggested !== null && (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-500/15 text-violet-700 dark:text-violet-400 border border-violet-500/30 font-mono shadow-2xs"
                            title="AI Examiner suggested score"
                          >
                            ✨ AI: {Math.round(s.ai_grade_suggested)}/100
                          </span>
                        )}
                        {s.audio_transcript && (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#D97736]/15 text-[#BF6326] dark:text-indigo-400 border border-indigo-500/30 font-mono shadow-2xs"
                            title="AI Speaking Examiner audio transcript available"
                          >
                            🎙️ Transcribed
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <button className="text-sm font-medium text-brand-600 dark:text-brand-400 hover:underline" onClick={() => setGrading(s)}>
                        {s.grade ? "View / Edit Grade" : "Grade"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="mt-4 flex items-center justify-between text-sm text-zinc-500 dark:text-zinc-400">
              <span>
                Page {page} of {totalPages}
              </span>
              <div className="space-x-2">
                <button className="btn-secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </button>
                <button className="btn-secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Student Inspector Modal */}
      <StudentDetailModal
        studentId={selectedStudentId}
        onClose={() => setSelectedStudentId(null)}
        onStudentUpdated={refresh}
      />

      {/* Anti-Cheat Duplicate Visual Inspector Modal */}
      <DuplicateCompareModal
        isOpen={Boolean(inspectingDuplicateId)}
        submissionId={inspectingDuplicateId}
        onClose={() => setInspectingDuplicateId(null)}
        onFlagDismissed={refresh}
        onMarkedCheated={refresh}
      />

      <GradeModal
        submission={grading}
        onClose={() => setGrading(null)}
        onInspectDuplicate={(id) => setInspectingDuplicateId(id)}
        onGraded={(updatedGrade) => {
          setSubmissions((prev) =>
            prev.map((s) => (s.id === grading?.id ? { ...s, status: "graded", grade: updatedGrade } : s))
          );
          setGrading(null);
        }}
      />
    </div>
  );
}

function GradeModal({
  submission,
  onClose,
  onGraded,
  onInspectDuplicate,
}: {
  submission: SubmissionOut | null;
  onClose: () => void;
  onGraded: (grade: SubmissionOut["grade"]) => void;
  onInspectDuplicate?: (id: string) => void;
}) {
  const [currentSub, setCurrentSub] = useState<SubmissionOut | null>(submission);
  const [score, setScore] = useState(8);
  const [stars, setStars] = useState(5);
  const [feedback, setFeedback] = useState("");
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [inAppViewerFile, setInAppViewerFile] = useState<{ url: string; name?: string | null } | null>(null);
  const [activeImageIndex, setActiveImageIndex] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [isEvaluatingAI, setIsEvaluatingAI] = useState(false);
  const [isApprovingAI, setIsApprovingAI] = useState(false);
  const [showCorrections, setShowCorrections] = useState(true);
  const [showVocab, setShowVocab] = useState(true);

  // Corrections state
  const [corrections, setCorrections] = useState<SubmissionCorrectionOut[]>([]);
  const [selectedText, setSelectedText] = useState("");
  const [correctionText, setCorrectionText] = useState("");
  const [errorType, setErrorType] = useState("grammar");
  const [correctionComment, setCorrectionComment] = useState("");
  const [isAddingCorrection, setIsAddingCorrection] = useState(false);

  // Comments state
  const [comments, setComments] = useState<SubmissionCommentOut[]>([]);
  const [newComment, setNewComment] = useState("");
  const [isAddingComment, setIsAddingComment] = useState(false);

  useEffect(() => {
    setCurrentSub(submission);
    if (submission) {
      setScore(submission.grade?.score ?? 8);
      setStars(submission.grade?.stars ?? 5);
      setFeedback(submission.grade?.feedback ?? "");
      setCorrections(submission.corrections || []);
      setComments(submission.comments || []);
      setSelectedText("");
      setCorrectionText("");
      setCorrectionComment("");

      // Fetch fresh details to ensure latest corrections/comments
      getSubmission(submission.id)
        .then((fresh) => {
          setCurrentSub(fresh);
          if (fresh.corrections) setCorrections(fresh.corrections);
          if (fresh.comments) setComments(fresh.comments);
        })
        .catch(() => {});
    }
  }, [submission]);

  const aiEval: AIWritingEvaluation | null = useMemo(() => {
    if (!currentSub?.ai_evaluation_json) return null;
    try {
      return JSON.parse(currentSub.ai_evaluation_json);
    } catch {
      return null;
    }
  }, [currentSub?.ai_evaluation_json]);

  const allImages = useMemo(() => {
    if (!currentSub) return [];
    const list: Array<{ id?: string; url: string; file_url?: string; original_name?: string }> = [];
    const existing = (currentSub.images && currentSub.images.length > 0)
      ? currentSub.images
      : (currentSub.attachments || []);

    existing.forEach((img, idx) => {
      list.push({
        id: img.id || `img-${idx}`,
        url: img.url || img.file_url || `/api/v1/submissions/${currentSub.id}/images/${img.id}`,
        file_url: img.file_url || img.url,
        original_name: img.original_name || `Notebook Page ${idx + 1}`,
      });
    });

    if (currentSub.file_url) {
      const isImg = (
        /\.(jpe?g|jfif|png|webp|gif|svg|bmp|heic|heif|avif)(\?.*)?$/i.test(currentSub.file_original_name || currentSub.file_url) ||
        Boolean(currentSub.file_content_type && currentSub.file_content_type.startsWith("image/"))
      );
      if (isImg) {
        const fileFullUrl = currentSub.file_url.startsWith("http")
          ? currentSub.file_url
          : `/api/v1/submissions/${currentSub.id}/file`;
        const alreadyInList = list.some((item) => (item.file_url && item.file_url === currentSub.file_url) || item.url === fileFullUrl);
        if (!alreadyInList) {
          list.unshift({
            id: "primary-file-image",
            url: fileFullUrl,
            file_url: currentSub.file_url,
            original_name: currentSub.file_original_name || "Uploaded Homework Image",
          });
        }
      }
    }
    return list;
  }, [currentSub]);

  const isAudioFile = useMemo(() => {
    if (!currentSub?.file_url) return false;
    const name = (currentSub.file_original_name || "").toLowerCase();
    const url = currentSub.file_url.toLowerCase();
    const mime = (currentSub.file_content_type || "").toLowerCase();
    return (
      /\.(mp3|wav|ogg|webm|m4a|aac|flac|opus|3gp)(\?.*)?$/i.test(name || url) ||
      mime.startsWith("audio/") ||
      name.includes("voice") ||
      name.includes("audio") ||
      name === "blob" ||
      (currentSub.assignment_type ? currentSub.assignment_type.toLowerCase().includes("speak") : false) ||
      (currentSub.assignment_type ? currentSub.assignment_type.toLowerCase().includes("voice") : false) ||
      Boolean(currentSub.audio_transcript)
    );
  }, [currentSub]);

  const isPdfFile = useMemo(() => {
    if (!currentSub?.file_url) return false;
    const name = (currentSub.file_original_name || "").toLowerCase();
    const mime = (currentSub.file_content_type || "").toLowerCase();
    return /\.pdf(\?.*)?$/i.test(name) || mime === "application/pdf" || /\.pdf(\?.*)?$/i.test(currentSub.file_url.toLowerCase());
  }, [currentSub]);

  const isOtherDoc = useMemo(() => {
    if (!currentSub?.file_url) return false;
    const isImg =
      /\.(jpe?g|jfif|png|webp|gif|svg|bmp|heic|heif|avif)(\?.*)?$/i.test(currentSub.file_original_name || currentSub.file_url) ||
      Boolean(currentSub.file_content_type && currentSub.file_content_type.startsWith("image/"));
    return !isImg && !isAudioFile && !isPdfFile;
  }, [currentSub, isAudioFile, isPdfFile]);

  if (!submission || !currentSub) return null;

  async function handleRunAIEvaluation() {
    if (!currentSub) return;
    setIsEvaluatingAI(true);
    try {
      const updated = await evaluateSubmissionAI(currentSub.id);
      setCurrentSub(updated);
      toast.success("AI Examiner evaluation complete! ✨");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to run AI evaluation");
    } finally {
      setIsEvaluatingAI(false);
    }
  }

  async function handleApproveAIGrade() {
    if (!currentSub) return;
    setIsApprovingAI(true);
    try {
      const updated = await approveAIGrade(currentSub.id);
      setCurrentSub(updated);
      toast.success("AI grade and feedback approved! 🚀");
      onGraded(updated.grade);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to approve AI grade");
    } finally {
      setIsApprovingAI(false);
    }
  }

  function handlePreFillFromAI() {
    if (!aiEval) return;
    const parts: string[] = [
      `✨ [AI Writing Feedback]\n${aiEval.feedback?.overview || aiEval.summary || ""}`.trim(),
    ];
    if (aiEval.grammar?.summary) {
      parts.push(`Grammar: ${aiEval.grammar.summary}`);
    }
    if (aiEval.vocabulary?.summary) {
      parts.push(`Vocabulary: ${aiEval.vocabulary.summary}`);
    }
    setFeedback(parts.filter(Boolean).join("\n\n"));
    toast.success("AI feedback copied to grading form!");
  }

  async function handleSave() {
    if (!currentSub) return;
    setIsSaving(true);
    try {
      const grade = await gradeSubmission(currentSub.id, { score, stars, feedback: feedback || undefined });
      toast.success("Grade saved");
      onGraded(grade);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to save grade");
    } finally {
      setIsSaving(false);
    }
  }

  function handleCaptureSelection() {
    const sel = window.getSelection()?.toString().trim();
    if (sel) {
      setSelectedText(sel);
      toast.success(`Selected text: "${sel}"`);
    } else {
      toast("Highlight some text in the answer first, then click here.");
    }
  }

  async function handleAddCorrection(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedText.trim() || !correctionText.trim()) {
      toast.error("Please provide both selected text and correction");
      return;
    }
    setIsAddingCorrection(true);
    try {
      const created = await addSubmissionCorrection(submission!.id, {
        selected_text: selectedText.trim(),
        correction: correctionText.trim(),
        error_type: errorType || undefined,
        comment: correctionComment.trim() || undefined,
      });
      setCorrections((prev) => [...prev, created]);
      setSelectedText("");
      setCorrectionText("");
      setCorrectionComment("");
      toast.success("Correction added");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to add correction");
    } finally {
      setIsAddingCorrection(false);
    }
  }

  async function handleDeleteCorrection(corrId: string) {
    try {
      await deleteSubmissionCorrection(submission!.id, corrId);
      setCorrections((prev) => prev.filter((c) => c.id !== corrId));
      toast.success("Correction removed");
    } catch {
      toast.error("Failed to delete correction");
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!newComment.trim()) return;
    setIsAddingComment(true);
    try {
      const comm = await addSubmissionComment(submission!.id, { comment: newComment.trim() });
      setComments((prev) => [...prev, comm]);
      setNewComment("");
      toast.success("Comment posted");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to add comment");
    } finally {
      setIsAddingComment(false);
    }
  }

  async function handleDeleteComment(commId: string) {
    try {
      await deleteSubmissionComment(submission!.id, commId);
      setComments((prev) => prev.filter((c) => c.id !== commId));
      toast.success("Comment removed");
    } catch {
      toast.error("Failed to delete comment");
    }
  }

  return (
    <Modal open={!!submission} onClose={onClose} title={`Review Submission: ${submission.student_name}`}>
      <div className="space-y-6 max-h-[80vh] overflow-y-auto pr-1">
        {/* Assignment info */}
        <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
          <div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 uppercase tracking-wider font-semibold">Assignment</p>
            <p className="text-base font-medium text-zinc-900 dark:text-white">{submission.assignment_title}</p>
          </div>
          <StatusBadge status={submission.status} />
        </div>

        {/* Anti-Cheat Duplicate Warning Banner */}
        {submission.is_suspicious && (
          <div className="p-3.5 rounded-2xl bg-rose-500/10 dark:bg-rose-950/30 border border-rose-500/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs">
            <div className="flex items-start sm:items-center gap-2.5 text-rose-800 dark:text-rose-300">
              <span className="text-lg shrink-0 mt-0.5 sm:mt-0">🚨</span>
              <div className="space-y-0.5">
                <p className="font-bold">
                  {submission.flag_reason || `Anti-Cheat Alert: ${submission.similarity_score ? `${Math.round(submission.similarity_score * 100)}% Similarity` : "Suspicious Duplicate"}`}
                </p>
                <p className="text-[11px] text-rose-700/80 dark:text-rose-300/80">
                  This submission matches or closely resembles another student's work. Review and compare before grading.
                </p>
              </div>
            </div>
            {onInspectDuplicate && (
              <button
                type="button"
                onClick={() => onInspectDuplicate(currentSub.id)}
                className="px-3.5 py-1.5 rounded-xl font-bold bg-rose-600 hover:bg-rose-500 text-white shrink-0 shadow-2xs transition active:scale-95 text-xs self-end sm:self-center"
              >
                View Comparison →
              </button>
            )}
          </div>
        )}
        {/* Submission Integrity Shield Warning Banner */}
        {currentSub.tab_switch_count !== undefined && currentSub.tab_switch_count > 0 && (
          <div className="p-3.5 rounded-2xl bg-amber-500/10 dark:bg-amber-950/30 border border-amber-500/30 flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 text-amber-800 dark:text-amber-300">
              <span className="text-xl shrink-0">⚠️</span>
              <div>
                <p className="font-bold">
                  Academic Honesty Alert: Student switched tabs {currentSub.tab_switch_count} times!
                </p>
                <p className="text-[11px] text-amber-700/80 dark:text-amber-300/80">
                  Student navigated away from the editor while writing (potential AI copy-paste or search).
                </p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-xl font-bold bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 font-mono text-xs shrink-0 shadow-2xs">
              {currentSub.tab_switch_count}x tab switches
            </span>
          </div>
        )}

        {/* AI Writing Examiner Card (strictly for Writing / Essay tasks — never Listening, Reading, Speaking, or Vocab) */}
        {currentSub.text_answer &&
          (() => {
            const titleL = (currentSub.assignment_title || "").toLowerCase();
            const typeL = (currentSub.assignment_type || "").toLowerCase();
            const textBody = currentSub.text_answer.trim();
            const isExplicitWriting =
              titleL.includes("writing") ||
              titleL.includes("essay") ||
              titleL.includes("task 1") ||
              titleL.includes("task 2") ||
              typeL.includes("writing");
            const looksLikeQAList =
              /^Q\d+\./m.test(textBody) ||
              textBody.includes("--- Interactive Test Answers ---") ||
              textBody.includes("--- Proofs & Evidence Notes ---") ||
              textBody.startsWith("Completed interactive HTML test") ||
              textBody.startsWith("Completed annotated worksheet");
            const isNonWritingSkill =
              !isExplicitWriting &&
              (titleL.includes("listening") ||
                titleL.includes("reading") ||
                titleL.includes("speaking") ||
                titleL.includes("vocab") ||
                titleL.includes("wordlist") ||
                typeL.includes("listening") ||
                typeL.includes("reading") ||
                typeL.includes("speaking") ||
                typeL.includes("vocab") ||
                isAudioFile ||
                Boolean(currentSub.proofs_notes) ||
                looksLikeQAList);
            if (isNonWritingSkill) return false;
            // Never render an empty placeholder AI Writing box if there is no evaluation yet and it's not an explicit Writing task
            if (!aiEval && !isExplicitWriting) return false;
            return true;
          })() && (
          <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-5 space-y-4 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E5DEC9]">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[#D97736] text-white flex items-center justify-center shadow-xs">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-xs font-bold text-[#1F242B] uppercase tracking-wider flex items-center gap-2">
                    <span>AI Writing Examiner</span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#FDF1E8] text-[#BF6326] border border-[#E5DEC9]">
                      Feedback · Grammar · Vocabulary
                    </span>
                  </h4>
                  <p className="text-[11px] text-[#5A626A]">
                    Official May 2023 IELTS Task 1 &amp; Task 2 Examiner · Feedback, Corrections, Word Count &amp; Overall Band
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {aiEval && (aiEval.overall_band != null || aiEval.band) && (
                  <div className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#FDF1E8] text-[#BF6326] border border-[#E5DEC9] text-xs font-bold font-mono shadow-2xs">
                    <Award className="w-3.5 h-3.5 text-[#D97736]" />
                    <span>
                      Band {aiEval.overall_band != null ? aiEval.overall_band.toFixed(1) : aiEval.band}
                      {typeof aiEval.word_count === "number" ? ` · ${aiEval.word_count}w` : ""}
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  onClick={handleRunAIEvaluation}
                  disabled={isEvaluatingAI}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#F7F4EE] hover:bg-[#EFEAE0] text-[#1F242B] border border-[#E5DEC9] transition active:scale-95 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isEvaluatingAI ? "animate-spin" : ""}`} />
                  <span>{isEvaluatingAI ? "Analyzing..." : aiEval ? "Re-evaluate" : "Run AI Analysis"}</span>
                </button>
              </div>
            </div>

            {aiEval ? (
              <div className="space-y-4 pt-1">
                {/* Copy / Save Feedback Action Bar */}
                <div className="p-3.5 rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="text-xs font-bold text-[#1F242B] block">
                      ✨ Qualitative Writing Review Ready
                    </span>
                    <span className="text-[11px] text-[#5A626A]">
                      Copy the Feedback, Grammar &amp; Vocabulary notes into your teacher feedback field.
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handlePreFillFromAI}
                      className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#FFFFFF] hover:bg-[#EFEAE0] text-[#1F242B] border border-[#E5DEC9] transition active:scale-95 shadow-2xs"
                    >
                      📝 Copy Feedback to Form
                    </button>
                    <button
                      type="button"
                      onClick={handleApproveAIGrade}
                      disabled={isApprovingAI}
                      className="px-4 py-1.5 rounded-xl text-xs font-bold bg-[#D97736] hover:bg-[#BF6326] text-white transition active:scale-95 shadow-xs flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{isApprovingAI ? "Saving..." : "Publish AI Feedback"}</span>
                    </button>
                  </div>
                </div>

                {/* 1. Feedback (Overview, Task Achievement & Coherence) */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 space-y-1.5">
                    <span className="font-bold text-zinc-900 dark:text-white flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                      1. Feedback &amp; {aiEval.task_type === "task2" ? "Task Response" : "Task Achievement"}
                    </span>
                    <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                      {aiEval.feedback?.overview || aiEval.summary}
                    </p>
                    {aiEval.feedback?.task_achievement && (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 pt-1 border-t border-zinc-100 dark:border-zinc-800">
                        <strong className="text-zinc-700 dark:text-zinc-300">{aiEval.task_type === "task2" ? "Task Response:" : "Task Achievement:"}</strong> {aiEval.feedback.task_achievement}
                      </p>
                    )}
                  </div>
                  <div className="p-3 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 space-y-1.5">
                    <span className="font-bold text-zinc-900 dark:text-white flex items-center gap-1.5">
                      <Lightbulb className="w-3.5 h-3.5 text-amber-500" />
                      Coherence, Strengths &amp; Next Steps
                    </span>
                    <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                      {aiEval.feedback?.coherence_cohesion || aiEval.coherence_feedback || "Logical flow and paragraph structures are clearly developed."}
                    </p>
                    {aiEval.feedback?.improvements && aiEval.feedback.improvements.length > 0 && (
                      <ul className="space-y-1 pt-1 border-t border-zinc-100 dark:border-zinc-800 text-[11px] text-amber-700 dark:text-amber-300">
                        {aiEval.feedback.improvements.map((imp, i) => (
                          <li key={i}>→ {imp}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                {/* 2. Grammar Corrections */}
                {(aiEval.grammar?.summary || (aiEval.grammar_corrections && aiEval.grammar_corrections.length > 0)) && (
                  <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 overflow-hidden bg-white dark:bg-zinc-900">
                    <button
                      type="button"
                      onClick={() => setShowCorrections((p) => !p)}
                      className="w-full flex items-center justify-between p-3 bg-zinc-50/60 dark:bg-zinc-800/80 text-xs font-bold text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
                    >
                      <span className="flex items-center gap-1.5">
                        <span>✏️ 2. Grammar ({aiEval.grammar_corrections?.length || 0})</span>
                      </span>
                      {showCorrections ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                    {showCorrections && (
                      <div className="p-3 space-y-2 divide-y divide-zinc-100 dark:divide-zinc-800/80">
                        {aiEval.grammar?.summary && (
                          <p className="text-xs text-zinc-600 dark:text-zinc-300 pb-2">
                            {aiEval.grammar.summary}
                          </p>
                        )}
                        {(aiEval.grammar_corrections || []).map((corr, idx) => (
                          <div key={idx} className="pt-2 first:pt-0 space-y-1 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="line-through text-rose-600 dark:text-rose-400 font-mono bg-rose-50 dark:bg-rose-950/40 px-1.5 py-0.5 rounded">
                                {corr.original}
                              </span>
                              <span className="text-zinc-400">→</span>
                              <span className="text-emerald-700 dark:text-emerald-300 font-bold font-mono bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded">
                                {corr.corrected}
                              </span>
                            </div>
                            {corr.explanation && (
                              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 pl-1">
                                💡 {corr.explanation}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* 3. Vocabulary Upgrades */}
                {(aiEval.vocabulary?.summary || (aiEval.vocabulary_improvements && aiEval.vocabulary_improvements.length > 0)) && (
                  <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 overflow-hidden bg-white dark:bg-zinc-900">
                    <button
                      type="button"
                      onClick={() => setShowVocab((p) => !p)}
                      className="w-full flex items-center justify-between p-3 bg-zinc-50/60 dark:bg-zinc-800/80 text-xs font-bold text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
                    >
                      <span className="flex items-center gap-1.5">
                        <span>📚 3. Vocabulary ({aiEval.vocabulary_improvements?.length || 0})</span>
                      </span>
                      {showVocab ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                    {showVocab && (
                      <div className="p-3 space-y-2 divide-y divide-zinc-100 dark:divide-zinc-800/80">
                        {aiEval.vocabulary?.summary && (
                          <p className="text-xs text-zinc-600 dark:text-zinc-300 pb-2">
                            {aiEval.vocabulary.summary}
                          </p>
                        )}
                        {(aiEval.vocabulary_improvements || []).map((voc, idx) => (
                          <div key={idx} className="pt-2 first:pt-0 space-y-1 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-zinc-700 dark:text-zinc-300 bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 rounded font-mono">
                                "{voc.word}"
                              </span>
                              <span className="text-zinc-400">→</span>
                              <div className="flex flex-wrap gap-1">
                                {voc.suggestions.map((sug, sIdx) => (
                                  <span
                                    key={sIdx}
                                    className="px-2 py-0.5 rounded-lg bg-[#FDF1E8] dark:bg-indigo-950/40 text-[#BF6326] dark:text-indigo-300 border border-[#E5DEC9] dark:border-indigo-800 text-[11px] font-medium"
                                  >
                                    {sug}
                                  </span>
                                ))}
                              </div>
                            </div>
                            {voc.reason && (
                              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 pl-1">
                                {voc.reason}
                              </p>
                            )}
                          </div>
                        ))}
                        {aiEval.vocabulary?.register_notes && (
                          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 pt-2">
                            <strong className="text-zinc-700 dark:text-zinc-300">Register &amp; Collocations:</strong> {aiEval.vocabulary.register_notes}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-violet-50/40 dark:bg-violet-950/20 border border-violet-100 dark:border-violet-900/30 flex items-center justify-between gap-3 text-xs">
                <span className="text-zinc-600 dark:text-zinc-400">
                  This essay has not been evaluated by the AI Examiner yet. Click the button to start evaluation.
                </span>
                <button
                  type="button"
                  onClick={handleRunAIEvaluation}
                  disabled={isEvaluatingAI}
                  className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5 shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{isEvaluatingAI ? "Analyzing..." : "Run AI Analysis"}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* AI Speaking Examiner Card */}
        <AISpeakingExaminerCard
          submission={currentSub}
          onSubmissionUpdated={(updated) => setCurrentSub(updated)}
          onPreFillGrade={(s, f) => {
            setScore(s);
            setStars(s);
            setFeedback(f);
          }}
          onApproveSuccess={(updated) => {
            setCurrentSub(updated);
            onGraded(updated.grade);
          }}
        />

        {/* Text answer, Proofs & Evidence Notes, & Interactive correction */}
        {(currentSub.text_answer || currentSub.proofs_notes) && (() => {
          const rawAns = currentSub.text_answer || "";
          const marker = "--- Proofs & Evidence Notes ---";
          const hasMarker = rawAns.includes(marker);
          const [mainAnswersPart, embeddedProofsPart] = hasMarker
            ? rawAns.split(marker, 2)
            : [rawAns, ""];
          const mainText = mainAnswersPart.trim();
          const proofsText = (currentSub.proofs_notes || embeddedProofsPart || "").trim();

          return (
          <div className="space-y-3">
            {mainText && (
              <>
                <div className="flex items-center justify-between">
                  <label className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                    {proofsText ? "Submitted Test / Student Answers" : "Student Text Answer"}
                  </label>
                  <button
                    type="button"
                    onClick={handleCaptureSelection}
                    className="text-xs font-medium text-brand-600 dark:text-brand-400 hover:text-brand-700 dark:hover:text-brand-300 bg-brand-50 dark:bg-brand-950/40 hover:bg-brand-100 dark:hover:bg-brand-900/40 px-2.5 py-1 rounded transition"
                  >
                    ✏️ Correct Highlighted Text
                  </button>
                </div>
                <div
                  className="whitespace-pre-wrap rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-4 text-sm text-zinc-800 dark:text-zinc-200 selection:bg-brand-200 selection:text-brand-900 dark:selection:bg-brand-900 dark:selection:text-brand-100 leading-relaxed"
                >
                  {mainText}
                </div>
              </>
            )}

            {proofsText && (
              <div className="rounded-xl border border-[#E5DEC9] bg-[#FDF1E8]/60 p-4 space-y-1.5">
                <p className="text-xs font-bold uppercase tracking-wider text-[#BF6326]">
                  Proofs &amp; Evidence Notes
                </p>
                <div className="whitespace-pre-wrap text-sm text-[#1F242B] leading-relaxed">
                  {proofsText}
                </div>
              </div>
            )}

            {/* Error Marking Section */}
            <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-4 space-y-3">
              <p className="text-xs font-semibold uppercase text-amber-700 dark:text-amber-400 tracking-wider">
                Mark Error in Submission
              </p>
              <form onSubmit={handleAddCorrection} className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  <div>
                    <label className="text-xs text-zinc-600 dark:text-zinc-400 mb-1 block">Mistake / Selected Text</label>
                    <input
                      type="text"
                      className="input text-xs"
                      placeholder="e.g. I goes"
                      value={selectedText}
                      onChange={(e) => setSelectedText(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-xs text-zinc-600 dark:text-zinc-400 mb-1 block">Correction</label>
                    <input
                      type="text"
                      className="input text-xs"
                      placeholder="e.g. I went"
                      value={correctionText}
                      onChange={(e) => setCorrectionText(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-xs text-zinc-600 dark:text-zinc-400 mb-1 block">Error Type</label>
                    <select
                      className="input text-xs"
                      value={errorType}
                      onChange={(e) => setErrorType(e.target.value)}
                    >
                      <option value="grammar">Grammar</option>
                      <option value="spelling">Spelling</option>
                      <option value="vocabulary">Vocabulary</option>
                      <option value="punctuation">Punctuation</option>
                      <option value="word_order">Word Order</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                </div>
                <div className="flex gap-2 items-center">
                  <input
                    type="text"
                    className="input text-xs flex-1"
                    placeholder="Explanation / rule (e.g. Use past simple for completed events)"
                    value={correctionComment}
                    onChange={(e) => setCorrectionComment(e.target.value)}
                  />
                  <button
                    type="submit"
                    disabled={isAddingCorrection || !selectedText.trim() || !correctionText.trim()}
                    className="btn-primary text-xs whitespace-nowrap px-4 py-2"
                  >
                    {isAddingCorrection ? "Adding..." : "+ Add Correction"}
                  </button>
                </div>
              </form>

              {/* Existing corrections list */}
              {corrections.length > 0 && (
                <div className="pt-2 border-t border-amber-500/20 space-y-2">
                  <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Annotated Corrections ({corrections.length}):</p>
                  <div className="space-y-1.5">
                    {corrections.map((corr) => (
                      <div
                        key={corr.id}
                        className="flex items-center justify-between bg-white dark:bg-[#161B22] border border-zinc-200 dark:border-zinc-800 rounded p-2 text-xs"
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 font-medium capitalize">
                            {corr.error_type || "Error"}
                          </span>
                          <span className="line-through text-red-600 dark:text-red-400 font-medium">"{corr.selected_text}"</span>
                          <span className="text-zinc-400 dark:text-zinc-500">➔</span>
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold bg-emerald-50 dark:bg-emerald-950/40 px-1 rounded">
                            "{corr.correction}"
                          </span>
                          {corr.comment && <span className="text-zinc-500 dark:text-zinc-400 italic">({corr.comment})</span>}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteCorrection(corr.id)}
                          className="text-zinc-400 hover:text-red-500 ml-2"
                          title="Delete correction"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
          );
        })()}

        {/* 1. Attached Images: Interactive High-Res Inline Preview & Gallery */}
        {allImages.length > 0 && (
          <div className="space-y-3 rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 bg-zinc-50/70 dark:bg-zinc-900/60 shadow-xs">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5">
                  📸 Notebook & Homework Photos ({allImages.length})
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-medium">
                  Inline Preview Active
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setLightboxIndex(activeImageIndex);
                    setLightboxOpen(true);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 dark:text-brand-400 hover:text-brand-700 bg-white dark:bg-zinc-800 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-zinc-700 shadow-2xs hover:shadow-xs transition"
                >
                  🔍 Open Fullscreen Lightbox
                </button>
              </div>
            </div>

            {/* Active High-Res Inline Preview Screen */}
            <div className="relative rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-800 bg-zinc-950/5 dark:bg-black/40 flex flex-col items-center justify-center min-h-[300px] max-h-[560px] p-2">
              <div
                className="relative max-h-[530px] w-full flex items-center justify-center cursor-zoom-in"
                onClick={() => {
                  setLightboxIndex(activeImageIndex);
                  setLightboxOpen(true);
                }}
                title="Click to view full screen"
              >
                <AuthenticatedImage
                  url={allImages[activeImageIndex]?.url || ""}
                  alt={allImages[activeImageIndex]?.original_name || `Page ${activeImageIndex + 1}`}
                  className="max-h-[510px] w-auto max-w-full object-contain rounded-lg shadow-sm"
                />
              </div>

              {/* Navigation overlays if multiple images */}
              {allImages.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveImageIndex((prev) => (prev > 0 ? prev - 1 : allImages.length - 1));
                    }}
                    className="absolute left-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/60 hover:bg-black/80 text-white backdrop-blur-xs transition shadow-md min-w-[36px] min-h-[36px] flex items-center justify-center text-lg font-bold"
                    title="Previous page"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveImageIndex((prev) => (prev < allImages.length - 1 ? prev + 1 : 0));
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/60 hover:bg-black/80 text-white backdrop-blur-xs transition shadow-md min-w-[36px] min-h-[36px] flex items-center justify-center text-lg font-bold"
                    title="Next page"
                  >
                    ›
                  </button>
                  <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full bg-black/70 text-white text-[11px] font-mono backdrop-blur-xs shadow">
                    {activeImageIndex + 1} / {allImages.length} • {allImages[activeImageIndex]?.original_name}
                  </div>
                </>
              )}
            </div>

            {/* Thumbnail selector gallery if multiple images */}
            {allImages.length > 1 && (
              <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-2 pt-1">
                {allImages.map((img, idx) => (
                  <button
                    type="button"
                    key={img.id || idx}
                    onClick={() => setActiveImageIndex(idx)}
                    className={`relative overflow-hidden rounded-lg aspect-square border-2 transition-all ${
                      idx === activeImageIndex
                        ? "border-brand-500 ring-2 ring-brand-500/30 scale-102 shadow-sm"
                        : "border-zinc-200 dark:border-zinc-800 opacity-70 hover:opacity-100"
                    }`}
                  >
                    <AuthenticatedImage
                      url={img.url}
                      alt={img.original_name || `Thumb ${idx + 1}`}
                      className="h-full w-full object-cover"
                    />
                    <div className="absolute bottom-0 inset-x-0 bg-black/60 text-white text-[9px] text-center font-mono py-0.5">
                      P.{idx + 1}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 2. PDF Document Inline Preview */}
        {isPdfFile && currentSub.file_url && (
          <div className="space-y-3 rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 bg-zinc-50/70 dark:bg-zinc-900/60 shadow-xs">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5">
                  📄 PDF Homework Document
                </span>
                <span className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
                  {currentSub.file_original_name || "document.pdf"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <FileDownloadButton
                  url={currentSub.file_url}
                  filename={currentSub.file_original_name}
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 dark:text-brand-400 hover:text-brand-700 bg-white dark:bg-zinc-800 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-zinc-700 shadow-2xs hover:shadow-xs transition"
                >
                  📥 Download PDF
                </FileDownloadButton>
                <a
                  href={getAuthenticatedImageUrl(currentSub.file_url)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 bg-white dark:bg-zinc-800 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-zinc-700 shadow-2xs hover:shadow-xs transition"
                >
                  ↗️ Open in Tab
                </a>
              </div>
            </div>

            {/* Embedded Inline PDF Viewer */}
            <div className="w-full h-[500px] rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-800 bg-white shadow-inner">
              <iframe
                src={getAuthenticatedImageUrl(currentSub.file_url)}
                className="w-full h-full border-0"
                title={currentSub.file_original_name || "PDF Document"}
              />
            </div>
          </div>
        )}

        {/* 3. Speaking / Audio Submission Player */}
        {isAudioFile && currentSub.file_url && (
          <div className="space-y-3 rounded-xl border border-[#E5DEC9] p-4 bg-[#F7F4EE] shadow-xs">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[#1F242B] flex items-center gap-1.5">
                  🎙️ Student Voice &amp; Speaking Recording
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC] font-medium">
                  HQ Audio Ready
                </span>
              </div>
              <FileDownloadButton
                url={currentSub.file_url}
                filename={currentSub.file_original_name || "voice_recording.webm"}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#BF6326] hover:bg-[#FDF1E8] bg-[#FFFFFF] px-2.5 py-1 rounded-lg border border-[#E5DEC9] shadow-2xs hover:shadow-xs transition"
              >
                📥 Download Audio ({currentSub.file_original_name || "recording"})
              </FileDownloadButton>
            </div>

            {/* Audio Player */}
            <div className="p-3 bg-[#FFFFFF] rounded-xl border border-[#E5DEC9] shadow-xs">
              <AuthenticatedAudio url={currentSub.file_url} className="w-full" />
            </div>

            {/* Audio Transcript if present */}
            {currentSub.audio_transcript && (
              <div className="p-3 bg-[#FFFFFF] rounded-xl border border-[#E5DEC9] text-xs text-[#1F242B] space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#5A626A] text-[11px] uppercase tracking-wide">
                    Speech-to-Text Transcription:
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(currentSub.audio_transcript || "").then(() => toast.success("Transcript copied!")).catch(() => {});
                    }}
                    className="text-[10px] text-[#D97736] hover:underline"
                  >
                    Copy Text
                  </button>
                </div>
                <p className="leading-relaxed whitespace-pre-wrap italic text-zinc-700 dark:text-zinc-300">
                  "{currentSub.audio_transcript}"
                </p>
              </div>
            )}
          </div>
        )}

        {/* 4. Other Document Attachment (Word, Excel, etc.) */}
        {isOtherDoc && currentSub.file_url && (
          <div className="space-y-2 rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 bg-zinc-50/50 dark:bg-zinc-900/50">
            <p className="text-xs font-semibold uppercase text-zinc-700 dark:text-zinc-300 tracking-wider">
              📎 Attached Homework Document
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-zinc-800 p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700">
              <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200 truncate">
                {currentSub.file_original_name || "Attached Homework File"}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setInAppViewerFile({
                      url: currentSub.file_url!,
                      name: currentSub.file_original_name || "Attached Homework File",
                    })
                  }
                  className="min-h-[34px] px-3 rounded-lg bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold transition"
                >
                  View in App
                </button>
                <FileDownloadButton
                  url={currentSub.file_url}
                  filename={currentSub.file_original_name}
                  className="btn-secondary text-xs py-1 px-3"
                >
                  Download
                </FileDownloadButton>
              </div>
            </div>
          </div>
        )}

        {/* General Comments */}
        <div className="space-y-3 rounded-lg border border-zinc-200 dark:border-zinc-800 p-4 bg-zinc-50/50 dark:bg-zinc-900/50">
          <p className="text-xs font-semibold uppercase text-zinc-700 dark:text-zinc-300 tracking-wider">
            Teacher Comments
          </p>
          {comments.length > 0 && (
            <div className="space-y-2">
              {comments.map((comm) => (
                <div
                  key={comm.id}
                  className="flex items-start justify-between bg-white dark:bg-[#161B22] border border-zinc-200 dark:border-zinc-800 rounded p-2.5 text-xs text-zinc-800 dark:text-zinc-200"
                >
                  <div>
                    <p className="whitespace-pre-wrap">{comm.comment}</p>
                    <p className="text-[10px] text-zinc-400 dark:text-zinc-500 mt-1">
                      {format(new Date(comm.created_at), "MMM d, HH:mm")}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteComment(comm.id)}
                    className="text-zinc-400 hover:text-red-500 text-xs ml-2"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
          <form onSubmit={handleAddComment} className="flex gap-2">
            <input
              type="text"
              className="input text-xs flex-1"
              placeholder="Write a comment or note for the student..."
              value={newComment}
              onChange={(e) => setNewComment(e.target.value)}
            />
            <button
              type="submit"
              disabled={isAddingComment || !newComment.trim()}
              className="btn-secondary text-xs px-3 py-1.5"
            >
              {isAddingComment ? "Posting..." : "Post Comment"}
            </button>
          </form>
        </div>

        {/* Grading score, custom stars & feedback */}
        <div className="space-y-4 rounded-lg border border-zinc-200 dark:border-zinc-800 p-4 bg-zinc-50/50 dark:bg-zinc-900/50">
          <p className="text-xs font-semibold uppercase text-zinc-700 dark:text-zinc-300 tracking-wider">
            Grading & Star Rewards
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Score (0–10)</label>
                <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 font-mono">{score}/10</span>
              </div>
              <input
                type="number"
                min={0}
                max={10}
                className="input font-mono font-bold"
                value={score}
                onChange={(e) => setScore(Number(e.target.value))}
              />
              {/* One-click Score Pills */}
              <div className="flex flex-wrap gap-1 mt-2">
                {[
                  { val: 10, label: "10 ★ Excellent" },
                  { val: 9, label: "9 ★ Very Good" },
                  { val: 8, label: "8 ★ Good" },
                  { val: 7, label: "7 ★ Satisfactory" },
                  { val: 6, label: "6 ★ Passing" },
                ].map((p) => (
                  <button
                    key={p.val}
                    type="button"
                    onClick={() => setScore(p.val)}
                    className={`text-[11px] px-2 py-0.5 rounded-md border transition ${
                      score === p.val
                        ? "bg-emerald-600 text-white border-emerald-700 font-bold shadow-xs"
                        : "bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-zinc-300"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Stars Awarded (0–100 ⭐)</label>
                <span className="text-xs font-bold text-amber-500 font-mono">+{stars} ⭐</span>
              </div>
              <div className="flex flex-col gap-2">
                <div className="flex gap-1.5 items-center">
                  <button
                    type="button"
                    onClick={() => setStars((s) => Math.max(0, s - 1))}
                    className="h-9 w-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 font-bold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-700 flex items-center justify-center transition"
                    title="Decrease 1 star"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    className="input text-center font-semibold font-mono"
                    value={stars}
                    onChange={(e) => {
                      const val = Math.min(100, Math.max(0, parseInt(e.target.value || "0", 10)));
                      setStars(val);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setStars((s) => Math.min(100, s + 1))}
                    className="h-9 w-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 font-bold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-700 flex items-center justify-center transition"
                    title="Increase 1 star"
                  >
                    +
                  </button>
                </div>
                {/* Preset Chips */}
                <div className="flex flex-wrap gap-1">
                  {[5, 10, 15, 20, 25].map((starPreset) => (
                    <button
                      key={starPreset}
                      type="button"
                      onClick={() => setStars(starPreset)}
                      className={`text-xs px-2.5 py-1 rounded-md border transition ${
                        stars === starPreset
                          ? "bg-amber-500 text-white border-amber-600 font-bold shadow-xs"
                          : "bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-700"
                      }`}
                    >
                      +{starPreset}★
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Teacher Feedback & Recommendations
              </label>
              <span className="text-[10px] text-zinc-400">Select from templates</span>
            </div>

            {/* Quick Feedback Presets */}
            <div className="flex flex-wrap gap-1.5 mb-2">
              {[
                "🌟 Excellent fluency, natural intonation, and confident delivery!",
                "👍 Good effort! Pay closer attention to past tense verb endings.",
                "🎯 Rich vocabulary used appropriately. Work on sentence transitions.",
                "💡 Ideas are well structured! Support your arguments with additional examples.",
              ].map((template, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setFeedback((prev) => prev ? `${prev} ${template}` : template)}
                  className="text-[11px] text-left px-2 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 hover:bg-brand-50 dark:hover:bg-brand-950/40 text-zinc-700 dark:text-zinc-300 hover:text-brand-700 dark:hover:text-brand-300 border border-zinc-200 dark:border-zinc-700 transition"
                >
                  {template}
                </button>
              ))}
            </div>

            <textarea
              rows={3}
              className="input text-sm resize-none"
              placeholder="Constructive feedback, encouragement, and areas to improve..."
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          </div>
        </div>


        <div className="flex justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <button className="btn-secondary" onClick={onClose}>
            Close
          </button>
          <button className="btn-primary" disabled={isSaving} onClick={handleSave}>
            {isSaving ? "Saving..." : "Save Grade"}
          </button>
        </div>
      </div>

      <ImageLightbox
        isOpen={lightboxOpen}
        images={allImages.map((img, idx) => ({
          url: img.url,
          name: img.original_name || `Scan ${idx + 1}`,
        }))}
        initialIndex={lightboxIndex}
        onClose={() => setLightboxOpen(false)}
      />

      <InAppFileViewerModal
        isOpen={Boolean(inAppViewerFile)}
        url={inAppViewerFile?.url || null}
        fileName={inAppViewerFile?.name}
        onClose={() => setInAppViewerFile(null)}
      />
    </Modal>
  );
}
