import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import type { MediaClip, StudioProject, TextClip } from '../types/studio';
import {
  duckFilter,
  ducksUnderVoice,
  fadeFilters,
  voiceSpans,
} from './studioAudio';
import { vignetteMaskPng } from './studioCanvasFx';
import { cutoutFilter } from './studioCutout';
import { writeCutoutMasks } from './studioCutoutExport';
import { effectAmounts, effectClipsOf, effectFilter } from './studioEffects';
import {
  audioClipsOnTracks,
  cssColorToFfmpeg,
  cssFilterToFfmpeg,
  escapeDrawText,
  type FfmpegEncodePreset,
  isConstrainedDevice,
  resolutionForAspect,
  resolutionWithShortSide,
  resolveStudioFontFile,
  StudioExportError,
  scaleResolutionForExport,
  textClipsOnTracks,
  visualClipsOnVideoTracks,
} from './studioExportHelpers';
import {
  type Animated,
  animatedOpacity,
  animatedRotation,
  animatedScale,
  colorAfter,
  colorBefore,
  commandScript,
  filterAt,
  placeExpr,
} from './studioKeyframeExport';
import {
  baseValue,
  isAnimated,
  keyframeExpr,
  rangeOf,
} from './studioKeyframes';
import { chromaFilter, shapeFilter } from './studioOverlay';
import { projectContentEnd } from './studioProject';
import { proTransitionSides } from './studioProTransitions';
import { mainClips, mainTrackOf } from './studioTimeline';
import { transitionOf, withCutFades, XFADE_OF } from './studioTransitions';

const round2 = (n: number) => Math.round(n * 100) / 100;

// Same-origin core copied by vite plugin into public/ffmpeg
const FFMPEG_BASE = '/ffmpeg';

// How much of the progress taking backgrounds out counts for.
const CUTOUTS_SHARE = 50;

type PreparedVisual = {
  clip: MediaClip;
  inputIndex: number;
  isImage: boolean;
};

export type ExportStudioOptions = {
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
  preset?: FfmpegEncodePreset;
  // Force long-edge cap (default: 720 on constrained devices).
  maxLongEdge?: number;
  // A size chosen by its short side (Edits Studio Pro), which can be larger
  // than the format's own; it takes the place of the cap.
  shortSide?: number;
  // A frame rate other than the project's (Edits Studio Pro: 60).
  fps?: number;
};

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new StudioExportError('studio.export_errors.cancelled');
  }
}

/** Reject when `signal` aborts even if `promise` never settles (hung wasm fetch). */
function awaitUnlessAborted<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new StudioExportError('studio.export_errors.cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        // Stopping the encoder fails what it was doing.
        if (signal.aborted) onAbort();
        else reject(err);
      },
    );
  });
}

// Export a Studio project to MP4 honouring timeline placement, images,
// Mute/volume, basic transforms/filters, and text overlays.
export async function exportStudioProject(
  project: StudioProject,
  onProgressOrOptions?: ((progress: number) => void) | ExportStudioOptions,
): Promise<File> {
  const options: ExportStudioOptions =
    typeof onProgressOrOptions === 'function'
      ? { onProgress: onProgressOrOptions }
      : onProgressOrOptions || {};
  const {
    onProgress,
    signal,
    preset = 'ultrafast',
    maxLongEdge,
    shortSide,
    fps: fpsChosen,
  } = options;

  const visualClips = visualClipsOnVideoTracks(project);
  if (visualClips.length === 0) {
    throw new StudioExportError('studio.export_errors.no_clips');
  }

  throwIfAborted(signal);

  const ffmpeg = new FFmpeg();
  const onAbort = () => {
    try {
      ffmpeg.terminate();
    } catch {
      // Ignore
    }
  };
  if (signal) {
    if (signal.aborted) {
      throw new StudioExportError('studio.export_errors.cancelled');
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  // Taking backgrounds out comes before the video is made, and counts for
  // its part of the progress.
  const cutouts = visualClips.filter((c) => c.cutout).length;
  const before = cutouts > 0 ? CUTOUTS_SHARE : 0;
  let making = false;
  let told = 0;
  const tell = (done: number) => {
    // It never goes back.
    told = Math.max(told, Math.min(100, done));
    onProgress?.(told);
  };
  if (onProgress) {
    ffmpeg.on('progress', ({ progress }) => {
      if (!making) return;
      tell(before + Math.max(0, progress) * (100 - before));
    });
  }

  try {
    try {
      const coreURL = await awaitUnlessAborted(
        toBlobURL(`${FFMPEG_BASE}/ffmpeg-core.js`, 'text/javascript'),
        signal,
      );
      const wasmURL = await awaitUnlessAborted(
        toBlobURL(`${FFMPEG_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
        signal,
      );
      throwIfAborted(signal);
      await awaitUnlessAborted(ffmpeg.load({ coreURL, wasmURL }), signal);
    } catch (err) {
      if (err instanceof StudioExportError) throw err;
      if (signal?.aborted) {
        throw new StudioExportError('studio.export_errors.cancelled');
      }
      throw new StudioExportError('studio.export_errors.load_failed');
    }

    const fontFaces = [
      resolveStudioFontFile('Roboto', false),
      resolveStudioFontFile('Roboto', true),
    ];
    for (const face of fontFaces) {
      try {
        await ffmpeg.writeFile(
          face.ffmpegFileName,
          await fetchFile(face.publicPath),
        );
      } catch {
        // Drawtext may still work without custom font on some builds
      }
    }

    throwIfAborted(signal);

    const constrained = isConstrainedDevice();
    const edgeCap =
      maxLongEdge ??
      (constrained
        ? 720
        : Math.max(project.resolution.width, project.resolution.height));
    const scaled = shortSide
      ? resolutionWithShortSide(project.aspectRatio, shortSide)
      : scaleResolutionForExport(
          project.resolution.width,
          project.resolution.height,
          edgeCap,
        );
    const w = scaled.width;
    const h = scaled.height;
    // The editor draws at the full size of its format; sizes and moves set
    // there shrink with the export.
    const k = w / resolutionForAspect(project.aspectRatio).width;
    // The video ends with its last clip. The length kept by the project is
    // the one of its timeline, which is never shorter than a few seconds.
    const contentEnd = projectContentEnd(project, { visibleOnly: true });
    const duration = Math.max(
      contentEnd > 0 ? contentEnd : project.duration,
      1,
    );
    const fps = fpsChosen || project.fps || 30;

    const cliInputs: string[] = [];
    const prepared: PreparedVisual[] = [];
    let inputIndex = 0;

    for (const clip of visualClips) {
      throwIfAborted(signal);
      const isImage = clip.type === 'image';
      const fileName = `in_${inputIndex}.${isImage ? 'img' : 'mp4'}`;
      const fileData = clip.file
        ? await fetchFile(clip.file)
        : await fetchFile(clip.fileUrl);
      await ffmpeg.writeFile(fileName, fileData);
      if (isImage) {
        cliInputs.push(
          '-loop',
          '1',
          '-t',
          String(Math.max(clip.duration, 0.1)),
          '-i',
          fileName,
        );
      } else {
        cliInputs.push('-i', fileName);
      }
      prepared.push({ clip, inputIndex, isImage });
      inputIndex++;
    }

    // The masks of the clips whose background is taken out.
    const cutoutInputs = new Map<string, number>();
    for (const { clip, inputIndex: idx, isImage } of [...prepared]) {
      if (!clip.cutout) continue;
      const done = cutoutInputs.size;
      cliInputs.push(
        ...(await awaitUnlessAborted(
          writeCutoutMasks(
            ffmpeg,
            clip,
            {
              input: `in_${idx}.${isImage ? 'img' : 'mp4'}`,
              masks: `cutout_${idx}`,
            },
            fps,
            (share) => {
              throwIfAborted(signal);
              tell(((done + share) / cutouts) * before);
            },
          ),
          signal,
        )),
      );
      cutoutInputs.set(clip.id, inputIndex);
      inputIndex++;
    }

    const audioTrackClips = audioClipsOnTracks(project);
    const audioInputIndexes: { clip: MediaClip; inputIndex: number }[] = [];
    for (const clip of audioTrackClips) {
      throwIfAborted(signal);
      const fileName = `in_a_${inputIndex}.bin`;
      const fileData = clip.file
        ? await fetchFile(clip.file)
        : await fetchFile(clip.fileUrl);
      await ffmpeg.writeFile(fileName, fileData);
      cliInputs.push('-i', fileName);
      audioInputIndexes.push({ clip, inputIndex });
      inputIndex++;
    }

    // A vignette is laid over the picture as a mask drawn the way the
    // preview draws it.
    const effects = effectClipsOf(project);
    const maskInputs = new Map<string, number>();
    for (const fx of effects) {
      if (fx.effect !== 'vignette') continue;
      throwIfAborted(signal);
      const { dark } = effectAmounts('vignette', fx.intensity, w) as {
        dark: number;
      };
      const fileName = `fx_mask_${inputIndex}.png`;
      await ffmpeg.writeFile(fileName, await vignetteMaskPng(w, h, dark));
      cliInputs.push('-loop', '1', '-t', String(duration), '-i', fileName);
      maskInputs.set(fx.id, inputIndex);
      inputIndex++;
    }

    // The clips of the main track join one after another, through their
    // transitions, when any of them has one.
    const main = mainTrackOf(project);
    const ordered = main && !main.hidden ? mainClips(project) : [];
    const joined = ordered.some(
      (c, i) => i < ordered.length - 1 && transitionOf(c),
    );
    const mainIds = new Set(joined ? ordered.map((c) => c.id) : []);

    // The frame-by-frame values of animated clips, written before each run.
    const scripts = new Map<string, string>();
    const buildFilter = (includeVideoAudio: boolean): string => {
      const parts: string[] = [];
      parts.push(`color=c=black:s=${w}x${h}:d=${duration}:r=${fps}[basev]`);
      parts.push(
        `anullsrc=r=44100:cl=stereo,atrim=0:${duration},asetpts=PTS-STARTPTS[basea]`,
      );

      let currentVideo = joined ? 'mainv' : 'basev';
      const mixLabels = ['[basea]'];
      let mixCount = 0;
      // Under a voice, the rest of the sound drops, unless the project
      // turns that off; voices themselves never drop.
      const duck = ducksUnderVoice(project)
        ? duckFilter(voiceSpans(project))
        : null;
      const voiceClipIds = new Set(
        project.tracks
          .filter((t) => t.type === 'voice')
          .flatMap((t) => t.clips.map((c) => c.id)),
      );

      for (const { clip, inputIndex: idx, isImage } of prepared) {
        const speed = clip.speed ?? 1;
        const opacity = clip.opacity ?? 1;
        const scale = clip.transform?.scale ?? 1;
        const rot = clip.transform?.rotation ?? 0;
        const cssFx = cssFilterToFfmpeg(clip.filter || '');
        const sized = isAnimated(clip, 'scale');
        // Where it is placed: the overlay's time is the timeline's, except
        // for clips joined through transitions, which start at 0.
        const placeTime = mainIds.has(clip.id) ? 't' : `(t-${clip.startAt})`;
        const tx = placeExpr(clip, 'x', placeTime, k);
        const ty = placeExpr(clip, 'y', placeTime, k);

        const vChain: string[] = [];
        if (isImage) {
          vChain.push(
            `fps=${fps}`,
            `trim=duration=${clip.duration}`,
            'setpts=PTS-STARTPTS',
          );
        } else {
          vChain.push(
            `trim=start=${clip.mediaStart}:duration=${clip.duration * speed}`,
            'setpts=PTS-STARTPTS',
          );
          if (speed !== 1) vChain.push(`setpts=${1 / speed}*PTS`);
        }
        // A size that changes is grown later, from the fitted picture.
        const fixed = sized ? 1 : scale;
        vChain.push(
          `scale=${Math.round(w * fixed)}:${Math.round(h * fixed)}:force_original_aspect_ratio=decrease`,
        );
        if (clip.flipX) vChain.push('hflip');
        if (clip.flipY) vChain.push('vflip');
        // The order the preview draws in: the adjustments its CSS filter
        // makes, the colour filter, then lift, warmth and sharpening, each
        // following its keyframes.
        const animated: Animated[] = [
          colorBefore(clip, w, `c${idx}`),
          filterAt(clip, cssFx, `f${idx}`),
          colorAfter(clip, `c${idx}`),
        ];
        for (const part of animated) {
          if (part.filter) vChain.push(part.filter);
        }
        // A green screen takes its colour out after the colour changes, as
        // the preview does; a shape cuts the clip before it is turned.
        if (clip.chroma) vChain.push(chromaFilter(clip.chroma));
        const masks = cutoutInputs.get(clip.id);
        if (masks !== undefined) {
          vChain.push(cutoutFilter(clip, masks, `k${idx}`, fps));
        }
        if (clip.shape && clip.shape !== 'none') {
          vChain.push(shapeFilter(clip.shape, `s${idx}`));
        }
        if (sized) vChain.push(animatedScale(clip, w, h));
        if (isAnimated(clip, 'rotation')) vChain.push(animatedRotation(clip));
        else if (rot !== 0) {
          vChain.push(`rotate=${rot}*PI/180:c=none:ow=rotw(iw):oh=roth(ih)`);
        }
        if (isAnimated(clip, 'opacity')) {
          const fade = animatedOpacity(clip, `o${idx}`);
          animated.push(fade);
          vChain.push(fade.filter);
        } else if (opacity < 1) {
          vChain.push('format=rgba', `colorchannelmixer=aa=${opacity}`);
        }
        // Values that change are sent to their filters frame by frame, in
        // the clip's own time: the script goes in right after its trim.
        const script = commandScript(
          animated.flatMap((a) => a.commands),
          clip.duration,
          fps,
        );
        if (script) {
          const file = `cmd_${idx}.txt`;
          scripts.set(file, script);
          const at = vChain.findIndex((f) => f.startsWith('scale='));
          vChain.splice(at, 0, `sendcmd=f=${file}`);
        }
        vChain.push(`fps=${fps}`);
        // The clip's first frame belongs where it starts on the timeline:
        // the overlay matches frames by time. Clips joined through
        // transitions are placed by the join instead.
        if (!mainIds.has(clip.id) && clip.startAt > 0) {
          vChain.push(`setpts=PTS+${clip.startAt}/TB`);
        }

        const seg = `seg${idx}`;
        parts.push(`[${idx}:v]${vChain.join(',')}[${seg}]`);
        if (mainIds.has(clip.id)) {
          // Laid on black the size of the video, as long as the clip, to be
          // joined to the others.
          parts.push(
            `color=c=black:s=${w}x${h}:r=${fps}:d=${clip.duration}[bg${idx}]`,
            `[bg${idx}][${seg}]overlay=x='(W-w)/2+${tx}':y='(H-h)/2+${ty}',format=yuv420p,setsar=1,fps=${fps},settb=AVTB[m${idx}]`,
          );
        } else {
          const next = `ov${idx}`;
          const enable = `between(t\\,${clip.startAt}\\,${clip.startAt + clip.duration})`;
          const at = `x='(W-w)/2+${tx}':y='(H-h)/2+${ty}'`;
          if (clip.blend && clip.blend !== 'normal') {
            // Mixed with what is under it: the clip laid on a clear frame
            // the size of the video, mixed in RGB, then laid back with its
            // own see-through parts.
            parts.push(
              `[${currentVideo}]split[b${idx}a][b${idx}b]`,
              `color=c=black@0:s=${w}x${h}:r=${fps}:d=${duration},format=rgba[b${idx}t]`,
              `[b${idx}t][${seg}]overlay=${at}:format=auto,split[b${idx}c][b${idx}d]`,
              `[b${idx}d]alphaextract[b${idx}e]`,
              `[b${idx}b]format=gbrp[b${idx}f]`,
              `[b${idx}c]format=gbrp[b${idx}g]`,
              `[b${idx}f][b${idx}g]blend=all_mode=${clip.blend},format=rgba[b${idx}h]`,
              `[b${idx}h][b${idx}e]alphamerge[b${idx}i]`,
              `[b${idx}a][b${idx}i]overlay=format=auto:enable='${enable}'[${next}]`,
            );
          } else {
            parts.push(
              `[${currentVideo}][${seg}]overlay=${at}:enable='${enable}'[${next}]`,
            );
          }
          currentVideo = next;
        }

        if (
          includeVideoAudio &&
          !isImage &&
          !clip.muted &&
          (clip.volume ?? 1) > 0
        ) {
          const aLabel = `va${mixCount++}`;
          parts.push(
            `[${idx}:a]${buildAudioChain(withCutFades(ordered, clip), duck)}[${aLabel}]`,
          );
          mixLabels.push(`[${aLabel}]`);
        }
      }

      for (const { clip, inputIndex: idx } of audioInputIndexes) {
        const aLabel = `aa${mixCount++}`;
        const isVoice = voiceClipIds.has(clip.id);
        parts.push(
          `[${idx}:a]${buildAudioChain(clip, isVoice ? null : duck)}[${aLabel}]`,
        );
        mixLabels.push(`[${aLabel}]`);
      }

      if (joined) {
        const byId = new Map(prepared.map((p) => [p.clip.id, p.inputIndex]));
        // A clip beside a Pro transition moves at its start or its end
        // first; the join then cuts halfway through.
        const joinLabel = new Map<string, string>();
        ordered.forEach((clip, i) => {
          const label = `m${byId.get(clip.id)}`;
          const sides = proTransitionSides(
            label,
            clip.duration,
            fps,
            i > 0 ? transitionOf(ordered[i - 1]) : undefined,
            i < ordered.length - 1 ? transitionOf(clip) : undefined,
          );
          if (sides) parts.push(...sides.filters);
          joinLabel.set(clip.id, sides?.label ?? label);
        });
        let chain = joinLabel.get(ordered[0].id);
        ordered.slice(1).forEach((clip, i) => {
          const before = transitionOf(ordered[i]);
          const next = `j${i}`;
          const into = `[${chain}][${joinLabel.get(clip.id)}]`;
          parts.push(
            before
              ? `${into}xfade=transition=${XFADE_OF[before.kind]}:duration=${before.duration}:offset=${clip.startAt}[${next}]`
              : `${into}concat=n=2:v=1:a=0[${next}]`,
          );
          chain = next;
        });
        // The joined clips go under the layers, from the start.
        parts.push(`[basev][${chain}]overlay=eof_action=pass[mainv]`);
      }

      // Effects change the picture for their stretch; the texts drawn after
      // them are never changed.
      effects.forEach((fx, i) => {
        const start = fx.startAt;
        const end = fx.startAt + fx.duration;
        const mask = maskInputs.get(fx.id);
        const next = `fx${i}`;
        parts.push(
          `[${currentVideo}]split[fx${i}a][fx${i}b]`,
          `[fx${i}b]trim=start=${start}:end=${end},setpts=PTS-STARTPTS,${effectFilter(fx, w, h, `e${i}`, mask === undefined ? undefined : `${mask}:v`, fps)},format=yuv420p,setpts=PTS+${start}/TB[fx${i}c]`,
          `[fx${i}a][fx${i}c]overlay=eof_action=pass:enable='between(t\\,${start}\\,${end})'[${next}]`,
        );
        currentVideo = next;
      });

      let videoOut = currentVideo;
      textClipsOnTracks(project).forEach((tClip, i) => {
        const prev = videoOut;
        videoOut = `txt${i}`;
        parts.push(
          buildDrawTextFilter(prev, videoOut, tClip, w, k, {
            w,
            h,
            fps,
            duration,
          }),
        );
      });

      if (mixLabels.length === 1) {
        parts.push('[basea]anull[outa]');
      } else {
        parts.push(
          `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=longest:dropout_transition=0[outa]`,
        );
      }

      parts.push(`[${videoOut}]null[outv]`);
      return parts.join(';');
    };

    const outputFileName = 'output.mp4';
    const run = async (filter: string) => {
      throwIfAborted(signal);
      making = true;
      for (const [file, script] of scripts) {
        await ffmpeg.writeFile(file, new TextEncoder().encode(script));
      }
      await ffmpeg.exec([
        ...cliInputs,
        '-filter_complex',
        filter,
        '-map',
        '[outv]',
        '-map',
        '[outa]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        preset,
        '-c:a',
        'aac',
        '-t',
        String(duration),
        outputFileName,
      ]);
    };

    try {
      try {
        await run(buildFilter(true));
      } catch (err) {
        if (signal?.aborted || err instanceof StudioExportError) throw err;
        await run(buildFilter(false));
      }
    } catch (err) {
      if (err instanceof StudioExportError) throw err;
      if (signal?.aborted) {
        throw new StudioExportError('studio.export_errors.cancelled');
      }
      throw new StudioExportError('studio.export_errors.encode_failed');
    }

    throwIfAborted(signal);
    const fileData = await ffmpeg.readFile(outputFileName);
    const blob = new Blob([fileData as BlobPart], { type: 'video/mp4' });
    return new File([blob], 'exported_studio.mp4', { type: 'video/mp4' });
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * The sound of one clip, on the project's timeline: its stretch of the
 * file, its speed, volume and fades, moved to where it starts, and lowered
 * under the voices when it is not a voice itself.
 */
export function buildAudioChain(
  clip: MediaClip,
  duck: string | null = null,
): string {
  const speed = clip.speed ?? 1;
  const parts = [
    `atrim=start=${clip.mediaStart}:duration=${clip.duration * speed}`,
    'asetpts=PTS-STARTPTS',
  ];
  if (speed !== 1) {
    parts.push(`atempo=${Math.min(2, Math.max(0.5, speed))}`);
  }
  // Its volume follows its keyframes, in its own time, before it is moved
  // to where it starts.
  if (!clip.muted && isAnimated(clip, 'volume')) {
    parts.push(
      `volume='max(0\\,${keyframeExpr(clip, 'volume', 't')})':eval=frame`,
    );
  } else {
    const vol = clip.muted ? 0 : (clip.volume ?? 1);
    if (vol !== 1) parts.push(`volume=${vol}`);
  }
  parts.push(...fadeFilters(clip));
  const delayMs = Math.round(clip.startAt * 1000);
  parts.push(`adelay=${delayMs}|${delayMs}`);
  if (duck) parts.push(duck);
  return parts.join(',');
}

export function buildDrawTextFilter(
  prevNode: string,
  outNode: string,
  tClip: TextClip,
  canvasWidth: number,
  /** Export pixels per editor pixel. */
  k = 1,
  /** The video's size, frame rate and length, for a text that grows. */
  frame?: { w: number; h: number; fps: number; duration: number },
): string {
  // A text whose size changes is drawn at its largest on a clear layer,
  // which grows and shrinks frame by frame: drawtext cannot change its own
  // size as it plays.
  if (isAnimated(tClip, 'scale') && frame) {
    return growingText(prevNode, outNode, tClip, k, frame);
  }
  const textStr = escapeDrawText(tClip.content);
  const color = cssColorToFfmpeg(tClip.style.color || '#ffffff');
  const align = tClip.style.textAlign || 'center';
  const font = resolveStudioFontFile(tClip.style.fontFamily, true);
  // drawtext's time is the timeline's: keyframes count from the text's start.
  const time = `(t-${tClip.startAt})`;
  const tx = placeExpr(tClip, 'x', time, k);
  const ty = placeExpr(tClip, 'y', time, k);
  // Its size grows every part of it, as the preview draws it.
  const size = baseValue(tClip, 'scale');
  const fontSize = round2((tClip.style.fontSize || 32) * k * size);

  let xExpr = `(w-text_w)/2+${tx}`;
  if (align === 'left') xExpr = `${Math.round(canvasWidth / 2)}+${tx}`;
  if (align === 'right') xExpr = `(w-text_w)/2+${tx}`;

  const yExpr = `(h-text_h)/2+${ty}`;
  const enable = `between(t\\,${tClip.startAt}\\,${tClip.startAt + tClip.duration})`;

  const hasBox =
    tClip.style.backgroundColor &&
    tClip.style.backgroundColor !== 'transparent' &&
    tClip.style.backgroundColor !== 'rgba(0,0,0,0)';
  const box = hasBox
    ? `:box=1:boxcolor=${cssColorToFfmpeg(tClip.style.backgroundColor!)}:boxborderw=${round2((tClip.style.padding ?? 8) * k * size)}`
    : '';

  const stroke =
    tClip.style.strokeColor && tClip.style.strokeWidth
      ? `:borderw=${round2(tClip.style.strokeWidth * k * size)}:bordercolor=${cssColorToFfmpeg(tClip.style.strokeColor)}`
      : '';

  const shadow = tClip.style.shadowColor
    ? `:shadowx=${round2(2 * k)}:shadowy=${round2(2 * k)}:shadowcolor=${cssColorToFfmpeg(tClip.style.shadowColor)}`
    : '';

  const alpha = isAnimated(tClip, 'opacity')
    ? `:alpha='clip(${keyframeExpr(tClip, 'opacity', time)}\\,0\\,1)'`
    : (tClip.style.opacity ?? 1) < 1
      ? `:alpha=${tClip.style.opacity}`
      : '';

  return `[${prevNode}]drawtext=fontfile=${font.ffmpegFileName}:text='${textStr}':fontsize=${fontSize}:fontcolor=${color}:x='${xExpr}':y='${yExpr}'${box}${stroke}${shadow}${alpha}:enable='${enable}'[${outNode}]`;
}

/**
 * A text whose size follows keyframes: drawn at its largest, centred on a
 * clear layer the size of the video, grown frame by frame around its
 * centre, and laid where its keyframes place it.
 */
function growingText(
  prevNode: string,
  outNode: string,
  tClip: TextClip,
  k: number,
  frame: { w: number; h: number; fps: number; duration: number },
): string {
  const { w, h, fps, duration } = frame;
  const [, most] = rangeOf(tClip, 'scale');
  const at = (n: number) => round2(n * k * most);
  const style = tClip.style;
  const time = `(t-${tClip.startAt})`;
  const tag = `${outNode}g`;
  const hasBox =
    style.backgroundColor &&
    style.backgroundColor !== 'transparent' &&
    style.backgroundColor !== 'rgba(0,0,0,0)';
  const box = hasBox
    ? `:box=1:boxcolor=${cssColorToFfmpeg(style.backgroundColor!)}:boxborderw=${at(style.padding ?? 8)}`
    : '';
  const stroke =
    style.strokeColor && style.strokeWidth
      ? `:borderw=${at(style.strokeWidth)}:bordercolor=${cssColorToFfmpeg(style.strokeColor)}`
      : '';
  const shadow = style.shadowColor
    ? `:shadowx=${round2(2 * k)}:shadowy=${round2(2 * k)}:shadowcolor=${cssColorToFfmpeg(style.shadowColor)}`
    : '';
  const alpha = isAnimated(tClip, 'opacity')
    ? `:alpha='clip(${keyframeExpr(tClip, 'opacity', time)}\\,0\\,1)'`
    : (style.opacity ?? 1) < 1
      ? `:alpha=${style.opacity}`
      : '';
  const font = resolveStudioFontFile(style.fontFamily, true);
  const grow = `(${keyframeExpr(tClip, 'scale', time)})/${most}`;
  const enable = `between(t\\,${tClip.startAt}\\,${tClip.startAt + tClip.duration})`;
  return [
    `color=c=black@0:s=${w}x${h}:r=${fps}:d=${duration},format=rgba,drawtext=fontfile=${font.ffmpegFileName}:text='${escapeDrawText(tClip.content)}':fontsize=${at(style.fontSize || 32)}:fontcolor=${cssColorToFfmpeg(style.color || '#ffffff')}:x='(w-text_w)/2':y='(h-text_h)/2'${box}${stroke}${shadow}${alpha},scale=w='max(2\\,iw*${grow})':h='max(2\\,ih*${grow})':eval=frame,pad=w=${w}:h=${h}:x='(ow-iw)/2':y='(oh-ih)/2':color=black@0:eval=frame[${tag}]`,
    `[${prevNode}][${tag}]overlay=x='${placeExpr(tClip, 'x', time, k)}':y='${placeExpr(tClip, 'y', time, k)}':enable='${enable}'[${outNode}]`,
  ].join(';');
}
