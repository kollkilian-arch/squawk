/**
 * Pilot voices via the Web Speech API. Each callsign gets a stable voice, pitch and rate.
 *
 * Browsers ship very different voices: Edge has neural "Microsoft … Online (Natural)" voices, Chrome has
 * network "Google …" voices, Safari has downloadable "Premium"/"Enhanced" ones. These sound far better than
 * the basic local voices, so they are ranked first and used whenever there are any.
 */
import { NeuralVoices, PILOT_VOICES } from './neural';

export type VoiceMode = 'neural' | 'browser' | 'off';

export class PilotVoices {
  enabled = true;
  /** Kokoro neural voices; used once loaded, with the browser voices covering the download and any failure. */
  readonly neural = new NeuralVoices();
  private mode: VoiceMode = 'browser';
  /** Voices in use, best first. */
  voices: SpeechSynthesisVoice[] = [];
  onChange: () => void = () => {};

  constructor(mode: VoiceMode = 'browser') {
    this.mode = mode;
    if (mode === 'off') this.enabled = false;
    if (mode === 'neural') this.neural.load();
    this.neural.onState = () => this.onChange();
    if (!('speechSynthesis' in window)) {
      if (mode !== 'neural') this.enabled = false;
      return;
    }
    const load = () => {
      this.voices = pickVoices(speechSynthesis.getVoices());
      this.onChange();
    };
    load();
    speechSynthesis.addEventListener('voiceschanged', load);
  }

  get available() {
    return 'speechSynthesis' in window || this.neural.ready;
  }

  /** Call from a click or key press: browsers only allow audio after a user gesture. */
  unlock() {
    if (this.mode === 'neural') this.neural.unlock();
  }

  /** "Microsoft Ryan Online (Natural) and 7 more", for the log. */
  describe(): string {
    const st = this.neural.state;
    if (this.mode === 'neural') {
      if (st.kind === 'ready') return `Kokoro neural voices with radio effect (${st.backend.device === 'webgpu' ? 'GPU' : 'CPU'})`;
      if (st.kind === 'loading') return `Kokoro neural voices loading (${Math.round(st.fraction * 100)} %), browser voices until then`;
      if (st.kind === 'error') return `browser voices (Kokoro failed to load: ${st.message})`;
    }
    if (!this.voices.length) return 'the browser default voice';
    const rest = this.voices.length - 1;
    return rest ? `${this.voices[0].name} and ${rest} more` : this.voices[0].name;
  }

  speak(key: string, text: string, isController = false) {
    if (!this.enabled || !this.available) return;
    if (this.mode === 'neural' && this.neural.ready) {
      let h = 0;
      for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      const voice = PILOT_VOICES[h % PILOT_VOICES.length];
      // Pilots read back briskly: 1.3–1.45× Kokoro's default pace (above about 1.5 it starts to slur).
      this.neural.speak(text, voice, 1.3 + ((h >> 4) % 16) / 100, () => this.speakBrowser(key, text, isController));
      return;
    }
    this.speakBrowser(key, text, isController);
  }

  private speakBrowser(key: string, text: string, isController: boolean) {
    if (!('speechSynthesis' in window)) return;
    // Don't let the queue fall far behind the simulation.
    if (speechSynthesis.pending) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    let h = 0;
    for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const v = this.voices.length ? this.voices[h % this.voices.length] : undefined;
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    }
    // Neural voices sound wrong when their pitch is bent, so only basic voices get the wider variation.
    const spread = v && voiceScore(v) >= 50 ? 0.12 : 0.4;
    u.pitch = isController ? 1 : 1 - spread / 2 + (((h >> 8) % 100) / 100) * spread;
    u.rate = isController ? 1.2 : 1.2 + ((h >> 4) % 20) / 100;
    u.volume = 0.9;
    speechSynthesis.speak(u);
  }

  stop() {
    this.neural.stop();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  }
}

/** Higher is better: neural/online voices first, then enhanced local ones, then the rest. */
export function voiceScore(v: Pick<SpeechSynthesisVoice, 'name' | 'lang' | 'localService'>): number {
  const n = v.name;
  let s = 0;
  if (/natural|neural/i.test(n)) s += 60;
  else if (/online/i.test(n)) s += 50;
  else if (/^google/i.test(n)) s += 50;
  else if (/premium/i.test(n)) s += 45;
  else if (/enhanced/i.test(n)) s += 35;
  if (!v.localService) s += 5;
  // Novelty and effect voices on macOS (Bells, Bubbles, Zarvox…) are useless for radio calls.
  if (/bells|bubbles|bahh|boing|cellos|organ|zarvox|whisper|wobble|trinoids|jester|superstar|bad news|good news|albert|fred|junior|ralph|kathy/i.test(n)) s -= 100;
  if (/^en-(GB|IE|AU|US|CA|NZ|ZA|IN)/i.test(v.lang)) s += 3;
  return s;
}

/** English voices, best tier only when there are enough of them to tell pilots apart. */
export function pickVoices<V extends Pick<SpeechSynthesisVoice, 'name' | 'lang' | 'localService'>>(all: V[]): V[] {
  const en = all.filter((v) => /^en([-_]|$)/i.test(v.lang)).filter((v) => voiceScore(v) > -50);
  const ranked = [...en].sort((a, b) => voiceScore(b) - voiceScore(a) || a.name.localeCompare(b.name));
  const good = ranked.filter((v) => voiceScore(v) >= 35);
  if (good.length >= 3) return good;
  // Too few good voices: top them up with the best basic ones so pilots still sound different.
  return ranked.slice(0, Math.max(good.length, Math.min(ranked.length, 6)));
}
