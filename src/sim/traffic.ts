import { altFromFL, type Airspace } from './airspace';
import { dirVec, dist, norm360 } from './geo';
import type { Rng } from './rng';
import type { Aircraft, AircraftType } from './types';
import typesJson from '../data/aircraft-types.json';
import trafficJson from '../data/traffic.json';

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

export class TrafficGenerator {
  nextSpawn = 5;
  private counter = 0;

  constructor(
    private rng: Rng,
    private airspace: Airspace,
    private config: string,
    /** Mean seconds between arrivals. */
    public meanInterval = 110,
  ) {}

  /** Returns a new arrival if one is due and can be placed without conflict. */
  maybeSpawn(time: number, existing: Aircraft[], qnh: number): Aircraft | null {
    if (time < this.nextSpawn) return null;
    const spec = this.randomSpec(existing);
    const ac = spec ? this.place(spec, time, existing, qnh) : null;
    this.nextSpawn = time + (ac ? this.rng.range(0.6, 1.4) * this.meanInterval : 20);
    return ac;
  }

  randomSpec(existing: Aircraft[]): SpawnSpec | null {
    const airline = this.rng.weighted(AIRLINES);
    const origin = this.rng.pick(airline.origins);
    const entry = ORIGIN_ENTRY[origin];
    const star = `${entry}${this.config}`;
    if (!entry || !this.airspace.transitions.has(star)) return null;
    let flightId = '';
    for (let tries = 0; tries < 20; tries++) {
      flightId =
        airline.alnum && this.rng.next() < 0.6
          ? `${this.rng.int(1, 9)}${this.rng.pick([...LETTERS])}${this.rng.pick([...LETTERS])}`
          : String(this.rng.int(1, 2999));
      if (!existing.some((a) => a.callsign === airline.icao + flightId)) break;
    }
    return {
      callsign: airline.icao + flightId,
      tele: airline.tele,
      flightId,
      type: this.rng.pick(airline.types),
      origin,
      star,
      fl: this.airspace.entries.get(entry)!.crossMaxFL + this.rng.pick([10, 20, 30]),
    };
  }

  place(spec: SpawnSpec, time: number, existing: Aircraft[], qnh: number): Aircraft | null {
    const tr = this.airspace.transitions.get(spec.star)!;
    const ent = this.airspace.entries.get(tr.entry)!;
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
    const squawks = new Set(existing.map((a) => a.squawk));
    let squawk = '';
    do {
      squawk = `${this.rng.int(1, 6)}${this.rng.int(0, 7)}${this.rng.int(0, 7)}${this.rng.int(0, 7)}`;
    } while (squawks.has(squawk));
    return {
      id: `${spec.callsign}-${++this.counter}`,
      callsign: spec.callsign,
      tele: spec.tele,
      flightId: spec.flightId,
      type: AIRCRAFT_TYPES[spec.type],
      origin: spec.origin,
      dest: this.airspace.icao,
      star: spec.star,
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
