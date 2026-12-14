import { useEffect, useState } from "react";
import { Lock, PlayCircle, Video, Loader2, AlertCircle, RefreshCw, ExternalLink } from "lucide-react";
import { api } from "@/services/api";

interface ExplanationVideoCardProps {
  assignmentId: string;
  videoName?: string | null;
  videoUrl?: string | null;
  unlocked: boolean;
}

function getEmbedUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes("youtube.com") && u.searchParams.get("v")) {
      return `https://www.youtube.com/embed/${u.searchParams.get("v")}`;
    }
    if (u.hostname.includes("youtu.be") && u.pathname.length > 1) {
      return `https://www.youtube.com/embed/${u.pathname.slice(1)}`;
    }
    if (u.hostname.includes("vimeo.com") && /^\/\d+/.test(u.pathname)) {
      return `https://player.vimeo.com/video${u.pathname}`;
    }
    if (u.hostname.includes("loom.com") && u.pathname.includes("/share/")) {
      return rawUrl.replace("/share/", "/embed/");
    }
  } catch {
    return null;
  }
  return null;
}

export function ExplanationVideoCard({
  assignmentId,
  videoName,
  videoUrl,
  unlocked,
}: ExplanationVideoCardProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState<boolean>(false);

  const embedUrl = videoUrl ? getEmbedUrl(videoUrl) : null;

  const loadVideo = async () => {
    setRequested(true);
    if (videoUrl) return; // External link renders directly once requested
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
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#EFEAE0] p-4 sm:p-5 flex items-start gap-3.5">
        <div className="w-10 h-10 rounded-xl bg-[#FFFFFF] text-[#D97736] flex items-center justify-center shrink-0 border border-[#E5DEC9]">
          <Lock className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-[#1F242B]">
            O&apos;qituvchi video tahlili (qulflangan)
          </h4>
          <p className="text-xs sm:text-sm text-[#5A626A] mt-1 leading-relaxed">
            Javoblarni oldindan ko&apos;rib qolmaslik uchun video tahlil faqat topshiriqni topshirganingizdan so&apos;ng avtomatik ochiladi.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#EFEAE0] text-[#D97736] flex items-center justify-center shrink-0">
            <Video className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h4 className="text-sm sm:text-base font-bold text-[#1F242B]">
              O&apos;qituvchi video tahlili
            </h4>
            {videoName && (
              <p className="text-xs text-[#5A626A] truncate">{videoName}</p>
            )}
          </div>
        </div>

        {!requested && (
          <button
            type="button"
            onClick={loadVideo}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors shrink-0"
          >
            <PlayCircle className="w-4 h-4" />
            Videoni ochish
          </button>
        )}
      </div>

      {requested && videoUrl && (
        embedUrl ? (
          <div className="rounded-xl overflow-hidden border border-[#E5DEC9] aspect-video bg-black">
            <iframe
              src={embedUrl}
              title={videoName || "Explanation Video"}
              className="w-full h-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-[#F7F4EE] border border-[#E5DEC9]">
            <span className="text-xs text-[#5A626A] truncate">{videoUrl}</span>
            <a
              href={videoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Video havolasini ochish
            </a>
          </div>
        )
      )}

      {loading && (
        <div className="flex items-center justify-center gap-2.5 py-8 rounded-xl bg-[#F7F4EE] text-sm text-[#5A626A]">
          <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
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
        <div className="rounded-xl overflow-hidden bg-black border border-[#E5DEC9]">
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
