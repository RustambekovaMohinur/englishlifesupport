import { useEffect, useRef, useState } from "react";
import {
  PenTool,
  Highlighter,
  Type,
  Undo2,
  Trash2,
  ZoomIn,
  ZoomOut,
  CheckCircle2,
  Loader2,
  Move,
  RotateCcw,
} from "lucide-react";
import { api } from "@/services/api";
import toast from "react-hot-toast";

interface InteractiveWorksheetCanvasProps {
  imageUrl: string;
  imageName?: string | null;
  onAttachCanvasImage: (file: File) => void;
}

type ToolMode = "pen" | "highlighter" | "text" | "pan";

interface StrokeAction {
  kind: "stroke";
  tool: "pen" | "highlighter";
  color: string;
  width: number;
  points: { x: number; y: number }[];
}

interface TextAction {
  kind: "text";
  text: string;
  color: string;
  x: number;
  y: number;
  fontSize: number;
}

type CanvasAction = StrokeAction | TextAction;

const PEN_COLORS = [
  { label: "Charcoal", value: "#1F242B" },
  { label: "Warm Orange", value: "#D97736" },
  { label: "Blue", value: "#2563EB" },
  { label: "Red", value: "#DC2626" },
];

function normalizeApiPath(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) return rawUrl;
  return rawUrl.replace(/^\/api\/v1\//, "/").replace(/^\/api\//, "/");
}

export function InteractiveWorksheetCanvas({
  imageUrl,
  imageName,
  onAttachCanvasImage,
}: InteractiveWorksheetCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgImageRef = useRef<HTMLImageElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tool, setTool] = useState<ToolMode>("pen");
  const [color, setColor] = useState<string>("#1F242B");
  const [zoom, setZoom] = useState<number>(1);
  const [actions, setActions] = useState<CanvasAction[]>([]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [textDraft, setTextDraft] = useState("");
  const [pendingTextPos, setPendingTextPos] = useState<{ x: number; y: number } | null>(null);
  const [attachedOnce, setAttachedOnce] = useState(false);

  const activeStrokeRef = useRef<StrokeAction | null>(null);

  // Load authenticated image blob so canvas export is never tainted by CORS
  useEffect(() => {
    let active = true;
    let objUrl: string | null = null;

    const loadImg = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const path = normalizeApiPath(imageUrl);
        const sep = path.includes("?") ? "&" : "?";
        const streamPath = path.includes("redirect=") ? path : `${path}${sep}redirect=false`;
        const res = await api.get(streamPath, { responseType: "blob", timeout: 60000 });
        if (!active) return;
        const blob = res.data instanceof Blob ? res.data : new Blob([res.data]);
        objUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          if (!active) return;
          bgImageRef.current = img;
          const canvas = canvasRef.current;
          if (canvas) {
            const maxW = 1400;
            const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
            canvas.width = Math.max(400, Math.round(img.naturalWidth * scale));
            canvas.height = Math.max(300, Math.round(img.naturalHeight * scale));
          }
          setLoading(false);
          requestAnimationFrame(() => redrawAll([]));
        };
        img.onerror = () => {
          if (!active) return;
          setLoadError("Could not open worksheet image.");
          setLoading(false);
        };
        img.src = objUrl;
      } catch {
        if (!active) return;
        setLoadError("Could not load worksheet image. Please try again.");
        setLoading(false);
      }
    };

    loadImg();

    return () => {
      active = false;
      if (objUrl) {
        try {
          URL.revokeObjectURL(objUrl);
        } catch {
          // ignore
        }
      }
    };
  }, [imageUrl]);

  const redrawAll = (list: CanvasAction[], liveStroke?: StrokeAction | null) => {
    const canvas = canvasRef.current;
    const img = bgImageRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const drawStroke = (s: StrokeAction) => {
      if (s.points.length === 0) return;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.globalAlpha = s.tool === "highlighter" ? 0.32 : 1.0;
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(s.points[i].x, s.points[i].y);
      }
      if (s.points.length === 1) {
        ctx.lineTo(s.points[0].x + 0.5, s.points[0].y + 0.5);
      }
      ctx.stroke();
      ctx.restore();
    };

    for (const act of list) {
      if (act.kind === "stroke") {
        drawStroke(act);
      } else {
        ctx.save();
        ctx.font = `600 ${act.fontSize}px Inter, system-ui, sans-serif`;
        ctx.fillStyle = act.color;
        ctx.textBaseline = "top";
        const pad = 4;
        const textWidth = ctx.measureText(act.text).width;
        ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
        ctx.fillRect(act.x - pad, act.y - pad / 2, textWidth + pad * 2, act.fontSize + pad);
        ctx.fillStyle = act.color;
        ctx.fillText(act.text, act.x, act.y);
        ctx.restore();
      }
    }

    if (liveStroke) {
      drawStroke(liveStroke);
    }
  };

  useEffect(() => {
    if (!loading) {
      redrawAll(actions);
    }
  }, [actions, loading]);

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (tool === "pan") return;
    e.preventDefault();
    const pt = getCanvasPoint(e);

    if (tool === "text") {
      setPendingTextPos(pt);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const stroke: StrokeAction = {
      kind: "stroke",
      tool,
      color: tool === "highlighter" ? "#FACC15" : color,
      width: tool === "highlighter" ? 22 : 4,
      points: [pt],
    };
    activeStrokeRef.current = stroke;
    setIsDrawing(true);
    redrawAll(actions, stroke);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing || !activeStrokeRef.current) return;
    e.preventDefault();
    const pt = getCanvasPoint(e);
    activeStrokeRef.current.points.push(pt);
    redrawAll(actions, activeStrokeRef.current);
  };

  const handlePointerUp = () => {
    if (!isDrawing || !activeStrokeRef.current) return;
    const completed = activeStrokeRef.current;
    activeStrokeRef.current = null;
    setIsDrawing(false);
    setActions((prev) => [...prev, completed]);
  };

  const handleCommitText = () => {
    if (!pendingTextPos || !textDraft.trim()) {
      setPendingTextPos(null);
      setTextDraft("");
      return;
    }
    const action: TextAction = {
      kind: "text",
      text: textDraft.trim(),
      color,
      x: pendingTextPos.x,
      y: pendingTextPos.y,
      fontSize: 22,
    };
    setActions((prev) => [...prev, action]);
    setPendingTextPos(null);
    setTextDraft("");
  };

  const handleExportAndAttach = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          toast.error("Could not export annotated worksheet.");
          return;
        }
        const safeBase = (imageName || "worksheet").replace(/\.[^.]+$/, "");
        const file = new File([blob], `${safeBase}_completed.png`, { type: "image/png" });
        onAttachCanvasImage(file);
        setAttachedOnce(true);
        toast.success("Annotated worksheet attached to your submission!");
      },
      "image/png",
      0.92
    );
  };

  return (
    <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-3.5 sm:p-5 shadow-sm space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm sm:text-base font-bold text-[#1F242B]">
            Interactive Worksheet Canvas
          </h4>
          <p className="text-xs text-[#5A626A]">
            Draw, highlight, or add text directly on the worksheet and attach it to your submission.
          </p>
        </div>
        <button
          type="button"
          disabled={loading || !!loadError}
          onClick={handleExportAndAttach}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#D97736] hover:bg-[#BF6326] disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors shadow-sm"
        >
          <CheckCircle2 className="w-4 h-4" />
          {attachedOnce ? "Update Attached Sheet" : "Save & Attach Sheet"}
        </button>
      </div>

      {/* Minimalist Touch-Friendly Toolbar */}
      <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-[#F7F4EE] border border-[#E5DEC9]">
        <button
          type="button"
          onClick={() => setTool("pen")}
          className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
            tool === "pen" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
          }`}
        >
          <PenTool className="w-4 h-4" />
          Pen
        </button>
        <button
          type="button"
          onClick={() => setTool("highlighter")}
          className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
            tool === "highlighter" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
          }`}
        >
          <Highlighter className="w-4 h-4" />
          Highlight
        </button>
        <button
          type="button"
          onClick={() => setTool("text")}
          className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
            tool === "text" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
          }`}
        >
          <Type className="w-4 h-4" />
          Text
        </button>
        <button
          type="button"
          onClick={() => setTool("pan")}
          className={`min-h-[44px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
            tool === "pan" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
          }`}
        >
          <Move className="w-4 h-4" />
          Scroll
        </button>

        {/* Pen colors */}
        <div className="flex items-center gap-1.5 px-2">
          {PEN_COLORS.map((c) => (
            <button
              key={c.value}
              type="button"
              title={c.label}
              onClick={() => {
                setColor(c.value);
                if (tool === "highlighter" || tool === "pan") setTool("pen");
              }}
              className={`w-7 h-7 rounded-full border-2 transition ${
                color === c.value ? "border-[#D97736] scale-110" : "border-white shadow-sm"
              }`}
              style={{ backgroundColor: c.value }}
            />
          ))}
        </div>

        <div className="flex items-center gap-1.5 ml-auto">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.25).toFixed(2)))}
            className="min-h-[44px] min-w-[44px] rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[#1F242B] flex items-center justify-center hover:bg-[#EFEAE0]"
            title="Zoom Out"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-xs font-mono font-semibold text-[#1F242B] w-11 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.25, +(z + 0.25).toFixed(2)))}
            className="min-h-[44px] min-w-[44px] rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[#1F242B] flex items-center justify-center hover:bg-[#EFEAE0]"
            title="Zoom In"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="min-h-[44px] min-w-[44px] rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[#1F242B] flex items-center justify-center hover:bg-[#EFEAE0]"
            title="Reset Zoom"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={actions.length === 0}
            onClick={() => setActions((prev) => prev.slice(0, -1))}
            className="min-h-[44px] px-3 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[#1F242B] disabled:opacity-40 inline-flex items-center gap-1 text-xs font-semibold hover:bg-[#EFEAE0]"
          >
            <Undo2 className="w-4 h-4" />
            Undo
          </button>
          <button
            type="button"
            disabled={actions.length === 0}
            onClick={() => setActions([])}
            className="min-h-[44px] px-3 rounded-lg bg-[#FFFFFF] border border-rose-200 text-rose-600 disabled:opacity-40 inline-flex items-center gap-1 text-xs font-semibold hover:bg-rose-50"
          >
            <Trash2 className="w-4 h-4" />
            Clear
          </button>
        </div>
      </div>

      {/* Inline Text Input Bar when student taps canvas in Text mode */}
      {pendingTextPos && (
        <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-[#EFEAE0] border border-[#E5DEC9]">
          <input
            type="text"
            autoFocus
            value={textDraft}
            onChange={(e) => setTextDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleCommitText();
              }
            }}
            placeholder="Type your note and click Add..."
            className="flex-1 min-w-[180px] min-h-[44px] px-3 rounded-lg border border-[#E5DEC9] bg-[#FFFFFF] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
          />
          <button
            type="button"
            onClick={handleCommitText}
            className="min-h-[44px] px-4 rounded-lg bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold"
          >
            Add
          </button>
          <button
            type="button"
            onClick={() => {
              setPendingTextPos(null);
              setTextDraft("");
            }}
            className="min-h-[44px] px-3 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-xs font-semibold text-[#1F242B]"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Canvas Viewport — keep <canvas> mounted so img.onload always draws into a valid ref */}
      {loading && (
        <div className="flex items-center justify-center gap-2 py-12 rounded-xl bg-[#F7F4EE] text-sm text-[#5A626A]">
          <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
          <span>Loading worksheet...</span>
        </div>
      )}
      {loadError && !loading && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs sm:text-sm text-rose-700">
          {loadError}
        </div>
      )}
      <div
        className={`w-full max-h-[65vh] overflow-auto rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-2 ${
          loading || loadError ? "hidden" : "block"
        }`}
      >
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{
            width: `${Math.round(100 * zoom)}%`,
            touchAction: tool === "pan" ? "auto" : "none",
          }}
          className="block rounded-lg bg-white shadow-sm cursor-crosshair max-w-none"
        />
      </div>
    </div>
  );
}
