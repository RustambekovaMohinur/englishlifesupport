import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { format } from "date-fns";
import {
  FileText,
  Headphones,
  BookOpen,
  Lock,
  CheckCircle2,
  ArrowRight,
  Clock,
  ShieldCheck,
  Loader2,
} from "lucide-react";
import toast from "react-hot-toast";
import { listMyAssignments } from "@/services/lmsService";
import { AssignmentForStudent } from "@/types";

type MockSkill = "all" | "writing" | "reading" | "listening" | "speaking";

function isMockAssignment(a: AssignmentForStudent): boolean {
  if (a.is_challenge === true || (a.title || "").toLowerCase().includes("challenge")) {
    return false;
  }
  const t = `${a.title} ${a.file_original_name || ""}`.toLowerCase();
  return Boolean(
    a.is_mock ||
      a.is_writing_mock ||
      /\.(html?)$/i.test(a.file_original_name || "") ||
      t.includes("mock")
  );
}

function getMockSkill(a: AssignmentForStudent): Exclude<MockSkill, "all"> {
  if (a.sequence_track === "listening" || /\blisten/i.test(a.title)) return "listening";
  if (a.sequence_track === "reading" || /\bread|\bpassage/i.test(a.title)) return "reading";
  if (/\bspeak|\boral|\bvoice|\bcue card/i.test(a.title)) return "speaking";
  return "writing";
}

export default function StudentMocksPage() {
  const [assignments, setAssignments] = useState<AssignmentForStudent[]>([]);
  const [loading, setLoading] = useState(true);
  const [skillFilter, setSkillFilter] = useState<MockSkill>("all");

  useEffect(() => {
    listMyAssignments()
      .then((list) => setAssignments(Array.isArray(list) ? list : []))
      .catch(() => toast.error("IELTS Mocks yuklanmadi."))
      .finally(() => setLoading(false));
  }, []);

  const mocks = useMemo(() => {
    return assignments
      .filter(isMockAssignment)
      .filter((a) => skillFilter === "all" || getMockSkill(a) === skillFilter)
      .sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime());
  }, [assignments, skillFilter]);

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-8">
      {/* Standalone IELTS Mock Exam Atmosphere Header */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-[#D97736] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">
                IELTS Mock Exams
              </h1>
              <p className="text-xs sm:text-sm text-[#5A626A]">
                100% ilova ichida, qulflangan taymer va real imtihon muhitida topshiriladigan Mock testlar.
              </p>
            </div>
          </div>
          <span className="px-3 py-1 rounded-full text-xs font-bold bg-[#EFEAE0] text-[#1F242B]">
            {mocks.length} ta Mock
          </span>
        </div>

        {/* Skill filter pills */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {(["all", "writing", "reading", "listening", "speaking"] as MockSkill[]).map((sk) => (
            <button
              key={sk}
              type="button"
              onClick={() => setSkillFilter(sk)}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold capitalize border transition ${
                skillFilter === sk
                  ? "bg-[#D97736] text-white border-[#D97736]"
                  : "bg-[#F7F4EE] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
              }`}
            >
              {sk === "all" ? "All Mocks" : sk}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#5A626A]">
          <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
          <span>Mock testlar yuklanmoqda...</span>
        </div>
      ) : mocks.length === 0 ? (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-8 text-center space-y-2">
          <p className="text-sm font-bold text-[#1F242B]">Hozircha Mock testlar mavjud emas</p>
          <p className="text-xs text-[#5A626A]">
            O&apos;qituvchingiz IELTS Writing, Reading yoki Listening Mock joylagach, ular shu bo&apos;limda ko&apos;rinadi.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {mocks.map((mock) => {
            const skill = getMockSkill(mock);
            const done = Boolean(mock.submission_status || mock.submission_id);
            const locked = Boolean(mock.is_locked && !mock.unlocked_by_teacher && !done);
            const Icon = skill === "listening" ? Headphones : skill === "reading" ? BookOpen : FileText;

            return (
              <div
                key={mock.id}
                className={`rounded-2xl border p-5 bg-[#FFFFFF] flex flex-col justify-between gap-4 transition ${
                  done ? "border-[#C5DBCC] bg-[#EEF5F0]/25" : "border-[#E5DEC9] hover:border-[#D97736]/60"
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-bold">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#EFEAE0] text-[#1F242B] uppercase">
                      <Icon className="w-3.5 h-3.5 text-[#D97736]" />
                      {skill} Mock {mock.sequence_number ? `#${mock.sequence_number}` : ""}
                    </span>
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
                      <span className="text-[#D97736]">Imtihonga tayyor</span>
                    )}
                  </div>

                  <h3 className="text-base font-bold text-[#1F242B] leading-snug">{mock.title}</h3>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#5A626A] font-mono">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5" />
                      Deadline: {format(new Date(mock.deadline), "MMM d, HH:mm")}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-sans font-bold bg-[#F7F4EE] border border-[#E5DEC9] text-[#1F242B]">
                      {mock.mock_timed === false
                        ? "Untimed"
                        : `Timed · ${mock.mock_duration_minutes || 40}m (Locked)`}
                    </span>
                  </div>
                </div>

                {locked ? (
                  <div className="min-h-[44px] px-4 rounded-xl bg-[#EFEAE0] text-[#5A626A] text-xs font-semibold flex items-center justify-center gap-1.5">
                    <Lock className="w-3.5 h-3.5" />
                    <span>{mock.lock_reason || "Oldingi testni yakunlang"}</span>
                  </div>
                ) : (
                  <Link
                    to={`/student/assignments/${mock.id}/submit`}
                    className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition ${
                      done
                        ? "bg-[#FFFFFF] border border-[#C5DBCC] text-[#3F7A5E] hover:bg-[#EEF5F0]"
                        : "bg-[#D97736] hover:bg-[#BF6326] text-white"
                    }`}
                  >
                    <span>{done ? "Natija va Video Tahlil" : "Mock Imtihonni Boshlash"}</span>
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
