// Groups.tsx
import { FormEvent, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { ArrowUpCircle, RefreshCw, AlertTriangle } from "lucide-react";
import { EmptyState, LoadingRows, Modal, useConfirm } from "@/components/ui";
import {
  createGroup,
  deleteGroup,
  listGroups,
  updateGroup,
  promoteGroupLevels,
  listCurriculumTemplates,
} from "@/services/lmsService";
import { Group, CurriculumTemplate } from "@/types";

export const LEVEL_OPTIONS = [
  // General English
  { value: "beginner", label: "Beginner" },
  { value: "elementary", label: "Elementary" },
  { value: "pre_intermediate", label: "Pre-Intermediate" },
  { value: "intermediate", label: "Intermediate" },
  { value: "upper_intermediate", label: "Upper-Intermediate" },
  { value: "advanced", label: "Advanced" },
  // CEFR Framework
  { value: "a1", label: "CEFR A1" },
  { value: "a2", label: "CEFR A2" },
  { value: "b1", label: "CEFR B1" },
  { value: "b2", label: "CEFR B2" },
  { value: "c1", label: "CEFR C1" },
  { value: "c2", label: "CEFR C2" },
  // IELTS
  { value: "ielts", label: "IELTS Standard" },
  { value: "ielts_foundation", label: "IELTS Foundation" },
  { value: "ielts_graduation", label: "IELTS Graduation" },
  { value: "ielts_5_5", label: "IELTS 5.5" },
  { value: "ielts_6_0", label: "IELTS 6.0" },
  { value: "ielts_6_5", label: "IELTS 6.5" },
  { value: "ielts_7_0", label: "IELTS 7.0" },
  { value: "ielts_7_5_plus", label: "IELTS 7.5+" },
];

export const LEVELS = LEVEL_OPTIONS.map((o) => o.value);

const STANDARD_LADDER: { level: string; label: string }[] = [
  { level: "beginner", label: "Beginner" },
  { level: "elementary", label: "Elementary" },
  { level: "pre_intermediate", label: "Pre-intermediate" },
  { level: "intermediate", label: "Intermediate" },
  { level: "upper_intermediate", label: "Upper-Intermediate" },
  { level: "advanced", label: "Advanced" },
];

export function formatLevelLabel(lvl: string | null | undefined): string {
  if (!lvl) return "-";
  const found = LEVEL_OPTIONS.find((o) => o.value === lvl.toLowerCase());
  if (found) return found.label;
  return lvl.replace(/_/g, " ");
}

export default function GroupsPage() {
  const navigate = useNavigate();
  const [groups, setGroups] = useState<Group[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [editing, setEditing] = useState<Group | null>(null);

  const { confirm, ConfirmDialog } = useConfirm();

  function refresh() {
    setIsLoading(true);
    listGroups(false)
      .then(setGroups)
      .catch(() => toast.error("Failed to load groups"))
      .finally(() => setIsLoading(false));
  }

  useEffect(() => {
    refresh();
  }, []);

  function handleDelete(group: Group, e?: React.MouseEvent) {
    if (e) e.stopPropagation();
    confirm(`Permanently delete group "${group.name}"? This action cannot be undone.`, async () => {
      try {
        await deleteGroup(group.id);
        toast.success("Group deleted");
        refresh();
      } catch (err: any) {
        toast.error(err?.response?.data?.detail ?? "Failed to delete group");
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-white">Groups</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Click on any group to view all students, assignment completion matrix, and history
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {groups.length > 1 && (
            <button
              type="button"
              className="btn-secondary flex items-center gap-1.5 text-xs sm:text-sm"
              onClick={() => setPromoteOpen(true)}
            >
              <ArrowUpCircle className="w-4 h-4 text-indigo-500 shrink-0" />
              <span>Promote / Shift Levels</span>
            </button>
          )}
          <button
            type="button"
            className="btn-primary text-xs sm:text-sm"
            onClick={() => {
              setEditing(null);
              setModalOpen(true);
            }}
          >
            + New Group
          </button>
        </div>
      </div>

      {isLoading ? (
        <LoadingRows rows={4} />
      ) : groups.length === 0 ? (
        <EmptyState
          title="No groups yet"
          description="Create your first group to start organizing students."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {groups.map((g) => (
            <div
              key={g.id}
              onClick={() => navigate(`/teacher/groups/${g.id}`)}
              className="card cursor-pointer transition-all hover:shadow-md hover:border-brand-400 group"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-semibold text-zinc-900 dark:text-white group-hover:text-brand-600 dark:group-hover:text-brand-400 transition truncate">
                    {g.name}
                  </h3>
                  <div className="mt-1">
                    <span className="inline-block text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                      {formatLevelLabel(g.english_level)}
                    </span>
                  </div>
                </div>
              </div>
              {g.schedule && <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400 break-words">{g.schedule}</p>}
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span>👥 {g.student_count} {g.student_count === 1 ? "student" : "students"}</span>
                <span>•</span>
                <span>⏰ Due: {g.default_homework_time || "20:00"}</span>
                {g.start_date && (
                  <>
                    <span>•</span>
                    <span className="font-mono text-indigo-600 dark:text-indigo-400 font-semibold">
                      🗓 Start: {new Date(g.start_date).toLocaleDateString()}
                    </span>
                  </>
                )}
                {g.curriculum_template_title && (
                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-800/60 text-[10px] font-bold">
                    📚 {g.curriculum_template_title}
                  </span>
                )}
              </div>
              <div className="mt-2 flex items-center justify-between">
                <span className="text-xs text-brand-600 dark:text-brand-400 font-semibold group-hover:underline">View Group Details →</span>
              </div>
              <div className="mt-4 flex flex-wrap gap-4 border-t border-zinc-100 dark:border-zinc-800 pt-3">
                <button
                  type="button"
                  className="text-sm font-medium text-brand-600 dark:text-brand-400 hover:underline"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditing(g);
                    setModalOpen(true);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="text-sm font-medium text-red-600 dark:text-red-400 hover:underline"
                  onClick={(e) => handleDelete(g, e)}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <GroupModal
        open={modalOpen}
        group={editing}
        allGroups={groups}
        onClose={() => setModalOpen(false)}
        onSaved={() => {
          setModalOpen(false);
          refresh();
        }}
      />

      <PromoteLevelsModal
        open={promoteOpen}
        groups={groups}
        onClose={() => setPromoteOpen(false)}
        onPromoted={() => {
          setPromoteOpen(false);
          refresh();
        }}
      />

      <ConfirmDialog />
    </div>
  );
}

function GroupModal({
  open,
  group,
  allGroups,
  onClose,
  onSaved,
}: {
  open: boolean;
  group: Group | null;
  allGroups: Group[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [level, setLevel] = useState(LEVELS[0]);
  const [schedule, setSchedule] = useState("");
  const [defaultHomeworkTime, setDefaultHomeworkTime] = useState("20:00");
  const [telegramGroupChatId, setTelegramGroupChatId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [curriculumTemplateId, setCurriculumTemplateId] = useState("");
  const [curriculumTemplates, setCurriculumTemplates] = useState<CurriculumTemplate[]>([]);
  const [swapIfExists, setSwapIfExists] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    listCurriculumTemplates().then(setCurriculumTemplates).catch(() => {});
  }, [open]);

  useEffect(() => {
    setName(group?.name ?? "");
    setLevel(group?.english_level ?? LEVELS[0]);
    setSchedule(group?.schedule ?? "");
    setDefaultHomeworkTime(group?.default_homework_time ?? "20:00");
    setTelegramGroupChatId(group?.telegram_group_chat_id ?? "");
    setStartDate(group?.start_date ? group.start_date.split("T")[0] : "");
    setCurriculumTemplateId(group?.curriculum_template_id ?? "");
    setSwapIfExists(false);
  }, [group, open]);

  const conflictingGroup = useMemo(() => {
    const clean = name.trim().toLowerCase();
    if (!clean) return null;
    return allGroups.find((g) => g.id !== group?.id && g.name.trim().toLowerCase() === clean) || null;
  }, [name, allGroups, group]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      toast.error("Group name must be at least 2 characters");
      return;
    }
    setIsSaving(true);
    try {
      const formattedStart = startDate ? new Date(startDate).toISOString() : null;
      const formattedTpl = curriculumTemplateId || null;

      if (group) {
        await updateGroup(group.id, {
          telegram_group_chat_id: telegramGroupChatId,
          name: cleanName,
          english_level: level,
          schedule,
          default_homework_time: defaultHomeworkTime || "20:00",
          start_date: formattedStart,
          curriculum_template_id: formattedTpl,
          swap_if_exists: Boolean(conflictingGroup && swapIfExists),
        });
        toast.success(
          conflictingGroup && swapIfExists
            ? `Safely swapped "${group.name}" ↔ "${cleanName}"!`
            : "Group updated"
        );
      } else {
        await createGroup({
          name: cleanName,
          english_level: level,
          schedule,
          telegram_group_chat_id: telegramGroupChatId,
          default_homework_time: defaultHomeworkTime || "20:00",
          start_date: formattedStart,
          curriculum_template_id: formattedTpl,
        });
        toast.success("Group created");
      }
      onSaved();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to save group");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={group ? "Edit Group" : "New Group"}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="label">Group name</label>
          <input
            required
            className="input"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setSwapIfExists(false);
            }}
            placeholder="e.g. Elementary A1"
          />
          {conflictingGroup && (
            <div className="mt-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs space-y-2">
              <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Another group is currently named <strong>"{conflictingGroup.name}"</strong>.
                  {group
                    ? " You can swap their names atomically below, or use 'Promote / Shift Levels' to shift all cohorts together."
                    : " Please choose a different group name."}
                </span>
              </div>
              {group && (
                <label className="flex items-center gap-2 cursor-pointer font-semibold text-amber-900 dark:text-amber-200">
                  <input
                    type="checkbox"
                    checked={swapIfExists}
                    onChange={(e) => setSwapIfExists(e.target.checked)}
                    className="rounded border-amber-400 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    Swap names safely ({group.name} ↔ {conflictingGroup.name}) — keeps all students, assignments & spin prompts intact
                  </span>
                </label>
              )}
            </div>
          )}
        </div>
        <div>
          <label className="label">English level (General, CEFR, IELTS)</label>
          <select className="input" value={level} onChange={(e) => setLevel(e.target.value)}>
            {LEVEL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Schedule</label>
          <input className="input" value={schedule} onChange={(e) => setSchedule(e.target.value)} placeholder="Mon/Wed/Fri 16:00-17:30" />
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
        <div>
          <label className="label">TELEGRAM CHAT ID</label>
          <input
            className="input"
            value={telegramGroupChatId}
            onChange={(e) => setTelegramGroupChatId(e.target.value)}
            placeholder="e.g. -1001234567890"
          />
          <p className="mt-1 text-xs text-neutral-400">Enter the Telegram group chat ID where assignment notifications will be sent.</p>
          <p className="mt-1 text-xs text-neutral-400">(Get this by adding your bot to the Telegram group as an admin)</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSaving || (Boolean(conflictingGroup) && (!group || !swapIfExists))}
            className="btn-primary disabled:opacity-50"
          >
            {isSaving ? "Saving..." : conflictingGroup && swapIfExists ? "Swap & Save" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function PromoteLevelsModal({
  open,
  groups,
  onClose,
  onPromoted,
}: {
  open: boolean;
  groups: Group[];
  onClose: () => void;
  onPromoted: () => void;
}) {
  const [rows, setRows] = useState<{ group_id: string; originalName: string; name: string; english_level: string }[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setRows(
        groups.map((g) => ({
          group_id: g.id,
          originalName: g.name,
          name: g.name,
          english_level: g.english_level,
        }))
      );
    }
  }, [open, groups]);

  function handleAutoShiftStandard() {
    setRows((prev) =>
      prev.map((row) => {
        const idx = STANDARD_LADDER.findIndex((s) => s.level === row.english_level.toLowerCase());
        if (idx >= 0 && idx < STANDARD_LADDER.length - 1) {
          const next = STANDARD_LADDER[idx + 1];
          // If the group name matches the current level label closely, promote the name too
          const currentLabel = STANDARD_LADDER[idx].label.toLowerCase().replace(/[\s_-]+/g, "");
          const rowNorm = row.name.toLowerCase().replace(/[\s_-]+/g, "");
          const nextName = rowNorm === currentLabel ? next.label : row.name;
          return { ...row, english_level: next.level, name: nextName };
        }
        return row;
      })
    );
    toast.success("Standard levels shifted up by 1 step. Review names and click Save All.");
  }

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    rows.forEach((r) => {
      const k = r.name.trim().toLowerCase();
      if (k) counts.set(k, (counts.get(k) || 0) + 1);
    });
    return new Set([...counts.entries()].filter(([, c]) => c > 1).map(([k]) => k));
  }, [rows]);

  async function handleApply(e: FormEvent) {
    e.preventDefault();
    if (duplicateNames.size > 0) {
      toast.error("Two groups cannot share the exact same final name. Adjust duplicate names first.");
      return;
    }
    setIsSaving(true);
    try {
      const res = await promoteGroupLevels(
        rows.map((r) => ({
          group_id: r.group_id,
          name: r.name.trim(),
          english_level: r.english_level,
        }))
      );
      toast.success(res.message || "Groups promoted safely!");
      onPromoted();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to promote group levels");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="⬆️ Promote / Rename Cohorts Safely" maxWidth="sm:max-w-2xl">
      <form onSubmit={handleApply} className="space-y-4">
        <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60 text-xs text-indigo-800 dark:text-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <p className="leading-relaxed">
            Rename or promote multiple cohorts atomically (e.g. <strong>Elementary → Pre-intermediate → Intermediate</strong>) without name collisions. All students, homework, vocabulary, and spin prompts remain linked to each group.
          </p>
          <button
            type="button"
            onClick={handleAutoShiftStandard}
            className="btn-secondary text-xs py-1.5 px-3 shrink-0 flex items-center justify-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Auto-Shift +1 Level</span>
          </button>
        </div>

        <div className="space-y-2.5 max-h-[50dvh] overflow-y-auto pr-1">
          {rows.map((row, idx) => {
            const isDup = duplicateNames.has(row.name.trim().toLowerCase());
            return (
              <div
                key={row.group_id}
                className={`p-3 rounded-xl border ${
                  isDup
                    ? "border-rose-400 bg-rose-50/50 dark:bg-rose-950/20"
                    : "border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/50"
                } grid grid-cols-1 sm:grid-cols-12 gap-2 items-center`}
              >
                <div className="sm:col-span-3 min-w-0">
                  <span className="text-[10px] uppercase font-bold text-zinc-400 block">Current</span>
                  <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 truncate block" title={row.originalName}>
                    {row.originalName}
                  </span>
                </div>
                <div className="sm:col-span-5">
                  <label className="text-[10px] uppercase font-bold text-zinc-400 block mb-0.5">New Name</label>
                  <input
                    required
                    minLength={2}
                    value={row.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setRows((prev) => prev.map((item, i) => (i === idx ? { ...item, name: val } : item)));
                    }}
                    className={`input text-xs py-1.5 ${isDup ? "border-rose-500 focus:ring-rose-500" : ""}`}
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="text-[10px] uppercase font-bold text-zinc-400 block mb-0.5">New Level</label>
                  <select
                    value={row.english_level}
                    onChange={(e) => {
                      const val = e.target.value;
                      setRows((prev) => prev.map((item, i) => (i === idx ? { ...item, english_level: val } : item)));
                    }}
                    className="input text-xs py-1.5"
                  >
                    {LEVEL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            );
          })}
        </div>

        {duplicateNames.size > 0 && (
          <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">
            ⚠️ Duplicate target group names detected. Make sure each row has a unique final name.
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSaving || duplicateNames.size > 0}
            className="btn-primary disabled:opacity-50"
          >
            {isSaving ? "Promoting..." : "Save All Safely"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
