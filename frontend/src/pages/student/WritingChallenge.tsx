import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { format } from "date-fns";
import { PenTool, CheckCircle2, Lock, ArrowRight, Calendar, Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import { listMyAssignments } from "@/services/lmsService";
import { AssignmentForStudent } from "@/types";

export default function StudentWritingChallengePage() {
  const [assignments, setAssignments] = useState<AssignmentForStudent[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    listMyAssignments()
      .then((list) => setAssignments(Array.isArray(list) ? list : []))
      .catch(() => toast.error("Writing Challenge yuklanmadi."))
      .finally(() => setLoading(false));
  }, []);

  const writingTasks = useMemo(() => {
    return assignments
      .filter((a) => {
        const t = `${a.title} ${a.file_original_name || ""}`.toLowerCase();
        return (
          a.is_writing_mock ||
          t.includes("writing") ||
          t.includes("essay") ||
          t.includes("task 1") ||
          t.includes("task 2") ||
          t.includes("day ") ||
          t.includes("challenge")
        );
      })
      .sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime());
  }, [assignments]);

  const completedCount = writingTasks.filter((t) => Boolean(t.submission_status || t.submission_id)).length;
  const totalGoal = Math.max(30, writingTasks.length);
  const pct = Math.min(100, Math.round((completedCount / totalGoal) * 100));

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-8">
      {/* Header & 30-Day Progress */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-[#D97736] flex items-center justify-center shrink-0">
              <PenTool className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">
                1-Month Writing Challenge
              </h1>
              <p className="text-xs sm:text-sm text-[#5A626A]">
                30 kunlik muntazam IELTS Writing mashqi — har bir topshiriqdan so&apos;ng Gemini AI tahlili.
              </p>
            </div>
          </div>
          <span className="px-3.5 py-1.5 rounded-xl bg-[#EEF5F0] border border-[#C5DBCC] text-xs font-bold text-[#3F7A5E]">
            {completedCount} / {totalGoal} kun bajarildi
          </span>
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between text-xs font-semibold text-[#5A626A]">
            <span>Oylik progress</span>
            <span className="text-[#1F242B] font-mono">{pct}%</span>
          </div>
          <div className="w-full h-2.5 rounded-full bg-[#EFEAE0] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#3F7A5E] transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Challenge Tasks Grid */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#5A626A]">
          <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
          <span>Yuklanmoqda...</span>
        </div>
      ) : writingTasks.length === 0 ? (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-8 text-center space-y-2">
          <p className="text-sm font-bold text-[#1F242B]">
            Hozircha Writing Challenge topshiriqlari qo&apos;shilmagan
          </p>
          <p className="text-xs text-[#5A626A]">
            O&apos;qituvchingiz Writing Mock yoki kunlik Writing topshiriqlarini joylagach, ular shu yerda 30 kunlik jadval sifatida ko&apos;rinadi.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {writingTasks.map((task, idx) => {
            const done = Boolean(task.submission_status || task.submission_id);
            const locked = Boolean(task.is_locked && !task.unlocked_by_teacher && !done);
            return (
              <div
                key={task.id}
                className={`rounded-2xl border p-4 bg-[#FFFFFF] flex flex-col justify-between gap-3 transition ${
                  done
                    ? "border-[#C5DBCC] bg-[#EEF5F0]/30"
                    : "border-[#E5DEC9] hover:border-[#D97736]/60"
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-bold">
                    <span className="px-2.5 py-0.5 rounded-full bg-[#EFEAE0] text-[#1F242B]">
                      Day {idx + 1}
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
                      <span className="text-[#D97736]">Ochiq</span>
                    )}
                  </div>

                  <h3 className="text-sm font-bold text-[#1F242B] line-clamp-2 leading-snug">
                    {task.title}
                  </h3>

                  <p className="text-xs text-[#5A626A] flex items-center gap-1.5 font-mono">
                    <Calendar className="w-3.5 h-3.5" />
                    {format(new Date(task.deadline), "MMM d, HH:mm")}
                  </p>
                </div>

                {locked ? (
                  <div className="min-h-[40px] px-3 rounded-xl bg-[#EFEAE0] text-[#5A626A] text-xs font-semibold flex items-center justify-center">
                    Oldingi kunni yakunlang
                  </div>
                ) : (
                  <Link
                    to={`/student/assignments/${task.id}/submit`}
                    className={`min-h-[44px] px-4 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                      done
                        ? "bg-[#FFFFFF] border border-[#C5DBCC] text-[#3F7A5E] hover:bg-[#EEF5F0]"
                        : "bg-[#D97736] hover:bg-[#BF6326] text-white"
                    }`}
                  >
                    <span>{done ? "Natija & AI Tahlil" : "Yozishni boshlash"}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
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
