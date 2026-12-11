import React, { useEffect, useState } from "react";
import {
  X,
  FileCode2,
  Upload,
  Users,
  UserCheck,
  Calendar,
  Sparkles,
  CheckCircle2,
} from "lucide-react";
import toast from "react-hot-toast";
import { createAssignment, listStudents } from "@/services/lmsService";
import { Group, StudentListItem } from "@/types";
import { Spinner } from "@/components/ui";

interface CreateWritingMockModalProps {
  open: boolean;
  onClose: () => void;
  groups: Group[];
  onCreated: () => void;
}

function getDefaultDeadlineLocal(): string {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T23:59`;
}

export const CreateWritingMockModal: React.FC<CreateWritingMockModalProps> = ({
  open,
  onClose,
  groups,
  onCreated,
}) => {
  const [title, setTitle] = useState("");
  const [taskType, setTaskType] = useState<"task1" | "task2">("task1");
  const [groupId, setGroupId] = useState("");
  const [audienceMode, setAudienceMode] = useState<"group" | "students">("group");
  const [groupStudents, setGroupStudents] = useState<StudentListItem[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [deadline, setDeadline] = useState(getDefaultDeadlineLocal);
  const [htmlFile, setHtmlFile] = useState<File | null>(null);
  const [notes, setNotes] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (open) {
      if (!groupId && groups.length > 0) {
        setGroupId(groups[0].id);
      }
      setDeadline(getDefaultDeadlineLocal());
    }
  }, [open, groups, groupId]);

  useEffect(() => {
    if (!open || !groupId) {
      setGroupStudents([]);
      setSelectedStudentIds([]);
      return;
    }
    setLoadingStudents(true);
    listStudents({ group_id: groupId, page_size: 200 })
      .then((res) => {
        setGroupStudents(res.items || []);
        setSelectedStudentIds([]);
      })
      .catch(() => {
        setGroupStudents([]);
      })
      .finally(() => setLoadingStudents(false));
  }, [open, groupId]);

  if (!open) return null;

  const handleFilePick = (file: File | null) => {
    if (!file) {
      setHtmlFile(null);
      return;
    }
    const isHtml =
      file.type === "text/html" ||
      file.type === "application/xhtml+xml" ||
      /\.(html?)$/i.test(file.name);
    if (!isHtml) {
      toast.error("Please upload a valid .html or .htm CDI task file.");
      return;
    }
    setHtmlFile(file);
    const lower = file.name.toLowerCase();
    if (lower.includes("task_2") || lower.includes("task 2") || lower.includes("task2") || lower.includes("essay")) {
      setTaskType("task2");
    } else if (lower.includes("task_1") || lower.includes("task 1") || lower.includes("task1")) {
      setTaskType("task1");
    }
    if (!title.trim()) {
      const cleanName = file.name
        .replace(/\.(html?)$/i, "")
        .replace(/[_-]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
      setTitle(cleanName);
    }
  };

  const toggleStudent = (id: string) => {
    setSelectedStudentIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      toast.error("Please enter a mock title.");
      return;
    }
    if (!groupId) {
      toast.error("Please select a target group.");
      return;
    }
    if (!htmlFile) {
      toast.error("Please upload an .html / .htm CDI task file.");
      return;
    }
    if (audienceMode === "students" && selectedStudentIds.length === 0) {
      toast.error("Select at least one student or switch to 'Entire Group'.");
      return;
    }

    setIsSaving(true);
    try {
      const targetStudentIds = audienceMode === "students" ? selectedStudentIds : [];
      let rawHtmlContent = "";
      try {
        rawHtmlContent = await htmlFile.text();
      } catch {}

      const mockMetaPayload = [
        {
          id: `mock-${Date.now()}`,
          type: "ielts_writing_mock",
          is_writing_mock: true,
          task_type: taskType,
          target_student_ids: targetStudentIds,
          html_filename: htmlFile.name,
          ...(rawHtmlContent && rawHtmlContent.length <= 1_500_000 ? { html_content: rawHtmlContent } : {}),
          content:
            notes.trim() ||
            (taskType === "task2"
              ? "Complete this Computer-Delivered IELTS Writing Task 2 mock (40 minutes, 250+ words). Instant AI Examiner feedback, corrections, word count & band score will be generated upon submission."
              : "Complete this Computer-Delivered IELTS Writing Task 1 mock (20 minutes, 150+ words). Instant AI Examiner feedback, corrections, word count & band score will be generated upon submission."),
        },
      ];

      const formData = new FormData();
      formData.append("group_id", groupId);
      formData.append("title", title.trim());
      formData.append("description", JSON.stringify(mockMetaPayload));
      formData.append("deadline", new Date(deadline).toISOString());
      formData.append("status", "published");
      formData.append("file", htmlFile);

      await createAssignment(formData);
      toast.success("IELTS Writing Mock published to the selected audience!");
      setTitle("");
      setHtmlFile(null);
      setNotes("");
      setAudienceMode("group");
      setSelectedStudentIds([]);
      onCreated();
      onClose();
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      toast.error(typeof detail === "string" ? detail : "Failed to publish IELTS Writing Mock");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl bg-white dark:bg-[#131B2E] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-gradient-to-r from-indigo-600 via-violet-600 to-purple-600 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
              <FileCode2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold tracking-tight truncate">
                Create IELTS Writing Mock (CDI)
              </h2>
              <p className="text-xs text-indigo-100 truncate">
                Group-scoped split-screen exam with instant no-score May 2023 AI feedback
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition shrink-0"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto flex-1">
          {/* Task Type Selector */}
          <div className="space-y-1.5">
            <label className="label">IELTS Writing Task Type</label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setTaskType("task1")}
                className={`p-3 rounded-xl border text-left transition ${
                  taskType === "task1"
                    ? "border-indigo-500 bg-indigo-50/80 dark:bg-indigo-950/40 ring-2 ring-indigo-500/20"
                    : "border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                }`}
              >
                <div className="text-xs font-bold text-zinc-900 dark:text-white flex items-center justify-between">
                  <span>Writing Task 1</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300">
                    20 min · 150w
                  </span>
                </div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Academic chart / table / map / process or GT letter
                </p>
              </button>
              <button
                type="button"
                onClick={() => setTaskType("task2")}
                className={`p-3 rounded-xl border text-left transition ${
                  taskType === "task2"
                    ? "border-indigo-500 bg-indigo-50/80 dark:bg-indigo-950/40 ring-2 ring-indigo-500/20"
                    : "border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                }`}
              >
                <div className="text-xs font-bold text-zinc-900 dark:text-white flex items-center justify-between">
                  <span>Writing Task 2</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-violet-100 dark:bg-violet-900/60 text-violet-700 dark:text-violet-300">
                    40 min · 250w
                  </span>
                </div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Academic or General Training essay prompt
                </p>
              </button>
            </div>
          </div>

          {/* HTML Upload Dropzone */}
          <div className="space-y-1.5">
            <label className="label">Upload CDI HTML Task File (.html / .htm) *</label>
            <label className="flex flex-col items-center justify-center gap-2 p-5 rounded-xl border-2 border-dashed border-indigo-300 dark:border-indigo-800 bg-indigo-50/40 dark:bg-indigo-950/20 hover:bg-indigo-50/80 dark:hover:bg-indigo-950/35 cursor-pointer transition text-center">
              <input
                type="file"
                accept=".html,.htm,text/html"
                className="hidden"
                onChange={(e) => handleFilePick(e.target.files?.[0] ?? null)}
              />
              {htmlFile ? (
                <div className="flex items-center gap-2.5 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-5 h-5 shrink-0" />
                  <div className="text-left">
                    <p className="text-xs sm:text-sm font-bold">{htmlFile.name}</p>
                    <p className="text-[11px] opacity-80">
                      {(htmlFile.size / 1024).toFixed(1)} KB · Click to replace file
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <Upload className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
                  <div>
                    <p className="text-xs sm:text-sm font-bold text-zinc-800 dark:text-zinc-200">
                      Click to upload HTML task file (e.g. ielts_cdi_writing_task_1.html)
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                      Anti-cheat screen locks &amp; invigilator overlays are automatically neutralized
                    </p>
                  </div>
                </>
              )}
            </label>
          </div>

          {/* Title & Deadline */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="label">Mock Title *</label>
              <input
                required
                className="input text-sm"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. IELTS CDI Writing Task 1 — Mock #1"
              />
            </div>
            <div>
              <label className="label flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-indigo-500" />
                <span>Deadline *</span>
              </label>
              <input
                type="datetime-local"
                required
                className="input text-sm"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
              />
            </div>
          </div>

          {/* Target Group & Specific Students Scoping */}
          <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">Target Group *</label>
                <select
                  required
                  className="input text-sm"
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                >
                  <option value="" disabled>
                    Select group
                  </option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.english_level.replace("_", " ")})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Visibility Scope</label>
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700">
                  <button
                    type="button"
                    onClick={() => setAudienceMode("group")}
                    className={`py-1.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 transition ${
                      audienceMode === "group"
                        ? "bg-indigo-600 text-white shadow-2xs"
                        : "text-zinc-600 dark:text-zinc-300"
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Entire Group</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setAudienceMode("students")}
                    className={`py-1.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 transition ${
                      audienceMode === "students"
                        ? "bg-indigo-600 text-white shadow-2xs"
                        : "text-zinc-600 dark:text-zinc-300"
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Specific Students</span>
                  </button>
                </div>
              </div>
            </div>

            {audienceMode === "students" && (
              <div className="space-y-2 pt-1 border-t border-zinc-200/80 dark:border-zinc-800">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                    Select students in this group ({selectedStudentIds.length} selected)
                  </span>
                  {groupStudents.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedStudentIds(
                          selectedStudentIds.length === groupStudents.length
                            ? []
                            : groupStudents.map((s) => s.id)
                        )
                      }
                      className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline"
                    >
                      {selectedStudentIds.length === groupStudents.length ? "Clear all" : "Select all"}
                    </button>
                  )}
                </div>
                {loadingStudents ? (
                  <div className="py-3 flex items-center justify-center gap-2 text-xs text-zinc-500">
                    <Spinner className="w-4 h-4 text-indigo-600" />
                    <span>Loading group students...</span>
                  </div>
                ) : groupStudents.length === 0 ? (
                  <p className="text-xs text-zinc-500">No students enrolled in this group yet.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
                    {groupStudents.map((st) => {
                      const checked = selectedStudentIds.includes(st.id);
                      return (
                        <label
                          key={st.id}
                          className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition ${
                            checked
                              ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-900 dark:text-indigo-200 font-semibold"
                              : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleStudent(st.id)}
                            className="rounded border-zinc-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span className="truncate">{st.full_name}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              🔒 Only students in the selected group{audienceMode === "students" ? " (and checked above)" : ""} will see and access this mock. Other groups cannot see it.
            </p>
          </div>

          {/* Optional Note */}
          <div>
            <label className="label">Candidate Note (Optional)</label>
            <textarea
              rows={2}
              className="input text-xs resize-none"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional instructions shown above the CDI split-screen workspace..."
            />
          </div>

          {/* Footer Actions */}
          <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-indigo-600 hover:bg-indigo-500 text-white shadow-md shadow-indigo-600/25 inline-flex items-center gap-2 transition active:scale-95 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              <span>{isSaving ? "Publishing Mock..." : "Publish IELTS Writing Mock"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default CreateWritingMockModal;
