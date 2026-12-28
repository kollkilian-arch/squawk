import { unstable, energy } from './aircraft';
import { parallelThreats } from './parallel';
import { Flow } from './flow';
import { TowerOps } from './tower';
import { fullTowerClearance, Operations } from './operations';
import { radioText, typedClearance } from './typed';
import { Controllers, type Position } from './controllers';
import { Aerodrome, airborne, frequency, unitOf, type LocalStation } from './aerodrome';
import { altFromFL, flFromAlt, loadAirspace, runwayFrame, transitionLevel, type Airspace } from './airspace';
import { updateAircraft } from './aircraft';
import { CALLSIGN_RE, parseCommand, type Command } from './commands';
import { dist } from './geo';
import { join, spokenFix, type Phrase } from './phraseology';
import {
  applyCommand,
  atcTransmission,
  callsignPhrase,
  goAroundCall,
  initialCall,
  playerStation,
  preflightError,
  readbackPhrase,
  sidSpeedLimit,
  startMissedApproach,
  unableReason,
  type PilotContext,
} from './pilot';
import { AirportWeather, type WeatherMode } from './conditions';
import { runwayStatus } from './runway-status';
import { lowVisibility, parseMetar, type Metar } from './metar';
import { Rng } from './rng';
import { checkSafety } from './separation';
import { TrafficGenerator } from './traffic';
import type { Aircraft } from './types';
import { Wind } from './wind';
import { VfrTraffic } from './vfr';
import { airportData, CONFIGS } from '../data/airport';

export type Speaker = 'ATC' | 'PILOT' | 'SYS';

export interface Transmission {
  time: number;
  from: Speaker;
  acId?: string;
  callsign?: string;
  text: string;
  spoken?: string;
  unit?: string;
}

export type GameEventKind =
  'parked' | 'handoff' | 'landed' | 'departed' | 'lowHandoff' | 'goAround' | 'los' | 'wake' | 'msaw' | 'stca' | 'left' | 'lateContact' | 'collision';

export interface GameEvent {
  time: number;
  kind: GameEventKind;
  handoff?: { from: string; to: string };
  acId: string;
  text: string;
}

export interface Score {
  points: number;
  landed: number;
  departed: number;
  lowHandoffs: number;
  goArounds: number;
  losEvents: number;
  losSeconds: number;
  wakeEvents: number;
  msawEvents: number;
  lateContacts: number;
  leftAirspace: number;
  collisions: number;
}

export const POINTS = {
  landed: 100,
  departed: 80,
  /** Handed to Center still levelled at the SID altitude instead of climbing towards cruise. */
  lowHandoff: -40,
  goAround: -150,
  los: -250,
  losPerSecond: -2,
  wake: -100,
  msaw: -100,
  lateContact: -25,
  left: -200,
  collision: -1000,
};

export interface WorldOptions {
  position?: Position;
  station?: LocalStation;
  seed?: number;
  config?: string;
  weatherMode?: WeatherMode;
  meanInterval?: number;
  /** Mean seconds between departures (0 = arrivals only). */
  depInterval?: number;
  living?: boolean;
  realism?: import('./operations').Realism;
  emergencies?: import('./operations').EmergencyRate;
  spawn?: boolean;
  qnh?: number;
  wind?: { dir: number; speed: number };
  startUtc?: number; // seconds since midnight
  /** Live weather: surface wind and QNH come from this METAR (overrides wind/qnh). */
  metar?: Metar | null;
  /** Mean seconds between VFR flights (0 = none). Only where the airport publishes VFR routes, and only with Tower open. */
  vfrInterval?: number;
}

interface RadioItem {
  channel: string;
  notBefore: number;
  from: Speaker;
  ac?: Aircraft;
  phrase: Phrase;
  onSent?: () => void;
  readback?: boolean;
}

const SAFETY_INTERVAL = 2;
const RUNWAY_OCCUPANCY_S = 50;
const REMOVE_RADIUS_NM = 75;
const REPEAT_CALL_S = 90;
/** Handed-off departures should be cleared at least this high (above the TMA traffic). */
const HANDOFF_MIN_FL = 100;

export class World implements PilotContext {
  time = 0;
  readonly flow = new Flow(this);
  readonly airspace: Airspace;
  readonly rng: Rng;
  readonly wind: Wind;
  qnh: number;
  atis: string;
  config: string;
  readonly weather: AirportWeather;
  conditions: Metar;

  get lvp() {
    return lowVisibility(this.conditions);
  }

  changeBlockers() {
    const blocked = new Set<string>();
    for (const ac of this.aircraft) {
      if (ac.done) continue;
      // Preserve every active clearance, including VFR circuits and missed approaches.
      if (!ac.local && ac.kind === 'dep') continue;
      if (ac.local && ['AIRBORNE', 'VFROUT', 'LEAVING', 'DONE'].includes(ac.local.phase)) continue;
      if (ac.kind === 'arr' && ac.local && ['VACATED', 'INBOUND', 'TAXI', 'ENTRY', 'STOPPED'].includes(ac.local.phase)) continue;
      blocked.add(ac.callsign);
    }
    for (const id of this.arrivalRunways) {
      const r = this.airspace.runways.get(id)!;
      if (this.tower.closed(id) > this.time) blocked.add(id + ' inspection');
      if ((this.occupiedUntil.get(id) ?? 0) > this.time) blocked.add(id + ' occupied');
      for (const a of runwayStatus(r, this.airspace.runways.get(r.opposite)!, this.aircraft).traffic) blocked.add(a.callsign);
    }
    return [...blocked];
  }
  readonly living?: Rng;
  readonly ops?: Operations;
  readonly tower: TowerOps;
  readonly startUtc: number;
  readonly metar: Metar | null;
  aircraft: Aircraft[] = [];
  /** Flights the player has given an instruction to. */
  private worked = new WeakSet<Aircraft>();
  score: Score = {
    points: 0,
    landed: 0,
    departed: 0,
    lowHandoffs: 0,
    goArounds: 0,
    losEvents: 0,
    losSeconds: 0,
    wakeEvents: 0,
    msawEvents: 0,
    lateContacts: 0,
    leftAirspace: 0,
    collisions: 0,
  };
  readonly controllers?: Controllers;
  readonly local?: Aerodrome;
  readonly traffic: TrafficGenerator;
  readonly vfr?: VfrTraffic;
  spawnEnabled: boolean;

  private tasks: { at: number; fn: () => void }[] = [];
  private radioQueue: RadioItem[] = [];
  private busyUntil = new Map<string, number>();
  private misheard = new WeakSet<Aircraft>();
  private radarTransfers = new Set<string>();

  private channel(ac: Aircraft) {
    return this.local?.linked ? frequency(ac, this).freq : 'primary';
  }

  private activeReadbacks = new WeakMap<Aircraft, { freq: string; text: string; until: number }>();

  /** Only the selected frequency affects draft readiness. Never reserve it for a preview. */
  radioStatus(ac: Aircraft) {
    const channel = this.channel(ac);
    const last = this.activeReadbacks.get(ac);
    const active = last && last.until > this.time ? last : undefined;
    return {
      seconds: Math.ceil(Math.max(this.time, this.busyUntil.get(channel) ?? 0, active?.until ?? 0) - this.time),
      freq: active?.freq ?? frequency(ac, this).freq,
      pending: this.radioQueue.some(r => r.readback && r.ac === ac && r.channel === channel),
      readback: active?.text,
    };
  }

  private occupy(ac: Aircraft, phrase: Phrase) {
    const channel = this.channel(ac);
    this.busyUntil.set(channel, Math.max(this.busyUntil.get(channel) ?? 0, this.time) + this.duration(phrase));
  }
  private occupiedUntil = new Map<string, number>();
  private lateCalled = new Set<string>();
  private activeNtz = new Set<string>();
  private active = { los: new Set<string>(), wake: new Set<string>(), msaw: new Set<string>(), stca: new Set<string>() };
  private txListeners: ((t: Transmission) => void)[] = [];
  private evListeners: ((e: GameEvent) => void)[] = [];

  constructor(opts: WorldOptions = {}) {
    if (opts.position) {
      this.controllers = new Controllers(this, opts.position);
      opts = { ...opts, station: 'ALL' };
    }
    this.rng = new Rng(opts.seed ?? 1);
    this.airspace = loadAirspace(airportData);
    this.config = opts.config ?? CONFIGS[0];
    this.metar = opts.metar ?? null;
    this.conditions = this.metar ?? parseMetar('CAVOK');
    const mw = this.metar?.wind;
    this.qnh = this.metar?.qnh ?? opts.qnh ?? this.rng.int(1003, 1023);
    // Wind from the METAR, else consistent with the runway configuration (westerly or easterly).
    const w = mw
      ? { dir: mw.dir ?? this.rng.int(0, 35) * 10, speed: mw.speed }
      : (opts.wind ?? { dir: (this.config !== CONFIGS[0] ? this.rng.int(6, 11) : this.rng.int(24, 29)) * 10, speed: this.rng.int(5, 15) });
    this.wind = new Wind(w.dir, w.speed);
    this.atis = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[this.rng.int(0, 25)];
    const mt = this.metar?.time;
    this.startUtc = opts.startUtc ?? (mt ? mt.hour * 3600 + mt.minute * 60 + 5 * 60 : 14 * 3600);
    const arrivals = opts.station === 'DEL' ? 0 : (opts.meanInterval ?? 110);
    const departures = opts.station === 'DEL' ? opts.depInterval || 100 : (opts.depInterval ?? (opts.station ? 100 : 0));
    const seed = opts.seed ?? 1;
    const schedule = opts.living ? { seed, start: this.startUtc } : undefined;
    if (opts.living) {
      this.living = new Rng(seed ^ 0xa173);
      this.ops = new Operations(seed, opts.realism ?? 'standard', opts.emergencies ?? 'auto');
    }
    this.traffic = new TrafficGenerator(this.rng, this.airspace, this.config, arrivals, departures, !!opts.station, schedule);
    if (opts.station) {
      this.local = new Aerodrome(this, opts.station);
      this.traffic.nextDeparture = 8;
      if (this.airspace.vfr && (opts.station === 'TWR' || opts.station === 'ALL') && opts.vfrInterval)
        this.vfr = new VfrTraffic(new Rng(seed ^ 0x5f0e), this.airspace, this.departureRunways[0], opts.vfrInterval, schedule,
          !this.ops || this.ops.realism === 'beginner' ? 0 : this.ops.realism === 'expert' ? 0.35 : 0.24);
    }
    this.tower = new TowerOps(this, seed, opts.emergencies ?? 'auto');
    this.spawnEnabled = opts.spawn ?? true;
    this.weather = new AirportWeather(this, opts.weatherMode ?? 'steady', seed);
  }

  get arrivalRunways(): string[] {
    return this.airspace.configs[this.config].arrivals;
  }

  get departureRunways(): string[] {
    const d = this.airspace.configs[this.config].departures;
    return d.north === d.south ? [d.north] : [d.north, d.south];
  }

  get transitionLevel(): number {
    return transitionLevel(this.airspace.transitionAltitude, this.qnh);
  }

  onTransmission(fn: (t: Transmission) => void) {
    this.txListeners.push(fn);
  }

  onEvent(fn: (e: GameEvent) => void) {
    this.evListeners.push(fn);
  }

  schedule(delay: number, fn: () => void) {
    this.tasks.push({ at: this.time + delay, fn });
    this.tasks.sort((a, b) => a.at - b.at);
  }

  addAircraft(ac: Aircraft) {
    if (this.ops && !ac.crew) {
      ac.crew = { delay: this.ops.realism === 'beginner' ? 1 : this.ops.crews.range(0.7, 3.2) };
    }
    this.aircraft.push(ac);
  }

  get(id: string | null | undefined): Aircraft | undefined {
    return id ? this.aircraft.find((a) => a.id === id) : undefined;
  }

  // ---------------------------------------------------------------- simulation

  step(dt = 1) {
    this.time += dt;
    this.weather.tick();
    this.flow.tick();
    while (this.tasks.length && this.tasks[0].at <= this.time) this.tasks.shift()!.fn();

    if (this.spawnEnabled && !this.weather.pending) {
      const ac = this.traffic.maybeSpawn(this.time, this.aircraft, this.qnh,
        (a) => !this.controllers || this.staffed(a) || this.controllers.canAccept(a));
      if (ac) this.local ? this.local.enter(ac) : this.addAircraft(ac);
      const dep = this.traffic.maybeSpawnDeparture(this.time, this.aircraft, this.qnh);
      if (dep) this.local ? this.local.enter(dep) : this.addAircraft(dep);
      const vfr = !this.lvp && this.vfr?.maybeSpawn(this.time, this.aircraft);
      if (vfr) this.local!.enter(vfr);
    }

    for (const ac of this.aircraft) {
      if (ac.done) continue;
      if (ac.lateral.kind === 'hold' && ac.lateral.phase !== 'toFix' && airborne(ac)) {
        const held = ac.holdTime = (ac.holdTime ?? 0) + dt;
        const stage = held >= 3300 ? 4 : held >= 2700 ? 3 : held >= 2100 ? 2 : 1;
        if ((ac.fuelStage ?? 0) < stage && ac.onFrequency && this.staffed(ac)) {
          ac.fuelStage = stage;
          const text = ['', 'established in the hold at '+ac.lateral.fix,'request diversion, fuel endurance limited',
            'minimum fuel','MAYDAY MAYDAY MAYDAY fuel'][stage];
          if (stage===4) ac.emergency = { severity:'MAYDAY', reason:'fuel' };
          this.queuePilot(ac,join([callsignPhrase(ac),{text,spoken:text}]));
        }
      }
      if (ac.local) {
        this.local!.step(ac, dt);
        continue;
      }
      updateAircraft(ac, dt, this);
      this.atcLogic(ac);
    }
    this.aircraft = this.aircraft.filter((a) => !a.done);
    this.local?.checkRunway();
    if (this.vfr && this.ops) this.ops.updateTraffic(this.aircraft.filter(airborne));
    this.ops?.tick(this);

    this.radioTick();
    if (this.local) this.tower.tick();
    this.controllers?.tick(
      (ac) =>
        (this.busyUntil.get(this.channel(ac)) ?? 0) <= this.time &&
        !this.radarTransfers.has(ac.id) &&
        !this.radioQueue.some((item) => item.ac === ac),
      (ac, cmd) => this.dispatch(cmd, ac.id, true).ok,
    );
    if ((!this.local || this.local.linked) && Math.floor(this.time / SAFETY_INTERVAL) !== Math.floor((this.time - dt) / SAFETY_INTERVAL))
      this.safety();
  }

  private atcLogic(ac: Aircraft) {
    // Pilot checks in after Center transfers the flight.
    if (ac.contactAt !== null && this.time >= ac.contactAt) {
      ac.contactAt = null;
      const contacted = () => {
        ac.onFrequency = true;
        ac.lastContactCall = this.time;
      };
      if (!this.local?.linked) contacted();
      let call = initialCall(ac, this, this.atis);
      if (this.living && this.staffed(ac) && this.living.next() < 0.25) {
        const exit = ac.sid && this.airspace.sids.get(ac.sid)?.exit;
        if (exit && this.airspace.fixes.has(exit)) {
          if (ac.crew) ac.crew.request = 'DCT ' + exit;
          call = join([call, { text: 'request direct ' + exit, spoken: 'request direct ' + spokenFix(exit) }]);
        } else if (ac.kind === 'arr' && ac.alt > ac.clearedAlt + 500) {
          if (ac.crew) ac.crew.request = 'LOWER';
          call = join([call, { text: 'request lower when available', spoken: 'request lower when available' }]);
        }
      }
      this.queuePilot(ac, call, 0, this.local?.linked ? contacted : undefined);
    } else if (ac.onFrequency && ac.control === 'incoming' && this.time - ac.lastContactCall > REPEAT_CALL_S) {
      const first = !this.lateCalled.has(ac.id);
      ac.lastContactCall = this.time;
      if (first && this.staffed(ac)) {
        // Penalised once per flight; the pilot keeps calling until answered.
        this.lateCalled.add(ac.id);
        this.score.lateContacts++;
        this.score.points += POINTS.lateContact;
        this.emitEvent('lateContact', ac, `${ac.callsign} called twice without a reply`);
      }
      const st = playerStation(ac, this).callsign;
      this.queuePilot(ac, join([{ text: st, spoken: st }, callsignPhrase(ac), { text: 'how do you read?', spoken: 'how do you read?' }]));
    }

    if (ac.sidSpeeds) {
      const lim = sidSpeedLimit(ac, this);
      if (ac.lateral.kind === 'route' || ac.lateral.kind === 'direct') ac.speedLimit = lim;
      if (lim === null && ac.lateral.kind === 'route') ac.sidSpeeds = false;
    }

    const appr = ac.approach;
    if (appr) {
      const rwy = this.airspace.runways.get(appr.runway)!;
      const along = runwayFrame(rwy, ac.pos).along;
      if (unstable(ac, rwy, along, this.ops?.realism)) return this.goAround(ac, 'unstable approach');
      if (ac.onFrequency && this.staffed(ac) && !appr.warned && along > 4 && along < 14 &&
          appr.locCaptured && energy(ac, rwy, along).status === 'HIGH') {
        appr.warned = true;
        const text = 'high, request additional track miles';
        this.queuePilot(ac, join([callsignPhrase(ac), { text, spoken: text }]));
      }
      if (appr.locCaptured && !appr.gsCaptured && along < 4) {
        this.goAround(ac, 'not established on the glidepath');
        return;
      }
      if (appr.locCaptured && along < 2 && ac.control !== 'transferred') {
        this.goAround(ac, 'no landing clearance');
        return;
      }
      if (appr.gsCaptured && along < 0.05) {
        if (this.tower.closed(rwy.id) || this.time < (this.occupiedUntil.get(rwy.id) ?? 0)) {
          this.goAround(ac, `runway ${rwy.id} occupied`);
          return;
        }
        const heavy = ac.type.wtc === 'H' || ac.type.wtc === 'J';
        const occupancy = this.living?.range(heavy ? 52 : 40, heavy ? 75 : 62) ?? RUNWAY_OCCUPANCY_S;
        this.occupiedUntil.set(rwy.id, this.time + occupancy);
        this.ops?.landed(this, ac);
        ac.done = 'landed';
        this.score.landed++;
        if (this.credited(ac)) this.score.points += POINTS.landed;
        this.emitEvent('landed', ac, `${ac.callsign} landed runway ${rwy.id}`);
        return;
      }
    }

    if (dist(ac.pos, { x: 0, y: 0 }) > REMOVE_RADIUS_NM) {
      ac.done = 'left';
      if (ac.control !== 'transferred') {
        this.score.leftAirspace++;
        if (this.staffed(ac)) this.score.points += POINTS.left;
        this.emitEvent('left', ac, `${ac.callsign} left your airspace`);
      }
    }
  }

  private goAround(ac: Aircraft, reason: string) {
    startMissedApproach(ac, this);
    this.score.goArounds++;
    if (this.staffed(ac) && !this.tower.closed(ac.expectedRunway)) this.score.points += POINTS.goAround;
    this.emitEvent('goAround', ac, `${ac.callsign} going around: ${reason}`);
    if (ac.control === 'transferred') {
      // Tower hands the flight back.
      ac.control = 'assumed';
      ac.onFrequency = false;
      ac.transferredAt = null;
      this.schedule(this.rng.range(15, 25), () => {
        ac.onFrequency = true;
        this.queuePilot(ac, goAroundCall(ac, reason, this));
      });
    } else {
      this.queuePilot(ac, goAroundCall(ac, reason, this));
    }
  }

  /** Departure handed to Center: score it, then Center climbs it to cruise and sends it on its way. */
  private departed(ac: Aircraft) {
    this.score.departed++;
    if (this.credited(ac)) this.score.points += POINTS.departed;
    const cfl = ac.clearedIsFL && ac.clearedFL !== null ? ac.clearedFL : Math.round(flFromAlt(ac.clearedAlt, this.qnh));
    this.emitEvent('departed', ac, `${ac.callsign} handed to Center (${ac.sid ?? ''}, cleared FL${String(cfl).padStart(3, '0')})`);
    if (cfl < HANDOFF_MIN_FL && !this.flow.active('handover', ac.id)) {
      this.score.lowHandoffs++;
      if (this.staffed(ac)) this.score.points += POINTS.lowHandoff;
      this.emitEvent(
        'lowHandoff',
        ac,
        `${ac.callsign} handed off level at FL${String(cfl).padStart(3, '0')}: climb departures before transfer`,
      );
    }
    this.schedule(this.rng.range(25, 45), () => {
      if (ac.done) return;
      if (ac.rfl !== null) {
        ac.clearedAlt = altFromFL(ac.rfl, this.qnh);
        ac.clearedIsFL = true;
        ac.clearedFL = ac.rfl;
      }
      const exit = ac.sid ? this.airspace.sids.get(ac.sid)?.exit : undefined;
      if (exit && ac.lateral.kind === 'heading') ac.lateral = { kind: 'direct', fix: exit };
      ac.assignedSpeed = null;
    });
  }

  private safety() {
    // Class D: VFR flights are not separated from IFR or from each other (traffic information only).
    const res = checkSafety(this.aircraft.filter((a) => airborne(a) && !a.vfr), this.airspace);
    const key = (a: Aircraft, b: Aircraft) => [a.id, b.id].sort().join('|');

    const ntz = new Set<string>();
    for (const [id, intruder] of parallelThreats(this.aircraft, this.airspace)) {
      const pair = id + '/' + intruder.id;
      ntz.add(pair);
      if (!this.activeNtz.has(pair)) this.sys('NTZ · ' + intruder.callsign + ' threatens ' + this.get(id)!.callsign);
    }
    this.activeNtz = ntz;
    const los = new Set<string>();
    for (const [a, b] of res.los) {
      if (!this.staffed(a) && !this.staffed(b)) continue;
      const k = key(a, b);
      los.add(k);
      this.score.losSeconds += SAFETY_INTERVAL;
      this.score.points += POINTS.losPerSecond * SAFETY_INTERVAL;
      if (!this.active.los.has(k)) {
        this.score.losEvents++;
        this.score.points += POINTS.los;
        const d = dist(a.pos, b.pos).toFixed(1);
        const v = Math.round(Math.abs(a.alt - b.alt) / 100) * 100;
        this.emitEvent('los', a, `SEPARATION LOST ${a.callsign} / ${b.callsign} (${d} NM, ${v} ft)`);
      }
    }
    this.active.los = los;

    const wake = new Set<string>();
    for (const w of res.wake) {
      if (!this.staffed(w.leader) && !this.staffed(w.follower)) continue;
      const k = key(w.leader, w.follower);
      wake.add(k);
      if (!this.active.wake.has(k)) {
        this.score.wakeEvents++;
        this.score.points += POINTS.wake;
        this.emitEvent(
          'wake',
          w.follower,
          `WAKE ${w.follower.callsign} (${w.follower.type.recat}) behind ${w.leader.callsign} (${w.leader.type.recat}): ${w.gap.toFixed(1)} NM, required ${w.required} NM`,
        );
      }
    }
    this.active.wake = wake;

    const msaw = new Set<string>();
    for (const a of res.msaw) {
      if (!this.staffed(a)) continue;
      msaw.add(a.id);
      if (!this.active.msaw.has(a.id)) {
        this.score.msawEvents++;
        this.score.points += POINTS.msaw;
        this.emitEvent('msaw', a, `MSAW ${a.callsign} below minimum vectoring altitude`);
      }
    }
    this.active.msaw = msaw;

    const stca = new Set<string>();
    for (const [a, b] of res.stca) {
      if (!this.staffed(a) && !this.staffed(b)) continue;
      const k = key(a, b);
      stca.add(k);
      if (!this.active.stca.has(k)) this.emitEvent('stca', a, `STCA ${a.callsign} / ${b.callsign}`);
    }
    this.active.stca = stca;
  }

  // ---------------------------------------------------------------- radio

  /** Expected time to readback and pilot input, without sampling a random delay. */
  draftDelay(ac: Aircraft, cmds: Command[], busy = this.radioStatus(ac).seconds) {
    const call = this.duration(atcTransmission(ac, cmds, this));
    return busy + Math.ceil(Math.max(call, ac.crew?.delay ?? 2)) + 2;
  }

  private duration(p: Phrase): number {
    return 1 + p.spoken.split(/\s+/).length * 0.32;
  }

  /** `answer` replaces the readback when the pilot cannot comply. */
  localTransmission(ac: Aircraft, instruction: Phrase, onReadback: () => void, answer?: Phrase) {
    const atc = join([callsignPhrase(ac), instruction]);
    this.emitTx({ time: this.time, from: 'ATC', acId: ac.id, callsign: ac.callsign, ...atc });
    this.occupy(ac, atc);
    const reply = instruction.text.startsWith('contact ')
      ? { text: instruction.text.slice(8) + ', goodbye', spoken: instruction.spoken.slice(8) + ', goodbye' }
      : instruction;
    this.queueReadback(ac, join([answer ?? reply, callsignPhrase(ac)]), this.staffed(ac) ? ac.crew?.delay ?? 1 : 1, onReadback);
  }

  private queueReadback(ac: Aircraft, phrase: Phrase, delay: number, onSent?: () => void) {
    this.radioQueue.push({ channel: this.channel(ac), notBefore: this.time + delay, from: 'PILOT', ac, phrase, onSent, readback: true });
  }

  queuePilot(ac: Aircraft, phrase: Phrase, delay = 0, onSent?: () => void) {
    this.radioQueue.push({ channel: this.channel(ac), notBefore: this.time + delay, from: 'PILOT', ac, phrase, onSent });
  }

  sys(text: string, ac?: Aircraft) {
    this.emitTx({ time: this.time, from: 'SYS', acId: ac?.id, callsign: ac?.callsign, text });
  }

  /** Starts every waiting call whose frequency is free: one at a time per frequency, all frequencies at once. */
  private radioTick() {
    for (;;) {
      const ready = (r: RadioItem) => r.notBefore <= this.time && (this.busyUntil.get(r.channel) ?? 0) <= this.time;
      // A pilot answers the controller before unsolicited calls waiting on the same frequency.
      let idx = this.radioQueue.findIndex((r) => r.readback && ready(r));
      if (idx < 0) idx = this.radioQueue.findIndex(ready);
      if (idx < 0) return;
      const item = this.radioQueue.splice(idx, 1)[0];
      if (item.ac?.done || (item.ac && item.channel !== this.channel(item.ac))) continue;
      const until = this.time + this.duration(item.phrase);
      this.busyUntil.set(item.channel, until);
      // onSent can change the owner or detach a flight before the pilot finishes speaking.
      if (item.readback && item.ac && this.staffed(item.ac)) {
        this.activeReadbacks.set(item.ac, { freq: frequency(item.ac, this).freq, text: item.phrase.text, until });
      }
      this.emitTx({
        time: this.time,
        from: item.from,
        acId: item.ac?.id,
        callsign: item.ac?.callsign,
        text: item.phrase.text,
        spoken: item.phrase.spoken,
      });
      item.onSent?.();
    }
  }

  receive(tx: Transmission[], events: GameEvent[]) {
    for (const t of tx) for (const fn of this.txListeners) fn(t);
    for (const e of events) for (const fn of this.evListeners) fn(e);
  }

  private emitTx(t: Transmission) {
    const ac = this.get(t.acId);
    if (ac) t.unit = unitOf(ac);
    for (const fn of this.txListeners) fn(t);
  }

  emitEvent(kind: GameEventKind, ac: Aircraft, text: string, handoff?: GameEvent['handoff']) {
    const e: GameEvent = { time: this.time, kind, acId: ac.id, text, handoff };
    for (const fn of this.evListeners) fn(e);
  }

  // ---------------------------------------------------------------- controller input

  resolveCallsign(token: string): { ac?: Aircraft; error?: string } {
    const live = this.aircraft.filter((a) => !a.done);
    const exact = live.find((a) => a.callsign === token);
    if (exact) return { ac: exact };
    const partial = live.filter((a) => a.callsign.endsWith(token) || a.flightId === token);
    if (partial.length === 1) return { ac: partial[0] };
    if (partial.length > 1) return { error: `Ambiguous callsign ${token}: ${partial.map((a) => a.callsign).join(', ')}` };
    return { error: `Unknown callsign ${token}` };
  }

  otherController(ac: Aircraft) {
    return unitOf(ac) + ' · AI';
  }

  staffed(ac: Aircraft) {
    return this.controllers?.staffed(ac) ?? true;
  }

  /** A finished flight earns points only if the player worked it, even when an AI position finishes it. */
  credited(ac: Aircraft) {
    return !this.controllers || this.worked.has(ac);
  }

  assume(id: string) {
    const ac = this.get(id);
    if (ac && this.staffed(ac) && ((!ac.local && !this.local?.linked) || ac.onFrequency) && ac.control === 'incoming')
      ac.control = 'assumed';
  }

  issue(input: string, selectedId: string | null, desk?: string): { ok: boolean; error?: string; acId?: string } {
    const text = input.trim().toUpperCase().replace(/,/g, '');
    const response = text.match(/^(?:(\S+) )?(PRIORITY|SERVICES|ROGER YOU HAVE PRIORITY|EMERGENCY SERVICES STANDING BY)$/);
    if (response && this.ops) {
      const ac = response[1] ? this.resolveCallsign(response[1]).ac : this.get(selectedId);
      if (!ac) return { ok: false, error: 'Select the aircraft requesting assistance' };
      if (desk && unitOf(ac) !== desk) return { ok: false, error: 'Flight belongs to ' + unitOf(ac) };
      return this.ops.respond(this, ac, response[2].includes('PRIORITY') ? 'PRIORITY' : 'SERVICES');
    }
    const converted = typedClearance(this, input, selectedId);
    if (this.ops?.realism === 'expert' && this.local) {
      const words = radioText(input).split(' ');
      if (CALLSIGN_RE.test(words[0]) || this.aircraft.some(a => a.callsign === words[0])) words.shift();
      if (fullTowerClearance(words[0]) && !(words[0] === 'CROSS' && words[1] === 'CONTROL' && words[2] === 'ZONE')) return { ok: false, error: 'Expert Tower · use full clearance with runway or route' };
    }
    const result = this.dispatch(converted, selectedId, false, desk);
    const ac = result.ok && this.get(result.acId ?? null);
    if (ac) this.worked.add(ac);
    return result;
  }

  private dispatch(input: string, selectedId: string | null, automatic: boolean, desk?: string): { ok: boolean; error?: string; acId?: string } {
    if (this.local && !this.local.linked) return this.local.issue(input, selectedId, automatic);
    const parsed = parseCommand(input);
    if (this.local) {
      const target = parsed.callsign ? this.resolveCallsign(parsed.callsign) : { ac: this.get(selectedId) };
      if (target.error) return { ok: false, error: target.error };
      if (desk && target.ac && unitOf(target.ac) !== desk) return { ok: false, error: 'Flight belongs to ' + unitOf(target.ac) };
      if (target.ac && !automatic && !this.staffed(target.ac)) return { ok: false, error: unitOf(target.ac) + ' is staffed by AI' };
      if (target.ac?.local) return this.local.issue(input, selectedId, automatic, desk);
      if (target.ac && (!target.ac.onFrequency || this.radarTransfers.has(target.ac.id)))
        return { ok: false, error: 'Wait for check-in or transfer' };
    }
    if (parsed.error) return { ok: false, error: parsed.error };
    let ac: Aircraft | undefined;
    if (parsed.callsign) {
      const r = this.resolveCallsign(parsed.callsign);
      if (r.error) return { ok: false, error: r.error };
      ac = r.ac;
    } else {
      ac = this.get(selectedId);
      if (!ac) return { ok: false, error: 'No aircraft selected: click a label or type a callsign first' };
    }
    if (!ac) return { ok: false, error: 'No aircraft' };
    if (parsed.commands.length === 0) {
      this.assume(ac.id);
      return { ok: true, acId: ac.id };
    }
    const error = this.radarError(ac, parsed.commands);
    if (error) return { ok: false, error, acId: ac.id };
    this.transmit(ac, parsed.commands);
    return { ok: true, acId: ac.id };
  }

  radarError(ac: Aircraft, commands: Command[]) {
    if (this.radarTransfers.has(ac.id)) return 'Wait for transfer';
    if (this.flow.active('initial',ac.id) && commands.some(c=>c.k==='altitude' || c.k==='fl'))
      return 'Initial level coordinated · cancel in Coord before changing level';
    if (commands.some(c=>c.k==='expect') && commands.some(c=>c.k==='ils')) return 'Issue either expectation or clearance';
    if (commands.some(c=>c.k==='goAround') && commands.length>1) return 'Issue the go-around separately';
    if (commands.filter(c=>['heading','direct','hold','cancel'].includes(c.k)).length>1 ||
      commands.some(c=>c.k==='ils') && commands.some(c=>['hold','cancel'].includes(c.k))) return 'Conflicting lateral instructions';
    for (const c of commands) {
      if (this.local?.linked && c.k === 'handoff') {
        if (c !== commands.at(-1)) return 'Give the frequency change last';
        if (c.to === 'TWR' && commands.some((cmd) => cmd.k !== 'speed' && cmd.k !== 'speedResume' && cmd !== c))
          return 'Only speed control may accompany a Tower transfer';
        if (c.to === 'TWR' && !ac.approach?.locEstablished) return 'Wait until established on the localizer';
      }
      const err = preflightError(ac, c, this, commands);
      if (err) return err;
    }
  }

  /** Controller transmits instructions to an aircraft; pilot reads back and executes. */
  transmit(ac: Aircraft, cmds: Command[]) {
    const atc = atcTransmission(ac, cmds, this);
    this.emitTx({ time: this.time, from: 'ATC', acId: ac.id, callsign: ac.callsign, text: atc.text, spoken: atc.spoken });
    this.occupy(ac, atc);

    if (!ac.onFrequency) {
      const where =
        ac.control === 'transferred' ? `is on ${ac.kind === 'dep' ? 'Center' : 'Tower'} frequency` : 'is not on your frequency yet';
      this.schedule(3, () => this.sys(`(no reply: ${ac.callsign} ${where})`, ac));
      return;
    }
    if (ac.control === 'incoming') ac.control = 'assumed';

    if (this.ops?.realism !== 'beginner' && this.rng.next() < 0.02) {
      this.queueReadback(ac, join([{ text: 'Say again', spoken: 'say again' }, callsignPhrase(ac)]), this.rng.range(1, 2.5));
      return;
    }

    // Only an isolated vector can be misheard. A correction cannot be misheard a second time.
    const vector = cmds[0];
    if (this.living && this.ops?.realism !== 'beginner' && this.staffed(ac) && cmds.length === 1 && vector.k === 'heading' && !vector.after && !vector.urgent &&
        !ac.approach && !this.misheard.has(ac) && this.living.next() < (this.ops?.realism === 'expert' ? 0.14 : 0.07)) {
      this.misheard.add(ac);
      const hdg = vector.hdg > 340 ? vector.hdg - 20 : vector.hdg + 20;
      cmds = [{ ...vector, hdg }];
    }
    const accepted: Command[] = [];
    const parts: Phrase[] = [];
    for (const c of cmds) {
      const unable = unableReason(ac, c, this);
      if (unable) parts.push({ text: unable, spoken: unable.replace(/ kt/g, ' knots') });
      else {
        accepted.push(c);
        parts.push(readbackPhrase(ac, c, this));
      }
    }
    parts.push(callsignPhrase(ac));
    const handoff = accepted.find((c) => c.k === 'handoff');
    if (this.local?.linked && handoff) this.radarTransfers.add(ac.id);
    const readback = join(parts);
    this.queueReadback(ac, readback, (this.staffed(ac) ? ac.crew?.delay : undefined) ?? this.rng.range(1, 2.5), () => {
      this.schedule(this.rng.range(1, 3), () => {
        if (handoff) this.radarTransfers.delete(ac.id);
        if (ac.done || ac.local) return;
        if (this.local?.linked && handoff?.to === 'TWR') {
          if (ac.approach?.locEstablished) {
            for (const cmd of accepted) if (cmd !== handoff) applyCommand(ac, cmd, this);
            if (ac.crew) ac.crew.request = undefined;
            this.local.receiveFinal(ac);
          }
          return;
        }
        for (const c of accepted) {
          if (ac.crew && (c.k === 'handoff' || (c.k === 'direct' && ac.crew.request === 'DCT ' + c.fix) ||
              (ac.crew.request === 'LOWER' && (c.k === 'altitude' || c.k === 'fl') && (c.k === 'fl' ? altFromFL(c.fl, this.qnh) : c.ft) < ac.clearedAlt)))
            ac.crew.request = undefined;
          applyCommand(ac, c, this);
        }
        if (handoff?.to === 'CTR') this.departed(ac);
      });
    });
  }

  utcString(): string {
    const t = Math.floor(this.startUtc + this.time) % 86400;
    const hh = String(Math.floor(t / 3600)).padStart(2, '0');
    const mm = String(Math.floor((t % 3600) / 60)).padStart(2, '0');
    const ss = String(t % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
}
