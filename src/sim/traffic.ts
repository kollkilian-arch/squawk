import { Timetable } from './timetable';
import { altFromFL, type Airspace } from './airspace';
import { dirVec, dist, norm360 } from './geo';
import type { Rng } from './rng';
import type { Aircraft, AircraftType } from './types';
import typesJson from '../data/aircraft-types.json';
import { trafficData as trafficJson } from '../data/airport';

interface AirlineDef {
  icao: string;
  tele: string;
  weight: number;
  alnum: boolean;
  origins: string[];
  types: string[];
}

export const AIRCRAFT_TYPES: Record<string, AircraftType> = Object.fromEntries(
  Object.entries(typesJson.types).map(([icao, t]) => [icao, { icao, ...t } as AircraftType]),
);

const AIRLINES = trafficJson.airlines as AirlineDef[];
const ORIGIN_ENTRY = trafficJson.originEntry as Record<string, string>;
const DEST_EXIT = trafficJson.destExit as Record<string, string>;
/** Exits flown off the north runway of a parallel pair. */
const NORTH_EXITS = new Set(trafficJson.northExits as string[]);
/** Tower transfers departures about this far past the departure end, passing ~2500 ft. */
const DEP_HANDOFF_NM = 1.5;
const DEP_HANDOFF_AGL = 1100;
/** Minimum spacing between two departures off the same runway (Tower's job; kept simple). */
const DEP_RUNWAY_GAP_S = 100;
/** Spawn this far before the clearance limit, still with Center. */
const SPAWN_DIST_NM = 20;
const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';

export interface SpawnSpec {
  callsign: string;
  tele: string;
  flightId: string;
  type: string;
  origin: string;
  star: string;
  fl: number;
}

export interface DepartureSpec {
  callsign: string;
  tele: string;
  flightId: string;
  type: string;
  dest: string;
  sid: string;
  rfl: number;
}

export class TrafficGenerator {
  readonly schedule?: { arrivals: Timetable; departures: Timetable };
  nextSpawn = 5;
  nextDeparture = 40;
  private counter = 0;
  private lastDeparture = new Map<string, number>();

  constructor(
    private rng: Rng,
    private airspace: Airspace,
    private config: string,
    /** Mean seconds between arrivals. */
    public meanInterval = 110,
    /** Mean seconds between departures (0 = no departures). */
    public depInterval = 0,
    /** Local positions place flights at their stands or holding points and control runway use themselves. */
    private local = false,
    living?: { seed: number; start: number },
  ) {
    if (living) {
      this.schedule = {
        arrivals: new Timetable(living.seed ^ 0x31ab, living.start, false, this.nextSpawn),
        departures: new Timetable(living.seed ^ 0x6501, living.start, true, local ? 8 : this.nextDeparture),
      };
    }
  }

  /** Returns a new departure (airborne, just transferred by Tower) if one is due and the runway is free. */
  maybeSpawnDeparture(time: number, existing: Aircraft[], qnh: number): Aircraft | null {
    if (this.depInterval <= 0 || time < this.nextDeparture) return null;
    const spec = this.randomDepartureSpec(existing);
    const ac = spec ? this.placeDeparture(spec, time, existing, qnh) : null;
    this.nextDeparture = !ac ? time + 15
      : this.schedule?.departures.release(time, this.depInterval) ?? time + this.rng.range(0.6, 1.4) * this.depInterval;
    return ac;
  }

  /** The SID for a destination in the current runway configuration. */
  sidFor(dest: string): string | null {
    const exit = DEST_EXIT[dest];
    if (!exit) return null;
    const deps = this.airspace.configs[this.config].departures;
    const rwy = NORTH_EXITS.has(exit) ? deps.north : deps.south;
    for (const s of this.airspace.sids.values()) if (s.runway === rwy && s.exit === exit) return s.name;
    return null;
  }

  private flightId(airline: AirlineDef, existing: Aircraft[]): string {
    let flightId = '';
    for (let tries = 0; tries < 20; tries++) {
      flightId =
        airline.icao === 'D'
          ? 'C' + Array.from({ length: 3 }, () => this.rng.pick([...LETTERS])).join('')
          : airline.alnum && this.rng.next() < 0.6
            ? `${this.rng.int(1, 9)}${this.rng.pick([...LETTERS])}${this.rng.pick([...LETTERS])}`
            : String(this.rng.int(1, 2999));
      if (!existing.some((a) => a.callsign === airline.icao + flightId)) break;
    }
    return flightId;
  }

  private squawk(existing: Aircraft[]): string {
    const squawks = new Set(existing.map((a) => a.squawk));
    let squawk = '';
    do {
      squawk = `${this.rng.int(1, 6)}${this.rng.int(0, 7)}${this.rng.int(0, 7)}${this.rng.int(0, 7)}`;
    } while (squawks.has(squawk));
    return squawk;
  }

  randomDepartureSpec(existing: Aircraft[]): DepartureSpec | null {
    const airline = this.rng.weighted(AIRLINES);
    const dest = this.rng.pick(airline.origins);
    const sid = this.sidFor(dest);
    if (!sid) return null;
    const type = this.rng.pick(airline.types);
    const t = AIRCRAFT_TYPES[type];
    const rfl =
      t.icao === 'DH8D' ? this.rng.int(20, 25) * 10 : t.wtc === 'H' || t.wtc === 'J' ? this.rng.int(33, 39) * 10 : this.rng.int(28, 37) * 10;
    const flightId = this.flightId(airline, existing);
    return { callsign: airline.icao + flightId, tele: airline.tele, flightId, type, dest, sid, rfl };
  }

  placeDeparture(spec: DepartureSpec, time: number, existing: Aircraft[], qnh: number): Aircraft | null {
    const sid = this.airspace.sids.get(spec.sid)!;
    const rwy = this.airspace.runways.get(sid.runway)!;
    if (!this.local && time - (this.lastDeparture.get(rwy.id) ?? -Infinity) < DEP_RUNWAY_GAP_S) return null;
    const der = this.airspace.runways.get(rwy.opposite)!.thr;
    const u = dirVec(rwy.course);
    const pos = { x: der.x + u.x * DEP_HANDOFF_NM, y: der.y + u.y * DEP_HANDOFF_NM };
    const alt = rwy.elevation + DEP_HANDOFF_AGL;
    // Tower holds the release if anything is close above the departure end (parallel departures are independent).
    const parallelDep = (a: Aircraft) => a.kind === 'dep' && a.expectedRunway !== rwy.id && a.lateral.kind === 'route' && a.lateral.index === 0;
    const live = existing.filter((a) => !a.done && !parallelDep(a));
    if (!this.local && live.some((a) => dist(a.pos, pos) < 2 && Math.abs(a.alt - alt) < 1500)) return null;
    this.lastDeparture.set(rwy.id, time);
    const fl = this.airspace.sidInitialFL;
    return {
      id: `${spec.callsign}-${++this.counter}`,
      callsign: spec.callsign,
      tele: spec.tele,
      flightId: spec.flightId,
      type: AIRCRAFT_TYPES[spec.type],
      kind: 'dep',
      origin: this.airspace.icao,
      dest: spec.dest,
      star: '',
      sid: sid.name,
      rfl: spec.rfl,
      sidSpeeds: true,
      expectedRunway: rwy.id,
      squawk: this.squawk(existing),
      pos,
      alt,
      hdg: rwy.course,
      ias: 170,
      vs: AIRCRAFT_TYPES[spec.type].climb,
      gs: 170,
      track: rwy.course,
      lateral: { kind: 'route', fixes: sid.legs.map((l) => l.fix), index: 0 },
      clearedAlt: altFromFL(fl, qnh),
      clearedIsFL: true,
      clearedFL: fl,
      assignedSpeed: null,
      speedLimit: sid.legs.find((l) => l.maxIas)?.maxIas ?? null,
      assignedHeadingMag: null,
      approach: null,
      control: 'incoming',
      onFrequency: false,
      contactAt: time + this.rng.range(8, 20),
      lastContactCall: 0,
      spawnTime: time,
      transferredAt: null,
      alerts: { stca: false, los: false, msaw: false, wake: false },
      done: null,
    };
  }

  /** Returns a new arrival if one is due and can be placed without conflict. */
  maybeSpawn(time: number, existing: Aircraft[], qnh: number, accept?: (ac: Aircraft) => boolean): Aircraft | null {
    if (this.meanInterval <= 0 || time < this.nextSpawn) return null;
    const spec = this.randomSpec(existing);
    const ac = spec ? this.place(spec, time, existing, qnh) : null;
    // A held arrival retries its current slot rather than consuming the next one.
    if (ac && accept && !accept(ac)) {
      this.nextSpawn = time + 20;
      return null;
    }
    this.nextSpawn = !ac ? time + 20
      : this.schedule?.arrivals.release(time, this.meanInterval) ?? time + this.rng.range(0.6, 1.4) * this.meanInterval;
    return ac;
  }

  randomSpec(existing: Aircraft[]): SpawnSpec | null {
    const airline = this.rng.weighted(AIRLINES);
    const origin = this.rng.pick(airline.origins);
    const entry = ORIGIN_ENTRY[origin];
    const star = `${entry}${this.config}`;
    if (!entry || !this.airspace.transitions.has(star)) return null;
    const flightId = this.flightId(airline, existing);
    return {
      callsign: airline.icao + flightId,
      tele: airline.tele,
      flightId,
      type: this.rng.pick(airline.types),
      origin,
      star,
      fl: (this.airspace.transitions.get(star)!.crossMaxFL ?? this.airspace.entries.get(entry)!.crossMaxFL) + this.rng.pick([10, 20, 30]),
    };
  }

  place(spec: SpawnSpec, time: number, existing: Aircraft[], qnh: number): Aircraft | null {
    const tr = this.airspace.transitions.get(spec.star)!;
    const base = this.airspace.entries.get(tr.entry)!;
    const ent = { ...base, crossMaxFL: tr.crossMaxFL ?? base.crossMaxFL, maxIas: tr.maxIas ?? base.maxIas };
    const limit = this.airspace.fixes.get(tr.entry)!;
    const hdg = norm360(ent.inbound + this.airspace.magVar); // inbound course, true
    const back = dirVec(hdg + 180);
    const pos = { x: limit.x + back.x * SPAWN_DIST_NM, y: limit.y + back.y * SPAWN_DIST_NM };
    const levels = [spec.fl, ...[10, 20, 30, 40].map((d) => ent.crossMaxFL + d)];
    const live = existing.filter((a) => !a.done);
    const fl = levels.find((l) => {
      const alt = altFromFL(l, qnh);
      return !live.some((a) => dist(a.pos, pos) < 10 && Math.abs(a.alt - alt) < 1000);
    });
    if (fl === undefined) return null;
    const squawk = this.squawk(existing);
    return {
      id: `${spec.callsign}-${++this.counter}`,
      callsign: spec.callsign,
      tele: spec.tele,
      flightId: spec.flightId,
      type: AIRCRAFT_TYPES[spec.type],
      kind: 'arr',
      origin: spec.origin,
      dest: this.airspace.icao,
      star: spec.star,
      sid: null,
      rfl: null,
      sidSpeeds: false,
      expectedRunway: tr.runway,
      squawk,
      pos,
      alt: altFromFL(fl, qnh),
      hdg,
      ias: ent.maxIas,
      vs: 0,
      gs: 330,
      track: hdg,
      lateral: { kind: 'route', fixes: tr.fixes, index: 0 },
      // Center descends the flight to the published crossing level of the clearance limit.
      clearedAlt: altFromFL(ent.crossMaxFL, qnh),
      clearedIsFL: true,
      clearedFL: ent.crossMaxFL,
      assignedSpeed: null,
      speedLimit: ent.maxIas,
      assignedHeadingMag: null,
      approach: null,
      control: 'incoming',
      onFrequency: false,
      contactAt: time + this.rng.range(15, 40),
      lastContactCall: 0,
      spawnTime: time,
      transferredAt: null,
      alerts: { stca: false, los: false, msaw: false, wake: false },
      done: null,
    };
  }
}
