import { FormEvent, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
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
  ShieldCheck,
  Clock,
  Trophy,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import {
  listGroups,
  getGroupDetail,
  createAssignment,
  getAssignment,
  updateAssignmentInPlace,
  deleteAssignment,
  setAssignmentExplanationVideoLink,
  uploadAssignmentExplanationVideo,
} from "@/services/lmsService";
import { Group, GroupAssignmentHeader, GroupDetailOut } from "@/types";
import { CreateWritingMockModal } from "@/components/CreateWritingMockModal";

type SkillKey = "all" | "writing" | "reading" | "listening" | "speaking";
type StatusFilter = "all" | "completed" | "not_completed";
type HubTab = "challenges" | "mocks" | "skills" | "create";
type CreateMode = "challenge" | "mock" | "lr_practice";

const COMPLETED_STATUSES = new Set(["submitted", "graded", "late", "approved", "completed"]);

function isChallengeHeader(a: GroupAssignmentHeader): boolean {
  return Boolean(a.is_challenge === true || (a.title || "").toLowerCase().includes("challenge"));
}

function isMockHeader(a: GroupAssignmentHeader): boolean {
  if (isChallengeHeader(a)) return false;
  return Boolean(a.is_mock === true || (a.title || "").toLowerCase().includes("mock"));
}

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
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = ((): HubTab => {
    const t = searchParams.get("tab");
    if (t === "challenges" || t === "mocks" || t === "skills" || t === "create") return t;
    return "challenges";
  })();

  const [activeTab, setActiveTab] = useState<HubTab>(initialTab);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>("");
  const [groupDetail, setGroupDetail] = useState<GroupDetailOut | null>(null);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [skillFilter, setSkillFilter] = useState<SkillKey>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [mockModalOpen, setMockModalOpen] = useState(false);

  // Creator state (strictly separated: Writing Challenge vs IELTS Mock Exam)
  const [createMode, setCreateMode] = useState<CreateMode>("challenge");
  const [taskCategory, setTaskCategory] = useState<"writing" | "reading" | "listening" | "speaking">("writing");
  const [mockTimed, setMockTimed] = useState<boolean>(true);
  const [mockDurationMinutes, setMockDurationMinutes] = useState<number>(40);
  const [newTitle, setNewTitle] = useState("");
  const [newInstructions, setNewInstructions] = useState("");
  const [newDeadline, setNewDeadline] = useState(() => {
    const d = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 16);
  });
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [lrQuestionsText, setLrQuestionsText] = useState("");
  const [lrVideoLink, setLrVideoLink] = useState("");
  const [lrVideoFile, setLrVideoFile] = useState<File | null>(null);
  const [creating, setCreating] = useState(false);

  // Edit & Delete state for Challenges / Mocks
  const [editingHeader, setEditingHeader] = useState<GroupAssignmentHeader | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDeadline, setEditDeadline] = useState("");
  const [editInstructions, setEditInstructions] = useState("");
  const [editTimed, setEditTimed] = useState(true);
  const [editDurationMinutes, setEditDurationMinutes] = useState(40);
  const [editRawBlocks, setEditRawBlocks] = useState<any[]>([]);
  const [loadingEdit, setLoadingEdit] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const openEditModal = async (header: GroupAssignmentHeader) => {
    setEditingHeader(header);
    setEditTitle(header.title || "");
    try {
      const d = new Date(header.deadline);
      setEditDeadline(!isNaN(d.getTime()) ? d.toISOString().slice(0, 16) : "");
    } catch {
      setEditDeadline("");
    }
    setEditTimed(header.mock_timed !== false);
    setEditDurationMinutes(header.mock_duration_minutes || 40);
    setEditInstructions("");
    setEditRawBlocks([]);
    setLoadingEdit(true);
    try {
      const full = await getAssignment(header.id);
      if (full?.description) {
        try {
          const parsed = JSON.parse(full.description);
          const blocks = Array.isArray(parsed) ? parsed : [parsed];
          setEditRawBlocks(blocks);
          const promptBlock = blocks.find((b: any) => b?.id === "main_prompt" || b?.content || b?.instructions);
          if (promptBlock) {
            setEditInstructions(String(promptBlock.content || promptBlock.instructions || ""));
          }
        } catch {
          setEditInstructions(full.description);
        }
      }
    } catch {
      // keep basic fields editable even if full description fetch fails
    } finally {
      setLoadingEdit(false);
    }
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingHeader || !editTitle.trim() || !editDeadline) {
      toast.error("Nom va deadline kiriting.");
      return;
    }
    setSavingEdit(true);
    try {
      const isChal = isChallengeHeader(editingHeader);
      const nextBlocks: any[] =
        editRawBlocks.length > 0
          ? editRawBlocks.map((blk) => {
              if (!blk || typeof blk !== "object") return blk;
              if (blk.id === "main_prompt") {
                return { ...blk, content: editInstructions.trim() || editTitle.trim() };
              }
              if (blk.type === "writing_challenge" || blk.is_challenge === true) {
                return { ...blk, instructions: editInstructions.trim() || editTitle.trim() };
              }
              if (
                blk.type === "ielts_writing_mock" ||
                blk.type === "ielts_mock" ||
                blk.is_mock === true ||
                blk.is_writing_mock === true
              ) {
                return {
                  ...blk,
                  mock_timed: editTimed,
                  mock_duration_minutes: editTimed
                    ? Math.max(5, Math.min(180, Number(editDurationMinutes) || 40))
                    : null,
                  instructions: editInstructions.trim() || editTitle.trim(),
                };
              }
              return blk;
            })
          : [
              {
                id: "main_prompt",
                type: "writing",
                subType: "text",
                content: editInstructions.trim() || editTitle.trim(),
              },
              isChal
                ? {
                    type: "writing_challenge",
                    is_challenge: true,
                    instructions: editInstructions.trim() || editTitle.trim(),
                  }
                : {
                    type: "ielts_mock",
                    is_mock: true,
                    mock_timed: editTimed,
                    mock_duration_minutes: editTimed
                      ? Math.max(5, Math.min(180, Number(editDurationMinutes) || 40))
                      : null,
                    instructions: editInstructions.trim() || editTitle.trim(),
                  },
            ];

      const formData = new FormData();
      formData.append("title", editTitle.trim());
      formData.append("description", JSON.stringify(nextBlocks));
      formData.append("deadline", new Date(editDeadline).toISOString());
      formData.append("status", editingHeader.status || "published");

      await updateAssignmentInPlace(editingHeader.id, formData);
      toast.success("O'zgarishlar saqlandi!");
      setEditingHeader(null);
      if (selectedGroupId) loadDetail(selectedGroupId);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Saqlab bo'lmadi.");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteItem = async (header: GroupAssignmentHeader) => {
    const kind = isChallengeHeader(header) ? "Challenge" : "IELTS Mock";
    if (!window.confirm(`"${header.title}" (${kind}) ni butunlay o'chirmoqchimisiz?`)) return;
    setDeletingId(header.id);
    try {
      await deleteAssignment(header.id);
      toast.success(`${kind} o'chirildi.`);
      if (selectedGroupId) loadDetail(selectedGroupId);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "O'chirib bo'lmadi.");
    } finally {
      setDeletingId(null);
    }
  };

  const switchTab = (tab: HubTab) => {
    setActiveTab(tab);
    setStatusFilter("all");
    setSearchParams({ tab }, { replace: true });
  };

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

  const challengeAssignments = useMemo(
    () => (groupDetail?.assignments || []).filter(isChallengeHeader),
    [groupDetail]
  );

  const mockAssignments = useMemo(
    () => (groupDetail?.assignments || []).filter(isMockHeader),
    [groupDetail]
  );

  const regularSkillAssignments = useMemo(() => {
    const regular = (groupDetail?.assignments || []).filter(
      (a) => !isChallengeHeader(a) && !isMockHeader(a)
    );
    if (skillFilter === "all") return regular;
    return regular.filter((a) => detectSkill(a.title) === skillFilter);
  }, [groupDetail, skillFilter]);

  const activeScopeAssignments = useMemo(() => {
    if (activeTab === "challenges") return challengeAssignments;
    if (activeTab === "mocks") return mockAssignments;
    return regularSkillAssignments;
  }, [activeTab, challengeAssignments, mockAssignments, regularSkillAssignments]);

  const studentRows = useMemo(() => {
    if (!groupDetail?.students) return [];
    const targetIds = new Set(activeScopeAssignments.map((a) => a.id));
    return groupDetail.students
      .map((st) => {
        const relevant = (st.assignments || []).filter((a) => targetIds.has(a.assignment_id));
        const completed = relevant.filter(
          (a) => a.status && COMPLETED_STATUSES.has(a.status.toLowerCase())
        );
        const missing = relevant.filter(
          (a) => !a.status || !COMPLETED_STATUSES.has(a.status.toLowerCase())
        );
        const isFullyCompleted = relevant.length > 0 && missing.length === 0;
        const gradedScores = completed
          .map((c) => c.score)
          .filter((sc): sc is number => typeof sc === "number");
        const avgScore =
          gradedScores.length > 0
            ? (gradedScores.reduce((acc, v) => acc + v, 0) / gradedScores.length).toFixed(1)
            : null;
        return {
          student: st,
          total: relevant.length,
          completedCount: completed.length,
          missingTitles: missing.map((m) => m.title),
          completedTitles: completed.map((c) => c.title),
          avgScore,
          isFullyCompleted,
        };
      })
      .filter((row) => {
        if (statusFilter === "completed") return row.isFullyCompleted;
        if (statusFilter === "not_completed") return !row.isFullyCompleted;
        return true;
      });
  }, [groupDetail, activeScopeAssignments, statusFilter]);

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
      const rawTitle = newTitle.trim();
      const finalTitle =
        createMode === "challenge" && !rawTitle.toLowerCase().includes("challenge")
          ? `Writing Challenge — ${rawTitle}`
          : rawTitle;
      formData.append("title", finalTitle);

      const blocks: any[] = [
        {
          id: "main_prompt",
          type: createMode === "challenge" ? "writing" : taskCategory,
          subType: "text",
          content: newInstructions.trim() || finalTitle,
        },
      ];

      const parsedQuestions = lrQuestionsText
        .split(/\r?\n/)
        .map((ln) => ln.trim())
        .filter(Boolean)
        .map((ln, idx) => {
          const [qPart, aPart] = ln.split("|").map((p) => p.trim());
          return {
            id: `q_${idx + 1}`,
            prompt: qPart,
            ...(aPart ? { answer: aPart } : {}),
          };
        })
        .filter((q) => Boolean(q.prompt));

      if (createMode === "challenge") {
        blocks.push({
          type: "writing_challenge",
          is_challenge: true,
          instructions: newInstructions.trim() || finalTitle,
        });
      } else if (createMode === "lr_practice") {
        const lrSkill = taskCategory === "listening" ? "listening" : "reading";
        blocks.push({
          type: lrSkill === "listening" ? "listening_module" : "reading_module",
          passage: newInstructions.trim() || "",
          questions: parsedQuestions,
          mock_timed: false,
        });
      } else {
        blocks.push({
          type: taskCategory === "writing" ? "ielts_writing_mock" : "ielts_mock",
          is_mock: true,
          is_writing_mock: taskCategory === "writing",
          mock_timed: mockTimed,
          mock_duration_minutes: mockTimed
            ? Math.max(5, Math.min(180, Number(mockDurationMinutes) || 40))
            : null,
          instructions: newInstructions.trim() || finalTitle,
          ...(parsedQuestions.length > 0 ? { questions: parsedQuestions } : {}),
        });
      }

      formData.append("description", JSON.stringify(blocks));
      formData.append("deadline", new Date(newDeadline).toISOString());
      formData.append("status", "published");
      if (attachedFile) {
        formData.append("file", attachedFile);
      }

      const created = await createAssignment(formData);

      // Optional post-submission explanation video (link or compressed Backblaze B2 upload)
      if (created?.id) {
        if (lrVideoFile) {
          try {
            await uploadAssignmentExplanationVideo(created.id, lrVideoFile);
          } catch {
            toast.error("Topshiriq yaratildi, lekin video tahlil yuklanmadi.");
          }
        } else if (lrVideoLink.trim()) {
          try {
            await setAssignmentExplanationVideoLink(created.id, lrVideoLink.trim(), "Explanation Video");
          } catch {
            toast.error("Topshiriq yaratildi, lekin video havolasi saqlanmadi.");
          }
        }
      }

      toast.success(
        createMode === "challenge"
          ? "Writing Challenge muvaffaqiyatli yaratildi!"
          : createMode === "lr_practice"
            ? "Listening / Reading Practice muvaffaqiyatli yaratildi!"
            : "IELTS Mock muvaffaqiyatli yaratildi!"
      );
      setNewTitle("");
      setNewInstructions("");
      setLrQuestionsText("");
      setLrVideoLink("");
      setLrVideoFile(null);
      setAttachedFile(null);
      loadDetail(selectedGroupId);
      switchTab(
        createMode === "challenge"
          ? "challenges"
          : createMode === "lr_practice"
            ? "skills"
            : "mocks"
      );
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Yaratib bo'lmadi.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6 pb-8">
      {/* Header & Strict Section Switcher */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">
            Challenges, IELTS Mocks &amp; Skill Tracker
          </h1>
          <p className="text-xs sm:text-sm text-[#5A626A] mt-0.5">
            Challenge, Mock imtihonlar va oddiy uy vazifalari alohida ajratilgan — har biri bo&apos;yicha Qilgan / Qilmagan holatini aniq kuzating.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => switchTab("challenges")}
            className={`min-h-[44px] px-3.5 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition ${
              activeTab === "challenges"
                ? "bg-[#D97736] text-white"
                : "bg-[#EFEAE0] text-[#1F242B] hover:bg-[#E5DEC9]"
            }`}
          >
            <Trophy className="w-4 h-4" />
            <span>Challenges ({challengeAssignments.length})</span>
          </button>
          <button
            type="button"
            onClick={() => switchTab("mocks")}
            className={`min-h-[44px] px-3.5 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition ${
              activeTab === "mocks"
                ? "bg-[#D97736] text-white"
                : "bg-[#EFEAE0] text-[#1F242B] hover:bg-[#E5DEC9]"
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            <span>IELTS Mocks ({mockAssignments.length})</span>
          </button>
          <button
            type="button"
            onClick={() => switchTab("skills")}
            className={`min-h-[44px] px-3.5 rounded-xl text-xs sm:text-sm font-bold transition ${
              activeTab === "skills"
                ? "bg-[#D97736] text-white"
                : "bg-[#EFEAE0] text-[#1F242B] hover:bg-[#E5DEC9]"
            }`}
          >
            Skill Tracker
          </button>
          <button
            type="button"
            onClick={() => switchTab("create")}
            className={`min-h-[44px] px-3.5 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition ${
              activeTab === "create"
                ? "bg-[#3F7A5E] text-white"
                : "bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC] hover:bg-[#E2EFE6]"
            }`}
          >
            <Plus className="w-4 h-4" />
            <span>Add Challenge / Mock</span>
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

          {activeTab === "skills" && (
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

      {/* TRACKER TABS: CHALLENGES | IELTS MOCKS | SKILL TRACKER */}
      {activeTab !== "create" && (
        <div className="space-y-4">
          {/* Active items list strip for Challenges / Mocks */}
          {activeScopeAssignments.length > 0 && (activeTab === "challenges" || activeTab === "mocks") && (
            <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 space-y-2.5">
              <p className="text-xs font-bold uppercase tracking-wider text-[#5A626A]">
                {activeTab === "challenges"
                  ? "Faol Writing Challenge topshiriqlari"
                  : "Faol IELTS Mock imtihonlari"}
              </p>
              <div className="flex flex-wrap gap-2">
                {activeScopeAssignments.map((a) => (
                  <div
                    key={a.id}
                    className="inline-flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] text-xs font-semibold text-[#1F242B]"
                  >
                    <span>{a.title}</span>
                    {activeTab === "mocks" && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFFFFF] border border-[#E5DEC9] text-[10px] font-bold text-[#D97736]">
                        <Clock className="w-3 h-3" />
                        {a.mock_timed === false
                          ? "Untimed"
                          : `${a.mock_duration_minutes || 40}m`}
                      </span>
                    )}
                    <div className="inline-flex items-center gap-1 pl-1 border-l border-[#E5DEC9]">
                      <button
                        type="button"
                        onClick={() => openEditModal(a)}
                        title="Edit"
                        className="p-1.5 rounded-lg text-[#5A626A] hover:text-[#D97736] hover:bg-[#FFFFFF] transition"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === a.id}
                        onClick={() => handleDeleteItem(a)}
                        title="Delete"
                        className="p-1.5 rounded-lg text-[#5A626A] hover:text-rose-600 hover:bg-rose-50 disabled:opacity-50 transition"
                      >
                        {deletingId === a.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Summary Strip + Status Toggle */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => setStatusFilter("all")}
              className={`rounded-2xl border p-4 text-left bg-[#FFFFFF] transition ${
                statusFilter === "all" ? "border-[#D97736] ring-2 ring-[#D97736]/20" : "border-[#E5DEC9]"
              }`}
            >
              <p className="text-xs font-semibold text-[#5A626A] uppercase">
                {activeTab === "challenges"
                  ? "Challenge Tasks"
                  : activeTab === "mocks"
                    ? "IELTS Mocks"
                    : "Regular Tasks"}
              </p>
              <p className="text-2xl font-bold text-[#1F242B] mt-1">{activeScopeAssignments.length}</p>
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter("completed")}
              className={`rounded-2xl border p-4 text-left bg-[#EEF5F0] transition ${
                statusFilter === "completed" ? "border-[#3F7A5E] ring-2 ring-[#3F7A5E]/25" : "border-[#C5DBCC]"
              }`}
            >
              <p className="text-xs font-semibold text-[#3F7A5E] uppercase">Qilgan (Completed)</p>
              <p className="text-2xl font-bold text-[#3F7A5E] mt-1">{completedStudentsCount}</p>
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter("not_completed")}
              className={`rounded-2xl border p-4 text-left bg-[#FDF1E8] transition ${
                statusFilter === "not_completed" ? "border-[#D97736] ring-2 ring-[#D97736]/25" : "border-[#E5DEC9]"
              }`}
            >
              <p className="text-xs font-semibold text-[#BF6326] uppercase">Qilmagan (Not Completed)</p>
              <p className="text-2xl font-bold text-[#BF6326] mt-1">{missingStudentsCount}</p>
            </button>
          </div>

          {loadingDetail ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#5A626A]">
              <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
              <span>Yuklanmoqda...</span>
            </div>
          ) : activeScopeAssignments.length === 0 ? (
            <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-8 text-center space-y-3">
              <p className="text-sm font-bold text-[#1F242B]">
                {activeTab === "challenges"
                  ? "Bu guruhda hali Writing Challenge boshlanmagan."
                  : activeTab === "mocks"
                    ? "Bu guruhda hali IELTS Mock imtihoni joylanmagan."
                    : `Bu guruhda tanlangan bo'lim (${skillFilter}) bo'yicha oddiy topshiriq yo'q.`}
              </p>
              <p className="text-xs text-[#5A626A] max-w-md mx-auto">
                {activeTab === "challenges"
                  ? "Oddiy uy vazifalari bu yerga aralashtirilmaydi. Challenge boshlash uchun yangi Writing Challenge topshirig'ini qo'shing."
                  : activeTab === "mocks"
                    ? "IELTS Mock imtihonini taymerli yoki taymersiz qilib joylash uchun tugmani bosing."
                    : "Boshqa ko'nikmani tanlang yoki Assignments sahifasidan uy vazifasi qo'shing."}
              </p>
              {(activeTab === "challenges" || activeTab === "mocks") && (
                <button
                  type="button"
                  onClick={() => {
                    setCreateMode(activeTab === "challenges" ? "challenge" : "mock");
                    switchTab("create");
                  }}
                  className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>{activeTab === "challenges" ? "Birinchi Challenge ni yaratish" : "Birinchi IELTS Mock ni yaratish"}</span>
                </button>
              )}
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
                        {row.avgScore && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC] font-mono">
                            Avg: {row.avgScore}/10
                          </span>
                        )}
                      </div>
                      {row.missingTitles.length > 0 && (
                        <p className="text-xs text-[#5A626A] truncate max-w-xl">
                          Qilmagan: {row.missingTitles.join(" · ")}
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

      {/* TAB 4: DEDICATED CHALLENGE OR IELTS MOCK CREATOR */}
      {activeTab === "create" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E5DEC9]">
            <div>
              <h2 className="text-base font-bold text-[#1F242B]">
                {createMode === "challenge"
                  ? "Create Writing Challenge Task (Isolated from Regular Assignments)"
                  : "Publish Standalone IELTS Mock Exam"}
              </h2>
              <p className="text-xs text-[#5A626A]">
                {createMode === "challenge"
                  ? "Bu topshiriq faqat Challenge bo'limida ko'rinadi va oddiy Assignments ro'yxatiga aralashmaydi."
                  : "O'quvchilarga alohida IELTS Mocks bo'limida qulflangan taymerli (yoki taymersiz) real imtihon sifatida ko'rinadi."}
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

          {/* Strict Mode Toggle: Writing Challenge vs Listening/Reading Practice vs IELTS Mock */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => {
                setCreateMode("lr_practice");
                setTaskCategory("reading");
              }}
              className={`min-h-[48px] px-4 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition ${
                createMode === "lr_practice"
                  ? "bg-[#D97736] text-white border-[#D97736]"
                  : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9]"
              }`}
            >
              <Headphones className="w-4 h-4 shrink-0" />
              <span>Listening / Reading Practice</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCreateMode("challenge");
                setTaskCategory("writing");
              }}
              className={`min-h-[48px] px-4 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition ${
                createMode === "challenge"
                  ? "bg-[#D97736] text-white border-[#D97736]"
                  : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9]"
              }`}
            >
              <Trophy className="w-4 h-4 shrink-0" />
              <span>Writing Challenge (30-Day)</span>
            </button>
            <button
              type="button"
              onClick={() => setCreateMode("mock")}
              className={`min-h-[48px] px-4 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition ${
                createMode === "mock"
                  ? "bg-[#D97736] text-white border-[#D97736]"
                  : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9]"
              }`}
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Standalone IELTS Mock Exam</span>
            </button>
          </div>

          <form onSubmit={handleQuickCreate} className="space-y-4">
            {createMode === "lr_practice" && (
              <div className="grid grid-cols-2 gap-2">
                {[
                  { key: "reading" as const, label: "Reading Passage & Questions", icon: BookOpen },
                  { key: "listening" as const, label: "Listening Audio & Questions", icon: Headphones },
                ].map((cat) => {
                  const Icon = cat.icon;
                  return (
                    <button
                      key={cat.key}
                      type="button"
                      onClick={() => setTaskCategory(cat.key)}
                      className={`min-h-[44px] px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                        taskCategory === cat.key
                          ? "bg-[#1F242B] text-white border-[#1F242B]"
                          : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9]"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{cat.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {createMode === "mock" && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { key: "writing" as const, label: "Writing Mock", icon: PenTool },
                  { key: "reading" as const, label: "Reading Mock", icon: BookOpen },
                  { key: "listening" as const, label: "Listening Mock", icon: Headphones },
                  { key: "speaking" as const, label: "Speaking Mock", icon: Mic },
                ].map((cat) => {
                  const Icon = cat.icon;
                  return (
                    <button
                      key={cat.key}
                      type="button"
                      onClick={() => setTaskCategory(cat.key)}
                      className={`min-h-[44px] px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                        taskCategory === cat.key
                          ? "bg-[#1F242B] text-white border-[#1F242B]"
                          : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9]"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{cat.label}</span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">
                  {createMode === "challenge"
                    ? "Challenge Title (e.g. Writing Challenge Day 1 — Bar Chart) *"
                    : "Mock Title (e.g. IELTS Listening Mock #1) *"}
                </label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder={
                    createMode === "challenge"
                      ? "Writing Challenge Day 1 — Bar Chart"
                      : "IELTS Reading Mock #1"
                  }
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

            {/* Mock Timer Control (Timed vs Untimed) */}
            {createMode === "mock" && (
              <div className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1F242B]">
                    IELTS Mock Timer Mode (Locked for students when Timed)
                  </span>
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
                      Timed (Locked)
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
                </div>

                {mockTimed && (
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
            )}

            <div>
              <label className="label">
                {createMode === "lr_practice" && taskCategory === "reading"
                  ? "Reading Passage Text"
                  : "Prompt / Instructions"}
              </label>
              <textarea
                rows={createMode === "lr_practice" ? 6 : 4}
                value={newInstructions}
                onChange={(e) => setNewInstructions(e.target.value)}
                placeholder={
                  createMode === "lr_practice" && taskCategory === "reading"
                    ? "Paste the full Reading passage here..."
                    : "Write the question prompt or instructions here..."
                }
                className="w-full p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
              />
            </div>

            {(createMode === "lr_practice" || (createMode === "mock" && (taskCategory === "reading" || taskCategory === "listening"))) && (
              <>
                <div>
                  <label className="label">
                    Interactive Questions &amp; Answer Key (optional — 1 per line: Question | Correct Answer)
                  </label>
                  <textarea
                    rows={4}
                    value={lrQuestionsText}
                    onChange={(e) => setLrQuestionsText(e.target.value)}
                    placeholder={"The main cause of the migration was ______. | economic opportunity\nTrue or False: The project started in 2015. | False"}
                    className="w-full p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-xs sm:text-sm text-[#1F242B] font-mono focus:outline-none focus:ring-2 focus:ring-[#D97736]"
                  />
                </div>

                <div className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 space-y-3">
                  <p className="text-xs font-bold text-[#1F242B]">
                    Post-Submission Explanation Video (Optional — Unlocks ONLY after student submits)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="url"
                      value={lrVideoLink}
                      onChange={(e) => setLrVideoLink(e.target.value)}
                      placeholder="Paste Video Link (YouTube / Vimeo / Loom)..."
                      className="input"
                    />
                    <label className="min-h-[44px] px-3.5 rounded-xl border border-dashed border-[#E5DEC9] bg-[#FFFFFF] hover:bg-[#EFEAE0] flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#1F242B] truncate">
                      <FileUp className="w-4 h-4 text-[#D97736] shrink-0" />
                      <span className="truncate">
                        {lrVideoFile ? lrVideoFile.name : "Or Upload Video (Compressed to B2)"}
                      </span>
                      <input
                        type="file"
                        accept="video/*"
                        className="hidden"
                        onChange={(e) => setLrVideoFile(e.target.files?.[0] || null)}
                      />
                    </label>
                  </div>
                </div>
              </>
            )}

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
                <span>
                  {createMode === "challenge"
                    ? "Publish Challenge"
                    : createMode === "lr_practice"
                      ? "Publish Listening / Reading Module"
                      : "Publish IELTS Mock"}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Challenge / Mock Modal */}
      {editingHeader && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-[#1F242B]/50 p-3 sm:p-4"
          onClick={() => setEditingHeader(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5DEC9] bg-[#F7F4EE]">
              <h3 className="text-sm sm:text-base font-bold text-[#1F242B]">
                {isChallengeHeader(editingHeader) ? "Edit Writing Challenge" : "Edit IELTS Mock"}
              </h3>
              <button
                type="button"
                onClick={() => setEditingHeader(null)}
                className="p-1.5 rounded-lg text-[#5A626A] hover:bg-[#EFEAE0]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="p-5 space-y-4">
              {loadingEdit ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#5A626A]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
                  <span>Yuklanmoqda...</span>
                </div>
              ) : (
                <>
                  <div>
                    <label className="label">Title *</label>
                    <input
                      type="text"
                      required
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="input"
                    />
                  </div>

                  <div>
                    <label className="label">Deadline *</label>
                    <input
                      type="datetime-local"
                      required
                      value={editDeadline}
                      onChange={(e) => setEditDeadline(e.target.value)}
                      className="input"
                    />
                  </div>

                  {!isChallengeHeader(editingHeader) && (
                    <div className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#1F242B]">Timer Mode</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditTimed(true)}
                            className={`min-h-[34px] px-3 rounded-lg text-xs font-bold border ${
                              editTimed
                                ? "bg-[#D97736] text-white border-[#D97736]"
                                : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9]"
                            }`}
                          >
                            Timed (Locked)
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditTimed(false)}
                            className={`min-h-[34px] px-3 rounded-lg text-xs font-bold border ${
                              !editTimed
                                ? "bg-[#3F7A5E] text-white border-[#3F7A5E]"
                                : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9]"
                            }`}
                          >
                            Untimed
                          </button>
                        </div>
                      </div>
                      {editTimed && (
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-[#5A626A]">Duration (minutes):</span>
                          <input
                            type="number"
                            min={5}
                            max={180}
                            value={editDurationMinutes}
                            onChange={(e) => setEditDurationMinutes(Number(e.target.value) || 40)}
                            className="w-24 min-h-[34px] px-2.5 rounded-lg border border-[#E5DEC9] bg-[#FFFFFF] text-xs font-bold text-[#1F242B]"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  <div>
                    <label className="label">Prompt / Instructions</label>
                    <textarea
                      rows={4}
                      value={editInstructions}
                      onChange={(e) => setEditInstructions(e.target.value)}
                      className="w-full p-3 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setEditingHeader(null)}
                      className="min-h-[40px] px-4 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-bold text-[#1F242B]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingEdit}
                      className="min-h-[40px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {savingEdit && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Save Changes</span>
                    </button>
                  </div>
                </>
              )}
            </form>
          </div>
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
