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
  pavement(surface.aprons, '#233541', '#334754');
  const width = Math.max(1.25, (scale * 23) / 1852);
  for (const t of surface.taxiways) stroke(t.path, '#394e5c', width);
  if (scale > 240) {
    for (const t of surface.taxiways) stroke(t.path, t.colour === 'orange' ? '#d18b4d' : t.colour === 'blue' ? '#569bdb' : '#8e8962', 0.85);
  }
  if (scale > 95) {
    for (const s of surface.parking) {
      stroke(s.path, '#697c83', scale > 450 ? 1.25 : 0.75);
      const p = project(s.path.at(-1)!);
      ctx.fillStyle = s.name ? '#9fb5bd' : '#647881';
      const size = scale > 450 ? 4 : 2;
      ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
    }
  }
  pavement(surface.buildings, '#425463', '#607481');
  for (const r of runways) {
    if (tower) {
      ctx.setLineDash([6, 6]);
      const u = dirVec(r.course);
      stroke([{ x: r.thr.x - 6 * u.x, y: r.thr.y - 6 * u.y }, r.thr], '#45687d', 1);
      ctx.setLineDash([]);
    }
    const ends = [r.thr, all.get(r.opposite)!.thr];
    stroke(ends, '#627b8e', Math.max(5, (scale * 60) / 1852));
    ctx.setLineDash([8, 6]);
    stroke(ends, '#cadae5', 1);
    ctx.setLineDash([]);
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
    ctx.fillStyle = '#111f2be6';
    ctx.fillRect(x - w, y - 7, 2 * w, 14);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }
  for (const r of runways) {
    label(r.thr, r.id, '#e0f0ff', r.thr.y > 0 ? -14 : 14);
  }
  for (const h of surface.holding) {
    if (!h.runway && !h.name) continue;
    if (scale < 120) continue;
    const p = project(h.pos);
    ctx.fillStyle = h.runway ? '#fa987a' : '#89d4cf';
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
      label(t.path[Math.floor(t.path.length / 2)], t.name, '#d7c58d');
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
