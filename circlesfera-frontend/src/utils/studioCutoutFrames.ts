import type { MediaClip } from '../types/studio';
import { CUTOUT_PIXELS, CUTOUT_SIDE } from './studioCutout';
import { personMask, useCutoutModel } from './studioCutoutModel';

// The preview cuts pictures no larger than this on their longer side.
const MAX_SIDE = 1280;

type Source = HTMLVideoElement | HTMLImageElement;
/** A clip without its background, and the moment of it that it shows. */
export type Cutout = { moment: string; picture: HTMLCanvasElement };

const canvasOf = (width: number, height: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/** The moment of a source that is showing, or null while it has none. */
function momentOf(source: Source): string | null {
  if (source instanceof HTMLVideoElement) {
    return source.readyState >= 2 && !source.seeking && source.videoWidth
      ? `${source.src}@${source.currentTime}`
      : null;
  }
  return source.complete && source.naturalWidth ? source.src : null;
}

/**
 * The clips of the preview without their background. Finding the person
 * takes a moment, so what is drawn is always a whole picture with its own
 * mask: while a video plays, the last one that is ready.
 */
export class CutoutFrames {
  private readonly cuts = new Map<string, Cutout>();
  // The canvas each clip's next picture is made on, while the last one shows:
  // phones run out of them when every picture takes a new one.
  private readonly spares = new Map<string, HTMLCanvasElement>();
  private readonly busy = new Set<string>();
  private readonly small = canvasOf(CUTOUT_SIDE, CUTOUT_SIDE);

  /** The clip cut out, or null while there is no picture of it yet. */
  of(clip: MediaClip, source: Source | undefined): Cutout | null {
    const cut = this.cuts.get(clip.id);
    const moment = source ? momentOf(source) : null;
    if (
      source &&
      moment !== null &&
      moment !== cut?.moment &&
      !this.busy.has(clip.id) &&
      // Not asked again on every picture after it failed: the panel does.
      useCutoutModel.getState().state !== 'failed'
    ) {
      this.busy.add(clip.id);
      const spare = this.spares.get(clip.id) ?? canvasOf(1, 1);
      this.cut(source, spare)
        .then(() => {
          const shown = this.cuts.get(clip.id)?.picture;
          this.cuts.set(clip.id, { moment, picture: spare });
          if (shown) this.spares.set(clip.id, shown);
          else this.spares.delete(clip.id);
        })
        .catch(() => undefined)
        .finally(() => this.busy.delete(clip.id));
    }
    return cut ?? null;
  }

  /** Forgets the clips that are no longer cut out. */
  keep(ids: ReadonlySet<string>) {
    for (const id of this.cuts.keys()) {
      if (ids.has(id)) continue;
      this.cuts.delete(id);
      this.spares.delete(id);
    }
  }

  private async cut(source: Source, picture: HTMLCanvasElement) {
    const [width, height] =
      source instanceof HTMLVideoElement
        ? [source.videoWidth, source.videoHeight]
        : [source.naturalWidth, source.naturalHeight];
    const less = Math.min(1, MAX_SIDE / Math.max(width, height));
    // A new size also clears what the canvas had.
    picture.width = Math.max(1, Math.round(width * less));
    picture.height = Math.max(1, Math.round(height * less));
    const pctx = picture.getContext('2d');
    const sctx = this.small.getContext('2d', { willReadFrequently: true });
    if (!pctx || !sctx) throw new Error('No canvas');
    // Both at once: a video that plays is already at another picture when
    // the mask comes.
    pctx.drawImage(source, 0, 0, picture.width, picture.height);
    sctx.drawImage(source, 0, 0, CUTOUT_SIDE, CUTOUT_SIDE);
    const pixels = sctx.getImageData(0, 0, CUTOUT_SIDE, CUTOUT_SIDE);
    const mask = await personMask(pixels.data);
    for (let i = 0; i < CUTOUT_PIXELS; i++) pixels.data[i * 4 + 3] = mask[i];
    sctx.putImageData(pixels, 0, 0);
    pctx.globalCompositeOperation = 'destination-in';
    pctx.imageSmoothingQuality = 'high';
    pctx.drawImage(this.small, 0, 0, picture.width, picture.height);
  }
}
