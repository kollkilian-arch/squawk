import type { Crew } from '../multi/client';
import { applySnapshot } from '../multi/state';
import { TowerTools } from '../ui/radar/tower-tools';
import { RadarTools, type Panel as RadarPanel } from '../ui/radar/tools';
import { ClearanceBuilder } from '../ui/builder';
import { Lesson } from './lesson';
import { renderLesson } from './lesson-panel';
import { PushToTalk, hear, spokenTaxi, type Listener } from '../ui/comms/speech';
import { AIRPORTS, ICAO } from '../data/airport';
import { LocalPushToTalk } from '../ui/comms/vosk';
import { vocabulary } from '../ui/comms/vocabulary';
import { TranscriptLog, type TranscriptEntry } from '../ui/comms/transcripts';
import { CALLSIGN_RE } from '../sim/commands';
import type { Vec } from '../sim/geo';
import type { Position } from '../sim/controllers';
import { displayUnit, frequency, localActions, requestedEntry, nextContact, nextStation, sector, type LocalStation } from '../sim/aerodrome';
import type { Metar } from '../sim/metar';
import { skyReport, windText } from '../sim/conditions';
import type { PlanClearance } from '../sim/predict';
import type { Aircraft } from '../sim/types';
import { World } from '../sim/world';
import { RadarPicture, RadarScope, visibleIn, type LabelField, type ScopeOptions } from '../ui/radar/scope';
import { StripBay } from '../ui/strips/bay';
import { CommsLog } from '../ui/comms/log';
import { PilotVoices, type VoiceMode } from '../ui/comms/tts';
import { assistance, fullTowerClearance } from '../sim/operations';
import { ContextMenu } from '../ui/menu';
import { aircraftMenu, fieldMenu, menuTitle } from '../ui/quick-actions';

const VIEW_KEYS: Record<string, RadarScope['view']> = { '1': 'surface', '2': 'tower', '3': 'radar' };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const commandHint = 'Select a flight or enter a callsign and instructions.';

function setPressed(button: Element, active: boolean) {
  button.classList.toggle('on', active);
  button.setAttribute('aria-pressed', String(active));
}

type Pane = 'strips' | 'log';
const PANE_TITLE: Record<Pane, string> = { strips: 'Flight strips', log: 'Radio' };
const FIELD_TITLE: Record<LabelField, string> = { callsign: '', level: 'Level', speed: 'Speed', lateral: 'Heading or direct' };

export interface SessionOptions {
  position?: Position;
  station?: LocalStation;
  tutorial?: boolean;
  metarAgeMin?: number;
  weatherMode?: import('../sim/conditions').WeatherMode;
  wind?: { dir: number; speed: number };
  qnh?: number;
  living?: boolean;
  realism?: import('../sim/operations').Realism;
  emergencies?: import('../sim/operations').EmergencyRate;
  seed: number;
  meanInterval: number;
  depInterval?: number;
  vfrInterval?: number;
  config: string;
  metar?: Metar | null;
  startUtc?: number;
  /** Live weather was requested (to explain a fallback to generated weather). */
  wantedLive?: boolean;
  voice?: VoiceMode;
  /** Speech recognition engine (default: the browser's). */
  stt?: 'browser' | 'local';
}

/** A command line: the main one under the radar, or the one at the bottom of a pop-out window. */
interface CommandLine {
  input: HTMLInputElement;
  err: HTMLElement;
  sel: HTMLElement;
  history: string[];
  idx: number;
}

/** Wires the simulation to the UI (main window and pop-outs) and runs the real-time loop. */
export class Session {
  readonly world: World;
  private scopes: RadarScope[] = [];
  private strips: StripBay;
  private log: CommsLog;
  private ptt: Listener;
  /** Recent voice transmissions, for working out why one was not understood (also `atc.speechLog` in the console). */
  get speechLog() {
    return this.transcripts;
  }
  private stt: 'browser' | 'local';
  private transcripts = new TranscriptLog();
  private voices: PilotVoices;
  private menu = new ContextMenu();
  private lesson?: Lesson;
  private paused = false;
  private warp = 1;
  private acc = 0;
  private last = performance.now();
  private readonly radar = new RadarPicture();
  private tools?: RadarTools;
  private towerTools?: TowerTools;
  private selectedId: string | null = null;
  private builder?: ClearanceBuilder;
  private lines: CommandLine[] = [];
  private popups = new Map<Pane, Window>();
  private planningWindows = new Map<RadarPanel, Window>();
  private radarWindows = new Set<Window>();
  /** Only goes up: reusing the name of an open window would overwrite it. */
  private radarCount = 1;
  private mini?: RadarScope;
  private miniOn = true;
  private freqOn = true;

  constructor(opts: SessionOptions, private crew?: Crew) {
    this.voices = new PilotVoices(opts.voice ?? 'browser');
    this.stt = opts.stt ?? 'browser';
    if (this.stt === 'local') {
      const local = new LocalPushToTalk(() => vocabulary(this.world));
      local.onState = (s) => {
        if (s.kind === 'ready') this.log.info('Local speech recognition ready');
        else if (s.kind === 'error') this.log.error('Local speech recognition failed · ' + s.message);
      };
      local.load();
      this.ptt = local;
    } else this.ptt = new PushToTalk();
    this.world = new World({
      station: opts.station,
      wind: opts.wind,
      qnh: opts.qnh,
      position: opts.position,
      seed: opts.seed,
      living: opts.living,
      realism: opts.realism,
      emergencies: opts.emergencies,
      meanInterval: opts.meanInterval,
      depInterval: opts.depInterval ?? 0,
      vfrInterval: opts.vfrInterval,
      config: opts.config,
      weatherMode: opts.weatherMode,
      metar: opts.metar ?? null,
      startUtc: opts.startUtc,
    });
    // Populate upstream traffic before opening the position, stopping at its first handoff.
    if (opts.position && !crew) {
      const w = this.world;
      while (w.time < 1800 && !w.aircraft.some((ac) => w.staffed(ac))) w.step();
      w.score.points = 0;
      this.last = performance.now();
    }
    this.menu.onPreviewEnd = () => this.scopes.forEach((s) => s.setPreview(null));
    const main = new RadarScope($<HTMLCanvasElement>('scope'), this.world, { radar: this.radar });
    if (opts.tutorial) {
      // Only show the traffic and instruments used in the lesson by default.
      this.miniOn = this.freqOn = false;
      main.setOption('showStars', false);
      main.setOption('showSids', false);
      main.setOption('showAirspace', false);
    }
    this.wireScope(main);
    this.strips = new StripBay($('strips'), this.world);
    this.log = new CommsLog($('log'), this.world);

    const select = (id: string | null) => this.select(id);
    this.strips.onSelect = select;
    this.strips.onContext = (id, e) => this.openMenu(id, e, null);
    this.log.onSelect = select;

    this.world.onTransmission((tx) => {
      if (this.broadcast && this.broadcast.text !== this.world.weather.spoken) this.stopBroadcast();
      const ac = this.world.get(tx.acId);
      if (!crew && ac && !this.world.staffed(ac)) return;
      this.log.transmission(tx);
      if (!this.ptt.active && tx.from === 'PILOT' && tx.spoken && this.warp <= 2 && !this.paused) {
        this.stopBroadcast();
        this.voices.speak(tx.callsign ?? '', tx.spoken);
      }
    });
    this.world.onEvent((e) => {
      const ac = this.world.get(e.acId);
      const team = opts.position?.split('/');
      if (!ac || this.world.staffed(ac) || (e.handoff && (team?.includes(e.handoff.from) || team?.includes(e.handoff.to))))
        this.log.event(e);
    });

    this.lines.push(this.bindCommandLine($<HTMLInputElement>('cmd'), $('cmd-err'), $('sel')));
    if (!opts.tutorial) {
      if (this.world.local) this.towerTools = new TowerTools(main, this.world, () => this.strips.update());
      if (!this.world.local || this.world.local.linked)
        this.tools = new RadarTools(main, this.world, this.lines[0].input, () => this.syncLayers(), false, panel => this.openPlanningPanel(panel));
      this.builder = new ClearanceBuilder(this.world, () => this.world.get(this.selectedId), text => this.send(text),
        () => this.radar.forecast, view => {
          for (const scope of this.scopes) scope.guidance = view;
        });
    }
    if (crew) {
      crew.bind(this.world);
      crew.notice = text => this.log.info(text);
      crew.error = text => {
        this.lines[0].err.textContent = text;
        this.log.error(text);
      };
      crew.accepted = id => this.select(id);
      crew.update = (state, speed, paused) => {
        const config = this.world.config;
        if (state.time !== this.world.time) this.last = performance.now();
        if (this.paused !== paused) this.setPaused(paused);
        if (this.warp !== speed) this.setSpeed(speed);
        applySnapshot(this.world, state);
        if (config !== this.world.config) this.runwayChanged();
        this.sweepAll();
        this.refresh();
      };
    }
    this.bindKeys(window);
    this.bindHud();
    $<HTMLButtonElement>('btn-atis').disabled = !!opts.tutorial;
    const play = $('atis-play');
    play.hidden = !('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window);
    play.onclick = () => {
      if (this.broadcast) return this.stopBroadcast();
      const speech = new SpeechSynthesisUtterance(this.world.weather.spoken);
      speech.lang = 'en-GB';
      speech.voice = this.voices.voices[0] ?? null;
      speech.onend = speech.onerror = () => {
        if (this.broadcast === speech) {
          this.broadcast = undefined;
          play.textContent = 'Play ATIS';
        }
      };
      this.broadcast = speech;
      play.textContent = 'Stop ATIS';
      speechSynthesis.speak(speech);
    };
    $('atis-panel').addEventListener('toggle', () => {
      if (!$('atis-panel').matches(':popover-open')) this.stopBroadcast();
      this.weatherHud();
    });
    $('atis-change').onclick = () => {
      this.world.weather.toggleChange();
      this.dynamicHud();
    };
    this.staticHud();
    const local = this.world.local;
    if (local) {
      document.title = `SQUAWK | ${AIRPORTS[ICAO]} ` + (opts.position ?? local.station);
      $('approach-help').hidden = !local.linked;
      $('linked-help').hidden = !local.linked;
      $('practice-help').hidden = local.linked;
      $('view-controls').hidden = !local.linked;
      if (local.linked) {
        for (const view of ['surface', 'tower', 'radar'] as const) $('view-' + view).onclick = () => this.showView(view);
        this.bindMiniMap();
        const p = opts.position;
        this.showView(!p ? main.view : p.includes('APP') || p === 'DEP' ? 'radar' : p === 'TWR' ? 'tower' : 'surface');
        this.follow(undefined);
      }
      $('local-help').hidden = false;
      if (!local.linked) for (const id of ['vec', 'star', 'sid', 'air', 'mva', 'rings']) $('btn-' + id).hidden = true;
      $<HTMLInputElement>('cmd').placeholder = commandHint;
    }
    if (opts.tutorial) {
      this.lesson = new Lesson(this.world);
      this.warp = 12;
      $('lesson-skip').onclick = () => this.tick(true);
      renderLesson(this.lesson);
    } else this.welcome(opts);
    this.strips.update();
    this.sweepAll();

    // The simulation runs on a timer, not on animation frames, so it keeps going while you work in a pop-out window.
    setInterval(() => this.tick(), 100);
    const frame = (t: number) => {
      this.tools?.update();
      this.towerTools?.update();
      main.draw(t, this.progress());
      if (this.mini && !$('minimap').hidden) this.mini.draw(t, this.progress());
      $('hud-utc').textContent = this.world.utcString();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    window.addEventListener('pagehide', () => {
      for (const w of [...this.popups.values(), ...this.radarWindows, ...this.planningWindows.values()]) w.close();
    });
  }

  private welcome(opts: SessionOptions) {
    const w = this.world;
    const parts = [`Position open, information ${w.atis}.`];
    if (w.ops) {
      $('realism-tag').hidden = false;
      $('realism-tag').textContent = w.ops.realism.toUpperCase();
      parts.push(w.ops.realism === 'beginner' ? 'Select an aircraft for a clearance example.' :
        'Check heading and runway readbacks. Coordinate emergency calls with PRIORITY and SERVICES.');
    }
    if (this.crew) parts.push('You control ' + this.crew.desk + '. Open CREW for positions, invites and chat.');
    else if (opts.position) parts.push('You control ' + opts.position + '. AI covers the other stations. Only your frequencies are audible.');
    if (w.traffic.meanInterval > 0) parts.push(`Arrivals ${w.arrivalRunways.join(' and ')}.`);
    if (w.traffic.depInterval > 0) parts.push(`Departures ${w.departureRunways.join(' and ')}.`);
    if (w.metar) {
      const age = opts.metarAgeMin;
      parts.push(`Weather from the ${w.metar.station} METAR` + (age !== undefined ? ' · ' + Math.round(age) + ' min old.' : '.'));
    }
    else if (opts.wantedLive) parts.push('No current METAR, using generated weather.');
    if (w.weather.mode !== 'steady') parts.push('Simulated weather changes enabled. Click ATIS for forecast and runway changes.');
    parts.push('Press F1 for help.');
    this.log.info(parts.join(' '));
  }

  // ------------------------------------------------------------ loop

  private progress() {
    return Math.min(1, this.acc + (this.paused ? 0 : ((performance.now() - this.last) * this.warp) / 1000));
  }

  private showView(view: RadarScope['view']) {
    const main = this.scopes[0];
    if (main.view !== view) {
      main.setMode(view);
      if (this.lesson && view === 'radar') main.setView({ x: 0, y: 0 }, 44);
    }
    for (const mode of ['surface', 'tower', 'radar']) setPressed($('view-' + mode), view === mode);
    this.updateMiniMap();
    for (const id of ['vec', 'star', 'sid', 'air', 'mva', 'rings']) $('btn-' + id).hidden = view !== 'radar';
  }

  /** The flight is on screen in the current view: following it must not take the view away from the controller. */
  private shows(ac: Aircraft) {
    const view = this.scopes[0].view;
    return visibleIn(view, ac) && (view === 'radar' || !!ac.local);
  }

  /** The radar overview in the corner of the Surface and Tower views. */
  private bindMiniMap() {
    const canvas = $<HTMLCanvasElement>('minimap');
    const mini = new RadarScope(canvas, this.world, { interactive: false, mini: true, radar: this.radar });
    mini.selectedId = this.selectedId;
    this.mini = mini;
    this.scopes.push(mini);
    canvas.addEventListener('click', (e) => {
      const id = mini.pick(e);
      if (id) this.select(id);
      else this.showView('radar');
      $('cmd').focus();
    });
    $('btn-mini').onclick = () => {
      this.miniOn = !this.miniOn;
      this.updateMiniMap();
    };
    this.updateMiniMap();
  }

  private updateMiniMap() {
    if (!this.mini) return;
    const show = this.miniOn && this.scopes[0].view !== 'radar';
    setPressed($('btn-mini'), this.miniOn);
    $('minimap').hidden = !show;
  }

  /** The route as the pilot would fly it, for a taxi clearance being typed, spoken or built by clicking taxiways. */
  private lastRoute: Vec[] = [];
  private previewTaxi(ac: Aircraft | undefined, word: string, words: string[] | undefined) {
    const local = this.world.local;
    if (!ac?.local || !local || !this.world.staffed(ac) || !ac.onFrequency) return this.clearTaxi();
    if (!words) return; // Part-way through a word: keep what is shown.
    const entry = requestedEntry(ac.local);
    if (!words.length && word === 'TAXI' && entry) words = ['TO', 'POINT', entry];
    if (!words.length) return this.clearTaxi();
    const plan = local.plan(ac, word, words);
    if (typeof plan === 'string') {
      const path = this.lastRoute.length ? this.lastRoute : [ac.pos];
      for (const s of this.scopes) s.setTaxiPreview({ path, label: '✕ ' + plan, bad: true });
      return;
    }
    const path = [...plan.route, ...(plan.after ?? [])];
    this.lastRoute = path;
    const via = [...plan.via, ...(plan.afterVia ?? [])].join(' ');
    for (const s of this.scopes) s.setTaxiPreview({ path, label: '✓ ' + (via || 'direct') + (plan.hold ? ' · ' + plan.hold.toLowerCase() : ''), bad: false });
  }

  private clearTaxi() {
    this.lastRoute = [];
    for (const s of this.scopes) s.setTaxiPreview(null);
  }

  private previewTyped(text: string) {
    const tokens = text.trim().toUpperCase().replace(/,/g, ' ').split(/\s+/).filter(Boolean);
    let ac = this.world.get(this.selectedId) ?? undefined;
    if (tokens.length && CALLSIGN_RE.test(tokens[0])) {
      const found = this.world.resolveCallsign(tokens[0]).ac;
      if (found) {
        ac = found;
        tokens.shift();
      }
    }
    const word = tokens[0];
    if (word !== 'TAXI' && word !== 'ENTRY') return this.clearTaxi();
    const end = tokens.findIndex((t, i) => i > 0 && ['APR', 'GRD', 'TWR', 'DEP', 'APP'].includes(t));
    this.previewTaxi(ac, word, tokens.slice(1, end < 0 ? undefined : end));
  }

  private previewSpoken(text: string, selected: string | null) {
    const taxi = spokenTaxi(text, this.world.aircraft, selected);
    if (!taxi) return this.clearTaxi();
    this.previewTaxi(taxi.ac, 'TAXI', taxi.words);
  }

  /** Clicking a taxiway on the map adds it to the taxi route being built for the selected flight. */
  private addTaxiway(name: string, doc: Document): boolean {
    const ac = this.world.get(this.selectedId);
    if (!ac?.local || !this.world.staffed(ac) || !ac.onFrequency || ac.local.pending) return false;
    if (!localActions(ac).some(([key]) => key === 'TAXI' || key === 'ENTRY')) return false;
    if (this.builder?.open) return this.builder.addTaxiway(name);
    const line = this.lineFor(doc) ?? this.lines[0];
    const tokens = line.input.value.trim().toUpperCase().split(/\s+/).filter(Boolean);
    if (tokens.length && CALLSIGN_RE.test(tokens[0])) tokens.shift();
    if (tokens.length && !['TAXI', 'ENTRY'].includes(tokens[0])) return false;
    const typed = line.input.value.trim();
    const next = !tokens.length ? 'TAXI VIA ' + name : typed + (tokens.length === 1 ? ' VIA ' : ' ') + name;
    if (tokens.length && typed.toUpperCase().endsWith(' ' + name)) return true;
    line.input.value = next + ' ';
    line.input.dispatchEvent(new Event('input'));
    line.input.focus();
    return true;
  }

  private lastUnit = '';
  private follow(ac: Aircraft | undefined, selected = false) {
    const local = this.world.local;
    if (local) {
      let hint = commandHint;
      if (ac?.local && this.world.staffed(ac)) {
        const choices = localActions(ac, this.world);
        const key = choices.find(([key]) => key === 'TGO' && ac.vfr?.circuits)?.[0] ??
          choices.find(([key]) => !['GA', 'HOLD', 'EXTEND', 'CANCEL', 'REPORT'].includes(key))?.[0];
        if (ac.local.preparation === 'PREP') hint = 'Crew preparing for pushback · wait for the pilot’s request';
        else if (ac.local.preparation === 'START') hint = 'Engine start and checks · wait for the ready-to-taxi call';
        else if (ac.local.nextContact) hint = 'Automatic transfer · ' + local.instruction(ac, ac.local.nextContact).text;
        else if (ac.local.behind) hint = 'Waiting for ' + ac.local.behind.callsign + ' to vacate · CANCEL to withdraw';
        else if (key) {
          const next = key === 'CLR' && ac.local.owner === 'GRD' ? undefined : nextContact(ac, key);
          const parts = [local.instruction(ac, key).text];
          if (next) parts.push(next.when, local.instruction(ac, next.to).text);
          hint = this.world.ops?.realism === 'expert' ? 'Enter the full clearance · F1 for help' :
            this.world.ops?.realism === 'beginner' ? key + ' · ' + parts[0] :
            'Say “' + parts.filter(Boolean).join(', ') + '”';
        } else if (!ac.onFrequency) hint = 'Wait for check-in';
      }
      if (!this.lesson) for (const line of this.lines) line.input.placeholder = hint;
    }
    if (!local?.linked) return;
    const role = this.world.controllers?.position;
    if (role) {
      const own = ac && this.world.staffed(ac) && ac.control !== 'transferred';
      if (role === 'APR/GRD/TWR') {
        const unit = own ? displayUnit(ac) : '';
        if (unit && this.radarWindows.size === 0 && (selected || this.lastUnit !== unit) && !this.shows(ac!))
          this.showView(unit === 'TWR' ? 'tower' : 'surface');
        this.lastUnit = unit;
        $('hud-station').textContent = ICAO + ' ' + (unit || role);
      } else $('hud-station').textContent = ICAO + ' ' + role;
      $('hud-freq').textContent = own ? frequency(ac, this.world).freq : ac ? this.world.otherController(ac) : this.crew ? 'CO-OP' : 'AI CREW';
      return;
    }
    const unit = ac ? displayUnit(ac) : '';
    if (ac && (selected || this.lastUnit !== unit) && !this.shows(ac)) {
      this.showView(!ac.local ? 'radar' : unit === 'TWR' ? 'tower' : 'surface');
    }
    this.lastUnit = unit;
    $('hud-station').textContent = ICAO + ' ' + (unit || 'ALL');
    $('hud-freq').textContent =
      !ac || unit === 'PARK' ? '' : (unit === 'CTR' ? this.world.airspace.stations.center : frequency(ac, this.world)).freq;
  }

  private tick(skipWait = false) {
    if (this.crew) return;
    const now = performance.now();
    const dt = Math.min(1.5, (now - this.last) / 1000);
    this.last = now;
    if (this.paused || (this.lesson && !this.lesson.waiting)) return;
    // Fast-forward still runs every pilot, radio and movement update.
    const jumping = skipWait && this.lesson?.waiting;
    this.acc += jumping ? 1201 : dt * this.warp;
    let steps = 0;
    while (this.acc >= 1 && (jumping || steps < 8)) {
      const config = this.world.config;
      this.world.step(1);
      if (config !== this.world.config) this.runwayChanged();
      this.sweepAll();
      this.acc -= 1;
      steps++;
      if (this.lesson) {
        this.lesson.update();
        if (!this.lesson.waiting) {
          this.acc = 0;
          this.select(null);
          this.showView(this.lesson.view);
          break;
        }
      }
    }
    if (steps) this.refresh();
  }

  private runwayChanged() {
    this.staticHud();
    for (const scope of this.scopes) if (scope.view === 'tower') scope.setMode('tower');
  }

  private refresh() {
    this.follow(this.world.get(this.selectedId));
    if (this.lesson && !this.lesson.waiting) renderLesson(this.lesson);
    this.strips.update();
    this.dynamicHud();
    this.freqNotes();
    if (this.selectedId && !this.world.get(this.selectedId)) this.select(null);
  }

  private sweepAll() {
    for (const s of this.scopes) s.sweep();
  }

  // ------------------------------------------------------------ selection, commands and menus

  private wireScope(scope: RadarScope) {
    scope.selectedId = this.selectedId;
    scope.onSelect = (id) => this.select(id);
    scope.onTaxiway = (name, e) => this.addTaxiway(name, (e.target as Node).ownerDocument ?? document);
    scope.onContext = (id, field, e) => this.openMenu(id, e, null, scope, field);
    scope.onField = (id, field, e) => this.builder?.open ? this.select(id) : this.openMenu(id, e, field, scope);
    // Keep keyboard focus on that window's command line after mouse work on the scope.
    scope.canvas.addEventListener('pointerup', () =>
      setTimeout(() => {
        if (!this.menu.isOpen) this.lineFor(scope.canvas.ownerDocument)?.input.focus();
      }, 0),
    );
    this.scopes.push(scope);
  }

  private select(id: string | null) {
    this.selectedId = id;
    for (const s of this.scopes) s.selectedId = id;
    this.strips.setSelected(id);
    const ac = this.world.get(id);
    this.follow(ac, true);
    if (ac && ac.control === 'incoming') this.world.assume(ac.id);
    this.freqNotes();
  }

  /** The selected flight's next station, on the command lines and highlighted on the frequency card. */
  private freqNotes() {
    this.builder?.refresh();
    const ac = this.world.get(this.selectedId);
    const next = ac && this.world.staffed(ac) ? nextStation(ac, this.world) : undefined;
    for (const l of this.lines) {
      l.sel.textContent = ac ? ac.callsign : 'no selection';
      l.sel.classList.toggle('none', !ac);
      if (next) {
        const note = document.createElement('span');
        note.className = 'next';
        note.textContent = `→ ${next.unit} ${next.station.freq}`;
        note.title = `Next: ${next.station.callsign} ${next.station.freq}`;
        l.sel.append(note);
      }
    }
    document.querySelectorAll<HTMLElement>('#freq-card .f').forEach((el) =>
      el.classList.toggle('next', !!next && el.dataset.unit === next.unit && el.dataset.freq === next.station.freq),
    );
  }

  /** Every station of the airport with its frequency, in the order a flight meets them. */
  private freqCard() {
    const st = this.world.airspace.stations;
    const towers = new Map<string, string[]>();
    for (const r of this.world.airspace.runways.values()) towers.set(r.tower.freq, [...(towers.get(r.tower.freq) ?? []), r.id]);
    const rows: [string, [string, string][]][] = [
      ['DEL', [['', st.delivery.freq]]],
      ['APR', Object.entries(st.apron).map(([id, a]) => [id, a.freq])],
      ['GRD', Object.entries(st.ground).map(([id, g]) => [id, g.freq])],
      ['TWR', [...towers].map(([freq, ids]) => [ids.sort().join('/'), freq])],
      ['DEP', Object.entries(st.departure).map(([id, d]) => [id, d.freq])],
      ['APP', [['', st.approach.freq]]],
      ['CTR', [['', st.center.freq]]],
    ];
    const card = $('freq-card');
    card.replaceChildren(
      ...rows.flatMap(([unit, freqs]) => {
        if (ICAO === 'EDDN') {
          if (unit === 'APR' || (unit === 'DEL' && !this.world.controllers && this.world.local?.linked)) return [];
          if (unit === 'GRD' || unit === 'DEP') freqs = [['', freqs[0][1]]];
        }
        const name = document.createElement('span');
        name.className = 'unit';
        name.textContent = unit;
        const list = document.createElement('span');
        for (const [label, freq] of freqs) {
          const f = document.createElement('span');
          f.className = 'f';
          f.dataset.unit = unit;
          f.dataset.freq = freq;
          if (label) {
            const k = document.createElement('span');
            k.className = 'k';
            k.textContent = label;
            f.append(k);
          }
          f.append(freq);
          list.append(f);
        }
        return [name, list];
      }),
    );
    card.hidden = !this.freqOn;
    setPressed($('btn-freq'), this.freqOn);
    $('btn-freq').onclick = () => {
      this.freqOn = !this.freqOn;
      setPressed($('btn-freq'), this.freqOn);
      card.hidden = !this.freqOn;
    };
  }

  /**
   * Quick actions: `field` set = that field's list (left-click on a label line);
   * otherwise a right-click, which jumps to the list of the label line under the cursor or opens the full menu.
   */
  private openMenu(id: string, e: MouseEvent, field: LabelField | null, scope?: RadarScope, labelField?: LabelField | null) {
    const ac = this.world.get(id);
    if (!ac) return;
    const doc = (e.target as Node).ownerDocument ?? document;
    if (!this.world.staffed(ac)) {
      this.menu.open(doc, e.clientX, e.clientY, ac.callsign, [{ label: this.world.otherController(ac), disabled: true }]);
      return;
    }
    if (this.lesson) return;
    const issue = (a: Aircraft, cmd: string) => this.send(`${a.callsign} ${cmd}`, doc);
    if (ac.local) {
      const items = [...assistance(ac), ...localActions(ac, this.world)].map(([hint, label]) => ({
        hint, label,
        action: () => {
          if (this.world.ops?.realism === 'expert' && fullTowerClearance(hint)) {
            const line = this.lineFor(doc) ?? this.lines[0];
            line.input.value = ac.callsign + ', ' + this.world.local!.instruction(ac, hint).text;
            line.input.focus();
          } else issue(ac, hint);
        },
      }));
      this.menu.open(
        doc,
        e.clientX,
        e.clientY,
        ac.callsign + ' · ' + ac.local.phase,
        items.length ? items : [{ label: ac.local.pending ? 'Awaiting readback' : 'Wait for pilot', disabled: true }],
      );
      return;
    }
    const preview = (a: Aircraft, clr: PlanClearance) => this.scopes.forEach((s) => s.setPreview(a.id, clr));
    const f = field ?? (labelField && labelField !== 'callsign' ? labelField : null);
    if (f) {
      const items = fieldMenu(this.world, ac, f, issue, preview);
      if (items) {
        this.menu.open(doc, e.clientX, e.clientY, `${ac.callsign}  ${FIELD_TITLE[f]}`, items);
        return;
      }
      if (field) return;
    }
    const items = aircraftMenu(this.world, ac, issue, {
      rotateLabel: scope ? () => scope.rotateLabel(id) : undefined,
      preview,
      rulerHeading: (scope ?? this.scopes[0])?.rulerHeading(id) ?? null,
    });
    for (const [hint, label] of assistance(ac)) items.unshift({ hint, label, action: () => issue(ac, hint) });
    this.menu.open(doc, e.clientX, e.clientY, menuTitle(this.world, ac), items);
  }

  /** Transmit a command line text; errors show on the command line of the window it came from. */
  private send(text: string, doc: Document = document): boolean {
    const line = this.lineFor(doc) ?? this.lines[0];
    const r = this.lesson ? this.lesson.send(text) : this.world.issue(text, this.selectedId);
    if (this.lesson) renderLesson(this.lesson);
    if (!r.ok) {
      line.err.textContent = r.error ?? 'Error';
      return false;
    }
    line.err.textContent = '';
    if (r.acId) this.select(r.acId);
    this.strips.update();
    return true;
  }

  private lineFor(doc: Document) {
    return this.lines.find((l) => l.input.ownerDocument === doc);
  }

  private bindCommandLine(input: HTMLInputElement, err: HTMLElement, sel: HTMLElement): CommandLine {
    const line: CommandLine = { input, err, sel, history: [], idx: -1 };
    input.addEventListener('input', () => this.previewTyped(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        if (this.send(text, input.ownerDocument)) {
          line.history.unshift(text);
          line.idx = -1;
          input.value = '';
        }
        this.clearTaxi();
      } else if (e.key === 'Escape') {
        if (this.menu.isOpen) this.menu.close();
        else if (input.value) input.value = '';
        else this.select(null);
        this.clearTaxi();
        err.textContent = '';
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (line.idx < line.history.length - 1) input.value = line.history[++line.idx];
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        line.idx = Math.max(-1, line.idx - 1);
        input.value = line.idx >= 0 ? line.history[line.idx] : '';
      }
    });
    return line;
  }

  private bindKeys(win: Window) {
    // Audio may only start after a user gesture; any click or key press in any window unlocks the radio.
    const unlock = () => this.voices.unlock();
    win.addEventListener('pointerdown', unlock, true);
    win.addEventListener('keydown', unlock, true);
    win.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.ptt.release();
    });
    win.addEventListener('blur', () => this.ptt.cancel());
    win.addEventListener('pagehide', () => this.ptt.cancel());
    win.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.closest?.('#crew-panel, #crew-toggle')) return;
      if ((e.target as HTMLElement)?.closest?.('#atis-panel, #btn-atis') && !e.ctrlKey && ['Space', 'Enter', 'Escape'].includes(e.code)) return;
      if ((e.target as HTMLElement)?.closest?.('.radar-tools, .rt-mode, .tower-tools') && !e.ctrlKey && (e.code === 'Space' || VIEW_KEYS[e.key])) return;
      if (e.key === 'F2' && this.builder && $('help').hidden) {
        e.preventDefault();
        if (!e.repeat) this.builder.toggle();
        return;
      }
      const editing = $('builder').contains(e.target as Node);
      if (editing && e.key === 'Escape' && this.builder?.open) {
        this.builder.toggle();
        return;
      }
      if ((editing && e.key !== 'F1' && !e.ctrlKey) || (e.target === $('btn-build') && e.code === 'Space')) return;
      if (this.lesson && e.code === 'Space') return;
      if (e.key === 'Escape' && this.ptt.active) {
        this.ptt.cancel();
      } else if (e.code === 'Space' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && $('help').hidden) {
        const line = this.lineFor(win.document) ?? this.lines[0];
        if (line.input.value || this.menu.isOpen) return;
        e.preventDefault();
        if (e.repeat || this.ptt.active) return;
        const selected = this.selectedId;
        this.stopBroadcast();
        this.voices.stop();
        this.ptt.start(
          (message) => {
            line.err.textContent = message;
            $('ptt').classList.toggle('on', this.ptt.active);
            if (!this.ptt.active) this.clearTaxi();
          },
          (text, alternatives) => {
            $('ptt').classList.remove('on');
            this.clearTaxi();
            const { cmd, text: heard, reason } = hear([text, ...alternatives], this.world.aircraft, selected, this.world);
            const entry: TranscriptEntry = {
              at: new Date().toISOString(),
              engine: this.stt,
              heard: [text, ...alternatives],
              ...(heard !== text ? { used: heard } : {}),
              selected: this.world.get(selected)?.callsign,
              traffic: this.world.aircraft.filter((a) => this.world.staffed(a)).map((a) => `${a.callsign} ${a.tele}`),
              ...(this.stt === 'local' ? { words: vocabulary(this.world).length } : {}),
            };
            if (!cmd) {
              const message = 'Not sent · “' + text + '” · ' + reason;
              line.err.textContent = message;
              this.log.info(message);
              this.transcripts.add({ ...entry, reason });
              return;
            }
            if (this.send(cmd, win.document)) {
              line.history.unshift(cmd);
              line.idx = -1;
              this.log.info('Heard “' + heard + '” → ' + cmd);
              this.transcripts.add({ ...entry, cmd });
            } else {
              this.log.error('Not sent · ' + heard + ' · ' + line.err.textContent);
              this.transcripts.add({ ...entry, cmd, reason: 'Simulator refused · ' + line.err.textContent });
            }
          },
          (heard) => this.previewSpoken(heard, selected),
        );
      } else if (VIEW_KEYS[e.key] && this.world.local?.linked && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && $('help').hidden) {
        const line = this.lineFor(win.document) ?? this.lines[0];
        if (line.input.value || this.menu.isOpen) return;
        e.preventDefault();
        this.showView(VIEW_KEYS[e.key]);
      } else if (e.key === 'F1') {
        e.preventDefault();
        this.toggleHelp();
      } else if (e.code === 'Space' && e.ctrlKey) {
        e.preventDefault();
        this.togglePause();
      }
    });
  }

  private toggleHelp() {
    const h = $('help');
    h.hidden = !h.hidden;
    if (h.hidden) $('cmd').focus();
  }

  private togglePause() {
    if (this.crew) {
      if (this.crew.host) this.crew.send({ type: 'clock', paused: !this.paused });
      return;
    }
    this.setPaused(!this.paused);
  }

  private setPaused(paused: boolean) {
    this.paused = paused;
    $('btn-pause').classList.toggle('on', this.paused);
    $('btn-pause').textContent = this.paused ? 'RESUME' : 'PAUSE';
    if (this.paused) { this.stopBroadcast(); this.voices.stop(); }
  }

  // ------------------------------------------------------------ pop-out windows

  /** An empty window that shares this page's stylesheets, with a command line at the bottom. */
  private openWindow(name: string, title: string, features: string): Window | null {
    const w = window.open('', name, features);
    if (!w) {
      this.log.error('The browser blocked the new window. Allow pop-ups for this site and try again.');
      return null;
    }
    const d = w.document;
    d.open();
    d.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title></title></head><body></body></html>');
    d.close();
    d.title = `SQUAWK | ${title}`;
    for (const n of document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>('link[rel="stylesheet"], link[rel="icon"], style')) {
      if (n instanceof HTMLLinkElement) {
        const l = d.createElement('link');
        l.rel = n.rel;
        l.href = n.href; // absolute URL
        if (n.type) l.type = n.type;
        d.head.append(l);
      } else d.head.append(d.importNode(n, true));
    }
    d.body.className = 'game popout';
    const bar = d.createElement('footer');
    bar.className = 'cmdbar';
    bar.innerHTML =
      '<span class="sel none">no selection</span><input autocomplete="off" spellcheck="false" placeholder="Callsign and instructions" /><span class="cmd-err"></span>';
    d.body.append(bar);
    const line = this.bindCommandLine(bar.querySelector('input')!, bar.querySelector('.cmd-err')!, bar.querySelector('.sel')!);
    this.lines.push(line);
    this.select(this.selectedId);
    this.bindKeys(w);
    // Browsers slow the timers of a hidden main window; the pop-out's own timer keeps the game running.
    w.setInterval(() => this.tick(), 100);
    w.addEventListener('pagehide', () => {
      this.lines = this.lines.filter((l) => l !== line);
    });
    return w;
  }

  private popOut(pane: Pane) {
    const open = this.popups.get(pane);
    if (open && !open.closed) {
      open.focus();
      return;
    }
    const w = this.openWindow(
      `squawk-${pane}`,
      PANE_TITLE[pane],
      pane === 'strips' ? 'popup,width=460,height=900' : 'popup,width=560,height=700',
    );
    if (!w) return;
    const el = $(`pane-${pane}`);
    w.document.body.prepend(w.document.adoptNode(el));
    el.querySelector<HTMLButtonElement>('[data-pop]')!.textContent = 'Dock';
    document.body.classList.add(`no-${pane}`);
    this.popups.set(pane, w);
    w.addEventListener('pagehide', () => this.dock(pane));
  }

  /** Brings a popped-out pane back into the side column (also when its window is closed). */
  private dock(pane: Pane) {
    const w = this.popups.get(pane);
    if (!w) return;
    this.popups.delete(pane);
    const el = w.document.getElementById(`pane-${pane}`);
    if (el) {
      const node = document.adoptNode(el);
      if (pane === 'strips') $('side').prepend(node);
      else $('side').append(node);
      node.querySelector<HTMLButtonElement>('[data-pop]')!.textContent = 'Pop out';
    }
    document.body.classList.remove(`no-${pane}`);
    if (!w.closed) w.close();
  }

  private openPlanningPanel(panel: RadarPanel) {
    const existing = this.planningWindows.get(panel);
    if (existing && !existing.closed) {
      existing.focus();
      return;
    }
    const w = this.openWindow('squawk-planning-' + panel, panel, 'popup,width=470,height=680');
    if (!w) return;
    const d = w.document;
    const wrap = d.createElement('section');
    wrap.className = 'pane planning-pane';
    const canvas = d.createElement('canvas');
    canvas.hidden = true;
    wrap.append(canvas);
    d.body.prepend(wrap);
    const scope = new RadarScope(canvas, this.world, { radar: this.radar, interactive: false });
    scope.setMode('radar');
    this.wireScope(scope);
    scope.guidance = this.scopes[0].guidance;
    scope.sweep();
    const tools = new RadarTools(scope, this.world, this.lineFor(d)!.input, () => {}, false, undefined, panel);
    this.planningWindows.set(panel, w);
    const timer = w.setInterval(() => tools.update(), 100);
    w.addEventListener('pagehide', () => {
      w.clearInterval(timer);
      this.scopes = this.scopes.filter(s => s !== scope);
      if (this.planningWindows.get(panel) === w) this.planningWindows.delete(panel);
    });
  }

  /** A second radar in its own window, starting on the finals of the arrival runways. */
  private openRadar() {
    const n = ++this.radarCount;
    const w = this.openWindow(`squawk-radar-${n}`, `Radar ${n}`, 'popup,width=1000,height=900');
    if (!w) return;
    const d = w.document;
    const wrap = d.createElement('section');
    wrap.className = 'pane radar-pane';
    const canvas = d.createElement('canvas');
    canvas.className = 'scope';
    wrap.append(canvas);
    d.body.prepend(wrap);
    const scope = new RadarScope(canvas, this.world, { radar: this.radar });
    scope.applyOptions(this.scopes[0].opts);
    const as = this.world.airspace;
    const thr = this.world.arrivalRunways.map((id) => as.runways.get(id)!);
    const c = thr.reduce((p, r) => ({ x: p.x + r.thr.x / thr.length, y: p.y + r.thr.y / thr.length }), { x: 0, y: 0 });
    const out = thr[0].course * (Math.PI / 180);
    if (this.world.controllers?.position === 'APR/GRD/TWR') scope.setMode(this.scopes[0].view === 'tower' ? 'surface' : 'tower');
    else if (this.world.local?.linked) scope.setMode(this.scopes[0].view === 'radar' ? 'surface' : 'radar');
    else if (!this.world.local) scope.setView({ x: c.x - Math.sin(out) * 9, y: c.y - Math.cos(out) * 9 }, 26);
    this.wireScope(scope);
    scope.guidance = this.scopes[0].guidance;
    scope.sweep();
    const tools = !this.world.local || this.world.local.linked
      ? new RadarTools(scope, this.world, this.lineFor(d)!.input, () => {}, true, panel => this.openPlanningPanel(panel)) : undefined;
    const towerTools = this.world.local && !this.lesson ? new TowerTools(scope, this.world, () => this.strips.update()) : undefined;
    this.radarWindows.add(w);
    let alive = true;
    const frame = (t: number) => {
      if (!alive) return;
      tools?.update(); towerTools?.update();
      scope.draw(t, this.progress());
      w.requestAnimationFrame(frame);
    };
    w.requestAnimationFrame(frame);
    w.addEventListener('pagehide', () => {
      alive = false;
      this.scopes = this.scopes.filter((s) => s !== scope);
      this.radarWindows.delete(w);
    });
  }

  // ------------------------------------------------------------ HUD

  private setOption<K extends keyof ScopeOptions>(k: K, v: ScopeOptions[K]) {
    this.scopes[0].setOption(k, v);
    this.tools?.syncOptions();
  }

  private syncLayers() {
    const o = this.scopes[0].opts;
    $('btn-vec').textContent = o.vectorMinutes ? 'VEC ' + o.vectorMinutes : 'VEC OFF';
    for (const [id, enabled] of Object.entries({ sid: o.showSids, star: o.showStars, air: o.showAirspace, mva: o.showMva, rings: o.showRings }))
      setPressed($('btn-' + id), enabled);
  }

  private setSpeed(speed: number) {
    this.warp = speed;
    for (const x of document.querySelectorAll('[data-warp]')) setPressed(x, Number(x.getAttribute('data-warp')) === speed);
    if (speed > 2) { this.stopBroadcast(); this.voices.stop(); }
  }

  private bindHud() {
    $('btn-pause').onclick = () => this.togglePause();
    $('btn-transcripts').onclick = () => this.transcripts.download();
    if (this.stt === 'local') $('ptt').title = 'Hold Space with an empty command line. Speech is recognised in this browser; audio never leaves the device.';
    document.querySelectorAll<HTMLButtonElement>('[data-warp]').forEach((b) => {
      setPressed(b, Number(b.dataset.warp) === this.warp);
      b.onclick = () => {
        const speed = Number(b.dataset.warp);
        if (this.crew) this.crew.send({ type: 'clock', speed });
        else this.setSpeed(speed);
      };
    });
    const tts = $('btn-tts');
    setPressed(tts, this.voices.enabled);
    tts.onclick = () => {
      this.voices.enabled = !this.voices.enabled;
      setPressed(tts, this.voices.enabled);
      if (!this.voices.enabled) { this.stopBroadcast(); this.voices.stop(); }
    };
    const voiceTitle = () => {
      tts.title = `Pilot voices: ${this.voices.describe()}`;
      const st = this.voices.neural.state;
      tts.textContent = st.kind === 'loading' ? `VOICE ${Math.round(st.fraction * 100)}%` : 'VOICE';
    };
    this.voices.onChange = voiceTitle;
    voiceTitle();
    const main = this.scopes[0];
    const vecSteps = [0, 1, 2, 3];
    $('btn-vec').onclick = () => {
      const next = vecSteps[(vecSteps.indexOf(main.opts.vectorMinutes) + 1) % vecSteps.length];
      this.setOption('vectorMinutes', next);
      $('btn-vec').textContent = next ? `VEC ${next}` : 'VEC OFF';
    };
    const toggle = (btn: string, key: 'showSids' | 'showStars' | 'showAirspace' | 'showMva' | 'showRings') => {
      setPressed($(btn), main.opts[key]);
      $(btn).onclick = () => {
        this.setOption(key, !main.opts[key]);
        setPressed($(btn), main.opts[key]);
      };
    };
    toggle('btn-sid', 'showSids');
    toggle('btn-star', 'showStars');
    toggle('btn-air', 'showAirspace');
    toggle('btn-mva', 'showMva');
    toggle('btn-rings', 'showRings');
    $('btn-help').onclick = () => this.toggleHelp();
    $('help-close').onclick = () => this.toggleHelp();
    $('btn-radar2').onclick = () => this.openRadar();
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-pop]')) {
      const pane = b.dataset.pop as Pane;
      b.onclick = () => (this.popups.has(pane) ? this.dock(pane) : this.popOut(pane));
    }
  }

  private staticHud() {
    const w = this.world;
    const st = w.airspace.stations;
    const deps = w.traffic.depInterval > 0 || !!w.vfr;
    const arrs = w.traffic.meanInterval > 0 || !!w.vfr;
    $('hud-station').textContent = arrs && deps ? `${ICAO} APP/DEP` : deps ? `${ICAO} DEP` : `${ICAO} APP`;
    const kv = (k: string, v: string) => `<span class="k">${k}</span><span class="v">${v}</span>`;
    const freqs: string[] = [];
    if (arrs) freqs.push(kv('APP', st.approach.freq));
    if (deps) freqs.push(kv('DEP N', st.departure.N.freq), kv('DEP S', st.departure.S.freq));
    if (w.local) {
      const code = w.local.station;
      $('hud-station').textContent = ICAO + ' ' + code;
      freqs.length = 0;
      if (code === 'APR') freqs.push(...Object.entries(st.apron).map(([id, a]) => kv(id, a.freq)));
      else if (code === 'DEL') freqs.push(kv('DEL', st.delivery.freq));
      else if (!w.local.linked)
        for (const id of w.arrivalRunways) {
          const r = w.airspace.runways.get(id)!;
          freqs.push(kv(sector(r), code === 'GRD' ? st.ground[sector(r)].freq : r.tower.freq));
        }
    }
    $('hud-freq').innerHTML = freqs.join('');
    this.freqCard();

    const rwy: string[] = [];
    if (arrs) rwy.push(kv('ARR', w.arrivalRunways.join(' ')));
    if (deps) rwy.push(kv('DEP', w.departureRunways.join(' ')));
    $('hud-rwy').innerHTML = rwy.join('');
    this.dynamicHud();
  }

  private broadcast?: SpeechSynthesisUtterance;

  private stopBroadcast() {
    if (!this.broadcast) return;
    this.broadcast = undefined;
    $('atis-play').textContent = 'Play ATIS';
    speechSynthesis.cancel();
  }

  private weatherHud() {
    const w = this.world, wx = w.weather;
    $('hud-atis').textContent = w.atis;
    $('hud-qnh').textContent = String(w.qnh);
    $('hud-tl').textContent = 'FL' + String(w.transitionLevel).padStart(3, '0');
    $('hud-wind').textContent = windText(w);
    const simulated = wx.mode !== 'steady' && w.conditions !== w.metar;
    $('hud-wx').hidden = !w.metar && !simulated;
    $('hud-wx-k').textContent = w.lvp ? 'LVP' : simulated ? 'SIM WX' : 'METAR';
    $('hud-metar').textContent = simulated ? skyReport(w) : w.conditions.raw.replace(/^[A-Z]{4}\s+/, '');
    $('hud-wx').title = w.metar ? 'Initial METAR ' + w.metar.raw : 'Generated weather';
    const panel = $('atis-panel');
    if (!panel.matches(':popover-open')) return;
    $('atis-report').textContent = wx.bulletin;
    $('atis-mode').textContent = wx.mode === 'steady' ? 'Conditions' : 'Simulated forecast · ' + wx.mode;
    $('atis-outlook').textContent = wx.outlook;
    $('atis-component').textContent = 'RWY ' + w.config + ' · ' + Math.round(Math.abs(wx.component)) +
      (wx.component < 0 ? ' kt tailwind' : ' kt headwind');
    const blockers = wx.pending ? w.changeBlockers() : [];
    $('atis-transition').textContent = !wx.pending
      ? 'Pause new traffic and finish current movements. The new direction opens after 90 clear seconds.'
      : blockers.length ? 'Waiting for ' + blockers.join(', ')
      : 'New traffic paused · switch in ' + Math.ceil(90 - (w.time - (wx.clearSince ?? w.time))) + ' s';
    $('atis-change').textContent = wx.pending ? 'Cancel change to ' + wx.pending : 'Plan change to ' + wx.opposite;
  }

  private lastAlert = '';
  private operationsAlert() {
    const w = this.world;
    const flight = w.aircraft.find(a => a.emergency && w.staffed(a) && a.control !== 'transferred');
    const emergency = flight?.emergency;
    const actions = flight ? assistance(flight) : [];
    const lines: string[] = [];
    if (w.weather.pending) lines.push('RWY ' + w.config + ' → ' + w.weather.pending + ' · new traffic paused · see ATIS');
    else if (w.weather.advisory) lines.push(w.weather.advisory + ' · see ATIS');
    if (emergency && flight) lines.push([
      emergency.severity, flight.callsign, emergency.reason.toUpperCase(), emergency.priority && 'PRIORITY ✓',
      emergency.services && 'SERVICES ✓',
    ].filter(Boolean).join(' · '));
    for (const [id, until] of w.ops?.inspections ?? []) lines.push('RWY ' + id + ' CLOSED · INSPECTION ' + Math.ceil(until - w.time) + 's');
    const key = lines.join('  /  ') + actions.map(([cmd]) => cmd).join();
    if (this.lastAlert === key) return;
    this.lastAlert = key;
    const bar = $('ops-alert');
    bar.hidden = !lines.length;
    bar.textContent = lines.join('  /  ');
    for (const [cmd, label] of actions) {
      const button = document.createElement('button');
      button.textContent = cmd;
      button.title = label;
      button.onclick = () => this.send(flight!.callsign + ' ' + cmd);
      bar.append(button);
    }
  }

  private dynamicHud() {
    this.weatherHud();
    this.operationsAlert();
    const s = this.world.score;
    $('hud-score').textContent = String(s.points);
    const radar = !this.world.local || this.world.local.linked;
    const stats: [string, number, boolean][] = [
      [['GRD', 'APR'].includes(this.world.local?.station ?? '') ? 'PARK' : 'LDG', s.landed, this.world.traffic.meanInterval > 0 || !!this.world.vfr],
      ['DEP', s.departed, this.world.traffic.depInterval > 0 || !!this.world.vfr],
      ['GA', s.goArounds, radar || this.world.local?.station === 'TWR'],
      ['LOS', s.losEvents, radar],
      ['WAKE', s.wakeEvents, radar],
      ['MSAW', s.msawEvents, radar],
      ['COL', s.collisions, true],
    ];
    $('hud-stats').innerHTML = stats
      .filter(([, , on]) => on)
      .map(
        ([k, v]) =>
          `<span class="stat${v && k !== 'LDG' && k !== 'DEP' ? ' bad' : ''}"><span class="k">${k}</span><span class="v">${v}</span></span>`,
      )
      .join('');
  }
}
