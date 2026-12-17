import { FormEvent, useEffect, useState, useMemo } from "react";
import { format } from "date-fns";
import toast from "react-hot-toast";
import { EmptyState, LoadingRows, useConfirm, FileDownloadButton, Spinner } from "@/components/ui";
import { AssignmentDiscussionDrawer } from "@/components/AssignmentDiscussionDrawer";
import { CreateWritingMockModal } from "@/components/CreateWritingMockModal";
import { SpinPromptsManagerModal } from "@/components/SpinPromptsManagerModal";
import { createAssignment, deleteAssignment, listAssignments, listGroups, updateAssignmentInPlace, notifyParentsMissingHomework, uploadAssignmentExplanationVideo, setAssignmentExplanationVideoLink } from "@/services/lmsService";
import { AssignmentOut, Group } from "@/types";
import { compressImage } from "@/utils/imageCompressor";

function ImagePreviewItem({
  file,
  index,
  onRemove,
}: {
  file: File;
  index: number;
  onRemove: () => void;
}) {
  const [url, setUrl] = useState<string>("");

  useEffect(() => {
    const objUrl = URL.createObjectURL(file);
    setUrl(objUrl);
    return () => {
      URL.revokeObjectURL(objUrl);
    };
  }, [file]);

  return (
    <div className="relative group rounded-lg overflow-hidden border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 aspect-square shadow-sm">
      {url && (
        <img
          src={url}
          alt={file.name}
          className="w-full h-full object-cover"
        />
      )}
      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-between p-1.5">
        <span className="text-[10px] text-white font-medium truncate bg-black/60 px-1 py-0.5 rounded">
          #{index + 1}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onRemove();
          }}
          className="self-end rounded-full bg-red-600 text-white p-1 hover:bg-red-700 transition"
          title="Remove image"
        >
          ✕
        </button>
      </div>
    </div>
  );
}

export type TaskType = "reading" | "writing" | "dictation" | "vocabulary" | "book";
export type SubType = "text" | "link" | "image" | "file" | "csv";

export interface TaskBlock {
  id: string;
  type: TaskType;
  subType: SubType;
  content: string;
  bookLink?: string;
  unit?: string;
  pages?: string;
  file?: File | null;
}

export default function AssignmentsPage() {
  const [assignments, setAssignments] = useState<AssignmentOut[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupFilter, setGroupFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"active" | "all" | "archived">("active");
  const [isLoading, setIsLoading] = useState(true);
  const [showBuilder, setShowBuilder] = useState(false);
  const [discussionAssignment, setDiscussionAssignment] = useState<AssignmentOut | null>(null);
  const [alertingAssignmentId, setAlertingAssignmentId] = useState<string | null>(null);
  const [uploadingVideoId, setUploadingVideoId] = useState<string | null>(null);

  async function handleSetExplanationVideoLink(a: AssignmentOut) {
    const raw = window.prompt(
      "Paste explanation video link (YouTube, Vimeo, Loom, etc.). Students will ONLY see it after submitting:",
      a.explanation_video_url || ""
    );
    if (!raw || !raw.trim()) return;
    setUploadingVideoId(a.id);
    const toastId = toast.loading("Saving explanation video link...");
    try {
      await setAssignmentExplanationVideoLink(a.id, raw.trim(), "Explanation Video");
      toast.success("Video havolasi saqlandi! O'quvchilarga faqat topshirgach ochiladi.", {
        id: toastId,
        duration: 4500,
      });
      refresh();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Video havolasini saqlab bo'lmadi", { id: toastId });
    } finally {
      setUploadingVideoId(null);
    }
  }

  async function handleUploadExplanationVideo(a: AssignmentOut, file: File | null) {
    if (!file) return;
    setUploadingVideoId(a.id);
    const toastId = toast.loading("Video siqilmoqda va Backblaze B2 ga yuklanmoqda...");
    try {
      const res = await uploadAssignmentExplanationVideo(a.id, file);
      const mb = (res.compressed_size_bytes / (1024 * 1024)).toFixed(1);
      toast.success(`Video tahlil saqlandi (${mb} MB). O'quvchilarga faqat topshirgandan keyin ochiladi.`, {
        id: toastId,
        duration: 5000,
      });
      refresh();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Video tahlilni yuklab bo'lmadi", { id: toastId });
    } finally {
      setUploadingVideoId(null);
    }
  }

  async function handleAlertParents(a: AssignmentOut) {
    setAlertingAssignmentId(a.id);
    try {
      const res = await notifyParentsMissingHomework(a.id);
      toast.success(res.message || "Parent notifications processed successfully! 📩", { duration: 4500 });
      refresh();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to send parent alerts");
    } finally {
      setAlertingAssignmentId(null);
    }
  }
  const { confirm, ConfirmDialog } = useConfirm();

  // Builder state
  const [editingAssignment, setEditingAssignment] = useState<AssignmentOut | null>(null);
  const [groupId, setGroupId] = useState("");
  const [title, setTitle] = useState("");
  const [deadline, setDeadline] = useState("");
  const [prerequisiteId, setPrerequisiteId] = useState<string>("");
  const [tasks, setTasks] = useState<TaskBlock[]>([]);
  const [preservedMetaBlocks, setPreservedMetaBlocks] = useState<any[]>([]);
  const [assignmentImages, setAssignmentImages] = useState<File[]>([]);
  const [primaryDocFile, setPrimaryDocFile] = useState<File | null>(null);
  const [audioPromptFile, setAudioPromptFile] = useState<File | null>(null);
  const [externalResourceUrl, setExternalResourceUrl] = useState<string>("");
  const [mainInstructionsText, setMainInstructionsText] = useState<string>("");
  const [isSaving, setIsSaving] = useState(false);
  const [isCompressingImages, setIsCompressingImages] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<"published" | "draft">("published");
  const [spinPromptsOpen, setSpinPromptsOpen] = useState(false);
  const [writingMockOpen, setWritingMockOpen] = useState(false);

  useEffect(() => {
    listGroups(false).then((data) => {
      setGroups(data);
      if (data.length > 0) {
        setGroupId(data[0].id);
        applyGroupDefaultTime(data[0]);
      }
    }).catch(() => {});
  }, []);

  function extractCohortTime(group?: Group | null): string {
    if (!group) return "20:00";
    // 1. Check group name (e.g. "Upper-Intermediate 13:30", "Pre-IELTS 15:00")
    const nameMatch = group.name?.match(/\b([01]?[0-9]|2[0-3]):([0-5][0-9])\b/);
    if (nameMatch) {
      return `${nameMatch[1].padStart(2, "0")}:${nameMatch[2]}`;
    }
    // 2. Check group schedule (e.g. "Mon/Wed/Fri 16:00-17:30")
    if (group.schedule) {
      const schedMatch = group.schedule.match(/\b([01]?[0-9]|2[0-3]):([0-5][0-9])\b/);
      if (schedMatch) {
        return `${schedMatch[1].padStart(2, "0")}:${schedMatch[2]}`;
      }
    }
    // 3. Check group default_homework_time
    if (group.default_homework_time && /^\d{1,2}:\d{2}$/.test(group.default_homework_time)) {
      const [h, m] = group.default_homework_time.split(":");
      return `${h.padStart(2, "0")}:${m}`;
    }
    return "20:00";
  }

  function applyGroupDefaultTime(group?: Group, targetDate?: Date) {
    if (!group) return;
    const timeStr = extractCohortTime(group);
    const [hours, mins] = timeStr.split(":");
    const nowLocal = new Date();
    const dateObj = targetDate ? new Date(targetDate) : new Date(nowLocal.getTime() + 24 * 60 * 60 * 1000);
    dateObj.setHours(parseInt(hours || "20", 10), parseInt(mins || "0", 10), 0, 0);
    if (dateObj.getTime() <= nowLocal.getTime()) {
      dateObj.setDate(dateObj.getDate() + 1);
    }
    const formatted = format(dateObj, "yyyy-MM-dd'T'HH:mm");
    setDeadline(formatted);
  }

  function handleGroupChange(newGroupId: string) {
    setGroupId(newGroupId);
    const g = groups.find((grp) => grp.id === newGroupId);
    if (g) {
      // If deadline already selected, preserve that date but apply the cohort's class time!
      const existingDate = deadline ? new Date(deadline) : undefined;
      applyGroupDefaultTime(g, existingDate && !isNaN(existingDate.getTime()) ? existingDate : undefined);
    }
  }

  function handleOpenEdit(a: AssignmentOut) {
    setEditingAssignment(a);
    setGroupId(a.group_id);
    setTitle(a.title);
    setDeadline(format(new Date(a.deadline), "yyyy-MM-dd'T'HH:mm"));
    setPrerequisiteId(a.prerequisite_id || "");
    setAssignmentImages([]);
    setPrimaryDocFile(null);
    setAudioPromptFile(null);
    setExternalResourceUrl("");
    setMainInstructionsText("");
    setPreservedMetaBlocks([]);

    // Try parsing tasks from description if JSON
    try {
      const parsed = JSON.parse(a.description);
      if (Array.isArray(parsed)) {
        const isInternalMeta = (p: any) =>
          p &&
          typeof p === "object" &&
          (p.type === "ielts_writing_mock" ||
            p.type === "ielts_mock" ||
            p.type === "writing_challenge" ||
            p.type === "explanation_video" ||
            p.type === "html_task_content" ||
            p.is_writing_mock === true ||
            p.is_mock === true ||
            p.is_challenge === true ||
            Boolean(p.explanation_video_path) ||
            Boolean(p.html_content));

        const metaBlocks = parsed.filter(isInternalMeta);
        setPreservedMetaBlocks(metaBlocks);

        const linkBlock = parsed.find((p: any) => p.id === "external_resource" || (p.subType === "link" && p.content));
        if (linkBlock) {
          setExternalResourceUrl(linkBlock.content || linkBlock.bookLink || "");
        }
        const promptBlock = parsed.find((p: any) => p.id === "main_prompt");
        const mockBlock = metaBlocks.find((p: any) => p.type === "ielts_writing_mock" || p.is_writing_mock === true);
        if (promptBlock) {
          setMainInstructionsText(promptBlock.content || "");
        } else if (mockBlock && typeof mockBlock.instructions === "string") {
          setMainInstructionsText(mockBlock.instructions);
        }

        setTasks(
          parsed
            .filter((p: any) => !isInternalMeta(p) && p.id !== "main_prompt" && p.id !== "external_resource")
            .map((p: any) => ({
            id: p.id || Math.random().toString(36).substring(2, 9),
            type: p.type || "reading",
            subType: p.subType || "text",
            content: p.content || "",
            bookLink: p.bookLink || "",
            unit: p.unit || "",
            pages: p.pages || "",
            file: null,
          }))
        );
      } else {
        setMainInstructionsText(a.description);
        setTasks([]);
      }
    } catch {
      setMainInstructionsText(a.description);
      setTasks([]);
    }

    setShowBuilder(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function refresh() {
    setIsLoading(true);
    listAssignments(groupFilter || undefined, "homework")
      .then(setAssignments)
      .catch(() => toast.error("Failed to load assignments"))
      .finally(() => setIsLoading(false));
  }

  useEffect(refresh, [groupFilter]);

  function handleDelete(a: AssignmentOut) {
    confirm(`Delete "${a.title}"? All related submissions and grades will be removed.`, async () => {
      try {
        await deleteAssignment(a.id);
        // Immediately filter out the deleted assignment from local React state so it vanishes instantly
        setAssignments((prev) => prev.filter((item) => item.id !== a.id));
        toast.success("Assignment permanently deleted");
      } catch (err: any) {
        toast.error(err?.response?.data?.detail ?? "Failed to delete assignment");
      }
    });
  }

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    e.preventDefault();
    e.stopPropagation(); // Stop native form triggers

    const files = e.target.files;
    if (!files || files.length === 0) return;

    // Convert FileList to Array safely
    const fileArray = Array.from(files);
    setIsCompressingImages(true);

    try {
      // Process photos SEQUENTIALLY to prevent mobile tab memory spike/crash
      const processedPhotos: File[] = [];
      for (const file of fileArray) {
        if (file.size > 20 * 1024 * 1024) {
          toast.error(`"${file.name}" fayl hajmi juda katta (maksimal 20MB)`);
          continue;
        }
        try {
          const compressed = await compressImage(file, 1600, 0.72);
          processedPhotos.push(compressed);
        } catch (compErr) {
          console.warn("Compression fallback:", compErr);
          processedPhotos.push(file);
        }
      }

      setAssignmentImages((prev) => {
        const remainingSlots = 10 - prev.length;
        if (remainingSlots <= 0) {
          toast.error("Maximum 10 images can be attached");
          return prev;
        }
        const toAdd = processedPhotos.slice(0, remainingSlots);
        if (processedPhotos.length > remainingSlots) {
          toast.error(`Only ${remainingSlots} images were added (max 10)`);
        } else {
          toast.success(`${toAdd.length} images prepared 📸`);
        }
        return [...prev, ...toAdd];
      });
    } catch (err) {
      console.error("Image attachment error:", err);
      toast.error("Failed to attach images.");
    } finally {
      setIsCompressingImages(false);
      // Reset input value so the same file can be re-selected if needed
      e.target.value = "";
    }
  };

  function handleAddTask() {
    const newTask: TaskBlock = {
      id: Math.random().toString(36).substring(2, 9),
      type: "reading",
      subType: "text",
      content: "",
    };
    setTasks([...tasks, newTask]);
  }

  function handleUpdateTask(id: string, updates: Partial<TaskBlock>) {
    setTasks((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const updated = { ...t, ...updates };
        // Reset subType if type changed
        if (updates.type && updates.type !== t.type) {
          if (updates.type === "dictation") updated.subType = "file";
          else if (updates.type === "book") updated.subType = "link";
          else updated.subType = "text";
          updated.content = "";
          updated.bookLink = "";
          updated.unit = "";
          updated.pages = "";
          updated.file = null;
        }
        return updated;
      })
    );
  }

  function handleRemoveTask(id: string) {
    setTasks((prev) => prev.filter((t) => t.id !== id));
  }

  const isPastDeadlineSelected = useMemo(() => {
    if (!deadline) return false;
    const t = new Date(deadline).getTime();
    return !isNaN(t) && t < Date.now();
  }, [deadline]);

  const filteredAssignments = useMemo(() => {
    return assignments.filter((a) => {
      // Strictly isolate regular homework assignments: exclude Challenges, Listening/Reading Studio modules, and IELTS Mocks
      if (
        a.is_challenge === true ||
        Boolean(a.lr_module_type) ||
        a.is_mock === true ||
        a.is_writing_mock === true ||
        /\.(html?)$/i.test(a.file_original_name || "")
      ) {
        return false;
      }
      if (groupFilter && a.group_id !== groupFilter) return false;
      if (statusFilter === "active") return a.status !== "archived";
      if (statusFilter === "archived") return a.status === "archived";
      return true; // "all"
    });
  }, [assignments, groupFilter, statusFilter]);

  const sortedAssignments = useMemo(() => {
    const now = Date.now();
    return [...filteredAssignments].sort((a, b) => {
      const aTime = new Date(a.deadline).getTime();
      const bTime = new Date(b.deadline).getTime();
      const aActive = aTime >= now;
      const bActive = bTime >= now;
      if (aActive && !bActive) return -1;
      if (!aActive && bActive) return 1;
      if (aActive && bActive) return aTime - bTime;
      return bTime - aTime;
    });
  }, [filteredAssignments]);

  async function handleCreateAssignment(e: FormEvent) {
    e.preventDefault();
    if (!groupId) {
      toast.error("Please select a group");
      return;
    }
    if (!title.trim()) {
      toast.error("Please enter assignment title");
      return;
    }
    if (!deadline) {
      toast.error("Please set a deadline");
      return;
    }

    const parsedDate = new Date(deadline);
    if (isNaN(parsedDate.getTime())) {
      toast.error("Invalid deadline date format");
      return;
    }

    // Find any attached files
    let primaryFile: File | null = audioPromptFile || primaryDocFile;
    let vocabFile: File | null = null;

    for (const task of tasks) {
      if (task.file) {
        if (task.file.size > 10 * 1024 * 1024) {
          toast.error(`File "${task.file.name}" exceeds 10 MB limit`);
          return;
        }
        if (task.type === "vocabulary" && task.subType === "csv") {
          vocabFile = task.file;
        } else if (!primaryFile) {
          primaryFile = task.file;
        }
      }
    }

    setIsSaving(true);
    try {
      const taskDataForJson = (tasks || []).map((t) => ({
        id: t.id,
        type: t.type,
        subType: t.subType,
        content: t.content || "",
        bookLink: t.bookLink || "",
        unit: t.unit || "",
        pages: t.pages || "",
        fileName: t.file?.name ?? null,
      }));

      if (mainInstructionsText.trim() && !taskDataForJson.some((t) => t.content === mainInstructionsText.trim())) {
        taskDataForJson.unshift({
          id: "main_prompt",
          type: "reading",
          subType: "text",
          content: mainInstructionsText.trim(),
          bookLink: "",
          unit: "",
          pages: "",
          fileName: null,
        });
      }

      if (externalResourceUrl.trim() && !taskDataForJson.some((t) => t.content === externalResourceUrl.trim() || t.bookLink === externalResourceUrl.trim())) {
        taskDataForJson.push({
          id: "external_resource",
          type: "reading",
          subType: "link",
          content: externalResourceUrl.trim(),
          bookLink: externalResourceUrl.trim(),
          unit: "",
          pages: "",
          fileName: null,
        });
      }

      if (editingAssignment && preservedMetaBlocks.length > 0) {
        const syncedMeta = preservedMetaBlocks.map((m) =>
          m && (m.type === "ielts_writing_mock" || m.is_writing_mock === true) && mainInstructionsText.trim()
            ? { ...m, instructions: mainInstructionsText.trim() }
            : m
        );
        taskDataForJson.push(...syncedMeta);
      }

      const descriptionPayload = JSON.stringify(taskDataForJson);

      const formData = new FormData();
      formData.append("group_id", groupId);
      formData.append("title", title.trim());
      formData.append("description", descriptionPayload);
      formData.append("deadline", parsedDate.toISOString());
      formData.append("status", submitStatus);
      if (prerequisiteId) formData.append("prerequisite_id", prerequisiteId);

      // Ghost file protection: strictly filter non-empty File instances
      if (primaryFile instanceof File && primaryFile.size > 0) {
        formData.append("file", primaryFile);
      }
      if (vocabFile instanceof File && vocabFile.size > 0) {
        formData.append("vocab_file", vocabFile);
      }
      if (assignmentImages.length > 0) {
        assignmentImages
          .filter((img) => img instanceof File && img.size > 0)
          .forEach((img) => formData.append("images", img));
      }

      if (editingAssignment) {
        const updated = await updateAssignmentInPlace(editingAssignment.id, formData);
        setAssignments((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        toast.success("Assignment saved and updated successfully! ⚡");
      } else {
        const created = await createAssignment(formData);
        setAssignments((prev) => [created, ...prev]);
        toast.success("Assignment created successfully! ⚡");
      }
      setEditingAssignment(null);
      setTitle("");
      setDeadline("");
      setPrerequisiteId("");
      setTasks([]);
      setAssignmentImages([]);
      setPrimaryDocFile(null);
      setAudioPromptFile(null);
      setExternalResourceUrl("");
      setMainInstructionsText("");
      setShowBuilder(false);
      refresh();
    } catch (err: any) {
      console.error("Save assignment error details:", err?.response?.data || err);
      if (err?.code === "ECONNABORTED" || err?.message?.includes("timeout")) {
        toast.error("Server request timed out. Please check file sizes and try again.");
      } else if (err?.message === "Network Error" && !err?.response) {
        toast.error("Network Error: Connection lost or server is starting up. Please try again in a few seconds.");
      } else {
        const detail = err?.response?.data?.detail;
        const errorMsg =
          typeof detail === "string"
            ? detail
            : Array.isArray(detail)
            ? detail.map((d: any) => d.msg || JSON.stringify(d)).join(", ")
            : err?.message || "Failed to save assignment";
        toast.error(errorMsg);
      }
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-white">Assignments</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">Create, manage, and assign homework</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className="min-h-[44px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-[#D97736] hover:bg-[#BF6326] active:scale-95 text-white shadow-xs flex items-center gap-2 transition-all cursor-pointer"
            onClick={() => setWritingMockOpen(true)}
            title="Create a group-scoped Computer-Delivered IELTS Writing Mock (.html) with instant AI feedback"
          >
            <span>📝</span>
            <span>IELTS Writing Mock</span>
          </button>
          <button
            type="button"
            className="min-h-[44px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white hover:bg-[#EFEAE0] dark:bg-zinc-800 dark:hover:bg-zinc-700 active:scale-95 text-[#1F242B] dark:text-white border border-[#E5DEC9] dark:border-zinc-700 shadow-2xs flex items-center gap-2 transition-all cursor-pointer"
            onClick={() => setSpinPromptsOpen(true)}
            title="Manage Speaking Questions & Writing Topics for student spin wheels"
          >
            <span>🎡</span>
            <span>Spin Prompts</span>
          </button>
          <button
            type="button"
            className="btn-primary text-xs sm:text-sm py-2 px-4 rounded-xl font-bold shadow-xs"
            onClick={() => {
              if (!showBuilder && groups.length > 0 && !groupId) {
                setGroupId(groups[0].id);
              }
              setShowBuilder(!showBuilder);
            }}
          >
            {showBuilder ? "Close Builder" : "+ New Assignment"}
          </button>
        </div>
      </div>

      {/* Prominent Quick Tool Banner: Speaking & Writing Spin Prompts Manager */}
      <div className="p-4 sm:p-5 rounded-2xl bg-[#FFFFFF] border border-[#E5DEC9] flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-[#EFEAE0] border border-[#E5DEC9] text-[#D97736] flex items-center justify-center text-2xl shrink-0">
            🎡
          </div>
          <div>
            <h3 className="text-sm sm:text-base font-bold text-[#1F242B] flex items-center gap-2 flex-wrap">
              <span>Speaking &amp; Writing Spin Prompts Manager</span>
              <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                Active
              </span>
            </h3>
            <p className="text-xs text-[#5A626A] mt-0.5">
              Manage teacher-configured Speaking Questions and Writing Topics that students spin during homework submissions.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSpinPromptsOpen(true)}
          className="min-h-[44px] px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-[#D97736] hover:bg-[#BF6326] active:scale-95 text-white shadow-xs flex items-center justify-center gap-2 transition cursor-pointer shrink-0"
        >
          <span>Open Spin Prompts</span>
        </button>
      </div>

      {/* Inline Assignment Builder */}
      {showBuilder && (
        <form onSubmit={(e) => { e.preventDefault(); handleCreateAssignment(e); }} className="card space-y-5 border-2 border-brand-200 dark:border-brand-800/60 bg-white dark:bg-[#161B22]">
          <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-3">
            <div>
              <h2 className="text-lg font-bold text-zinc-900 dark:text-white">
                {editingAssignment ? `Edit Assignment: ${editingAssignment.title}` : "Create Assignment"}
              </h2>
              {editingAssignment && (
                <p className="text-xs text-amber-600 dark:text-amber-400 font-medium">
                  In-place editing: Preserves ID, student submissions, grades, and stars intact.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setShowBuilder(false);
                setEditingAssignment(null);
              }}
              className="text-xs font-medium text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
            >
              ✕ Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="label">Assignment Title *</label>
              <input
                required
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Unit 4 Reading & Vocabulary"
              />
            </div>

            <div>
              <label className="label">Group *</label>
              <select
                required
                className="input"
                value={groupId}
                onChange={(e) => handleGroupChange(e.target.value)}
              >
                <option value="" disabled>Select group</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.english_level.replace("_", " ")})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="label mb-0">Deadline *</label>
                {groups.find((g) => g.id === groupId) && (
                  <span className="text-[11px] font-mono text-[#D97736] dark:text-indigo-400 font-semibold">
                    Cohort Time: {extractCohortTime(groups.find((g) => g.id === groupId))}
                  </span>
                )}
              </div>
              <input
                required
                type="datetime-local"
                className="input"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
              />
              <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                <span className="text-[10px] text-zinc-400 font-medium uppercase tracking-wider">Quick:</span>
                <button
                  type="button"
                  onClick={() => {
                    const g = groups.find((grp) => grp.id === groupId);
                    const d = new Date();
                    d.setDate(d.getDate() + 1);
                    applyGroupDefaultTime(g, d);
                  }}
                  className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 transition active:scale-95"
                >
                  Tomorrow
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const g = groups.find((grp) => grp.id === groupId);
                    const d = new Date();
                    d.setDate(d.getDate() + 2);
                    applyGroupDefaultTime(g, d);
                  }}
                  className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 transition active:scale-95"
                >
                  +2 Days
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const g = groups.find((grp) => grp.id === groupId);
                    const d = new Date();
                    d.setDate(d.getDate() + 3);
                    applyGroupDefaultTime(g, d);
                  }}
                  className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 transition active:scale-95"
                >
                  +3 Days
                </button>
              </div>

              {isPastDeadlineSelected && (
                <div className="flex items-center justify-between gap-2 mt-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-800 dark:text-amber-300 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="text-base shrink-0">⚠️</span>
                    <div>
                      <span className="font-semibold block">Warning: This deadline is in the past ({format(new Date(deadline), "MMM d, yyyy HH:mm")}).</span>
                      <span className="text-[11px] opacity-80">Students will see this assignment in their Past Deadlines hub.</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const g = groups.find((grp) => grp.id === groupId);
                      const d = new Date();
                      d.setDate(d.getDate() + 1);
                      applyGroupDefaultTime(g, d);
                    }}
                    className="shrink-0 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[11px] transition shadow-xs active:scale-95"
                  >
                    Set to Tomorrow ⚡
                  </button>
                </div>
              )}
            </div>

            <div>
              <label className="label">Prerequisite Task (Sequential Lock)</label>
              <select
                className="input"
                value={prerequisiteId}
                onChange={(e) => setPrerequisiteId(e.target.value)}
              >
                <option value="">None (Available immediately)</option>
                {assignments
                  .filter((a) => !groupId || a.group_id === groupId)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      Task: {a.title}
                    </option>
                  ))}
              </select>
              <p className="text-[11px] text-zinc-400 dark:text-zinc-500 mt-0.5">
                Students must finish this task before unlocking this assignment.
              </p>
            </div>
          </div>

          {/* Universal 4-Way Teacher Attachment Suite */}
          <div className="rounded-2xl border border-brand-200 dark:border-brand-850 bg-brand-50/[0.15] dark:bg-brand-950/[0.1] p-5 space-y-5">
            <div>
              <h3 className="text-sm font-bold text-zinc-900 dark:text-white flex items-center gap-2">
                <span>📎</span> 4-Way Learning Materials & Attachments
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                Attach workbook photos, document files, audio instructions, or external links
              </p>
            </div>

            {/* 1. Main Instructions / Text Prompt */}
            <div className="space-y-1.5">
              <label className="label flex items-center justify-between">
                <span>✍️ Assignment Prompt & Detailed Instructions</span>
                <span className="text-[11px] text-zinc-400 font-normal">Supports rich text & markdown</span>
              </label>
              <textarea
                rows={4}
                className="input text-xs w-full bg-white dark:bg-zinc-900 leading-relaxed font-sans resize-y"
                placeholder="Type comprehensive instructions, questions, reading passages, or criteria for your students..."
                value={mainInstructionsText}
                onChange={(e) => setMainInstructionsText(e.target.value)}
              />
            </div>

            {/* 2. External Resource Link (YouTube / Drive / Notion / Docs) */}
            <div className="space-y-1.5">
              <label className="label flex items-center justify-between">
                <span>🔗 External Resource Link (YouTube / Google Drive / Notion / Docs)</span>
                {externalResourceUrl.trim() && (
                  <a
                    href={externalResourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-0.5"
                  >
                    Test Link ↗
                  </a>
                )}
              </label>
              <input
                type="url"
                className="input text-xs font-mono"
                placeholder="https://drive.google.com/... or https://youtube.com/..."
                value={externalResourceUrl}
                onChange={(e) => setExternalResourceUrl(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* 3. Primary Homework Attachment (Image, PDF, or CDI HTML Task) */}
              <div className="space-y-1.5">
                <label className="label">📎 Primary Attachment (HTML CDI Task, Image, or PDF)</label>
                <div className="flex items-center gap-2">
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp,.html,.htm,text/html,.pdf,application/pdf"
                    className="input text-xs file:mr-2 file:py-1 file:px-2.5 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-brand-50 dark:file:bg-brand-950 file:text-brand-700 dark:file:text-brand-300"
                    onChange={(e) => {
                      e.stopPropagation();
                      const f = e.target.files?.[0] ?? null;
                      if (
                        f &&
                        !f.type.startsWith("image/") &&
                        f.type !== "text/html" &&
                        f.type !== "application/pdf" &&
                        !/\.(jpe?g|png|webp|html?|pdf)$/i.test(f.name)
                      ) {
                        toast.error("Supported primary attachments: HTML task files, JPEG, PNG, WebP, or PDF.");
                        e.target.value = "";
                        setPrimaryDocFile(null);
                        return;
                      }
                      setPrimaryDocFile(f);
                    }}
                  />
                  {primaryDocFile && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setPrimaryDocFile(null);
                      }}
                      className="text-red-500 hover:text-red-700 text-xs px-2"
                      title="Clear file"
                    >
                      ✕
                    </button>
                  )}
                </div>
                {primaryDocFile && (
                  <p className="text-[11px] text-[#3F7A5E] dark:text-emerald-400">
                    ✓ Attached: {primaryDocFile.name} ({(primaryDocFile.size / (1024 * 1024)).toFixed(1)} MB)
                  </p>
                )}
              </div>

              {/* 4. Audio Prompt File (MP3, WAV, M4A) */}
              <div className="space-y-1.5">
                <label className="label">🎙️ Audio Prompt / Listening Audio (MP3, WAV, M4A)</label>
                <div className="flex items-center gap-2">
                  <input
                    type="file"
                    accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm"
                    className="input text-xs file:mr-2 file:py-1 file:px-2.5 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-rose-50 dark:file:bg-rose-950 file:text-rose-700 dark:file:text-rose-300"
                    onChange={(e) => {
                      e.stopPropagation();
                      setAudioPromptFile(e.target.files?.[0] ?? null);
                    }}
                  />
                  {audioPromptFile && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setAudioPromptFile(null);
                      }}
                      className="text-red-500 hover:text-red-700 text-xs px-2"
                      title="Clear audio"
                    >
                      ✕
                    </button>
                  )}
                </div>
                {audioPromptFile && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400">
                    ✓ Audio attached: {audioPromptFile.name} ({(audioPromptFile.size / 1024).toFixed(0)} KB)
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Multi-Image Uploader (Max 10 Images) */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/50 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-zinc-900 dark:text-white">🖼️ Assignment Images</h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Add up to 10 images (charts, book scans, diagrams, infographics). Max 10MB per image.
                </p>
              </div>
              <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${
                assignmentImages.length >= 10
                  ? "bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300"
                  : "bg-brand-50 dark:bg-brand-950/40 text-brand-700 dark:text-brand-300"
              }`}>
                {assignmentImages.length} / 10 images
              </span>
            </div>

            {assignmentImages.length < 10 && (
              <div>
                <input
                  id="teacher-photo-input"
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp,image/heic,.jpg,.jpeg,.png,.webp,.heic"
                  className="hidden"
                  onChange={handlePhotoUpload}
                />
                <button
                  type="button"
                  disabled={isCompressingImages}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    document.getElementById("teacher-photo-input")?.click();
                  }}
                  className="w-full flex flex-col items-center justify-center border-2 border-dashed border-zinc-300 dark:border-zinc-700 hover:border-brand-400 bg-white dark:bg-zinc-900 rounded-xl p-4 cursor-pointer transition-colors"
                >
                  <span className="text-2xl mb-1">{isCompressingImages ? "⏳" : "📸"}</span>
                  <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                    {isCompressingImages ? "Compressing and preparing images..." : "Click to upload images"}
                  </span>
                  <span className="text-[11px] text-zinc-400 dark:text-zinc-500">JPG, PNG, WEBP, HEIC (automatically compressed)</span>
                </button>
              </div>
            )}

            {assignmentImages.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3 pt-1">
                {assignmentImages.map((file, idx) => (
                  <ImagePreviewItem
                    key={`${file.name}-${idx}`}
                    file={file}
                    index={idx}
                    onRemove={() => setAssignmentImages((prev) => prev.filter((_, i) => i !== idx))}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Homework Tasks Section */}
          <div className="space-y-4 pt-2">
            <div className="flex items-center justify-between border-t border-zinc-100 dark:border-zinc-800 pt-4">
              <div>
                <h3 className="text-base font-semibold text-zinc-900 dark:text-white">Homework Tasks</h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">Add tasks for reading, writing, dictation, vocabulary, or book exercises</p>
              </div>
              <button
                type="button"
                onClick={handleAddTask}
                className="btn-secondary text-xs font-medium"
              >
                + Add Task
              </button>
            </div>

            {tasks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 p-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
                No tasks added yet. Click <strong>+ Add Task</strong> above to add tasks.
              </div>
            ) : (
              <div className="space-y-4">
                {tasks.map((task, idx) => (
                  <div key={task.id} className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/60 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-500 text-xs font-bold text-white">
                          {idx + 1}
                        </span>
                        <select
                          className="input py-1 text-xs font-semibold uppercase tracking-wider max-w-[160px]"
                          value={task.type}
                          onChange={(e) => handleUpdateTask(task.id, { type: e.target.value as TaskType })}
                        >
                          <option value="reading">Reading</option>
                          <option value="writing">Writing</option>
                          <option value="dictation">Dictation</option>
                          <option value="vocabulary">Vocabulary</option>
                          <option value="book">Book</option>
                        </select>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleRemoveTask(task.id)}
                        className="text-xs font-medium text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-300"
                      >
                        ✕ Remove
                      </button>
                    </div>

                    {/* SubType & Content for Reading / Writing */}
                    {(task.type === "reading" || task.type === "writing") && (
                      <div className="space-y-3">
                        <div className="flex gap-2">
                          {(["text", "link", "image"] as SubType[]).map((sub) => (
                            <button
                              key={sub}
                              type="button"
                              onClick={() => handleUpdateTask(task.id, { subType: sub, content: "", file: null })}
                              className={`rounded-lg px-2.5 py-1 text-xs font-medium capitalize transition ${
                                task.subType === sub
                                  ? "bg-brand-500 text-white"
                                  : "bg-white dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-700"
                              }`}
                            >
                              {sub}
                            </button>
                          ))}
                        </div>

                        {task.subType === "text" && (
                          <textarea
                            rows={3}
                            className="input"
                            value={task.content}
                            onChange={(e) => handleUpdateTask(task.id, { content: e.target.value })}
                            placeholder={task.type === "reading" ? "Enter reading passage, instructions, or text..." : "Enter writing prompt, topic, or instructions..."}
                          />
                        )}

                        {task.subType === "link" && (
                          <input
                            type="url"
                            className="input"
                            value={task.content}
                            onChange={(e) => handleUpdateTask(task.id, { content: e.target.value })}
                            placeholder="https://example.com/article"
                          />
                        )}

                        {task.subType === "image" && (
                          <div>
                            <input
                              type="file"
                              accept="image/*"
                              className="input text-xs"
                              onChange={(e) => {
                                e.stopPropagation();
                                handleUpdateTask(task.id, { file: e.target.files?.[0] ?? null });
                              }}
                            />
                            <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">JPG, PNG, WEBP image (max 10MB)</p>
                          </div>
                        )}

                        {task.subType === "file" && (
                          <div>
                            <input
                              type="file"
                              accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.html,.htm,text/html"
                              className="input text-xs"
                              onChange={(e) => {
                                e.stopPropagation();
                                handleUpdateTask(task.id, { file: e.target.files?.[0] ?? null });
                              }}
                            />
                            <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">PDF, HTML (Split-Screen Task), DOC, DOCX, XLS, PPT (max 10MB)</p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Dictation */}
                    {task.type === "dictation" && (
                      <div className="space-y-3">
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleUpdateTask(task.id, { subType: "file", content: "", file: null })}
                            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                              task.subType === "file"
                                ? "bg-brand-500 text-white"
                                : "bg-white dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-700"
                            }`}
                          >
                            Audio file
                          </button>
                          <button
                            type="button"
                            onClick={() => handleUpdateTask(task.id, { subType: "link", content: "", file: null })}
                            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                              task.subType === "link"
                                ? "bg-brand-500 text-white"
                                : "bg-white dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-700"
                            }`}
                          >
                            Link
                          </button>
                        </div>

                        {task.subType === "file" && (
                          <div>
                            <input
                              type="file"
                              accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm"
                              className="input text-xs"
                              onChange={(e) => {
                                e.stopPropagation();
                                handleUpdateTask(task.id, { file: e.target.files?.[0] ?? null });
                              }}
                            />
                            <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">Audio file: MP3, WAV, M4A, OGG, WEBM (max 10MB)</p>
                          </div>
                        )}

                        {task.subType === "link" && (
                          <input
                            type="url"
                            className="input"
                            value={task.content}
                            onChange={(e) => handleUpdateTask(task.id, { content: e.target.value })}
                            placeholder="https://... (Audio link or listening resource)"
                          />
                        )}
                      </div>
                    )}

                    {/* Vocabulary */}
                    {task.type === "vocabulary" && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap gap-2">
                          {(["text", "link", "image", "csv"] as SubType[]).map((sub) => (
                            <button
                              key={sub}
                              type="button"
                              onClick={() => handleUpdateTask(task.id, { subType: sub, content: "", file: null })}
                              className={`rounded-lg px-2.5 py-1 text-xs font-medium uppercase transition ${
                                task.subType === sub
                                  ? "bg-brand-500 text-white"
                                  : "bg-white dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-700"
                              }`}
                            >
                              {sub}
                            </button>
                          ))}
                        </div>

                        {task.subType === "text" && (
                          <textarea
                            rows={3}
                            className="input"
                            value={task.content}
                            onChange={(e) => handleUpdateTask(task.id, { content: e.target.value })}
                            placeholder="Type vocabulary words (e.g. apple - olma, opportunity - imkoniyat)..."
                          />
                        )}

                        {task.subType === "link" && (
                          <input
                            type="url"
                            className="input"
                            value={task.content}
                            onChange={(e) => handleUpdateTask(task.id, { content: e.target.value })}
                            placeholder="https://quizlet.com/... or vocabulary link"
                          />
                        )}

                        {task.subType === "image" && (
                          <div>
                            <input
                              type="file"
                              accept="image/*"
                              className="input text-xs"
                              onChange={(e) => {
                                e.stopPropagation();
                                handleUpdateTask(task.id, { file: e.target.files?.[0] ?? null });
                              }}
                            />
                            <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">Vocabulary chart image (max 10MB)</p>
                          </div>
                        )}

                        {task.subType === "file" && (
                          <div>
                            <input
                              type="file"
                              accept=".pdf,.doc,.docx,.txt"
                              className="input text-xs"
                              onChange={(e) => {
                                e.stopPropagation();
                                handleUpdateTask(task.id, { file: e.target.files?.[0] ?? null });
                              }}
                            />
                            <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">Vocabulary document (max 10MB)</p>
                          </div>
                        )}

                        {task.subType === "csv" && (
                          <div>
                            <input
                              type="file"
                              accept=".csv"
                              className="input text-xs"
                              onChange={(e) => {
                                e.stopPropagation();
                                handleUpdateTask(task.id, { file: e.target.files?.[0] ?? null });
                              }}
                            />
                            <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">CSV format: <code>word,translation</code> per line</p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Book */}
                    {task.type === "book" && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="sm:col-span-1">
                          <label className="label">Book Link / Resource</label>
                          <input
                            type="url"
                            className="input"
                            value={task.bookLink ?? ""}
                            onChange={(e) => handleUpdateTask(task.id, { bookLink: e.target.value })}
                            placeholder="https://..."
                          />
                        </div>
                        <div>
                          <label className="label">Unit</label>
                          <input
                            className="input"
                            value={task.unit ?? ""}
                            onChange={(e) => handleUpdateTask(task.id, { unit: e.target.value })}
                            placeholder="e.g. 25"
                          />
                        </div>
                        <div>
                          <label className="label">Pages</label>
                          <input
                            className="input"
                            value={task.pages ?? ""}
                            onChange={(e) => handleUpdateTask(task.id, { pages: e.target.value })}
                            placeholder="e.g. 120–125"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end items-center gap-3 border-t border-zinc-100 dark:border-zinc-800 pt-4">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setShowBuilder(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              onClick={() => setSubmitStatus("draft")}
              className="btn-secondary border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-xs font-semibold"
            >
              {isSaving ? "Saving..." : "Save as Draft (Batch)"}
            </button>
            <button
              type="submit"
              disabled={isSaving}
              onClick={() => setSubmitStatus("published")}
              className="btn-primary text-xs font-semibold"
            >
              {isSaving ? "Publishing..." : "Publish Now"}
            </button>
          </div>
        </form>
      )}

      {/* Assignment List Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 dark:border-zinc-800 pb-3">
        <div className="flex items-center gap-3">
          <select
            className="input max-w-[220px]"
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
          >
            <option value="">All active groups</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </div>

        {/* Tabbed Status Filter */}
        <div className="flex items-center bg-zinc-100 dark:bg-zinc-800/80 p-1 rounded-xl gap-1 border border-zinc-200/60 dark:border-zinc-700/50 text-xs">
          <button
            type="button"
            onClick={() => setStatusFilter("active")}
            className={`px-3 py-1.5 rounded-lg font-medium transition ${
              statusFilter === "active"
                ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-white shadow-sm font-semibold"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            ⚡ Active / Drafts
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("all")}
            className={`px-3 py-1.5 rounded-lg font-medium transition ${
              statusFilter === "all"
                ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-white shadow-sm font-semibold"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("archived")}
            className={`px-3 py-1.5 rounded-lg font-medium transition ${
              statusFilter === "archived"
                ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-white shadow-sm font-semibold"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            📦 Archived
          </button>
        </div>
      </div>

      {isLoading ? (
        <LoadingRows rows={5} />
      ) : sortedAssignments.length === 0 ? (
        <EmptyState title="No assignments yet" description="Click '+ New Assignment' above to create homework." />
      ) : (
        <div className="space-y-3">
          {sortedAssignments.map((a) => {
            const isCardActive = new Date(a.deadline).getTime() >= Date.now();
            return (
            <div
              key={a.id}
              className={`card flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border transition-all ${
                isCardActive
                  ? "border-indigo-500/40 ring-1 ring-indigo-500/15 shadow-sm bg-white dark:bg-[#111827] hover:border-indigo-500/60"
                  : "opacity-75 hover:opacity-100 transition-opacity bg-zinc-50/60 dark:bg-zinc-900/40 border-zinc-200/60 dark:border-zinc-800"
              }`}
            >
              <div className="space-y-1.5 flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-bold text-zinc-900 dark:text-white text-base">{a.title}</p>
                  <span className="text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-brand-50 dark:bg-brand-950/40 text-brand-700 dark:text-brand-300 border border-brand-200 dark:border-brand-800">
                    {a.group_name}
                  </span>
                  {isCardActive ? (
                    <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#EEF5F0]0/10 text-[#3F7A5E] dark:text-emerald-400 border border-emerald-500/30 flex items-center gap-1 font-mono">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#EEF5F0]0 animate-pulse" />
                      ACTIVE CYCLE {a.cycle_number ?? 1}
                    </span>
                  ) : (
                    <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-slate-500/10 text-slate-500 dark:text-slate-400 border border-slate-500/20 font-mono">
                      PAST DEADLINE (C{a.cycle_number ?? 1})
                    </span>
                  )}
                  <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-[#BF6326] dark:text-indigo-300 border border-[#E5DEC9] dark:border-indigo-800">
                    {a.status.toUpperCase()}
                  </span>
                  {(a.is_writing_mock || /\.(html?)$/i.test(a.file_original_name || "")) && (
                    <span className="text-xs font-extrabold px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 flex items-center gap-1">
                      📝 IELTS CDI MOCK {a.mock_task_type === "task2" ? "· Task 2" : "· Task 1"}
                      {a.target_student_ids && a.target_student_ids.length > 0 ? ` (${a.target_student_ids.length} students)` : ""}
                    </span>
                  )}
                  {Boolean(a.has_explanation_video) && (
                    <span
                      className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#EFEAE0] text-[#1F242B] border border-[#E5DEC9] flex items-center gap-1"
                      title={a.explanation_video_name || "Explanation video attached"}
                    >
                      🎬 Explanation Video
                    </span>
                  )}
                  {a.sequence_track && a.sequence_number != null && (
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#F7F4EE] text-[#1F242B] border border-[#E5DEC9]">
                      {a.sequence_track === "listening" ? "🎧 Listening" : "📖 Reading"} #{a.sequence_number}
                    </span>
                  )}
                  {Boolean(a.parent_notification_sent || (a.parent_notifications_sent_count ?? 0) > 0) && (
                    <span
                      className="text-xs font-bold px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-950/50 text-[#1F242B] dark:text-blue-300 border border-blue-300 dark:border-blue-800 flex items-center gap-1 shadow-2xs"
                      title={`Parent notifications sent (${a.parent_notifications_sent_count ?? 1})`}
                    >
                      📩 Parent Alerted ({a.parent_notifications_sent_count ?? 1})
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>📅 Due: <strong className="text-zinc-700 dark:text-zinc-300">{format(new Date(a.deadline), "MMM d, yyyy HH:mm")}</strong></span>
                  <span>·</span>
                  <span>📥 <strong className="text-zinc-700 dark:text-zinc-300">{a.submission_count}</strong> submissions</span>
                  {a.images && a.images.length > 0 && (
                    <>
                      <span>·</span>
                      <span>🖼️ <strong className="text-zinc-700 dark:text-zinc-300">{a.images.length}/10</strong> images</span>
                    </>
                  )}
                </p>
                <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-600 dark:text-zinc-400 pt-1">
                  {a.file_url && (
                    <FileDownloadButton
                      url={a.file_url}
                      filename={a.file_original_name}
                      className="inline-flex items-center gap-1 font-medium text-brand-600 dark:text-brand-400 hover:underline"
                    >
                      📎 Attached File ({a.file_original_name})
                    </FileDownloadButton>
                  )}
                  {a.vocab_words && a.vocab_words.length > 0 && (
                    <span className="inline-flex items-center gap-1 text-[#BF6326] dark:text-purple-300 bg-[#FDF1E8] dark:bg-purple-950/40 px-2 py-0.5 rounded font-medium">
                      📖 {a.vocab_words.length} Vocabulary Words
                    </span>
                  )}
                </div>
              </div>

              {/* Action Buttons: Q&A Discussion, Explanation Video, Edit, View Submissions, Delete */}
              <div className="flex flex-wrap items-center justify-end gap-2 w-full sm:w-auto self-end sm:self-center shrink-0">
                <label
                  className={`btn-secondary text-xs px-2.5 py-1.5 min-h-[36px] flex items-center gap-1 font-semibold cursor-pointer border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] text-[#1F242B] ${
                    uploadingVideoId === a.id ? "opacity-60 pointer-events-none" : ""
                  }`}
                  title="Upload compressed explanation video to Backblaze B2 (unlocks for students only after submission)"
                >
                  <input
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.mkv,.m4v"
                    className="hidden"
                    disabled={uploadingVideoId === a.id}
                    onChange={(e) => {
                      const picked = e.target.files?.[0] || null;
                      e.target.value = "";
                      handleUploadExplanationVideo(a, picked);
                    }}
                  />
                  {uploadingVideoId === a.id ? (
                    <>
                      <Spinner className="w-3.5 h-3.5" />
                      <span>Uploading...</span>
                    </>
                  ) : (
                    <span>{a.has_explanation_video ? "🎬 Replace Video" : "🎬 Upload Video"}</span>
                  )}
                </label>
                <button
                  type="button"
                  disabled={uploadingVideoId === a.id}
                  onClick={() => handleSetExplanationVideoLink(a)}
                  className="btn-secondary text-xs px-2.5 py-1.5 min-h-[36px] flex items-center gap-1 font-semibold border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] text-[#1F242B]"
                  title="Attach an external explanation video link (unlocks for students only after submission)"
                >
                  <span>🔗 Video Link</span>
                </button>
                <button
                  type="button"
                  disabled={alertingAssignmentId === a.id}
                  onClick={() => handleAlertParents(a)}
                  className="btn-secondary text-xs px-2.5 py-1.5 flex items-center gap-1 text-[#1F242B] dark:text-blue-300 hover:bg-[#EFEAE0] dark:hover:bg-blue-950/40 border-[#E5DEC9] dark:border-blue-800 font-semibold"
                  title="Notify parents via Telegram and SMS about missing or incomplete homework"
                >
                  {alertingAssignmentId === a.id ? (
                    <>
                      <Spinner className="w-3.5 h-3.5" />
                      <span>Sending...</span>
                    </>
                  ) : (
                    <>
                      <span>📩 Alert Parents</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setDiscussionAssignment(a)}
                  className="btn-secondary text-xs px-3 py-1.5 flex items-center gap-1 text-[#BF6326] dark:text-purple-300 hover:bg-[#FDF1E8] dark:hover:bg-purple-950/40 border-[#E5DEC9] dark:border-purple-800 font-semibold"
                  title="View and participate in student Q&A discussion"
                >
                  💬 Q&A {a.comment_count ? `(${a.comment_count})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenEdit(a)}
                  className="btn-secondary text-xs px-3 py-1.5 flex items-center gap-1 font-semibold"
                  title="In-place edit (preserves ID and submissions)"
                >
                  ✏️ Edit
                </button>
                <a
                  href={`/teacher/submissions?group_id=${a.group_id}`}
                  className="btn-secondary text-xs px-3 py-1.5 flex items-center gap-1 text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white"
                >
                  👁️ Submissions
                </a>
                <button
                  type="button"
                  className="text-xs font-semibold px-2.5 py-1.5 text-red-600 dark:text-red-400 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg border border-red-200 dark:border-red-800 transition"
                  onClick={() => handleDelete(a)}
                >
                  🗑️ Delete
                </button>
              </div>
            </div>
          );
          })}
        </div>
      )}

      {/* Teacher Q&A Discussion Drawer */}
      {discussionAssignment && (
        <AssignmentDiscussionDrawer
          assignmentId={discussionAssignment.id}
          assignmentTitle={discussionAssignment.title}
          isOpen={true}
          onClose={() => setDiscussionAssignment(null)}
          onCommentAdded={() => {
            // refresh assignment comment count in background
            listAssignments(groupFilter || undefined)
              .then(setAssignments)
              .catch(() => {});
          }}
        />
      )}

      {/* Dedicated IELTS Writing Mock (CDI) Modal */}
      <CreateWritingMockModal
        open={writingMockOpen}
        onClose={() => setWritingMockOpen(false)}
        groups={groups}
        onCreated={refresh}
      />

      {/* Teacher Spin Prompts Manager */}
      <SpinPromptsManagerModal
        open={spinPromptsOpen}
        onClose={() => setSpinPromptsOpen(false)}
        defaultGroupId={groupId}
      />

      <ConfirmDialog />
    </div>
  );
}
