import { FormEvent, useEffect, useState, useMemo } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ExternalLink,
  Loader2,
  X,
  Star,
  FileText,
  CheckCircle2,
  XCircle,
  AlertCircle,
  ArrowRightLeft,
  Key,
  Trash2,
  Users,
  LayoutGrid,
  BarChart3,
  Image as ImageIcon,
} from "lucide-react";
import toast from "react-hot-toast";
import StudentDetailModal from "@/components/StudentDetailModal";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { UserAvatar } from "@/components/common/UserAvatar";
import { StudentProgressMatrix } from "@/components/StudentProgressMatrix";
import {
  EmptyState,
  LoadingRows,
  Modal,
  useConfirm,
  AuthenticatedAudio,
  AuthenticatedImage,
  FileDownloadButton,
  ImageLightbox,
} from "@/components/ui";
import {
  deleteGroup,
  getGroupDetail,
  updateGroup,
  startGroupCycle,
  publishGroupCycle,
  gradeSubmission,
  listSubmissions,
  getSubmission,
  listGroups,
  listAssignments,
  updateStudentPlacement,
  resetStudentPassword,
  deleteStudent,
  listCurriculumTemplates,
} from "@/services/lmsService";
import {
  Group,
  GroupDetailOut,
  CurriculumTemplate,
  GroupStudentDetail,
  GroupAssignmentHeader,
  AssignmentItemOverview,
  AssignmentOut,
  SubmissionOut,
} from "@/types";

const LEVELS = [
  "beginner",
  "elementary",
  "pre_intermediate",
  "intermediate",
  "upper_intermediate",
  "advanced",
];

export default function GroupDetailPage() {
  const { groupId } = useParams<{ groupId: string }>();
  const navigate = useNavigate();

  const [groupDetail, setGroupDetail] = useState<GroupDetailOut | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [isInspectOpen, setIsInspectOpen] = useState(false);
  const [placementStudent, setPlacementStudent] = useState<GroupStudentDetail | null>(null);
  const [resettingStudent, setResettingStudent] = useState<GroupStudentDetail | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [isPublishBatchOpen, setIsPublishBatchOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"table" | "cards" | "matrix">(() => {
    if (typeof window !== "undefined" && window.innerWidth < 640) {
      return "cards";
    }
    return "table";
  });
  const [activeGradingCell, setActiveGradingCell] = useState<{
    student: GroupStudentDetail;
    assignment: GroupAssignmentHeader;
    item?: AssignmentItemOverview;
  } | null>(null);

  const { confirm, ConfirmDialog } = useConfirm();

  function handleInspectStudent(id: string) {
    setSelectedStudentId(id);
    setIsInspectOpen(true);
  }

  function handleCloseInspect() {
    setIsInspectOpen(false);
    setSelectedStudentId(null);
  }

  function loadDetails() {
    if (!groupId) return;
    setIsLoading(true);
    getGroupDetail(groupId)
      .then(setGroupDetail)
      .catch((err) => {
        toast.error(err?.response?.data?.detail ?? "Failed to load group details");
      })
      .finally(() => setIsLoading(false));
  }

  useEffect(() => {
    loadDetails();
    listGroups().then(setGroups).catch(() => {});
  }, [groupId]);

  // Deduplicate students per cohort: prioritize active student with more stars/submissions, eliminate ghost stubs
  // MUST be called before any early returns to strictly comply with React Rules of Hooks!
  const dedupedStudents = useMemo(() => {
    if (!groupDetail?.students || !Array.isArray(groupDetail.students)) return [];
    const map = new Map<string, GroupStudentDetail>();
    for (const s of groupDetail.students) {
      if (!s) continue;
      const normName = (s.full_name || (s as any).name || (s as any).user?.full_name || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
      const normUser = (s.username || (s as any).user?.username || "").trim().toLowerCase();
      const key = normName || normUser || s.student_id || (s as any).id;
      if (!key) continue;

      const stars = Number(s.total_stars ?? (s as any).stars ?? 0);
      const assignmentsList = Array.isArray(s.assignments) ? s.assignments : [];
      const completed = Number(
        s.completed_assignments_count ??
        (s as any).completed_tasks ??
        assignmentsList.filter((a) => a && a.completion_percentage >= 100).length ??
        0
      );
      const hasSub = completed > 0 || Boolean(assignmentsList.some((a) => a && a.has_submission));
      const score = stars * 10 + completed * 5 + (hasSub ? 20 : 0);

      if (!map.has(key)) {
        map.set(key, s);
      } else {
        const existing = map.get(key)!;
        const existingStars = Number(existing.total_stars ?? (existing as any).stars ?? 0);
        const existingAssignments = Array.isArray(existing.assignments) ? existing.assignments : [];
        const existingCompleted = Number(
          existing.completed_assignments_count ??
          (existing as any).completed_tasks ??
          existingAssignments.filter((a) => a && a.completion_percentage >= 100).length ??
          0
        );
        const existingHasSub =
          existingCompleted > 0 || Boolean(existingAssignments.some((a) => a && a.has_submission));
        const existingScore = existingStars * 10 + existingCompleted * 5 + (existingHasSub ? 20 : 0);

        if (score > existingScore) {
          map.set(key, s);
        }
      }
    }

    return Array.from(map.values());
  }, [groupDetail?.students]);

  // Calculate unified active cohort assignments to ensure consistent task denominators across all students
  const activeCohortAssignments = useMemo(() => {
    if (!groupDetail?.assignments || !Array.isArray(groupDetail.assignments)) return [];
    return groupDetail.assignments.filter(
      (a) => a && (a.status === "published" || !((a as any).is_archived))
    );
  }, [groupDetail?.assignments]);

  const activeTaskIds = useMemo(() => new Set(activeCohortAssignments.map((a) => a.id)), [activeCohortAssignments]);
  const unifiedTotalActiveTasks = activeCohortAssignments.length > 0 ? activeCohortAssignments.length : (groupDetail?.assignments?.length ?? 0);

  // Calculate Group Average Progress using dedupedStudents with full null safety
  const totalStudents = dedupedStudents.length;
  const totalAssignments = groupDetail?.assignments?.length ?? 0;
  const avgProgress =
    totalStudents > 0
      ? Math.round(
          dedupedStudents.reduce((sum, s) => sum + (Number(s?.overall_completion_percentage) || 0), 0) / totalStudents
        )
      : 0;

  const totalGroupStars = dedupedStudents.reduce((sum, s) => sum + (Number(s?.total_stars) || 0), 0);
  const totalGroupLightning = dedupedStudents.reduce((sum, s) => sum + (Number(s?.total_lightning) || 0), 0);

  function handleDelete() {
    if (!groupDetail) return;
    confirm(`Permanently delete group "${groupDetail.name}"? This action cannot be undone.`, async () => {
      try {
        await deleteGroup(groupDetail.id);
        toast.success("Group deleted");
        navigate("/teacher/groups");
      } catch (err: any) {
        toast.error(err?.response?.data?.detail ?? "Failed to delete group");
      }
    });
  }

  function handleRemoveStudent(student: GroupStudentDetail) {
    if (!student) return;
    confirm(
      `Remove "${student.full_name}" from cohort "${groupDetail?.name}"? Their account, earned stars (⭐️ ${student.total_stars ?? 0}), and past submissions will remain 100% preserved.`,
      async () => {
        try {
          await updateStudentPlacement(student.student_id, null);
          toast.success(`Removed ${student.full_name} from group`);
          loadDetails();
        } catch (err: any) {
          toast.error(err?.response?.data?.detail ?? "Failed to remove student");
        }
      }
    );
  }

  function handleDeleteStudent(student: GroupStudentDetail) {
    if (!student) return;
    confirm(
      `Are you sure you want to permanently delete student "${student.full_name}"? All account records, homework submissions, and grades will be permanently purged.`,
      async () => {
        const targetId = student.student_id;
        const targetUserId = student.user_id;

        // Optimistic purge from current group detail view
        setGroupDetail((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            students: prev.students.filter(
              (s) => s.student_id !== targetId && (targetUserId ? s.user_id !== targetUserId : true)
            ),
          };
        });

        try {
          await deleteStudent(targetId);
          toast.success("Student deleted successfully");
          loadDetails();
        } catch (err: any) {
          if (err?.response?.status === 404) {
            toast.success("Student deleted successfully");
            loadDetails();
          } else {
            toast.error(err?.response?.data?.detail ?? "Failed to delete student");
            loadDetails();
          }
        }
      }
    );
  }

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Link to="/teacher/groups" className="text-sm font-medium text-brand-600 hover:underline">
            ← Back to Groups
          </Link>
        </div>
        <LoadingRows rows={6} />
      </div>
    );
  }

  if (!groupDetail) {
    return (
      <div className="space-y-6">
        <Link to="/teacher/groups" className="text-sm font-medium text-brand-600 hover:underline">
          ← Back to Groups
        </Link>
        <EmptyState
          title="Group not found"
          description="The requested group does not exist or you do not have permission to view it."
        />
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={() => navigate("/teacher/groups")}
            className="btn-primary text-sm px-4 py-2"
          >
            Return to Groups
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top breadcrumb & navigation */}
      <div className="flex items-center justify-between">
        <Link
          to="/teacher/groups"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-600 hover:text-brand-700 hover:underline"
        >
          <span>←</span>
          <span>Back to Groups</span>
        </Link>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setEditModalOpen(true)}
            className="btn-secondary text-xs px-3 py-1.5"
          >
            Edit Group
          </button>
          <button
            onClick={handleDelete}
            className="text-xs px-3 py-1.5 text-red-600 hover:text-red-700 hover:bg-red-50 rounded-lg border border-red-200 transition"
          >
            Delete Group
          </button>
        </div>
      </div>

      {/* Group Header Banner */}
      <div className="rounded-2xl border border-[#EAE9E5] dark:border-indigo-900/40 bg-white dark:bg-[#161B22] p-6 shadow-sm dark:shadow-[0_0_0_1px_rgba(99,102,241,0.08),0_8px_32px_rgba(0,0,0,0.5)]">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-black text-zinc-900 dark:text-white">{groupDetail.name}</h1>
              <span className="text-xs font-bold uppercase tracking-wider px-3 py-1 rounded-full bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                {groupDetail.english_level.replace("_", " ")}
              </span>
              {!groupDetail.is_active && (
                <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300">
                  Archived
                </span>
              )}
            </div>
            {groupDetail.schedule && (
              <p className="mt-1.5 text-sm font-medium text-zinc-600 dark:text-zinc-400 flex items-center gap-1.5">
                <span>🗓️</span>
                <span>{groupDetail.schedule}</span>
              </p>
            )}
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
              <span>⏰</span>
              <span>Default homework due time: <strong className="text-zinc-700 dark:text-zinc-300">{groupDetail.default_homework_time || "20:00"}</strong></span>
            </p>
            {groupDetail.start_date && (
              <p className="mt-1 text-xs text-[#D97736] dark:text-indigo-400 flex items-center gap-1.5 font-semibold">
                <span>🗓️</span>
                <span>Cohort Start Date: <strong className="font-mono">{new Date(groupDetail.start_date).toLocaleDateString()}</strong></span>
                {groupDetail.curriculum_template_title && (
                  <span className="ml-2 px-2 py-0.5 rounded-full bg-[#FDF1E8] dark:bg-indigo-950/60 border border-[#E5DEC9] dark:border-indigo-800 text-[11px]">
                    📚 {groupDetail.curriculum_template_title}
                  </span>
                )}
              </p>
            )}
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-md bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                Cycle {groupDetail.current_cycle || 1} Active
              </span>
              <button
                type="button"
                onClick={() => setIsPublishBatchOpen(true)}
                className="btn-sm min-h-[38px] bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold px-3.5 py-1.5 rounded-lg shadow-xs transition flex items-center gap-1.5"
                title="Publish homework batch for this cohort, archive past tasks, and start clean cycle"
              >
                <span>Publish Homework Batch (Start Cycle)</span>
              </button>
            </div>
          </div>

          {/* Group Progress Summary Pills: Current Cycle & Historical */}
          <div className="flex flex-col gap-2.5 min-w-[260px]">
            {/* Current Cycle Progress */}
            <div className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-3">
              <div className="flex items-center justify-between text-xs font-semibold text-[#1F242B] mb-1">
                <span>Cycle {groupDetail.current_cycle || 1} Progress</span>
                <span className="text-xs font-bold text-[#3F7A5E]">
                  {groupDetail.cycle_completion_percentage ?? avgProgress}%
                </span>
              </div>
              <div className="h-2 w-full bg-[#EFEAE0] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#3F7A5E] rounded-full transition-all duration-500"
                  style={{ width: `${Math.min(100, Math.max(0, groupDetail.cycle_completion_percentage ?? avgProgress))}%` }}
                />
              </div>
            </div>

            {/* Historical Overall Progress */}
            <div className="rounded-xl border border-[#EAE9E5] dark:border-[#30363D] bg-zinc-50/80 dark:bg-zinc-900/80 p-3">
              <div className="flex items-center justify-between text-xs font-semibold text-zinc-600 dark:text-zinc-400 mb-1">
                <span>All-Time Historical Progress</span>
                <span
                  className={`text-xs font-bold ${
                    avgProgress >= 80
                      ? "text-emerald-600 dark:text-emerald-400"
                      : avgProgress >= 50
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-zinc-700 dark:text-zinc-300"
                  }`}
                >
                  {avgProgress}%
                </span>
              </div>
              <div className="h-2 w-full bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-500 rounded-full ${
                    avgProgress >= 80 ? "bg-emerald-500" : avgProgress >= 50 ? "bg-amber-500" : "bg-zinc-500"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, avgProgress))}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Group Stats Row */}
        <div className="mt-6 grid grid-cols-2 sm:grid-cols-4 gap-3 pt-5 border-t border-zinc-100 dark:border-zinc-800">
          <div className="text-center p-2.5 rounded-lg bg-zinc-50/80 dark:bg-zinc-900/80 border border-zinc-200/60 dark:border-zinc-800">
            <span className="text-xs text-zinc-500 dark:text-zinc-400 font-medium block">Total Students</span>
            <span className="text-xl font-bold font-mono tabular-nums text-zinc-900 dark:text-white mt-0.5 block">👥 {totalStudents}</span>
          </div>
          <div className="text-center p-2.5 rounded-lg bg-zinc-50/80 dark:bg-zinc-900/80 border border-zinc-200/60 dark:border-zinc-800">
            <span className="text-xs text-zinc-500 dark:text-zinc-400 font-medium block">Published Tasks</span>
            <span className="text-xl font-bold font-mono tabular-nums text-zinc-900 dark:text-white mt-0.5 block">📝 {totalAssignments}</span>
          </div>
          <div className="text-center p-2.5 rounded-lg bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/60 dark:border-amber-900/40">
            <span className="text-xs text-amber-700 dark:text-amber-400 font-medium block">Group Stars</span>
            <span className="text-xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-300 mt-0.5 block">⭐ {totalGroupStars}</span>
          </div>
          <div className="text-center p-2.5 rounded-lg bg-yellow-50/60 dark:bg-yellow-950/30 border border-yellow-200/60 dark:border-yellow-900/40">
            <span className="text-xs text-yellow-700 dark:text-yellow-400 font-medium block">Group Lightning</span>
            <span className="text-xl font-bold font-mono tabular-nums text-yellow-600 dark:text-yellow-300 mt-0.5 block">⚡ {totalGroupLightning}</span>
          </div>
        </div>
      </div>

      {/* Tabs / Switch between Student Cards & Assignment Matrix */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800 pb-3">
        <div>
          <h2 className="text-lg font-bold text-zinc-900 dark:text-white">Enrolled Students ({totalStudents})</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Click any student to view their complete profile, grades, and submissions
          </p>
        </div>

        <div className="flex items-center gap-1.5 p-1 bg-zinc-100 dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 text-xs font-semibold overflow-x-auto max-w-full">
          <button
            onClick={() => setActiveTab("table")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg whitespace-nowrap transition ${
              activeTab === "table"
                ? "bg-white dark:bg-[#161B22] text-zinc-900 dark:text-white shadow-xs"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Directory + Wordlist</span>
          </button>
          <button
            onClick={() => setActiveTab("cards")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg whitespace-nowrap transition ${
              activeTab === "cards"
                ? "bg-white dark:bg-[#161B22] text-zinc-900 dark:text-white shadow-xs"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            <LayoutGrid className="w-4 h-4" />
            <span>Student Cards</span>
          </button>
          <button
            onClick={() => setActiveTab("matrix")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg whitespace-nowrap transition ${
              activeTab === "matrix"
                ? "bg-white dark:bg-[#161B22] text-zinc-900 dark:text-white shadow-xs"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            <span>Assignment Matrix</span>
          </button>
        </div>
      </div>

      {totalStudents === 0 ? (
        <EmptyState
          title="No students in this group yet"
          description="Students can select this group during registration, or you can assign students from the Students page."
        />
      ) : activeTab === "table" ? (
        /* ================= 1. CLEAN DIRECTORY TABLE (DEFAULT) ================= */
        <div className="card w-full overflow-x-auto p-0 border border-[#EAE9E5] dark:border-[#30363D] scrollbar-thin">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-zinc-200 dark:border-zinc-800 text-left text-zinc-500 dark:text-zinc-400 bg-zinc-50/50 dark:bg-zinc-900/50 text-xs">
                <th className="py-3 px-4 font-semibold">Student</th>
                <th className="py-3 px-4 font-semibold">Homework Progress</th>
                <th className="py-3 px-4 font-semibold text-center">Wordlist</th>
                <th className="py-3 px-4 font-semibold text-center">Stars & Lightning</th>
                <th className="py-3 px-4 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
              {dedupedStudents.map((student) => {
                if (!student) return null;
                const studentAssignments = Array.isArray(student.assignments) ? student.assignments : [];
                const activeCompleted = studentAssignments.filter(
                  (a) =>
                    a &&
                    (activeTaskIds.size === 0 || activeTaskIds.has(a.assignment_id || (a as any).id)) &&
                    (a.completion_percentage >= 100 || (a as any).has_submission)
                ).length;
                const completedCount =
                  student.completed_assignments_count ??
                  student.completed_cycle_count ??
                  activeCompleted;
                const totalCount =
                  unifiedTotalActiveTasks > 0
                    ? unifiedTotalActiveTasks
                    : (student.total_assignments_count ?? (groupDetail?.assignments?.length ?? 0));
                const pct =
                  totalCount > 0
                    ? Math.round((completedCount / totalCount) * 100)
                    : (Number(student.overall_completion_percentage) || 0);

                return (
                  <tr
                    key={student.student_id}
                    onClick={() => handleInspectStudent(student.student_id)}
                    className="hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40 transition-colors cursor-pointer group"
                    title="Click to inspect student progress & submissions"
                  >
                    {/* Student Column */}
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-3">
                        <UserAvatar
                          src={student.avatar_url}
                          name={student.full_name}
                          size="sm"
                          className="w-9 h-9 rounded-full object-cover aspect-square shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-zinc-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors truncate max-w-[140px] sm:max-w-none">
                            {student.active_nameplate_sticker && (
                              <span title={student.active_nameplate_label || "Active 7-Day Nameplate Sticker"} className="mr-1">
                                {student.active_nameplate_sticker}
                              </span>
                            )}
                            {student.full_name}
                          </div>
                          <div className="text-xs font-mono text-zinc-500 dark:text-zinc-400 truncate max-w-[130px] sm:max-w-none">
                            @{student.username}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Homework Progress Column */}
                    <td className="py-3.5 px-4">
                      <div className="w-44 space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-mono">
                          <span className="text-zinc-700 dark:text-zinc-300 font-medium">
                            {completedCount}/{totalCount} Tasks
                          </span>
                          <span className={`font-semibold ${pct >= 80 ? "text-emerald-600 dark:text-emerald-400" : pct >= 40 ? "text-[#D97736] dark:text-indigo-400" : "text-amber-600 dark:text-amber-400"}`}>
                            {pct}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-zinc-200 dark:bg-zinc-700 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              pct >= 80
                                ? "bg-emerald-500"
                                : pct >= 40
                                ? "bg-[#D97736]"
                                : "bg-amber-500"
                            }`}
                            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                          />
                        </div>
                        {student.overdue_assignments_count && student.overdue_assignments_count > 0 ? (
                          <div className="text-[10px] text-rose-600 dark:text-rose-400 font-medium">
                            🔴 {student.overdue_assignments_count} overdue
                          </div>
                        ) : null}
                      </div>
                    </td>

                    {/* Wordlist Status Column */}
                    <td className="py-3.5 px-4 text-center">
                      {(() => {
                        const wlSubmitted = Boolean(student.wordlist_submitted);
                        const wlTotal = student.wordlist_total_sets ?? 0;
                        const wlDoneCount = student.wordlist_completed_sets ?? 0;
                        const wlTitle = student.wordlist_latest_title;
                        const wlScore = student.wordlist_best_score;

                        const tooltip = wlTotal > 0
                          ? wlSubmitted
                            ? `Submitted "${wlTitle || "Latest Wordlist"}"${wlScore != null ? ` (${wlScore}%)` : ""} · ${wlDoneCount}/${wlTotal} sets completed`
                            : `Not submitted for "${wlTitle || "Latest Wordlist"}" (${wlDoneCount}/${wlTotal} sets completed)`
                          : wlSubmitted
                          ? "Wordlist submitted"
                          : "No wordlist submitted";

                        if (wlSubmitted) {
                          return (
                            <span
                              title={tooltip}
                              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-400 font-bold text-[11px]"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              <span>True</span>
                              {wlScore != null && (
                                <span className="font-mono text-[10px] opacity-80">({wlScore}%)</span>
                              )}
                            </span>
                          );
                        }
                        return (
                          <span
                            title={tooltip}
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-600 dark:text-rose-400 font-bold text-[11px]"
                          >
                            <XCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>False</span>
                          </span>
                        );
                      })()}
                    </td>

                    {/* Stars & Lightning Column */}
                    <td className="py-3.5 px-4 text-center">
                      <div className="inline-flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 font-bold font-mono text-xs tabular-nums">
                          <span>⭐️</span>
                          <span>{student.total_stars ?? 0}</span>
                        </span>
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-yellow-50 dark:bg-yellow-950/40 text-yellow-700 dark:text-yellow-300 border border-yellow-200 dark:border-yellow-800/60 font-bold font-mono text-xs tabular-nums">
                          <span>⚡️</span>
                          <span>{student.total_lightning ?? 0}</span>
                        </span>
                      </div>
                    </td>

                    {/* Actions Column */}
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => handleInspectStudent(student.student_id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg text-zinc-700 dark:text-zinc-300 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 border border-zinc-200 dark:border-zinc-700 transition"
                          title="Inspect Student Progress & History"
                        >
                          <span>Inspect</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPlacementStudent(student)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg text-[#BF6326] dark:text-indigo-300 bg-[#FDF1E8] dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-[#E5DEC9] dark:border-indigo-800/60 transition"
                          title="Migrate Student to Another Cohort"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5" />
                          <span>Placement</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setResettingStudent(student)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg text-zinc-700 dark:text-zinc-300 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 border border-zinc-200 dark:border-zinc-700 transition"
                          title="Reset Password"
                        >
                          <Key className="w-3.5 h-3.5" />
                          <span>Password</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveStudent(student)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800/60 transition"
                          title="Remove Student from this Cohort"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : activeTab === "cards" ? (
        /* ================= 2. STUDENTS LIST / CARDS VIEW ================= */
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {dedupedStudents.map((student) => {
            if (!student) return null;
            const studentAssignments = Array.isArray(student.assignments) ? student.assignments : [];
            const activeCompleted = studentAssignments.filter(
              (a) =>
                a &&
                (activeTaskIds.size === 0 || activeTaskIds.has(a.assignment_id || (a as any).id)) &&
                (a.completion_percentage >= 100 || (a as any).has_submission)
            ).length;
            const completedCount =
              student.completed_assignments_count ??
              student.completed_cycle_count ??
              activeCompleted;
            const totalCount =
              unifiedTotalActiveTasks > 0
                ? unifiedTotalActiveTasks
                : (student.total_assignments_count ?? (groupDetail?.assignments?.length ?? 0));

            const isAllCompleted = totalCount > 0 && completedCount >= totalCount;
            const pct =
              totalCount > 0
                ? Math.round((completedCount / totalCount) * 100)
                : (Number(student.overall_completion_percentage) || 0);

            return (
              <div
                key={student.student_id}
                onClick={() => handleInspectStudent(student.student_id)}
                className="card cursor-pointer transition-all hover:shadow-md hover:border-brand-300 relative overflow-hidden group"
              >
                {/* Status indicator badge in top-right */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <UserAvatar
                      src={student.avatar_url}
                      name={student.full_name}
                      size="md"
                      className="w-12 h-12 rounded-full object-cover aspect-square shrink-0"
                    />
                    <div className="min-w-0">
                      <h3 className="font-bold text-zinc-900 dark:text-white text-sm group-hover:text-brand-600 dark:group-hover:text-brand-400 transition truncate">
                        {student.active_nameplate_sticker && (
                          <span title={student.active_nameplate_label || "Active 7-Day Nameplate Sticker"} className="mr-1">
                            {student.active_nameplate_sticker}
                          </span>
                        )}
                        {student.full_name}
                      </h3>
                      <p className="text-xs text-zinc-400 dark:text-zinc-500 font-mono truncate">@{student.username}</p>
                      {student.telegram_username && (
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                          {student.telegram_username.startsWith("@")
                            ? student.telegram_username
                            : `@${student.telegram_username}`}
                        </p>
                      )}
                    </div>
                  </div>

                  <span
                    className={`inline-flex items-center justify-center h-6 w-6 rounded-full text-xs font-bold shrink-0 ${
                      isAllCompleted
                        ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800"
                        : "bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 border border-zinc-200 dark:border-zinc-700"
                    }`}
                    title={isAllCompleted ? "Completed required work" : "Incomplete homework"}
                  >
                    {isAllCompleted ? "✓" : "…"}
                  </span>
                </div>

                {/* Wordlist Completion Quick Badge */}
                {(() => {
                  const wlSubmitted = Boolean(student.wordlist_submitted);
                  const wlTitle = student.wordlist_latest_title;
                  const wlScore = student.wordlist_best_score;

                  return (
                    <div className="mt-3 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200/60 dark:border-zinc-700/60 text-xs">
                      <span className="text-zinc-600 dark:text-zinc-400 font-medium flex items-center gap-1.5 min-w-0 truncate">
                        <span>📖</span>
                        <span className="truncate">{wlTitle ? `Wordlist (${wlTitle})` : "Wordlist Status"}</span>
                      </span>
                      {wlSubmitted ? (
                        <span className="inline-flex items-center gap-1 font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded text-[11px] shrink-0">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>True{wlScore != null ? ` (${wlScore}%)` : ""}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-bold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 px-2 py-0.5 rounded text-[11px] shrink-0">
                          <XCircle className="w-3.5 h-3.5" />
                          <span>False</span>
                        </span>
                      )}
                    </div>
                  );
                })()}

                {/* Progress bar and metrics: Cycle vs Total */}
                <div className="mt-4 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="text-zinc-600 dark:text-zinc-400">
                      Cycle {groupDetail.current_cycle || 1}: <strong className="text-[#BF6326] dark:text-indigo-400">{completedCount}/{totalCount}</strong>
                    </span>
                    <span className="text-[#BF6326] dark:text-indigo-400 font-bold">
                      {pct}%
                    </span>
                  </div>
                  <div className="h-2 w-full bg-[#FDF1E8] dark:bg-indigo-950/40 rounded-full overflow-hidden border border-[#E5DEC9]/50 dark:border-indigo-800/40">
                    <div
                      className="h-full rounded-full bg-[#D97736] dark:bg-[#D97736] transition-all duration-300"
                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 pt-0.5">
                    <span>Active Tasks: {completedCount}/{totalCount} ({pct}%)</span>
                    {(student.overdue_assignments_count ?? 0) > 0 ? (
                      <span className="text-rose-600 dark:text-rose-400 font-semibold bg-rose-50 dark:bg-rose-950/40 px-1.5 py-0.5 rounded">
                        🔴 {student.overdue_assignments_count} Overdue
                      </span>
                    ) : (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">No overdue</span>
                    )}
                  </div>
                </div>

                {/* Stars, Lightning & Actions */}
                <div className="mt-3.5 flex items-center justify-between border-t border-zinc-100 dark:border-zinc-800 pt-3 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-amber-500 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded border border-amber-200/60 dark:border-amber-800/60">
                      ⭐ {student.total_stars}
                    </span>
                    <span className="font-bold text-yellow-600 dark:text-yellow-400 bg-yellow-50 dark:bg-yellow-950/40 px-2 py-0.5 rounded border border-yellow-200/60 dark:border-yellow-800/60">
                      ⚡ {student.total_lightning}
                    </span>
                  </div>
                  <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => setPlacementStudent(student)}
                      className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[#D97736] hover:bg-[#FDF1E8] dark:hover:bg-indigo-950/40 transition"
                      title="Migrate Cohort"
                      aria-label="Migrate Cohort"
                    >
                      <ArrowRightLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setResettingStudent(student)}
                      className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition"
                      title="Reset Password"
                      aria-label="Reset Password"
                    >
                      <Key className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveStudent(student)}
                      className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                      title="Remove from Cohort"
                      aria-label="Remove from Cohort"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* ================= 3. GROUP ASSIGNMENT MATRIX VIEW ================= */
        <StudentProgressMatrix
          groupDetail={groupDetail}
          isTeacher={true}
          onStudentClick={(id) => handleInspectStudent(id)}
          onCellClick={(student, assignment, item) => setActiveGradingCell({ student, assignment, item })}
        />
      )}

      {/* Polish Responsive StudentDetailModal wrapped in ErrorBoundary */}
      {selectedStudentId && isInspectOpen && (
        <ErrorBoundary
          onReset={handleCloseInspect}
          fallback={
            <Modal open={true} onClose={handleCloseInspect} title="Student Details">
              <div className="p-6 text-center space-y-4">
                <div className="text-rose-500 text-3xl">⚠️</div>
                <p className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                  Failed to render student inspect view.
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  An error occurred while displaying student records.
                </p>
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    className="btn-secondary text-xs px-4 py-2"
                    onClick={handleCloseInspect}
                  >
                    Close
                  </button>
                </div>
              </div>
            </Modal>
          }
        >
          <StudentDetailModal
            isOpen={isInspectOpen}
            studentId={selectedStudentId}
            onClose={handleCloseInspect}
            onStudentUpdated={loadDetails}
          />
        </ErrorBoundary>
      )}

      {/* Edit Student Placement Modal */}
      <EditStudentPlacementModal
        student={placementStudent}
        currentGroupId={groupDetail.id}
        groups={groups}
        onClose={() => setPlacementStudent(null)}
        onSaved={() => {
          setPlacementStudent(null);
          loadDetails();
        }}
      />

      {/* Reset Student Password Modal */}
      <ResetPasswordModal
        student={resettingStudent}
        onClose={() => setResettingStudent(null)}
      />

      {/* Publish Homework Batch Modal */}
      {isPublishBatchOpen && (
        <PublishBatchModal
          open={isPublishBatchOpen}
          onClose={() => setIsPublishBatchOpen(false)}
          group={groupDetail}
          onSuccess={loadDetails}
        />
      )}

      {/* Grading Slide-Over Drawer */}
      <GradingSlideOver
        cell={activeGradingCell}
        groupId={groupDetail.id}
        onClose={() => setActiveGradingCell(null)}
        onGraded={(studentId, assignmentId, score, stars) => {
          setGroupDetail((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              students: prev.students.map((s) => {
                if (s.student_id !== studentId) return s;
                return {
                  ...s,
                  assignments: s.assignments.map((asg) => {
                    if (asg.assignment_id !== assignmentId) return asg;
                    return {
                      ...asg,
                      has_submission: true,
                      score,
                      stars,
                      status: "graded",
                      completion_percentage: Math.min(100, Math.max(0, Math.round((score / 10) * 100))),
                    };
                  }),
                };
              }),
            };
          });
          setActiveGradingCell(null);
        }}
      />

      {/* Edit Group Modal */}
      {groupDetail && (
        <EditGroupModal
          open={editModalOpen}
          group={groupDetail}
          onClose={() => setEditModalOpen(false)}
          onSaved={() => {
            setEditModalOpen(false);
            loadDetails();
          }}
        />
      )}

      <ConfirmDialog />
    </div>
  );
}

function GradingSlideOver({
  cell,
  groupId,
  onClose,
  onGraded,
}: {
  cell: { student: GroupStudentDetail; assignment: GroupAssignmentHeader; item?: AssignmentItemOverview } | null;
  groupId: string;
  onClose: () => void;
  onGraded: (studentId: string, assignmentId: string, score: number, stars: number, feedback: string) => void;
}) {
  const [submission, setSubmission] = useState<SubmissionOut | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [score, setScore] = useState(8);
  const [stars, setStars] = useState(5);
  const [feedback, setFeedback] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);

  useEffect(() => {
    if (!cell) {
      setSubmission(null);
      return;
    }

    setScore(cell.item?.score ?? 8);
    setStars(cell.item?.stars ?? 5);
    setFeedback("");
    setIsLoading(true);

    listSubmissions({
      group_id: groupId,
      student_id: cell.student.student_id,
      page_size: 50,
    })
      .then((res) => {
        const found = res.items.find((s) => s.assignment_id === cell.assignment.id);
        if (found) {
          return getSubmission(found.id).then((full) => {
            setSubmission(full);
            if (full.grade) {
              setScore(full.grade.score);
              setStars(full.grade.stars);
              setFeedback(full.grade.feedback ?? "");
            }
          });
        } else {
          setSubmission(null);
        }
      })
      .catch(() => {
        setSubmission(null);
      })
      .finally(() => setIsLoading(false));
  }, [cell, groupId]);

  if (!cell) return null;

  async function handleSaveGrade(e: FormEvent) {
    e.preventDefault();
    if (!cell) return;

    if (!submission) {
      toast.error("No active submission recorded to grade.");
      return;
    }

    setIsSaving(true);
    try {
      await gradeSubmission(submission.id, {
        score,
        stars,
        feedback: feedback || undefined,
      });
      toast.success("Grade & star rewards saved!");
      onGraded(cell.student.student_id, cell.assignment.id, score, stars, feedback);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to save grade");
    } finally {
      setIsSaving(false);
    }
  }

  const isPrimaryImage = Boolean(
    submission?.file_url &&
      (/\.(jpe?g|png|webp|gif|svg|bmp|heic|heif)(\?.*)?$/i.test(submission.file_original_name || submission.file_url) ||
        (submission.file_content_type && submission.file_content_type.startsWith("image/")))
  );

  const isPrimaryAudio = Boolean(
    submission?.file_url &&
      (/\.(mp3|wav|ogg|webm|m4a|aac)(\?.*)?$/i.test(submission.file_original_name || submission.file_url) ||
        (submission.file_content_type && submission.file_content_type.startsWith("audio/")))
  );

  const galleryImages = [
    ...(isPrimaryImage && submission?.file_url
      ? [
          {
            url: submission.file_url,
            name: submission.file_original_name || "Submitted Homework Image",
          },
        ]
      : []),
    ...(submission?.images || []).map((img) => ({
      url: img.url || `/api/v1/submissions/${submission!.id}/images/${img.id}`,
      name: img.original_name,
    })),
  ];

  return (
    <div className="fixed inset-0 z-50 overflow-hidden">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      {/* Slide-Over / Bottom Sheet Drawer Panel */}
      <div className="fixed inset-x-0 bottom-0 sm:inset-y-0 sm:left-auto sm:right-0 max-h-[92vh] sm:max-h-full max-w-lg w-full bg-white dark:bg-[#161B22] shadow-2xl p-5 sm:p-6 flex flex-col justify-between overflow-y-auto animate-in slide-in-from-bottom-6 sm:slide-in-from-right duration-200 rounded-t-3xl sm:rounded-none border-t sm:border-t-0 sm:border-l border-zinc-200 dark:border-zinc-800">
        {/* Mobile Pull Handle */}
        <div className="sm:hidden w-12 h-1.5 bg-zinc-300 dark:bg-zinc-700 rounded-full mx-auto mb-3" />
        <div className="space-y-6">
          {/* Header */}
          <div className="flex items-start justify-between border-b border-zinc-100 dark:border-zinc-800 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[#BF6326] dark:text-indigo-400 bg-[#FDF1E8] dark:bg-indigo-950/40 px-2 py-0.5 rounded font-mono">
                  Cycle {cell.assignment.cycle_number ?? 1}
                </span>
                <span className="text-xs text-zinc-400 dark:text-zinc-500 font-mono">
                  Due: {new Date(cell.assignment.deadline).toLocaleDateString()}
                </span>
              </div>
              <h2 className="text-lg font-black text-zinc-900 dark:text-white mt-1">{cell.assignment.title}</h2>
              <div className="flex items-center gap-2 mt-2">
                <div className="h-6 w-6 rounded-full bg-brand-100 dark:bg-brand-950/60 text-brand-700 dark:text-brand-400 text-xs font-bold flex items-center justify-center">
                  {cell.student.full_name.slice(0, 2).toUpperCase()}
                </div>
                <span className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">{cell.student.full_name}</span>
                {cell.student.telegram_username && (
                  <span className="text-xs text-blue-600 dark:text-blue-400 font-mono">
                    @{cell.student.telegram_username.replace("@", "")}
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-lg transition active:scale-95"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Submission Inspection Content */}
          {isLoading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-zinc-400 dark:text-zinc-500">
              <Loader2 className="h-6 w-6 animate-spin text-brand-600 dark:text-brand-400" />
              <p className="text-xs">Fetching student submission...</p>
            </div>
          ) : !submission ? (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/60 p-6 text-center space-y-2">
              <AlertCircle className="mx-auto h-8 w-8 text-zinc-400 dark:text-zinc-500" />
              <p className="text-sm font-semibold text-zinc-700 dark:text-zinc-300">No Submission Yet</p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                This student has not yet submitted their homework for this assignment.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400 bg-zinc-50 dark:bg-zinc-900 p-2.5 rounded-lg border border-zinc-100 dark:border-zinc-800">
                <span>
                  Submitted: <strong className="text-zinc-800 dark:text-zinc-200 font-mono">{new Date(submission.submitted_at).toLocaleString()}</strong>
                </span>
                <span className={`px-2 py-0.5 rounded font-bold uppercase text-[10px] ${
                  submission.status === "late" ? "bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300" : "bg-emerald-100 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300"
                }`}>
                  {submission.status}
                </span>
              </div>

              {/* Text answer */}
              {submission.text_answer && (
                <div className="space-y-1.5">
                  <label className="text-xs font-bold uppercase text-zinc-500 dark:text-zinc-400">Student Answer / Notes</label>
                  <div className="p-3 bg-zinc-50 dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 text-sm text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap">
                    {submission.text_answer}
                  </div>
                </div>
              )}

              {/* Document attachment (non-image, non-audio) */}
              {submission.file_url && !isPrimaryImage && !isPrimaryAudio && (
                <div className="flex items-center justify-between p-3 bg-[#EFEAE0] dark:bg-blue-950/40 border border-[#E5DEC9] dark:border-blue-900/60 rounded-xl text-xs text-blue-900 dark:text-blue-300">
                  <div className="flex items-center gap-2 truncate">
                    <FileText className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                    <span className="font-semibold truncate">{submission.file_original_name || "Homework Document"}</span>
                  </div>
                  <FileDownloadButton
                    url={submission.file_url}
                    filename={submission.file_original_name}
                    className="btn-sm btn-primary text-xs"
                  >
                    Download
                  </FileDownloadButton>
                </div>
              )}

              {/* Audio playback */}
              {submission.file_url && (isPrimaryAudio || (submission.file_original_name && /\.(mp3|wav|ogg|webm)$/i.test(submission.file_original_name))) && (
                <div className="space-y-1">
                  <label className="text-xs font-bold uppercase text-zinc-500 dark:text-zinc-400">Audio Recording</label>
                  <AuthenticatedAudio url={submission.file_url} className="w-full" />
                </div>
              )}

              {/* Image Attachments & Visual Preview */}
              {galleryImages.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold uppercase text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-purple-500" />
                      <span>Uploaded Work Images ({galleryImages.length})</span>
                    </label>
                    <span className="text-[11px] text-zinc-400">Click to enlarge</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {galleryImages.map((img, idx) => (
                      <div
                        key={idx}
                        onClick={() => {
                          setLightboxIndex(idx);
                          setLightboxOpen(true);
                        }}
                        className="cursor-pointer group relative rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden aspect-video sm:aspect-square bg-zinc-900 shadow-xs hover:border-purple-400 dark:hover:border-purple-600 transition"
                      >
                        <AuthenticatedImage
                          url={img.url}
                          alt={img.name}
                          className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                        />
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center text-white p-1 text-center">
                          <span className="text-[11px] font-bold">🔍 View Image</span>
                          <span className="text-[10px] text-zinc-300 truncate max-w-full px-1">{img.name}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Grading Form */}
              <form onSubmit={handleSaveGrade} className="space-y-4 pt-4 border-t border-zinc-100 dark:border-zinc-800">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="label text-xs">Score (out of 10)</label>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      required
                      value={score}
                      onChange={(e) => setScore(Number(e.target.value))}
                      className="input text-sm font-bold font-mono"
                    />
                  </div>

                  <div>
                    <label className="label text-xs">⭐ Stars Awarded (1-10)</label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      required
                      value={stars}
                      onChange={(e) => setStars(Number(e.target.value))}
                      className="input text-sm font-bold font-mono text-amber-600 dark:text-amber-400"
                    />
                  </div>
                </div>

                <div>
                  <label className="label text-xs">Feedback / Teacher Remarks</label>
                  <textarea
                    rows={3}
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                    placeholder="Well done on the grammar exercises..."
                    className="input text-xs"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isSaving}
                  className="w-full btn-primary py-2.5 text-sm font-bold flex items-center justify-center gap-2"
                >
                  {isSaving ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Saving Grade...</span>
                    </>
                  ) : (
                    <span>Save & Award Stars</span>
                  )}
                </button>
              </form>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="pt-4 border-t border-zinc-100 dark:border-zinc-800 flex justify-end">
          <button type="button" onClick={onClose} className="btn-secondary text-xs px-4 py-2">
            Close Drawer
          </button>
        </div>
      </div>

      {/* Lightbox for student images */}
      <ImageLightbox
        isOpen={lightboxOpen}
        images={galleryImages}
        initialIndex={lightboxIndex}
        onClose={() => setLightboxOpen(false)}
      />
    </div>
  );
}

function EditGroupModal({
  open,
  group,
  onClose,
  onSaved,
}: {
  open: boolean;
  group: GroupDetailOut;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(group.name);
  const [level, setLevel] = useState(group.english_level);
  const [schedule, setSchedule] = useState(group.schedule ?? "");
  const [defaultHomeworkTime, setDefaultHomeworkTime] = useState(group.default_homework_time ?? "20:00");
  const [startDate, setStartDate] = useState(group.start_date ? group.start_date.split("T")[0] : "");
  const [curriculumTemplateId, setCurriculumTemplateId] = useState(group.curriculum_template_id ?? "");
  const [curriculumTemplates, setCurriculumTemplates] = useState<CurriculumTemplate[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    listCurriculumTemplates().then(setCurriculumTemplates).catch(() => {});
  }, []);

  useEffect(() => {
    setName(group.name);
    setLevel(group.english_level);
    setSchedule(group.schedule ?? "");
    setDefaultHomeworkTime(group.default_homework_time ?? "20:00");
    setStartDate(group.start_date ? group.start_date.split("T")[0] : "");
    setCurriculumTemplateId(group.curriculum_template_id ?? "");
  }, [group, open]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setIsSaving(true);
    try {
      await updateGroup(group.id, {
        name,
        english_level: level,
        schedule,
        default_homework_time: defaultHomeworkTime || "20:00",
        start_date: startDate ? new Date(startDate).toISOString() : null,
        curriculum_template_id: curriculumTemplateId || null,
      });
      toast.success("Group updated");
      onSaved();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to save group");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Edit Group">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="label">Group name</label>
          <input
            required
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label className="label">English level</label>
          <select className="input" value={level} onChange={(e) => setLevel(e.target.value as any)}>
            {LEVELS.map((l) => (
              <option key={l} value={l}>
                {l.replace("_", " ")}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Schedule</label>
          <input
            className="input"
            value={schedule}
            onChange={(e) => setSchedule(e.target.value)}
            placeholder="Mon/Wed/Fri 16:00-17:30"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label">Group Start Date</label>
            <input
              type="date"
              className="input font-mono text-xs"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
            <p className="mt-1 text-[11px] text-zinc-400">
              Curriculum lessons unlock based on start_date + offset
            </p>
          </div>
          <div>
            <label className="label">Curriculum Template</label>
            <select
              className="input text-xs"
              value={curriculumTemplateId}
              onChange={(e) => setCurriculumTemplateId(e.target.value)}
            >
              <option value="">None / Custom</option>
              {curriculumTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} ({t.items.length} lessons)
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label className="label">Default Homework Due Time</label>
          <input
            type="time"
            className="input"
            value={defaultHomeworkTime}
            onChange={(e) => setDefaultHomeworkTime(e.target.value)}
          />
          <p className="mt-1 text-xs text-neutral-400">
            Auto-fills due time when creating assignments for this group (e.g. 20:00).
          </p>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={isSaving} className="btn-primary">
            {isSaving ? "Saving..." : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function EditStudentPlacementModal({
  student,
  currentGroupId,
  groups,
  onClose,
  onSaved,
}: {
  student: GroupStudentDetail | null;
  currentGroupId: string;
  groups: Group[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [groupId, setGroupId] = useState(currentGroupId);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setGroupId(currentGroupId);
  }, [student, currentGroupId]);

  if (!student) return null;

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setIsSaving(true);
    try {
      await updateStudentPlacement(student!.student_id, groupId || null);
      toast.success(`Placement updated for ${student!.full_name}`);
      onSaved();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to update placement");
    } finally {
      setIsSaving(false);
    }
  }

  const targetGroup = groups.find((g) => g.id === groupId);

  return (
    <Modal open={!!student} onClose={onClose} title={`Cohort Placement: ${student.full_name}`}>
      <form onSubmit={handleSave} className="space-y-4 text-sm">
        <div className="p-3 bg-[#FDF1E8]/60 dark:bg-indigo-950/30 rounded-xl border border-indigo-100 dark:border-indigo-900/40 space-y-1">
          <p className="text-xs text-indigo-900 dark:text-indigo-200 font-medium">
            Student: <span className="font-bold">{student.full_name}</span> (@{student.username})
          </p>
          <p className="text-[11px] text-[#BF6326] dark:text-indigo-400">
            All accumulated stars (<span className="font-bold">⭐️ {student.total_stars ?? 0}</span>) and past homework submissions remain strictly intact.
          </p>
        </div>

        <div>
          <label className="label">Target Cohort & Level *</label>
          <select
            className="input"
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
          >
            <option value="">No Cohort (Unassigned)</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} ({g.english_level})
              </option>
            ))}
          </select>
          {targetGroup && (
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
              Level: <span className="font-semibold capitalize text-zinc-700 dark:text-zinc-300">{targetGroup.english_level}</span>
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-zinc-200 dark:border-zinc-800">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={isSaving}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={isSaving}>
            {isSaving ? "Saving..." : "Save Placement"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ResetPasswordModal({
  student,
  onClose,
}: {
  student: GroupStudentDetail | null;
  onClose: () => void;
}) {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    setNewPassword("");
    setConfirmPassword("");
  }, [student]);

  if (!student) return null;

  async function handleReset(e: FormEvent) {
    e.preventDefault();
    if (newPassword.length < 6) {
      toast.error("Password must be at least 6 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await resetStudentPassword(student!.student_id, newPassword);
      toast.success(res.message || "Password reset successfully!");
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to reset password");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Modal open={!!student} onClose={onClose} title={`Reset Password: ${student.full_name}`}>
      <form onSubmit={handleReset} className="space-y-4 text-sm">
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Set a new password for <strong className="text-zinc-900 dark:text-zinc-100 font-semibold">{student.full_name}</strong> (@{student.username}).
          They will immediately be able to log in with this new password.
        </p>

        <div>
          <label className="label">New Temporary Password *</label>
          <input
            type="password"
            required
            minLength={6}
            className="input"
            placeholder="At least 6 characters"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
        </div>

        <div>
          <label className="label">Confirm New Password *</label>
          <input
            type="password"
            required
            minLength={6}
            className="input"
            placeholder="Confirm new password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-zinc-200 dark:border-zinc-800">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </button>
          <button type="submit" disabled={isSubmitting} className="btn-primary">
            {isSubmitting ? "Resetting..." : "Set Password"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface PublishBatchModalProps {
  open: boolean;
  onClose: () => void;
  group: GroupDetailOut;
  onSuccess: () => void;
}

function PublishBatchModal({ open, onClose, group, onSuccess }: PublishBatchModalProps) {
  const [allAssignments, setAllAssignments] = useState<AssignmentOut[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [newDeadline, setNewDeadline] = useState("");
  const [isLoadingAsgns, setIsLoadingAsgns] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!open || !group.id) return;
    setIsLoadingAsgns(true);
    listAssignments(group.id)
      .then((data) => {
        setAllAssignments(data);
        // Pre-select draft assignments, or all unarchived assignments
        const drafts = data.filter((a) => a.status === "draft");
        if (drafts.length > 0) {
          setSelectedIds(drafts.map((a) => a.id));
        } else {
          setSelectedIds(data.filter((a) => a.status !== "archived").map((a) => a.id));
        }
      })
      .catch(() => {})
      .finally(() => setIsLoadingAsgns(false));
  }, [open, group.id]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSelectAll = () => {
    if (selectedIds.length === allAssignments.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(allAssignments.map((a) => a.id));
    }
  };

  const handleConfirmPublish = async () => {
    setIsSubmitting(true);
    try {
      const res = await publishGroupCycle(group.id, {
        assignment_ids: selectedIds.length > 0 ? selectedIds : undefined,
        new_deadline: newDeadline ? new Date(newDeadline).toISOString() : undefined,
      });
      toast.success(res.message || `Cycle ${res.new_cycle} published successfully!`);
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to publish homework batch");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="🚀 Publish Homework Batch (Start Cycle)">
      <div className="p-6 space-y-5">
        {/* Cycle progression banner */}
        <div className="flex items-center justify-between p-3.5 rounded-xl bg-[#FDF1E8] dark:bg-indigo-950/40 border border-[#E5DEC9]/80 dark:border-indigo-800/60">
          <div>
            <span className="text-xs text-[#D97736] dark:text-indigo-400 font-medium block">Current Cycle</span>
            <span className="text-base font-black text-indigo-950 dark:text-white">Cycle {group.current_cycle || 1}</span>
          </div>
          <span className="text-lg font-bold text-indigo-400">→</span>
          <div className="text-right">
            <span className="text-xs text-[#D97736] dark:text-indigo-400 font-medium block">New Active Cycle</span>
            <span className="text-base font-black text-[#D97736] dark:text-indigo-400">Cycle {(group.current_cycle || 1) + 1}</span>
          </div>
        </div>

        {/* Confirmation prompt */}
        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200 space-y-1">
          <p className="font-semibold">⚠️ Important Cycle Reset Notice:</p>
          <p>
            Are you sure you want to publish these assignments as the new active homework cycle? Past deadline assignments will be archived, and cohort progress will reset to <strong>0%</strong> for the new tasks until students submit.
          </p>
        </div>

        {/* Optional Unified Deadline */}
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
            Unified Due Date & Time (Optional)
          </label>
          <input
            type="datetime-local"
            value={newDeadline}
            onChange={(e) => setNewDeadline(e.target.value)}
            className="w-full text-xs rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 p-2 text-zinc-900 dark:text-white"
          />
          <p className="text-[11px] text-zinc-500">Applies this deadline to all selected assignments in this cycle batch.</p>
        </div>

        {/* Assignments to include in batch */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-zinc-900 dark:text-white">
              Select Assignments for this Cycle ({selectedIds.length} selected)
            </span>
            {allAssignments.length > 0 && (
              <button
                type="button"
                onClick={handleSelectAll}
                className="text-xs font-semibold text-[#D97736] hover:text-[#BF6326] dark:text-indigo-400"
              >
                {selectedIds.length === allAssignments.length ? "Deselect All" : "Select All"}
              </button>
            )}
          </div>

          {isLoadingAsgns ? (
            <div className="p-4 text-center text-xs text-zinc-500">Loading assignments...</div>
          ) : allAssignments.length === 0 ? (
            <div className="p-4 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 text-center text-xs text-zinc-500">
              No assignments found. Please create assignments first in the Assignments tab.
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
              {allAssignments.map((a) => {
                const isChecked = selectedIds.includes(a.id);
                return (
                  <label
                    key={a.id}
                    className={`flex items-center justify-between p-2.5 rounded-lg border text-xs cursor-pointer transition ${
                      isChecked
                        ? "bg-[#FDF1E8]/60 dark:bg-indigo-950/30 border-[#E5DEC9] dark:border-indigo-800"
                        : "bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800/80"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleSelect(a.id)}
                        className="rounded border-zinc-300 text-[#D97736] focus:ring-indigo-500"
                      />
                      <span className="font-semibold text-zinc-900 dark:text-white truncate">{a.title}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                        a.status === "draft"
                          ? "bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400"
                          : a.status === "published"
                          ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400"
                          : "bg-zinc-100 dark:bg-zinc-800 text-zinc-500"
                      }`}>
                        {a.status}
                      </span>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-zinc-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="btn-secondary text-xs px-4 py-2"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirmPublish}
            disabled={isSubmitting}
            className="btn-primary text-xs px-4 py-2 bg-[#D97736] hover:bg-[#BF6326] text-white flex items-center gap-1.5 shadow-sm"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Publishing Cycle...</span>
              </>
            ) : (
              <>
                <span>🚀</span>
                <span>Publish Cycle & Reset Progress</span>
              </>
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}

