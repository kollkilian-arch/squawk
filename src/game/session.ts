import { World } from '../sim/world';
import { RadarScope } from '../ui/radar/scope';
import { StripBay } from '../ui/strips/bay';
import { CommsLog } from '../ui/comms/log';
import { PilotVoices } from '../ui/comms/tts';

const SWEEP_S = 4; // radar rotation period
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Wires the simulation to the UI and runs the real-time loop. */
export class Session {
  readonly world: World;
  private scope: RadarScope;
  private strips: StripBay;
  private log: CommsLog;
  private voices = new PilotVoices();
  private paused = false;
  private warp = 1;
  private acc = 0;
  private last = performance.now();
  private lastSweep = -1;
  private selectedId: string | null = null;
  private history: string[] = [];
  private histIdx = -1;
  private input = $<HTMLInputElement>('cmd');

  constructor(opts: { seed: number; meanInterval: number; depInterval?: number; config: string }) {
    this.world = new World({ seed: opts.seed, meanInterval: opts.meanInterval, depInterval: opts.depInterval ?? 0, config: opts.config });
    this.scope = new RadarScope($<HTMLCanvasElement>('scope'), this.world);
    this.strips = new StripBay($('strips'), this.world);
    this.log = new CommsLog($('log'), this.world);

    const select = (id: string | null) => this.select(id);
    this.scope.onSelect = select;
    this.strips.onSelect = select;
    this.log.onSelect = select;

    this.world.onTransmission((tx) => {
      this.log.transmission(tx);
      if (tx.from === 'PILOT' && tx.spoken && this.warp <= 2 && !this.paused) this.voices.speak(tx.callsign ?? '', tx.spoken);
    });
    this.world.onEvent((e) => this.log.event(e));

    this.bindInput();
    this.bindHud();
    this.staticHud();
    this.log.error(`Position open. ATIS ${this.world.atis}, runways ${this.world.arrivalRunways.join('/')} for arrivals. Press F1 for help.`);
    this.scope.sweep();
    requestAnimationFrame((t) => this.frame(t));
  }

  private select(id: string | null) {
    this.selectedId = id;
    this.scope.selectedId = id;
    this.strips.setSelected(id);
    const ac = this.world.get(id);
    if (ac && ac.control === 'incoming') this.world.assume(ac.id);
    $('sel').textContent = ac ? ac.callsign : '—';
    this.input.focus();
  }

  private frame(now: number) {
    const dt = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    if (!this.paused) {
      this.acc += dt * this.warp;
      let steps = 0;
      while (this.acc >= 1 && steps < 8) {
        this.world.step(1);
        this.acc -= 1;
        steps++;
      }
      const sweep = Math.floor(this.world.time / SWEEP_S);
      if (sweep !== this.lastSweep) {
        this.lastSweep = sweep;
        this.scope.sweep();
        this.strips.update();
        this.dynamicHud();
        if (this.selectedId && !this.world.get(this.selectedId)) this.select(null);
      }
    }
    $('hud-utc').textContent = this.world.utcString();
    this.scope.draw(now);
    requestAnimationFrame((t) => this.frame(t));
  }

  private submit() {
    const text = this.input.value.trim();
    const err = $('cmd-err');
    if (!text) return;
    const r = this.world.issue(text, this.selectedId);
    if (!r.ok) {
      err.textContent = r.error ?? 'Error';
      return;
    }
    err.textContent = '';
    this.history.unshift(text);
    this.histIdx = -1;
    this.input.value = '';
    if (r.acId) this.select(r.acId);
    this.strips.update();
  }

  private bindInput() {
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submit();
      } else if (e.key === 'Escape') {
        if (this.input.value) this.input.value = '';
        else this.select(null);
        $('cmd-err').textContent = '';
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.histIdx < this.history.length - 1) this.input.value = this.history[++this.histIdx];
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.histIdx = Math.max(-1, this.histIdx - 1);
        this.input.value = this.histIdx >= 0 ? this.history[this.histIdx] : '';
      }
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'F1') {
        e.preventDefault();
        this.toggleHelp();
      } else if (e.code === 'Space' && e.ctrlKey) {
        e.preventDefault();
        this.togglePause();
      }
    });
    // Keep keyboard focus on the command line after mouse work on the scope.
    $('scope').addEventListener('pointerup', () => setTimeout(() => this.input.focus(), 0));
  }

  private toggleHelp() {
    const h = $('help');
    h.hidden = !h.hidden;
    if (h.hidden) this.input.focus();
  }

  private togglePause() {
    this.paused = !this.paused;
    $('btn-pause').classList.toggle('on', this.paused);
    $('btn-pause').textContent = this.paused ? '▶' : '⏸';
    if (this.paused) this.voices.stop();
  }

  private bindHud() {
    $('btn-pause').onclick = () => this.togglePause();
    document.querySelectorAll<HTMLButtonElement>('[data-warp]').forEach((b) => {
      b.onclick = () => {
        this.warp = Number(b.dataset.warp);
        document.querySelectorAll('[data-warp]').forEach((x) => x.classList.toggle('on', x === b));
        if (this.warp > 2) this.voices.stop();
      };
    });
    const tts = $('btn-tts');
    tts.classList.toggle('on', this.voices.enabled);
    tts.onclick = () => {
      this.voices.enabled = !this.voices.enabled;
      tts.classList.toggle('on', this.voices.enabled);
      if (!this.voices.enabled) this.voices.stop();
    };
    const vecSteps = [0, 1, 2, 3];
    $('btn-vec').onclick = () => {
      const next = vecSteps[(vecSteps.indexOf(this.scope.opts.vectorMinutes) + 1) % vecSteps.length];
      this.scope.setOption('vectorMinutes', next);
      $('btn-vec').textContent = next ? `VEC ${next}` : 'VEC off';
    };
    $('btn-sid').onclick = () => {
      this.scope.setOption('showSids', !this.scope.opts.showSids);
      $('btn-sid').classList.toggle('on', this.scope.opts.showSids);
    };
    $('btn-mva').onclick = () => {
      this.scope.setOption('showMva', !this.scope.opts.showMva);
      $('btn-mva').classList.toggle('on', this.scope.opts.showMva);
    };
    $('btn-rings').onclick = () => {
      this.scope.setOption('showRings', !this.scope.opts.showRings);
      $('btn-rings').classList.toggle('on', this.scope.opts.showRings);
    };
    $('btn-help').onclick = () => this.toggleHelp();
    $('help-close').onclick = () => this.toggleHelp();
  }

  private staticHud() {
    const w = this.world;
    const st = w.airspace.stations;
    const deps = w.traffic.depInterval > 0;
    $('hud-station').textContent = deps ? 'EDDM APP/DEP' : 'EDDM ARR';
    $('hud-freq').textContent = deps ? `${st.approach.freq} · ${st.departure.N.freq} · ${st.departure.S.freq}` : st.approach.freq;
    $('hud-atis').textContent = w.atis;
    const d = w.airspace.configs[w.config].departures;
    $('hud-rwy').textContent = deps ? `ARR ${w.arrivalRunways.join(' ')} · DEP ${d.north}(N) ${d.south}(S)` : w.arrivalRunways.join(' ');
    $('hud-qnh').textContent = String(w.qnh);
    $('hud-tl').textContent = `FL${String(w.transitionLevel).padStart(3, '0')}`;
    const sw = w.wind.at(0);
    $('hud-wind').textContent = `${String(Math.round(sw.dir)).padStart(3, '0')}/${Math.round(sw.speed)}KT`;
    this.dynamicHud();
  }

  private dynamicHud() {
    const s = this.world.score;
    $('hud-score').textContent = String(s.points);
    $('hud-stats').textContent = `LDG ${s.landed} · DEP ${s.departed} · GA ${s.goArounds} · LoS ${s.losEvents} · WAKE ${s.wakeEvents} · MSAW ${s.msawEvents}`;
  }
}
