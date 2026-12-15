import { useEffect, useRef, useState } from "react";
import {
  PenTool,
  Highlighter,
  Eraser,
  StickyNote,
  Undo2,
  Trash2,
  ZoomIn,
  ZoomOut,
  CheckCircle2,
  Loader2,
  Move,
  RotateCcw,
  RefreshCw,
} from "lucide-react";
import { api, getAuthenticatedImageUrl } from "@/services/api";
import toast from "react-hot-toast";

interface InteractiveWorksheetCanvasProps {
  imageUrl: string;
  imageName?: string | null;
  onAttachCanvasImage: (file: File) => void;
}

type ToolMode = "pen" | "highlighter" | "eraser" | "text" | "pan";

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
  { label: "Green", value: "#15803D" },
];

const PEN_WIDTHS = [
  { label: "Fine", value: 3 },
  { label: "Med", value: 5 },
  { label: "Bold", value: 9 },
];

function normalizeApiPath(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) return rawUrl;
  return rawUrl.replace(/^\/api\/v1\//, "/").replace(/^\/api\//, "/");
}

function pointNearStroke(pt: { x: number; y: number }, stroke: StrokeAction, radius: number): boolean {
  const r2 = radius * radius;
  for (const p of stroke.points) {
    const dx = p.x - pt.x;
    const dy = p.y - pt.y;
    if (dx * dx + dy * dy <= r2) return true;
  }
  return false;
}

function pointNearText(pt: { x: number; y: number }, act: TextAction): boolean {
  const approxW = Math.max(80, act.text.length * act.fontSize * 0.62);
  const approxH = act.fontSize + 18;
  return (
    pt.x >= act.x - 16 &&
    pt.x <= act.x + approxW + 16 &&
    pt.y >= act.y - 16 &&
    pt.y <= act.y + approxH + 16
  );
}

export function InteractiveWorksheetCanvas({
  imageUrl,
  imageName,
  onAttachCanvasImage,
}: InteractiveWorksheetCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgImageRef = useRef<HTMLImageElement | null>(null);
  const storageKey = `lms_worksheet_annotations_${imageUrl}`;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [tool, setTool] = useState<ToolMode>("pen");
  const [color, setColor] = useState<string>("#1F242B");
  const [penWidth, setPenWidth] = useState<number>(4);
  const [zoom, setZoom] = useState<number>(1);
  const [actions, setActions] = useState<CanvasAction[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });
  const [isDrawing, setIsDrawing] = useState(false);
  const [textDraft, setTextDraft] = useState("");
  const [pendingTextPos, setPendingTextPos] = useState<{ x: number; y: number } | null>(null);
  const [attachedOnce, setAttachedOnce] = useState(false);

  const activeStrokeRef = useRef<StrokeAction | null>(null);
  const actionsRef = useRef<CanvasAction[]>(actions);
  actionsRef.current = actions;

  // Reload saved annotations when switching worksheet page
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          setActions(parsed);
          return;
        }
      }
    } catch {
      // ignore
    }
    setActions([]);
  }, [storageKey]);

  // Autosave annotations to localStorage so drawings and proofs are never lost
  useEffect(() => {
    try {
      if (actions.length > 0) {
        localStorage.setItem(storageKey, JSON.stringify(actions));
      } else {
        localStorage.removeItem(storageKey);
      }
    } catch {
      // ignore quota errors
    }
  }, [actions, storageKey]);

  // Load authenticated image blob with retry so canvas export is never tainted by CORS
  useEffect(() => {
    let active = true;
    let objUrl: string | null = null;

    const loadImg = async () => {
      setLoading(true);
      setLoadError(null);
      const path = normalizeApiPath(imageUrl);
      const sep = path.includes("?") ? "&" : "?";
      const streamPath = path.includes("redirect=") ? path : `${path}${sep}redirect=false`;

      let blob: Blob | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await api.get(streamPath, { responseType: "blob", timeout: 45000 });
          if (!active) return;
          blob = res.data instanceof Blob ? res.data : new Blob([res.data]);
          break;
        } catch {
          if (attempt === 0) {
            await new Promise((r) => window.setTimeout(r, 600));
          }
        }
      }

      if (!blob) {
        try {
          const direct = getAuthenticatedImageUrl(imageUrl);
          if (direct) {
            const resp = await fetch(direct);
            if (resp.ok) blob = await resp.blob();
          }
        } catch {
          // ignore
        }
      }

      if (!active) return;
      if (!blob || blob.size === 0) {
        setLoadError("Could not load worksheet image. Tap Retry to try again.");
        setLoading(false);
        return;
      }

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
        requestAnimationFrame(() => redrawAll(actionsRef.current));
      };
      img.onerror = () => {
        if (!active) return;
        setLoadError("Could not decode worksheet image. Tap Retry to try again.");
        setLoading(false);
      };
      img.src = objUrl;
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
  }, [imageUrl, reloadTick]);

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
      ctx.globalAlpha = s.tool === "highlighter" ? 0.34 : 1.0;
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
        ctx.textBaseline = "top";
        const padX = 10;
        const padY = 6;
        const textWidth = ctx.measureText(act.text).width;
        const boxW = textWidth + padX * 2 + 4;
        const boxH = act.fontSize + padY * 2;
        // Proof note callout pill with warm highlight & accent left border
        ctx.fillStyle = "rgba(254, 243, 199, 0.94)";
        ctx.fillRect(act.x - padX, act.y - padY, boxW, boxH);
        ctx.fillStyle = "#D97736";
        ctx.fillRect(act.x - padX, act.y - padY, 4, boxH);
        ctx.strokeStyle = "rgba(217, 119, 54, 0.45)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(act.x - padX, act.y - padY, boxW, boxH);
        ctx.fillStyle = act.color;
        ctx.fillText(act.text, act.x + 2, act.y);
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

  const eraseAtPoint = (pt: { x: number; y: number }) => {
    const radius = 24;
    setActions((prev) => {
      const next = prev.filter((act) => {
        if (act.kind === "stroke") {
          return !pointNearStroke(pt, act, radius + act.width * 0.5);
        }
        return !pointNearText(pt, act);
      });
      return next.length === prev.length ? prev : next;
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (tool === "pan") return;
    e.preventDefault();
    const pt = getCanvasPoint(e);

    if (tool === "text") {
      setPendingTextPos(pt);
      return;
    }

    if (tool === "eraser") {
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsDrawing(true);
      eraseAtPoint(pt);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const stroke: StrokeAction = {
      kind: "stroke",
      tool,
      color: tool === "highlighter" ? "#FACC15" : color,
      width: tool === "highlighter" ? 24 : penWidth,
      points: [pt],
    };
    activeStrokeRef.current = stroke;
    setIsDrawing(true);
    redrawAll(actions, stroke);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    e.preventDefault();
    const pt = getCanvasPoint(e);
    if (tool === "eraser") {
      eraseAtPoint(pt);
      return;
    }
    if (!activeStrokeRef.current) return;
    activeStrokeRef.current.points.push(pt);
    redrawAll(actions, activeStrokeRef.current);
  };

  const handlePointerUp = () => {
    if (!isDrawing) return;
    if (tool === "eraser") {
      setIsDrawing(false);
      return;
    }
    if (!activeStrokeRef.current) {
      setIsDrawing(false);
      return;
    }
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
        const file = new File([blob], `${safeBase}_annotated.png`, { type: "image/png" });
        onAttachCanvasImage(file);
        setAttachedOnce(true);
        toast.success("Annotated sheet & proofs attached to your submission!");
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
            Interactive Pen &amp; Proofs Canvas
          </h4>
          <p className="text-xs text-[#5A626A]">
            Draw with pen, highlight evidence, erase marks, or place proof notes directly on the sheet. Changes autosave.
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

      {/* Touch-Friendly Drawing & Proof Toolbar */}
      <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-[#F7F4EE] border border-[#E5DEC9]">
        <button
          type="button"
          onClick={() => setTool("pen")}
          className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
            tool === "pen" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
          }`}
        >
          <PenTool className="w-3.5 h-3.5" />
          Pen
        </button>
        <button
          type="button"
          onClick={() => setTool("highlighter")}
          className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
            tool === "highlighter" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
          }`}
        >
          <Highlighter className="w-3.5 h-3.5" />
          Marker
        </button>
        <button
          type="button"
          onClick={() => setTool("text")}
          className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
            tool === "text" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
          }`}
        >
          <StickyNote className="w-3.5 h-3.5" />
          Proof Note
        </button>
        <button
          type="button"
          onClick={() => setTool("eraser")}
          className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
            tool === "eraser" ? "bg-[#1F242B] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
          }`}
        >
          <Eraser className="w-3.5 h-3.5" />
          Eraser
        </button>
        <button
          type="button"
          onClick={() => setTool("pan")}
          className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
            tool === "pan" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
          }`}
        >
          <Move className="w-3.5 h-3.5" />
          Scroll
        </button>

        {/* Pen colors */}
        <div className="flex items-center gap-1.5 px-1.5">
          {PEN_COLORS.map((c) => (
            <button
              key={c.value}
              type="button"
              title={c.label}
              onClick={() => {
                setColor(c.value);
                if (tool === "highlighter" || tool === "pan" || tool === "eraser") setTool("pen");
              }}
              className={`w-6 h-6 rounded-full border-2 transition ${
                color === c.value ? "border-[#D97736] scale-110" : "border-white shadow-sm"
              }`}
              style={{ backgroundColor: c.value }}
            />
          ))}
        </div>

        {/* Pen width */}
        {tool === "pen" && (
          <div className="flex items-center gap-1 px-1">
            {PEN_WIDTHS.map((w) => (
              <button
                key={w.value}
                type="button"
                onClick={() => setPenWidth(w.value)}
                className={`min-h-[32px] px-2 rounded-lg text-[11px] font-bold border transition ${
                  penWidth === w.value
                    ? "bg-[#1F242B] text-white border-[#1F242B]"
                    : "bg-[#FFFFFF] text-[#5A626A] border-[#E5DEC9]"
                }`}
              >
                {w.label}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center gap-1.5 ml-auto flex-wrap">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.25).toFixed(2)))}
            className="min-h-[40px] min-w-[40px] rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[#1F242B] flex items-center justify-center hover:bg-[#EFEAE0]"
            title="Zoom Out"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-xs font-mono font-semibold text-[#1F242B] w-10 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.25, +(z + 0.25).toFixed(2)))}
            className="min-h-[40px] min-w-[40px] rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[#1F242B] flex items-center justify-center hover:bg-[#EFEAE0]"
            title="Zoom In"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="min-h-[40px] min-w-[40px] rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[#1F242B] flex items-center justify-center hover:bg-[#EFEAE0]"
            title="Reset Zoom"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={actions.length === 0}
            onClick={() => setActions((prev) => prev.slice(0, -1))}
            className="min-h-[40px] px-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-[#1F242B] disabled:opacity-40 inline-flex items-center gap-1 text-xs font-semibold hover:bg-[#EFEAE0]"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
          <button
            type="button"
            disabled={actions.length === 0}
            onClick={() => setActions([])}
            className="min-h-[40px] px-2.5 rounded-lg bg-[#FFFFFF] border border-rose-200 text-rose-600 disabled:opacity-40 inline-flex items-center gap-1 text-xs font-semibold hover:bg-rose-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Inline Proof Note Input Bar when student taps canvas in Proof Note mode */}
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
            placeholder="Write proof or note (e.g. 'Q3 proof: paragraph B') and press Enter..."
            className="flex-1 min-w-[180px] min-h-[44px] px-3 rounded-lg border border-[#E5DEC9] bg-[#FFFFFF] text-sm text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
          />
          <button
            type="button"
            onClick={handleCommitText}
            className="min-h-[44px] px-4 rounded-lg bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold"
          >
            Place Proof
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
        <div className="flex flex-wrap items-center justify-between gap-2 p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs sm:text-sm text-rose-700">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => setReloadTick((n) => n + 1)}
            className="min-h-[36px] px-3 rounded-lg bg-white border border-rose-200 text-rose-700 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-rose-100"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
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
          className={`block rounded-lg bg-white shadow-sm max-w-none ${
            tool === "eraser"
              ? "cursor-cell"
              : tool === "pan"
                ? "cursor-grab"
                : "cursor-crosshair"
          }`}
        />
      </div>
    </div>
  );
}
