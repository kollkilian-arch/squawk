import { mmss } from '../../sim/predict';
import { RELEASE_CUTOFF_NM, type RunwayStatus } from '../../sim/runway-status';
import { surface } from '../../sim/surface';
import { dirVec, dist, type Vec } from '../../sim/geo';
import type { Airspace, RunwayEnd } from '../../sim/airspace';

/** Local radar references use the same coordinates as the pilot routes. */
export function drawTower(ctx: CanvasRenderingContext2D, as: Airspace, project: (p: Vec) => Vec, scale: number) {
  ctx.save();
  const origin = project({ x: 0, y: 0 });
  ctx.lineWidth = 1;
  ctx.font = 'bold 12px monospace';
  ctx.textBaseline = 'middle';
  for (const miles of [2, 5, 10]) {
    const radius = miles * scale;
    ctx.strokeStyle = '#1c3037';
    ctx.beginPath();
    ctx.arc(origin.x, origin.y, radius, 0, 2 * Math.PI);
    ctx.stroke();
    if (scale > 18) {
      ctx.fillStyle = '#597581';
      ctx.fillText(miles + ' NM', origin.x + 5, origin.y - radius - 8);
    }
  }
  function line(points: Vec[], color: string, dash: number[], close = false) {
    ctx.strokeStyle = color;
    ctx.setLineDash(dash);
    ctx.beginPath();
    for (const point of points) {
      const p = project(point);
      ctx.lineTo(p.x, p.y);
    }
    if (close) ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const zone of as.airspaces) {
    if (zone.kind === 'CTR') line(zone.poly, '#446572', [10, 4, 2, 4], true);
  }
  for (const [name, route] of as.vfr?.routes ?? []) {
    line(route, '#477a77', [3, 5]);
    const { x, y } = project(route[0]);
    ctx.strokeStyle = ctx.fillStyle = '#83c9bb';
    ctx.beginPath();
    ctx.moveTo(x, y - 6);
    ctx.lineTo(x + 6, y + 5);
    ctx.lineTo(x - 6, y + 5);
    ctx.closePath();
    ctx.stroke();
    ctx.textAlign = x < origin.x ? 'left' : 'right';
    ctx.fillText(name, x + (x < origin.x ? 11 : -11), y);
  }
  ctx.restore();
}

export function drawSurface(
  ctx: CanvasRenderingContext2D,
  runways: RunwayEnd[],
  all: Map<string, RunwayEnd>,
  project: (p: Vec) => Vec,
  scale: number,
  tower: boolean,
) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const trace = (path: Vec[]) => {
    const start = project(path[0]);
    ctx.moveTo(start.x, start.y);
    for (let i = 1; i < path.length; i++) {
      const p = project(path[i]);
      ctx.lineTo(p.x, p.y);
    }
  };
  const stroke = (path: Vec[], color: string, width: number) => {
    ctx.beginPath();
    trace(path);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  const pavement = (areas: typeof surface.aprons, fill: string, border: string) => {
    ctx.fillStyle = fill;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    for (const { rings } of areas) {
      ctx.beginPath();
      rings.forEach(trace);
      ctx.fill('evenodd');
      ctx.stroke();
    }
  };
  pavement(surface.aprons, '#242728', '#474c4e');
  const width = Math.max(1.5, (scale * 30) / 1852);
  // Outline the whole taxiway network before filling it so junctions stay open.
  if (scale > 95) {
    for (const t of surface.taxiways) stroke(t.path, '#868a89', width + 1.6);
  }
  for (const t of surface.taxiways) stroke(t.path, '#505558', width);
  if (scale > 240) {
    for (const t of surface.taxiways) stroke(t.path, t.colour === 'orange' ? '#d18b4d' : t.colour === 'blue' ? '#569bdb' : '#a39761', 0.85);
  }
  if (scale > 95) {
    for (const s of surface.parking) {
      stroke(s.path, '#737878', scale > 450 ? 1.25 : 0.75);
      const p = project(s.path.at(-1)!);
      ctx.fillStyle = s.name ? '#9fb5bd' : '#647881';
      const size = scale > 450 ? 4 : 2;
      ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
    }
  }
  pavement(surface.buildings, '#101214', '#697276');
  for (const r of runways) {
    if (tower) {
      ctx.setLineDash([6, 6]);
      const u = dirVec(r.course);
      stroke([{ x: r.thr.x - 6 * u.x, y: r.thr.y - 6 * u.y }, r.thr], '#72868c', 1);
      ctx.setLineDash([]);
      for (let nm = 1; nm <= 6; nm++) {
        const half = (nm % 3 ? 3 : 6) / scale;
        stroke([-half, half].map(d => ({
          x: r.thr.x - nm * u.x + d * u.y,
          y: r.thr.y - nm * u.y - d * u.x,
        })), '#84999f', 1);
      }
    }
    const a = project(r.thr);
    const b = project(all.get(r.opposite)!.thr);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const breadth = Math.max(5, (scale * 60) / 1852);
    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x));
    ctx.lineCap = 'butt';
    ctx.fillStyle = '#363a3c';
    ctx.strokeStyle = '#d1d6d5';
    ctx.fillRect(0, -breadth / 2, length, breadth);
    ctx.strokeRect(0, -breadth / 2, length, breadth);
    if (breadth >= 8) {
      ctx.fillStyle = '#d1d6d5';
      for (let i = 0; i < 8; i++) {
        const y = breadth * (i - 3.75) / 9;
        for (const x of [2, length - 2 - breadth])
          ctx.fillRect(x, y, breadth, breadth / 16);
      }
    }
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(breadth * 1.5, 0);
    ctx.lineTo(length - breadth * 1.5, 0);
    ctx.stroke();
    ctx.restore();
  }
  const occupied: { x: number; y: number; w: number; text: string }[] = [];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '11px ui-monospace, Menlo, monospace';
  function label(pos: Vec, text: string, color: string, dy = 0) {
    const { x, y: py } = project(pos),
      y = py + dy;
    const w = ctx.measureText(text).width / 2 + 3;
    if (
      occupied.some(
        (b) => (Math.abs(x - b.x) < w + b.w && Math.abs(y - b.y) < 14) || (text === b.text && Math.hypot(x - b.x, y - b.y) < 180),
      )
    )
      return;
    occupied.push({ x, y, w, text });
    ctx.fillStyle = '#050708e6';
    ctx.fillRect(x - w, y - 7, 2 * w, 14);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }
  for (const r of runways) {
    const u = dirVec(r.course);
    label({ x: r.thr.x - 19 * u.x / scale, y: r.thr.y - 19 * u.y / scale }, r.id, '#ffffff');
  }
  for (const h of surface.holding) {
    if (!h.runway && !h.name) continue;
    if (scale < 120) continue;
    const p = project(h.pos);
    ctx.fillStyle = h.runway ? '#ffa55b' : '#89d4cf';
    ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
    if (h.name) {
      const offset = /^[NS][2468]$/.test(h.name) ? 11 : -11;
      label(h.pos, h.name, h.runway ? '#ffcc9b' : '#89d4cf', offset);
    }
  }
  if (scale > 130) {
    for (const b of surface.buildings) {
      if (!b.name.startsWith('Terminal') && !b.name.startsWith('Hangar')) continue;
      const path = b.rings[0];
      const mid = path.reduce((p, q) => ({ x: p.x + q.x / path.length, y: p.y + q.y / path.length }), { x: 0, y: 0 });
      label(mid, b.name.replace('Terminal ', 'T').replace(' Satellit', ' SAT'), '#b6c8d6');
    }
    if (scale > 350) {
      for (const apron of surface.aprons) {
        if (!apron.name) continue;
        const path = apron.rings.flat();
        const mid = path.reduce((p, q) => ({ x: p.x + q.x / path.length, y: p.y + q.y / path.length }), { x: 0, y: 0 });
        label(mid, apron.name.replace('Ramp', 'Ramp ').replace('Flugzeug Enteisungsfläche', 'DA'), '#80b7ce');
      }
    }
    for (const t of namedWays) {
      if (scale < 350 && t.length < 0.16) continue;
      label(t.path[Math.floor(t.path.length / 2)], t.name, '#ffdf84');
    }
  }
  if (scale > 490) {
    for (const s of surface.parking) if (s.name) label(s.path.at(-1)!, s.name, '#c7e1ee', -10);
  }
  ctx.restore();
}

const namedWays = surface.taxiways
  .filter((t) => t.name)
  .map((t) => ({
    ...t,
    length: t.path.slice(1).reduce((sum, p, i) => sum + dist(p, t.path[i]), 0),
  }))
  .sort((a, b) => b.length - a.length);

// Nose points up in symbol coordinates. Rotate by true heading, including during pushback.
const aircraft = new Path2D('M0 -9 Q1.5 -9 1.5 -3 L8 1 V3 L1.5 0.8 L1 5 L4 7 V8 L0 7 L-4 8 V7 L-1 5 L-1.5 0.8 L-8 3 V1 L-1.5 -3 Q-1.5 -9 0 -9Z');
const approach = new Path2D('M0 -8 L6 6 L0 3 L-6 6 Z');

export function drawSurfaceTarget(
  ctx: CanvasRenderingContext2D, pos: Vec, heading: number, flying: boolean,
  heavy: boolean, color: string, selected: boolean,
) {
  ctx.save();
  ctx.translate(pos.x, pos.y);
  if (selected) {
    ctx.beginPath();
    ctx.arc(0, 0, heavy ? 14 : 12, 0, Math.PI * 2);
    ctx.strokeStyle = '#4fc3f7';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.rotate(heading * Math.PI / 180);
  if (heavy) ctx.scale(1.25, 1.25);
  const symbol = flying ? approach : aircraft;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#000';
  ctx.stroke(symbol);
  ctx.fillStyle = color;
  ctx.fill(symbol);
  ctx.restore();
}

export function drawRunwayOverlay(
  ctx: CanvasRenderingContext2D, statuses: RunwayStatus[], project: (p: Vec) => Vec, scale: number, flash: boolean,
) {
  for (const { runway, opposite, state } of statuses) {
    if (state === 'VACANT') continue;
    const a = project(runway.thr), b = project(opposite.thr);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const breadth = Math.max(5, (scale * 60) / 1852) + 5;
    const warning = state !== 'OCCUPIED';
    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x));
    ctx.strokeStyle = warning ? '#ff5050' : '#ffc246';
    ctx.fillStyle = warning ? (flash ? '#ff303080' : '#ff303030') : '#ffb22430';
    ctx.lineWidth = warning && flash ? 3 : 1.5;
    ctx.fillRect(-2, -breadth / 2, length + 4, breadth);
    ctx.strokeRect(-2, -breadth / 2, length + 4, breadth);
    ctx.restore();
  }
}

export function drawRunwayPanel(ctx: CanvasRenderingContext2D, statuses: RunwayStatus[], width: number, height: number, showCountdown: boolean) {
  ctx.save();
  ctx.font = 'bold 12px ui-monospace, Menlo, monospace';
  ctx.textBaseline = 'middle';
  const rows = statuses.map(({ runway, state, traffic, nextArrival, inspection }) => ({
    state, nextArrival,
    text: inspection ? runway.id + '  CLOSED  ' + mmss(inspection) : [runway.id, state.padEnd(9), ...traffic.map(ac => ac.callsign)].join('  ').trimEnd(),
  }));
  const rowHeight = showCountdown ? 42 : 22;
  const w = Math.min(width - 16, showCountdown ? 328 : Math.max(144, ...rows.map(row => ctx.measureText(row.text).width + 20)));
  const labelWidth = showCountdown ? w * 0.68 : w - 18;
  let y = height - 49 - rows.length * rowHeight;
  for (const { state, text, nextArrival } of rows) {
    const warning = state === 'CLOSED' || state === 'CONFLICT' || state === 'INCURSION';
    const color = warning ? '#ff5050' : state === 'OCCUPIED' ? '#ffc246' : '#92ada7';
    ctx.fillStyle = warning ? '#810f1a' : '#091014f5';
    ctx.fillRect(8, y, w, rowHeight - 1);
    ctx.fillStyle = color;
    ctx.fillRect(8, y, 3, rowHeight - 1);
    ctx.fillStyle = warning ? '#fff' : color;
    ctx.fillText(text, 19, y + 11, labelWidth);
    if (showCountdown) {
      const eta = nextArrival?.thresholdSeconds;
      const seconds = nextArrival?.releaseSeconds;
      const detail = nextArrival
        ? `${nextArrival.callsign.padEnd(8)} ${nextArrival.distanceNm.toFixed(1)} NM  ETA ${eta == null ? '—' : mmss(eta)}`
        : 'NO FINAL';
      ctx.fillStyle = warning ? '#fff' : '#c7dfec';
      ctx.fillText(detail, 19, y + 30, labelWidth);
      ctx.textAlign = 'right';
      ctx.fillStyle = warning ? '#fff' : '#9eb6c4';
      ctx.fillText(`DEP TO ${RELEASE_CUTOFF_NM} NM`, w, y + 11, w - labelWidth - 24);
      if (!warning && seconds != null) ctx.fillStyle = seconds <= 30 ? '#ffc246' : '#80e7ff';
      ctx.fillText(state === 'CLOSED' ? 'CLOSED' : seconds == null ? '—' : seconds === 0 ? 'CLOSED' : mmss(seconds), w, y + 30, w - labelWidth - 24);
      ctx.textAlign = 'left';
    }
    y += rowHeight;
  }
  ctx.restore();
}
