import type { Model, KaldiRecognizer } from 'vosk-browser';
import type { RecognizerMessage } from 'vosk-browser/dist/interfaces';
import type { Listener } from './speech';

/**
 * Push-to-talk with Vosk running in the browser (WebAssembly, small English model, self-hosted).
 * Audio never leaves the device. Each transmission gets a recogniser restricted to the words the game
 * can understand right now (see vocabulary.ts), which is what makes callsigns and taxiways reliable.
 */

export type LocalState = { kind: 'off' } | { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string };

const MODEL_URL = '/models/vosk-model-small-en-us-0.15.tar.gz';
/** Audio kept from before Space goes down, so the first syllable is not lost. */
const PRE_ROLL_S = 0.3;
/** Audio still taken after Space comes up: people release while finishing the last word. */
const TAIL_MS = 350;
/** Samples per chunk posted from the audio thread (about 85 ms at 48 kHz). */
const CHUNK = 4096;
/** The microphone is released after this long without a transmission. */
const IDLE_MS = 120_000;

const WORKLET = `
class SquawkPcm extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${CHUNK}); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) { this.port.postMessage(this.buf, [this.buf.buffer]); this.buf = new Float32Array(${CHUNK}); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('squawk-pcm', SquawkPcm);
`;

interface Mic {
  ctx: AudioContext;
  stream: MediaStream;
}

export class LocalPushToTalk implements Listener {
  state: LocalState = { kind: 'off' };
  onState: (s: LocalState) => void = () => {};
  private model?: Model;
  private loading?: Promise<void>;
  private mic?: Promise<Mic>;
  private preRoll: Float32Array[] = [];
  /** Receives microphone chunks while a transmission is open. */
  private sink?: (chunk: Float32Array) => void;
  private current?: { cancel(): void; release(): void };
  private idle = 0;

  /** `words` gives the vocabulary for the next transmission. */
  constructor(private readonly words: () => string[]) {}

  get active() {
    return !!this.current;
  }
  cancel() {
    this.current?.cancel();
  }
  release() {
    this.current?.release();
  }

  get ready() {
    return this.state.kind === 'ready';
  }

  /** Starts loading the recogniser and its model (from IndexedDB after the first visit). Safe to call repeatedly. */
  load() {
    this.loading ??= (async () => {
      this.set({ kind: 'loading' });
      const Vosk = await import('vosk-browser');
      const model = new Vosk.Model(new URL(MODEL_URL, location.href).href, -1);
      await new Promise<void>((resolve, reject) => {
        model.on('load', (m) => (m.event === 'load' && m.result ? resolve() : reject(new Error('model did not load'))));
        model.on('error', (m) => reject(new Error(m.event === 'error' ? m.error : 'model failed')));
      });
      this.model = model;
      this.set({ kind: 'ready' });
    })().catch((e: unknown) => {
      this.loading = undefined;
      this.set({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    });
    return this.loading;
  }

  /** Opens the microphone once and keeps it open, so a transmission starts without delay. */
  private openMic(): Promise<Mic> {
    this.mic ??= (async () => {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const ctx = new AudioContext();
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(ctx, 'squawk-pcm');
      node.port.onmessage = (e: MessageEvent<Float32Array>) => {
        if (ctx.state !== 'closed') this.chunk(e.data, ctx.sampleRate);
      };
      // A silent path to the speakers keeps the node processing in every browser.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      ctx.createMediaStreamSource(stream).connect(node).connect(mute).connect(ctx.destination);
      return { ctx, stream };
    })();
    this.mic.catch(() => (this.mic = undefined));
    return this.mic;
  }

  private closeMic() {
    const mic = this.mic;
    this.mic = undefined;
    this.preRoll = [];
    void mic?.then(({ ctx, stream }) => {
      stream.getTracks().forEach((t) => t.stop());
      if (ctx.state !== 'closed') ctx.close().catch(() => {});
    });
  }

  private chunk(data: Float32Array, rate: number) {
    if (this.sink) return this.sink(data);
    this.preRoll.push(data);
    while (this.preRoll.length > 1 && (this.preRoll.length - 1) * CHUNK > PRE_ROLL_S * rate) this.preRoll.shift();
  }

  start(status: (s: string) => void, complete: (text: string, alternatives: string[]) => void, interim?: (text: string) => void) {
    if (this.active) return;
    if (this.state.kind === 'error') {
      status('Local speech recognition failed · ' + this.state.message + '. Choose browser recognition on the start page.');
      return;
    }
    if (!this.model) {
      void this.load();
      status('Local speech model is still loading. Try again in a moment.');
      return;
    }
    const model = this.model;
    window.clearTimeout(this.idle);
    let rec: KaldiRecognizer | undefined;
    let released = false,
      finished = false,
      sent = 0,
      answered = 0,
      timer = 0;
    const heard: string[] = [];
    let partial = '';
    const text = () => [...heard, partial].join(' ').replace(/\s+/g, ' ').trim();

    const end = (message?: string) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      this.sink = undefined;
      this.current = undefined;
      rec?.remove();
      this.idle = window.setTimeout(() => this.closeMic(), IDLE_MS);
      if (message !== undefined) status(message);
    };
    const send = (chunk: Float32Array, rate: number) => {
      sent++;
      rec!.acceptWaveformFloat(chunk, rate);
    };
    this.current = {
      cancel: () => end(''),
      release: () => {
        if (released) return;
        released = true;
        status('Transcribing…');
        timer = window.setTimeout(() => {
          this.sink = undefined;
          if (!rec) return end('No speech recognized. Try again.');
          rec.retrieveFinalResult();
          timer = window.setTimeout(() => end('Speech timed out. Try again.'), 8000);
        }, TAIL_MS);
      },
    };
    status('Listening… release Space to send');

    this.openMic().then(
      ({ ctx }) => {
        if (finished) return;
        void ctx.resume();
        rec = new model.KaldiRecognizer(ctx.sampleRate, JSON.stringify(this.words()));
        // The worker answers every chunk once, then the final result once.
        const reply = (m: RecognizerMessage) => {
          if (finished) return;
          if (m.event === 'error') return end('Speech recognition error · ' + m.error);
          answered++;
          if (m.event === 'partialresult') partial = m.result.partial;
          else {
            partial = '';
            if (m.result.text) heard.push(m.result.text);
          }
          if (!released) status(text() || 'Listening… release Space to send');
          interim?.(text());
          if (released && !this.sink && answered > sent) {
            const final = text();
            end();
            if (!final || /^(?:\[unk\] ?)+$/.test(final)) status('No speech recognized. Try again.');
            else complete(final, []);
          }
        };
        rec.on('result', reply);
        rec.on('partialresult', reply);
        rec.on('error', reply);
        for (const chunk of this.preRoll.splice(0)) send(chunk, ctx.sampleRate);
        this.sink = (chunk) => send(chunk, ctx.sampleRate);
      },
      (e: unknown) => {
        const name = e instanceof DOMException ? e.name : '';
        end(name === 'NotAllowedError' ? 'Microphone blocked. Allow microphone access.' : 'Microphone unavailable · ' + String(e));
      },
    );
  }

  private set(s: LocalState) {
    this.state = s;
    this.onState(s);
  }
}
