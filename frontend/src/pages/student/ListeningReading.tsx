import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { format } from "date-fns";
import {
  Headphones,
  BookOpen,
  Lock,
  CheckCircle2,
  ArrowRight,
  Clock,
  PlayCircle,
  Loader2,
  RefreshCw,
} from "lucide-react";
import toast from "react-hot-toast";
import { listMyAssignments } from "@/services/lmsService";
import { AssignmentForStudent } from "@/types";

type SkillTab = "all" | "listening" | "reading";

function detectLRSkill(a: AssignmentForStudent): "listening" | "reading" | null {
  if (a.is_challenge === true) return null;
  if (a.sequence_track === "listening") return "listening";
  if (a.sequence_track === "reading") return "reading";

  const title = (a.title || "").toLowerCase();
  const fname = (a.file_original_name || "").toLowerCase();

  // Check structured JSON description blocks if present
  try {
    const raw = (a.description || "").trim();
    if (raw.startsWith("[") || raw.startsWith("{")) {
      const parsed = JSON.parse(raw);
      const blocks = Array.isArray(parsed) ? parsed : [parsed];
      for (const blk of blocks) {
        if (!blk || typeof blk !== "object") continue;
        const t = String(blk.type || "").toLowerCase();
        if (t === "listening" || t === "listening_module") return "listening";
        if (t === "reading" || t === "reading_module") return "reading";
      }
    }
  } catch {
    // ignore non-JSON descriptions
  }

  if (
    title.includes("listen") ||
    title.includes("audio") ||
    title.includes("podcast") ||
    /\.(mp3|wav|m4a|ogg|aac)$/i.test(fname)
  ) {
    return "listening";
  }
  if (
    title.includes("read") ||
    title.includes("passage") ||
    title.includes("comprehension") ||
    title.includes("article")
  ) {
    return "reading";
  }
  return null;
}

export default function StudentListeningReadingPage() {
  const [assignments, setAssignments] = useState<AssignmentForStudent[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeSkill, setActiveSkill] = useState<SkillTab>("all");

  const load = () => {
    setLoading(true);
    listMyAssignments()
      .then((list) => setAssignments(Array.isArray(list) ? list : []))
      .catch(() => toast.error("Listening & Reading topshiriqlari yuklanmadi."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const items = useMemo(() => {
    return assignments
      .map((a) => ({ assignment: a, skill: detectLRSkill(a) }))
      .filter((x): x is { assignment: AssignmentForStudent; skill: "listening" | "reading" } => x.skill !== null)
      .filter((x) => activeSkill === "all" || x.skill === activeSkill)
      .sort((a, b) => {
        const seqA = a.assignment.sequence_number ?? 999;
        const seqB = b.assignment.sequence_number ?? 999;
        if (seqA !== seqB) return seqA - seqB;
        return new Date(a.assignment.deadline).getTime() - new Date(b.assignment.deadline).getTime();
      });
  }, [assignments, activeSkill]);

  const listeningCount = useMemo(
    () => assignments.filter((a) => detectLRSkill(a) === "listening").length,
    [assignments]
  );
  const readingCount = useMemo(
    () => assignments.filter((a) => detectLRSkill(a) === "reading").length,
    [assignments]
  );

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-8">
      {/* Header & Skill Switcher */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-[#D97736] flex items-center justify-center shrink-0">
              <Headphones className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">
                Listening &amp; Reading
              </h1>
              <p className="text-xs sm:text-sm text-[#5A626A]">
                100% ilova ichida audio ijro, qulay matn o&apos;qish, avtomatik saqlash va topshirishdan so&apos;ng video tahlil.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={load}
            className="min-h-[40px] px-3.5 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] text-xs font-semibold text-[#1F242B] inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        {/* Clean Skill Tabs */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setActiveSkill("all")}
            className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-bold border transition ${
              activeSkill === "all"
                ? "bg-[#D97736] text-white border-[#D97736]"
                : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
            }`}
          >
            All ({listeningCount + readingCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveSkill("listening")}
            className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-bold border inline-flex items-center gap-2 transition ${
              activeSkill === "listening"
                ? "bg-[#D97736] text-white border-[#D97736]"
                : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
            }`}
          >
            <Headphones className="w-4 h-4" />
            <span>Listening ({listeningCount})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSkill("reading")}
            className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-bold border inline-flex items-center gap-2 transition ${
              activeSkill === "reading"
                ? "bg-[#D97736] text-white border-[#D97736]"
                : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
            }`}
          >
            <BookOpen className="w-4 h-4" />
            <span>Reading ({readingCount})</span>
          </button>
        </div>
      </div>

      {/* Module Cards */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#5A626A]">
          <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
          <span>Yuklanmoqda...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-8 text-center space-y-2">
          <p className="text-sm font-bold text-[#1F242B]">
            Hozircha Listening yoki Reading topshiriqlari qo&apos;shilmagan
          </p>
          <p className="text-xs text-[#5A626A] max-w-md mx-auto">
            O&apos;qituvchingiz Listening audio yoki Reading matnli topshiriq joylagach, ular ketma-ket tartibda shu yerda ko&apos;rinadi.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {items.map(({ assignment: a, skill }) => {
            const done = Boolean(a.submission_status || a.submission_id);
            const locked = Boolean(a.is_locked && !a.unlocked_by_teacher && !done);
            const isExamTimed = Boolean(a.is_mock && a.mock_timed !== false);
            const Icon = skill === "listening" ? Headphones : BookOpen;

            return (
              <div
                key={a.id}
                className={`rounded-2xl border p-5 bg-[#FFFFFF] flex flex-col justify-between gap-4 transition ${
                  done
                    ? "border-[#C5DBCC] bg-[#EEF5F0]/25"
                    : locked
                      ? "border-dashed border-[#E5DEC9] bg-[#F7F4EE]/70 opacity-90"
                      : "border-[#E5DEC9] hover:border-[#D97736]"
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] font-bold">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#EFEAE0] text-[#1F242B] uppercase">
                        <Icon className="w-3.5 h-3.5 text-[#D97736]" />
                        {skill}
                        {a.sequence_number ? ` #${a.sequence_number}` : ""}
                      </span>
                      <span className="px-2.5 py-1 rounded-full bg-[#F7F4EE] border border-[#E5DEC9] text-[#5A626A]">
                        {isExamTimed
                          ? `Timed · ${a.mock_duration_minutes || 30}m`
                          : a.is_mock
                            ? "Untimed Mock"
                            : "Practice"}
                      </span>
                    </div>

                    {done ? (
                      <span className="inline-flex items-center gap-1 text-[#3F7A5E]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Topshirilgan
                      </span>
                    ) : locked ? (
                      <span className="inline-flex items-center gap-1 text-[#5A626A]">
                        <Lock className="w-3.5 h-3.5" />
                        Qulflangan
                      </span>
                    ) : (
                      <span className="text-[#D97736]">Ochiq</span>
                    )}
                  </div>

                  <h3 className="text-base font-bold text-[#1F242B] leading-snug">
                    {a.title}
                  </h3>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-[#5A626A]">
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Clock className="w-3.5 h-3.5" />
                      {format(new Date(a.deadline), "MMM d, HH:mm")}
                    </span>
                    {a.has_explanation_video && (
                      <span className="inline-flex items-center gap-1 font-semibold text-[#3F7A5E]">
                        <PlayCircle className="w-3.5 h-3.5" />
                        {done ? "Video tahlil ochiq" : "Topshirgach video tahlil"}
                      </span>
                    )}
                  </div>
                </div>

                {locked ? (
                  <div className="min-h-[44px] px-4 rounded-xl bg-[#EFEAE0] text-[#5A626A] text-xs font-semibold flex items-center justify-center gap-1.5 text-center">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span>{a.lock_reason || "Oldingi bosqichni yakunlang"}</span>
                  </div>
                ) : (
                  <Link
                    to={`/student/listening-reading/${a.id}`}
                    className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition ${
                      done
                        ? "bg-[#FFFFFF] border border-[#C5DBCC] text-[#3F7A5E] hover:bg-[#EEF5F0]"
                        : "bg-[#D97736] hover:bg-[#BF6326] text-white"
                    }`}
                  >
                    <span>
                      {done
                        ? "Natija & Video Tahlil"
                        : skill === "listening"
                          ? "Listening ni Boshlash"
                          : "Reading ni Boshlash"}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
