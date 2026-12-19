import { headingForTrack, trueAirspeed, updateAircraft, type Env } from './aircraft';
import { magToTrue, trueToMag } from './airspace';
import { bearing, dist, norm360, type Vec } from './geo';
import type { Aircraft } from './types';

/** A lateral clearance to try out before giving it. */
export type PlanClearance = { kind: 'heading'; mag: number; turn?: 'L' | 'R' } | { kind: 'direct'; fix: string };

/** Typical delay between the instruction and the aircraft starting to turn (readback, pilot input). */
export const REACTION_S = 4;

/**
 * Where the aircraft will fly with this clearance: the real flight model run on a copy
 * (wind, turn rate, speed changes), sampled every `step` seconds for `seconds`.
 */
export function predictPath(ac: Aircraft, env: Env, clr: PlanClearance, seconds = 180, step = 5): Vec[] {
  const sim: Aircraft = structuredClone(ac);
  sim.approach = null;
  const pts: Vec[] = [{ ...sim.pos }];
  for (let t = 1; t <= seconds; t++) {
    if (t === REACTION_S) {
      sim.lateral =
        clr.kind === 'heading'
          ? { kind: 'heading', heading: magToTrue(env.airspace, clr.mag), turn: clr.turn }
          : { kind: 'direct', fix: clr.fix };
      sim.assignedHeadingMag = clr.kind === 'heading' ? clr.mag : null;
    }
    updateAircraft(sim, 1, env);
    if (t % step === 0) pts.push({ ...sim.pos });
  }
  return pts;
}

/** What to tell an aircraft to reach a point: wind-corrected magnetic heading, track, distance and time at its ground speed. */
export interface PointPlan {
  headingMag: number;
  trackMag: number;
  nm: number;
  /** Seconds to go at the current ground speed along that track. */
  seconds: number;
}

export function planToPoint(ac: Aircraft, env: Env, p: Vec): PointPlan {
  const trk = bearing(ac.pos, p);
  const tas = trueAirspeed(ac.ias, ac.alt);
  const wind = env.wind.vector(ac.alt);
  const hdg = headingForTrack(trk, tas, wind);
  // Ground speed along the track: TAS component on the track plus the wind's along-track component.
  const r = (trk * Math.PI) / 180;
  const along = { x: Math.sin(r), y: Math.cos(r) };
  const h = (hdg * Math.PI) / 180;
  const gs = Math.max(60, tas * (Math.sin(h) * along.x + Math.cos(h) * along.y) + wind.x * along.x + wind.y * along.y);
  const nm = dist(ac.pos, p);
  return {
    headingMag: roundMag(trueToMag(env.airspace, hdg)),
    trackMag: roundMag(trueToMag(env.airspace, trk)),
    nm,
    seconds: (nm / gs) * 3600,
  };
}

/** Magnetic degrees as assigned on the radio: 1…360. */
export function roundMag(deg: number): number {
  return Math.round(norm360(deg)) || 360;
}

/** Headings are assigned in 5° steps. */
export function assignableHeading(mag: number): number {
  return Math.round(mag / 5) * 5 || 360;
}

export function mmss(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
