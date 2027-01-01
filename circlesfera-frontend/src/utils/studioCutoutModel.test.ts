import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CUTOUT_PIXELS } from './studioCutout';

const { create, run, env } = vi.hoisted(() => ({
  create: vi.fn(),
  run: vi.fn(),
  env: { wasm: {} as Record<string, unknown> },
}));
vi.mock('onnxruntime-web/wasm', () => ({
  env,
  InferenceSession: { create },
  Tensor: class {
    readonly dims: number[];
    constructor(_type: string, _data: Float32Array, dims: number[]) {
      this.dims = dims;
    }
  },
}));
vi.mock('onnxruntime-web/ort-wasm-simd-threaded.wasm?url', () => ({
  default: '/assets/ort.wasm',
}));

const picture = new Uint8ClampedArray(CUTOUT_PIXELS * 4).fill(255);

describe('the model that finds people', () => {
  let model: typeof import('./studioCutoutModel');
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    run.mockResolvedValue({
      alphas: { data: new Float32Array(CUTOUT_PIXELS).fill(1) },
    });
    create.mockResolvedValue({
      inputNames: ['pixel_values'],
      outputNames: ['alphas'],
      run,
    });
    model = await import('./studioCutoutModel');
  });
  const state = () => model.useCutoutModel.getState().state;

  it('comes once, when first needed, from this site', async () => {
    expect(state()).toBe('idle');
    const both = Promise.all([
      model.personMask(picture),
      model.personMask(picture),
    ]);
    const [mask] = await both;
    expect(mask).toEqual(new Uint8Array(CUTOUT_PIXELS).fill(255));
    expect(state()).toBe('ready');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatch(/person-mask\.onnx/);
    expect(env.wasm).toEqual({
      wasmPaths: { wasm: '/assets/ort.wasm' },
      numThreads: 1,
    });
    expect(run.mock.calls[0][0].pixel_values.dims).toEqual([1, 3, 256, 256]);
  });

  it('looks at one picture at a time', async () => {
    let finish: (v: unknown) => void = () => undefined;
    run.mockReturnValueOnce(
      new Promise((ok) => {
        finish = ok;
      }),
    );
    const first = model.personMask(picture);
    const second = model.personMask(picture);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    finish({ alphas: { data: new Float32Array(CUTOUT_PIXELS) } });
    expect((await first)[0]).toBe(0);
    expect((await second)[0]).toBe(255);
  });

  it('says it could not come, and can be asked again', async () => {
    create.mockRejectedValueOnce(new Error('offline'));
    await expect(model.personMask(picture)).rejects.toThrow('offline');
    expect(state()).toBe('failed');
    await model.loadCutoutModel();
    expect(state()).toBe('ready');
    expect((await model.personMask(picture))[0]).toBe(255);
  });
});
