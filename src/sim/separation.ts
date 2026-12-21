import { dist, type Vec } from './geo';
import { mvaAt, runwayFrame, type Airspace } from './airspace';
import type { Aircraft, Recat } from './types';

export const RADAR_MIN_NM = 3;
/** Mode C reports in 100 ft steps; treat ≥ 975 ft as separated to avoid rounding flicker. */
const VERTICAL_TOL_FT = 975;
export const STCA_LOOKAHEAD_S = 120;

/** RECAT-EU distance-based wake minima on approach (NM), leader → follower. 0 = radar minimum applies. */
export const RECAT_EU: Record<Recat, Record<Recat, number>> = {
  A: { A: 3, B: 4, C: 5, D: 5, E: 6, F: 8 },
  B: { A: 0, B: 3, C: 4, D: 4, E: 5, F: 7 },
  C: { A: 0, B: 0, C: 3, D: 3, E: 4, F: 6 },
  D: { A: 0, B: 0, C: 0, D: 0, E: 0, F: 5 },
  E: { A: 0, B: 0, C: 0, D: 0, E: 0, F: 4 },
  F: { A: 0, B: 0, C: 0, D: 0, E: 0, F: 3 },
};

export function wakeMinimum(leader: Recat, follower: Recat): number {
  return Math.max(RADAR_MIN_NM, RECAT_EU[leader][follower]);
}

/** Departures count as on their runway's extended centreline until the first turn, within this distance of the departure end. */
const DEP_CENTRELINE_NM = 6;

/** Runway whose extended centreline the aircraft is flying: established on the ILS, or a departure before its first turn. */
function parallelLine(ac: Aircraft, as: Airspace): string | null {
  if (ac.approach?.locEstablished) return ac.approach.runway;
  if (ac.kind === 'dep' && ac.lateral.kind === 'route' && ac.lateral.index === 0) {
    const rwy = as.runways.get(ac.expectedRunway);
    const der = rwy && as.runways.get(rwy.opposite);
    if (der && dist(ac.pos, der.thr) < DEP_CENTRELINE_NM) return rwy.id;
  }
  return null;
}

/** Independent parallel operations (approaches and departures on the two parallel runways): exempt from radar separation. */
function independentParallel(a: Aircraft, b: Aircraft, as: Airspace): boolean {
  const ra = parallelLine(a, as);
  const rb = parallelLine(b, as);
  if (!ra || !rb || ra === rb) return false;
  return as.runways.get(ra)!.opposite !== rb;
}

function belowMinima(lateral: number, vertical: number) {
  return lateral < RADAR_MIN_NM && vertical < VERTICAL_TOL_FT;
}

export function radarConflict(a: Aircraft, b: Aircraft, as: Airspace) {
  return belowMinima(dist(a.pos, b.pos), Math.abs(a.alt - b.alt)) && !independentParallel(a, b, as);
}

function predict(ac: Aircraft, t: number): { p: Vec; alt: number } {
  const rad = (ac.track * Math.PI) / 180;
  const d = (ac.gs * t) / 3600;
  let alt = ac.alt + (ac.vs * t) / 60;
  if (ac.vs < 0) alt = Math.max(alt, Math.min(ac.clearedAlt, ac.alt));
  if (ac.vs > 0) alt = Math.min(alt, Math.max(ac.clearedAlt, ac.alt));
  return { p: { x: ac.pos.x + Math.sin(rad) * d, y: ac.pos.y + Math.cos(rad) * d }, alt };
}

/** Tower traffic advisory only. These game thresholds carry no IFR separation penalty. */
export function visualConflict(a: Aircraft, b: Aircraft) {
  if ((!a.vfr && !b.vfr) || dist(a.pos, b.pos) > 6) return false;
  for (let t = 0; t <= 45; t += 3) {
    const pa = predict(a, t);
    const pb = predict(b, t);
    if (Math.abs(pa.alt - pb.alt) < 400 && dist(pa.p, pb.p) < 0.65) return true;
  }
  return false;
}

export function stcaConflict(a: Aircraft, b: Aircraft, lookahead = STCA_LOOKAHEAD_S, step = 5): boolean {
  for (let t = step; t <= lookahead; t += step) {
    const pa = predict(a, t);
    const pb = predict(b, t);
    if (dist(pa.p, pb.p) < RADAR_MIN_NM && Math.abs(pa.alt - pb.alt) < VERTICAL_TOL_FT) return true;
  }
  return false;
}

export interface SafetyResult {
  los: [Aircraft, Aircraft][];
  wake: { leader: Aircraft; follower: Aircraft; gap: number; required: number }[];
  stca: [Aircraft, Aircraft][];
  msaw: Aircraft[];
}

/** Whether the player is responsible for this pair (at least one is not yet with Tower). */
function ours(a: Aircraft, b: Aircraft) {
  return !(a.control === 'transferred' && b.control === 'transferred');
}

export function checkSafety(list: Aircraft[], as: Airspace): SafetyResult {
  const res: SafetyResult = { los: [], wake: [], stca: [], msaw: [] };
  const live = list.filter((a) => !a.done);
  for (const a of live) a.alerts = { stca: false, los: false, msaw: false, wake: false };

  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i];
      const b = live[j];
      if (!ours(a, b)) continue;

      // Wake turbulence on the same final approach.
      if (a.approach?.locCaptured && b.approach?.locCaptured && a.approach.runway === b.approach.runway) {
        const rwy = as.runways.get(a.approach.runway)!;
        const fa = runwayFrame(rwy, a.pos).along;
        const fb = runwayFrame(rwy, b.pos).along;
        const [leader, follower, gap] = fa < fb ? [a, b, fb - fa] : [b, a, fa - fb];
        const required = wakeMinimum(leader.type.recat, follower.type.recat);
        if (required > RADAR_MIN_NM && gap < required - 0.05) {
          res.wake.push({ leader, follower, gap, required });
          leader.alerts.wake = follower.alerts.wake = true;
        }
      }

      if (independentParallel(a, b, as)) continue;

      const lateral = dist(a.pos, b.pos);
      if (belowMinima(lateral, Math.abs(a.alt - b.alt))) {
        res.los.push([a, b]);
        a.alerts.los = b.alerts.los = true;
      } else if (lateral < 20 && stcaConflict(a, b)) {
        res.stca.push([a, b]);
        a.alerts.stca = b.alerts.stca = true;
      }
    }
  }

  for (const a of live) {
    if (a.control === 'transferred' || a.approach?.locCaptured) continue;
    const missed = a.lateral.kind === 'missed' || (a.lateral.kind === 'direct' && a.lateral.thenHold);
    if (missed && a.vs > 0) continue; // climbing out on the published missed approach
    if (a.kind === 'dep' && a.vs > 0) continue; // climbing out on the SID
    const mva = mvaAt(as, a.pos);
    if (mva !== null && a.alt < mva - 50) {
      res.msaw.push(a);
      a.alerts.msaw = true;
    }
  }
  return res;
}
