import type { Backend, WorkerIn, WorkerOut } from './kokoro.worker';

/**
 * Kokoro voices (82M-parameter neural TTS, run locally in a worker), played through a VHF radio effect.
 * Loads on demand; until it is ready the caller keeps using the browser's own voices.
 */

/** Kokoro voices that hold up on radio calls (grade C and better), more male than female like real flight decks. */
export const PILOT_VOICES = ['am_michael', 'bm_george', 'am_fenrir', 'bf_emma', 'am_puck', 'bm_fable', 'af_heart', 'bm_lewis', 'af_bella', 'af_nicole'];

export type NeuralState = { kind: 'off' } | { kind: 'loading'; fraction: number } | { kind: 'ready'; backend: Backend } | { kind: 'error'; message: string };

/** Transmissions waiting longer than this are dropped instead of being read out late. */
const MAX_LAG_S = 8;

export class NeuralVoices {
  state: NeuralState = { kind: 'off' };
  onState: (s: NeuralState) => void = () => {};
  private worker: Worker | null = null;
  private ctx: AudioContext | null = null;
  private nextId = 1;
  private pending = new Map<number, { at: number; started: boolean; fallback: () => void }>();
  /** End of the audio scheduled so far (AudioContext time). */
  private playingUntil = 0;
  private sources = new Set<AudioBufferSourceNode>();

  get ready() {
    return this.state.kind === 'ready';
  }

  /** Starts the download (from the browser cache after the first time). Safe to call repeatedly. */
  load() {
    if (this.worker) return;
    this.set({ kind: 'loading', fraction: 0 });
    this.worker = new Worker(new URL('./kokoro.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<WorkerOut>) => this.message(e.data);
    this.worker.onerror = (e) => {
      e.preventDefault();
      this.set({ kind: 'error', message: e.message || `voice worker failed${e.filename ? ` (${e.filename}:${e.lineno})` : ''}` });
    };
    this.post({ type: 'load' });
  }

  /** Must run inside a user gesture once (browsers start audio suspended). */
  unlock() {
    this.ctx ??= new AudioContext();
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /** Synthesise and play; `fallback` speaks it another way if synthesis fails. */
  speak(text: string, voice: string, speed: number, fallback: () => void) {
    if (!this.ready || !this.worker) return fallback();
    const id = this.nextId++;
    this.pending.set(id, { at: performance.now(), started: false, fallback });
    this.post({ type: 'speak', id, text, voice, speed });
  }

  stop() {
    for (const s of this.sources) s.stop();
    this.sources.clear();
    this.playingUntil = 0;
    // Results still on their way are discarded when they arrive.
    for (const p of this.pending.values()) p.at = -Infinity;
  }

  private post(m: WorkerIn) {
    this.worker!.postMessage(m);
  }

  private set(s: NeuralState) {
    this.state = s;
    this.onState(s);
  }

  private message(m: WorkerOut) {
    if (m.type === 'progress') this.set({ kind: 'loading', fraction: m.total ? m.loaded / m.total : 0 });
    else if (m.type === 'ready') this.set({ kind: 'ready', backend: m.backend });
    else if (m.type === 'error') this.set({ kind: 'error', message: m.message });
    else {
      const p = this.pending.get(m.id);
      if (!p) return;
      if (m.type === 'failed') {
        this.pending.delete(m.id);
        // A call that broke off after it started is not repeated by the other voice.
        if (!p.started && p.at !== -Infinity) p.fallback();
        return;
      }
      if (m.last) this.pending.delete(m.id);
      // Too late to start (radio moved on, or stopped): drop the whole call.
      if (!p.started && performance.now() - p.at > MAX_LAG_S * 1000) p.at = -Infinity;
      if (p.at === -Infinity) return;
      this.play(m.samples, m.rate, !p.started, m.last);
      p.started = true;
    }
  }

  /** VHF radio sound: 300–3000 Hz band, light clipping, a squelch burst before and after the call. Phrases of one call play back to back. */
  private play(samples: Float32Array, rate: number, first: boolean, last: boolean) {
    this.unlock();
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, samples.length, rate);
    buf.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);

    const out = ctx.createGain();
    out.gain.value = 0.9;
    out.connect(ctx.destination);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 320;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2900;
    const clip = ctx.createWaveShaper();
    clip.curve = softClip(2.2);
    clip.connect(hp).connect(lp).connect(out);

    const squelch = 0.09;
    let at: number;
    if (first) {
      const start = Math.max(ctx.currentTime + 0.05, this.playingUntil + 0.25);
      this.noise(start, squelch, 0.05, lp);
      at = start + squelch;
    } else at = Math.max(ctx.currentTime + 0.02, this.playingUntil);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(clip);
    src.start(at);
    const end = at + buf.duration;
    if (last) {
      this.noise(end, squelch * 1.6, 0.07, lp);
      this.playingUntil = end + squelch * 1.6;
    } else this.playingUntil = end + 0.06;
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
  }

  private noise(at: number, dur: number, level: number, into: AudioNode) {
    const ctx = this.ctx!;
    const n = Math.ceil(dur * ctx.sampleRate);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * level * (1 - i / n);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(into);
    src.start(at);
  }
}

function softClip(k: number): Float32Array<ArrayBuffer> {
  const c = new Float32Array(1024);
  for (let i = 0; i < c.length; i++) {
    const x = (i / (c.length - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return c;
}
