import { airborne, clearOfRunway, pastEntry } from './aerodrome';
import { runwayFrame, type RunwayEnd } from './airspace';
import { DEG } from './geo';
import { surface } from './surface';
import type { Aircraft } from './types';

// Shared by the AI release check, arrival spacing and Tower countdown.
export const RELEASE_CUTOFF_NM = 6;

interface FinalArrival {
  callsign: string;
  distanceNm: number;
  thresholdSeconds: number | null;
  releaseSeconds: number | null;
}

export interface RunwayStatus {
  nextArrival: FinalArrival | null;
  runway: RunwayEnd;
  opposite: RunwayEnd;
  inspection?: number;
  state: 'CLOSED' | 'VACANT' | 'OCCUPIED' | 'CONFLICT' | 'INCURSION';
  traffic: Aircraft[];
}

// Give the controller advance warning before the simulator's 1 NM go-around decision.
const SHORT_FINAL_NM = 2;
const stopBars = new Set(surface.holding.filter(h => h.runway).map(h => h.pos));
const HALF_WIDTH_NM = 30 / 1852;

export function runwayStatus(runway: RunwayEnd, opposite: RunwayEnd, aircraft: Aircraft[]): RunwayStatus {
  let nextArrival: FinalArrival | null = null;
  const occupants: Aircraft[] = [];
  const arrivals: Aircraft[] = [];
  const dx = opposite.thr.x - runway.thr.x;
  const dy = opposite.thr.y - runway.thr.y;
  const length = Math.hypot(dx, dy);
  let incursion = false;

  for (const ac of aircraft) {
    if (ac.done) continue;
    // Include arrivals still with Approach, before their Tower handoff.
    if (
      ac.kind === 'arr' &&
      ac.approach?.runway === runway.id &&
      ac.approach.locEstablished &&
      (!ac.local || ac.local.phase === 'FINAL' || ac.local.phase === 'LANDING')
    ) {
      const { along } = runwayFrame(runway, ac.pos);
      if (along >= 0 && (!nextArrival || along < nextArrival.distanceNm)) {
        const closingKt = ac.gs * Math.cos((ac.track - runway.course) * DEG);
        const secondsTo = (nm: number) => {
          if (along <= nm) return 0;
          return closingKt > 1 ? Math.round(((along - nm) * 3600) / closingKt) : null;
        };
        nextArrival = {
          callsign: ac.callsign,
          distanceNm: along,
          thresholdSeconds: secondsTo(0),
          releaseSeconds: secondsTo(RELEASE_CUTOFF_NM),
        };
      }
    }
    if (!ac.local) continue;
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
    const authorized = assigned && ['ENTERING', 'LINED', 'ROLL', 'ROLLOUT'].includes(phase) && !clearOfRunway(runway, ac);
    // ENTERING can start while still taxiing to the hold. Count the protected segment
    // only once the holding point has been passed. Rollout lasts until vacated.
    const beforeHold = phase === 'ENTERING' && route.some(p => stopBars.has(p));
    if (onPavement || (authorized && !beforeHold)) {
      occupants.push(ac);
      if (!authorized) incursion = true;
    }
  }

  // Two authorized occupants are expected during line-up behind a landing aircraft.
  const behind = occupants.length === 2 && occupants.some((dep, i) =>
    dep.kind === 'dep' && !dep.local!.takeoff && ['ENTERING', 'LINED'].includes(dep.local!.phase) &&
    pastEntry(dep.expectedRunway === runway.id ? runway : opposite, dep, occupants[1 - i]));
  const conflict = (occupants.length > 1 && !behind) || (occupants.length > 0 && arrivals.length > 0);
  return {
    runway,
    opposite,
    nextArrival,
    state: incursion ? 'INCURSION' : conflict ? 'CONFLICT' : occupants.length ? 'OCCUPIED' : 'VACANT',
    traffic: [...occupants, ...(conflict ? arrivals : [])],
  };
}
