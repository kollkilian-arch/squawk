import { energy, gsAltitude, performance } from '../sim/aircraft';
import { mvaAt, runwayFrame, type Airspace } from '../sim/airspace';
import { angleDiff, DEG, dist } from '../sim/geo';
import type { Aircraft } from '../sim/types';

export function profile(as: Airspace, samples: Aircraft[]) {
  const a = samples[0];
  const r = as.runways.get(samples.at(-1)!.approach?.runway ?? a.expectedRunway)!;
  let miles = 0;
  let intercept;
  let mva;
  for (const [i, b] of samples.entries()) {
    const f = runwayFrame(r, b.pos);
    if (i) miles += dist(samples[i - 1].pos, b.pos);
    if (
      !intercept &&
      a.kind === 'arr' &&
      f.along > 0 &&
      (b.approach?.locCaptured || (Math.abs(f.xte) < 0.06 && Math.abs(angleDiff(b.track, r.course)) < 90))
    ) {
      intercept = {
        point: b,
        angle: Math.abs(angleDiff(b.track, r.course)),
        miles: miles + f.along,
        along: f.along,
        time: i,
      };
    }
    if (!mva && !b.approach?.locCaptured && !(b.kind === 'dep' && b.vs > 0)) {
      const floor = mvaAt(as, b.pos);
      if (floor && b.alt < floor - 50) mva = { floor, time: i };
    }
  }
  const last = samples.at(-1)!;
  const available = intercept?.miles ?? miles + dist(last.pos, r.thr);
  const radius = a.gs / (3600 * performance(a).turn * DEG);
  return { r, intercept, radius, mva, ...energy(a, r, available) };
}

export function drawProfile(
  canvas: HTMLCanvasElement,
  samples: Aircraft[],
  info: ReturnType<typeof profile>,
) {
  const c = canvas.getContext('2d')!;
  const { r, available } = info;
  const top = Math.max(samples[0].alt, samples[0].clearedAlt, r.faf.alt) + 1000;
  const x = (nm: number) => 300 - (295 * nm) / Math.max(available, 4);
  const y = (alt: number) => 87 - (80 * (alt - r.elevation)) / (top - r.elevation);
  c.fillStyle = '#0c171c';
  c.fillRect(0, 0, 305, 94);
  function line(color: string, points: number[][]) {
    c.strokeStyle = color;
    c.beginPath();
    for (const [a, b] of points) c.lineTo(a, b);
    c.stroke();
  }
  line('#879dad', [
    [0, y(samples[0].clearedAlt)],
    [300, y(samples[0].clearedAlt)],
  ]);
  line('#e4b56d', [
    [x(available), y(gsAltitude(r, available))],
    [300, y(gsAltitude(r, 0))],
  ]);
  line('#e4b56d', [
    [x(3), 87],
    [x(3), y(gsAltitude(r, 3))],
  ]);
  let left = available;
  line(
    '#7ee0a1',
    samples.map((a, i) => {
      if (i) left -= dist(samples[i - 1].pos, a.pos);
      return [x(left), y(a.alt)];
    }),
  );
}
