import { useEffect, useState } from "react";
import { BadgeCheck, Star, Loader2, Clock, Sparkles } from "lucide-react";
import toast from "react-hot-toast";
import { getCheckmarkStatus, redeemCheckmark, CheckmarkStatusOut } from "@/services/lmsService";
import { triggerSubmissionCelebration } from "@/components/SubmissionCelebrationOverlay";

interface CheckmarkShopCardProps {
  compact?: boolean;
}

export function CheckmarkShopCard({ compact = false }: CheckmarkShopCardProps) {
  const [status, setStatus] = useState<CheckmarkStatusOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [redeeming, setRedeeming] = useState(false);

  const load = () => {
    setLoading(true);
    getCheckmarkStatus()
      .then(setStatus)
      .catch(() => null)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const handleRedeem = async () => {
    if (!status?.can_redeem || redeeming) return;
    setRedeeming(true);
    try {
      const updated = await redeemCheckmark();
      setStatus(updated);
      triggerSubmissionCelebration({
        stars: 0,
        title: "7-Day Verified Checkmark Unlocked!",
        subtitle: `Faol muddat: ${updated.days_remaining} kun. Barakalla!`,
      });
      toast.success("500 yulduz evaziga 7 kunlik Checkmark faollashtirildi!");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Checkmark faollashtirib bo'lmadi.");
    } finally {
      setRedeeming(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-[#E2D9C8] bg-[#FFFFFF] p-5 flex items-center gap-2 text-xs text-[#5C6470]">
        <Loader2 className="w-4 h-4 animate-spin text-[#E07A38]" />
        <span>Checkmark Shop yuklanmoqda...</span>
      </div>
    );
  }

  if (!status) return null;

  return (
    <div className="rounded-2xl border border-[#E2D9C8] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 border ${
              status.is_active
                ? "bg-[#EEF5F0] border-[#C5DBCC] text-[#4E7A5E]"
                : "bg-[#FDF1E8] border-[#E2D9C8] text-[#E07A38]"
            }`}
          >
            <BadgeCheck className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm sm:text-base font-bold text-[#1E242B]">
                500-Star Checkmark Shop
              </h3>
              {status.is_active ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#EEF5F0] text-[#4E7A5E] border border-[#C5DBCC]">
                  <Clock className="w-3 h-3" />
                  Active · {status.days_remaining} kun qoldi
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#EFE9DD] text-[#5C6470]">
                  7-Day Badge · 500 ⭐
                </span>
              )}
            </div>
            {!compact && (
              <p className="text-xs text-[#5C6470] mt-1 leading-relaxed">
                Topshiriqlar, 4-bosqichli lug&apos;at va AI xatolar mashqi orqali yulduz to&apos;plang va 500 ⭐ evaziga 7 kunlik rasmiy Checkmark belgisini oching.
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={!status.can_redeem || redeeming}
          onClick={handleRedeem}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#E07A38] hover:bg-[#C96524] disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition-colors shrink-0"
        >
          {redeeming ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Sparkles className="w-4 h-4" />
          )}
          <span>
            {status.is_active ? "Uzaytirish (+7 kun · 500 ⭐)" : "Olish (500 ⭐)"}
          </span>
        </button>
      </div>

      {/* Progress Bar Toward 500 Stars */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-semibold text-[#5C6470]">
          <span className="inline-flex items-center gap-1 text-[#1E242B]">
            <Star className="w-3.5 h-3.5 fill-[#E07A38] text-[#E07A38]" />
            {status.total_stars} / {status.cost} Stars
          </span>
          <span>
            {status.stars_needed > 0
              ? `Yana ${status.stars_needed} ⭐ kerak`
              : "Redeem qilishga tayyor!"}
          </span>
        </div>
        <div className="w-full h-2.5 rounded-full bg-[#EFE9DD] overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-500 ${
              status.is_active || status.can_redeem ? "bg-[#4E7A5E]" : "bg-[#E07A38]"
            }`}
            style={{ width: `${status.progress_percent}%` }}
          />
        </div>
      </div>
    </div>
  );
}
