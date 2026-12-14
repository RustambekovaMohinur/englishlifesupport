import { useEffect, useState } from "react";
import { format } from "date-fns";
import { Award, Trophy, Star } from "lucide-react";
import toast from "react-hot-toast";
import { EmptyState, LoadingRows } from "@/components/ui";
import { listMySubmissions, getGamificationSummary } from "@/services/lmsService";
import { SubmissionOut, StudentGamificationSummary } from "@/types";

export default function StudentResultsPage() {
  const [submissions, setSubmissions] = useState<SubmissionOut[]>([]);
  const [gamify, setGamify] = useState<StudentGamificationSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      listMySubmissions().then((data) => setSubmissions(data.filter((s) => s.grade))),
      getGamificationSummary().then(setGamify).catch(() => null),
    ])
      .catch(() => toast.error("Failed to load results"))
      .finally(() => setIsLoading(false));
  }, []);

  const achievements = gamify?.achievements || [];

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#1F242B]">My Results &amp; Achievements</h1>
          <p className="text-sm text-[#5A626A]">
            Baholar, o&apos;qituvchi fikrlari va barcha erishgan yutuqlaringiz.
          </p>
        </div>
        {gamify && (
          <div className="flex items-center gap-2 text-xs font-bold">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-[#1F242B]">
              <Star className="w-3.5 h-3.5 fill-[#D97736] text-[#D97736]" />
              {gamify.total_stars} Stars
            </span>
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#EEF5F0] border border-[#C5DBCC] text-[#3F7A5E]">
              <Trophy className="w-3.5 h-3.5" />
              Level {gamify.level} · {gamify.level_title}
            </span>
          </div>
        )}
      </div>

      {/* My Achievements Section (Unified inside My Results) */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Award className="w-5 h-5 text-[#D97736]" />
            <h2 className="text-base font-bold text-[#1F242B]">My Achievements</h2>
          </div>
          <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#EFEAE0] text-[#5A626A]">
            {achievements.length} unlocked
          </span>
        </div>

        {achievements.length === 0 ? (
          <p className="text-xs sm:text-sm text-[#5A626A]">
            Topshiriqlarni o&apos;z vaqtida bajaring, lug&apos;at va xatolar mashqini yakunlang — yutuqlaringiz shu yerda ochiladi.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {achievements.map((ach) => (
              <div
                key={ach.id || ach.badge_key}
                className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-3.5 flex items-start gap-3"
              >
                <div className="w-10 h-10 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] flex items-center justify-center text-lg shrink-0">
                  {ach.icon || "🏅"}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[#1F242B] truncate">{ach.title}</p>
                  <p className="text-xs text-[#5A626A] mt-0.5 leading-snug">{ach.description}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Graded Assignments Table */}
      {isLoading ? (
        <LoadingRows rows={5} />
      ) : submissions.length === 0 ? (
        <EmptyState
          title="No graded work yet"
          description="Once your teacher grades your homework, results appear here."
        />
      ) : (
        <>
          {/* Mobile Card View (< md) — Zero Horizontal Scroll on 360px–430px Phones */}
          <div className="space-y-3 md:hidden">
            {submissions.map((s) => (
              <div
                key={s.id}
                className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="font-bold text-sm text-[#1F242B] leading-snug">
                    {s.assignment_title}
                  </p>
                  <span className="font-bold font-mono text-sm text-[#D97736] shrink-0">
                    {s.grade!.score}/10
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs text-[#5A626A]">
                  <span className="font-mono font-semibold text-[#D97736]">
                    +{Math.max(0, Number(s.grade!.stars) || 0)} ⭐
                  </span>
                  <span className="font-mono">
                    {format(new Date(s.grade!.graded_at), "MMM d, yyyy")}
                  </span>
                </div>
                {s.grade!.feedback && (
                  <p className="text-xs text-[#5A626A] pt-2 border-t border-[#E5DEC9] leading-relaxed">
                    {s.grade!.feedback}
                  </p>
                )}
              </div>
            ))}
          </div>

          {/* Desktop Table View (md+) */}
          <div className="hidden md:block card overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E5DEC9] text-left bg-[#EFEAE0]/60">
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-[#5A626A]">
                    Assignment
                  </th>
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-[#5A626A]">
                    Score
                  </th>
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-[#5A626A]">
                    Stars
                  </th>
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-[#5A626A]">
                    Feedback
                  </th>
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-[#5A626A]">
                    Graded
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5DEC9]/70">
                {submissions.map((s) => (
                  <tr key={s.id} className="hover:bg-[#F7F4EE] transition align-top">
                    <td className="py-3.5 px-4 font-semibold text-[#1F242B]">
                      {s.assignment_title}
                    </td>
                    <td className="py-3.5 px-4 font-bold font-mono text-[#D97736]">
                      {s.grade!.score}/10
                    </td>
                    <td className="py-3.5 px-4 text-[#D97736] font-mono">
                      +{Math.max(0, Number(s.grade!.stars) || 0)} ⭐
                    </td>
                    <td className="py-3.5 px-4 max-w-xs text-[#5A626A]">
                      {s.grade!.feedback ?? "—"}
                    </td>
                    <td className="py-3.5 px-4 text-[#5A626A] font-mono text-xs whitespace-nowrap">
                      {format(new Date(s.grade!.graded_at), "MMM d, yyyy")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
