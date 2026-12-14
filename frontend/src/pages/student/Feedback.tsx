import { FormEvent, useEffect, useState } from "react";
import { format } from "date-fns";
import { Star, Heart, MessageCircle, Send, Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import {
  getPublicFeedbacks,
  submitPlatformFeedback,
  toggleFeedbackLike,
  addFeedbackReply,
} from "@/services/lmsService";
import { PublicFeedbackItem } from "@/types";
import { UserAvatar } from "@/components/common/UserAvatar";

export default function StudentFeedbackPage() {
  const [items, setItems] = useState<PublicFeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [rating, setRating] = useState<number>(5);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [openReplyId, setOpenReplyId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const data = await getPublicFeedbacks();
      setItems(Array.isArray(data) ? data : []);
    } catch {
      toast.error("Fikrlarni yuklab bo'lmadi.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!comment.trim()) {
      toast.error("Fikringizni yozing.");
      return;
    }
    setSubmitting(true);
    try {
      await submitPlatformFeedback({ rating, message: comment.trim(), what_works_well: comment.trim() });
      setComment("");
      setRating(5);
      toast.success("Fikringiz uchun rahmat!");
      await load();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Yuborib bo'lmadi.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleLike = async (id: string) => {
    try {
      const res = await toggleFeedbackLike(id);
      setItems((prev) =>
        prev.map((it) =>
          it.id === id ? { ...it, has_liked: res.liked, likes_count: res.likes_count } : it
        )
      );
    } catch {
      // ignore
    }
  };

  const handleReply = async (id: string) => {
    const msg = (replyDrafts[id] || "").trim();
    if (!msg) return;
    try {
      await addFeedbackReply(id, msg);
      setReplyDrafts((prev) => ({ ...prev, [id]: "" }));
      setOpenReplyId(null);
      await load();
    } catch {
      toast.error("Javob yuborib bo'lmadi.");
    }
  };

  const avgRating =
    items.length > 0
      ? (items.reduce((sum, it) => sum + (it.rating || 0), 0) / items.length).toFixed(1)
      : "5.0";

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-8">
      {/* Header */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">Student Feedbacks</h1>
          <p className="text-xs sm:text-sm text-[#5A626A] mt-0.5">
            Platforma va darslar haqidagi barcha fikr va takliflaringiz shu yerda jamlanadi.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] text-sm font-bold text-[#1F242B] shrink-0">
          <Star className="w-4 h-4 fill-[#D97736] text-[#D97736]" />
          <span>{avgRating} / 5.0</span>
          <span className="text-xs font-medium text-[#5A626A]">({items.length})</span>
        </div>
      </div>

      {/* Submit Feedback Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm sm:text-base font-bold text-[#1F242B]">Fikr qoldirish</h2>
          <div className="flex items-center gap-1">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setRating(n)}
                className="min-h-[44px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-[#EFEAE0] transition"
                aria-label={`${n} star`}
              >
                <Star
                  className={`w-6 h-6 ${
                    n <= rating ? "fill-[#D97736] text-[#D97736]" : "text-[#E5DEC9]"
                  }`}
                />
              </button>
            ))}
          </div>
        </div>

        <textarea
          rows={3}
          required
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="Darslar, AI Examiner, lug'at mashqlari yoki platforma haqidagi fikringizni yozing..."
          className="w-full p-3.5 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
        />

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="min-h-[44px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            <span>Yuborish</span>
          </button>
        </div>
      </form>

      {/* Reviews List */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#5A626A]">
          <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
          <span>Yuklanmoqda...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-8 text-center text-sm text-[#5A626A]">
          Hozircha fikrlar yo&apos;q. Birinchi bo&apos;lib fikringizni qoldiring!
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div
              key={item.id}
              className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-5 space-y-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <UserAvatar src={item.author_avatar} name={item.author_name} size="sm" />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#1F242B] truncate">{item.author_name}</p>
                    <p className="text-[11px] text-[#5A626A]">
                      {item.created_at ? format(new Date(item.created_at), "MMM d, yyyy") : ""}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Star
                      key={n}
                      className={`w-3.5 h-3.5 ${
                        n <= item.rating ? "fill-[#D97736] text-[#D97736]" : "text-[#E5DEC9]"
                      }`}
                    />
                  ))}
                </div>
              </div>

              <p className="text-sm text-[#1F242B] leading-relaxed whitespace-pre-wrap">
                {item.message || item.what_works_well || item.what_to_improve || ""}
              </p>

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => handleLike(item.id)}
                  className={`min-h-[36px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                    item.has_liked
                      ? "bg-[#FDF1E8] border-[#D97736]/40 text-[#D97736]"
                      : "bg-[#F7F4EE] border-[#E5DEC9] text-[#5A626A] hover:text-[#1F242B]"
                  }`}
                >
                  <Heart className={`w-3.5 h-3.5 ${item.has_liked ? "fill-[#D97736]" : ""}`} />
                  <span>{item.likes_count || 0}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setOpenReplyId((prev) => (prev === item.id ? null : item.id))}
                  className="min-h-[36px] px-3 rounded-lg border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#5A626A] hover:text-[#1F242B] inline-flex items-center gap-1.5"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>Javob ({item.replies?.length || 0})</span>
                </button>
              </div>

              {item.replies && item.replies.length > 0 && (
                <div className="pl-4 border-l-2 border-[#E5DEC9] space-y-2 pt-1">
                  {item.replies.map((rep) => (
                    <div key={rep.id} className="rounded-xl bg-[#F7F4EE] p-3 text-xs space-y-0.5">
                      <p className="font-bold text-[#1F242B]">{rep.author_name}</p>
                      <p className="text-[#5A626A]">{rep.message}</p>
                    </div>
                  ))}
                </div>
              )}

              {openReplyId === item.id && (
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={replyDrafts[item.id] || ""}
                    onChange={(e) =>
                      setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    placeholder="Javob yozing..."
                    className="flex-1 min-h-[40px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs text-[#1F242B]"
                  />
                  <button
                    type="button"
                    onClick={() => handleReply(item.id)}
                    className="min-h-[40px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold"
                  >
                    Yuborish
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
