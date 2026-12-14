import { useEffect, useState } from "react";
import { format } from "date-fns";
import { Star, MessageSquare, Loader2, Send, RefreshCw } from "lucide-react";
import toast from "react-hot-toast";
import {
  getTeacherPlatformFeedback,
  getTeacherPlatformFeedbackStats,
  addFeedbackReply,
} from "@/services/lmsService";
import { PlatformFeedback, PlatformFeedbackStats } from "@/types";

export default function TeacherFeedbacksPage() {
  const [items, setItems] = useState<PlatformFeedback[]>([]);
  const [stats, setStats] = useState<PlatformFeedbackStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [ratingFilter, setRatingFilter] = useState<number | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [sendingId, setSendingId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [list, st] = await Promise.all([
        getTeacherPlatformFeedback(ratingFilter ? { rating: ratingFilter, limit: 100 } : { limit: 100 }),
        getTeacherPlatformFeedbackStats().catch(() => null),
      ]);
      setItems(Array.isArray(list) ? list : []);
      if (st) setStats(st);
    } catch {
      toast.error("Student feedbacklarini yuklab bo'lmadi.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [ratingFilter]);

  const handleReply = async (feedbackId: string) => {
    const msg = (replyDrafts[feedbackId] || "").trim();
    if (!msg) return;
    setSendingId(feedbackId);
    try {
      await addFeedbackReply(feedbackId, msg);
      setReplyDrafts((prev) => ({ ...prev, [feedbackId]: "" }));
      toast.success("Javob yuborildi!");
      await load();
    } catch {
      toast.error("Javob yuborib bo'lmadi.");
    } finally {
      setSendingId(null);
    }
  };

  return (
    <div className="space-y-6 pb-8">
      {/* Header & Summary */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">Student Feedbacks</h1>
          <p className="text-xs sm:text-sm text-[#5A626A] mt-0.5">
            O&apos;quvchilarning platforma, darslar va mashqlar haqidagi barcha baho va fikrlari.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {stats && (
            <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-sm font-bold text-[#1F242B]">
              <Star className="w-4 h-4 fill-[#D97736] text-[#D97736]" />
              <span>{Number(stats.average_rating || 0).toFixed(1)} / 5.0</span>
              <span className="text-xs font-medium text-[#5A626A]">({(stats as any).total_reviews ?? items.length} ta)</span>
            </div>
          )}
          <button
            type="button"
            onClick={load}
            className="min-h-[40px] px-3.5 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] hover:bg-[#EFEAE0] text-xs font-semibold text-[#1F242B] inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Rating Filter Pills */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setRatingFilter(null)}
          className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold border transition ${
            ratingFilter === null
              ? "bg-[#D97736] text-white border-[#D97736]"
              : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
          }`}
        >
          All Ratings
        </button>
        {[5, 4, 3, 2, 1].map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => setRatingFilter(r)}
            className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold border inline-flex items-center gap-1 transition ${
              ratingFilter === r
                ? "bg-[#D97736] text-white border-[#D97736]"
                : "bg-[#FFFFFF] text-[#1F242B] border-[#E5DEC9] hover:bg-[#EFEAE0]"
            }`}
          >
            <span>{r}</span>
            <Star className="w-3.5 h-3.5 fill-current" />
          </button>
        ))}
      </div>

      {/* Feedback List */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#5A626A]">
          <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
          <span>Yuklanmoqda...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-8 text-center text-sm text-[#5A626A]">
          Hozircha fikrlar mavjud emas.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div
              key={item.id}
              className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-bold text-[#1F242B]">{item.user_full_name || "Student"}</p>
                  <p className="text-[11px] text-[#5A626A]">
                    {item.created_at ? format(new Date(item.created_at), "MMM d, yyyy · HH:mm") : ""}
                  </p>
                </div>
                <div className="flex items-center gap-0.5">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Star
                      key={n}
                      className={`w-4 h-4 ${
                        n <= item.rating ? "fill-[#D97736] text-[#D97736]" : "text-[#E5DEC9]"
                      }`}
                    />
                  ))}
                </div>
              </div>

              <p className="text-sm text-[#1F242B] leading-relaxed whitespace-pre-wrap">
                {item.message || item.what_works_well || item.what_to_improve || "—"}
              </p>

              {/* Quick Teacher Reply */}
              <div className="flex items-center gap-2 pt-2 border-t border-[#E5DEC9]">
                <MessageSquare className="w-4 h-4 text-[#5A626A] shrink-0" />
                <input
                  type="text"
                  value={replyDrafts[item.id] || ""}
                  onChange={(e) =>
                    setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                  placeholder="O'quvchiga javob yozing..."
                  className="flex-1 min-h-[40px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs text-[#1F242B]"
                />
                <button
                  type="button"
                  disabled={sendingId === item.id || !(replyDrafts[item.id] || "").trim()}
                  onClick={() => handleReply(item.id)}
                  className="min-h-[40px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Javob</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
