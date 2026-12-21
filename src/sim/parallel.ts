import { runwayFrame, type Airspace, type RunwayEnd } from './airspace';
import { angleDiff, dirVec, dist, type Vec } from './geo';
import type { Aircraft } from './types';

/** EASA's minimum width. The 28 NM extent matches the simulator's LOC capture range. */
export const NTZ_HALF_NM = 305 / 1852;
const MONITOR_RANGE_NM = 28;
const CENTRELINE_TOLERANCE_NM = 0.3;
const DEPARTURE_END_RANGE_NM = 6;

export function adjacentRunway(as: Airspace, runway: string) {
  if (as.icao !== 'EDDM' || !/^\d{2}[LR]$/.test(runway)) return;
  return as.runways.get(runway.slice(0, 2) + (runway.endsWith('L') ? 'R' : 'L'));
}

function midpoint(as: Airspace, r: RunwayEnd) {
  const other = adjacentRunway(as, r.id);
  if (!other) return;
  return runwayFrame(r, other.thr);
}

export function approachZone(as: Airspace, runway: string) {
  const r = as.runways.get(runway);
  if (!r) return;
  const mid = midpoint(as, r);
  if (!mid) return;
  const forward = dirVec(r.course);
  const right = dirVec(r.course + 90);
  const point = (along: number, xte: number): Vec => ({
    x: r.thr.x - forward.x * along + right.x * xte,
    y: r.thr.y - forward.y * along + right.y * xte,
  });
  const start = Math.max(0, mid.along);
  const center = mid.xte / 2;
  return [
    point(start, center - NTZ_HALF_NM),
    point(MONITOR_RANGE_NM, center - NTZ_HALF_NM),
    point(MONITOR_RANGE_NM, center + NTZ_HALF_NM),
    point(start, center + NTZ_HALF_NM),
  ];
}

export function parallelDeviation(ac: Aircraft, as: Airspace): 'deviation' | 'NTZ' | undefined {
  if (!ac.approach?.locCaptured) return;
  const r = as.runways.get(ac.approach.runway)!;
  const mid = midpoint(as, r);
  if (!mid) return;
  const f = runwayFrame(r, ac.pos);
  if (f.along < Math.max(0, mid.along) || f.along > MONITOR_RANGE_NM) return;
  const inward = Math.sign(mid.xte);
  const offset = f.xte * inward;
  // Continue to flag a target after it crosses all the way through the zone.
  if (offset >= Math.abs(mid.xte) / 2 - NTZ_HALF_NM) return 'NTZ';
  if (
    offset >= CENTRELINE_TOLERANCE_NM &&
    (ac.approach.locEstablished || angleDiff(r.course, ac.track) * inward > 0)
  )
    return 'deviation';
}

export function missedRunway(ac: Aircraft) {
  const l = ac.lateral;
  return l.kind === 'missed' || (l.kind === 'direct' && l.thenHold) ? l.missedRunway : undefined;
}

function monitoredStream(ac: Aircraft, as: Airspace) {
  const missed = missedRunway(ac);
  const runway = ac.approach?.runway ?? missed ?? ac.expectedRunway;
  const r = as.runways.get(runway);
  if (!r) return;
  const f = runwayFrame(r, ac.pos);
  const angle = angleDiff(r.course, ac.track);
  const nearCenterline = Math.abs(f.xte) < CENTRELINE_TOLERANCE_NM && Math.abs(angle) < 15;
  if (
    ac.approach?.locCaptured &&
    ac.approach.locEstablished &&
    f.along >= 0 &&
    f.along <= MONITOR_RANGE_NM &&
    nearCenterline &&
    !parallelDeviation(ac, as)
  )
    return r.id;
  const departureEnd = as.runways.get(r.opposite)!;
  if (missed) {
    // Stay on the own side during the initial climb and outward turn. Normal radar minima
    // resume if a vector replaces the route or the aircraft heads back toward the other stream.
    const outward = r.id.endsWith('L') ? -1 : 1;
    const stillDiverging =
      f.xte * outward >= -CENTRELINE_TOLERANCE_NM && angle * outward >= 0 && Math.abs(angle) <= 165;
    if (ac.lateral.kind === 'missed' && nearCenterline) return r.id;
    if (stillDiverging && f.along <= 0 && dist(ac.pos, departureEnd.thr) < DEPARTURE_END_RANGE_NM)
      return r.id;
  }
  if (
    ac.kind === 'dep' &&
    ac.lateral.kind === 'route' &&
    ac.lateral.index === 0 &&
    nearCenterline &&
    dist(ac.pos, departureEnd.thr) < DEPARTURE_END_RANGE_NM
  )
    return r.id;
}

export function independentParallel(a: Aircraft, b: Aircraft, as: Airspace) {
  if (as.icao !== 'EDDM') return false;
  const first = monitoredStream(a, as);
  const adjacent = first && adjacentRunway(as, first);
  return !!adjacent && adjacent.id === monitoredStream(b, as);
}

/** Alert the threatened stream as well as the deviating target. */
export function parallelThreats(aircraft: Aircraft[], as: Airspace) {
  const threats = new Map<string, Aircraft>();
  if (as.icao !== 'EDDM') return threats;
  for (const intruder of aircraft) {
    if (intruder.done || intruder.vfr || parallelDeviation(intruder, as) !== 'NTZ') continue;
    const adjacent = adjacentRunway(as, intruder.approach!.runway);
    for (const other of aircraft) {
      if (
        other.done ||
        other.vfr ||
        other.approach?.runway !== adjacent?.id ||
        !other.approach?.locEstablished
      )
        continue;
      if (dist(intruder.pos, other.pos) < 5 && Math.abs(other.alt - intruder.alt) < 1000)
        threats.set(other.id, intruder);
    }
  }
  return threats;
}

/** Meter both departure streams until the adjacent pair has diverged from the runway area. */
export function simultaneousMissed(aircraft: Aircraft[], as: Airspace, runway: string) {
  const adjacent = adjacentRunway(as, runway);
  if (!adjacent) return false;
  const initialMiss = (id: string) =>
    aircraft.some((ac) => {
      if (ac.done || missedRunway(ac) !== id) return false;
      const end = as.runways.get(as.runways.get(id)!.opposite)!;
      return ac.lateral.kind === 'missed' || dist(ac.pos, end.thr) < DEPARTURE_END_RANGE_NM;
    });
  return initialMiss(runway) && initialMiss(adjacent.id);
}
