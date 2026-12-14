import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  XCircle,
  Filter,
  Plus,
  Loader2,
  RefreshCw,
  FileUp,
  BookOpen,
  Headphones,
  Mic,
  PenTool,
} from "lucide-react";
import toast from "react-hot-toast";
import { listGroups, getGroupDetail, createAssignment } from "@/services/lmsService";
import { Group, GroupDetailOut } from "@/types";
import { CreateWritingMockModal } from "@/components/CreateWritingMockModal";

type SkillKey = "all" | "writing" | "reading" | "listening" | "speaking";
type StatusFilter = "all" | "completed" | "not_completed";
type HubTab = "tracker" | "create";

function detectSkill(title: string): Exclude<SkillKey, "all"> | "other" {
  const t = (title || "").toLowerCase();
  if (t.includes("writ") || t.includes("essay") || t.includes("task 1") || t.includes("task 2") || t.includes("challenge")) {
    return "writing";
  }
  if (t.includes("read") || t.includes("passage")) {
    return "reading";
  }
  if (t.includes("listen") || t.includes("audio") || t.includes("podcast")) {
    return "listening";
  }
  if (t.includes("speak") || t.includes("voice") || t.includes("oral") || t.includes("cue card")) {
    return "speaking";
  }
  return "other";
}

export default function TeacherCompletionHubPage() {
  const [activeTab, setActiveTab] = useState<HubTab>("tracker");
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>("");
  const [groupDetail, setGroupDetail] = useState<GroupDetailOut | null>(null);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [skillFilter, setSkillFilter] = useState<SkillKey>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [mockModalOpen, setMockModalOpen] = useState(false);

  // Quick Challenge / Mock Creator state
  const [taskCategory, setTaskCategory] = useState<"writing" | "reading" | "listening" | "speaking">("writing");
  const [isMockMode, setIsMockMode] = useState<boolean>(true);
  const [mockTimed, setMockTimed] = useState<boolean>(true);
  const [mockDurationMinutes, setMockDurationMinutes] = useState<number>(40);
  const [newTitle, setNewTitle] = useState("");
  const [newInstructions, setNewInstructions] = useState("");
  const [newDeadline, setNewDeadline] = useState(() => {
    const d = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 16);
  });
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setLoadingGroups(true);
    listGroups(false)
      .then((list) => {
        const active = (list || []).filter((g) => g.is_active !== false);
        setGroups(active);
        if (active.length > 0 && !selectedGroupId) {
          setSelectedGroupId(active[0].id);
        }
      })
      .catch(() => toast.error("Guruhlarni yuklab bo'lmadi."))
      .finally(() => setLoadingGroups(false));
  }, []);

  const loadDetail = (gid: string) => {
    if (!gid) return;
    setLoadingDetail(true);
    getGroupDetail(gid)
      .then(setGroupDetail)
      .catch(() => toast.error("Guruh ma'lumotlarini yuklab bo'lmadi."))
      .finally(() => setLoadingDetail(false));
  };

  useEffect(() => {
    if (selectedGroupId) {
      loadDetail(selectedGroupId);
    }
  }, [selectedGroupId]);

  const matchingAssignments = useMemo(() => {
    if (!groupDetail?.assignments) return [];
    if (skillFilter === "all") return groupDetail.assignments;
    return groupDetail.assignments.filter((a) => detectSkill(a.title) === skillFilter);
  }, [groupDetail, skillFilter]);

  const studentRows = useMemo(() => {
    if (!groupDetail?.students) return [];
    const targetIds = new Set(matchingAssignments.map((a) => a.id));
    return groupDetail.students
      .map((st) => {
        const relevant = (st.assignments || []).filter((a) => targetIds.has(a.assignment_id));
        const completed = relevant.filter(
          (a) => a.status && ["submitted", "graded", "late", "approved", "completed"].includes(a.status.toLowerCase())
        );
        const missing = relevant.filter(
          (a) => !a.status || !["submitted", "graded", "late", "approved", "completed"].includes(a.status.toLowerCase())
        );
        const isFullyCompleted = relevant.length > 0 && missing.length === 0;
        return {
          student: st,
          total: relevant.length,
          completedCount: completed.length,
          missingTitles: missing.map((m) => m.title),
          isFullyCompleted,
        };
      })
      .filter((row) => {
        if (statusFilter === "completed") return row.isFullyCompleted;
        if (statusFilter === "not_completed") return !row.isFullyCompleted;
        return true;
      });
  }, [groupDetail, matchingAssignments, statusFilter]);

  const completedStudentsCount = studentRows.filter((r) => r.isFullyCompleted).length;
  const missingStudentsCount = studentRows.length - completedStudentsCount;

  const handleQuickCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedGroupId || !newTitle.trim()) {
      toast.error("Guruh va topshiriq nomini kiriting.");
      return;
    }
    setCreating(true);
    try {
      const formData = new FormData();
      formData.append("group_id", selectedGroupId);
      formData.append("title", newTitle.trim());
      const blocks: any[] = [
        {
          id: "main_prompt",
          type: taskCategory,
          subType: "text",
          content: newInstructions.trim() || newTitle.trim(),
        },
      ];
      if (isMockMode) {
        blocks.push({
          type: "ielts_writing_mock",
          is_writing_mock: taskCategory === "writing",
          mock_timed: mockTimed,
          mock_duration_minutes: mockTimed ? Math.max(5, Math.min(180, Number(mockDurationMinutes) || 40)) : null,
          instructions: newInstructions.trim() || newTitle.trim(),
        });
      }
      formData.append("description", JSON.stringify(blocks));
      formData.append("deadline", new Date(newDeadline).toISOString());
      formData.append("status", "published");
      if (attachedFile) {
        formData.append("file", attachedFile);
      }
      await createAssignment(formData);
      toast.success("Topshiriq / Test muvaffaqiyatli yaratildi!");
      setNewTitle("");
      setNewInstructions("");
      setAttachedFile(null);
      loadDetail(selectedGroupId);
      setActiveTab("tracker");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Yaratib bo'lmadi.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6 pb-8">
      {/* Header & Mode Switcher */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">
            Skill Completion Tracker &amp; Challenge Hub
          </h1>
          <p className="text-xs sm:text-sm text-[#5A626A] mt-0.5">
            Writing, Reading, Listening va Speaking bo&apos;yicha kim bajargan va kim bajarmaganini bir sahifada kuzating hamda yangi test/challenge joylang.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("tracker")}
            className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-bold transition ${
              activeTab === "tracker"
                ? "bg-[#D97736] text-white"
                : "bg-[#EFEAE0] text-[#1F242B] hover:bg-[#E5DEC9]"
            }`}
          >
            Completion Tracker
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("create")}
            className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition ${
              activeTab === "create"
                ? "bg-[#D97736] text-white"
                : "bg-[#EFEAE0] text-[#1F242B] hover:bg-[#E5DEC9]"
            }`}
          >
            <Plus className="w-4 h-4" />
            Add Challenge / Test
          </button>
        </div>
      </div>

      {/* Group Selector Bar */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <Filter className="w-4 h-4 text-[#D97736] shrink-0" />
          <select
            value={selectedGroupId}
            onChange={(e) => setSelectedGroupId(e.target.value)}
            disabled={loadingGroups}
            className="min-h-[44px] px-3.5 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-sm font-semibold text-[#1F242B] min-w-[200px]"
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} ({g.student_count} students)
              </option>
            ))}
          </select>

          {activeTab === "tracker" && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(["all", "writing", "reading", "listening", "speaking"] as SkillKey[]).map((sk) => (
                <button
                  key={sk}
                  type="button"
                  onClick={() => setSkillFilter(sk)}
                  className={`min-h-[40px] px-3 rounded-xl text-xs font-bold capitalize border transition ${
                    skillFilter === sk
                      ? "bg-[#D97736] text-white border-[#D97736]"
                      : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
                  }`}
                >
                  {sk}
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => loadDetail(selectedGroupId)}
          className="min-h-[40px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] text-xs font-semibold text-[#1F242B] inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingDetail ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* TAB 1: WHO COMPLETED VS WHO DIDN'T */}
      {activeTab === "tracker" && (
        <div className="space-y-4">
          {/* Summary Strip + Status Toggle */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => setStatusFilter("all")}
              className={`rounded-2xl border p-4 text-left bg-[#FFFFFF] transition ${
                statusFilter === "all" ? "border-[#D97736] ring-2 ring-[#D97736]/20" : "border-[#E5DEC9]"
              }`}
            >
              <p className="text-xs font-semibold text-[#5A626A] uppercase">Tasks in Filter</p>
              <p className="text-2xl font-bold text-[#1F242B] mt-1">{matchingAssignments.length}</p>
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter("completed")}
              className={`rounded-2xl border p-4 text-left bg-[#EEF5F0] transition ${
                statusFilter === "completed" ? "border-[#3F7A5E] ring-2 ring-[#3F7A5E]/25" : "border-[#C5DBCC]"
              }`}
            >
              <p className="text-xs font-semibold text-[#3F7A5E] uppercase">Completed (All Done)</p>
              <p className="text-2xl font-bold text-[#3F7A5E] mt-1">{completedStudentsCount}</p>
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter("not_completed")}
              className={`rounded-2xl border p-4 text-left bg-[#FDF1E8] transition ${
                statusFilter === "not_completed" ? "border-[#D97736] ring-2 ring-[#D97736]/25" : "border-[#E5DEC9]"
              }`}
            >
              <p className="text-xs font-semibold text-[#BF6326] uppercase">Not Completed Yet</p>
              <p className="text-2xl font-bold text-[#BF6326] mt-1">{missingStudentsCount}</p>
            </button>
          </div>

          {loadingDetail ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#5A626A]">
              <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
              <span>Yuklanmoqda...</span>
            </div>
          ) : matchingAssignments.length === 0 ? (
            <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-8 text-center text-sm text-[#5A626A]">
              Bu guruhda tanlangan bo&apos;lim ({skillFilter}) bo&apos;yicha hali topshiriq yo&apos;q.
            </div>
          ) : (
            <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] overflow-hidden">
              <div className="divide-y divide-[#E5DEC9]">
                {studentRows.map((row) => (
                  <div
                    key={row.student.student_id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#F7F4EE]/60 transition"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-[#1F242B]">
                          {row.student.full_name}
                        </span>
                        <span className="text-xs font-mono text-[#5A626A]">
                          {row.completedCount} / {row.total}
                        </span>
                      </div>
                      {row.missingTitles.length > 0 && (
                        <p className="text-xs text-[#5A626A] truncate max-w-xl">
                          Missing: {row.missingTitles.join(" · ")}
                        </p>
                      )}
                    </div>

                    <div className="shrink-0">
                      {row.isFullyCompleted ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Qilgan (Completed)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[#FDF1E8] text-[#BF6326] border border-[#E5DEC9]">
                          <XCircle className="w-3.5 h-3.5" />
                          Qilmagan ({row.missingTitles.length} ta qoldi)
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: CHALLENGE, FILES & TESTS CREATOR */}
      {activeTab === "create" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E5DEC9]">
            <div>
              <h2 className="text-base font-bold text-[#1F242B]">
                Add Writing Challenge, Reading/Listening Test, or File
              </h2>
              <p className="text-xs text-[#5A626A]">
                Tanlangan guruhga yangi topshiriq, audio/PDF/rasm yoki HTML Writing Mock joylang.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMockModalOpen(true)}
              className="min-h-[44px] px-4 rounded-xl bg-[#EFEAE0] hover:bg-[#E5DEC9] text-[#1F242B] text-xs font-bold border border-[#E5DEC9]"
            >
              + Create Full HTML IELTS Mock
            </button>
          </div>

          <form onSubmit={handleQuickCreate} className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { key: "writing" as const, label: "Writing / Challenge", icon: PenTool },
                { key: "reading" as const, label: "Reading Test", icon: BookOpen },
                { key: "listening" as const, label: "Listening Test", icon: Headphones },
                { key: "speaking" as const, label: "Speaking Task", icon: Mic },
              ].map((cat) => {
                const Icon = cat.icon;
                return (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => setTaskCategory(cat.key)}
                    className={`min-h-[44px] px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                      taskCategory === cat.key
                        ? "bg-[#D97736] text-white border-[#D97736]"
                        : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9]"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{cat.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">Title (e.g. Writing Challenge Day 1 / Listening Test 2) *</label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Writing Challenge Day 1 — Bar Chart"
                  className="input"
                />
              </div>
              <div>
                <label className="label">Deadline *</label>
                <input
                  type="datetime-local"
                  required
                  value={newDeadline}
                  onChange={(e) => setNewDeadline(e.target.value)}
                  className="input"
                />
              </div>
            </div>

            {/* Mock Mode & Timer Control (Timed vs Untimed) */}
            <div className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-[#1F242B] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isMockMode}
                    onChange={(e) => setIsMockMode(e.target.checked)}
                    className="rounded border-[#E5DEC9] text-[#D97736] focus:ring-[#D97736]"
                  />
                  <span>Publish as IELTS Mock / Exam (Locked Exam Atmosphere)</span>
                </label>

                {isMockMode && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setMockTimed(true)}
                      className={`min-h-[36px] px-3 rounded-lg text-xs font-bold border transition ${
                        mockTimed
                          ? "bg-[#D97736] text-white border-[#D97736]"
                          : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9]"
                      }`}
                    >
                      Timed
                    </button>
                    <button
                      type="button"
                      onClick={() => setMockTimed(false)}
                      className={`min-h-[36px] px-3 rounded-lg text-xs font-bold border transition ${
                        !mockTimed
                          ? "bg-[#3F7A5E] text-white border-[#3F7A5E]"
                          : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9]"
                      }`}
                    >
                      Untimed
                    </button>
                  </div>
                )}
              </div>

              {isMockMode && mockTimed && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-xs font-semibold text-[#5A626A]">Exam Duration (minutes):</span>
                  {[20, 30, 40, 60].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => setMockDurationMinutes(mins)}
                      className={`min-h-[34px] px-2.5 rounded-lg text-xs font-bold border ${
                        mockDurationMinutes === mins
                          ? "bg-[#1F242B] text-white border-[#1F242B]"
                          : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9]"
                      }`}
                    >
                      {mins}m
                    </button>
                  ))}
                  <input
                    type="number"
                    min={5}
                    max={180}
                    value={mockDurationMinutes}
                    onChange={(e) => setMockDurationMinutes(Number(e.target.value) || 40)}
                    className="w-20 min-h-[34px] px-2.5 rounded-lg border border-[#E5DEC9] bg-[#FFFFFF] text-xs font-bold text-[#1F242B]"
                  />
                </div>
              )}
            </div>

            <div>
              <label className="label">Prompt / Instructions</label>
              <textarea
                rows={4}
                value={newInstructions}
                onChange={(e) => setNewInstructions(e.target.value)}
                placeholder="Write the question prompt or instructions here..."
                className="w-full p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
              />
            </div>

            <div>
              <label className="label">Attach Test File (HTML, Audio MP3/M4A, PDF, or Worksheet Image)</label>
              <label className="min-h-[44px] px-4 py-3 rounded-xl border border-dashed border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] flex items-center justify-between gap-2 cursor-pointer text-xs font-semibold text-[#1F242B]">
                <span className="inline-flex items-center gap-2 truncate">
                  <FileUp className="w-4 h-4 text-[#D97736] shrink-0" />
                  {attachedFile ? attachedFile.name : "Choose file (optional)..."}
                </span>
                <input
                  type="file"
                  className="hidden"
                  onChange={(e) => setAttachedFile(e.target.files?.[0] || null)}
                />
              </label>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={creating}
                className="btn-primary px-6"
              >
                {creating && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Publish to Group</span>
              </button>
            </div>
          </form>
        </div>
      )}

      <CreateWritingMockModal
        open={mockModalOpen}
        onClose={() => setMockModalOpen(false)}
        groups={groups}
        onCreated={() => {
          setMockModalOpen(false);
          if (selectedGroupId) loadDetail(selectedGroupId);
        }}
      />
    </div>
  );
}
