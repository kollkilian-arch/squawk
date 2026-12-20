import { surface } from '../../sim/surface';
import { dirVec, dist, type Vec } from '../../sim/geo';
import type { RunwayEnd } from '../../sim/airspace';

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
