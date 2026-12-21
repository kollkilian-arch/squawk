import { runwayFrame } from '../sim/airspace';
import { dist } from '../sim/geo';
import { layout } from '../sim/surface';
import { pathLength } from '../sim/tower';
import type { Aircraft } from '../sim/types';
import { BASE_NM, CIRCUIT_KT, intention, vfrLeg } from '../sim/vfr';
import type { World } from '../sim/world';
import type { RadarForecast } from './radar-tools';

export function range(seconds: number, spread = 0.15) {
  return [Math.floor(seconds * (1 - spread)), Math.ceil(seconds * (1 + spread))] as const;
}

export function departureTimes(w: World, ac: Aircraft) {
  const f = ac.local!, p = w.tower.performance(ac);
  const rolling = f.phase === 'ROLL';
  const lined = rolling || f.phase === 'LINED';
  const taxi = f.phase === 'TAXI' ? pathLength(ac.pos, f.route) * 200 : 0;
  const from = taxi ? f.route.at(-1)! : ac.pos;
  const entry = lined ? 0 : pathLength(from, f.phase === 'ENTERING' ? f.route : p.lineup) *
    3600 / (f.takeoff === 'ITO' ? 18 : p.entrySpeed);
  const roll = Math.max(0, p.rotation - (rolling ? ac.gs : 0)) / (f.rollAcceleration ?? p.acceleration);
  const delay = rolling || f.takeoff ? 0 : w.radioStatus(ac).seconds + (ac.crew?.delay ?? 2) + 5;
  return { entry: range(entry), roll: range(roll, 0.1), total: range(delay + taxi + entry + roll) };
}

/** Seconds from threshold (or present rollout position) until clear of the runway. */
export function vacation(w: World, ac: Aircraft) {
  const r = w.airspace.runways.get(ac.expectedRunway)!;
  const f = ac.local!, map = layout(r, ac.type, f.alternateExit);
  const rolling = f.phase === 'ROLLOUT';
  const start = rolling ? ac.pos : r.thr;
  const path = rolling ? f.route : map.rollout;
  const turn = path[0] === map.rollout[0] ? dist(start, path[0]) : 0;
  const speed = f.exitSpeed ?? w.tower.performance(ac).exitSpeed;
  const seconds = turn * 7200 / ((rolling ? ac.gs : ac.type.app) + speed) +
    (pathLength(start, path) - turn) * 3600 / Math.min(speed, 25);
  return range(seconds, f.exitSpeed ? 0.12 : 0.22);
}

export function finalOrder(w: World, id: string, forecast?: RadarForecast) {
  const r = w.airspace.runways.get(id)!;
  const rows: { ac: Aircraft; label: string; eta?: number; provisional?: boolean }[] = [];
  for (const ac of w.aircraft) {
    if (ac.done || ac.expectedRunway !== id || ac.lateral.kind === 'missed') continue;
    const f = ac.local;
    if (!f) {
      const row = ac.kind === 'arr' && forecast?.arrivals().find(a => a.id === ac.id && a.runway === id);
      if (row) rows.push({ ac, label: 'IFR', eta: Math.max(0, row.eta + forecast!.time - w.time), provisional: row.provisional });
      continue;
    }
    const p = runwayFrame(r, ac.pos);
    if (['FINAL','LANDING'].includes(f.phase)) {
      rows.push({ ac, label: ac.vfr ? intention(ac) : f.phase === 'LANDING' ? 'LAND' : 'FINAL',
        eta: Math.max(0, p.along) * 3600 / Math.max(35, ac.gs) });
    } else if (ac.vfr && ['CIRCUIT','DOWNWIND'].includes(f.phase)) {
      const base = f.shortApproach ? 1.35 : BASE_NM;
      const end = f.air?.at(-1);
      const q = end ? runwayFrame(r, end) : p;
      const circuit = pathLength(ac.pos, f.air ?? []) + Math.max(0, base - q.along) + Math.abs(q.xte);
      const eta = circuit * 3600 / CIRCUIT_KT + Math.max(base, q.along) * 3600 / ac.type.app;
      rows.push({ ac, label: vfrLeg(ac) + ' ' + intention(ac), provisional: true,
        eta: f.orbit || (f.extended && !f.base) ? undefined : eta });
    }
  }
  return rows.sort((a,b) => (a.eta ?? Infinity) - (b.eta ?? Infinity));
}
