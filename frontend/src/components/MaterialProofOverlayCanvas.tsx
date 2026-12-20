import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { PenTool, Highlighter, Eraser, Undo2, Trash2 } from "lucide-react";

export interface MaterialProofOverlayHandle {
  hasMarkings: () => boolean;
  exportProofFile: (title?: string) => Promise<File | null>;
}

interface MaterialProofOverlayProps {
  storageKey: string;
  active: boolean;
  passageText?: string;
  children?: React.ReactNode;
}

interface OverlayStroke {
  tool: "pen" | "highlighter";
  color: string;
  width: number;
  points: Array<{ x: number; y: number }>; // normalized 0..1 coordinates so markings stay aligned on resize
}

const COLORS = [
  { label: "Orange", value: "#D97736" },
  { label: "Red", value: "#DC2626" },
  { label: "Blue", value: "#2563EB" },
  { label: "Charcoal", value: "#1F242B" },
];

export const MaterialProofOverlayCanvas = forwardRef<
  MaterialProofOverlayHandle,
  MaterialProofOverlayProps
>(function MaterialProofOverlayCanvas({ storageKey, active, passageText, children }, ref) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tool, setTool] = useState<"pen" | "highlighter" | "eraser">("highlighter");
  const [color, setColor] = useState<string>("#D97736");
  const [strokes, setStrokes] = useState<OverlayStroke[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });
  const drawingRef = useRef(false);
  const liveStrokeRef = useRef<OverlayStroke | null>(null);

  useEffect(() => {
    try {
      if (strokes.length > 0) {
        localStorage.setItem(storageKey, JSON.stringify(strokes));
      } else {
        localStorage.removeItem(storageKey);
      }
    } catch {}
  }, [strokes, storageKey]);

  const redraw = (list: OverlayStroke[], live?: OverlayStroke | null) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const drawOne = (s: OverlayStroke) => {
      if (s.points.length === 0) return;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width * (canvas.width / Math.max(rect.width || 800, 1));
      ctx.globalAlpha = s.tool === "highlighter" ? 0.34 : 0.95;
      ctx.beginPath();
      ctx.moveTo(s.points[0].x * canvas.width, s.points[0].y * canvas.height);
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(s.points[i].x * canvas.width, s.points[i].y * canvas.height);
      }
      if (s.points.length === 1) {
        ctx.lineTo(s.points[0].x * canvas.width + 1, s.points[0].y * canvas.height + 1);
      }
      ctx.stroke();
      ctx.restore();
    };

    for (const s of list) drawOne(s);
    if (live) drawOne(live);
  };

  useEffect(() => {
    redraw(strokes);
    const onResize = () => redraw(strokes);
    window.addEventListener("resize", onResize);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && containerRef.current) {
      ro = new ResizeObserver(() => redraw(strokes));
      ro.observe(containerRef.current);
    }
    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
    };
  }, [strokes, active]);

  useImperativeHandle(
    ref,
    () => ({
      hasMarkings: () => strokes.length > 0,
      exportProofFile: async (title?: string) => {
        if (strokes.length === 0) return null;
        const srcCanvas = canvasRef.current;
        const rawW = Math.max(800, srcCanvas?.width || 1000);
        const rawH = Math.max(600, srcCanvas?.height || 800);
        const scale = rawW > 1400 ? 1400 / rawW : 1;
        const outW = Math.round(rawW * scale);
        const outH = Math.round(rawH * scale);
        const off = document.createElement("canvas");
        off.width = outW;
        off.height = outH;
        const ctx = off.getContext("2d");
        if (!ctx) return null;

        // Clean warm ivory paper backdrop
        ctx.fillStyle = "#FAF7F2";
        ctx.fillRect(0, 0, outW, outH);

        // Render passage text softly underneath if text-based passage so teacher sees markings in context
        if (passageText && passageText.trim()) {
          ctx.save();
          ctx.fillStyle = "#1F242B";
          ctx.font = "16px Georgia, serif";
          const maxLineW = outW - 64;
          let y = 44;
          const paragraphs = passageText.split(/\r?\n/);
          for (const para of paragraphs) {
            const words = para.split(/\s+/);
            let line = "";
            for (const w of words) {
              const test = line ? `${line} ${w}` : w;
              if (ctx.measureText(test).width > maxLineW && line) {
                ctx.fillText(line, 32, y);
                y += 24;
                line = w;
                if (y > outH - 32) break;
              } else {
                line = test;
              }
            }
            if (line && y <= outH - 32) {
              ctx.fillText(line, 32, y);
              y += 30;
            }
            if (y > outH - 32) break;
          }
          ctx.restore();
        }

        // Paint student proof markings on top
        for (const s of strokes) {
          if (s.points.length === 0) continue;
          ctx.save();
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.strokeStyle = s.color;
          ctx.lineWidth = s.width * (outW / 800);
          ctx.globalAlpha = s.tool === "highlighter" ? 0.36 : 0.95;
          ctx.beginPath();
          ctx.moveTo(s.points[0].x * outW, s.points[0].y * outH);
          for (let i = 1; i < s.points.length; i++) {
            ctx.lineTo(s.points[i].x * outW, s.points[i].y * outH);
          }
          if (s.points.length === 1) {
            ctx.lineTo(s.points[0].x * outW + 1, s.points[0].y * outH + 1);
          }
          ctx.stroke();
          ctx.restore();
        }

        return new Promise<File | null>((resolve) => {
          off.toBlob(
            (blob) => {
              if (!blob) return resolve(null);
              const base = (title || "material").replace(/[^a-z0-9_-]+/gi, "_").slice(0, 40);
              resolve(new File([blob], `${base}_proof_markings.jpg`, { type: "image/jpeg" }));
            },
            "image/jpeg",
            0.88
          );
        });
      },
    }),
    [strokes, passageText]
  );

  const getNormPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1))),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(rect.height, 1))),
    };
  };

  const eraseNear = (pt: { x: number; y: number }) => {
    const thresh = 0.035;
    setStrokes((prev) =>
      prev.filter(
        (s) => !s.points.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) <= thresh)
      )
    );
  };

  const handleDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active) return;
    e.preventDefault();
    const pt = getNormPoint(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    if (tool === "eraser") {
      eraseNear(pt);
      return;
    }
    liveStrokeRef.current = {
      tool,
      color: tool === "highlighter" ? "#FACC15" : color,
      width: tool === "highlighter" ? 18 : 3.5,
      points: [pt],
    };
    redraw(strokes, liveStrokeRef.current);
  };

  const handleMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !active) return;
    e.preventDefault();
    const pt = getNormPoint(e);
    if (tool === "eraser") {
      eraseNear(pt);
      return;
    }
    if (!liveStrokeRef.current) return;
    liveStrokeRef.current.points.push(pt);
    redraw(strokes, liveStrokeRef.current);
  };

  const handleUp = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    if (liveStrokeRef.current) {
      const done = liveStrokeRef.current;
      liveStrokeRef.current = null;
      setStrokes((prev) => [...prev, done]);
    }
  };

  return (
    <div className="space-y-3">
      {active && (
        <div className="relative z-20 flex flex-wrap items-center gap-1.5 p-2 rounded-xl bg-[#FDF1E8] border border-[#D97736]/40 shadow-2xs">
          <span className="px-2 py-1 rounded-lg bg-[#D97736] text-white text-[10px] font-extrabold uppercase tracking-wider">
            Draw Mode
          </span>
          <button
            type="button"
            onClick={() => setTool("highlighter")}
            className={`min-h-[34px] px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 ${
              tool === "highlighter" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
            }`}
          >
            <Highlighter className="w-3.5 h-3.5" />
            Highlight
          </button>
          <button
            type="button"
            onClick={() => setTool("pen")}
            className={`min-h-[34px] px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 ${
              tool === "pen" ? "bg-[#D97736] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            Pen
          </button>
          <button
            type="button"
            onClick={() => setTool("eraser")}
            className={`min-h-[34px] px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 ${
              tool === "eraser" ? "bg-[#1F242B] text-white" : "bg-[#FFFFFF] text-[#1F242B] border border-[#E5DEC9]"
            }`}
          >
            <Eraser className="w-3.5 h-3.5" />
            Eraser
          </button>

          <div className="flex items-center gap-1 px-1">
            {COLORS.map((c) => (
              <button
                key={c.value}
                type="button"
                title={c.label}
                onClick={() => {
                  setColor(c.value);
                  setTool("pen");
                }}
                className={`w-5 h-5 rounded-full border-2 ${
                  color === c.value && tool === "pen" ? "border-[#1F242B] scale-110" : "border-white shadow-xs"
                }`}
                style={{ backgroundColor: c.value }}
              />
            ))}
          </div>

          <div className="flex items-center gap-1 ml-auto">
            <button
              type="button"
              disabled={strokes.length === 0}
              onClick={() => setStrokes((p) => p.slice(0, -1))}
              className="min-h-[34px] px-2 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-xs font-semibold text-[#1F242B] disabled:opacity-40 inline-flex items-center gap-1"
            >
              <Undo2 className="w-3.5 h-3.5" />
              Undo
            </button>
            <button
              type="button"
              disabled={strokes.length === 0}
              onClick={() => setStrokes([])}
              className="min-h-[34px] px-2 rounded-lg bg-[#FFFFFF] border border-rose-200 text-xs font-semibold text-rose-600 disabled:opacity-40 inline-flex items-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Scoped worksheet/content container: canvas is strictly bounded BELOW the toolbar */}
      <div ref={containerRef} className="relative space-y-4">
        {children}
        <canvas
          ref={canvasRef}
          onPointerDown={handleDown}
          onPointerMove={handleMove}
          onPointerUp={handleUp}
          onPointerCancel={handleUp}
          style={{ touchAction: active ? "none" : "auto" }}
          className={`absolute inset-0 w-full h-full z-10 rounded-xl ${
            active
              ? tool === "eraser"
                ? "pointer-events-auto cursor-cell ring-2 ring-[#D97736]/30"
                : "pointer-events-auto cursor-crosshair ring-2 ring-[#D97736]/30"
              : "pointer-events-none"
          }`}
        />
      </div>
    </div>
  );
});
