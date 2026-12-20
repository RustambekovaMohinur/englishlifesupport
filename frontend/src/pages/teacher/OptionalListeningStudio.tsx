import React, { useEffect, useState } from "react";
import {
  Headphones,
  Plus,
  Trash2,
  Trophy,
  Activity,
  FileUp,
  Loader2,
  Lock,
  Filter,
} from "lucide-react";
import toast from "react-hot-toast";
import {
  PRACTICE_BUCKETS,
  PracticeBucket,
  OptionalTestSummary,
  TeacherActivityItem,
  ListeningLeaderboardItem,
  listOptionalTests,
  createOptionalTest,
  deleteOptionalTest,
  getTeacherPracticeActivity,
  getListeningLeaderboard,
} from "@/services/practiceHubService";
import { listGroups, listStudents } from "@/services/lmsService";
import { Group, StudentListItem } from "@/types";

export default function TeacherOptionalListeningStudioPage() {
  const [tab, setTab] = useState<"tests" | "activity" | "leaderboard">("tests");
  const [tests, setTests] = useState<OptionalTestSummary[]>([]);
  const [loadingTests, setLoadingTests] = useState(true);
  const [groups, setGroups] = useState<Group[]>([]);
  const [students, setStudents] = useState<StudentListItem[]>([]);

  // Create form state
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState("");
  const [bucket, setBucket] = useState<PracticeBucket>("part_1");
  const [skillType, setSkillType] = useState<"listening" | "reading">("listening");
  const [groupId, setGroupId] = useState("");
  const [totalQuestions, setTotalQuestions] = useState(10);
  const [instructions, setInstructions] = useState("");
  const [audioLockEnabled, setAudioLockEnabled] = useState(true);
  const [htmlFile, setHtmlFile] = useState<File | null>(null);
  const [creating, setCreating] = useState(false);

  // Teacher Activity filters
  const [actGroupId, setActGroupId] = useState("");
  const [actBucket, setActBucket] = useState("all");
  const [actStudentId, setActStudentId] = useState("");
  const [actTestId, setActTestId] = useState("");
  const [actAttemptType, setActAttemptType] = useState<"all" | "first_try" | "redo">("all");
  const [activity, setActivity] = useState<TeacherActivityItem[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);

  // Leaderboard state
  const [lbGroupId, setLbGroupId] = useState("");
  const [lbBucket, setLbBucket] = useState("all");
  const [leaderboard, setLeaderboard] = useState<ListeningLeaderboardItem[]>([]);
  const [loadingLb, setLoadingLb] = useState(false);

  const loadTests = async () => {
    setLoadingTests(true);
    try {
      const data = await listOptionalTests();
      setTests(data || []);
    } catch {
      toast.error("Failed to load optional practice tests.");
    } finally {
      setLoadingTests(false);
    }
  };

  const loadActivity = async () => {
    setLoadingActivity(true);
    try {
      const res = await getTeacherPracticeActivity({
        group_id: actGroupId || undefined,
        bucket: actBucket !== "all" ? actBucket : undefined,
        student_id: actStudentId || undefined,
        test_id: actTestId || undefined,
        attempt_type: actAttemptType,
      });
      setActivity(res.items || []);
    } catch {
      toast.error("Failed to load practice activity.");
    } finally {
      setLoadingActivity(false);
    }
  };

  const loadLeaderboard = async () => {
    setLoadingLb(true);
    try {
      const res = await getListeningLeaderboard({
        group_id: lbGroupId || undefined,
        bucket: lbBucket !== "all" ? lbBucket : undefined,
      });
      setLeaderboard(res.items || []);
    } catch {
      toast.error("Failed to load leaderboard.");
    } finally {
      setLoadingLb(false);
    }
  };

  useEffect(() => {
    loadTests();
    listGroups(false).then(setGroups).catch(() => {});
    listStudents({ page: 1, page_size: 500 })
      .then((res) => setStudents(res.items || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (tab === "activity") loadActivity();
  }, [tab, actGroupId, actBucket, actStudentId, actTestId, actAttemptType]);

  useEffect(() => {
    if (tab === "leaderboard") loadLeaderboard();
  }, [tab, lbGroupId, lbBucket]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !htmlFile) {
      toast.error("Please enter a title and attach an .html worksheet file.");
      return;
    }
    setCreating(true);
    try {
      const fd = new FormData();
      fd.append("title", title.trim());
      fd.append("bucket", bucket);
      fd.append("skill_type", skillType);
      if (groupId) fd.append("group_id", groupId);
      fd.append("total_questions", String(totalQuestions));
      fd.append("instructions", instructions.trim());
      fd.append("audio_lock_enabled", String(audioLockEnabled));
      fd.append("file", htmlFile);

      await createOptionalTest(fd);
      toast.success("Optional .html practice test published!");
      setTitle("");
      setInstructions("");
      setHtmlFile(null);
      setShowForm(false);
      loadTests();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to publish test.");
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (t: OptionalTestSummary) => {
    if (!window.confirm(`Remove "${t.title}" from the Optional Practice Hub? Past student attempts stay preserved.`)) {
      return;
    }
    try {
      await deleteOptionalTest(t.id);
      setTests((prev) => prev.filter((x) => x.id !== t.id));
      toast.success("Removed from Optional Practice Hub.");
    } catch {
      toast.error("Failed to remove test.");
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-10 overflow-x-hidden">
      {/* Header */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">
            Optional Listening Practice Hub
          </h1>
          <p className="text-xs sm:text-sm text-[#5A626A] mt-0.5">
            Upload interactive .html worksheets into Part 1–4 or Full buckets, track 1st-try vs. Re-do activity, and monitor the Public Leaderboard — completely isolated from mandatory Assignments.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setTab("tests");
            setShowForm((v) => !v);
          }}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>{showForm ? "Close Upload Form" : "Upload .html Test"}</span>
        </button>
      </div>

      {/* Mode Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-2xl bg-[#EFEAE0] border border-[#E5DEC9]">
        {[
          { id: "tests" as const, label: `5-Bucket Library (${tests.length})`, icon: Headphones },
          { id: "activity" as const, label: "Student Activity & Re-dos", icon: Activity },
          { id: "leaderboard" as const, label: "Public Leaderboard", icon: Trophy },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`min-h-[42px] px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition ${
                active ? "bg-[#D97736] text-white shadow-xs" : "text-[#1F242B] hover:bg-[#FFFFFF]/80"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Upload Form */}
      {showForm && (
        <form
          onSubmit={handleCreate}
          className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 space-y-4 shadow-xs"
        >
          <h2 className="text-sm font-bold text-[#1F242B]">Publish Optional .html Practice Test</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label className="label">Title *</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Cambridge 18 Test 2 — Part 1"
                className="input"
              />
            </div>
            <div>
              <label className="label">Bucket (Part 1–4 / Full) *</label>
              <select
                value={bucket}
                onChange={(e) => {
                  const val = e.target.value as PracticeBucket;
                  setBucket(val);
                  setTotalQuestions(val === "full" ? 40 : 10);
                }}
                className="input"
              >
                {PRACTICE_BUCKETS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Target Group</label>
              <select value={groupId} onChange={(e) => setGroupId(e.target.value)} className="input">
                <option value="">All Groups (Public Practice)</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Skill Type</label>
              <select
                value={skillType}
                onChange={(e) => setSkillType(e.target.value as "listening" | "reading")}
                className="input"
              >
                <option value="listening">Listening (Counts on Leaderboard)</option>
                <option value="reading">Reading Practice</option>
              </select>
            </div>
            <div>
              <label className="label">Total Questions</label>
              <input
                type="number"
                min={1}
                max={200}
                value={totalQuestions}
                onChange={(e) => setTotalQuestions(Number(e.target.value) || 10)}
                className="input"
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="inline-flex items-center gap-2 text-xs font-bold text-[#1F242B] cursor-pointer">
                <input
                  type="checkbox"
                  checked={audioLockEnabled}
                  onChange={(e) => setAudioLockEnabled(e.target.checked)}
                  className="rounded border-[#E5DEC9] text-[#D97736]"
                />
                <Lock className="w-3.5 h-3.5 text-[#3F7A5E]" />
                <span>Enforce Exam-Style Audio Lock</span>
              </label>
            </div>
          </div>

          <div>
            <label className="label">Attach Interactive .html Worksheet *</label>
            <label className="min-h-[46px] px-4 py-3 rounded-xl border border-dashed border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#1F242B]">
              <FileUp className="w-4 h-4 text-[#D97736]" />
              <span>{htmlFile ? htmlFile.name : "Choose .html / .htm file..."}</span>
              <input
                type="file"
                accept=".html,.htm,text/html"
                className="hidden"
                onChange={(e) => setHtmlFile(e.target.files?.[0] || null)}
              />
            </label>
          </div>

          <div>
            <label className="label">Short Note / Instructions (Optional)</label>
            <input
              type="text"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="e.g., Listen once without pausing and enter your checked score below."
              className="input"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="min-h-[40px] px-4 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-bold text-[#1F242B]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="min-h-[40px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5"
            >
              {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Publish to Hub</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 1: 5-BUCKET LIBRARY */}
      {tab === "tests" && (
        <div className="space-y-4">
          {loadingTests ? (
            <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-12 flex items-center justify-center gap-2 text-xs text-[#5A626A]">
              <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
              <span>Loading 5-bucket library...</span>
            </div>
          ) : (
            PRACTICE_BUCKETS.map((b) => {
              const bucketItems = tests.filter((t) => t.bucket === b.id);
              return (
                <div
                  key={b.id}
                  className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-5 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-[#1F242B] flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-[#FDF1E8] text-[#BF6326] border border-[#E5DEC9] text-xs">
                        {b.label}
                      </span>
                      <span className="text-xs font-normal text-[#5A626A]">
                        {bucketItems.length} {bucketItems.length === 1 ? "test" : "tests"}
                      </span>
                    </h3>
                  </div>

                  {bucketItems.length === 0 ? (
                    <p className="text-xs text-[#5A626A] italic">No tests in {b.label} yet.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {bucketItems.map((t) => (
                        <div
                          key={t.id}
                          className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-3.5 flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0 space-y-1.5">
                            <p className="text-xs sm:text-sm font-bold text-[#1F242B] truncate">{t.title}</p>
                            <p className="text-[11px] text-[#5A626A]">
                              {t.group_name} · {t.total_questions} Qs
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                setActTestId(t.id);
                                setActBucket("all");
                                setTab("activity");
                              }}
                              className="inline-flex items-center gap-1 text-[11px] font-bold text-[#3F7A5E] hover:text-[#D97736] transition"
                            >
                              <span>{t.unique_students_completed || 0} students completed →</span>
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDelete(t)}
                            className="p-1.5 rounded-lg text-[#5A626A] hover:text-rose-600 hover:bg-rose-50 transition shrink-0"
                            title="Remove test"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: SCOPED TEACHER ACTIVITY */}
      {tab === "activity" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Filter className="w-4 h-4 text-[#5A626A]" />
            <select
              value={actGroupId}
              onChange={(e) => setActGroupId(e.target.value)}
              className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
            >
              <option value="">All Groups</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>

            <select
              value={actBucket}
              onChange={(e) => setActBucket(e.target.value)}
              className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
            >
              <option value="all">All Buckets</option>
              {PRACTICE_BUCKETS.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>

            <select
              value={actStudentId}
              onChange={(e) => setActStudentId(e.target.value)}
              className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B] max-w-[200px]"
            >
              <option value="">All Students</option>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name}
                </option>
              ))}
            </select>

            <select
              value={actAttemptType}
              onChange={(e) => setActAttemptType(e.target.value as "all" | "first_try" | "redo")}
              className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
            >
              <option value="all">All Attempts</option>
              <option value="first_try">1st Try Only</option>
              <option value="redo">Re-do Only</option>
            </select>

            {actTestId && (
              <button
                type="button"
                onClick={() => setActTestId("")}
                className="min-h-[38px] px-3 rounded-xl bg-[#FDF1E8] border border-[#D97736]/40 text-xs font-bold text-[#BF6326] hover:bg-[#EFEAE0] transition"
              >
                Filtered: {tests.find((t) => t.id === actTestId)?.title || "Selected Test"} ✕
              </button>
            )}
          </div>

          {loadingActivity ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#5A626A]">
              <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
              <span>Loading student practice activity...</span>
            </div>
          ) : activity.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#5A626A] bg-[#F7F4EE] rounded-xl border border-[#E5DEC9]">
              No practice attempts match the selected filters yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-[#E5DEC9] text-left text-[11px] uppercase tracking-wider text-[#5A626A] bg-[#F7F4EE]">
                    <th className="py-2.5 px-3 font-bold">Student</th>
                    <th className="py-2.5 px-3 font-bold">Group</th>
                    <th className="py-2.5 px-3 font-bold">Test &amp; Bucket</th>
                    <th className="py-2.5 px-3 font-bold">Attempt</th>
                    <th className="py-2.5 px-3 font-bold">Score</th>
                    <th className="py-2.5 px-3 font-bold">Stars</th>
                    <th className="py-2.5 px-3 font-bold">Completed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5DEC9]">
                  {activity.map((row) => (
                    <tr key={row.id} className="hover:bg-[#F7F4EE]/60">
                      <td className="py-2.5 px-3 font-bold text-[#1F242B]">
                        <span className="inline-flex items-center gap-1">
                          {row.active_nameplate_sticker && <span>{row.active_nameplate_sticker}</span>}
                          <span>{row.student_name}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[#5A626A]">{row.group_name}</td>
                      <td className="py-2.5 px-3">
                        <span className="font-semibold text-[#1F242B]">{row.test_title}</span>
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[#FDF1E8] text-[#BF6326] text-[10px] font-bold">
                          {row.bucket_label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            row.is_redo
                              ? "bg-[#FDF1E8] text-[#BF6326] border-[#E5DEC9]"
                              : "bg-[#EEF5F0] text-[#3F7A5E] border-[#C5DBCC]"
                          }`}
                        >
                          {row.attempt_label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-[#1F242B]">
                        {row.correct_answers}/{row.total_questions} ({row.score_percentage}%)
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-[#D97736]">
                        {row.stars_awarded > 0 ? `+${row.stars_awarded} ⭐` : "—"}
                      </td>
                      <td className="py-2.5 px-3 text-[#5A626A] whitespace-nowrap">
                        {new Date(row.completed_at).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: PUBLIC LEADERBOARD */}
      {tab === "leaderboard" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#1F242B] flex items-center gap-2">
              <Trophy className="w-4 h-4 text-[#D97736]" />
              <span>Public Listening Leaderboard</span>
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={lbGroupId}
                onChange={(e) => setLbGroupId(e.target.value)}
                className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
              >
                <option value="">All Groups</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <select
                value={lbBucket}
                onChange={(e) => setLbBucket(e.target.value)}
                className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
              >
                <option value="all">All Buckets</option>
                {PRACTICE_BUCKETS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {loadingLb ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#5A626A]">
              <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
              <span>Loading leaderboard...</span>
            </div>
          ) : leaderboard.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#5A626A] bg-[#F7F4EE] rounded-xl border border-[#E5DEC9]">
              No completed listening tests yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[#E5DEC9] text-left text-[11px] uppercase tracking-wider text-[#5A626A] bg-[#F7F4EE]">
                    <th className="py-2.5 px-3 font-bold">Rank</th>
                    <th className="py-2.5 px-3 font-bold">Student</th>
                    <th className="py-2.5 px-3 font-bold">Group</th>
                    <th className="py-2.5 px-3 font-bold text-center">Tests Completed</th>
                    <th className="py-2.5 px-3 font-bold text-center">Total Correct</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5DEC9]">
                  {leaderboard.map((row) => (
                    <tr key={row.student_id} className="hover:bg-[#F7F4EE]/60">
                      <td className="py-3 px-3 font-mono font-black text-[#1F242B]">#{row.rank}</td>
                      <td className="py-3 px-3 font-bold text-[#1F242B]">
                        <span className="inline-flex items-center gap-1.5">
                          {row.active_nameplate_sticker && (
                            <span title={row.active_nameplate_label || "Nameplate Sticker"}>
                              {row.active_nameplate_sticker}
                            </span>
                          )}
                          <span>{row.full_name}</span>
                        </span>
                      </td>
                      <td className="py-3 px-3 text-xs text-[#5A626A]">{row.group_name}</td>
                      <td className="py-3 px-3 text-center font-mono font-bold text-[#3F7A5E]">
                        {row.tests_completed}
                      </td>
                      <td className="py-3 px-3 text-center font-mono font-bold text-[#D97736]">
                        {row.total_correct_answers}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
