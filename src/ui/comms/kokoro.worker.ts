/// <reference lib="webworker" />
/**
 * Kokoro-82M text-to-speech in a worker, so synthesis never stalls the radar.
 *
 * With WebGPU it runs the full-precision model on the GPU (about 330 MB, roughly 4× faster than real time); otherwise
 * the 8-bit model on the CPU (about 90 MB, a little slower than real time even with cross-origin isolation).
 * The fp16 model was tried and dropped: it is as fast on the GPU but audibly buzzy (energy moves out of the voice band).
 * The files come from Hugging Face once and are then served from the browser cache.
 */
import { env } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
import { phrases } from './phrases';

export type Backend = { device: 'wasm' | 'webgpu'; dtype: 'q8' | 'fp16' | 'fp32' };
export type WorkerIn = { type: 'load'; backend?: Backend; threads?: number } | { type: 'speak'; id: number; text: string; voice: string; speed: number };
export type WorkerOut =
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'ready'; backend: Backend }
  | { type: 'error'; message: string }
  /** One phrase of a transmission; `last` marks its final phrase. */
  | { type: 'audio'; id: number; index: number; last: boolean; samples: Float32Array; rate: number }
  | { type: 'failed'; id: number };

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const CPU: Backend = { device: 'wasm', dtype: 'q8' };
const GPU: Backend = { device: 'webgpu', dtype: 'fp32' };
const post = (m: WorkerOut, transfer: Transferable[] = []) => (self as DedicatedWorkerGlobalScope).postMessage(m, transfer);

// Report anything that escapes, so the page can fall back to browser voices and say why.
self.addEventListener('error', (e) => post({ type: 'error', message: e.message || 'voice worker error' }));
self.addEventListener('unhandledrejection', (e) => post({ type: 'error', message: String((e.reason as Error)?.message ?? e.reason) }));

let tts: KokoroTTS | null = null;
let loading: Promise<void> | null = null;
const files = new Map<string, { loaded: number; total: number }>();

async function pickBackend(): Promise<Backend> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
    if (await gpu?.requestAdapter()) return GPU;
  } catch {
    // No usable GPU: CPU it is.
  }
  return CPU;
}

function open(b: Backend) {
  return KokoroTTS.from_pretrained(MODEL, {
    ...b,
    progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status !== 'progress' || !p.file || !p.total) return;
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
      let loaded = 0;
      let total = 0;
      for (const f of files.values()) {
        loaded += f.loaded;
        total += f.total;
      }
      post({ type: 'progress', loaded, total });
    },
  });
}

function load(forced?: Backend) {
  loading ??= (async () => {
    let backend = forced ?? (await pickBackend());
    try {
      try {
        tts = await open(backend);
      } catch (e) {
        if (backend.device === 'wasm') throw e;
        // The GPU path can fail late (driver, memory): fall back to the CPU model.
        files.clear();
        backend = CPU;
        tts = await open(backend);
      }
      // The first run compiles shaders and kernels; do it now rather than on the first call.
      await synth('Roger', 'am_michael', 1.1);
      post({ type: 'ready', backend });
    } catch (e) {
      post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  })();
  return loading;
}

/**
 * One phrase. Reduced-precision runs can return NaNs for a particular text and speed;
 * a slightly different speed avoids it, so retry twice before giving up.
 */
async function synth(text: string, voice: string, speed: number): Promise<{ samples: Float32Array; rate: number } | null> {
  for (const ds of [0, 0.03, -0.03]) {
    const out = await tts!.generate(text, { voice: voice as keyof KokoroTTS['voices'], speed: speed + ds });
    const a = out.audio as Float32Array;
    if (a.every(Number.isFinite)) return { samples: trimSilence(a, out.sampling_rate), rate: out.sampling_rate };
  }
  return null;
}

// Synthesise one transmission at a time, in order.
let chain: Promise<void> = Promise.resolve();

self.onmessage = (e: MessageEvent<WorkerIn>) => {
  const m = e.data;
  if (m.type === 'load') {
    const wasm = env.backends.onnx.wasm!;
    // Four threads measured faster than seven on an 8-core Mac (more only adds overhead), and leave a core for the page.
    // WASM threads only work when the page is cross-origin isolated.
    wasm.numThreads = m.threads ?? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
    void load(m.backend);
    return;
  }
  chain = chain.then(async () => {
    if (!tts) return post({ type: 'failed', id: m.id });
    // Phrase by phrase, so playback can start after the first one instead of after the whole call.
    const parts = phrases(m.text);
    for (let i = 0; i < parts.length; i++) {
      try {
        // Voice names are checked against the model's list; an unknown one throws and the caller falls back.
        const r = await synth(parts[i], m.voice, m.speed);
        if (!r) return post({ type: 'failed', id: m.id });
        post({ type: 'audio', id: m.id, index: i, last: i === parts.length - 1, samples: r.samples, rate: r.rate }, [r.samples.buffer]);
      } catch {
        return post({ type: 'failed', id: m.id });
      }
    }
  });
};

/** Cuts leading and trailing silence (Kokoro pads each piece), keeping 30 ms so words are not clipped. */
function trimSilence(a: Float32Array, rate: number): Float32Array {
  const thr = 0.01;
  let s = 0;
  let e = a.length - 1;
  while (s < e && Math.abs(a[s]) < thr) s++;
  while (e > s && Math.abs(a[e]) < thr) e--;
  const pad = Math.round(rate * 0.03);
  return a.slice(Math.max(0, s - pad), Math.min(a.length, e + pad));
}
