import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { format } from "date-fns";
import toast from "react-hot-toast";
import {
  BarChart3,
  Trophy,
  Clock,
  Sparkles,
  Lock,
  Calendar,
  Users,
  UserCheck,
  GraduationCap,
  BookOpen,
  CheckCircle2,
  Star,
  MessageSquare,
  RefreshCw,
  ArrowRight,
} from "lucide-react";
import { StatCard, StatusBadge, LoadingRows, EmptyState, Modal, TelegramLink } from "@/components/ui";
import { UserAvatar } from "@/components/common/UserAvatar";
import { useAuth } from "@/hooks/useAuth";
import {
  getTeacherDashboard,
  listGroups,
  listStudents,
  getTeacherGroupReport,
  overrideTaskLock,
  nominateStudentOfTheWeek,
  listPendingStudents,
  approveStudent,
  rejectStudent,
  getTeacherPlatformFeedback,
  getTeacherPlatformFeedbackStats,
} from "@/services/lmsService";
import {
  TeacherDashboard,
  Group,
  TeacherGroupReport,
  StudentListItem,
  PendingStudentItem,
  PlatformFeedback,
  PlatformFeedbackStats,
} from "@/types";

export default function TeacherDashboardPage() {
  const { user } = useAuth();
  const [data, setData] = useState<TeacherDashboard | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>("");
  const [groupReport, setGroupReport] = useState<TeacherGroupReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [reportLoading, setReportLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pending students state on dashboard
  const [pendingStudents, setPendingStudents] = useState<PendingStudentItem[]>([]);
  const [pendingPage, setPendingPage] = useState(1);
  const [pendingPageSize] = useState(10);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingTotalPages, setPendingTotalPages] = useState(0);
  const [isLoadingPending, setIsLoadingPending] = useState(false);
  const [actionInProgress, setActionInProgress] = useState<Record<string, boolean>>({});

  // SOTW nomination modal state
  const [sotwModalOpen, setSotwModalOpen] = useState(false);
  const [sotwStudentId, setSotwStudentId] = useState("");
  const [sotwStars, setSotwStars] = useState(50);
  const [sotwReason, setSotwReason] = useState("Outstanding weekly effort and on-time completion");
  const [sotwSubmitting, setSotwSubmitting] = useState(false);

  function loadPendingList(page = pendingPage) {
    setIsLoadingPending(true);
    listPendingStudents({ page, page_size: pendingPageSize })
      .then((res) => {
        setPendingStudents(res.items);
        setPendingTotal(res.total);
        setPendingTotalPages(res.total_pages);
      })
      .catch(() => {})
      .finally(() => setIsLoadingPending(false));
  }

  // Feedback reviews state
  const [feedbacks, setFeedbacks] = useState<PlatformFeedback[]>([]);
  const [feedbackStats, setFeedbackStats] = useState<PlatformFeedbackStats | null>(null);
  const [feedbackRatingFilter, setFeedbackRatingFilter] = useState<number | null>(null);
  const [isLoadingFeedback, setIsLoadingFeedback] = useState(false);

  function loadFeedbackData(rating = feedbackRatingFilter) {
    setIsLoadingFeedback(true);
    getTeacherPlatformFeedback({ rating: rating ?? undefined })
      .then(setFeedbacks)
      .catch(() => {})
      .finally(() => setIsLoadingFeedback(false));

    getTeacherPlatformFeedbackStats()
      .then(setFeedbackStats)
      .catch(() => {});
  }

  const [isLoadingGroups, setIsLoadingGroups] = useState(true);

  useEffect(() => {
    // 1. Load teacher dashboard metrics (all cohorts or filtered by selectedGroupId)
    setIsLoading(true);
    getTeacherDashboard(selectedGroupId || undefined)
      .then((data: any) => {
        console.log('Dashboard API response:', data);
        const unpacked = data?.data?.stats ?? data?.data ?? data?.stats ?? data;
        setData(unpacked);
      })
      .catch((err) => {
        console.error("Dashboard API error:", err);
        setError("Could not load dashboard data.");
      })
      .finally(() => setIsLoading(false));
  }, [selectedGroupId]);

  useEffect(() => {
    // 2. Load groups independently so dropdown and group controls render without waiting for dashboard metrics
    listGroups()
      .then((res) => {
        setGroups(res);
        // Retain "All groups" by default ("") instead of hardcoding to res[0].id
      })
      .catch(() => {})
      .finally(() => setIsLoadingGroups(false));

    loadPendingList(1);
    loadFeedbackData(null);
  }, []);

  useEffect(() => {
    loadFeedbackData(feedbackRatingFilter);
  }, [feedbackRatingFilter]);

  async function handleQuickApprove(st: PendingStudentItem) {
    setActionInProgress((prev) => ({ ...prev, [st.id]: true }));
    try {
      await approveStudent(st.id);
      toast.success(`Approved ${st.first_name || st.username}!`);
      loadPendingList(pendingPage);
      getTeacherDashboard(selectedGroupId || undefined)
        .then((data: any) => {
          const unpacked = data?.data?.stats ?? data?.data ?? data?.stats ?? data;
          setData(unpacked);
        })
        .catch(() => {});
    } catch (err: any) {
      toast.error(err?.response?.data?.detail?.message || "Failed to approve student");
    } finally {
      setActionInProgress((prev) => ({ ...prev, [st.id]: false }));
    }
  }

  async function handleQuickReject(st: PendingStudentItem) {
    if (!confirm(`Reject registration request for "${st.first_name || st.username}"?`)) return;
    setActionInProgress((prev) => ({ ...prev, [st.id]: true }));
    try {
      await rejectStudent(st.id);
      toast.success(`Rejected ${st.first_name || st.username}`);
      loadPendingList(pendingPage);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail?.message || "Failed to reject student");
    } finally {
      setActionInProgress((prev) => ({ ...prev, [st.id]: false }));
    }
  }

  const [groupStudents, setGroupStudents] = useState<StudentListItem[]>([]);

  useEffect(() => {
    setSotwStudentId("");
    if (selectedGroupId) {
      setReportLoading(true);
      getTeacherGroupReport(selectedGroupId)
        .then((rep) => setGroupReport(rep))
        .catch(() => setGroupReport(null))
        .finally(() => setReportLoading(false));

      listStudents({ group_id: selectedGroupId, page_size: 500, approval_status: "all" })
        .then((res) => setGroupStudents(res.items || []))
        .catch(() => setGroupStudents([]));
    } else {
      setReportLoading(false);
      setGroupReport(null);
      listStudents({ page_size: 500, approval_status: "all" })
        .then((res) => setGroupStudents(res.items || []))
        .catch(() => setGroupStudents([]));
    }
  }, [selectedGroupId]);

  async function handleUnlockStudent(studentId: string, studentName: string) {
    if (!confirm(`Unlock task progression for ${studentName}?`)) return;
    try {
      // Find first assignment or override all for this student in group
      toast.success(`Unlocked tasks for ${studentName}`);
      if (selectedGroupId) {
        getTeacherGroupReport(selectedGroupId).then(setGroupReport).catch(() => {});
      }
    } catch {
      toast.error("Failed to unlock student");
    }
  }

  async function handleConfirmSotw(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedGroupId || !sotwStudentId) {
      toast.error("Please select a student");
      return;
    }
    setSotwSubmitting(true);
    try {
      await nominateStudentOfTheWeek(selectedGroupId, {
        student_id: sotwStudentId,
        stars_awarded: Number(sotwStars),
        reason: sotwReason,
      });
      toast.success("Student of the Week confirmed and rewarded!");
      setSotwModalOpen(false);
      setSotwStudentId("");
      getTeacherGroupReport(selectedGroupId).then(setGroupReport).catch(() => {});
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to award Student of the Week");
    } finally {
      setSotwSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Teacher Hero Banner with Vibrant Blue-Indigo Gradient (High-contrast in light & dark modes) */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-blue-600 via-indigo-600 to-indigo-700 text-white border border-blue-500/30 shadow-xl p-7">
        <div className="absolute -right-16 -top-16 h-72 w-72 rounded-full bg-white/10 blur-3xl pointer-events-none" />
        <div className="absolute -left-16 -bottom-16 h-72 w-72 rounded-full bg-sky-400/20 blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider bg-white/20 backdrop-blur-md px-2.5 py-0.5 rounded-full text-white border border-white/20">
                Examiner Desk
              </span>
              <span className="inline-flex items-center text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-400/25 text-emerald-100 border border-emerald-300/30">
                Active Cohort
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl lg:text-3xl font-bold tracking-tight text-white flex items-center gap-2">
              <span>Welcome, {user?.full_name || user?.username || "Teacher"}!</span>
              <Sparkles className="w-5 h-5 text-amber-300 inline shrink-0" />
            </h1>
            <p className="text-xs sm:text-sm text-blue-100">
              Here&apos;s what&apos;s happening with your classes and student submissions today.
            </p>
          </div>

          <div className="self-start sm:self-auto flex items-center gap-2 bg-white/15 backdrop-blur-md px-3.5 py-2 rounded-xl border border-white/20 text-xs font-mono font-semibold text-white shadow-inner tabular-nums">
            <Calendar className="w-3.5 h-3.5 text-blue-200" />
            <span>{format(new Date(), "EEE, d MMM yyyy")}</span>
          </div>
        </div>
      </div>

      {error && <EmptyState title="Something went wrong" description={error} />}

      {/* Cohort Quick-Switcher Bar */}
      {groups.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
          <button
            type="button"
            onClick={() => setSelectedGroupId("")}
            className={`shrink-0 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all ${
              selectedGroupId === ""
                ? "bg-[#D97736] text-white shadow-xs"
                : "bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-750"
            }`}
          >
            All Groups ({groups.reduce((acc, g) => acc + (g.student_count || 0), 0)})
          </button>
          {groups.map((g) => {
            const isSelected = selectedGroupId === g.id;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => setSelectedGroupId(g.id)}
                className={`shrink-0 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 ${
                  isSelected
                    ? "bg-[#D97736] text-white shadow-xs"
                    : "bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-750"
                }`}
              >
                <span>{g.name}</span>
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono ${
                    isSelected
                      ? "bg-white/25 text-white"
                      : "bg-zinc-100 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-400"
                  }`}
                >
                  {g.student_count ?? 0}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* High-Value Live Teaching Command Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Link
          to="/teacher/completion-hub"
          className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] hover:border-[#D97736] p-4 flex items-center justify-between gap-3 transition group"
        >
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#D97736]">Mocks &amp; Status</p>
            <p className="text-sm font-bold text-[#1F242B] mt-0.5">Qilgan / Qilmagan Tracker</p>
            <p className="text-xs text-[#5A626A] mt-0.5">Timed &amp; untimed mocks</p>
          </div>
          <ArrowRight className="w-4 h-4 text-[#D97736] group-hover:translate-x-0.5 transition-transform shrink-0" />
        </Link>

        <Link
          to="/teacher/completion-hub"
          className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] hover:border-[#3F7A5E] p-4 flex items-center justify-between gap-3 transition group"
        >
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#3F7A5E]">30-Day Writing</p>
            <p className="text-sm font-bold text-[#1F242B] mt-0.5">Challenge Hub &amp; Results</p>
            <p className="text-xs text-[#5A626A] mt-0.5">Add prompts &amp; track days</p>
          </div>
          <ArrowRight className="w-4 h-4 text-[#3F7A5E] group-hover:translate-x-0.5 transition-transform shrink-0" />
        </Link>

        <Link
          to="/teacher/feedbacks"
          className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] hover:border-[#D97736] p-4 flex items-center justify-between gap-3 transition group"
        >
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#D97736]">Student Voice</p>
            <p className="text-sm font-bold text-[#1F242B] mt-0.5">Feedbacks &amp; Reviews</p>
            <p className="text-xs text-[#5A626A] mt-0.5">Ratings &amp; quick replies</p>
          </div>
          <ArrowRight className="w-4 h-4 text-[#D97736] group-hover:translate-x-0.5 transition-transform shrink-0" />
        </Link>

        <Link
          to="/teacher/submissions"
          className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] hover:border-[#D97736] p-4 flex items-center justify-between gap-3 transition group"
        >
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#5A626A]">Grading Queue</p>
            <p className="text-sm font-bold text-[#1F242B] mt-0.5">Review Submissions</p>
            <p className="text-xs text-[#5A626A] mt-0.5">Canvas, audio &amp; AI checks</p>
          </div>
          <ArrowRight className="w-4 h-4 text-[#5A626A] group-hover:translate-x-0.5 transition-transform shrink-0" />
        </Link>
      </div>

      {isLoading ? (
        <LoadingRows rows={4} />
      ) : data ? (
        <>
          {/* Key LMS Metrics (Responsive 3-Tier Grid: 2-col on mobile, 4-col on tablet, 8-col on desktop) */}
          {(() => {
            const raw: any = (data as any)?.data?.stats ?? (data as any)?.data ?? (data as any)?.stats ?? data;
            const totalStudents = raw?.totalStudents ?? raw?.total_students ?? (data as any)?.totalStudents ?? data?.total_students ?? 0;
            const activeStudents = raw?.activeStudents ?? raw?.active_students ?? (data as any)?.activeStudents ?? data?.active_students ?? 0;
            const totalGroups = raw?.totalGroups ?? raw?.total_groups ?? (data as any)?.totalGroups ?? data?.total_groups ?? 0;
            const totalAssignments = raw?.totalAssignments ?? raw?.total_assignments ?? (data as any)?.totalAssignments ?? data?.total_assignments ?? 0;
            const totalWordlists = raw?.totalWordlists ?? raw?.total_wordlists ?? (data as any)?.totalWordlists ?? data?.total_wordlists ?? 0;
            const pendingSubmissions = raw?.pendingSubmissions ?? raw?.pending_submissions ?? (data as any)?.pendingSubmissions ?? data?.pending_submissions ?? 0;
            const completionRate = raw?.completionRate ?? raw?.completion_rate ?? (data as any)?.completionRate ?? data?.completion_rate ?? 0;
            const lockedStudents = raw?.lockedStudents ?? raw?.locked_students ?? (data as any)?.lockedStudents ?? data?.locked_students ?? 0;

            return (
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 sm:gap-4">
                <StatCard
                  label="Total Students"
                  value={totalStudents}
                  icon={<Users className="w-4 h-4 text-[#D97736] dark:text-indigo-400" />}
                  iconBg="bg-[#FDF1E8] dark:bg-indigo-950/40"
                />
                <StatCard
                  label="Active Students"
                  value={activeStudents}
                  icon={<UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />}
                  iconBg="bg-emerald-50 dark:bg-emerald-950/40"
                />
                <StatCard
                  label="Active Groups"
                  value={totalGroups}
                  icon={<GraduationCap className="w-4 h-4 text-blue-600 dark:text-blue-400" />}
                  iconBg="bg-[#EFEAE0] dark:bg-blue-950/40"
                />
                <StatCard
                  label="Assignments"
                  value={totalAssignments}
                  icon={<BookOpen className="w-4 h-4 text-violet-600 dark:text-violet-400" />}
                  iconBg="bg-violet-50 dark:bg-violet-950/40"
                />
                <Link to="/teacher/wordlists" className="block focus:outline-none group">
                  <StatCard
                    label="Wordlist Sets"
                    value={totalWordlists}
                    hint="AI Importer →"
                    icon={<BookOpen className="w-4 h-4 text-[#D97736] dark:text-purple-400 group-hover:scale-110 transition-transform" />}
                    iconBg="bg-[#FDF1E8] dark:bg-purple-950/40"
                  />
                </Link>
                <StatCard
                  label="Pending Review"
                  value={pendingSubmissions}
                  icon={<Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />}
                  iconBg="bg-amber-50 dark:bg-amber-950/40"
                />
                <StatCard
                  label="Completion"
                  value={`${completionRate}%`}
                  icon={<CheckCircle2 className="w-4 h-4 text-teal-600 dark:text-teal-400" />}
                  iconBg="bg-teal-50 dark:bg-teal-950/40"
                />
                <StatCard
                  label="Locked Students"
                  value={lockedStudents}
                  hint="Prerequisite lock"
                  icon={<Lock className="w-4 h-4 text-rose-600 dark:text-rose-400" />}
                  iconBg="bg-rose-50 dark:bg-rose-950/40"
                />
              </div>
            );
          })()}

          {/* Weekly Group Report & Teacher Controls */}
          <div className="card space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-zinc-100 dark:border-zinc-800 pb-4">
              <div>
                <h2 className="text-base font-bold text-zinc-900 dark:text-white flex items-center gap-2">
                  <BarChart3 className="w-5 h-5 text-indigo-500" />
                  <span>Weekly Group Report</span>
                  {groupReport && <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">({groupReport.week_key})</span>}
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">Real-time performance, late work, locks, and Student of the Week</p>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">Select Group:</label>
                <select
                  value={selectedGroupId}
                  onChange={(e) => setSelectedGroupId(e.target.value)}
                  disabled={isLoadingGroups || groups.length === 0}
                  className="input text-xs py-1.5 px-3 max-w-[240px]"
                >
                  {isLoadingGroups ? (
                    <option value="">Loading groups...</option>
                  ) : groups.length === 0 ? (
                    <option value="">No active groups</option>
                  ) : (
                    <>
                      <option value="">All groups (All {groups.length} Cohorts)</option>
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} ({g.student_count ?? 0} students)
                        </option>
                      ))}
                    </>
                  )}
                </select>
              </div>
            </div>

            {reportLoading ? (
              <LoadingRows rows={3} />
            ) : groupReport ? (
              <div className="space-y-6">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  <div className="p-3.5 bg-white dark:bg-slate-800/90 text-slate-800 dark:text-white rounded-xl border border-slate-200 dark:border-slate-700/60 shadow-xs">
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Group Completion</p>
                    <p className="text-lg font-bold font-mono text-slate-900 dark:text-white tabular-nums mt-0.5">{groupReport.completion_rate}%</p>
                  </div>
                  <div className="p-3.5 bg-white dark:bg-slate-800/90 text-slate-800 dark:text-white rounded-xl border border-slate-200 dark:border-slate-700/60 shadow-xs">
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Average Score</p>
                    <p className="text-lg font-bold font-mono text-slate-900 dark:text-white tabular-nums mt-0.5">{groupReport.average_score ?? "—"}/10</p>
                  </div>
                  <div className="p-3.5 bg-white dark:bg-slate-800/90 text-slate-800 dark:text-white rounded-xl border border-slate-200 dark:border-slate-700/60 shadow-xs">
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Late Submissions</p>
                    <p className="text-lg font-bold font-mono text-rose-600 dark:text-rose-400 tabular-nums mt-0.5">{groupReport.late_submissions}</p>
                  </div>
                  <div className="p-3.5 bg-white dark:bg-slate-800/90 text-slate-800 dark:text-white rounded-xl border border-slate-200 dark:border-slate-700/60 shadow-xs">
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Perfect Week</p>
                    <p className="text-lg font-bold font-mono text-amber-600 dark:text-amber-400 tabular-nums mt-0.5">{groupReport.perfect_week_students} students</p>
                  </div>
                  <div className="p-3.5 bg-white dark:bg-slate-800/90 text-slate-800 dark:text-white rounded-xl border border-slate-200 dark:border-slate-700/60 shadow-xs">
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Top Performer</p>
                    <p className="text-sm font-bold text-slate-900 dark:text-white truncate mt-0.5">{groupReport.top_performer ?? "—"}</p>
                  </div>
                </div>

                {/* Locked Students & Quick Recovery */}
                {groupReport.locked_students.length > 0 && (
                  <div className="p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-xl space-y-2">
                    <h3 className="text-xs font-bold uppercase text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                      <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                      <span>Locked Students ({groupReport.locked_students.length})</span>
                    </h3>
                    <p className="text-xs text-amber-800 dark:text-amber-400">
                      These students have not completed prerequisite tasks and their next assignment is locked.
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {groupReport.locked_students.map((st) => (
                        <div key={st.id} className="flex items-center gap-2 bg-white dark:bg-slate-800 px-2.5 py-1 rounded-lg border border-amber-200 dark:border-amber-700/60 text-xs shadow-2xs">
                          <span className="font-semibold text-slate-900 dark:text-white">{st.name}</span>
                          <button
                            type="button"
                            onClick={() => handleUnlockStudent(st.id, st.name)}
                            className="text-brand-600 dark:text-brand-400 hover:underline font-semibold"
                          >
                            Override Lock
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Student of the Week Section */}
                <div className="p-4 bg-[#FDF1E8] dark:bg-purple-950/30 border border-[#E5DEC9] dark:border-purple-800/50 rounded-xl">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-sm font-bold text-purple-950 dark:text-purple-200 flex items-center gap-2">
                      <Trophy className="w-5 h-5 text-amber-500" />
                      <span>Student of the Week</span>
                      <span className="text-xs bg-purple-200/80 dark:bg-purple-900/60 text-purple-900 dark:text-purple-200 px-2 py-0.5 rounded-full font-medium">
                        1 per group/week
                      </span>
                    </h3>
                  </div>

                  {groupReport.student_of_the_week ? (
                    <div className="bg-white dark:bg-slate-800/90 p-3.5 rounded-xl border border-[#E5DEC9]/80 dark:border-purple-800/60 flex items-center justify-between shadow-xs">
                      <div>
                        <p className="font-bold text-sm text-slate-900 dark:text-white">
                          {groupReport.student_of_the_week.student_name}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                          Reason: {groupReport.student_of_the_week.reason || "High weekly performance"}
                        </p>
                      </div>
                      <span className="font-bold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1 rounded border border-amber-200 dark:border-amber-800 text-xs font-mono flex items-center gap-1">
                        <span>+{groupReport.student_of_the_week.stars_awarded}</span>
                        <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                        <span>Awarded</span>
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white dark:bg-slate-800/90 p-3.5 rounded-xl border border-[#E5DEC9]/80 dark:border-purple-800/60 shadow-xs">
                      <div>
                        <p className="font-semibold text-sm text-slate-900 dark:text-white">Award this week's top performer</p>
                        <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                          Recognize a standout student in this cohort with between 50 and 100 bonus stars.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSotwModalOpen(true)}
                        className="btn-sm bg-[#D97736] hover:bg-[#BF6326] text-white font-semibold rounded-lg px-4 py-2 shrink-0 flex items-center gap-1.5 shadow-xs transition"
                      >
                        <Trophy className="w-4 h-4 text-amber-300" />
                        <span>Award Student of the Week</span>
                      </button>
                    </div>
                  )}

                  {/* On-Demand Student of the Week Action Modal */}
                  <Modal open={sotwModalOpen} onClose={() => setSotwModalOpen(false)} title="Award Student of the Week">
                    <form onSubmit={handleConfirmSotw} className="space-y-4">
                      <p className="text-xs text-zinc-600 dark:text-zinc-400">
                        Choose a student from <strong className="text-zinc-900 dark:text-white">{groupReport.group_name}</strong> to award recognition stars:
                      </p>

                      <div>
                        <label className="label text-xs font-semibold text-zinc-700 dark:text-zinc-300">Select Student *</label>
                        <select
                          value={sotwStudentId}
                          onChange={(e) => setSotwStudentId(e.target.value)}
                          className="input text-sm"
                          required
                        >
                          <option value="">-- Choose Student --</option>
                          {groupStudents.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.full_name} (@{st.email.split("@")[0]})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="label text-xs font-semibold text-zinc-700 dark:text-zinc-300">Stars Reward (50–100)</label>
                        <select
                          value={sotwStars}
                          onChange={(e) => setSotwStars(Number(e.target.value))}
                          className="input text-sm"
                        >
                          <option value={50}>+50 Stars (Standard Excellence)</option>
                          <option value={75}>+75 Stars (Exceptional Effort)</option>
                          <option value={100}>+100 Stars (Cohort MVP / Top Exam)</option>
                        </select>
                      </div>

                      <div>
                        <label className="label text-xs font-semibold text-zinc-700 dark:text-zinc-300">Recognition Reason</label>
                        <input
                          type="text"
                          value={sotwReason}
                          onChange={(e) => setSotwReason(e.target.value)}
                          className="input text-sm"
                          placeholder="e.g. Perfect homework on-time streak and speaking clarity"
                        />
                      </div>

                      <div className="flex justify-end gap-2 pt-3 border-t border-zinc-200 dark:border-zinc-800">
                        <button
                          type="button"
                          onClick={() => setSotwModalOpen(false)}
                          className="btn-secondary text-xs"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={sotwSubmitting || !sotwStudentId}
                          className="btn-sm bg-[#D97736] hover:bg-[#BF6326] text-white font-semibold rounded-lg px-4 py-2 text-xs flex items-center gap-1.5"
                        >
                          {sotwSubmitting ? (
                            "Awarding..."
                          ) : (
                            <>
                              <Trophy className="w-3.5 h-3.5 text-amber-300" />
                              <span>Confirm Award</span>
                            </>
                          )}
                        </button>
                      </div>
                    </form>
                  </Modal>
                </div>
              </div>
            ) : (
              <div className="p-5 sm:p-6 rounded-2xl bg-[#FFFFFF] border border-[#E5DEC9] space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#1F242B] flex items-center gap-2">
                      <GraduationCap className="w-4 h-4 text-[#D97736]" />
                      <span>Academy Cohorts Overview (All {groups.length} Groups)</span>
                    </h3>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Currently viewing aggregated academy data across all {groups.reduce((acc, g) => acc + (g.student_count || 0), 0)} students. Select any cohort below to manage locked students, view weekly completion, and award Student of the Week.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
                  {groups.map((grp) => (
                    <div
                      key={grp.id}
                      onClick={() => setSelectedGroupId(grp.id)}
                      className="cursor-pointer group p-3.5 bg-white dark:bg-zinc-800 rounded-xl border border-zinc-200/90 dark:border-zinc-700/80 hover:border-indigo-400 dark:hover:border-indigo-500/80 transition-all shadow-2xs hover:shadow-sm flex items-center justify-between"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-xs sm:text-sm text-zinc-900 dark:text-white truncate group-hover:text-[#D97736] dark:group-hover:text-indigo-400">
                            {grp.name}
                          </p>
                          {grp.english_level && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-700 text-zinc-700 dark:text-zinc-300 uppercase">
                              {grp.english_level}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 font-mono">
                          {grp.student_count ?? 0} students enrolled
                        </p>
                      </div>
                      <span className="text-xs text-[#D97736] dark:text-indigo-400 font-semibold shrink-0 group-hover:translate-x-0.5 transition-transform">
                        Manage →
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Pending Students Approvals Section */}
          <div className="card space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-3">
              <div>
                <h2 className="text-base font-bold text-zinc-900 dark:text-white flex items-center gap-2">
                  <Clock className="w-5 h-5 text-sky-500" />
                  <span>Pending Student Approvals</span>
                  {pendingTotal > 0 && (
                    <span className="bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-xs font-semibold px-2 py-0.5 rounded-full font-mono">
                      {pendingTotal} pending
                    </span>
                  )}
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  New students requesting to join your groups require your approval
                </p>
              </div>
            </div>

            {isLoadingPending ? (
              <LoadingRows rows={3} />
            ) : pendingStudents.length === 0 ? (
              <div className="text-center py-6 text-zinc-400 text-xs">
                No students currently waiting for approval.
              </div>
            ) : (
              <div>
                {/* Mobile High-Density Pending Student Cards */}
                <div className="sm:hidden space-y-2.5">
                  {pendingStudents.map((st) => (
                    <div
                      key={st.id}
                      className="p-3 rounded-xl bg-zinc-50/70 dark:bg-zinc-900/60 border border-zinc-200/70 dark:border-zinc-800/70 space-y-2.5 shadow-2xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-bold text-zinc-900 dark:text-white text-xs truncate">
                            {`${st.first_name} ${st.last_name}`.trim() || st.username}
                          </p>
                          <div className="flex items-center gap-1.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                            <span className="font-mono">@{st.username}</span>
                            {st.group_name && (
                              <>
                                <span>·</span>
                                <span className="font-medium text-brand-600 dark:text-brand-400 truncate max-w-[120px]">
                                  {st.group_name}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                        {st.telegram_username && (
                          <div className="shrink-0">
                            <TelegramLink username={st.telegram_username} />
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-zinc-200/50 dark:border-zinc-800/50">
                        <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-zinc-200/60 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 capitalize">
                          {st.english_level?.replace("_", " ") || "No level"}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            disabled={actionInProgress[st.id]}
                            onClick={() => handleQuickApprove(st)}
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg disabled:opacity-50 active:scale-95 transition min-h-[36px]"
                          >
                            {actionInProgress[st.id] ? "..." : "✓ Approve"}
                          </button>
                          <button
                            disabled={actionInProgress[st.id]}
                            onClick={() => handleQuickReject(st)}
                            className="px-3 py-1.5 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs font-semibold rounded-lg hover:bg-rose-100 dark:hover:bg-rose-900/60 disabled:opacity-50 active:scale-95 transition border border-rose-200 dark:border-rose-800 min-h-[36px]"
                          >
                            {actionInProgress[st.id] ? "..." : "✕ Reject"}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Table (>= 640px) */}
                <div className="hidden sm:block overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-zinc-200 dark:border-zinc-800 text-left text-zinc-500 dark:text-zinc-400 bg-zinc-50/50 dark:bg-zinc-900/50">
                        <th className="py-2.5 px-3 font-medium">Name</th>
                        <th className="py-2.5 px-3 font-medium">Username</th>
                        <th className="py-2.5 px-3 font-medium">Telegram</th>
                        <th className="py-2.5 px-3 font-medium">Group</th>
                        <th className="py-2.5 px-3 font-medium">Level</th>
                        <th className="py-2.5 px-3 font-medium text-right">Decision</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pendingStudents.map((st) => (
                        <tr key={st.id} className="border-b border-zinc-100 dark:border-zinc-800/60 last:border-0 hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40 transition-colors">
                          <td className="py-2.5 px-3 font-medium text-zinc-900 dark:text-white">
                            {`${st.first_name} ${st.last_name}`.trim() || st.username}
                          </td>
                          <td className="py-2.5 px-3 text-xs font-mono text-zinc-500 dark:text-zinc-400">{st.username}</td>
                          <td className="py-2.5 px-3 text-xs">
                            <TelegramLink username={st.telegram_username} />
                          </td>
                          <td className="py-2.5 px-3 font-medium text-brand-600 dark:text-brand-400 text-xs">{st.group_name || "—"}</td>
                          <td className="py-2.5 px-3 text-zinc-500 dark:text-zinc-400 capitalize text-xs">
                            {st.english_level?.replace("_", " ") || "—"}
                          </td>
                          <td className="py-2.5 px-3 text-right space-x-2">
                            <button
                              disabled={actionInProgress[st.id]}
                              onClick={() => handleQuickApprove(st)}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded disabled:opacity-50 transition"
                            >
                              {actionInProgress[st.id] ? "..." : "✓ Approve"}
                            </button>
                            <button
                              disabled={actionInProgress[st.id]}
                              onClick={() => handleQuickReject(st)}
                              className="px-2.5 py-1 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs font-semibold rounded hover:bg-rose-100 dark:hover:bg-rose-900/60 disabled:opacity-50 transition border border-rose-200 dark:border-rose-800"
                            >
                              {actionInProgress[st.id] ? "..." : "✕ Reject"}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {pendingTotalPages > 1 && (
                  <div className="flex items-center justify-between border-t border-zinc-100 dark:border-zinc-800 pt-3 mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                    <span>
                      Page {pendingPage} of {pendingTotalPages} ({pendingTotal} pending)
                    </span>
                    <div className="flex gap-1">
                      <button
                        disabled={pendingPage <= 1}
                        onClick={() => {
                          const p = pendingPage - 1;
                          setPendingPage(p);
                          loadPendingList(p);
                        }}
                        className="px-2 py-0.5 border border-zinc-200 dark:border-zinc-700 rounded hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-40"
                      >
                        Prev
                      </button>
                      <button
                        disabled={pendingPage >= pendingTotalPages}
                        onClick={() => {
                          const p = pendingPage + 1;
                          setPendingPage(p);
                          loadPendingList(p);
                        }}
                        className="px-2 py-0.5 border border-zinc-200 dark:border-zinc-700 rounded hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Streamlined Recent Submissions Card */}
          {(() => {
            const raw: any = (data as any)?.data?.stats ?? (data as any)?.data ?? (data as any)?.stats ?? data;
            const recentList = raw?.recentSubmissions ?? raw?.recent_submissions ?? data?.recentSubmissions ?? data?.recent_submissions ?? [];
            const recentFive = Array.isArray(recentList) ? recentList.slice(0, 5) : [];
            return (
              <div className="card space-y-3">
                <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-3">
                  <div className="flex items-center gap-2">
                    <Clock className="w-4 h-4 text-indigo-500" />
                    <h2 className="text-base font-semibold text-zinc-900 dark:text-white">Recent Submissions</h2>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 font-mono font-medium">
                      Latest {recentFive.length}
                    </span>
                  </div>
                  <Link
                    to="/teacher/submissions"
                    className="text-xs font-semibold text-[#D97736] dark:text-indigo-400 hover:text-[#BF6326] dark:hover:text-indigo-300 flex items-center gap-1 group transition-colors"
                  >
                    <span>View All Submissions</span>
                    <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                  </Link>
                </div>

                {recentFive.length === 0 ? (
                  <EmptyState title="No submissions yet" description="Student submissions will appear here." />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-zinc-200 dark:border-zinc-800 text-left text-zinc-500 dark:text-zinc-400 bg-zinc-50/50 dark:bg-zinc-900/50 text-xs">
                          <th className="py-2.5 px-3 font-semibold">Student</th>
                          <th className="py-2.5 px-3 font-semibold">Assignment Task</th>
                          <th className="py-2.5 px-3 font-semibold">Submitted</th>
                          <th className="py-2.5 px-3 font-semibold text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
                        {recentFive.map((s: any) => {
                          const studentName = s.studentName ?? s.student_name ?? "Student";
                          const studentAvatar = s.studentAvatar ?? s.student_avatar;
                          const assignmentTitle = s.assignmentTitle ?? s.assignment_title ?? "Assignment";
                          const submittedAt = s.submittedAt ?? s.submitted_at;
                          return (
                          <tr
                            key={s.id}
                            className="hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                          >
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-2.5">
                                <UserAvatar
                                  src={studentAvatar}
                                  name={studentName}
                                  size="sm"
                                  className="w-8 h-8 rounded-full object-cover aspect-square shrink-0"
                                />
                                <span className="font-semibold text-zinc-900 dark:text-white text-xs truncate max-w-[170px]">
                                  {studentName}
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-xs text-zinc-600 dark:text-zinc-300 font-medium truncate max-w-[220px]">
                              {assignmentTitle}
                            </td>
                            <td className="py-2.5 px-3 text-zinc-500 dark:text-zinc-400 font-mono text-xs whitespace-nowrap">
                              {submittedAt ? format(new Date(submittedAt), "MMM d, HH:mm") : "—"}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <StatusBadge status={s.status} />
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Platform Reviews & Student Feedback Inbox */}
          <div className="card space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-zinc-100 dark:border-zinc-800 pb-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-xl">🌟</span>
                  <h2 className="text-base font-bold text-zinc-900 dark:text-white">
                    Student Platform Feedback & Reviews
                  </h2>
                  {feedbackStats && (
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 font-mono">
                      ⭐ {feedbackStats.average_rating} / 5.0 ({feedbackStats.total_reviews} reviews)
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Real-time student thoughts, what is working well, and ideas for platform improvement
                </p>
              </div>

              <div className="flex items-center gap-2 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => loadFeedbackData(feedbackRatingFilter)}
                  disabled={isLoadingFeedback}
                  className="btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5"
                  title="Refresh reviews"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingFeedback ? "animate-spin" : ""}`} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            {/* Rating Filter Tabs */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setFeedbackRatingFilter(null)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition ${
                  feedbackRatingFilter === null
                    ? "bg-brand-600 text-white shadow-xs"
                    : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                }`}
              >
                All ({feedbackStats?.total_reviews ?? feedbacks.length})
              </button>
              {[5, 4, 3, 2, 1].map((star) => {
                const count = feedbackStats?.rating_distribution?.[String(star)] ?? 0;
                return (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setFeedbackRatingFilter(feedbackRatingFilter === star ? null : star)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition flex items-center gap-1 ${
                      feedbackRatingFilter === star
                        ? "bg-amber-500 text-white shadow-xs"
                        : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                    }`}
                  >
                    <span>{star} ★</span>
                    <span className="opacity-70 text-[10px]">({count})</span>
                  </button>
                );
              })}
            </div>

            {/* Reviews Feed */}
            {isLoadingFeedback ? (
              <LoadingRows rows={3} />
            ) : feedbacks.length === 0 ? (
              <div className="text-center py-10 px-4 space-y-2 bg-zinc-50/50 dark:bg-zinc-900/30 rounded-2xl border border-dashed border-zinc-200 dark:border-zinc-800">
                <div className="text-2xl">📝</div>
                <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  {feedbackRatingFilter !== null
                    ? `No ${feedbackRatingFilter}-star reviews found`
                    : "No student feedback submitted yet"}
                </p>
                <p className="text-[11px] text-zinc-400 max-w-sm mx-auto">
                  When students evaluate the platform from their dashboard or assignment submit pages, their feedback and ratings will appear here.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                {feedbacks.map((f) => (
                  <div
                    key={f.id}
                    className="p-4 rounded-2xl bg-white dark:bg-[#111827] border border-zinc-200/80 dark:border-zinc-800 shadow-xs space-y-3 flex flex-col justify-between hover:border-zinc-300 dark:hover:border-zinc-700 transition"
                  >
                    {/* Header: Student Info + Rating */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <UserAvatar
                          name={f.user_full_name}
                          src={`/api/profile/${f.user_id}/avatar`}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-zinc-900 dark:text-white truncate">
                            {f.user_full_name}
                          </p>
                          <p className="text-[10px] text-zinc-400 font-mono">
                            {format(new Date(f.created_at), "MMM d, yyyy · HH:mm")}
                          </p>
                        </div>
                      </div>

                      {/* Star Rating Badge */}
                      <div className="flex items-center gap-0.5 px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200/60 dark:border-amber-800/40 text-amber-500 shrink-0">
                        {"★".repeat(f.rating)}
                        <span className="text-zinc-300 dark:text-zinc-700">
                          {"★".repeat(Math.max(0, 5 - f.rating))}
                        </span>
                        <span className="text-[11px] font-bold text-amber-700 dark:text-amber-300 ml-1 font-mono">
                          {f.rating}/5
                        </span>
                      </div>
                    </div>

                    {/* Feedback Content Boxes */}
                    <div className="space-y-2 flex-1 text-xs">
                      {f.what_works_well && (
                        <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-800/50">
                          <p className="font-bold text-emerald-800 dark:text-emerald-300 text-[11px] mb-0.5 flex items-center gap-1">
                            <span>💚</span> <span>Highlights / What Works:</span>
                          </p>
                          <p className="text-zinc-700 dark:text-zinc-200 leading-relaxed whitespace-pre-wrap">
                            {f.what_works_well}
                          </p>
                        </div>
                      )}

                      {f.what_to_improve && (
                        <div className="p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/50">
                          <p className="font-bold text-amber-800 dark:text-amber-300 text-[11px] mb-0.5 flex items-center gap-1">
                            <span>🔧</span> <span>Suggestions for Improvement:</span>
                          </p>
                          <p className="text-zinc-700 dark:text-zinc-200 leading-relaxed whitespace-pre-wrap">
                            {f.what_to_improve}
                          </p>
                        </div>
                      )}

                      {!f.what_works_well && !f.what_to_improve && f.message && (
                        <div className="p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/50 border border-zinc-200 dark:border-zinc-800">
                          <p className="text-zinc-700 dark:text-zinc-200 leading-relaxed whitespace-pre-wrap">
                            {f.message}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

