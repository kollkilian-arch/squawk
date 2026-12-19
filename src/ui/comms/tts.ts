/** Pilot voices via the Web Speech API. Each callsign gets a stable voice / pitch / rate. */
export class PilotVoices {
  enabled = true;
  private voices: SpeechSynthesisVoice[] = [];

  constructor() {
    if (!('speechSynthesis' in window)) {
      this.enabled = false;
      return;
    }
    const load = () => {
      this.voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'));
    };
    load();
    speechSynthesis.addEventListener('voiceschanged', load);
  }

  get available() {
    return 'speechSynthesis' in window;
  }

  speak(key: string, text: string, isController = false) {
    if (!this.enabled || !this.available) return;
    // Don't let the queue fall far behind the simulation.
    if (speechSynthesis.pending) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    let h = 0;
    for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    if (this.voices.length) u.voice = this.voices[h % this.voices.length];
    u.pitch = isController ? 1 : 0.8 + ((h >> 8) % 40) / 100;
    u.rate = isController ? 1.15 : 1.05 + ((h >> 4) % 25) / 100;
    u.volume = 0.9;
    speechSynthesis.speak(u);
  }

  stop() {
    if (this.available) speechSynthesis.cancel();
  }
}
