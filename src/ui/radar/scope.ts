import { RadarForecast, type Projection } from '../../game/radar-tools';
import type { Guidance } from '../../game/guidance';
import { intention, vfrLeg } from '../../sim/vfr';
import { runwayStatus, type RunwayStatus } from '../../sim/runway-status';
import { drawTower, drawSurface, drawSurfaceTarget, drawRunwayOverlay, drawRunwayPanel } from './surface';
import { surface } from '../../sim/surface';
import { airborne, clearedRoute, displayUnit, groundWait } from '../../sim/aerodrome';
import { flFromAlt, procLabel, trueToMag } from '../../sim/airspace';
import { approachZone, parallelDeviation } from '../../sim/parallel';
import { dirVec, dist, type Vec } from '../../sim/geo';
import { mmss, planToPoint, predictPath, roundMag, type PlanClearance } from '../../sim/predict';
import type { Aircraft, ControlState, Alerts } from '../../sim/types';
import type { World } from '../../sim/world';
import { CONFIGS } from '../../data/airport';

/** What the radar "saw" on the last sweep. The display never reads live sim state between sweeps. */
interface Plot {
  id: string;
  callsign: string;
  pos: Vec;
  heading: number;
  flying: boolean;
  knots: number;
  vel: Vec; // NM per minute (ground)
  altitudeFt: number;
  altLabel: string;
  trend: '↑' | '↓' | ' ';
  cfl: string;
  gs: string;
  type: string;
  wtc: string;
  assigned: string;
  control: ControlState;
  onFrequency: boolean;
  alerts: Alerts;
  emergency?: string;
  traffic?: string;
  mission?: string;
  radarLabel?: string[];
}

/** Does this view show the aircraft? Surface shows everything, Tower the airborne and its own ground traffic, Radar the airborne. */
export function visibleIn(view: 'surface' | 'tower' | 'radar', ac: Aircraft) {
  if (view === 'radar') return airborne(ac);
  if (view === 'tower') return airborne(ac) || ac.local?.owner === 'TWR';
  return true;
}

/** Which part of a label was clicked: opens that field's menu directly. */
export type LabelField = 'callsign' | 'level' | 'speed' | 'lateral';

const C = {
  bg: '#141c26',
  tma: '#2c3a4a',
  ctr: '#3b4f66',
  restricted: '#4a2f36',
  restrictedText: '#7a5560',
  airspaceText: '#4d6278',
  route: '#4fc3f7',
  routeText: '#9fdcf7',
  mva: '#3a3422',
  mvaText: '#6b5f3a',
  rings: '#1f2a37',
  runway: '#b9c4cf',
  centerline: '#4b5d70',
  fix: '#4a5b6d',
  fixText: '#5d7084',
  navaid: '#7d93a8',
  navaidText: '#8ea3b8',
  transition: '#33465a',
  sid: '#2f5752',
  sidText: '#4f7f78',
  hold: '#3d5166',
  history: '#9fb3c8',
  assumed: '#f2f6fa',
  incoming: '#ffd24a',
  transferred: '#66788a',
  stca: '#ff4d4d',
  msaw: '#ff9f40',
  select: '#4fc3f7',
  ruler: '#c8a6ff',
  preview: '#7ee0a1',
};

export interface ScopeOptions {
  historyDots: number;
  compact: boolean;
  vectorMinutes: number; // 0 = off
  showMva: boolean;
  showRings: boolean;
  showSids: boolean;
  showStars: boolean;
  showAirspace: boolean;
  showHolds?: boolean;
  showTrends?: boolean;
  showWake?: boolean;
  showNtz?: boolean;
  marks?: number;
}

/** One end of a ruler: an aircraft (follows it), a fix, or a point on the map. */
type Anchor = { ac: string } | { p: Vec; fix?: string };
interface Ruler {
  a: Anchor;
  b: Anchor;
}

const MAX_RULERS = 8;

/** The main scope, overview and pop-outs share one sampled DEP/ARR picture. */
export class RadarPicture {
  readonly plots = new Map<string, Plot>();
  readonly history = new Map<string, Vec[]>();
  lastSweep = -Infinity;
  forecast?: RadarForecast;
}

export class RadarScope {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private map = document.createElement('canvas');
  private mapDirty = true;
  private cam = { x: 0, y: 0, scale: 11 }; // px per NM
  private readonly radar: RadarPicture;
  private localPicture = new RadarPicture();
  private get picture() { return this.view === 'radar' ? this.radar : this.localPicture; }
  private get plots() { return this.picture.plots; }
  private get history() { return this.picture.history; }
  private runways: RunwayStatus[] = [];
  private runwayWarnings = new Set<string>();
  private labelOffsets = new Map<string, { dx: number; dy: number }>();
  private labelRects: { id: string; x: number; y: number; w: number; h: number }[] = [];
  /** Range/bearing rulers (Shift+drag), kept on the map until removed. */
  private rulers: Ruler[] = [];
  private draft: Ruler | null = null;
  /** A taxi route being built by typing or speaking, shown while the clearance is incomplete. */
  guidance: Guidance = {};
  probe?: { current: Projection; proposed?: Projection };
  get forecast() { return this.radar.forecast; }

  locate(id: string) {
    const plot = this.plots.get(id);
    if (!plot) return;
    this.onSelect(id);
    this.wantView = null;
    this.cam.x = plot.pos.x;
    this.cam.y = plot.pos.y;
    this.mapDirty = true;
  }
  private taxiPreview: { path: Vec[]; label: string; bad: boolean } | null = null;
  /** Predicted path of a clearance being considered (hovering a heading or direct-to in the menu). */
  private preview: { id: string; clr: PlanClearance; path: Vec[] } | null = null;
  private drag: null | { mode: 'pan' | 'label' | 'ruler'; id?: string; sx: number; sy: number; ox: number; oy: number; moved: boolean } = null;
  private dpr = 1;
  private fitted = false;
  /** A small overview: targets only, no labels, no interaction of its own. */
  private mini = false;
  selectedId: string | null = null;
  opts: ScopeOptions = { showHolds: true, marks: 0, showTrends: false, showWake: false, compact: false, historyDots: 6, vectorMinutes: 1, showMva: false, showRings: true, showSids: true, showStars: true, showAirspace: true };
  onSelect: (id: string | null) => void = () => {};
  /** Right-click on a target or label (field = the label line under the cursor). */
  onContext: (id: string, field: LabelField | null, e: MouseEvent) => void = () => {};
  /** A click on a taxiway (Surface and Tower views). Return true if it was used, for example to extend a taxi route. */
  onTaxiway: (name: string, e: PointerEvent) => boolean = () => false;
  /** Left-click on the level, speed or clearance line of a selected label. */
  onField: (id: string, field: LabelField, e: MouseEvent) => void = () => {};
  /** The window this scope lives in (the main window or a pop-out). */
  readonly win: Window;

  view:'surface'|'tower'|'radar'='radar';
  setMode(view:RadarScope['view']) {
    if (view !== this.view) {
      this.localPicture = new RadarPicture();
      this.runwayWarnings.clear();
      this.runways = [];
    }
    this.view=view;
    if(view==='radar') this.setView({x:0,y:0},100);
    else if (view === 'tower') {
      const offset = this.world.local?.linked ? 5 : 2;
      if (this.world.airspace.vfr) this.setView({ x: 0, y: 0 }, 19);
      else this.setView({ x: this.world.config === CONFIGS[0] ? offset : -offset, y: 0 }, this.world.local?.linked ? 26 : 18);
    }
    else this.setView({x:0,y:0},3.8);
    this.sweep();
  }

  constructor(
    canvas: HTMLCanvasElement,
    private world: World,
    { interactive = true, mini = false, radar = new RadarPicture() }: { interactive?: boolean; mini?: boolean; radar?: RadarPicture } = {},
  ) {
    this.radar = radar;
    this.canvas = canvas;
    this.mini = mini;
    this.win = canvas.ownerDocument.defaultView ?? window;
    this.ctx = canvas.getContext('2d')!;
    new (this.win as Window & typeof globalThis).ResizeObserver(() => this.resize()).observe(canvas);
    if(mini) {
      this.setMode('radar');
      this.setView({ x: 0, y: 0 }, 64);
    } else if(world.local) this.setMode(world.local.station==='TWR'?'tower':world.local.linked&&!world.traffic.depInterval?'radar':'surface');
    this.resize();
    if (!interactive) return;
    canvas.addEventListener('pointerdown', (e) => this.pointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.pointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.pointerUp(e));
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  applyOptions(options: ScopeOptions) {
    this.opts = { ...options };
    this.mapDirty = true;
  }

  setOption<K extends keyof ScopeOptions>(k: K, v: ScopeOptions[K]) {
    this.opts[k] = v;
    this.mapDirty = true;
  }

  /** Centre and scale, e.g. to put a second scope on the finals. */
  setView(center: Vec, nmAcross: number) {
    this.wantView = { center, nmAcross };
    this.applyView();
  }

  /** A requested view is kept through window resizes until the user pans or zooms. */
  private wantView: { center: Vec; nmAcross: number } | null = null;

  private applyView() {
    if (!this.wantView) return;
    const r = this.canvas.getBoundingClientRect();
    const { center, nmAcross } = this.wantView;
    const surface = this.view === 'surface';
    const scale = surface ? Math.min(r.width / nmAcross, r.height / 2.35) : Math.min(r.width, r.height) / nmAcross;
    this.cam = { x: center.x, y: center.y, scale: Math.max(1, scale) };
    this.fitted = true;
    this.mapDirty = true;
  }

  private resize() {
    this.dpr = this.win.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(r.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * this.dpr));
    this.map.width = this.canvas.width;
    this.map.height = this.canvas.height;
    this.mapDirty = true;
    this.applyView();
    if (!this.fitted && r.width > 50 && r.height > 50) {
      // First layout: fit the sector (≈ 48 NM around the field, where arrivals appear) into the view.
      this.cam.scale = Math.min(r.width, r.height) / (2 * 48);
      this.fitted = true;
    }
  }

  private get w() {
    return this.canvas.width / this.dpr;
  }
  private get h() {
    return this.canvas.height / this.dpr;
  }

  toScreen(p: Vec): Vec {
    return { x: this.w / 2 + (p.x - this.cam.x) * this.cam.scale, y: this.h / 2 - (p.y - this.cam.y) * this.cam.scale };
  }

  toWorld(s: Vec): Vec {
    return { x: (s.x - this.w / 2) / this.cam.scale + this.cam.x, y: -(s.y - this.h / 2) / this.cam.scale + this.cam.y };
  }

  // ------------------------------------------------------------ sweep

  /** Called after each simulated second, including catch-up steps at higher speeds. */
  sweep() {
    const w = this.world;
    const picture = this.picture;
    const interval = this.view === 'radar' ? 4 : 1;
    if (w.time - picture.lastSweep < interval) return;
    picture.lastSweep = w.time;
    // Monitor all traffic, including targets filtered out of the Tower view.
    this.runwayWarnings.clear();
    this.runways = this.view === 'radar' ? [] : w.arrivalRunways.map(id => {
      const runway = w.airspace.runways.get(id)!;
      const status = runwayStatus(runway, w.airspace.runways.get(runway.opposite)!, w.aircraft);
      const until = w.tower.closed(id);
      if (until && status.state !== 'INCURSION' && status.state !== 'CONFLICT') {
        status.state = 'CLOSED';
        status.inspection = Math.ceil(until - w.time);
      }
      if (status.state === 'INCURSION' || status.state === 'CONFLICT') {
        for (const ac of status.traffic) this.runwayWarnings.add(ac.id);
      }
      return status;
    });
    const tl = w.transitionLevel;
    const seen = new Set<string>();
    for (const ac of w.aircraft) {
      if(ac.done || ac.local?.phase==='QUEUED' || ac.local?.phase==='DONE') continue;
      if (!this.runwayWarnings.has(ac.id)) {
        if (w.local?.linked ? !visibleIn(this.view, ac) : ac.local && !ac.onFrequency) continue;
      }
      seen.add(ac.id);
      const hist = this.history.get(ac.id) ?? [];
      const prev = this.plots.get(ac.id);
      if (prev) {
        hist.unshift(prev.pos);
        if (hist.length > 6) hist.pop();
      }
      this.history.set(ac.id, hist);
      const plot = this.makePlot(ac, tl);
      if (this.view === 'radar') plot.radarLabel = this.labelLines(plot);
      this.plots.set(ac.id, plot);
    }
    if (this.view === 'radar') picture.forecast = new RadarForecast(w, w.aircraft.filter(a => seen.has(a.id)));
    for (const id of [...this.plots.keys()]) {
      if (!seen.has(id)) {
        this.plots.delete(id);
        this.history.delete(id);
        this.labelOffsets.delete(id);
        if (this.selectedId === id && !w.get(id)) this.onSelect(null);
      }
    }
  }

  private makePlot(ac: Aircraft, tl: number): Plot {
    const w = this.world;
    const fl = flFromAlt(ac.alt, w.qnh);
    const altLabel = fl >= tl ? String(Math.round(fl)).padStart(3, '0') : `A${String(Math.round(ac.alt / 100)).padStart(2, '0')}`;
    const cfl = ac.clearedIsFL && ac.clearedFL !== null ? String(ac.clearedFL).padStart(3, '0') : `A${String(Math.round(ac.clearedAlt / 100)).padStart(2, '0')}`;
    const rad = (ac.track * Math.PI) / 180;
    const nmPerMin = ac.gs / 60;
    const assigned: string[] = [];
    const deviation = parallelDeviation(ac, w.airspace);
    if (deviation) assigned.push(deviation === 'NTZ' ? 'NTZ' : 'PARALLEL DEV');
    if (ac.approach) assigned.push(ac.approach.locCaptured ? `LOC${ac.approach.runway}` : `ILS${ac.approach.runway}`);
    else if (ac.lateral.kind === 'heading' && ac.assignedHeadingMag !== null) assigned.push(`H${String(ac.assignedHeadingMag).padStart(3, '0')}`);
    else if (ac.lateral.kind === 'direct') assigned.push(`→${ac.lateral.fix}`);
    else if (ac.lateral.kind === 'hold') assigned.push(`HLD ${ac.lateral.fix}`);
    else if (ac.lateral.kind === 'route') assigned.push(procLabel(this.world.airspace, ac).replace(' ', ''));
    else if (ac.lateral.kind === 'missed') assigned.push('MISSED');
    if (ac.assignedSpeed !== null) assigned.push('S'+ac.assignedSpeed+(ac.until?'@'+ac.until:''));
    if (ac.conditional) assigned.push('AT '+ac.conditional.after);
    if (ac.expedite) assigned.push('EXP');
    if (ac.eat) assigned.push('EAT '+ac.eat);
    if (this.view==='radar') {
      for (const q of w.flow.requests.values()) if (q.subject===ac.id && q.state==='accepted') assigned.push(q.action.toUpperCase());
    }
    return {
      id: ac.id,
      callsign: ac.callsign,
      emergency: ac.emergency?.severity,
      traffic: this.view === 'tower' ? w.ops?.traffic.get(ac.id) : undefined,
      mission: ac.vfr?.mission,
      pos: { ...ac.pos },
      heading: ac.hdg,
      flying: airborne(ac),
      knots: Math.round(ac.gs),
      vel: { x: Math.sin(rad) * nmPerMin, y: Math.cos(rad) * nmPerMin },
      altitudeFt: Math.round(ac.alt / 100) * 100,
      altLabel,
      trend: ac.vs > 300 ? '↑' : ac.vs < -300 ? '↓' : ' ',
      cfl,
      gs: String(Math.round(ac.gs / 10)).padStart(2, '0'),
      type: ac.type.icao,
      wtc: ac.type.wtc,
      assigned: assigned.join(' '),
      control: ac.control,
      onFrequency: ac.onFrequency,
      alerts: { ...ac.alerts },
    };
  }

  // ------------------------------------------------------------ drawing

  private drawMap() {
    const ctx = this.map.getContext('2d')!;
    const as = this.world.airspace;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.view === 'radar' ? C.bg : '#050708';
    ctx.fillRect(0, 0, this.w, this.h);
    const S = (p: Vec) => this.toScreen(p);

    const poly = (pts: Vec[], close = true) => {
      ctx.beginPath();
      pts.forEach((p, i) => {
        const s = S(p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      if (close) ctx.closePath();
    };

    if (this.view!=='radar') {
      const active = this.world.arrivalRunways.map((id) => as.runways.get(id)!);
      if (this.view === 'tower') drawTower(ctx, as, S, this.cam.scale);
      drawSurface(ctx, active, as.runways, S, this.cam.scale, this.view==='tower');
      this.mapDirty = false;
      return;
    }

    if (this.opts.showRings) {
      ctx.strokeStyle = C.rings;
      ctx.lineWidth = 1;
      const c = S({ x: 0, y: 0 });
      for (let r = 10; r <= 60; r += 10) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, r * this.cam.scale, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    if (this.opts.showMva) {
      ctx.font = '11px ui-monospace, Menlo, monospace';
      for (const m of as.mva) {
        ctx.strokeStyle = C.mva;
        ctx.setLineDash([4, 4]);
        poly(m.poly);
        ctx.stroke();
        ctx.setLineDash([]);
        const cx = m.poly.reduce((s, p) => s + p.x, 0) / m.poly.length;
        const cy = Math.max(...m.poly.map((p) => p.y)) - 3;
        const s = S({ x: cx - 20, y: cy });
        ctx.fillStyle = C.mvaText;
        ctx.fillText(`MVA ${m.alt / 100}`, s.x, s.y);
      }
    }

    if (this.opts.showAirspace) this.drawAirspaces(ctx, poly);

    if (this.mini) {
      ctx.strokeStyle = C.centerline;
      ctx.lineWidth = 1;
      for (const id of this.world.arrivalRunways) {
        const r = as.runways.get(id)!;
        const c = (r.course * Math.PI) / 180;
        poly([r.thr, { x: r.thr.x - Math.sin(c) * 20, y: r.thr.y - Math.cos(c) * 20 }], false);
        ctx.stroke();
      }
      ctx.strokeStyle = C.runway;
      ctx.lineWidth = 2;
      for (const [a, b] of as.runwayPairs) {
        poly([a.thr, b.thr], false);
        ctx.stroke();
      }
      this.mapDirty = false;
      return;
    }

    // Extended centrelines for arrival runways, ticks every NM, larger every 5 NM.
    for (const id of this.world.arrivalRunways) {
      const r = as.runways.get(id)!;
      const c = (r.course * Math.PI) / 180;
      const out = { x: -Math.sin(c), y: -Math.cos(c) };
      const nrm = { x: Math.cos(c), y: -Math.sin(c) };
      ctx.strokeStyle = C.centerline;
      ctx.lineWidth = 1;
      poly([r.thr, { x: r.thr.x + out.x * 20, y: r.thr.y + out.y * 20 }], false);
      ctx.stroke();
      for (let d = 1; d <= 20; d++) {
        const len = d % 5 === 0 ? 0.6 : 0.25;
        const p = { x: r.thr.x + out.x * d, y: r.thr.y + out.y * d };
        poly([{ x: p.x - nrm.x * len, y: p.y - nrm.y * len }, { x: p.x + nrm.x * len, y: p.y + nrm.y * len }], false);
        ctx.stroke();
      }
    }

    ctx.strokeStyle = C.runway;
    ctx.lineWidth = 3;
    for (const [a, b] of as.runwayPairs) {
      poly([a.thr, b.thr], false);
      ctx.stroke();
    }

    // RNAV transitions of the active runway configuration (dim), with published holds at the clearance limits.
    const shown = new Set<string>();
    ctx.strokeStyle = C.transition;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    for (const t of as.transitions.values()) {
      if (!this.opts.showStars || t.config !== this.world.config) continue;
      poly(t.fixes.map((f) => as.fixes.get(f)!), false);
      ctx.stroke();
      t.fixes.forEach((f) => shown.add(f));
    }
    // The STARs themselves: IAF → holding (OTT/MIQ), drawn finer so the CDO transition stays the dominant line.
    ctx.setLineDash([1, 5]);
    for (const t of as.transitions.values()) {
      if (!this.opts.showStars || t.config !== this.world.config || !t.starTo) continue;
      poly([as.fixes.get(t.entry)!, as.fixes.get(t.starTo)!], false);
      ctx.stroke();
      shown.add(t.starTo);
    }
    // SIDs off the departure runways of the active configuration (RNAV overlay tracks), labelled at the exit points.
    const quiet = new Set<string>();
    if (this.opts.showSids && this.world.traffic.depInterval > 0) {
      ctx.strokeStyle = C.sid;
      ctx.setLineDash([6, 4]);
      const deps = this.world.departureRunways;
      for (const sid of as.sids.values()) {
        if (!deps.includes(sid.runway)) continue;
        const rwy = as.runways.get(sid.runway)!;
        const der = as.runways.get(rwy.opposite)!.thr;
        poly([der, ...sid.legs.map((l) => as.fixes.get(l.fix)!)], false);
        ctx.stroke();
        sid.legs.forEach((l) => quiet.add(l.fix));
        shown.add(sid.exit);
      }
    }
    ctx.setLineDash([]);
    for (const [fix, h] of as.holds) {
      const p = as.fixes.get(fix);
      if (!p) continue;
      shown.add(fix);
      if (this.opts.showHolds !== false) this.drawHold(ctx, p, (h.inbound + as.magVar) % 360, h.turn);
    }
    for (const id of this.world.arrivalRunways) shown.add(as.runways.get(id)!.faf.fix);

    ctx.font = '10px ui-monospace, Menlo, monospace';
    for (const f of as.fixInfo.values()) {
      const isQuiet = !shown.has(f.name) && quiet.has(f.name);
      if (!shown.has(f.name) && !isQuiet && (f.type === 'wpt' || f.type === 'dme')) continue;
      const s = S(f.pos);
      ctx.strokeStyle = f.type === 'wpt' ? C.fix : C.navaid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (f.type === 'vor') {
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i;
          const x = s.x + Math.cos(a) * 5;
          const y = s.y + Math.sin(a) * 5;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
      } else if (f.type === 'ndb') {
        ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
      } else if (f.type === 'dme') {
        ctx.rect(s.x - 3, s.y - 3, 6, 6);
      } else if (f.type === 'faf') {
        ctx.moveTo(s.x - 4, s.y - 4);
        ctx.lineTo(s.x + 4, s.y + 4);
        ctx.moveTo(s.x + 4, s.y - 4);
        ctx.lineTo(s.x - 4, s.y + 4);
      } else {
        // waypoint / IAF: triangle (IAF filled)
        ctx.moveTo(s.x, s.y - 4);
        ctx.lineTo(s.x + 3.5, s.y + 2.5);
        ctx.lineTo(s.x - 3.5, s.y + 2.5);
        ctx.closePath();
        if (f.type === 'iaf') {
          ctx.fillStyle = C.navaid;
          ctx.fill();
        }
      }
      if (isQuiet) ctx.strokeStyle = C.sid;
      ctx.stroke();
      if (isQuiet) continue; // SID waypoints: symbol only, to keep the map readable
      ctx.fillStyle = f.type === 'wpt' ? C.fixText : C.navaidText;
      ctx.fillText(f.name, s.x + 6, s.y + 3);
    }

    // Scale bar
    ctx.strokeStyle = C.fixText;
    ctx.fillStyle = C.fixText;
    const px = 10 * this.cam.scale;
    ctx.beginPath();
    ctx.moveTo(16, this.h - 16);
    ctx.lineTo(16 + px, this.h - 16);
    ctx.stroke();
    ctx.fillText('10 NM', 16, this.h - 22);
    this.mapDirty = false;
  }

  /** Published airspace: TMA sectors (solid), CTRs (dashed), restricted and danger areas (red). Labels show class and limits. */
  private drawAirspaces(ctx: CanvasRenderingContext2D, poly: (pts: Vec[], close?: boolean) => void) {
    const as = this.world.airspace;
    ctx.font = '10px ui-monospace, Menlo, monospace';
    for (const a of as.airspaces) {
      const red = a.kind === 'R' || a.kind === 'D';
      ctx.strokeStyle = red ? C.restricted : a.kind === 'TMA' ? C.tma : C.ctr;
      ctx.lineWidth = a.kind === 'TMA' ? 1.5 : 1;
      ctx.setLineDash(a.kind === 'CTR' ? [5, 3] : red ? [3, 3] : a.kind === 'TMZ' || a.kind === 'RMZ' ? [1, 4] : []);
      poly(a.poly);
      ctx.stroke();
      if (red) {
        ctx.fillStyle = 'rgba(122, 40, 56, 0.08)';
        ctx.fill();
      }
    }
    ctx.setLineDash([]);
    // Labels (name, class, upper / lower limit), only when zoomed in enough to read them.
    if (this.cam.scale < 9) return;
    for (const a of as.airspaces) {
      if (a.kind === 'TMZ' || a.kind === 'RMZ') continue;
      // Published label position, else the vertex centroid.
      const c = a.label ?? a.poly.reduce((m, p) => ({ x: m.x + p.x / a.poly.length, y: m.y + p.y / a.poly.length }), { x: 0, y: 0 });
      const s = this.toScreen(c);
      ctx.fillStyle = a.kind === 'R' || a.kind === 'D' ? C.restrictedText : C.airspaceText;
      ctx.fillText(a.name, s.x + 4, s.y + 12);
      ctx.fillText(`${a.cls ? a.cls + '  ' : ''}${a.upper} / ${a.lower}`, s.x + 4, s.y + 24);
    }
  }

  /** Procedure of the selected aircraft: the part still to fly, bright, with fix names. */
  private drawSelectedRoute(ctx: CanvasRenderingContext2D) {
    const ac = this.forecast?.flights.get(this.selectedId ?? '');
    const p = this.selectedId ? this.plots.get(this.selectedId) : undefined;
    if (!ac || !p) return;
    const as = this.world.airspace;
    const names = this.procedureFixes(ac);
    if (!names.length) return;
    const pts = [p.pos, ...names.map((n) => as.fixes.get(n)!)];
    ctx.save();
    ctx.strokeStyle = C.route;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    pts.forEach((q, i) => {
      const s = this.toScreen(q);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    // Fix names drawn brighter over the map's own labels (same font and position).
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'alphabetic';
    for (const n of names) {
      const s = this.toScreen(as.fixes.get(n)!);
      ctx.fillStyle = C.bg;
      ctx.fillRect(s.x + 5, s.y - 6, ctx.measureText(n).width + 2, 12);
      ctx.fillStyle = C.routeText;
      ctx.fillText(n, s.x + 6, s.y + 3);
    }
    ctx.restore();
  }

  /** Fixes still ahead on the aircraft's current procedure or clearance. */
  private procedureFixes(ac: Aircraft): string[] {
    const as = this.world.airspace;
    const lat = ac.lateral;
    if (lat.kind === 'route') return lat.fixes.slice(lat.index);
    if (lat.kind === 'direct' || lat.kind === 'hold') {
      const proc = ac.kind === 'dep' && ac.sid ? as.sids.get(ac.sid)?.legs.map((l) => l.fix) : as.transitions.get(ac.star)?.fixes;
      const i = proc ? proc.indexOf(lat.fix) : -1;
      return i >= 0 && lat.kind === 'direct' ? proc!.slice(i) : [lat.fix];
    }
    if (lat.kind === 'missed') return [lat.fix];
    return [];
  }

  /** Racetrack holding pattern: 1-minute legs, inbound course true, turn direction from the AIP. */
  private drawHold(ctx: CanvasRenderingContext2D, fix: Vec, inbound: number, turn: 'L' | 'R') {
    const r = 1.5; // NM (≈ 180 kt standard-rate turn)
    const leg = 3.5; // NM
    const u = { x: Math.sin((inbound * Math.PI) / 180), y: Math.cos((inbound * Math.PI) / 180) };
    const side = turn === 'R' ? { x: u.y, y: -u.x } : { x: -u.y, y: u.x };
    const pts: Vec[] = [];
    const arc = (c: Vec, from: Vec) => {
      for (let i = 0; i <= 12; i++) {
        const a = (Math.PI * i) / 12;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        // rotate `from` (radius vector) about c by ±a
        const sgn = turn === 'R' ? -1 : 1;
        pts.push({ x: c.x + from.x * cos - sgn * from.y * sin, y: c.y + sgn * from.x * sin + from.y * cos });
      }
    };
    const c1 = { x: fix.x + side.x * r, y: fix.y + side.y * r };
    arc(c1, { x: -side.x * r, y: -side.y * r });
    const c2 = { x: c1.x - u.x * leg, y: c1.y - u.y * leg };
    arc(c2, { x: side.x * r, y: side.y * r });
    pts.push(fix);
    ctx.strokeStyle = C.hold;
    ctx.lineWidth = 1;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const s = this.toScreen(p);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.stroke();
  }

  private progress=1;
  private displayPosition(p:Plot) {
    const prev=this.history.get(p.id)?.[0];
    if (this.view === 'radar' || !prev || !this.world.local?.linked) return p.pos;
    return {x:prev.x+(p.pos.x-prev.x)*this.progress,y:prev.y+(p.pos.y-prev.y)*this.progress};
  }

  draw(realTimeMs: number, progress=1) {
    this.progress=progress;
    if (this.mapDirty) this.drawMap();
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.map, 0, 0);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.font = '12px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'top';
    const flash = Math.floor(realTimeMs / 500) % 2 === 0;
    this.labelRects = [];
    if (this.mini) return this.drawMini(ctx, flash);
    if (this.view==='radar') this.drawSelectedRoute(ctx);
    else {
      this.drawGuidance(ctx);
      drawRunwayOverlay(ctx, this.runways, p => this.toScreen(p), this.cam.scale, flash);
      const ac = this.world.get(this.selectedId);
      if (ac?.local) {
        // Only the route the pilot has been cleared along. Nothing is drawn for a flight with no clearance.
        const visual = this.view === 'tower' && ac.vfr && ['CIRCUIT', 'VFROUT'].includes(ac.local.phase);
        const path = visual ? ac.local.air ?? [] : clearedRoute(ac);
        if (path.length) {
          ctx.save();
          ctx.beginPath();
          const start = this.toScreen(ac.pos);
          ctx.moveTo(start.x, start.y);
          for (const pos of path) {
            const p = this.toScreen(pos);
            ctx.lineTo(p.x, p.y);
          }
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#59e4c3';
          ctx.stroke();
          ctx.restore();
          const via = !visual && ac.local.via?.length ? ac.local.via.join(' › ') : '';
          if (via) {
            const text = ac.callsign + '   ' + via + (ac.local.holdAt ? ' › ' + ac.local.holdAt.toLowerCase() : '');
            ctx.fillStyle = '#0c1824f2';
            ctx.fillRect(6, this.h - 43, ctx.measureText(text).width + 8, 20);
            ctx.fillStyle = '#59e4c3';
            ctx.fillText(text, 10, this.h - 39, this.w - 20);
          }
        }
      }
      ctx.fillStyle = '#0c1824f2';
      ctx.fillRect(6, this.h - 23, 268, 20);
      ctx.fillStyle = '#9db0bf';
      ctx.font = '11px ui-monospace, Menlo, monospace';
      ctx.fillText('© OpenStreetMap contributors · ODbL 1.0', 10, this.h - 19);
      ctx.font = '12px ui-monospace, Menlo, monospace';
    }

    if (this.view !== 'radar') this.drawTaxiPreview(ctx, false);

    const local = this.view !== 'radar';
    if (!local && !this.mini && this.forecast) this.drawPlanning(ctx,this.forecast);
    if (!local && this.probe) this.drawProbe(ctx);
    const targets = local ? Array.from(this.plots.values(), p => this.toScreen(this.displayPosition(p))) : [];
    for (const p of this.plots.values()) {
      const s = this.toScreen(this.displayPosition(p));
      if (local && (s.x < -12 || s.x > this.w + 12 || s.y < -12 || s.y > this.h + 12)) continue;
      let col = p.control === 'assumed' ? C.assumed : p.control === 'transferred' ? C.transferred : C.incoming;
      if (p.control === 'incoming' && p.onFrequency && !flash) col = '#8a7430';
      if (p.alerts.msaw) col = C.msaw;
      if (p.alerts.stca || p.alerts.los || p.alerts.wake || this.runwayWarnings.has(p.id)) col = C.stca;

      if (p.emergency) col = '#ff775d';
      else if (p.traffic) col = '#ffbd54';
      else if (p.mission === 'RESCUE') col = '#ffb482';

      // History dots
      const hist = this.history.get(p.id) ?? [];
      hist.forEach((h, i) => {
        if (!local && i >= this.opts.historyDots) return;
        const hs = this.toScreen(h);
        ctx.fillStyle = C.history;
        ctx.globalAlpha = 0.55 - i * 0.08;
        ctx.fillRect(hs.x - 1.5, hs.y - 1.5, 3, 3);
      });
      ctx.globalAlpha = 1;

      // Speed vector
      if (this.view === 'tower' && p.flying && (p.id === this.selectedId || p.emergency)) {
        const end = this.toScreen({ x: p.pos.x + p.vel.x / 2, y: p.pos.y + p.vel.y / 2 });
        ctx.save();
        ctx.strokeStyle = col;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
        ctx.restore();
      }
      if (this.view==='radar' && this.opts.vectorMinutes > 0 && p.control !== 'transferred') {
        const e = this.toScreen({ x: p.pos.x + p.vel.x * this.opts.vectorMinutes, y: p.pos.y + p.vel.y * this.opts.vectorMinutes });
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(e.x, e.y);
        ctx.stroke();
      }

      ctx.strokeStyle = col;
      ctx.lineWidth = local ? 1 : 1.5;
      if (local) {
        const symbol = col === C.assumed ? (p.flying ? '#77eaff' : '#67ff90') : col;
        drawSurfaceTarget(ctx, s, p.heading, p.flying, p.wtc === 'H' || p.wtc === 'J', symbol, p.id === this.selectedId);
      } else if (p.control === 'assumed') {
        ctx.strokeRect(s.x - 4, s.y - 4, 8, 8);
      } else {
        ctx.beginPath();
        ctx.moveTo(s.x, s.y - 5);
        ctx.lineTo(s.x + 5, s.y);
        ctx.lineTo(s.x, s.y + 5);
        ctx.lineTo(s.x - 5, s.y);
        ctx.closePath();
        ctx.stroke();
      }

      // Label
      const full = p.radarLabel ?? this.labelLines(p);
      const label = !local && this.opts.compact && p.id !== this.selectedId && !p.emergency &&
        !Object.values(p.alerts).some(Boolean) ? full.slice(0, 2) : full;
      const lines = p.emergency ? [p.emergency, ...label] : p.traffic ? [...label, 'TRAFFIC ' + p.traffic] : label;
      const lw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 6;
      const lh = lines.length * 14 + 4;
      const off = this.labelOffsets.get(p.id) ?? (local
        ? this.surfaceOffset(s, lw, lh, targets)
        : { dx: 24, dy: -40 });
      const lx = s.x + off.dx;
      const ly = s.y + off.dy;
      const ax = off.dx >= 0 ? lx : lx + lw;
      const ay = off.dy >= 0 ? ly : ly + lh;
      const gap = local ? Math.min(1, 11 / Math.hypot(ax - s.x, ay - s.y)) : 0;
      ctx.beginPath();
      ctx.moveTo(s.x + gap * (ax - s.x), s.y + gap * (ay - s.y));
      ctx.lineTo(ax, ay);
      ctx.stroke();
      if (this.view!=='radar') {
        ctx.fillStyle = '#020404e6';
        ctx.fillRect(lx, ly, lw, lh);
      }
      if (p.id === this.selectedId) {
        ctx.strokeStyle = C.select;
        ctx.strokeRect(lx - 1, ly - 1, lw + 2, lh + 2);
      }
      ctx.fillStyle = col;
      lines.forEach((l, i) => ctx.fillText(l, lx + 3, ly + 3 + i * 14));
      this.labelRects.push({ id: p.id, x: lx, y: ly, w: lw, h: lh });
    }

    if (this.view !== 'radar') this.drawTaxiPreview(ctx, true);
    if (local || !this.probe || this.preview) this.drawPreview(ctx);
    for (const r of this.rulers) this.drawRuler(ctx, r);
    if (this.draft) this.drawRuler(ctx, this.draft);
    if (local) {
      const showCountdown = this.view === 'tower' || this.world.controllers?.position === 'APR/GRD/TWR';
      drawRunwayPanel(ctx, this.runways, this.w, this.h, showCountdown);
    }
  }

  private drawMini(ctx: CanvasRenderingContext2D, flash: boolean) {
    for (const p of this.plots.values()) {
      const s = this.toScreen(this.displayPosition(p));
      let col = p.control === 'assumed' ? C.assumed : p.control === 'transferred' ? C.transferred : C.incoming;
      if (p.control === 'incoming' && p.onFrequency && !flash) col = '#8a7430';
      if (p.alerts.msaw) col = C.msaw;
      if (p.alerts.stca || p.alerts.los || p.alerts.wake) col = C.stca;
      ctx.fillStyle = col;
      ctx.fillRect(s.x - 2, s.y - 2, 4, 4);
      if (p.id !== this.selectedId) continue;
      ctx.strokeStyle = C.select;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = '11px ui-monospace, Menlo, monospace';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = C.select;
      ctx.fillText(p.callsign, Math.min(s.x + 10, this.w - ctx.measureText(p.callsign).width - 4), Math.max(12, s.y - 6));
    }
  }

  /** The aircraft under a click or pointer, if any (generous radius, for the small overview). */
  pick(e: MouseEvent): string | null {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    let best: string | null = null;
    let nearest = 12;
    for (const p of this.plots.values()) {
      const s = this.toScreen(this.displayPosition(p));
      const d = Math.hypot(s.x - x, s.y - y);
      if (d < nearest) {
        nearest = d;
        best = p.id;
      }
    }
    return best;
  }

  private surfaceOffset(s: Vec, w: number, h: number, targets: Vec[]) {
    let fallback: { dx: number; dy: number } | undefined;
    for (const distance of [12, 12 + h, 12 + 2 * h]) {
      for (const dy of [-distance - h, distance]) {
        for (const dx of [20, -20 - w]) {
          const x = s.x + dx, y = s.y + dy;
          if (x < 2 || x + w > this.w - 2 || y < 2 || y + h > this.h - 2) continue;
          fallback ??= { dx, dy };
          if (this.labelRects.some(r => x < r.x + r.w + 3 && x + w + 3 > r.x && y < r.y + r.h + 3 && y + h + 3 > r.y)) continue;
          if (targets.some(t => Math.abs(t.x - x - w / 2) < w / 2 + 11 && Math.abs(t.y - y - h / 2) < h / 2 + 11)) continue;
          return { dx, dy };
        }
      }
    }
    return fallback ?? { dx: 20, dy: -12 - h };
  }

  private labelLines(p: Plot): string[] {
    const ac = this.world.get(p.id);
    if (ac?.local) {
      const f = ac.local;
      const unit = f.linked ? displayUnit(ac) + ' ' : '';
      if (this.view === 'tower' && airborne(ac)) {
        const leg = f.behind ? 'FOLLOW ' + f.behind.callsign : ac.vfr ? vfrLeg(ac) : f.phase;
        const intent = ac.vfr ? ' ' + intention(ac) : '';
        return [
          p.callsign + ' ' + unit + ac.expectedRunway,
          p.altitudeFt + 'FT' + p.trend + ' ' + p.knots + 'KT',
          p.type + ' ' + (f.pending ? f.pending + '…' : leg) + intent,
        ];
      }
      if (f.behind) return [p.callsign + ' ' + ac.expectedRunway, 'BEHIND ' + f.behind.callsign];
      const status = [f.stand, f.phase === 'ENTRY' ? f.entry : f.intersection, groundWait(f, this.world.time) ?? (f.pending ? f.pending + '…' : f.phase)].filter(Boolean).join(' ');
      const lines = [p.callsign + ' ' + unit + ac.expectedRunway,
        f.phase === 'MISSED' ? p.altitudeFt + 'FT' + p.trend + ' MISSED' : status];
      if (this.view !== 'radar') lines.splice(1, 0, p.type + ' ' + p.knots + 'KT');
      return lines;
    }
    const alert = p.alerts.los ? ' LOS' : p.alerts.stca ? ' STCA' : p.alerts.wake ? ' WAKE' : p.alerts.msaw ? ' MSAW' : '';
    const l1 = p.callsign + (ac&&this.world.local?.linked?' '+displayUnit(ac):'') + alert;
    const l2 = `${p.altLabel}${p.trend}${p.control === 'transferred' ? '' : ' ' + p.cfl}`;
    if (p.control === 'transferred') return [l1, l2];
    const l3 = `${p.gs} ${p.type}/${p.wtc}`;
    if (p.control === 'incoming') return [l1, l2, l3];
    return p.assigned ? [l1, l2, l3, p.assigned] : [l1, l2, l3];
  }

  // ------------------------------------------------------------ input

  private local(e: PointerEvent | WheelEvent): Vec {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private hitLabel(p: Vec) {
    for (let i = this.labelRects.length - 1; i >= 0; i--) {
      const r = this.labelRects[i];
      if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) return r.id;
    }
    return null;
  }

  private hitTarget(p: Vec) {
    let best: string | null = null;
    let bd = 10;
    for (const pl of this.plots.values()) {
      const s = this.toScreen(this.displayPosition(pl));
      const d = Math.hypot(s.x - p.x, s.y - p.y);
      if (d < bd) {
        bd = d;
        best = pl.id;
      }
    }
    return best;
  }

  private pointerDown(e: PointerEvent) {
    const p = this.local(e);
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Not an active pointer (e.g. a synthetic event): dragging still works inside the canvas.
    }
    if (e.shiftKey) {
      if (e.button === 2) {
        this.rulers = [];
        return;
      }
      const start = this.anchorAt(p, true);
      this.drag = { mode: 'ruler', sx: p.x, sy: p.y, ox: 0, oy: 0, moved: false };
      this.draft = { a: start, b: { p: this.toWorld(p) } };
      return;
    }
    const id = this.hitLabel(p) ?? this.hitTarget(p);
    if (id) {
      const rect = this.labelRects.find(r => r.id === id);
      const plot = this.plots.get(id);
      if (!plot) return;
      const target = this.toScreen(this.displayPosition(plot));
      const off = rect ? { dx: rect.x - target.x, dy: rect.y - target.y } : { dx: 24, dy: -40 };
      this.drag = { mode: 'label', id, sx: p.x, sy: p.y, ox: off.dx, oy: off.dy, moved: false };
    } else {
      this.drag = { mode: 'pan', sx: p.x, sy: p.y, ox: this.cam.x, oy: this.cam.y, moved: false };
    }
  }

  private pointerMove(e: PointerEvent) {
    if (!this.drag) return;
    const p = this.local(e);
    const dx = p.x - this.drag.sx;
    const dy = p.y - this.drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) this.drag.moved = true;
    if (!this.drag.moved) return;
    if (this.drag.mode === 'ruler' && this.draft) {
      this.draft.b = this.anchorAt(p, this.view === 'radar');
    } else if (this.drag.mode === 'label' && this.drag.id) {
      this.labelOffsets.set(this.drag.id, { dx: this.drag.ox + dx, dy: this.drag.oy + dy });
    } else if (this.drag.mode === 'pan') {
      this.wantView = null;
      this.cam.x = this.drag.ox - dx / this.cam.scale;
      this.cam.y = this.drag.oy + dy / this.cam.scale;
      this.mapDirty = true;
    }
  }

  private pointerUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (d?.mode === 'ruler') {
      const draft = this.draft;
      this.draft = null;
      if (d.moved && draft && this.rulerText(draft)) {
        this.rulers.push(draft);
        if (this.rulers.length > MAX_RULERS) this.rulers.shift();
      } else this.removeRulerAt({ x: d.sx, y: d.sy });
      return;
    }
    if (!d || d.moved) return;
    if (d.mode === 'label' && d.id) {
      const field = this.labelFieldAt(d.id, { x: d.sx, y: d.sy });
      if (e.button === 2) {
        this.onSelect(d.id);
        this.onContext(d.id, field, e);
      } else if (e.altKey) {
        this.rotateLabel(d.id);
      } else if (field && field !== 'callsign' && d.id === this.selectedId) {
        this.onField(d.id, field, e);
      } else {
        this.onSelect(d.id);
      }
    } else if (e.button !== 2) {
      const way = this.view !== 'radar' ? this.taxiwayAt({ x: d.sx, y: d.sy }) : null;
      if (way && this.onTaxiway(way, e)) return;
      this.onSelect(null);
    }
  }

  /** The named taxiway under a screen point, as it is written in a route ("W2", "M ORANGE"). */
  private taxiwayAt(p: Vec): string | null {
    let best: string | null = null;
    let nearest = 8;
    for (const t of surface.taxiways) {
      if (!t.name) continue;
      for (let i = 1; i < t.path.length; i++) {
        const a = this.toScreen(t.path[i - 1]);
        const b = this.toScreen(t.path[i]);
        const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
        const k = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len2)) : 0;
        const d = Math.hypot(p.x - (a.x + k * (b.x - a.x)), p.y - (a.y + k * (b.y - a.y)));
        if (d < nearest) {
          nearest = d;
          best = (t.name + (t.colour ? ' ' + t.colour : '')).toUpperCase();
        }
      }
    }
    return best;
  }

  /** Cycles the label position around the target. */
  rotateLabel(id: string) {
    const rect = this.labelRects.find(r => r.id === id);
    const plot = this.plots.get(id);
    if (this.view !== 'radar' && rect && plot) {
      const target = this.toScreen(this.displayPosition(plot));
      const above = rect.y < target.y;
      const right = rect.x > target.x;
      this.labelOffsets.set(id, { dx: above ? 20 : -20 - rect.w, dy: right ? 12 : -12 - rect.h });
      return;
    }
    const order = [{ dx: 24, dy: -40 }, { dx: 24, dy: 12 }, { dx: -90, dy: 12 }, { dx: -90, dy: -40 }];
    const cur = this.labelOffsets.get(id) ?? order[0];
    const i = order.findIndex((o) => o.dx === cur.dx && o.dy === cur.dy);
    this.labelOffsets.set(id, order[(i + 1) % order.length]);
  }

  /** Label line under a screen point: callsign, level, speed/type or clearance. */
  private labelFieldAt(id: string, p: Vec): LabelField | null {
    const r = this.labelRects.find((x) => x.id === id);
    if (!r || p.x < r.x || p.x > r.x + r.w || p.y < r.y || p.y > r.y + r.h) return null;
    const row = Math.floor((p.y - r.y - 3) / 14);
    return (['callsign', 'level', 'speed', 'lateral'] as const)[Math.max(0, Math.min(3, row))];
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    this.wantView = null;
    const p = this.local(e);
    const before = this.toWorld(p);
    const f = Math.exp(-e.deltaY * 0.0015);
    this.cam.scale = Math.min(this.view!=='radar' ? 4200 : 60, Math.max(2.5, this.cam.scale * f));
    const after = this.toWorld(p);
    this.cam.x += before.x - after.x;
    this.cam.y += before.y - after.y;
    this.mapDirty = true;
  }

  // ------------------------------------------------------------ rulers and planning

  /** Target symbols take priority over overlapping labels, then fixes and free points. */
  private anchorAt(p: Vec, allowLabel: boolean): Anchor {
    const id = this.hitTarget(p) ?? (allowLabel ? this.hitLabel(p) : null);
    if (id) return { ac: id };
    for (const f of this.world.airspace.fixInfo.values()) {
      const s = this.toScreen(f.pos);
      if (Math.hypot(s.x - p.x, s.y - p.y) < 8) return { p: f.pos, fix: f.name };
    }
    return { p: this.toWorld(p) };
  }

  /** World position of an anchor (aircraft: where the radar shows it). */
  private anchorPos(a: Anchor): Vec | null {
    if ('ac' in a) return this.plots.get(a.ac)?.pos ?? null;
    return a.p;
  }

  private removeRulerAt(p: Vec) {
    const i = this.rulers.findIndex((r) => {
      const a = this.anchorPos(r.a);
      const b = this.anchorPos(r.b);
      return a && b && segDist(p, this.toScreen(a), this.toScreen(b)) < 8;
    });
    if (i >= 0) this.rulers.splice(i, 1);
  }

  /** Readout of a ruler: from an aircraft, the heading to fly (wind-corrected) and time to go; otherwise bearing and distance. */
  rulerText(r: Ruler): string[] | null {
    const a = this.anchorPos(r.a);
    const b = this.anchorPos(r.b);
    if (!a || !b || ('ac' in r.a && 'ac' in r.b && r.a.ac === r.b.ac)) return null;
    const nm = dist(a, b);
    const ac = 'ac' in r.a ? (this.view === 'radar' ? this.forecast?.flights.get(r.a.ac) : this.world.get(r.a.ac)) : undefined;
    const to = 'fix' in r.b && r.b.fix ? ` ${r.b.fix}` : 'ac' in r.b ? ` ${this.plots.get(r.b.ac)?.callsign ?? ''}` : '';
    if (ac && !('ac' in r.b)) {
      const plan = planToPoint({ ...ac, pos: a }, this.world, b);
      return [`HDG ${pad3(plan.headingMag)}${to}`, `${nm.toFixed(1)} NM  ${mmss(plan.seconds)}`];
    }
    const brg = roundMag(trueToMag(this.world.airspace, (Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI));
    const lines = [pad3(brg) + '°' + to + '  ' + nm.toFixed(1) + ' NM'];
    if (this.view === 'radar' && 'ac' in r.a && 'ac' in r.b) {
      const cpa = this.forecast?.closest(r.a.ac, r.b.ac);
      if (cpa) {
        const when = cpa.opening ? 'OPENING' : cpa.time === 0 ? 'NOW' : '+' + mmss(cpa.time);
        lines.push((cpa.limited ? 'AT LIMIT ' : 'CPA ') + cpa.distance.toFixed(1) + ' NM  ' + when,
          'VERT ' + Math.round(cpa.vertical) + ' FT');
      }
    }
    return lines;
  }

  /** Heading the latest ruler from this aircraft asks for, to offer it in the menu. */
  rulerHeading(id: string): number | null {
    for (let i = this.rulers.length - 1; i >= 0; i--) {
      const r = this.rulers[i];
      if (!('ac' in r.a) || r.a.ac !== id || 'ac' in r.b) continue;
      const ac = this.view === 'radar' ? this.forecast?.flights.get(id) : this.world.get(id);
      const a = this.anchorPos(r.a);
      if (!ac || !a) return null;
      return planToPoint({ ...ac, pos: a }, this.world, r.b.p).headingMag;
    }
    return null;
  }

  clearRulers() {
    this.rulers = [];
  }

  private drawRuler(ctx: CanvasRenderingContext2D, r: Ruler) {
    const a = this.anchorPos(r.a);
    const b = this.anchorPos(r.b);
    const text = this.rulerText(r);
    if (!a || !b || !text) return;
    const sa = this.toScreen(a);
    const sb = this.toScreen(b);
    ctx.strokeStyle = C.ruler;
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(sa.x, sa.y);
    ctx.lineTo(sb.x, sb.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeRect(sb.x - 2.5, sb.y - 2.5, 5, 5);
    const w = Math.max(...text.map((t) => ctx.measureText(t).width)) + 8;
    const x = Math.max(4, Math.min(this.w - w, sb.x + 8));
    const y = Math.max(3, Math.min(this.h - text.length * 14 - 3, sb.y + 9));
    ctx.fillStyle = 'rgba(14, 20, 27, 0.85)';
    ctx.fillRect(x - 3, y - 2, w, text.length * 14 + 3);
    ctx.fillStyle = C.ruler;
    text.forEach((t, i) => ctx.fillText(t, x + 1, y + i * 14));
  }

  /** Show where an aircraft would fly with a clearance (null clears it). */
  setPreview(id: string | null, clr?: PlanClearance) {
    const ac = this.view === 'radar' ? this.forecast?.flights.get(id ?? '') : this.world.get(id);
    this.preview = ac && clr ? { id: ac.id, clr, path: predictPath(ac, this.world, clr) } : null;
  }

  setTaxiPreview(preview: { path: Vec[]; label: string; bad: boolean } | null) {
    this.taxiPreview = preview;
  }

  private drawTaxiPreview(ctx: CanvasRenderingContext2D, labelOnly: boolean) {
    const pv = this.guidance.taxi ?? this.taxiPreview;
    if (!pv || !pv.path.length) return;
    const pts = pv.path.map((p) => this.toScreen(p));
    const end = pts.at(-1)!;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (!labelOnly) {
      ctx.beginPath();
      pts.forEach((s, i) => (i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y)));
      ctx.strokeStyle = '#0c1824';
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = '#ffd24d';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.fillStyle = pv.bad ? '#ff5d5d' : '#ffd24d';
      ctx.beginPath();
      ctx.arc(end.x, end.y, 6, 0, Math.PI * 2);
      ctx.fill();
    } else if (pv.label) {
      ctx.font = '12px ui-monospace, Menlo, monospace';
      ctx.textBaseline = 'middle';
      const w = ctx.measureText(pv.label).width + 10;
      const x = Math.min(Math.max(4, end.x + 10), this.w - w - 4);
      const y = Math.min(Math.max(14, end.y - 16), this.h - 14);
      ctx.fillStyle = '#0c1824f2';
      ctx.fillRect(x, y - 10, w, 20);
      ctx.fillStyle = pv.bad ? '#ff8d8d' : '#ffe08a';
      ctx.fillText(pv.label, x + 5, y);
    }
    ctx.restore();
  }

  private drawGuidance(ctx: CanvasRenderingContext2D) {
    const { runway, hold } = this.guidance;
    if (!runway) return;
    const [start, end] = runway.map(p => this.toScreen(p));
    ctx.save();
    ctx.strokeStyle = '#4fc3f761';
    ctx.lineWidth = Math.max(6, this.cam.scale * 0.045);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    if (hold) {
      const p = this.toScreen(hold);
      ctx.strokeStyle = '#ffd24d';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawPlanning(ctx: CanvasRenderingContext2D, p: RadarForecast) {
    const {marks,showWake,showTrends,showNtz} = this.opts;
    ctx.save();
    ctx.font = '10px monospace';
    ctx.fillStyle = '#85b3c9';
    if (showNtz || p.ntzThreats.size) {
      const zone = approachZone(this.world.airspace, p.runways[0]);
      if (zone) {
        ctx.beginPath();
        for (const v of zone) {
          const s = this.toScreen(v);
          ctx.lineTo(s.x, s.y);
        }
        ctx.closePath();
        ctx.fillStyle = p.ntzThreats.size ? '#ffae5230' : '#85b3c91a';
        ctx.strokeStyle = p.ntzThreats.size ? '#ffae52' : '#668795';
        ctx.fill();
        ctx.stroke();
        const s = this.toScreen(zone[1]);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fillText('NTZ', s.x + 3, s.y - 5);
      }
    }
    for (const [id, intruder] of p.ntzThreats) {
      const target = this.toScreen(p.flights.get(id)!.pos);
      const source = this.toScreen(intruder.pos);
      ctx.strokeStyle = ctx.fillStyle = '#ffae52';
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(source.x, source.y);
      ctx.lineTo(target.x, target.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillText('NTZ TRAFFIC', target.x + 8, target.y + 23);
    }
    ctx.fillStyle = '#85b3c9';
    if (marks) for (const id of p.runways) {
      const r = this.world.airspace.runways.get(id)!;
      const u = dirVec(r.course);
      for (let d=marks;d<=20;d+=marks) {
        const s = this.toScreen({x:r.thr.x-u.x*d,y:r.thr.y-u.y*d});
        ctx.fillRect(s.x-1,s.y-3,2,6);
        if (marks*this.cam.scale>20) ctx.fillText(String(d),s.x+2,s.y-5);
      }
    }
    if (showWake) for (const row of p.arrivals()) {
      if (!row.required || row.spacing===undefined) continue;
      const s = this.toScreen(p.flights.get(row.id)!.pos);
      ctx.fillStyle = row.spacing<row.required?'#ffae52':'#85b3c9';
      ctx.fillText(row.spacing.toFixed(1)+'/'+row.required+' NM',s.x+6,s.y+19);
    }
    if (showTrends) for (const a of p.flights.values()) {
      const s=this.toScreen(a.pos);
      const change=p.speedChange(a.id);
      ctx.fillStyle='#85b3c9';
      ctx.fillText((change>0?'+':'')+change+' kt/10s '+Math.round(Math.abs(a.vs)/100)+(a.vs<0?'↓':a.vs>0?'↑':'–'),s.x+6,s.y+7);
    }
    ctx.restore();
  }

  private drawProbe(ctx: CanvasRenderingContext2D) {
    const { current, proposed } = this.probe!;
    ctx.save();
    const plot = (p: Projection, color: string, dash: number[]) => {
      const line = (start: number, end: number) => {
        ctx.beginPath();
        for (let t = start; t <= end; t++) {
          const point = this.toScreen(p.samples[t].pos);
          if (t === start) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        }
        ctx.stroke();
      };
      ctx.lineWidth = 2;
      ctx.strokeStyle = color;
      ctx.setLineDash(dash);
      line(0, p.samples.length - 1);
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      for (let t = 60; t < p.samples.length; t += 60) {
        const point = this.toScreen(p.samples[t].pos);
        ctx.fillRect(point.x - 2, point.y - 2, 4, 4);
      }
      const capture = p.samples.find(a=>a.approach?.locCaptured);
      if (capture && !p.samples[0].approach?.locCaptured) {
        const s=this.toScreen(capture.pos);
        ctx.beginPath();
        ctx.arc(s.x,s.y,6,0,Math.PI*2);
        ctx.stroke();
        ctx.fillText('LOC',s.x+8,s.y);
      }
      if (p.ntzAt !== undefined) {
        const s = this.toScreen(p.samples[p.ntzAt].pos);
        ctx.strokeStyle = ctx.fillStyle = '#ffae52';
        ctx.strokeRect(s.x - 4, s.y - 4, 8, 8);
        ctx.fillText('NTZ', s.x + 7, s.y);
      }
      for (const hit of p.conflicts) {
        ctx.strokeStyle = '#ffae52';
        ctx.lineWidth = 4;
        line(Math.max(0, hit.start - 1), hit.end);
        const other = this.plots.get(hit.id);
        if (!other) continue;
        const point = this.toScreen(other.pos);
        ctx.beginPath();
        ctx.lineWidth = 1.5;
        ctx.arc(point.x, point.y, 11, 0, Math.PI * 2);
        ctx.stroke();
      }
    };
    plot(current, '#adbcff', [3, 5]);
    if (proposed) plot(proposed, C.preview, [8, 4]);
    ctx.restore();
  }

  private drawPreview(ctx: CanvasRenderingContext2D) {
    const pv = this.preview ?? (this.view === 'radar' && this.guidance.path && this.selectedId
      ? { id: this.selectedId, path: this.guidance.path } : null);
    if (!pv || !this.plots.has(pv.id)) return;
    const pts = pv.path.map((p) => this.toScreen(p));
    const draft = !this.preview;
    if (draft) {
      const plot = this.plots.get(pv.id);
      if (!plot) return;
      pts[0] = this.toScreen(plot.pos);
    }
    ctx.save();
    ctx.strokeStyle = draft && this.guidance.warning ? '#ffad52' : C.preview;
    ctx.lineWidth = draft ? 2.5 : 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    pts.forEach((s, i) => (i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y)));
    ctx.stroke();
    ctx.setLineDash([]);
    // A dot every minute (path points are 5 s apart), labelled with the minutes.
    ctx.fillStyle = ctx.strokeStyle;
    for (let i = 12; i < pts.length; i += 12) {
      ctx.beginPath();
      ctx.arc(pts[i].x, pts[i].y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText(`${i / 12}'`, pts[i].x + 5, pts[i].y + 2);
    }
    ctx.restore();
  }
}

const pad3 = (n: number) => String(n).padStart(3, '0');

/** Distance from p to the segment a–b (screen px). */
function segDist(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
