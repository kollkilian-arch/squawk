import { Timetable } from './timetable';
import { runwayFrame, type Airspace, type RunwayEnd } from './airspace';
import { headingForTrack, trueAirspeed } from './aircraft';
import { bearing, dirVec, dist, type Vec } from './geo';
import type { Rng } from './rng';
import { AIRCRAFT_TYPES } from './traffic';
import type { Aircraft } from './types';
import type { Wind } from './wind';

const TYPES = ['C172', 'C172', 'P28A', 'DA40'];
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** Inbound VFR flights call Tower this far outside their reporting point. */
const SPAWN_NM = 4;
/** Circuit: downwind this far abeam the runway (the published routes end about 1.3 NM out), crosswind this far beyond its end. */
const PATTERN_WIDTH = 1.2;
const PATTERN_UPWIND = 0.6;
/** Base leg this far out on final; the downwind is extended to EXTEND_NM while no landing clearance is given. */
export const BASE_NM = 1.8;
const EXTEND_NM = 3;
/** VFR speeds (kt IAS) en route and in the circuit. */
export const CRUISE_KT = 100;
export const CIRCUIT_KT = 85;

/** A point in the runway frame: `along` out on final from the threshold, `xte` right of the inbound course. */
export function framePoint(r: RunwayEnd, along: number, xte: number): Vec {
  const u = dirVec(r.course);
  return { x: r.thr.x - u.x * along + u.y * xte, y: r.thr.y - u.y * along - u.x * xte };
}

/** Side of the circuit: +1 right-hand, -1 left-hand. Flights from a reporting point keep its side; circuits fly north of the field (the city lies south). */
export function circuitSide(as: Airspace, r: RunwayEnd, vrp: string) {
  const route = as.vfr?.routes.get(vrp);
  if (route) return Math.sign(runwayFrame(r, route.at(-1)!).xte) || 1;
  return Math.sign(-Math.sin((r.course * Math.PI) / 180)) || 1;
}

function runwayLength(as: Airspace, r: RunwayEnd) {
  return dist(r.thr, as.runways.get(r.opposite)!.thr);
}

/** Climb out after takeoff, a touch-and-go or a go-around: upwind, crosswind, and on to mid-downwind. */
export function circuit(as: Airspace, r: RunwayEnd, side: number): Vec[] {
  const end = runwayLength(as, r) + PATTERN_UPWIND;
  return [framePoint(r, -end, 0), framePoint(r, -end, side * PATTERN_WIDTH), framePoint(r, -runwayLength(as, r) / 2, side * PATTERN_WIDTH)];
}

/** From the reporting point (or from where the flight orbits at it) along the published route onto the downwind. */
export function joinRoute(as: Airspace, r: RunwayEnd, vrp: string, orbiting: boolean): Vec[] {
  const route = as.vfr!.routes.get(vrp)!;
  const side = circuitSide(as, r, vrp);
  // Join the downwind at an angle just past where the route meets it, never behind the runway's upwind end or beyond base.
  const along = Math.min(BASE_NM - 0.3, Math.max(-runwayLength(as, r), runwayFrame(r, route.at(-1)!).along + 0.5));
  return [...route.slice(orbiting ? 1 : 0), framePoint(r, along, side * PATTERN_WIDTH)];
}

/** Once cleared: on along the downwind to the base turn (or from where it extended to), across on base, then final. */
export function baseLeg(r: RunwayEnd, side: number, pos: Vec): Vec[] {
  const along = Math.max(BASE_NM, runwayFrame(r, pos).along);
  return [framePoint(r, along, side * PATTERN_WIDTH), framePoint(r, along - 0.2, side * 0.5)];
}

export function basePoints(r: RunwayEnd, side: number): Vec[] {
  return [framePoint(r, BASE_NM, side * PATTERN_WIDTH), framePoint(r, EXTEND_NM, side * PATTERN_WIDTH)];
}

/** After takeoff towards the reporting point: the route backwards (without its point at the field), then away from the CTR. */
export function exitRoute(as: Airspace, vrp: string): Vec[] {
  const route = as.vfr!.routes.get(vrp)!;
  const back = route.slice(0, -1).reverse();
  const out = dirVec(bearing(route[1], route[0]));
  const at = route[0];
  return [...back, { x: at.x + out.x * SPAWN_NM, y: at.y + out.y * SPAWN_NM }];
}

/** Fly towards `target`, correcting for wind. Returns true when it is reached. */
export function steer(ac: Aircraft, target: Vec, wind: Wind, reach = 0.3) {
  if (dist(ac.pos, target) < reach) return true;
  const heading = headingForTrack(bearing(ac.pos, target), trueAirspeed(ac.ias, ac.alt), wind.vector(ac.alt));
  ac.lateral = { kind: 'heading', heading };
  return false;
}

/** VFR traffic for one airport: inbound flights via the reporting points, outbound flights and circuit traffic from the GA apron. */
export class VfrTraffic {
  readonly schedule?: Timetable;
  next = 60;
  private counter = 0;

  constructor(
    private rng: Rng,
    private airspace: Airspace,
    private runway: string,
    /** Mean seconds between VFR flights (0 = none). */
    public interval: number,
    living?: { seed: number; start: number },
  ) {
    if (living) this.schedule = new Timetable(living.seed ^ 0x731a, living.start, 'vfr', this.next);
  }

  maybeSpawn(time: number, existing: Aircraft[]): Aircraft | null {
    if (this.interval <= 0 || !this.airspace.vfr || time < this.next) return null;
    this.next = this.schedule?.release(time, this.interval) ?? time + this.rng.range(0.6, 1.4) * this.interval;
    const roll = this.rng.next();
    const vrp = roll < 0.75 ? this.rng.pick([...this.airspace.vfr.routes.keys()]) : '';
    return this.create(roll < 0.4 ? 'arr' : 'dep', vrp, vrp ? 0 : this.rng.int(1, 2), time, existing);
  }

  create(kind: 'arr' | 'dep', vrp: string, circuits: number, time: number, existing: Aircraft[]): Aircraft {
    let reg = '';
    do reg = 'E' + Array.from({ length: 3 }, () => this.rng.pick([...LETTERS])).join('');
    while (existing.some((a) => a.callsign === 'D' + reg));
    const r = this.airspace.runways.get(this.runway)!;
    const type = AIRCRAFT_TYPES[this.rng.pick(TYPES)];
    let pos = r.thr;
    let hdg = r.course;
    if (kind === 'arr') {
      const [at, next] = this.airspace.vfr!.routes.get(vrp)!;
      const out = dirVec(bearing(next, at));
      pos = { x: at.x + out.x * SPAWN_NM, y: at.y + out.y * SPAWN_NM };
      hdg = bearing(pos, at);
    }
    const alt = kind === 'arr' ? Math.min(this.airspace.vfr!.maxAlt - 500, 2500) : r.elevation;
    return {
      id: `D${reg}-v${++this.counter}`,
      callsign: 'D' + reg,
      tele: 'Delta',
      flightId: reg,
      type,
      kind,
      origin: kind === 'arr' ? 'VFR' : this.airspace.icao,
      dest: kind === 'arr' ? this.airspace.icao : vrp || this.airspace.icao,
      star: '',
      sid: null,
      rfl: null,
      sidSpeeds: false,
      expectedRunway: r.id,
      squawk: '7000',
      pos,
      alt,
      hdg,
      ias: kind === 'arr' ? CRUISE_KT : 0,
      vs: 0,
      gs: kind === 'arr' ? CRUISE_KT : 0,
      track: hdg,
      lateral: { kind: 'heading', heading: hdg },
      clearedAlt: alt,
      clearedIsFL: false,
      clearedFL: null,
      assignedSpeed: null,
      speedLimit: CRUISE_KT,
      assignedHeadingMag: null,
      approach: null,
      control: 'incoming',
      onFrequency: false,
      contactAt: null,
      lastContactCall: time,
      spawnTime: time,
      transferredAt: null,
      alerts: { stca: false, los: false, msaw: false, wake: false },
      done: null,
      vfr: { vrp, circuits },
    };
  }
}
