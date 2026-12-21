import { parallelDeviation, parallelThreats, simultaneousMissed } from '../sim/parallel';
import { departureTimes } from './tower-board';
import { pathLength } from '../sim/tower';
import { airborne } from '../sim/aerodrome';
import { updateAircraft } from '../sim/aircraft';
import { runwayFrame } from '../sim/airspace';
import type { Command } from '../sim/commands';
import { dist } from '../sim/geo';
import { applyCommand } from '../sim/pilot';
import { radarConflict, wakeMinimum } from '../sim/separation';
import type { Aircraft } from '../sim/types';
import type { World } from '../sim/world';

export interface Conflict {
  id: string;
  callsign: string;
  start: number;
  end: number;
}

export interface Projection {
  samples: Aircraft[];
  conflicts: Conflict[];
  ntzAt?: number;
}

export interface Arrival {
  id: string;
  callsign: string;
  runway: string;
  eta: number;
  provisional: boolean;
  recat: Aircraft['type']['recat'];
  gap?: number;
  required?: number;
  spacing?: number;
}

/** One immutable traffic sample per sweep. Integrate tracks lazily and share them between windows. */
export class RadarForecast {
  readonly departures: { ac: Aircraft; ready: number; taxi: number; entry: number; roll: number }[] = [];
  readonly flights = new Map<string, Aircraft>();
  private tracks = new Map<string, Aircraft[]>();
  private sequence?: Arrival[];
  private drafts = new Map<string, { key: string; track: Aircraft[] }>();
  private busy = new Map<string, number>();
  private pairs = new Map<string, ReturnType<RadarForecast['measure']>>();
  readonly runways: string[];
  readonly ntzThreats: Map<string, Aircraft>;
  readonly pairedMissed: boolean;
  readonly time: number;

  constructor(private world: World, aircraft = world.aircraft) {
    this.time = world.time;
    this.runways = [...world.arrivalRunways];
    this.pairedMissed = simultaneousMissed(aircraft, world.airspace, world.departureRunways[0]);
    for (const a of world.aircraft) {
      const f = a.local;
      if (a.done || !f || a.kind !== 'dep' || airborne(a) || ['DONE','ROLL','QUEUED'].includes(f.phase)) continue;
      const ready = Math.max(0, (f.readyAt ?? f.moveAt ?? world.time) - world.time);
      const near = ['SHORT','LINED','ENTERING','TAXI'].includes(f.phase);
      const estimates = near ? departureTimes(world,a) : undefined;
      const taxi = f.phase==='ENTERING' ? 0 : f.route.length ? Math.ceil(pathLength(a.pos, f.route) * 200) :
        ['SHORT','LINED','ENTERING'].includes(f.phase) ? 0 : 240;
      const entry = estimates ? Math.round((estimates.entry[0]+estimates.entry[1])/2) : 35;
      const roll = estimates ? Math.round((estimates.roll[0]+estimates.roll[1])/2) : 45;
      this.departures.push({ ac: structuredClone(a), ready, taxi, entry, roll });
    }
    for (const ac of aircraft) {
      if (ac.done || !airborne(ac)) continue;
      this.flights.set(ac.id, structuredClone(ac));
      this.busy.set(ac.id, world.radioStatus(ac).seconds);
    }
    this.ntzThreats = parallelThreats([...this.flights.values()], world.airspace);
  }

  private atThreshold(ac: Aircraft) {
    const approach = ac.approach;
    return approach?.locCaptured && runwayFrame(this.world.airspace.runways.get(approach.runway)!, ac.pos).along <= 0;
  }

  /** Index is elapsed seconds. Never step the real pilot, radio, scoring or random generators. */
  private track(id: string, seconds: number, commands: Command[] = []) {
    const source = this.flights.get(id)!;
    const key = commands.length ? JSON.stringify(commands) : '';
    const draft = key ? this.drafts.get(id) : undefined;
    const points = key ? (draft?.key === key ? draft.track : [source]) : this.tracks.get(id) ?? [source];
    const last = points.at(-1)!;
    if (points.length > seconds || this.atThreshold(last)) return points;
    const sim = structuredClone(last);
    const delay = commands.length ? this.world.draftDelay(source, commands, this.busy.get(id)) : Infinity;
    for (let t = points.length; t <= seconds; t++) {
      if (t === delay) for (const cmd of commands) applyCommand(sim, cmd, this.world);
      updateAircraft(sim, 1, this.world);
      // Dynamics replace pos and mutate the lateral and approach modes in place.
      points.push({ ...sim, lateral: { ...sim.lateral }, approach: sim.approach && { ...sim.approach } });
      if (this.atThreshold(sim)) break;
    }
    if (key) this.drafts.set(id, { key, track: points });
    else this.tracks.set(id, points);
    return points;
  }

  speedChange(id: string) {
    const track=this.track(id,10);
    return Math.round(track[Math.min(10,track.length-1)].ias-track[0].ias);
  }

  closest(a: string, b: string, seconds = 300) {
    if (a === b || !this.flights.has(a) || !this.flights.has(b)) return;
    const key = [a, b, seconds].join('|');
    if (!this.pairs.has(key)) this.pairs.set(key, this.measure(a, b, seconds));
    return this.pairs.get(key);
  }

  private measure(a: string, b: string, seconds: number) {
    const first = this.track(a, seconds);
    const second = this.track(b, seconds);
    const limit = Math.min(first.length - 1, second.length - 1, seconds);
    let time = 0, distance = dist(first[0].pos, second[0].pos);
    for (let t = 1; t <= limit; t++) {
      const d = dist(first[t].pos, second[t].pos);
      if (d < distance - 0.00001) {
        time = t;
        distance = d;
      }
    }
    const vertical = Math.abs(first[time].alt - second[time].alt);
    const opening = !time && limit > 0 && dist(first[1].pos, second[1].pos) > distance + 0.00001;
    return { time, distance, vertical, opening, limited: time === seconds };
  }

  project(id: string, commands: Command[], seconds: number, check = true): Projection {
    const ac = this.flights.get(id)!;
    const samples = this.track(id, seconds, commands).slice(0, seconds + 1);
    const conflicts: Conflict[] = [];
    if (check && !ac.vfr) for (const b of this.flights.values()) {
      if (b.id === id || b.vfr) continue;
      const other = this.track(b.id, seconds);
      let interval: Conflict | undefined;
      for (let t = 0; t < Math.min(samples.length, other.length); t++) {
        if (!radarConflict(samples[t], other[t], this.world.airspace)) {
          interval = undefined;
        } else if (interval) interval.end = t;
        else {
          interval = { id: b.id, callsign: b.callsign, start: t, end: t };
          conflicts.push(interval);
        }
      }
    }
    conflicts.sort((a, b) => a.start - b.start);
    const ntzAt = this.world.airspace.icao === 'EDDM'
      ? samples.findIndex(a => parallelDeviation(a, this.world.airspace) === 'NTZ') : -1;
    return ntzAt < 0 ? { samples, conflicts } : { samples, conflicts, ntzAt };
  }

  arrivals(draft?: { id: string; commands: Command[] }): Arrival[] {
    if (!draft && this.sequence) return this.sequence;
    const trial = draft && this.track(draft.id, 600, draft.commands);
    const rows: Arrival[] = [];
    for (const ac of this.flights.values()) {
      const lat = ac.lateral;
      if (ac.kind !== 'arr' || ac.vfr || ac.local?.phase === 'MISSED' || lat.kind === 'missed' ||
          lat.kind === 'hold' || (lat.kind === 'direct' && lat.thenHold)) continue;
      const proposed = draft?.id === ac.id ? trial : undefined;
      if (proposed && draft?.commands.some(c => c.k === 'goAround')) continue;
      const runway = proposed?.at(-1)?.approach?.runway ?? ac.approach?.runway ?? ac.expectedRunway;
      if (!this.runways.includes(runway)) continue;
      const r = this.world.airspace.runways.get(runway)!;
      const track = proposed ?? (ac.approach && this.track(ac.id, 600));
      const captured = track && this.atThreshold(track.at(-1)!);
      // Before intercept, direct distance at current groundspeed is only a planning estimate.
      const eta = captured ? track.length - 1 : Math.round(3600 * dist(ac.pos, r.thr) / Math.max(1, ac.gs));
      rows.push({ id: ac.id, callsign: ac.callsign, runway, eta, provisional: !captured, recat: ac.type.recat });
    }
    rows.sort((a, b) => a.eta - b.eta);
    const previous = new Map<string, Arrival>();
    for (const row of rows) {
      const lead = previous.get(row.runway);
      if (lead) {
        row.gap = row.eta - lead.eta;
        row.required = wakeMinimum(lead.recat, row.recat);
        if (!lead.provisional && !row.provisional) {
          const follower = (trial && row.id === draft?.id ? trial : this.track(row.id, lead.eta))[lead.eta];
          const r = this.world.airspace.runways.get(row.runway)!;
          if (follower.approach?.locCaptured) row.spacing = Math.max(0, runwayFrame(r, follower.pos).along);
        }
      }
      previous.set(row.runway, row);
    }
    if (!draft) this.sequence = rows;
    return rows;
  }
}
