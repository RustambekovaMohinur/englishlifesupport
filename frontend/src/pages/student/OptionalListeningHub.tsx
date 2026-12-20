import { useEffect, useMemo, useState } from "react";
import {
  Headphones,
  BookOpen,
  Trophy,
  CheckCircle2,
  RotateCcw,
  Play,
  Star,
  Lock,
  Loader2,
  Filter,
  Search,
  Video,
  Eye,
} from "lucide-react";
import toast from "react-hot-toast";
import {
  PRACTICE_BUCKETS,
  PracticeBucket,
  OptionalTestSummary,
  OptionalTestDetail,
  ListeningLeaderboardItem,
  listOptionalTests,
  getOptionalTestDetail,
  getListeningLeaderboard,
  getMyPracticeEconomy,
} from "@/services/practiceHubService";
import { listGroups } from "@/services/lmsService";
import { Group } from "@/types";
import { InteractivePracticeRunnerModal } from "@/components/InteractivePracticeRunnerModal";

export default function StudentOptionalListeningHubPage() {
  const [activeTab, setActiveTab] = useState<PracticeBucket | "all" | "leaderboard">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "not_done" | "done">("all");
  const [skillFilter, setSkillFilter] = useState<"all" | "listening" | "reading">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [tests, setTests] = useState<OptionalTestSummary[]>([]);
  const [loadingTests, setLoadingTests] = useState(true);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [activeRunnerTest, setActiveRunnerTest] = useState<OptionalTestDetail | null>(null);
  const [runnerInitialMode, setRunnerInitialMode] = useState<"take" | "review">("take");

  // Leaderboard state
  const [leaderboard, setLeaderboard] = useState<ListeningLeaderboardItem[]>([]);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const [lbGroupId, setLbGroupId] = useState<string>("");
  const [lbBucket, setLbBucket] = useState<string>("all");

  // Practice Stars summary
  const [practiceStars, setPracticeStars] = useState<number>(0);

  const loadTests = async () => {
    setLoadingTests(true);
    try {
      const data = await listOptionalTests();
      setTests(data || []);
    } catch {
      toast.error("Failed to load Optional Practice Hub.");
    } finally {
      setLoadingTests(false);
    }
  };

  const loadLeaderboard = async (gid = lbGroupId, bkt = lbBucket) => {
    setLoadingLeaderboard(true);
    try {
      const res = await getListeningLeaderboard({
        group_id: gid || undefined,
        bucket: bkt !== "all" ? bkt : undefined,
      });
      setLeaderboard(res.items || []);
    } catch {
      toast.error("Failed to load Listening Leaderboard.");
    } finally {
      setLoadingLeaderboard(false);
    }
  };

  useEffect(() => {
    loadTests();
    loadLeaderboard("", "all");
    getMyPracticeEconomy()
      .then((e) => setPracticeStars(e.practice_stars || 0))
      .catch(() => {});
    listGroups(false).then(setGroups).catch(() => {});
  }, []);

  useEffect(() => {
    if (activeTab === "leaderboard") {
      loadLeaderboard(lbGroupId, lbBucket);
    }
  }, [activeTab, lbGroupId, lbBucket]);

  const bucketCounts = useMemo(() => {
    const counts: Record<PracticeBucket, { total: number; done: number }> = {
      part_1: { total: 0, done: 0 },
      part_2: { total: 0, done: 0 },
      part_3: { total: 0, done: 0 },
      part_4: { total: 0, done: 0 },
      full: { total: 0, done: 0 },
    };
    for (const t of tests) {
      if (counts[t.bucket]) {
        counts[t.bucket].total += 1;
        if (t.completed) counts[t.bucket].done += 1;
      }
    }
    return counts;
  }, [tests]);

  const visibleTests = useMemo(() => {
    if (activeTab === "leaderboard") return [];
    const q = searchQuery.trim().toLowerCase();
    return tests.filter((t) => {
      if (activeTab !== "all" && t.bucket !== activeTab) return false;
      if (skillFilter !== "all" && t.skill_type !== skillFilter) return false;
      if (statusFilter === "done" && !t.completed) return false;
      if (statusFilter === "not_done" && t.completed) return false;
      if (q && !`${t.title} ${t.instructions} ${t.bucket_label}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [tests, activeTab, skillFilter, statusFilter, searchQuery]);

  const handleOpenTest = async (testId: string, mode: "take" | "review" = "take") => {
    setOpeningId(testId);
    try {
      const detail = await getOptionalTestDetail(testId);
      setRunnerInitialMode(mode);
      setActiveRunnerTest(detail);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Could not open test.");
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-10 overflow-x-hidden">
      {/* Header with Clear Optional Practice Framing */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">
              Optional Listening Practice Hub
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
              Optional Practice · No Deadlines
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#5A626A] max-w-2xl">
            Train Part 1–4 and Full IELTS Listening tests anytime with exam-locked audio. Completely separate from mandatory homework — earn <strong>Practice Stars</strong> and climb the Public Listening Leaderboard!
          </p>
        </div>

        <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] shrink-0 self-start sm:self-center">
          <Star className="w-4 h-4 text-[#D97736] fill-[#D97736]" />
          <div>
            <p className="text-sm font-black font-mono text-[#1F242B] leading-tight">{practiceStars} ⭐</p>
            <p className="text-[10px] font-semibold text-[#5A626A]">Practice Stars</p>
          </div>
        </div>
      </div>

      {/* Prominent Live Competition Podium Banner (always visible above buckets) */}
      {activeTab !== "leaderboard" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2">
              <span className="text-base leading-none">🏆</span>
              <span className="text-xs sm:text-sm font-bold text-[#1F242B]">
                Live Listening Competition — Top Performers
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab("leaderboard")}
              className="min-h-[34px] px-3 rounded-xl bg-[#FDF1E8] hover:bg-[#EFEAE0] border border-[#E5DEC9] text-xs font-bold text-[#BF6326] transition"
            >
              View Full Leaderboard →
            </button>
          </div>

          {loadingLeaderboard && leaderboard.length === 0 ? (
            <div className="flex items-center gap-2 text-xs text-[#5A626A] py-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97736]" />
              <span>Loading live rankings...</span>
            </div>
          ) : leaderboard.length === 0 ? (
            <p className="text-xs text-[#5A626A]">
              Complete any Optional Listening test below to claim #1 on the leaderboard!
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {leaderboard.slice(0, 3).map((row) => (
                <div
                  key={row.student_id}
                  className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-mono font-black text-[#D97736] shrink-0">
                        {row.rank === 1 ? "🥇 #1" : row.rank === 2 ? "🥈 #2" : "🥉 #3"}
                      </span>
                      {row.active_nameplate_sticker && (
                        <span
                          title={row.active_nameplate_label || "Active 7-Day Nameplate Sticker"}
                          className="text-sm leading-none shrink-0"
                        >
                          {row.active_nameplate_sticker}
                        </span>
                      )}
                      <span className="text-xs font-bold text-[#1F242B] truncate">
                        {row.full_name}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#5A626A] truncate mt-0.5">
                      {row.group_name || "No Group"}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-xs font-mono font-extrabold text-[#3F7A5E]">
                      {row.total_correct_answers}✓
                    </p>
                    <p className="text-[10px] text-[#5A626A] font-mono">
                      {row.tests_completed} tests
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 5-Bucket Tabs + All + Leaderboard Tab */}
      <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-2xl bg-[#EFEAE0] border border-[#E5DEC9]">
        <button
          type="button"
          onClick={() => setActiveTab("all")}
          className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition ${
            activeTab === "all"
              ? "bg-[#D97736] text-white shadow-xs"
              : "bg-transparent text-[#1F242B] hover:bg-[#FFFFFF]/80"
          }`}
        >
          <span>All Tests</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
              activeTab === "all" ? "bg-white/20 text-white" : "bg-[#FFFFFF] text-[#5A626A] border border-[#E5DEC9]"
            }`}
          >
            {tests.filter((t) => t.completed).length}/{tests.length}
          </span>
        </button>
        {PRACTICE_BUCKETS.map((b) => {
          const active = activeTab === b.id;
          const stats = bucketCounts[b.id];
          return (
            <button
              key={b.id}
              type="button"
              onClick={() => setActiveTab(b.id)}
              className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition ${
                active
                  ? "bg-[#D97736] text-white shadow-xs"
                  : "bg-transparent text-[#1F242B] hover:bg-[#FFFFFF]/80"
              }`}
            >
              <Headphones className="w-3.5 h-3.5 shrink-0" />
              <span>{b.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
                  active ? "bg-white/20 text-white" : "bg-[#FFFFFF] text-[#5A626A] border border-[#E5DEC9]"
                }`}
              >
                {stats.done}/{stats.total}
              </span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setActiveTab("leaderboard")}
          className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition sm:ml-auto ${
            activeTab === "leaderboard"
              ? "bg-[#3F7A5E] text-white shadow-xs"
              : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9] hover:border-[#3F7A5E]"
          }`}
        >
          <Trophy className="w-3.5 h-3.5 shrink-0" />
          <span>Public Leaderboard</span>
        </button>
      </div>

      {/* Global Search, Skill & Status Filter Bar */}
      {activeTab !== "leaderboard" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-[#5A626A] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Reading & Listening tests..."
              className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs sm:text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(["all", "not_done", "done"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`min-h-[38px] px-3 rounded-xl text-xs font-bold border transition ${
                  statusFilter === st
                    ? "bg-[#3F7A5E] text-white border-[#3F7A5E]"
                    : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
                }`}
              >
                {st === "all" ? "All" : st === "not_done" ? "Not done" : "Done"}
              </button>
            ))}

            {(["all", "listening", "reading"] as const).map((sk) => (
              <button
                key={sk}
                type="button"
                onClick={() => setSkillFilter(sk)}
                className={`min-h-[38px] px-3 rounded-xl text-xs font-bold border capitalize inline-flex items-center gap-1 transition ${
                  skillFilter === sk
                    ? "bg-[#D97736] text-white border-[#D97736]"
                    : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
                }`}
              >
                {sk === "listening" && <Headphones className="w-3 h-3" />}
                {sk === "reading" && <BookOpen className="w-3 h-3" />}
                <span>{sk === "all" ? "All Skills" : sk}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* CONTENT: 5-BUCKET CARDS OR LEADERBOARD */}
      {activeTab === "leaderboard" ? (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-6 space-y-4 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base sm:text-lg font-bold text-[#1F242B] flex items-center gap-2">
                <Trophy className="w-5 h-5 text-[#D97736]" />
                <span>Public Listening Leaderboard</span>
              </h2>
              <p className="text-xs text-[#5A626A]">
                Ranked by most listening tests completed, then total correct answers, then most recent completion.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Filter className="w-3.5 h-3.5 text-[#5A626A] hidden sm:inline" />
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

          {loadingLeaderboard ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-[#5A626A]">
              <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
              <span>Loading rankings...</span>
            </div>
          ) : leaderboard.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#5A626A] bg-[#F7F4EE] rounded-xl border border-[#E5DEC9]">
              No completed listening tests yet for this filter. Complete a Part 1–4 or Full test to claim #1!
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
                    <tr key={row.student_id} className="hover:bg-[#F7F4EE]/60 transition">
                      <td className="py-3 px-3 font-mono font-black text-[#1F242B]">
                        {row.rank === 1 ? "🥇 #1" : row.rank === 2 ? "🥈 #2" : row.rank === 3 ? "🥉 #3" : `#${row.rank}`}
                      </td>
                      <td className="py-3 px-3 font-bold text-[#1F242B]">
                        <span className="inline-flex items-center gap-1.5">
                          {row.active_nameplate_sticker && (
                            <span
                              title={row.active_nameplate_label || "Active 7-Day Nameplate Sticker"}
                              className="text-base leading-none"
                            >
                              {row.active_nameplate_sticker}
                            </span>
                          )}
                          <span>{row.full_name}</span>
                        </span>
                      </td>
                      <td className="py-3 px-3 text-xs text-[#5A626A]">{row.group_name}</td>
                      <td className="py-3 px-3 text-center">
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC]">
                          {row.tests_completed}
                        </span>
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
      ) : loadingTests ? (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-12 flex items-center justify-center gap-2 text-xs text-[#5A626A]">
          <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
          <span>Loading optional practice tests...</span>
        </div>
      ) : visibleTests.length === 0 ? (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-10 text-center space-y-2">
          <p className="text-sm font-bold text-[#1F242B]">
            No optional tests published in {PRACTICE_BUCKETS.find((b) => b.id === activeTab)?.label} yet
          </p>
          <p className="text-xs text-[#5A626A]">
            Check another bucket tab above or wait for your teacher to upload new interactive .html practice sets.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {visibleTests.map((t) => (
            <div
              key={t.id}
              className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 flex flex-col justify-between gap-4 shadow-xs hover:border-[#D97736] transition"
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FDF1E8] text-[#BF6326] border border-[#E5DEC9] inline-flex items-center gap-1">
                      {t.skill_type === "reading" ? <BookOpen className="w-2.5 h-2.5" /> : <Headphones className="w-2.5 h-2.5" />}
                      {t.skill_type === "reading" ? "Reading" : "Listening"} · {t.bucket_label}
                    </span>
                    {t.has_explanation_video && (
                      <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#F7F4EE] text-[#5A626A] border border-[#E5DEC9]">
                        <Video className="w-2.5 h-2.5 text-[#D97736]" />
                        Video
                      </span>
                    )}
                    {t.skill_type === "listening" && t.audio_lock_enabled && (
                      <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#F7F4EE] text-[#5A626A] border border-[#E5DEC9]">
                        <Lock className="w-2.5 h-2.5" />
                        Exam Audio
                      </span>
                    )}
                  </div>
                  {t.completed && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#EEF5F0] text-[#3F7A5E] border border-[#C5DBCC] shrink-0">
                      <CheckCircle2 className="w-3 h-3" />
                      Completed
                    </span>
                  )}
                </div>

                <div>
                  <h3 className="text-sm sm:text-base font-bold text-[#1F242B] leading-snug">
                    {t.title}
                  </h3>
                  {t.instructions && (
                    <p className="text-xs text-[#5A626A] mt-1 line-clamp-2">{t.instructions}</p>
                  )}
                </div>

                {/* Best + Latest Attempt Stats */}
                {t.completed ? (
                  <div className="grid grid-cols-2 gap-2 p-2.5 rounded-xl bg-[#F7F4EE] border border-[#E5DEC9] text-xs">
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-[#5A626A] block">Best</span>
                      <span className="font-mono font-bold text-[#3F7A5E]">
                        {t.best_correct}/{t.total_questions} ({t.best_score}%)
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-[#5A626A] block">
                        Latest (#{t.attempt_count})
                      </span>
                      <span className="font-mono font-bold text-[#1F242B]">
                        {t.latest_correct}/{t.total_questions} ({t.latest_score}%)
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between text-[11px] text-[#5A626A] pt-1">
                    <span>{t.total_questions} questions</span>
                    <span className="font-bold text-[#D97736]">
                      +{t.bucket === "full" ? 30 : 15} ⭐ Practice Stars
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                {t.completed && (
                  <button
                    type="button"
                    disabled={openingId === t.id}
                    onClick={() => handleOpenTest(t.id, "review")}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 bg-[#EEF5F0] hover:bg-[#E2EFE6] text-[#3F7A5E] border border-[#C5DBCC] transition"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Review</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={openingId === t.id}
                  onClick={() => handleOpenTest(t.id, "take")}
                  className={`min-h-[42px] flex-1 px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition ${
                    t.completed
                      ? "bg-[#F7F4EE] hover:bg-[#EFEAE0] text-[#1F242B] border border-[#E5DEC9]"
                      : "bg-[#D97736] hover:bg-[#BF6326] text-white"
                  }`}
                >
                  {openingId === t.id ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : t.completed ? (
                    <RotateCcw className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>{t.completed ? "Retake" : "Start"}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Flagship Interactive Reading & Listening Runner Modal (Zero Raw-HTML / Answer-Key Leak) */}
      {activeRunnerTest && (
        <InteractivePracticeRunnerModal
          test={activeRunnerTest}
          initialViewMode={runnerInitialMode}
          onClose={() => setActiveRunnerTest(null)}
          onCompleted={(res) => {
            setPracticeStars(res.practice_stars_balance);
            loadTests();
            loadLeaderboard(lbGroupId, lbBucket);
          }}
        />
      )}
    </div>
  );
}
