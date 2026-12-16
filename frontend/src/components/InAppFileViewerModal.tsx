import { useEffect, useState } from "react";
import { X, Download, RefreshCw, FileText, Loader2, AlertCircle } from "lucide-react";
import { api, downloadAuthenticatedFile, fetchAuthenticatedBlobUrl, getAuthenticatedImageUrl } from "@/services/api";
import { AuthenticatedAudio } from "@/components/ui";
import toast from "react-hot-toast";

interface InAppFileViewerModalProps {
  isOpen: boolean;
  url: string | null;
  fileName?: string | null;
  onClose: () => void;
}

function normalizeApiPath(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) return rawUrl;
  return rawUrl.replace(/^\/api\/v1\//, "/").replace(/^\/api\//, "/");
}

function detectFileKind(url: string, fileName?: string | null): "image" | "pdf" | "html" | "text" | "audio" | "other" {
  const combined = `${fileName || ""} ${url || ""}`.toLowerCase();
  if (/\.(jpg|jpeg|jfif|png|webp|gif|bmp|avif|heic|heif|svg)(\?.*)?$/i.test(combined)) return "image";
  if (/\.pdf(\?.*)?$/i.test(combined)) return "pdf";
  if (/\.(html?)(\?.*)?$/i.test(combined)) return "html";
  if (/\.(txt|csv|md|json|rtf)(\?.*)?$/i.test(combined)) return "text";
  if (/\.(mp3|wav|ogg|webm|m4a|aac|opus)(\?.*)?$/i.test(combined)) return "audio";
  return "other";
}

export function InAppFileViewerModal({
  isOpen,
  url,
  fileName,
  onClose,
}: InAppFileViewerModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const kind = url ? detectFileKind(url, fileName) : "other";

  useEffect(() => {
    if (!isOpen || !url) {
      setBlobUrl(null);
      setTextContent(null);
      setError(null);
      setLoading(false);
      return;
    }

    if (kind === "audio") {
      setLoading(false);
      setError(null);
      return;
    }

    let active = true;
    let createdObjUrl: string | null = null;
    setLoading(true);
    setError(null);
    setBlobUrl(null);
    setTextContent(null);

    const loadFile = async () => {
      try {
        if (kind === "html" || kind === "text") {
          const path = normalizeApiPath(url);
          const res = await api.get<string>(path, {
            responseType: "text" as any,
            timeout: 35000,
            transformResponse: [(d: string) => d],
          });
          if (!active) return;
          setTextContent(typeof res.data === "string" ? res.data : String(res.data ?? ""));
          setLoading(false);
          return;
        }

        const fetched = await fetchAuthenticatedBlobUrl(url);
        if (!active) {
          if (fetched.startsWith("blob:")) URL.revokeObjectURL(fetched);
          return;
        }
        if (fetched.startsWith("blob:")) createdObjUrl = fetched;
        setBlobUrl(fetched);
        setLoading(false);
      } catch {
        if (!active) return;
        if (kind === "image" || kind === "pdf") {
          setBlobUrl(getAuthenticatedImageUrl(url));
          setLoading(false);
        } else {
          setError("Could not load file preview. You can retry or download the file.");
          setLoading(false);
        }
      }
    };

    loadFile();

    return () => {
      active = false;
      if (createdObjUrl) {
        try {
          URL.revokeObjectURL(createdObjUrl);
        } catch {}
      }
    };
  }, [isOpen, url, kind, retryTick]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen || !url) return null;

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-[#1F242B]/60 backdrop-blur-xs p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 bg-[#EFEAE0] border-b border-[#E5DEC9] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-[#D97736] shrink-0" />
            <h3 className="text-xs sm:text-sm font-bold text-[#1F242B] truncate">
              {fileName || "File Preview"}
            </h3>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                downloadAuthenticatedFile(url, fileName || undefined).catch(() =>
                  toast.error("Failed to download file")
                )
              }
              className="min-h-[36px] px-3 rounded-lg bg-[#FFFFFF] hover:bg-[#F7F4EE] border border-[#E5DEC9] text-xs font-semibold text-[#1F242B] inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-[#D97736]" />
              <span className="hidden sm:inline">Download</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[36px] min-w-[36px] rounded-lg bg-[#FFFFFF] hover:bg-[#F7F4EE] border border-[#E5DEC9] text-[#1F242B] flex items-center justify-center"
              title="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto bg-[#F7F4EE] p-3 sm:p-4 min-h-[360px] flex flex-col">
          {loading ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-[#5A626A] py-12">
              <Loader2 className="w-6 h-6 animate-spin text-[#D97736]" />
              <span>Opening file in app...</span>
            </div>
          ) : error ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center py-12">
              <AlertCircle className="w-7 h-7 text-[#D97736]" />
              <p className="text-xs sm:text-sm text-[#1F242B] max-w-sm">{error}</p>
              <button
                type="button"
                onClick={() => setRetryTick((n) => n + 1)}
                className="min-h-[40px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          ) : kind === "audio" ? (
            <div className="my-auto max-w-xl w-full mx-auto">
              <AuthenticatedAudio url={url} className="w-full" />
            </div>
          ) : kind === "image" && blobUrl ? (
            <div className="flex-1 flex items-center justify-center">
              <img
                src={blobUrl}
                alt={fileName || "Preview"}
                className="max-h-[75vh] max-w-full object-contain rounded-xl border border-[#E5DEC9] bg-white shadow-sm"
              />
            </div>
          ) : kind === "pdf" && blobUrl ? (
            <iframe
              src={blobUrl}
              title={fileName || "PDF Preview"}
              className="w-full flex-1 min-h-[70vh] rounded-xl border border-[#E5DEC9] bg-white"
            />
          ) : kind === "html" && textContent !== null ? (
            <iframe
              srcDoc={textContent}
              title={fileName || "HTML Preview"}
              sandbox="allow-scripts allow-same-origin allow-forms"
              className="w-full flex-1 min-h-[70vh] rounded-xl border border-[#E5DEC9] bg-white"
            />
          ) : kind === "text" && textContent !== null ? (
            <pre className="flex-1 p-4 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-xs sm:text-sm text-[#1F242B] whitespace-pre-wrap font-mono leading-relaxed overflow-auto">
              {textContent}
            </pre>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center py-12">
              <FileText className="w-8 h-8 text-[#D97736]" />
              <p className="text-sm font-bold text-[#1F242B]">{fileName || "Attached Document"}</p>
              <p className="text-xs text-[#5A626A] max-w-sm">
                This file format cannot be rendered directly in the browser. Use Download above to open it on your device.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
