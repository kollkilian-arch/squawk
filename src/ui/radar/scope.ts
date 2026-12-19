import { flFromAlt, sidLabel, trueToMag } from '../../sim/airspace';
import type { Vec } from '../../sim/geo';
import type { Aircraft, ControlState, Alerts } from '../../sim/types';
import type { World } from '../../sim/world';

/** What the radar "saw" on the last sweep. The display never reads live sim state between sweeps. */
interface Plot {
  id: string;
  callsign: string;
  pos: Vec;
  vel: Vec; // NM per minute (ground)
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
}

const C = {
  bg: '#141c26',
  tma: '#2c3a4a',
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
};

export interface ScopeOptions {
  vectorMinutes: number; // 0 = off
  showMva: boolean;
  showRings: boolean;
  showSids: boolean;
}

export class RadarScope {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private map = document.createElement('canvas');
  private mapDirty = true;
  private cam = { x: 0, y: 0, scale: 11 }; // px per NM
  private plots = new Map<string, Plot>();
  private history = new Map<string, Vec[]>();
  private labelOffsets = new Map<string, { dx: number; dy: number }>();
  private labelRects: { id: string; x: number; y: number; w: number; h: number }[] = [];
  private rbl: null | { a: Vec; b: Vec } = null;
  private drag: null | { mode: 'pan' | 'label' | 'rbl'; id?: string; sx: number; sy: number; ox: number; oy: number; moved: boolean } = null;
  private dpr = 1;
  private fitted = false;
  selectedId: string | null = null;
  opts: ScopeOptions = { vectorMinutes: 1, showMva: false, showRings: true, showSids: true };
  onSelect: (id: string | null) => void = () => {};

  constructor(
    canvas: HTMLCanvasElement,
    private world: World,
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    canvas.addEventListener('pointerdown', (e) => this.pointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.pointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.pointerUp(e));
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  setOption<K extends keyof ScopeOptions>(k: K, v: ScopeOptions[K]) {
    this.opts[k] = v;
    this.mapDirty = true;
  }

  private resize() {
    this.dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(r.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * this.dpr));
    this.map.width = this.canvas.width;
    this.map.height = this.canvas.height;
    this.mapDirty = true;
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

  /** Take a radar picture of the world (called every sweep, e.g. 4 s). */
  sweep() {
    const w = this.world;
    const tl = w.transitionLevel;
    const seen = new Set<string>();
    for (const ac of w.aircraft) {
      if (ac.done) continue;
      seen.add(ac.id);
      const hist = this.history.get(ac.id) ?? [];
      const prev = this.plots.get(ac.id);
      if (prev) {
        hist.unshift(prev.pos);
        if (hist.length > 6) hist.pop();
      }
      this.history.set(ac.id, hist);
      this.plots.set(ac.id, this.makePlot(ac, tl));
    }
    for (const id of [...this.plots.keys()]) {
      if (!seen.has(id)) {
        this.plots.delete(id);
        this.history.delete(id);
        this.labelOffsets.delete(id);
        if (this.selectedId === id) this.onSelect(null);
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
    if (ac.approach) assigned.push(ac.approach.locCaptured ? `LOC${ac.approach.runway}` : `ILS${ac.approach.runway}`);
    else if (ac.lateral.kind === 'heading' && ac.assignedHeadingMag !== null) assigned.push(`H${String(ac.assignedHeadingMag).padStart(3, '0')}`);
    else if (ac.lateral.kind === 'direct') assigned.push(`→${ac.lateral.fix}`);
    else if (ac.lateral.kind === 'hold') assigned.push(`HLD ${ac.lateral.fix}`);
    else if (ac.lateral.kind === 'route') assigned.push(ac.kind === 'dep' && ac.sid ? sidLabel(ac.sid) : ac.star);
    else if (ac.lateral.kind === 'missed') assigned.push('MISSED');
    if (ac.assignedSpeed !== null) assigned.push(`S${ac.assignedSpeed}`);
    return {
      id: ac.id,
      callsign: ac.callsign,
      pos: { ...ac.pos },
      vel: { x: Math.sin(rad) * nmPerMin, y: Math.cos(rad) * nmPerMin },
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
    ctx.fillStyle = C.bg;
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

    ctx.strokeStyle = C.tma;
    ctx.lineWidth = 1.5;
    poly(as.tma);
    ctx.stroke();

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
      if (t.config !== this.world.config) continue;
      poly(t.fixes.map((f) => as.fixes.get(f)!), false);
      ctx.stroke();
      t.fixes.forEach((f) => shown.add(f));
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
      this.drawHold(ctx, p, (h.inbound + as.magVar) % 360, h.turn);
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

  draw(realTimeMs: number) {
    if (this.mapDirty) this.drawMap();
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.map, 0, 0);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.font = '12px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'top';
    const flash = Math.floor(realTimeMs / 500) % 2 === 0;
    this.labelRects = [];

    for (const p of this.plots.values()) {
      const s = this.toScreen(p.pos);
      let col = p.control === 'assumed' ? C.assumed : p.control === 'transferred' ? C.transferred : C.incoming;
      if (p.control === 'incoming' && p.onFrequency && !flash) col = '#8a7430';
      if (p.alerts.msaw) col = C.msaw;
      if (p.alerts.stca || p.alerts.los || p.alerts.wake) col = C.stca;

      // History dots
      const hist = this.history.get(p.id) ?? [];
      hist.forEach((h, i) => {
        const hs = this.toScreen(h);
        ctx.fillStyle = C.history;
        ctx.globalAlpha = 0.55 - i * 0.08;
        ctx.fillRect(hs.x - 1.5, hs.y - 1.5, 3, 3);
      });
      ctx.globalAlpha = 1;

      // Speed vector
      if (this.opts.vectorMinutes > 0 && p.control !== 'transferred') {
        const e = this.toScreen({ x: p.pos.x + p.vel.x * this.opts.vectorMinutes, y: p.pos.y + p.vel.y * this.opts.vectorMinutes });
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(e.x, e.y);
        ctx.stroke();
      }

      // Target symbol
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      if (p.control === 'assumed') {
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
      const lines = this.labelLines(p);
      const off = this.labelOffsets.get(p.id) ?? { dx: 24, dy: -40 };
      const lx = s.x + off.dx;
      const ly = s.y + off.dy;
      const lw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 6;
      const lh = lines.length * 14 + 4;
      // Leader line to nearest label corner
      const ax = off.dx >= 0 ? lx : lx + lw;
      const ay = off.dy >= 0 ? ly : ly + lh;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(ax, ay);
      ctx.stroke();
      if (p.id === this.selectedId) {
        ctx.strokeStyle = C.select;
        ctx.strokeRect(lx - 1, ly - 1, lw + 2, lh + 2);
      }
      ctx.fillStyle = col;
      lines.forEach((l, i) => ctx.fillText(l, lx + 3, ly + 3 + i * 14));
      this.labelRects.push({ id: p.id, x: lx, y: ly, w: lw, h: lh });
    }

    if (this.rbl) {
      const { a, b } = this.rbl;
      const t = this.bearingTool(a, b);
      ctx.strokeStyle = C.select;
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = C.select;
      ctx.fillText(`${String(t.mag).padStart(3, '0')}° ${t.nm.toFixed(1)} NM`, b.x + 8, b.y + 4);
    }
  }

  private labelLines(p: Plot): string[] {
    const alert = p.alerts.los ? ' LOS' : p.alerts.stca ? ' STCA' : p.alerts.wake ? ' WAKE' : p.alerts.msaw ? ' MSAW' : '';
    const l1 = p.callsign + alert;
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
      const s = this.toScreen(pl.pos);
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
    this.canvas.setPointerCapture(e.pointerId);
    if (e.shiftKey) {
      this.drag = { mode: 'rbl', sx: p.x, sy: p.y, ox: 0, oy: 0, moved: true };
      this.rbl = { a: p, b: p };
      return;
    }
    const id = this.hitLabel(p) ?? this.hitTarget(p);
    if (id) {
      const off = this.labelOffsets.get(id) ?? { dx: 24, dy: -40 };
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
    if (this.drag.mode === 'rbl' && this.rbl) {
      this.rbl.b = p;
    } else if (this.drag.mode === 'label' && this.drag.id) {
      this.labelOffsets.set(this.drag.id, { dx: this.drag.ox + dx, dy: this.drag.oy + dy });
    } else if (this.drag.mode === 'pan') {
      this.cam.x = this.drag.ox - dx / this.cam.scale;
      this.cam.y = this.drag.oy + dy / this.cam.scale;
      this.mapDirty = true;
    }
  }

  private pointerUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    this.rbl = null;
    if (!d || d.moved) return;
    if (d.mode === 'label' && d.id) {
      if (e.button === 2) {
        // Right click cycles the label position around the target.
        const order = [{ dx: 24, dy: -40 }, { dx: 24, dy: 12 }, { dx: -90, dy: 12 }, { dx: -90, dy: -40 }];
        const cur = this.labelOffsets.get(d.id) ?? order[0];
        const i = order.findIndex((o) => o.dx === cur.dx && o.dy === cur.dy);
        this.labelOffsets.set(d.id, order[(i + 1) % order.length]);
      } else {
        this.onSelect(d.id);
      }
    } else {
      this.onSelect(null);
    }
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    const p = this.local(e);
    const before = this.toWorld(p);
    const f = Math.exp(-e.deltaY * 0.0015);
    this.cam.scale = Math.min(60, Math.max(2.5, this.cam.scale * f));
    const after = this.toWorld(p);
    this.cam.x += before.x - after.x;
    this.cam.y += before.y - after.y;
    this.mapDirty = true;
  }

  /** Magnetic bearing and distance between two screen points (range/bearing line, Shift+drag). */
  bearingTool(a: Vec, b: Vec) {
    const wa = this.toWorld(a);
    const wb = this.toWorld(b);
    const brg = (Math.atan2(wb.x - wa.x, wb.y - wa.y) * 180) / Math.PI;
    return { mag: Math.round(trueToMag(this.world.airspace, brg)) || 360, nm: Math.hypot(wb.x - wa.x, wb.y - wa.y) };
  }
}
