import { Timetable } from './timetable';
import { runwayFrame, type Airspace, type RunwayEnd } from './airspace';
import { headingForTrack, trueAirspeed, VFR_TURN_RATE } from './aircraft';
import { angleDiff, bearing, clamp, DEG, dirVec, dist, type Vec } from './geo';
import type { Rng } from './rng';
import { AIRCRAFT_TYPES } from './traffic';
import type { Aircraft } from './types';
import type { Wind } from './wind';

const names: Record<string, string> = {
  C172: 'Cessna one seven two', P28A: 'Piper Cherokee', DA40: 'Diamond four zero',
  DR40: 'Robin four hundred', C152: 'Cessna one five two',
};
const TYPES = ['C172', ...Object.keys(names)];
export function vfrType(ac: Aircraft) {
  if (ac.type.icao === 'EC35') return 'Eurocopter one three five';
  return names[ac.type.icao] ?? ac.type.icao;
}

export function intention(ac: Aircraft) {
  if (ac.vfr?.exit) return ac.vfr.mission + ' ' + ac.vfr.exit;
  if (ac.kind === 'dep' && ac.vfr!.vrp) return 'EXIT ' + ac.vfr!.vrp;
  const f = ac.local;
  if (f?.landing) return f.landing === 'TGO' ? 'T&G' : 'LAND';
  if (f?.phase === 'LANDING') return f.touchAndGo ? 'T&G' : 'LAND';
  return ac.vfr!.circuits ? 'T&G' : 'LAND';
}

export function vfrLeg(ac: Aircraft) {
  const f = ac.local!;
  if (f.orbit) return 'ORBIT';
  if (f.phase === 'VFROUT' && ac.vfr?.exit) return 'CROSSING';
  if (f.phase === 'DOWNWIND') return f.base ? 'BASE' : f.extended ? 'EXTENDED' : 'DOWNWIND';
  return f.phase;
}
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** Inbound VFR flights call Tower this far outside their reporting point. */
const SPAWN_NM = 4;
/** Circuit: downwind this far abeam the runway (the published routes end about 1.3 NM out), crosswind this far beyond its end. */
const PATTERN_WIDTH = 1.2;
const PATTERN_UPWIND = 0.6;
/** Normal distance from threshold to base in NM. */
export const BASE_NM = 1.8;
export const EXTEND_NM = 4.5;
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
export function joinRoute(as: Airspace, r: RunwayEnd, vrp: string): Vec[] {
  const route = as.vfr!.routes.get(vrp)!;
  const side = circuitSide(as, r, vrp);
  const last = runwayFrame(r, route.at(-1)!);
  const entry = [...route];
  // From the final end, approach the circuit from outside and roll out abeam
  // the threshold. A direct reversal here cuts inside downwind onto base.
  const previous = runwayFrame(r, route.at(-2)!);
  if (previous.along > last.along) {
    entry.pop();
    entry.push(framePoint(r, -0.5, side * 2), framePoint(r, -0.5, side * PATTERN_WIDTH));
    return [...entry, framePoint(r, 0.1, side * PATTERN_WIDTH)];
  }
  const along = Math.max(-runwayLength(as, r), last.along + 0.5);
  return [...entry, framePoint(r, along, side * PATTERN_WIDTH)];
}

/** Track parallel to the runway, correcting any offset left by the entry turn. */
export function downwind(r: RunwayEnd, side: number, along: number) {
  return framePoint(r, along + 0.9, side * PATTERN_WIDTH);
}

export function turnLead(ac: Aircraft) {
  return Math.max(60, ac.gs) / 3600 / (VFR_TURN_RATE * DEG);
}

/** Wait in a compact, wind-corrected orbit. Leave on the original tangent. */
export function orbit(ac: Aircraft, wind: Wind, side: number, release: boolean) {
  const f = ac.local!;
  const radius = 0.45;
  if (!f.orbit) {
    const normal = dirVec(ac.track + side * 90);
    f.orbit = {
      center: { x: ac.pos.x + normal.x * radius, y: ac.pos.y + normal.y * radius },
      track: ac.track, side,
    };
  }
  const { center, track } = f.orbit;
  const tangent = bearing(center, ac.pos) + side * 90;
  if (release && Math.abs(angleDiff(tangent, track)) < 5) {
    f.orbit = undefined;
    return false;
  }
  const correction = clamp((dist(ac.pos, center) - radius) * 120, -40, 40);
  flyTrack(ac, tangent + side * (correction + 2), wind);
  return true;
}

/** After takeoff towards the reporting point: the route backwards (without its point at the field), then away from the CTR. */
export function exitRoute(as: Airspace, vrp: string): Vec[] {
  const route = as.vfr!.routes.get(vrp)!;
  const back = route.slice(0, -1).reverse();
  const out = dirVec(bearing(route[1], route[0]));
  const at = route[0];
  return [...back, { x: at.x + out.x * SPAWN_NM, y: at.y + out.y * SPAWN_NM }];
}

export function flyTrack(ac: Aircraft, track: number, wind: Wind) {
  const heading = headingForTrack(track, trueAirspeed(ac.ias, ac.alt), wind.vector(ac.alt));
  ac.lateral = { kind: 'heading', heading };
}

/** Lead turns by the tangent distance, skipping close fixes already passed in a climb or turn. */
export function followPath(ac: Aircraft, path: Vec[], wind: Wind) {
  while (path.length) {
    const [target, next] = path;
    const track = bearing(ac.pos, target);
    const turn = next ? Math.abs(angleDiff(track, bearing(target, next))) : 0;
    const radius = turnLead(ac);
    const lead = clamp(radius * Math.tan(turn * DEG / 2), 0.08, 0.65);
    const d = dist(ac.pos, target);
    if (d > lead && !(d < 2 * radius && Math.abs(angleDiff(ac.track, track)) > 90)) {
      flyTrack(ac, track, wind);
      break;
    }
    path.shift();
  }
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
    private transitChance = 0,
  ) {
    if (living) this.schedule = new Timetable(living.seed ^ 0x731a, living.start, 'vfr', this.next);
  }

  maybeSpawn(time: number, existing: Aircraft[]): Aircraft | null {
    if (this.interval <= 0 || !this.airspace.vfr || time < this.next) return null;
    this.next = this.schedule?.release(time, this.interval) ?? time + this.rng.range(0.6, 1.4) * this.interval;
    if (this.transitChance && this.rng.next() < this.transitChance) {
      const entry = this.rng.pick([...this.airspace.vfr.routes.keys()]);
      return this.transit(entry, this.rng.pick(['TRANSIT', 'TRANSIT', 'RESCUE', 'POLICE'] as const), time, existing);
    }
    const roll = this.rng.next();
    const vrp = roll < 0.75 ? this.rng.pick([...this.airspace.vfr.routes.keys()]) : '';
    return this.create(roll < 0.4 ? 'arr' : 'dep', vrp, vrp ? 0 : this.rng.int(1, 2), time, existing);
  }

  /** Pair points on the same side of the runway. Transits never reserve a parking stand. */
  transit(entry: string, mission: 'TRANSIT' | 'RESCUE' | 'POLICE', time: number, existing: Aircraft[]) {
    const ac = this.create('arr', entry, 0, time, existing);
    const r = this.airspace.runways.get(this.runway)!;
    const side = circuitSide(this.airspace, r, entry);
    const exit = [...this.airspace.vfr!.routes.keys()].find(p => p !== entry && circuitSide(this.airspace, r, p) === side)!;
    ac.dest = exit;
    ac.origin = entry;
    ac.vfr = { vrp: entry, circuits: 0, mission, exit };
    if (mission !== 'TRANSIT') {
      ac.type = AIRCRAFT_TYPES.EC35;
      do ac.flightId = 'H' + Array.from({ length: 3 }, () => this.rng.pick([...LETTERS])).join('');
      while (existing.some(b => b.callsign === 'D' + ac.flightId));
      ac.callsign = 'D' + ac.flightId;
      ac.id = ac.callsign + '-v' + this.counter;
      ac.speedLimit = mission === 'RESCUE' ? 125 : 95;
    }
    return ac;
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
