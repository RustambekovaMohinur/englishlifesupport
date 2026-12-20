import React, { useEffect, useState } from "react";
import { Star, Clock, Sparkles, CheckCircle2, Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import {
  getMyPracticeEconomy,
  redeemNameplateSticker,
  PracticeEconomyOut,
} from "@/services/practiceHubService";

function formatRemaining(seconds: number): string {
  if (seconds <= 0) return "Expired";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${mins}m left`;
  return `${Math.max(1, mins)}m left`;
}

export const PracticeStickerStoreCard: React.FC<{
  onStickerUpdated?: (sticker: string | null, label: string | null, expiresAt: string | null) => void;
}> = ({ onStickerUpdated }) => {
  const [economy, setEconomy] = useState<PracticeEconomyOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [redeemingCode, setRedeemingCode] = useState<string | null>(null);

  const loadEconomy = async () => {
    setLoading(true);
    try {
      const data = await getMyPracticeEconomy();
      setEconomy(data);
      onStickerUpdated?.(
        data.active_nameplate_sticker,
        data.active_nameplate_label,
        data.nameplate_sticker_expires_at
      );
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadEconomy();
  }, []);

  const handleRedeem = async (code: string, label: string) => {
    if (!economy) return;
    if (economy.practice_stars < economy.sticker_cost) {
      toast.error(`You need ${economy.sticker_cost} Practice Stars (currently ${economy.practice_stars} ⭐).`);
      return;
    }
    if (!window.confirm(`Redeem ${economy.sticker_cost} Practice Stars for "${label}" (active for 7 days)?`)) {
      return;
    }
    setRedeemingCode(code);
    const idemKey = `redeem_${code}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      const res = await redeemNameplateSticker(code, idemKey);
      toast.success(res.message);
      await loadEconomy();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Could not redeem sticker right now.");
    } finally {
      setRedeemingCode(null);
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 flex items-center gap-2 text-xs text-[#5A626A]">
        <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
        <span>Loading Practice Stars &amp; Sticker Store...</span>
      </div>
    );
  }

  if (!economy) return null;

  const progressPct = Math.min(100, Math.round((economy.practice_stars / economy.sticker_cost) * 100));

  return (
    <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 space-y-5 shadow-xs">
      {/* Header & Practice Star Balance */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#D97736]" />
            <h3 className="text-base font-bold text-[#1F242B]">
              Practice Stars &amp; 7-Day Nameplate Sticker Store
            </h3>
          </div>
          <p className="text-xs text-[#5A626A] mt-0.5">
            Earned from optional Listening, Reading &amp; Writing Challenges — strictly separate from formal grades.
          </p>
        </div>

        <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#FDF1E8] border border-[#E5DEC9] shrink-0">
          <Star className="w-4 h-4 text-[#D97736] fill-[#D97736]" />
          <span className="text-base font-black font-mono text-[#1F242B]">{economy.practice_stars}</span>
          <span className="text-[11px] font-semibold text-[#5A626A]">Practice Stars</span>
        </div>
      </div>

      {/* Progress to 500-star Sticker */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-[#5A626A]">
            Progress toward 1 Nameplate Sticker ({economy.sticker_cost} ⭐)
          </span>
          <span className="font-mono font-bold text-[#3F7A5E]">
            {Math.min(economy.practice_stars, economy.sticker_cost)} / {economy.sticker_cost} ({progressPct}%)
          </span>
        </div>
        <div className="w-full h-2 rounded-full bg-[#EFEAE0] overflow-hidden">
          <div
            className="h-full rounded-full bg-[#D97736] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Active 7-Day Sticker Banner */}
      {economy.active_nameplate_sticker && economy.seconds_remaining > 0 ? (
        <div className="rounded-xl border border-[#C5DBCC] bg-[#EEF5F0] p-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="text-2xl leading-none">{economy.active_nameplate_sticker}</span>
            <div>
              <p className="text-xs font-bold text-[#1F242B]">
                Active Nameplate: {economy.active_nameplate_label}
              </p>
              <p className="text-[11px] text-[#3F7A5E]">
                Displayed beside your Full Name on Leaderboards, Profile &amp; Class Rosters.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FFFFFF] border border-[#C5DBCC] text-xs font-mono font-bold text-[#3F7A5E]">
            <Clock className="w-3.5 h-3.5" />
            {formatRemaining(economy.seconds_remaining)}
          </span>
        </div>
      ) : (
        <div className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-3 text-xs text-[#5A626A]">
          No active nameplate sticker yet. Collect <strong>500 Practice Stars</strong> to equip a sticker beside your name for <strong>7 days</strong>.
        </div>
      )}

      {/* Sticker Catalog */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
        {economy.catalog.map((item) => {
          const canAfford = economy.practice_stars >= item.cost;
          const isActive =
            economy.active_nameplate_sticker === item.emoji && economy.seconds_remaining > 0;
          return (
            <div
              key={item.code}
              className={`rounded-xl border p-3 flex flex-col justify-between gap-2.5 transition ${
                isActive
                  ? "border-[#3F7A5E] bg-[#EEF5F0]/70"
                  : "border-[#E5DEC9] bg-[#F7F4EE]/60 hover:border-[#D97736]"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="text-2xl leading-none">{item.emoji}</span>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#1F242B] truncate">{item.label}</p>
                  <p className="text-[10px] text-[#5A626A]">7 days · {item.cost} ⭐</p>
                </div>
              </div>
              <button
                type="button"
                disabled={!canAfford || redeemingCode !== null}
                onClick={() => handleRedeem(item.code, item.label)}
                className={`min-h-[36px] w-full px-2.5 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center justify-center gap-1 transition ${
                  canAfford
                    ? "bg-[#D97736] hover:bg-[#BF6326] text-white"
                    : "bg-[#EFEAE0] text-[#5A626A] cursor-not-allowed opacity-70"
                }`}
              >
                {redeemingCode === item.code ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : isActive ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : null}
                <span>{isActive ? "Renew (500 ⭐)" : "Redeem (500 ⭐)"}</span>
              </button>
            </div>
          );
        })}
      </div>

      {/* Recent Practice Star Activity */}
      {economy.recent_ledger.length > 0 && (
        <div className="pt-3 border-t border-[#E5DEC9] space-y-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#5A626A]">
            Recent Practice Star Activity
          </p>
          <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
            {economy.recent_ledger.slice(0, 6).map((entry) => (
              <div
                key={entry.id}
                className="flex items-center justify-between gap-2 text-xs py-1 px-2.5 rounded-lg bg-[#F7F4EE]"
              >
                <span className="text-[#1F242B] truncate">{entry.reason}</span>
                <span
                  className={`font-mono font-bold shrink-0 ${
                    entry.delta >= 0 ? "text-[#3F7A5E]" : "text-[#BF6326]"
                  }`}
                >
                  {entry.delta >= 0 ? `+${entry.delta}` : entry.delta} ⭐
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
