import type { InferenceSession } from 'onnxruntime-web/wasm';
import { create } from 'zustand';
import modelUrl from '../assets/studio/person-mask.onnx?url';
import { CUTOUT_SIDE, cutoutMask, cutoutTensor } from './studioCutout';

/** Whether the model that finds people is here, for the panel to say it. */
export const useCutoutModel = create<{
  state: 'idle' | 'loading' | 'ready' | 'failed';
}>(() => ({ state: 'idle' }));

type Model = {
  run: (rgba: Uint8ClampedArray | Uint8Array) => Promise<Uint8Array>;
};
let model: Promise<Model> | null = null;

async function load(): Promise<Model> {
  const [ort, { default: wasmUrl }] = await Promise.all([
    import('onnxruntime-web/wasm'),
    import('onnxruntime-web/ort-wasm-simd-threaded.wasm?url'),
  ]);
  // From this site, on one thread: more need an isolated page.
  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  ort.env.wasm.numThreads = 1;
  const session: InferenceSession = await ort.InferenceSession.create(
    modelUrl,
    { executionProviders: ['wasm'] },
  );
  const [input] = session.inputNames;
  const [output] = session.outputNames;
  return {
    run: async (rgba) => {
      const answer = await session.run({
        [input]: new ort.Tensor('float32', cutoutTensor(rgba), [
          1,
          3,
          CUTOUT_SIDE,
          CUTOUT_SIDE,
        ]),
      });
      return cutoutMask(answer[output].data as Float32Array);
    },
  };
}

/** Brings the model, once. After a failure, the next call tries again. */
export function loadCutoutModel(): Promise<Model> {
  if (!model) {
    useCutoutModel.setState({ state: 'loading' });
    model = load().then(
      (ready) => {
        useCutoutModel.setState({ state: 'ready' });
        return ready;
      },
      (error) => {
        model = null;
        useCutoutModel.setState({ state: 'failed' });
        throw error;
      },
    );
  }
  return model;
}

// The model looks at one picture at a time.
let last: Promise<unknown> = Promise.resolve();

/**
 * How much of each pixel of a picture is a person, 0 to 255. The picture is
 * the model's square, in RGBA. All of it happens on this device.
 */
export function personMask(
  rgba: Uint8ClampedArray | Uint8Array,
): Promise<Uint8Array> {
  const mine = last.then(async () => (await loadCutoutModel()).run(rgba));
  last = mine.catch(() => undefined);
  return mine;
}
