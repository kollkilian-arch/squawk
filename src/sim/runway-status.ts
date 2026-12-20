import { airborne } from './aerodrome';
import { runwayFrame, type RunwayEnd } from './airspace';
import { surface } from './surface';
import type { Aircraft } from './types';

export interface RunwayStatus {
  runway: RunwayEnd;
  opposite: RunwayEnd;
  state: 'VACANT' | 'OCCUPIED' | 'CONFLICT' | 'INCURSION';
  traffic: Aircraft[];
}

// Give the controller advance warning before the simulator's 1 NM go-around decision.
const SHORT_FINAL_NM = 2;
const stopBars = new Set(surface.holding.filter(h => h.runway).map(h => h.pos));
const HALF_WIDTH_NM = 30 / 1852;

export function runwayStatus(runway: RunwayEnd, opposite: RunwayEnd, aircraft: Aircraft[]): RunwayStatus {
  const occupants: Aircraft[] = [];
  const arrivals: Aircraft[] = [];
  const dx = opposite.thr.x - runway.thr.x;
  const dy = opposite.thr.y - runway.thr.y;
  const length = Math.hypot(dx, dy);
  let incursion = false;

  for (const ac of aircraft) {
    if (ac.done || !ac.local) continue;
    const { phase, route } = ac.local;
    if (phase === 'QUEUED' || phase === 'DONE') continue;
    const assigned = ac.expectedRunway === runway.id || ac.expectedRunway === opposite.id;
    if (airborne(ac)) {
      if (assigned && (phase === 'FINAL' || phase === 'LANDING')) {
        const end = ac.expectedRunway === runway.id ? runway : opposite;
        const { along, xte } = runwayFrame(end, ac.pos);
        if (along >= 0 && along <= SHORT_FINAL_NM && Math.abs(xte) < 0.1) arrivals.push(ac);
      }
      continue;
    }

    // Check pavement independently of the assignment so a wrong-runway entry is visible.
    const x = ac.pos.x - runway.thr.x, y = ac.pos.y - runway.thr.y;
    const along = x * dx + y * dy;
    const onPavement = along >= 0 && along <= dx * dx + dy * dy && Math.abs(x * dy - y * dx) <= HALF_WIDTH_NM * length;
    const authorized = assigned && ['ENTERING', 'LINED', 'ROLL', 'ROLLOUT'].includes(phase);
    // ENTERING can start while still taxiing to the hold. Count the protected segment
    // only once the holding point has been passed. Rollout lasts until vacated.
    const beforeHold = phase === 'ENTERING' && route.some(p => stopBars.has(p));
    if (onPavement || (authorized && !beforeHold)) {
      occupants.push(ac);
      if (!authorized) incursion = true;
    }
  }

  const conflict = occupants.length > 1 || (occupants.length > 0 && arrivals.length > 0);
  return {
    runway,
    opposite,
    state: incursion ? 'INCURSION' : conflict ? 'CONFLICT' : occupants.length ? 'OCCUPIED' : 'VACANT',
    traffic: [...occupants, ...(conflict ? arrivals : [])],
  };
}
