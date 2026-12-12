import { useEffect, useState } from "react";
import { Lock, PlayCircle, Video, Loader2, AlertCircle, RefreshCw } from "lucide-react";
import { api } from "@/services/api";

interface ExplanationVideoCardProps {
  assignmentId: string;
  videoName?: string | null;
  unlocked: boolean;
}

export function ExplanationVideoCard({
  assignmentId,
  videoName,
  unlocked,
}: ExplanationVideoCardProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState<boolean>(false);

  const loadVideo = async () => {
    setRequested(true);
    setLoading(true);
    setError(null);
    try {
      const res = await api.get(`/assignments/${assignmentId}/explanation-video`, {
        responseType: "blob",
        timeout: 180000,
      });
      const blob = res.data instanceof Blob ? res.data : new Blob([res.data], { type: "video/mp4" });
      const url = URL.createObjectURL(blob);
      setBlobUrl((prev) => {
        if (prev) {
          try {
            URL.revokeObjectURL(prev);
          } catch {
            // ignore
          }
        }
        return url;
      });
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 403) {
        setError("Video tahlil topshiriqni yuborganingizdan so'ng ochiladi.");
      } else {
        setError("Video tahlilni yuklashda xatolik yuz berdi. Qayta urinib ko'ring.");
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    return () => {
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore
        }
      }
    };
  }, [blobUrl]);

  if (!unlocked) {
    return (
      <div className="rounded-2xl border border-[#E7DEC8] bg-[#F5EFE6] p-4 sm:p-5 flex items-start gap-3.5">
        <div className="w-10 h-10 rounded-xl bg-[#FFFFFF] text-[#FF8C42] flex items-center justify-center shrink-0 border border-[#E7DEC8]">
          <Lock className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-[#1F2937]">
            O'qituvchi video tahlili (qulflangan)
          </h4>
          <p className="text-xs sm:text-sm text-[#4B5563] mt-1 leading-relaxed">
            Javoblarni oldindan ko'rib qolmaslik uchun video tahlil faqat topshiriqni topshirganingizdan so'ng avtomatik ochiladi.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-[#E7DEC8] bg-[#FFFFFF] p-4 sm:p-5 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#F5EFE6] text-[#FF8C42] flex items-center justify-center shrink-0">
            <Video className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h4 className="text-sm sm:text-base font-bold text-[#1F2937]">
              O'qituvchi video tahlili
            </h4>
            {videoName && (
              <p className="text-xs text-[#6B7280] truncate">{videoName}</p>
            )}
          </div>
        </div>

        {!requested && (
          <button
            type="button"
            onClick={loadVideo}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#FF8C42] hover:bg-[#F07828] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors shrink-0"
          >
            <PlayCircle className="w-4 h-4" />
            Videoni ochish
          </button>
        )}
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-2.5 py-8 rounded-xl bg-[#FAF7F2] text-sm text-[#6B7280]">
          <Loader2 className="w-5 h-5 animate-spin text-[#FF8C42]" />
          <span>Video yuklanmoqda...</span>
        </div>
      )}

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs sm:text-sm text-rose-700">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={loadVideo}
            className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-700 font-semibold inline-flex items-center gap-1.5 hover:bg-rose-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Qayta urinish
          </button>
        </div>
      )}

      {blobUrl && !loading && (
        <div className="rounded-xl overflow-hidden bg-black border border-[#E7DEC8]">
          <video
            src={blobUrl}
            controls
            controlsList="nodownload"
            playsInline
            className="w-full max-h-[480px] object-contain"
          />
        </div>
      )}
    </div>
  );
}
