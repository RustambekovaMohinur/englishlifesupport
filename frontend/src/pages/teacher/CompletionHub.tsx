import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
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
  Eye,
  ListChecks,
  Sparkles,
} from "lucide-react";
import toast from "react-hot-toast";
import { aiImportPracticeTest } from "@/services/practiceHubService";
import {
  listGroups,
  getGroupDetail,
  getGroupDetailFresh,
  createAssignment,
  getAssignmentFresh,
  updateAssignmentInPlace,
  deleteAssignment,
  setAssignmentExplanationVideoLink,
  uploadAssignmentExplanationVideo,
  listSubmissions,
} from "@/services/lmsService";
import { Group, GroupAssignmentHeader, GroupDetailOut, SubmissionOut } from "@/types";
import { CreateWritingMockModal } from "@/components/CreateWritingMockModal";
import { InAppFileViewerModal } from "@/components/InAppFileViewerModal";
import { AuthenticatedImage } from "@/components/ui";
import { API_BASE_URL } from "@/services/api";

function resolveSubmissionMediaUrl(rawPath?: string | null): string {
  if (!rawPath) return "";
  if (/^https?:\/\//i.test(rawPath)) return rawPath;
  const origin = API_BASE_URL.replace(/\/api\/v1\/?$/, "");
  const normalized = rawPath.startsWith("/api/")
    ? rawPath.replace(/^\/api\//, "/api/v1/")
    : rawPath.startsWith("/")
      ? rawPath
      : `/${rawPath}`;
  const token = typeof window !== "undefined" ? localStorage.getItem("lms_access_token") : null;
  const base = `${origin}${normalized}`;
  if (!token) return base;
  return `${base}${base.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
}

export type TeacherSection = "challenges" | "mocks" | "listening-reading";
type LRFilter = "all" | "listening" | "reading";
type StatusFilter = "all" | "completed" | "not_completed";

const COMPLETED_STATUSES = new Set(["submitted", "graded", "late", "approved", "completed"]);

function isChallengeHeader(a: GroupAssignmentHeader): boolean {
  return a.is_challenge === true;
}

function isMockHeader(a: GroupAssignmentHeader): boolean {
  if (a.is_challenge === true || a.lr_module_type) return false;
  return a.is_mock === true;
}

function detectLRSubSkill(a: GroupAssignmentHeader): "listening" | "reading" | null {
  if (a.lr_module_type === "listening") return "listening";
  if (a.lr_module_type === "reading") return "reading";
  return null;
}

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function TeacherCompletionHubPage({
  section,
}: {
  section?: TeacherSection;
}) {
  const [searchParams] = useSearchParams();
  const activeSection: TeacherSection = useMemo(() => {
    if (section) return section;
    const t = searchParams.get("tab");
    if (t === "mocks") return "mocks";
    if (t === "skills" || t === "listening-reading") return "listening-reading";
    return "challenges";
  }, [section, searchParams]);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>("");
  const [groupDetail, setGroupDetail] = useState<GroupDetailOut | null>(null);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const detailRequestIdRef = useRef(0);
  const groupedAssignmentIdsRef = useRef<Map<string, string[]>>(new Map());

  const [lrFilter, setLrFilter] = useState<LRFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [mockModalOpen, setMockModalOpen] = useState(false);

  // In-module submission inspector state
  const [inspectStudent, setInspectStudent] = useState<{ id: string; name: string } | null>(null);
  const [inspectSubmissions, setInspectSubmissions] = useState<SubmissionOut[]>([]);
  const [loadingInspect, setLoadingInspect] = useState(false);
  const [viewerFile, setViewerFile] = useState<{ url: string; fileName: string } | null>(null);

  // Create form state scoped cleanly to activeSection
  const [taskCategory, setTaskCategory] = useState<"writing" | "reading" | "listening" | "speaking">(
    activeSection === "listening-reading" ? "reading" : "writing"
  );
  const [mockTimed, setMockTimed] = useState<boolean>(true);
  const [mockDurationMinutes, setMockDurationMinutes] = useState<number>(40);
  const [newTitle, setNewTitle] = useState("");
  const [newInstructions, setNewInstructions] = useState("");
  const [newDeadline, setNewDeadline] = useState(() => {
    const d = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    return toLocalDateTimeInput(d);
  });
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [aiSourceFile, setAiSourceFile] = useState<File | null>(null);
  const [aiAnswerKeyInput, setAiAnswerKeyInput] = useState("");
  const [aiGenerating, setAiGenerating] = useState(false);
  const [worksheetImages, setWorksheetImages] = useState<File[]>([]);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [lrQuestionsText, setLrQuestionsText] = useState("");
  const [questionEditorMode, setQuestionEditorMode] = useState<"builder" | "bulk">("builder");
  const [builderRows, setBuilderRows] = useState<
    Array<{ id: string; qType: "short" | "tfng" | "ynng" | "mcq"; prompt: string; answer: string }>
  >([]);
  const [showStudentPreview, setShowStudentPreview] = useState(false);
  const [lrVideoLink, setLrVideoLink] = useState("");
  const [lrVideoFile, setLrVideoFile] = useState<File | null>(null);
  const [creating, setCreating] = useState(false);

  const handleGenerateWithAI = async () => {
    if (!aiSourceFile && !newInstructions.trim() && !aiAnswerKeyInput.trim()) {
      toast.error("Attach a test file (.html, .txt, .md, .pdf) or paste text first.");
      return;
    }
    setAiGenerating(true);
    try {
      const fd = new FormData();
      fd.append("skill_type", taskCategory === "listening" ? "listening" : "reading");
      fd.append("bucket", "part_1");
      if (aiSourceFile) fd.append("file", aiSourceFile);
      if (newInstructions.trim()) fd.append("raw_material", newInstructions.trim());
      if (aiAnswerKeyInput.trim()) fd.append("raw_answer_key", aiAnswerKeyInput.trim());

      const draft = await aiImportPracticeTest(fd);
      if (draft.title) setNewTitle(draft.title);
      if (draft.skill_type === "reading" || draft.skill_type === "listening") {
        setTaskCategory(draft.skill_type);
      }
      const passageText = (draft.passages || [])
        .map((p) => `${p.title ? `${p.title}\n\n` : ""}${p.content}`)
        .filter(Boolean)
        .join("\n\n");
      if (passageText) {
        setNewInstructions(
          draft.instructions ? `${draft.instructions}\n\n${passageText}` : passageText
        );
      } else if (draft.instructions) {
        setNewInstructions(draft.instructions);
      }
      if (draft.questions && draft.questions.length > 0) {
        const nextRows = draft.questions.map((q) => {
          const k = draft.answer_key?.[String(q.number)];
          const ans = k?.accepted?.join(" / ") || "";
          const qType: "short" | "tfng" | "ynng" | "mcq" =
            q.type === "tfng"
              ? "tfng"
              : q.type === "ynng"
                ? "ynng"
                : q.type === "mcq"
                  ? "mcq"
                  : "short";
          return {
            id: q.id || `q_${q.number}`,
            qType,
            prompt: q.prompt,
            answer: ans,
          };
        });
        syncBuilderToText(nextRows);
      }
      toast.success(
        `Generated ${draft.questions?.length || 0} structured questions${
          draft.embedded_audio_detected ? " + embedded audio detected!" : "!"
        } Review and click Publish.`
      );
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "AI generation failed.");
    } finally {
      setAiGenerating(false);
    }
  };

  // Sync Quick Question Builder rows -> lrQuestionsText ("Question | Answer" per line)
  const syncBuilderToText = (
    rows: Array<{ id: string; qType: "short" | "tfng" | "ynng" | "mcq"; prompt: string; answer: string }>
  ) => {
    setBuilderRows(rows);
    const lines = rows
      .filter((r) => r.prompt.trim())
      .map((r) => {
        const prefix =
          r.qType === "tfng" && !/true|false|not given/i.test(r.prompt)
            ? "[T/F/NG] "
            : r.qType === "ynng" && !/yes|no|not given/i.test(r.prompt)
              ? "[Y/N/NG] "
              : "";
        return r.answer.trim()
          ? `${prefix}${r.prompt.trim()} | ${r.answer.trim()}`
          : `${prefix}${r.prompt.trim()}`;
      });
    setLrQuestionsText(lines.join("\n"));
  };

  // Sync bulk text -> Quick Builder when switching tabs
  const syncTextToBuilder = (raw: string) => {
    const parsed = raw
      .split(/\r?\n/)
      .map((ln) => ln.trim())
      .filter(Boolean)
      .map((ln, idx) => {
        const [qPart, aPart] = ln.split("|").map((p) => p.trim());
        const ansLower = (aPart || "").toLowerCase();
        const qType: "short" | "tfng" | "ynng" | "mcq" =
          ["true", "false", "not given"].includes(ansLower) || qPart.startsWith("[T/F/NG]")
            ? "tfng"
            : ["yes", "no"].includes(ansLower) || qPart.startsWith("[Y/N/NG]")
              ? "ynng"
              : "short";
        return {
          id: `qb_${idx}_${Date.now()}`,
          qType,
          prompt: qPart.replace(/^\[(T\/F\/NG|Y\/N\/NG)\]\s*/i, ""),
          answer: aPart || "",
        };
      });
    setBuilderRows(parsed);
  };

  const handleSwitchTaskCategory = (nextCat: "writing" | "reading" | "listening" | "speaking") => {
    if (nextCat === taskCategory) return;
    setTaskCategory(nextCat);
    // Clear any stale Listening audio / attached file so Reading never inherits Listening audio
    setAttachedFile(null);
    setAiSourceFile(null);
    setAudioPreviewUrl(null);
    setWorksheetImages([]);
  };

  // Local audio preview URL when teacher selects an audio file (strictly Listening mode only)
  useEffect(() => {
    if (
      taskCategory !== "listening" ||
      !attachedFile ||
      !/\.(mp3|wav|m4a|ogg|webm|aac|opus)$/i.test(attachedFile.name)
    ) {
      setAudioPreviewUrl(null);
      return;
    }
    const objUrl = URL.createObjectURL(attachedFile);
    setAudioPreviewUrl(objUrl);
    return () => {
      try {
        URL.revokeObjectURL(objUrl);
      } catch {}
    };
  }, [attachedFile, taskCategory]);

  // Edit & Delete state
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

  useEffect(() => {
    setShowCreateForm(false);
    setStatusFilter("all");
    setSelectedTaskId(null);
    setInspectStudent(null);
    setTaskCategory(activeSection === "listening-reading" ? "reading" : "writing");
  }, [activeSection]);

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
      .catch(() => toast.error("Failed to load groups."))
      .finally(() => setLoadingGroups(false));
  }, []);

  const loadDetail = (gid: string, fresh = true, activeGroupsOverride?: Group[]) => {
    if (!gid) return;
    const reqId = ++detailRequestIdRef.current;
    setLoadingDetail(true);

    if (gid === "__all__") {
      const targetGroups = activeGroupsOverride || groups;
      if (targetGroups.length === 0) {
        setGroupDetail(null);
        setLoadingDetail(false);
        return;
      }
      Promise.all(
        targetGroups.map((g) =>
          (fresh ? getGroupDetailFresh(g.id) : getGroupDetail(g.id)).catch(() => null)
        )
      )
        .then((details) => {
          if (detailRequestIdRef.current !== reqId) return;
          const valid = details.filter((d): d is GroupDetailOut => Boolean(d));
          if (valid.length === 0) {
            setGroupDetail(null);
            return;
          }
          const assignmentBySig = new Map<string, GroupAssignmentHeader>();
          const duplicateIdToPrimary = new Map<string, string>();
          const groupedIds = new Map<string, string[]>();
          const studentMap = new Map<string, any>();

          for (const d of valid) {
            for (const a of d.assignments || []) {
              const sig = `${(a.title || "").trim().toLowerCase()}|${a.lr_module_type || ""}|${Boolean(
                a.is_challenge
              )}|${Boolean(a.is_mock)}|${(a.deadline || "").slice(0, 16)}`;
              const existing = assignmentBySig.get(sig);
              if (!existing) {
                assignmentBySig.set(sig, a);
                duplicateIdToPrimary.set(a.id, a.id);
                groupedIds.set(a.id, [a.id]);
              } else {
                duplicateIdToPrimary.set(a.id, existing.id);
                const list = groupedIds.get(existing.id) || [existing.id];
                if (!list.includes(a.id)) list.push(a.id);
                groupedIds.set(existing.id, list);
              }
            }
          }

          groupedAssignmentIdsRef.current = groupedIds;

          for (const d of valid) {
            for (const st of d.students || []) {
              const remapped = new Map<string, any>();
              for (const rec of st.assignments || []) {
                const pid = duplicateIdToPrimary.get(rec.assignment_id) || rec.assignment_id;
                const prev = remapped.get(pid);
                const recDone = COMPLETED_STATUSES.has((rec.status || "").toLowerCase());
                const prevDone = COMPLETED_STATUSES.has((prev?.status || "").toLowerCase());
                if (!prev || (recDone && !prevDone)) {
                  remapped.set(pid, { ...rec, assignment_id: pid });
                }
              }
              if (!studentMap.has(st.student_id)) {
                studentMap.set(st.student_id, {
                  ...st,
                  assignments: Array.from(remapped.values()),
                });
              }
            }
          }
          const base = valid[0];
          setGroupDetail({
            ...base,
            id: "__all__",
            name: "All Students (All Groups)",
            assignments: Array.from(assignmentBySig.values()),
            students: Array.from(studentMap.values()),
          });
        })
        .catch(() => {
          if (detailRequestIdRef.current !== reqId) return;
          toast.error("Failed to load all students.");
        })
        .finally(() => {
          if (detailRequestIdRef.current === reqId) {
            setLoadingDetail(false);
          }
        });
      return;
    }

    const fetcher = fresh ? getGroupDetailFresh(gid) : getGroupDetail(gid);
    fetcher
      .then((detail) => {
        if (detailRequestIdRef.current !== reqId) return;
        setGroupDetail(detail);
      })
      .catch(() => {
        if (detailRequestIdRef.current !== reqId) return;
        toast.error("Failed to load group details.");
      })
      .finally(() => {
        if (detailRequestIdRef.current === reqId) {
          setLoadingDetail(false);
        }
      });
  };

  useEffect(() => {
    if (selectedGroupId) {
      setGroupDetail(null);
      setSelectedTaskId(null);
      setInspectStudent(null);
      loadDetail(selectedGroupId, true);
    }
  }, [selectedGroupId]);

  const sectionAssignments = useMemo(() => {
    const all = groupDetail?.assignments || [];
    if (activeSection === "challenges") {
      return all.filter(isChallengeHeader);
    }
    if (activeSection === "mocks") {
      return all.filter(isMockHeader);
    }
    // Listening & Reading Studio: strictly ONLY explicitly created Listening/Reading modules
    return all
      .filter((a) => !isChallengeHeader(a) && !isMockHeader(a))
      .filter((a) => {
        const sub = detectLRSubSkill(a);
        if (!sub) return false;
        if (lrFilter === "all") return true;
        return sub === lrFilter;
      });
  }, [groupDetail, activeSection, lrFilter]);

  const trackedAssignments = useMemo(() => {
    if (!selectedTaskId) return sectionAssignments;
    const found = sectionAssignments.filter((a) => a.id === selectedTaskId);
    return found.length > 0 ? found : sectionAssignments;
  }, [sectionAssignments, selectedTaskId]);

  const handleOpenInspectSubmissions = async (studentId: string, studentName: string) => {
    setInspectStudent({ id: studentId, name: studentName });
    setInspectSubmissions([]);
    setLoadingInspect(true);
    try {
      const res = await listSubmissions({
        group_id: selectedGroupId && selectedGroupId !== "__all__" ? selectedGroupId : undefined,
        student_id: studentId,
        page_size: 50,
      });
      const allowedIds = new Set<string>();
      for (const a of trackedAssignments) {
        allowedIds.add(a.id);
        for (const gidItem of groupedAssignmentIdsRef.current.get(a.id) || []) {
          allowedIds.add(gidItem);
        }
      }
      const items = (res?.items || []).filter((sub) => allowedIds.has(sub.assignment_id));
      setInspectSubmissions(items);
    } catch {
      toast.error("Failed to load student submissions for this module.");
    } finally {
      setLoadingInspect(false);
    }
  };

  const studentRows = useMemo(() => {
    if (!groupDetail?.students) return [];
    return groupDetail.students
      .map((st) => {
        const statusByAssignment = new Map(
          (st.assignments || []).map((a) => [a.assignment_id, a])
        );
        const completed: Array<{ title: string; score?: number | null }> = [];
        const missing: Array<{ title: string }> = [];

        for (const header of trackedAssignments) {
          const rec = statusByAssignment.get(header.id);
          const stLower = (rec?.status || "").toLowerCase();
          if (rec && stLower && COMPLETED_STATUSES.has(stLower)) {
            completed.push({ title: header.title, score: rec.score });
          } else {
            missing.push({ title: header.title });
          }
        }

        const total = trackedAssignments.length;
        const isFullyCompleted = total > 0 && missing.length === 0;
        const gradedScores = completed
          .map((c) => c.score)
          .filter((sc): sc is number => typeof sc === "number");
        const avgScore =
          gradedScores.length > 0
            ? (gradedScores.reduce((acc, v) => acc + v, 0) / gradedScores.length).toFixed(1)
            : null;
        return {
          student: st,
          total,
          completedCount: completed.length,
          missingTitles: missing.map((m) => m.title),
          avgScore,
          isFullyCompleted,
        };
      })
      .filter((row) => {
        if (statusFilter === "completed") return row.isFullyCompleted;
        if (statusFilter === "not_completed") return !row.isFullyCompleted;
        return true;
      });
  }, [groupDetail, trackedAssignments, statusFilter]);

  const completedStudentsCount = studentRows.filter((r) => r.isFullyCompleted).length;
  const missingStudentsCount = studentRows.length - completedStudentsCount;

  const openEditModal = async (header: GroupAssignmentHeader) => {
    setEditingHeader(header);
    setEditTitle(header.title || "");
    try {
      const d = new Date(header.deadline);
      setEditDeadline(!isNaN(d.getTime()) ? toLocalDateTimeInput(d) : "");
    } catch {
      setEditDeadline("");
    }
    setEditTimed(header.mock_timed !== false);
    setEditDurationMinutes(header.mock_duration_minutes || 40);
    setEditInstructions("");
    setEditRawBlocks([]);
    setLoadingEdit(true);
    try {
      const full = await getAssignmentFresh(header.id);
      if (full?.description) {
        try {
          const parsed = JSON.parse(full.description);
          const blocks = Array.isArray(parsed) ? parsed : [parsed];
          setEditRawBlocks(blocks);
          const promptBlock = blocks.find(
            (b: any) => b?.id === "main_prompt" || b?.passage || b?.content || b?.instructions
          );
          if (promptBlock) {
            setEditInstructions(
              String(promptBlock.passage || promptBlock.content || promptBlock.instructions || "")
            );
          }
        } catch {
          setEditInstructions(full.description);
        }
      }
    } catch (err: any) {
      if (err?.response?.status === 404) {
        toast.error("This task was already deleted. Refreshing list...");
        setEditingHeader(null);
        if (selectedGroupId) loadDetail(selectedGroupId, true);
      }
    } finally {
      setLoadingEdit(false);
    }
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingHeader || !editTitle.trim() || !editDeadline) {
      toast.error("Please enter a title and deadline.");
      return;
    }
    setSavingEdit(true);
    try {
      const isChal = isChallengeHeader(editingHeader);
      const isMock = isMockHeader(editingHeader);
      const nextBlocks: any[] =
        editRawBlocks.length > 0
          ? editRawBlocks.map((blk) => {
              if (!blk || typeof blk !== "object") return blk;
              if (blk.id === "main_prompt") {
                return { ...blk, content: editInstructions.trim() || editTitle.trim() };
              }
              if (blk.type === "reading_module" || blk.type === "listening_module") {
                return { ...blk, passage: editInstructions.trim() || "" };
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
                type: isChal ? "writing" : detectLRSubSkill(editingHeader) || "writing",
                subType: "text",
                content: editInstructions.trim() || editTitle.trim(),
              },
              ...(isChal
                ? [{ type: "writing_challenge", is_challenge: true, instructions: editInstructions.trim() || editTitle.trim() }]
                : isMock
                  ? [
                      {
                        type: "ielts_mock",
                        is_mock: true,
                        mock_timed: editTimed,
                        mock_duration_minutes: editTimed
                          ? Math.max(5, Math.min(180, Number(editDurationMinutes) || 40))
                          : null,
                        instructions: editInstructions.trim() || editTitle.trim(),
                      },
                    ]
                  : detectLRSubSkill(editingHeader)
                    ? [
                        {
                          type: detectLRSubSkill(editingHeader) === "listening" ? "listening_module" : "reading_module",
                          is_lr_module: true,
                          lr_skill: detectLRSubSkill(editingHeader),
                          passage: editInstructions.trim() || "",
                          mock_timed: false,
                        },
                      ]
                    : []),
            ];

      const formData = new FormData();
      formData.append("title", editTitle.trim());
      formData.append("description", JSON.stringify(nextBlocks));
      formData.append("deadline", new Date(editDeadline).toISOString());
      formData.append("status", editingHeader.status || "published");

      await updateAssignmentInPlace(editingHeader.id, formData);
      toast.success("Changes saved!");
      setEditingHeader(null);
      if (selectedGroupId) loadDetail(selectedGroupId, true);
    } catch (err: any) {
      if (err?.response?.status === 404) {
        toast.error("This task was not found (already deleted). List refreshed.");
        setEditingHeader(null);
        if (selectedGroupId) loadDetail(selectedGroupId, true);
      } else {
        toast.error(err?.response?.data?.detail ?? "Failed to save changes.");
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteItem = async (header: GroupAssignmentHeader) => {
    const label =
      activeSection === "challenges"
        ? "Writing Challenge"
        : activeSection === "mocks"
          ? "IELTS Mock"
          : "Listening / Reading";
    if (!window.confirm(`Permanently delete "${header.title}" (${label})?`)) return;
    setDeletingId(header.id);
    const removeFromLocalState = () => {
      setGroupDetail((prev) =>
        prev
          ? {
              ...prev,
              assignments: (prev.assignments || []).filter((a) => a.id !== header.id),
              students: (prev.students || []).map((st) => ({
                ...st,
                assignments: (st.assignments || []).filter((a) => a.assignment_id !== header.id),
              })),
            }
          : prev
      );
    };

    const idsToDelete =
      selectedGroupId === "__all__"
        ? groupedAssignmentIdsRef.current.get(header.id) || [header.id]
        : [header.id];

    try {
      await Promise.allSettled(idsToDelete.map((id) => deleteAssignment(id)));
      removeFromLocalState();
      toast.success(`${label} deleted.`);
      if (selectedGroupId) loadDetail(selectedGroupId, true);
    } catch (err: any) {
      if (err?.response?.status === 404) {
        removeFromLocalState();
        toast.success(`${label} deleted.`);
        if (selectedGroupId) loadDetail(selectedGroupId, true);
      } else {
        toast.error(err?.response?.data?.detail ?? "Failed to delete item.");
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleQuickCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      toast.error("Please enter a title.");
      return;
    }
    setCreating(true);
    try {
      const formData = new FormData();
      if (!selectedGroupId || selectedGroupId === "__all__") {
        formData.append("group_id", "all");
        formData.append("scope", "all");
      } else {
        formData.append("group_id", selectedGroupId);
      }
      const rawTitle = newTitle.trim();
      let finalTitle = rawTitle;
      if (activeSection === "challenges" && !rawTitle.toLowerCase().includes("challenge")) {
        finalTitle = `Writing Challenge — ${rawTitle}`;
      } else if (activeSection === "listening-reading") {
        const lower = rawTitle.toLowerCase();
        if (taskCategory === "listening" && !lower.includes("listen") && !lower.includes("audio")) {
          finalTitle = `Listening — ${rawTitle}`;
        } else if (taskCategory === "reading" && !lower.includes("read") && !lower.includes("passage")) {
          finalTitle = `Reading — ${rawTitle}`;
        }
      }
      formData.append("title", finalTitle);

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

      const blocks: any[] = [
        {
          id: "main_prompt",
          type: activeSection === "challenges" ? "writing" : taskCategory,
          subType: "text",
          content: newInstructions.trim() || finalTitle,
        },
      ];

      if (activeSection === "challenges") {
        blocks.push({
          type: "writing_challenge",
          is_challenge: true,
          instructions: newInstructions.trim() || finalTitle,
        });
      } else if (activeSection === "listening-reading") {
        const lrSkill = taskCategory === "listening" ? "listening" : "reading";
        blocks.push({
          type: lrSkill === "listening" ? "listening_module" : "reading_module",
          is_lr_module: true,
          lr_skill: lrSkill,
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
      const isNonImageFile = (f: File) =>
        /\.(html?|pdf|mp3|wav|m4a|ogg|aac|webm|opus)$/i.test(f.name) ||
        /^(text\/html|audio\/|application\/pdf)/i.test(f.type || "");

      let primaryFile: File | null = attachedFile || aiSourceFile;
      const realImages: File[] = [];
      for (const img of worksheetImages) {
        if (!img || img.size <= 0) continue;
        if (isNonImageFile(img)) {
          if (!primaryFile) primaryFile = img;
        } else {
          realImages.push(img);
        }
      }

      if (primaryFile) {
        formData.append("file", primaryFile);
      }
      if (realImages.length > 0) {
        realImages.forEach((img) => {
          formData.append("images", img);
        });
      }

      const created = await createAssignment(formData);

      if (created?.id) {
        if (lrVideoFile) {
          try {
            await uploadAssignmentExplanationVideo(created.id, lrVideoFile);
          } catch {
            toast.error("Task created, but explanation video upload failed.");
          }
        } else if (lrVideoLink.trim()) {
          try {
            await setAssignmentExplanationVideoLink(created.id, lrVideoLink.trim(), "Explanation Video");
          } catch {
            toast.error("Task created, but explanation video link failed to save.");
          }
        }
      }

      toast.success(
        activeSection === "challenges"
          ? "Writing Challenge created!"
          : activeSection === "mocks"
            ? "IELTS Mock created!"
            : "Listening / Reading module created!"
      );
      setNewTitle("");
      setNewInstructions("");
      setLrQuestionsText("");
      setBuilderRows([]);
      setShowStudentPreview(false);
      setLrVideoLink("");
      setLrVideoFile(null);
      setAttachedFile(null);
      setAiSourceFile(null);
      setWorksheetImages([]);
      setShowCreateForm(false);
      loadDetail(selectedGroupId, true);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to create item.");
    } finally {
      setCreating(false);
    }
  };

  const sectionMeta = {
    challenges: {
      title: "30-Day Writing Challenges",
      subtitle:
        "Dedicated exclusively to Writing Challenge prompts, student results, and completion tracking — completely separate from regular homework.",
      addLabel: "Add Writing Challenge",
      emptyTitle: "No Writing Challenge tasks in this group yet.",
      emptyDesc: "Publish your first Challenge prompt — it will appear exclusively in the students' Writing Challenge section.",
      listTitle: "Active Writing Challenge Tasks",
      countLabel: "Challenge Tasks",
      Icon: Trophy,
    },
    mocks: {
      title: "IELTS Mock Exams",
      subtitle:
        "Create and manage timed (locked) or untimed IELTS Mock exams and track student completion.",
      addLabel: "Add IELTS Mock",
      emptyTitle: "No IELTS Mocks published for this group yet.",
      emptyDesc: "Add a new IELTS Mock (Writing, Reading, Listening, Speaking, or HTML CDI Mock).",
      listTitle: "Active IELTS Mock Exams",
      countLabel: "IELTS Mocks",
      Icon: ShieldCheck,
    },
    "listening-reading": {
      title: "Listening & Reading Studio",
      subtitle:
        "Manage audio tracks, reading passages, worksheets, interactive questions, and post-submission explanation videos.",
      addLabel: "Add Listening / Reading",
      emptyTitle: "No Listening or Reading modules in this group yet.",
      emptyDesc: "Add a Reading passage, worksheet, or Listening audio — students complete it 100% in-app.",
      listTitle: "Active Listening & Reading Modules",
      countLabel: "Listening & Reading Tasks",
      Icon: Headphones,
    },
  }[activeSection];

  const SectionIcon = sectionMeta.Icon;

  return (
    <div className="space-y-6 pb-8">
      {/* Focused Single-Purpose Header */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-[#D97736] flex items-center justify-center shrink-0">
            <SectionIcon className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">
              {sectionMeta.title}
            </h1>
            <p className="text-xs sm:text-sm text-[#5A626A] mt-0.5">
              {sectionMeta.subtitle}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeSection === "mocks" && (
            <button
              type="button"
              onClick={() => setMockModalOpen(true)}
              className="min-h-[44px] px-4 rounded-xl bg-[#EFEAE0] hover:bg-[#E5DEC9] text-[#1F242B] text-xs sm:text-sm font-bold border border-[#E5DEC9]"
            >
              + HTML CDI Mock
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition ${
              showCreateForm
                ? "bg-[#EFEAE0] text-[#1F242B] border border-[#E5DEC9]"
                : "bg-[#D97736] hover:bg-[#BF6326] text-white"
            }`}
          >
            {showCreateForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            <span>{showCreateForm ? "Close Form" : sectionMeta.addLabel}</span>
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
            <option value="__all__">
              All Students ({groups.reduce((acc, g) => acc + (g.student_count || 0), 0)} students · All Groups)
            </option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} ({g.student_count} students)
              </option>
            ))}
          </select>

          {activeSection === "listening-reading" && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(["all", "listening", "reading"] as LRFilter[]).map((sk) => (
                <button
                  key={sk}
                  type="button"
                  onClick={() => setLrFilter(sk)}
                  className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold capitalize border transition ${
                    lrFilter === sk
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
          onClick={() => loadDetail(selectedGroupId, true)}
          className="min-h-[40px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] text-xs font-semibold text-[#1F242B] inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingDetail ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* INLINE CREATE FORM (Dedicated to activeSection only) */}
      {showCreateForm && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-5">
          <h2 className="text-base font-bold text-[#1F242B] pb-3 border-b border-[#E5DEC9]">
            {sectionMeta.addLabel}
          </h2>

          <form onSubmit={handleQuickCreate} className="space-y-4">
            {activeSection === "listening-reading" && (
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
                      onClick={() => handleSwitchTaskCategory(cat.key)}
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

            {activeSection === "mocks" && (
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
                      onClick={() => handleSwitchTaskCategory(cat.key)}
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
                <label className="label">Title *</label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder={
                    activeSection === "challenges"
                      ? "Writing Challenge Day 1 — Bar Chart"
                      : activeSection === "mocks"
                        ? "IELTS Reading Mock #1"
                        : taskCategory === "listening"
                          ? "Listening Practice #1 — Campus Tour"
                          : "Reading Practice #1 — Urban Farming"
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

            {activeSection === "mocks" && (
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

            {/* DEDICATED TEST FILE / MATERIAL DROPZONE + ONE-CLICK GENERATE WITH AI */}
            {activeSection === "listening-reading" && (
              <div className="rounded-xl border border-[#D97736]/40 bg-[#FDF1E8]/60 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[#D97736]" />
                    <span className="text-xs font-bold text-[#1F242B]">
                      Test File / Material (.html, .txt, .md, .pdf) — Auto-Fill with AI
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={aiGenerating}
                    onClick={handleGenerateWithAI}
                    className="min-h-[38px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                  >
                    {aiGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    <span>{aiGenerating ? "Generating..." : "Generate with AI"}</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  <label className="min-h-[46px] px-4 py-2.5 rounded-xl border border-dashed border-[#D97736]/60 bg-[#FFFFFF] hover:bg-[#F7F4EE] flex items-center justify-between gap-2 cursor-pointer text-xs font-semibold text-[#1F242B]">
                    <span className="inline-flex items-center gap-2 truncate">
                      <FileUp className="w-4 h-4 text-[#D97736] shrink-0" />
                      <span className="truncate">
                        {aiSourceFile
                          ? aiSourceFile.name
                          : "Drop or choose .html / .txt / .md / .pdf test file..."}
                      </span>
                    </span>
                    <input
                      type="file"
                      accept=".html,.htm,.txt,.md,.pdf,text/html,text/plain,text/markdown,application/pdf"
                      className="hidden"
                      onChange={(e) => setAiSourceFile(e.target.files?.[0] || null)}
                    />
                  </label>
                  <input
                    type="text"
                    value={aiAnswerKeyInput}
                    onChange={(e) => setAiAnswerKeyInput(e.target.value)}
                    placeholder="Optional Answer Key (e.g. 1. diesel | Para A; 2. TRUE; 3. NOT GIVEN)"
                    className="input text-xs font-mono bg-[#FFFFFF]"
                  />
                </div>
                <p className="text-[11px] text-[#5A626A]">
                  Click <strong>Generate with AI</strong> to auto-fill Title, Reading/Listening type, Instructions/Passage, Questions, and Answer Key below (audio stays optional).
                </p>
              </div>
            )}

            {/* LISTENING-FIRST AUDIO UPLOAD (with instant local preview player) */}
            {activeSection === "listening-reading" && taskCategory === "listening" && (
              <div className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5">
                    <Headphones className="w-4 h-4 text-[#D97736]" />
                    <span>Listening Audio Track (MP3, M4A, WAV, OGG, WebM)</span>
                  </label>
                  <span className="text-[11px] font-semibold text-[#D97736]">Recommended</span>
                </div>
                <label className="min-h-[48px] px-4 py-3 rounded-xl border border-dashed border-[#D97736]/60 bg-[#FFFFFF] hover:bg-[#FDF1E8] flex items-center justify-between gap-2 cursor-pointer text-xs font-semibold text-[#1F242B]">
                  <span className="inline-flex items-center gap-2 truncate">
                    <FileUp className="w-4 h-4 text-[#D97736] shrink-0" />
                    <span className="truncate">
                      {attachedFile
                        ? `${attachedFile.name} (${(attachedFile.size / (1024 * 1024)).toFixed(2)} MB)`
                        : "Choose Listening audio file..."}
                    </span>
                  </span>
                  <input
                    type="file"
                    accept="audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac"
                    className="hidden"
                    onChange={(e) => setAttachedFile(e.target.files?.[0] || null)}
                  />
                </label>
                {audioPreviewUrl && (
                  <div className="pt-1">
                    <p className="text-[11px] font-semibold text-[#3F7A5E] mb-1">
                      Audio ready — preview before publishing:
                    </p>
                    <audio controls src={audioPreviewUrl} className="w-full h-10" />
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="label">
                {activeSection === "listening-reading" && taskCategory === "reading"
                  ? "Reading Passage Text (optional if attaching HTML, PDF, or Worksheet Image)"
                  : activeSection === "listening-reading" && taskCategory === "listening"
                    ? "Listening Instructions / Context Notes (Optional)"
                    : "Prompt / Instructions"}
              </label>
              <textarea
                rows={
                  activeSection === "listening-reading" && taskCategory === "listening"
                    ? 3
                    : activeSection === "listening-reading"
                      ? 6
                      : 4
                }
                value={newInstructions}
                onChange={(e) => setNewInstructions(e.target.value)}
                placeholder={
                  activeSection === "listening-reading" && taskCategory === "reading"
                    ? "Paste the full Reading passage here..."
                    : activeSection === "listening-reading" && taskCategory === "listening"
                      ? "e.g., Listen to Part 1 and answer Questions 1–10. Write NO MORE THAN TWO WORDS AND/OR A NUMBER."
                      : "Write the prompt or instructions here..."
                }
                className="w-full p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
              />
            </div>

            {(activeSection === "listening-reading" ||
              (activeSection === "mocks" && (taskCategory === "reading" || taskCategory === "listening"))) && (
              <>
                <div className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <ListChecks className="w-4 h-4 text-[#D97736]" />
                      <span className="text-xs font-bold text-[#1F242B]">
                        Interactive Questions &amp; Answer Key (Optional — auto-graded after submit)
                      </span>
                    </div>
                    <div className="inline-flex items-center rounded-lg border border-[#E5DEC9] bg-[#FFFFFF] p-0.5 text-[11px] font-bold">
                      <button
                        type="button"
                        onClick={() => {
                          syncTextToBuilder(lrQuestionsText);
                          setQuestionEditorMode("builder");
                        }}
                        className={`px-2.5 py-1 rounded-md transition ${
                          questionEditorMode === "builder"
                            ? "bg-[#D97736] text-white"
                            : "text-[#5A626A] hover:text-[#1F242B]"
                        }`}
                      >
                        Quick Builder
                      </button>
                      <button
                        type="button"
                        onClick={() => setQuestionEditorMode("bulk")}
                        className={`px-2.5 py-1 rounded-md transition ${
                          questionEditorMode === "bulk"
                            ? "bg-[#D97736] text-white"
                            : "text-[#5A626A] hover:text-[#1F242B]"
                        }`}
                      >
                        Bulk Text
                      </button>
                    </div>
                  </div>

                  {questionEditorMode === "builder" ? (
                    <div className="space-y-2.5">
                      {builderRows.length === 0 ? (
                        <p className="text-xs text-[#5A626A]">
                          Add questions with answer keys so students get instant scores and Mistake Bank items right after submitting.
                        </p>
                      ) : (
                        <div className="space-y-2.5">
                          {builderRows.map((row, idx) => (
                            <div
                              key={row.id}
                              className="rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] p-3 space-y-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-mono font-bold text-[#D97736]">
                                  Q{idx + 1}
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <select
                                    value={row.qType}
                                    onChange={(e) => {
                                      const nextType = e.target.value as "short" | "tfng" | "ynng" | "mcq";
                                      const next = builderRows.map((r) =>
                                        r.id === row.id ? { ...r, qType: nextType } : r
                                      );
                                      syncBuilderToText(next);
                                    }}
                                    className="min-h-[32px] px-2 rounded-lg border border-[#E5DEC9] bg-[#F7F4EE] text-[11px] font-semibold text-[#1F242B]"
                                  >
                                    <option value="short">Short Answer / Gap-Fill</option>
                                    <option value="tfng">True / False / Not Given</option>
                                    <option value="ynng">Yes / No / Not Given</option>
                                    <option value="mcq">Multiple Choice (A/B/C/D)</option>
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      syncBuilderToText(builderRows.filter((r) => r.id !== row.id))
                                    }
                                    className="p-1.5 rounded-lg text-[#5A626A] hover:text-rose-600 hover:bg-rose-50"
                                    title="Remove question"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              <input
                                type="text"
                                value={row.prompt}
                                onChange={(e) => {
                                  const next = builderRows.map((r) =>
                                    r.id === row.id ? { ...r, prompt: e.target.value } : r
                                  );
                                  syncBuilderToText(next);
                                }}
                                placeholder="Enter question prompt (e.g., The library closes at _____ on Fridays.)"
                                className="w-full min-h-[40px] px-3 rounded-lg border border-[#E5DEC9] bg-[#F7F4EE] text-xs sm:text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
                              />

                              {row.qType === "tfng" || row.qType === "ynng" ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[11px] font-semibold text-[#5A626A] mr-1">
                                    Correct Answer:
                                  </span>
                                  {(row.qType === "tfng"
                                    ? ["True", "False", "Not Given"]
                                    : ["Yes", "No", "Not Given"]
                                  ).map((opt) => (
                                    <button
                                      key={opt}
                                      type="button"
                                      onClick={() => {
                                        const next = builderRows.map((r) =>
                                          r.id === row.id ? { ...r, answer: opt } : r
                                        );
                                        syncBuilderToText(next);
                                      }}
                                      className={`min-h-[34px] px-3 rounded-lg text-xs font-bold border transition ${
                                        row.answer === opt
                                          ? "bg-[#3F7A5E] text-white border-[#3F7A5E]"
                                          : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9]"
                                      }`}
                                    >
                                      {opt}
                                    </button>
                                  ))}
                                </div>
                              ) : (
                                <input
                                  type="text"
                                  value={row.answer}
                                  onChange={(e) => {
                                    const next = builderRows.map((r) =>
                                      r.id === row.id ? { ...r, answer: e.target.value } : r
                                    );
                                    syncBuilderToText(next);
                                  }}
                                  placeholder={
                                    row.qType === "mcq"
                                      ? "Correct option (e.g., B)"
                                      : "Correct answer (optional, e.g., 6:30 pm)"
                                  }
                                  className="w-full min-h-[38px] px-3 rounded-lg border border-[#C5DBCC] bg-[#EEF5F0]/40 text-xs text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#3F7A5E]"
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          syncBuilderToText([
                            ...builderRows,
                            { id: `qb_${Date.now()}`, qType: "short", prompt: "", answer: "" },
                          ])
                        }
                        className="min-h-[40px] px-3.5 rounded-xl bg-[#FFFFFF] hover:bg-[#EFEAE0] border border-[#E5DEC9] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5 text-[#D97736]" />
                        <span>Add Question</span>
                      </button>
                    </div>
                  ) : (
                    <textarea
                      rows={4}
                      value={lrQuestionsText}
                      onChange={(e) => setLrQuestionsText(e.target.value)}
                      placeholder={"1 per line: Question | Correct Answer\nThe main cause was ______. | economic opportunity\n[T/F/NG] Started in 2015. | False"}
                      className="w-full p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-xs sm:text-sm text-[#1F242B] font-mono focus:outline-none focus:ring-2 focus:ring-[#D97736]"
                    />
                  )}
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

            {/* Worksheet Images (Optional — attach PNG/JPG/WebP alongside Listening Audio or Reading Passage for in-app Pen/Highlighter Canvas) */}
            {activeSection === "listening-reading" && (
              <div>
                <label className="label">
                  Attach Worksheet Image(s) for Student Drawing / Highlighting (PNG, JPG, WebP — Optional)
                </label>
                <label className="min-h-[44px] px-4 py-3 rounded-xl border border-dashed border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] flex items-center justify-between gap-2 cursor-pointer text-xs font-semibold text-[#1F242B]">
                  <span className="inline-flex items-center gap-2 truncate">
                    <FileUp className="w-4 h-4 text-[#3F7A5E] shrink-0" />
                    {worksheetImages.length > 0
                      ? `${worksheetImages.length} worksheet image(s): ${worksheetImages.map((f) => f.name).join(", ")}`
                      : "Choose worksheet image(s) alongside audio/passage..."}
                  </span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      const rawList = Array.from(e.target.files || []).slice(0, 6);
                      const validImgs: File[] = [];
                      for (const f of rawList) {
                        if (/\.(html?|pdf|mp3|wav|m4a|ogg|aac|webm|opus)$/i.test(f.name)) {
                          setAttachedFile(f);
                          toast.success(`Moved "${f.name}" to the Test File / Material slot.`);
                        } else {
                          validImgs.push(f);
                        }
                      }
                      setWorksheetImages(validImgs);
                    }}
                  />
                </label>
              </div>
            )}

            {/* File Attachment (for Reading, Challenges, Mocks — Listening audio is already placed prominently above) */}
            {!(activeSection === "listening-reading" && taskCategory === "listening") && (
              <div>
                <label className="label">
                  Attach File (HTML, PDF, or Worksheet Image — Optional)
                </label>
                <label className="min-h-[44px] px-4 py-3 rounded-xl border border-dashed border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] flex items-center justify-between gap-2 cursor-pointer text-xs font-semibold text-[#1F242B]">
                  <span className="inline-flex items-center gap-2 truncate">
                    <FileUp className="w-4 h-4 text-[#D97736] shrink-0" />
                    {attachedFile ? attachedFile.name : "Choose file..."}
                  </span>
                  <input
                    type="file"
                    className="hidden"
                    onChange={(e) => setAttachedFile(e.target.files?.[0] || null)}
                  />
                </label>
              </div>
            )}

            {/* STUDENT VIEW PREVIEW PANEL */}
            {showStudentPreview && activeSection === "listening-reading" && (
              <div className="rounded-2xl border-2 border-dashed border-[#D97736]/50 bg-[#FDF1E8]/40 p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#BF6326] inline-flex items-center gap-1.5">
                    <Eye className="w-4 h-4" />
                    Student View Preview
                  </span>
                  <span className="text-[11px] font-semibold text-[#5A626A] uppercase">
                    {taskCategory}
                  </span>
                </div>
                <div className="rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 space-y-3">
                  <h3 className="text-base font-bold text-[#1F242B]">
                    {newTitle.trim() || `Untitled ${taskCategory === "listening" ? "Listening" : "Reading"} Module`}
                  </h3>
                  {taskCategory === "listening" && audioPreviewUrl && (
                    <audio controls src={audioPreviewUrl} className="w-full h-10" />
                  )}
                  {attachedFile && !(taskCategory === "listening" && audioPreviewUrl) && (
                    <div className="text-xs font-semibold text-[#3F7A5E] bg-[#EEF5F0] border border-[#C5DBCC] rounded-lg px-3 py-2">
                      Attached Material: {attachedFile.name}
                    </div>
                  )}
                  {newInstructions.trim() && (
                    <p className="text-xs sm:text-sm text-[#1F242B] whitespace-pre-wrap line-clamp-6">
                      {newInstructions.trim()}
                    </p>
                  )}
                  {lrQuestionsText.trim() && (
                    <div className="space-y-2 pt-2 border-t border-[#E5DEC9]">
                      <p className="text-xs font-bold text-[#5A626A] uppercase">Answer Sheet Preview</p>
                      {lrQuestionsText
                        .split(/\r?\n/)
                        .map((l) => l.trim())
                        .filter(Boolean)
                        .map((ln, idx) => {
                          const [qPart, aPart] = ln.split("|").map((p) => p.trim());
                          return (
                            <div
                              key={idx}
                              className="rounded-lg bg-[#F7F4EE] border border-[#E5DEC9] px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                            >
                              <span className="font-semibold text-[#1F242B]">
                                <span className="font-mono text-[#D97736] mr-1">Q{idx + 1}.</span>
                                {qPart}
                              </span>
                              {aPart && (
                                <span className="text-[11px] font-bold text-[#3F7A5E] bg-[#EEF5F0] px-2 py-0.5 rounded-full">
                                  Key: {aPart}
                                </span>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {activeSection === "listening-reading" ? (
                <button
                  type="button"
                  onClick={() => setShowStudentPreview((v) => !v)}
                  className="min-h-[44px] px-4 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5"
                >
                  <Eye className="w-4 h-4 text-[#D97736]" />
                  <span>{showStudentPreview ? "Hide Preview" : "Preview as Student"}</span>
                </button>
              ) : (
                <div />
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="min-h-[44px] px-4 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-bold text-[#1F242B]"
                >
                  Cancel
                </button>
                <button type="submit" disabled={creating} className="btn-primary px-6">
                  {creating && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Publish</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* CREATED ITEMS LIST WITH PER-TASK FILTER, EDIT & DELETE */}
      {sectionAssignments.length > 0 && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-wider text-[#5A626A]">
              {sectionMeta.listTitle} ({sectionAssignments.length}) · Click a task to filter completion
            </p>
            {selectedTaskId && (
              <button
                type="button"
                onClick={() => setSelectedTaskId(null)}
                className="text-xs font-bold text-[#D97736] hover:underline"
              >
                Show All Tasks
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {sectionAssignments.map((a) => {
              const isSelected = selectedTaskId === a.id;
              return (
              <div
                key={a.id}
                className={`inline-flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-xl border text-xs font-semibold transition ${
                  isSelected
                    ? "bg-[#FDF1E8] border-[#D97736] text-[#1F242B] ring-1 ring-[#D97736]/30"
                    : "bg-[#F7F4EE] border-[#E5DEC9] text-[#1F242B] hover:border-[#D97736]/60"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedTaskId((prev) => (prev === a.id ? null : a.id))}
                  className="text-left hover:text-[#D97736] transition"
                  title="Filter completion tracker by this task"
                >
                  {a.title}
                </button>
                {activeSection === "mocks" && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFFFFF] border border-[#E5DEC9] text-[10px] font-bold text-[#D97736]">
                    <Clock className="w-3 h-3" />
                    {a.mock_timed === false ? "Untimed" : `${a.mock_duration_minutes || 40}m`}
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
              );
            })}
          </div>
        </div>
      )}

      {/* SUMMARY METRICS + QILGAN / QILMAGAN TRACKER */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter("all")}
          className={`rounded-2xl border p-4 text-left bg-[#FFFFFF] transition ${
            statusFilter === "all" ? "border-[#D97736] ring-2 ring-[#D97736]/20" : "border-[#E5DEC9]"
          }`}
        >
          <p className="text-xs font-semibold text-[#5A626A] uppercase">{sectionMeta.countLabel}</p>
          <p className="text-2xl font-bold text-[#1F242B] mt-1">{sectionAssignments.length}</p>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter("completed")}
          className={`rounded-2xl border p-4 text-left bg-[#EEF5F0] transition ${
            statusFilter === "completed" ? "border-[#3F7A5E] ring-2 ring-[#3F7A5E]/25" : "border-[#C5DBCC]"
          }`}
        >
          <p className="text-xs font-semibold text-[#3F7A5E] uppercase">Completed</p>
          <p className="text-2xl font-bold text-[#3F7A5E] mt-1">{completedStudentsCount}</p>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter("not_completed")}
          className={`rounded-2xl border p-4 text-left bg-[#FDF1E8] transition ${
            statusFilter === "not_completed" ? "border-[#D97736] ring-2 ring-[#D97736]/25" : "border-[#E5DEC9]"
          }`}
        >
          <p className="text-xs font-semibold text-[#BF6326] uppercase">Not Completed</p>
          <p className="text-2xl font-bold text-[#BF6326] mt-1">{missingStudentsCount}</p>
        </button>
      </div>

      {loadingDetail ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#5A626A]">
          <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
          <span>Loading...</span>
        </div>
      ) : sectionAssignments.length === 0 ? (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-8 text-center space-y-3">
          <p className="text-sm font-bold text-[#1F242B]">{sectionMeta.emptyTitle}</p>
          <p className="text-xs text-[#5A626A] max-w-md mx-auto">{sectionMeta.emptyDesc}</p>
          <button
            type="button"
            onClick={() => setShowCreateForm(true)}
            className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>{sectionMeta.addLabel}</span>
          </button>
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
                    <span className="text-sm font-bold text-[#1F242B]">{row.student.full_name}</span>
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
                      Missing: {row.missingTitles.join(" · ")}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {row.completedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => handleOpenInspectSubmissions(row.student.student_id, row.student.full_name)}
                      className="min-h-[34px] px-3 py-1 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5 transition"
                    >
                      <Eye className="w-3.5 h-3.5 text-[#D97736]" />
                      <span>Inspect ({row.completedCount})</span>
                    </button>
                  )}
                  {row.isFullyCompleted ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Completed
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[#FDF1E8] text-[#BF6326] border border-[#E5DEC9]">
                      <XCircle className="w-3.5 h-3.5" />
                      Not Completed ({row.missingTitles.length} left)
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Edit Modal */}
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
              <h3 className="text-sm sm:text-base font-bold text-[#1F242B]">Edit Task</h3>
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
                  <span>Loading...</span>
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

                  {isMockHeader(editingHeader) && (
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
                    <label className="label">Passage / Instructions</label>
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

      {/* In-Module Student Submission Preview Modal */}
      {inspectStudent && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-[#1F242B]/50 p-3 sm:p-4"
          onClick={() => setInspectStudent(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5DEC9] bg-[#F7F4EE]">
              <div>
                <h3 className="text-sm sm:text-base font-bold text-[#1F242B]">
                  {inspectStudent.name} — Module Submissions
                </h3>
                <p className="text-xs text-[#5A626A]">{sectionMeta.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectStudent(null)}
                className="p-1.5 rounded-lg text-[#5A626A] hover:bg-[#EFEAE0]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-4">
              {loadingInspect ? (
                <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#5A626A]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
                  <span>Loading submissions...</span>
                </div>
              ) : inspectSubmissions.length === 0 ? (
                <p className="text-xs text-[#5A626A] text-center py-8">
                  No submissions found for this student in the selected tasks.
                </p>
              ) : (
                inspectSubmissions.map((sub) => {
                  const fileUrl = sub.file_url ? resolveSubmissionMediaUrl(sub.file_url) : "";
                  const fileMime = (sub.file_content_type || "").toLowerCase();
                  const fileNameLower = (sub.file_original_name || sub.file_url || "").toLowerCase();
                  const isAudioFile = Boolean(
                    fileUrl &&
                      (fileMime.startsWith("audio/") ||
                        /\.(mp3|wav|m4a|ogg|webm|aac|opus)(\?.*)?$/i.test(fileNameLower))
                  );
                  const isImageFile = Boolean(
                    fileUrl &&
                      !isAudioFile &&
                      (fileMime.startsWith("image/") ||
                        /\.(jpe?g|jfif|png|webp|gif|bmp|heic|heif|avif)(\?.*)?$/i.test(fileNameLower))
                  );
                  return (
                    <div
                      key={sub.id}
                      className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE]/60 p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-[#1F242B]">{sub.assignment_title}</p>
                          <p className="text-[11px] text-[#5A626A]">
                            Submitted {new Date(sub.submitted_at).toLocaleString()}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          {(sub.is_suspicious || sub.duplicate_of_submission_id) && (
                            <span
                              className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-300"
                              title={sub.flag_reason || "Possible duplicate submission"}
                            >
                              Possible Duplicate
                              {typeof sub.similarity_score === "number"
                                ? ` · ${Math.round(sub.similarity_score * 100)}%`
                                : ""}
                            </span>
                          )}
                          {sub.grade?.score != null && (
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                              Score: {sub.grade.score}/10
                            </span>
                          )}
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]">
                            {sub.status}
                          </span>
                        </div>
                      </div>

                      {(sub.is_suspicious || sub.duplicate_of_submission_id) && sub.flag_reason && (
                        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                          <span className="font-bold">Similarity Check:</span> {sub.flag_reason}
                        </div>
                      )}

                      {sub.text_answer && (
                        <div className="rounded-lg border border-[#E5DEC9] bg-[#FFFFFF] p-3 text-xs sm:text-sm text-[#1F242B] whitespace-pre-wrap max-h-60 overflow-y-auto">
                          {sub.text_answer}
                        </div>
                      )}

                      {isAudioFile && (
                        <audio controls src={fileUrl} className="w-full h-10" />
                      )}

                      {isImageFile && sub.file_url && (
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setViewerFile({
                                url: fileUrl,
                                fileName: sub.file_original_name || "Submitted photo",
                              })
                            }
                            className="rounded-lg overflow-hidden border border-[#E5DEC9] bg-[#FFFFFF] aspect-video hover:border-[#D97736] transition"
                          >
                            <AuthenticatedImage
                              url={sub.file_url}
                              alt={sub.file_original_name || "Submitted photo"}
                              className="w-full h-full object-cover"
                            />
                          </button>
                        </div>
                      )}

                      {sub.images && sub.images.length > 0 && (
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          {sub.images.map((img) => {
                            const rawImgUrl = `/api/v1/submissions/${sub.id}/images/${img.id}`;
                            const imgUrl = resolveSubmissionMediaUrl(rawImgUrl);
                            return (
                              <button
                                key={img.id}
                                type="button"
                                onClick={() => setViewerFile({ url: imgUrl, fileName: img.original_name || "Submission image" })}
                                className="rounded-lg overflow-hidden border border-[#E5DEC9] bg-[#FFFFFF] aspect-video hover:border-[#D97736] transition"
                              >
                                <AuthenticatedImage
                                  url={rawImgUrl}
                                  alt={img.original_name || "Submitted work"}
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {fileUrl && !isAudioFile && !isImageFile && (
                        <button
                          type="button"
                          onClick={() =>
                            setViewerFile({
                              url: fileUrl,
                              fileName: sub.file_original_name || "Submitted file",
                            })
                          }
                          className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] hover:bg-[#EFEAE0] text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5 transition"
                        >
                          <Eye className="w-3.5 h-3.5 text-[#D97736]" />
                          <span>View Attached File ({sub.file_original_name || "File"})</span>
                        </button>
                      )}

                      {sub.ai_feedback && (
                        <div className="rounded-lg border border-[#C5DBCC] bg-[#EEF5F0] p-3 text-xs text-[#1F242B] space-y-1">
                          <p className="font-bold text-[#3F7A5E]">
                            AI Examiner Feedback
                            {sub.ai_feedback.band_score != null ? ` · Band ${sub.ai_feedback.band_score}` : ""}
                          </p>
                          {sub.ai_feedback.overall_feedback && (
                            <p className="whitespace-pre-wrap text-[#1F242B]/90">
                              {sub.ai_feedback.overall_feedback}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {viewerFile && (
        <InAppFileViewerModal
          isOpen={true}
          url={viewerFile.url}
          fileName={viewerFile.fileName}
          onClose={() => setViewerFile(null)}
        />
      )}

      <CreateWritingMockModal
        open={mockModalOpen}
        onClose={() => setMockModalOpen(false)}
        groups={groups}
        onCreated={() => {
          setMockModalOpen(false);
          if (selectedGroupId) loadDetail(selectedGroupId, true);
        }}
      />
    </div>
  );
}
