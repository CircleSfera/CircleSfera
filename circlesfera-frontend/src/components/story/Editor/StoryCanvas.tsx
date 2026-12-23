import { ClippingGroup, EraserBrush } from '@erase2d/fabric';
import * as fabric from 'fabric';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { logger } from '../../../utils/logger';
import type { StoryBrush } from '../storyComposer.types';

/** A stroke as it is kept while its canvas is closed, with what was rubbed out. */
export type StoryStroke = Record<string, unknown>;

/**
 * How wide the canvas is for the drawing, in the drawing's own measure,
 * whatever room it has on the screen. A stroke is kept in this measure, from
 * the middle of the canvas, so it stays over the same part of the picture
 * when the canvas is made smaller by a panel or opened on another screen.
 */
const DRAWING_WIDTH = 390;

/** Shows the drawing as large as the canvas is; gives how much that is. */
function fitDrawing(
  canvas: fabric.Canvas,
  size: { width: number; height: number },
): number {
  canvas.setDimensions({ width: size.width, height: size.height });
  const zoom = size.width > 0 ? size.width / DRAWING_WIDTH : 1;
  canvas.setViewportTransform([
    zoom,
    0,
    0,
    zoom,
    size.width / 2,
    size.height / 2,
  ]);
  return zoom;
}

/** What a stroke keeps besides what the library already does. */
const STROKE_EXTRAS = ['selectable', 'evented', 'erasable'];

export interface StoryCanvasRef {
  clear: () => void;
  /** Whether anything is drawn. */
  hasStrokes: () => boolean;
  /** Whether the drawing is another than the one the canvas opened with. */
  isChanged: () => boolean;
  /** The drawing, to open the canvas on it again. */
  strokes: () => StoryStroke[];
  /**
   * Done once a picture may be taken: the strokes the canvas opened with are
   * on it, and it is painted for the room it has now.
   */
  ready: () => Promise<void>;
  undo: () => void;
}

interface StoryCanvasProps {
  isDrawingMode: boolean;
  brushColor?: string;
  brushWidth?: number;
  brush?: StoryBrush;
  /** The strokes it opens with, drawn on an earlier visit. */
  initialStrokes?: StoryStroke[];
}

/** What the eraser rubbed out of one stroke, to take back on undo. */
interface Rubbed {
  stroke: fabric.FabricObject;
  mark: fabric.Path;
}

/** A stroke drawn, or what one pass of the eraser rubbed out, to undo in order. */
type Step =
  | { kind: 'drawn'; stroke: fabric.FabricObject }
  | { kind: 'erased'; rubbed: Rubbed[] };

/** A colour at half strength, for the marker. */
export function translucent(hex: string, alpha = 0.5): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = Number.parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** How each brush draws, from the chosen colour and size. */
export function brushStyle(brush: StoryBrush, color: string, width: number) {
  switch (brush) {
    case 'marker':
      return {
        color: translucent(color),
        width: width * 2,
        strokeLineCap: 'butt' as const,
        glow: null,
      };
    case 'neon':
      // A light core with a glow of the colour.
      return {
        color: '#ffffff',
        width,
        strokeLineCap: 'round' as const,
        glow: { color, blur: Math.max(12, width * 2) },
      };
    default:
      return {
        color,
        width,
        strokeLineCap: 'round' as const,
        glow: null,
      };
  }
}

export const StoryCanvas = forwardRef<StoryCanvasRef, StoryCanvasProps>(
  (
    {
      isDrawingMode,
      brushColor = '#ffffff',
      brushWidth = 5,
      brush = 'pen',
      initialStrokes,
    },
    ref,
  ) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const fabricRef = useRef<fabric.Canvas | null>(null);
    const historyRef = useRef<Step[]>([]);
    // The history the canvas opened with: a step for each earlier stroke.
    const openedRef = useRef<Step[]>([]);
    const readyRef = useRef<Promise<void>>(Promise.resolve());
    // Fits the drawing to the room it has now, painted at once.
    const fitRef = useRef<() => void>(() => {});
    const pencilRef = useRef<fabric.PencilBrush | null>(null);
    const eraserRef = useRef<EraserBrush | null>(null);
    // How large the drawing shows: a brush is as wide on the screen as chosen.
    const [zoom, setZoom] = useState(1);

    // biome-ignore lint/correctness/useExhaustiveDependencies: Initialize canvas only once on mount
    useEffect(() => {
      if (!canvasRef.current?.parentElement) return;
      const parent = canvasRef.current.parentElement;

      const canvas = new fabric.Canvas(canvasRef.current, {
        isDrawingMode,
        selection: false,
      });
      fitRef.current = () => {
        setZoom(fitDrawing(canvas, parent.getBoundingClientRect()));
        canvas.renderAll();
      };
      fitRef.current();
      const pencil = new fabric.PencilBrush(canvas);
      canvas.freeDrawingBrush = pencil;
      pencilRef.current = pencil;

      const resizeObserver = new ResizeObserver(() => fitRef.current());
      resizeObserver.observe(parent);

      canvas.on('path:created', (e) => {
        if (!e.path) return;
        // A stroke is part of the picture, never picked up as an object; the
        // eraser rubs out strokes only.
        e.path.set({ selectable: false, evented: false });
        e.path.set('erasable', true);
        historyRef.current.push({ kind: 'drawn', stroke: e.path });
      });

      // The eraser rubs out what it passes over, pixel by pixel: each stroke
      // it touched keeps the rubbed-out part as a mark of its clip, which
      // undo takes off again.
      const eraser = new EraserBrush(canvas);
      eraser.on('end', async (event) => {
        event.preventDefault();
        const marks = await eraser.commit(event.detail);
        const rubbed = [...marks].map(([stroke, mark]) => ({ stroke, mark }));
        if (rubbed.length) historyRef.current.push({ kind: 'erased', rubbed });
      });
      eraserRef.current = eraser;

      fabricRef.current = canvas;

      // What was drawn before comes back under anything drawn meanwhile.
      let gone = false;
      if (initialStrokes?.length) {
        readyRef.current = fabric.util
          .enlivenObjects<fabric.FabricObject>(initialStrokes)
          .then((strokes) => {
            if (gone) return;
            canvas.insertAt(0, ...strokes);
            openedRef.current = strokes.map((stroke) => ({
              kind: 'drawn',
              stroke,
            }));
            historyRef.current = [...openedRef.current, ...historyRef.current];
            // At once: a picture may be taken as soon as this is done.
            canvas.renderAll();
          })
          .catch((err) =>
            logger.error('The earlier drawing could not be read', err),
          );
      }

      return () => {
        gone = true;
        resizeObserver.disconnect();
        eraser.dispose();
        canvas.dispose();
        fabricRef.current = null;
        fitRef.current = () => {};
      };
    }, []);

    useEffect(() => {
      if (fabricRef.current) fabricRef.current.isDrawingMode = isDrawingMode;
    }, [isDrawingMode]);

    useEffect(() => {
      const canvas = fabricRef.current;
      const pencil = pencilRef.current;
      const eraser = eraserRef.current;
      if (!canvas || !pencil || !eraser) return;
      if (brush === 'eraser') {
        eraser.width = brushWidth / zoom;
        canvas.freeDrawingBrush = eraser;
        return;
      }
      const style = brushStyle(brush, brushColor, brushWidth);
      pencil.color = style.color;
      pencil.width = style.width / zoom;
      pencil.strokeLineCap = style.strokeLineCap;
      pencil.shadow = style.glow
        ? new fabric.Shadow({
            color: style.glow.color,
            blur: style.glow.blur / zoom,
            offsetX: 0,
            offsetY: 0,
          })
        : null;
      canvas.freeDrawingBrush = pencil;
    }, [brush, brushColor, brushWidth, zoom]);

    useImperativeHandle(ref, () => ({
      clear: () => {
        if (fabricRef.current) {
          fabricRef.current.clear();
          historyRef.current = [];
        }
      },
      hasStrokes: () => (fabricRef.current?.getObjects().length ?? 0) > 0,
      isChanged: () =>
        historyRef.current.length !== openedRef.current.length ||
        historyRef.current.some((step, i) => step !== openedRef.current[i]),
      strokes: () =>
        (fabricRef.current?.getObjects() ?? []).map((stroke) =>
          stroke.toObject(STROKE_EXTRAS),
        ),
      ready: async () => {
        await readyRef.current;
        fitRef.current();
      },
      undo: () => {
        const canvas = fabricRef.current;
        const step = historyRef.current.pop();
        if (!canvas || !step) return;
        if (step.kind === 'drawn') canvas.remove(step.stroke);
        else {
          // Each mark off the clip of its stroke: the rubbed-out part is back.
          for (const { stroke, mark } of step.rubbed) {
            const clip = stroke.clipPath;
            if (!(clip instanceof ClippingGroup)) continue;
            clip.remove(mark);
            if (clip.size() === 0) stroke.clipPath = undefined;
            else clip.set('dirty', true);
            stroke.set('dirty', true);
          }
        }
        canvas.requestRenderAll();
      },
    }));

    return (
      <div
        className={`absolute inset-0 z-50 ${isDrawingMode ? 'pointer-events-auto' : 'pointer-events-none'}`}
        data-testid="story-drawing"
        data-brush={brush}
      >
        <canvas ref={canvasRef} />
      </div>
    );
  },
);

StoryCanvas.displayName = 'StoryCanvas';
