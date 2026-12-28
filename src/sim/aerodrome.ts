import { runwayFrame, sidLabel, type RunwayEnd, type Station } from './airspace';
import { simultaneousMissed } from './parallel';
import { unstable, gsAltitude, minimumsNm, updateAircraft } from './aircraft';
import { CALLSIGN_RE } from './commands';
import { bearing, dirVec, dist, type Vec } from './geo';
import { callsignPhrase, goAroundCall, playerStation, spokenSid, startMissedApproach } from './pilot';
import { join, spellChars, spokenAltitude, spokenFL, spokenFrequency, spokenRunway, type Phrase } from './phraseology';
import type { Aircraft } from './types';
import { assignStand } from './parking';
import { planTaxi, taxiPhrase, type TaxiPlan } from './taxi';
import { apronEntries, layout, runwayAccess } from './surface';
import type { World } from './world';
import {
  BASE_NM, CIRCUIT_KT, CRUISE_KT, EXTEND_NM, circuit, circuitSide, downwind, exitRoute,
  flyTrack, followPath, joinRoute, orbit, turnLead, vfrType,
} from './vfr';

type SurfaceUnit = 'DEL' | 'APR' | 'GRD' | 'TWR';
/** Airports without apron entries (Nuremberg) have no Apron unit: Ground taxis from the stand. */
export const hasApron = apronEntries.size > 0;
export type LocalStation = SurfaceUnit | 'ALL';

export function unitOf(ac: Aircraft) {
  return ac.local?.owner ?? (ac.kind === 'dep' ? 'DEP' : 'APP');
}

export function displayUnit(ac: Aircraft) {
  if (ac.control === 'transferred') return ac.kind === 'dep' ? 'CTR' : 'PARK';
  return unitOf(ac);
}

/** Phases of a VFR flight in the air outside the final approach. */
const VFR_PHASES = ['VFRIN', 'CIRCUIT', 'DOWNWIND', 'VFROUT', 'LEAVING'];

export function airborne(ac: Aircraft) {
  return !ac.local || ['FINAL', 'LANDING', 'AIRBORNE', 'MISSED', ...VFR_PHASES].includes(ac.local.phase);
}

export function frequency(ac: Aircraft, w: World, unit = unitOf(ac)): Station {
  const st = w.airspace.stations;
  const r = w.airspace.runways.get(ac.expectedRunway)!;
  switch (unit) {
    case 'DEL':
      return st.delivery;
    case 'APR': {
      const area = ac.local?.stand[0];
      return st.apron[area === '2' || area === '3' ? area : '1'];
    }
    case 'GRD':
      return st.ground[sector(r)];
    case 'TWR':
      return r.tower;
    default:
      return playerStation(ac, w);
  }
}

/** The station a unit hands this flight to, with its frequency: the sector's Ground, the runway's Tower, the SID's Radar. */
export function stationFor(ac: Aircraft, w: World, unit: string): Station | undefined {
  const st = w.airspace.stations;
  switch (unit) {
    case 'DEL':
    case 'APR':
    case 'GRD':
      return frequency(ac, w, unit);
    case 'TWR':
      return w.airspace.runways.get(ac.approach?.runway ?? ac.expectedRunway)?.tower;
    case 'APP':
      return st.approach;
    case 'DEP':
      return st.departure[(ac.sid && w.airspace.sids.get(ac.sid)?.sector) || 'N'];
    case 'CTR':
      return st.center;
  }
}

const UNITS = ['DEL', 'APR', 'GRD', 'TWR', 'DEP', 'APP', 'CTR'];

/**
 * Who the flight talks to next, for the controller's frequency notes: a transfer already under way,
 * the contact instruction it is waiting for, the contact that goes with its next instruction,
 * or else the next unit along its way (departures DEL, APR, GRD, TWR, DEP, CTR; arrivals APP, TWR, GRD, APR).
 */
export function nextStation(ac: Aircraft, w: World): { unit: string; station: Station } | undefined {
  if (ac.done || ac.control === 'transferred') return;
  const at = (unit: string | undefined) => {
    const station = unit ? stationFor(ac, w, unit) : undefined;
    return unit && station ? { unit, station } : undefined;
  };
  const f = ac.local;
  if (!f) return at(ac.kind === 'dep' ? 'CTR' : 'TWR');
  if (!hasApron && f.linked && !w.controllers && f.phase === 'REQUEST') return at('TWR');
  // Local VFR stays with Tower for circuits or frequency release at the zone boundary.
  if (ac.vfr && (airborne(ac) || (ac.kind === 'dep' && f.owner === 'TWR'))) return;
  if (f.nextContact) return at(f.nextContact);
  const keys = localActions(ac).map(([key]) => key);
  const contact = keys.find((k) => UNITS.includes(k));
  if (contact) return at(contact);
  for (const key of keys) {
    const next = nextContact(ac, key);
    if (next) return at(next.to);
  }
  const owner = f.owner ?? 'TWR';
  const along =
    ac.kind === 'dep'
      ? { DEL: f.linked && hasApron ? 'APR' : 'GRD', APR: 'GRD', GRD: 'TWR', TWR: 'DEP' }[owner]
      : { TWR: 'GRD', GRD: f.linked && hasApron ? 'APR' : undefined, APR: undefined, DEL: undefined }[owner];
  return at(along);
}

export function isTakeoff(cmd?: string): cmd is 'TO' | 'ITO' {
  return cmd === 'TO' || cmd === 'ITO';
}

const takeoffActions = { TO: 'Clear for takeoff', ITO: 'Immediate departure' };

const actions = {
  REQUEST: { CLR: 'Issue IFR clearance' },
  CLEARED: { GRD: 'Contact Ground' },
  STAND: { PUSH: 'Approve pushback' },
  PUSHING: {},
  READY: { TAXI: 'Taxi to holding point (standard route)', ENTRY: 'Taxi to apron entry (standard route)' },
  ENTRY: { TAXI: 'Continue taxi' },
  TAXI: { HOLD: 'Hold position' },
  STOPPED: { TAXI: 'Resume taxi' },
  HOLDING: { TWR: 'Contact Tower' },
  QUEUED: {},
  SHORT: { LUAW: 'Line up and wait', ...takeoffActions },
  ENTERING: takeoffActions,
  LINED: takeoffActions,
  ROLL: {},
  AIRBORNE: { DEP: 'Contact Departure' },
  FINAL: { LAND: 'Clear to land', TGO: 'Clear touch and go', GA: 'Go around', CONTINUE: 'Continue approach' },
  LANDING: { GA: 'Go around' },
  ROLLOUT: {},
  VACATED: { GRD: 'Contact Ground' },
  INBOUND: { TAXI: 'Taxi to stand (standard route)', ENTRY: 'Taxi to apron entry (standard route)' },
  MISSED: { APP: 'Contact Approach' },
  DONE: {},
  VFRIN: { JOIN: 'Enter control zone, join downwind' },
  CIRCUIT: {},
  DOWNWIND: { REPORT: 'Report final', EXTEND: 'Extend downwind', BASE: 'Turn base, report final', LAND: 'Clear to land', TGO: 'Clear touch and go' },
  VFROUT: {},
  LEAVING: { FCA: 'Approve frequency change' },
};
type Phase = keyof typeof actions;
export interface LocalFlight {
  phase: Phase;
  owner?: SurfaceUnit;
  linked?: boolean;
  stand: string;
  standPos?: Vec;
  route: Vec[];
  pending?: string;
  readyAt?: number;
  preparation?: 'PREP' | 'START';
  timing?: ReturnType<import('./operations').Operations['departureTiming']>;
  clearedAt?: number;
  enginesAt?: number;
  moveAt?: number;
  offer?: { name: string; expires: number };
  approvedEntry?: string;
  rejected?: boolean;
  exitChecked?: boolean;
  blockedExit?: boolean;
  blockedAt?: number;
  alternateExit?: string;
  rollAcceleration?: number;
  exitSpeed?: number;
  nextContact?: string;
  takeoff?: 'TO' | 'ITO';
  entry?: string;
  remaining?: Vec[];
  intersection: string;
  /** Time of the last movement clearance. Resolves who gives way when two flights meet. */
  since?: number;
  /** Waiting for traffic ahead. */
  yielding?: boolean;
  /** When the wait began, and whether the pilot has already reported it. */
  waitSince?: number;
  waitReported?: boolean;
  /** Rest of a taxi clearance that stops short of its destination (hold short of a taxiway). */
  resume?: Vec[];
  /** Where the cleared route stops, when it is a hold short. */
  holdAt?: string;
  /** Taxiways of the cleared route, in order. */
  via?: string[];
  /** Holding point and line-up for the intersection the controller chose. */
  customRoute?: boolean;
  /** VFR in the air: the points still to fly, and the landing clearance given on downwind. */
  air?: Vec[];
  behind?: { id: string; callsign: string };
  manualOrbit?: number;
  orbitLimit?: number;
  autoOrbit?: boolean;
  shortApproach?: boolean;
  reportFinal?: boolean;
  continued?: boolean;
  extended?: boolean;
  base?: boolean;
  orbit?: { center: Vec; track: number; side: number };
  landing?: 'LAND' | 'TGO';
  touchAndGo?: boolean;
  /** When the VFR flight reported downwind. */
  downwindAt?: number;
}

// A frequency change can be issued with the clearance which leads to it.
// Keep the original controller responsible until the aircraft reaches the limit.
export function nextContact(ac: Aircraft, cmd: string) {
  const f = ac.local!;
  if (cmd === 'CLR') return { to: f.linked && hasApron ? 'APR' : 'GRD', when: '' };
  if (cmd === 'ENTRY' && (f.linked || f.owner === 'APR')) return { to: ac.kind === 'dep' ? 'GRD' : 'APR', when: 'at entry ' + f.entry };
  if (cmd === 'TAXI' && ac.kind === 'dep' && f.owner === 'GRD' && f.phase !== 'STOPPED') return { to: 'TWR', when: 'at the holding point' };
  if (isTakeoff(cmd) && !ac.vfr) return { to: 'DEP', when: 'when airborne' };
  if (cmd === 'LAND') return { to: 'GRD', when: 'when vacated' };
  if (cmd === 'GA' && !ac.vfr) return { to: 'APP', when: '' };
}

export function taxiVia(ac: Aircraft, r: RunwayEnd, cmd: string) {
  const f = ac.local!;
  const stand = standFor(ac, r);
  const names = ac.kind === 'arr' ? stand.inbound : stand.outbound;
  const boundary = names.indexOf(f.entry!);
  return cmd === 'ENTRY' ? names.slice(0, Math.max(0, boundary)) : f.phase === 'ENTRY' || f.remaining ? names.slice(boundary + 1) : names;
}

/** Runway-holding positions lie about 105 m from the centreline: an arrival whose tail is past them (120 m) no longer occupies the runway. */
const CLEAR_OF_RUNWAY_NM = 120 / 1852;

/** The arrival is still in its rollout phase (it has not reported vacated) but is already clear of the runway on its exit. */
export function clearOfRunway(r: RunwayEnd, b: Aircraft) {
  return b.local?.phase === 'ROLLOUT' && Math.abs(runwayFrame(r, b.pos).xte) > CLEAR_OF_RUNWAY_NM;
}

/** A stopped departure can also identify the aircraft already rolling past its entry. */
export function landingTraffic(w: World, ac: Aircraft) {
  const r = w.airspace.runways.get(ac.expectedRunway)!;
  if (ac.local?.phase === 'SHORT') {
    const rolling = w.aircraft.find(b => !b.done && b.kind === 'arr' && b.expectedRunway === r.id && b.local?.phase === 'ROLLOUT' && !clearOfRunway(r, b));
    if (rolling) return rolling;
  }
  const distance = (a: Aircraft) => runwayFrame(r, a.pos).along;
  const first = w.aircraft.filter(b => b !== ac && !b.done && b.expectedRunway === r.id &&
    (b.local?.phase === 'FINAL' || b.local?.phase === 'LANDING') && distance(b) > 0 && distance(b) <= 5)
    .sort((a, b) => distance(a) - distance(b))[0];
  return first?.local?.phase === 'LANDING' && !first.local.touchAndGo && !first.local.pending ? first : undefined;
}

export function groundWait(f: LocalFlight, now: number) {
  const until = f.readyAt ?? f.moveAt;
  if (until === undefined) return;
  const seconds = Math.ceil(until - now);
  if (seconds <= 0) return f.readyAt !== undefined ? 'CALLING' : undefined;
  const label = f.moveAt !== undefined ? (f.phase === 'PUSHING' ? 'TUG' : 'TAXI') : f.preparation ?? 'DLY';
  return label + ' ' + seconds + 's';
}

export function localActions(ac: Aircraft, w?: World): [string, string][] {
  const f = ac.local!;
  if (!ac.onFrequency || f.readyAt !== undefined || f.pending || (f.phase === 'AIRBORNE' && f.nextContact)) return [];
  if (f.behind) return [['CANCEL', 'Cancel conditional line-up']];
  if (f.phase === 'VFRIN' && ac.vfr?.exit) return [['CROSS', 'Clear transit via ' + ac.vfr.exit]];
  if (f.phase === 'INBOUND' && !f.stand) return [];
  // Already cleared for takeoff before reaching the centre line.
  if (f.phase === 'ENTERING' && f.takeoff) return [];
  const leader = w && (f.phase === 'SHORT' || f.phase === 'DOWNWIND') ? landingTraffic(w, ac) : undefined;
  if (f.phase === 'SHORT' && leader) return [...Object.entries(actions.SHORT), ['BEHIND ' + leader.callsign + ' LUAW', 'Line up behind ' + leader.callsign]];
  if (f.phase === 'DOWNWIND') {
    if (f.landing) return [];
    if (f.manualOrbit) return [['RESUME', 'Resume downwind']];
    const choices: [string, string][] = Object.entries(actions.DOWNWIND).filter(([key]) => {
      if (key === 'REPORT') return !f.reportFinal;
      if (key === 'EXTEND') return !f.extended && !f.base;
      if (key === 'BASE') return f.extended;
      return true;
    });
    if (!f.base && !f.orbit) {
      if (leader) choices.push(['FOLLOW ' + leader.callsign, 'Number two behind ' + leader.callsign]);
      choices.push(['ORBITL', 'Orbit left'], ['ORBITR', 'Orbit right']);
      if (!f.shortApproach && !f.extended) choices.push(['SHORTAPP', 'Make short approach']);
    }
    return choices;
  }
  const boundary = ac.kind === 'dep' ? 'APR' : 'GRD';
  if ((f.linked || f.owner === 'APR') && hasApron) {
    if (f.phase === 'CLEARED') return [['APR', 'Contact Apron']];
    if (f.owner === boundary) {
      if (f.phase === 'READY' || f.phase === 'INBOUND') return [['ENTRY', 'Taxi to apron entry ' + f.entry]];
      if (f.phase === 'ENTRY' || (f.phase === 'TAXI' && !f.nextContact && f.remaining && nearBoundary(ac))) {
        const handoff: [string, string] = ac.kind === 'dep' ? ['GRD', 'Contact Ground'] : ['APR', 'Contact Apron'];
        return f.phase === 'TAXI' ? [handoff, ['HOLD', 'Hold position']] : [handoff];
      }
    } else if (f.phase === 'TAXI' && f.remaining)
      return [
        ['TAXI', 'Continue beyond entry'],
        ['HOLD', 'Hold position'],
      ];
  }
  // Tower can clear a departure that is already on its way into the holding point, before it has stopped.
  if (f.phase === 'TAXI' && ac.kind === 'dep' && f.owner === 'TWR' && !f.yielding && f.route.length && routeLength(ac) < CLEARANCE_RANGE)
    return [
      ['LUAW', 'Line up and wait'],
      ['TO', takeoffActions.TO],
      ['ITO', takeoffActions.ITO],
      ['HOLD', 'Hold position'],
    ];
  // Ground may hand a departure to Tower on the last stretch to the holding point, before it stops.
  if (f.phase === 'TAXI' && ac.kind === 'dep' && f.owner === 'GRD' && !f.remaining && !f.nextContact && routeLength(ac) < HANDOFF_RANGE)
    return [
      ['TWR', 'Contact Tower'],
      ['HOLD', 'Hold position'],
    ];
  return Object.entries(actions[f.phase]).filter(([key]) => (key !== 'ENTRY' || f.entry) && (key !== 'TGO' || ac.vfr));
}

/** Apron lane a pushback must find clear, where no apron entry bounds it. */
const LANE_NM = 0.15;
/** Taxi distance to the holding point within which Ground can call Tower. */
const HANDOFF_RANGE = 0.4;
/** Taxi distance to the holding point within which Tower can give line-up or takeoff clearance. */
const CLEARANCE_RANGE = 0.25;
/** A pilot goes around if the runway is still occupied this close to the threshold. */
/** Two aircraft on the runway closer than this have collided. */
const COLLISION_RANGE = 0.03;
/** Spacing at which a taxiing aircraft stops behind the one ahead, and where it moves off again. */
const FOLLOW_STOP = 0.07;
const FOLLOW_GO = 0.09;
/** An aircraft this close to the centre line ahead is in the way. */
const FOLLOW_WIDTH = 0.02;

function routeLength(ac: Aircraft) {
  let length = 0;
  let from = ac.pos;
  for (const p of ac.local!.route) {
    length += dist(from, p);
    from = p;
  }
  return length;
}

export function requestedEntry(f: LocalFlight) {
  if (f.phase === 'READY' || f.phase === 'ENTRY' || (f.phase === 'TAXI' && f.remaining)) return f.approvedEntry;
}

/** Words after the instruction that describe a taxi route, up to a following frequency change. */
function routeWords(tokens: string[]) {
  const end = tokens.findIndex((t, i) => i > 0 && ['APR', 'GRD', 'TWR', 'DEP', 'APP'].includes(t));
  return tokens.slice(1, end < 0 ? undefined : end);
}

/** The route as it is cleared: what the aircraft is following or will follow after a stop. */
export function clearedRoute(ac: Aircraft): Vec[] {
  const f = ac.local!;
  return [...f.route, ...(f.resume ?? []), ...(f.remaining ?? [])];
}

/** Written clearance for a planned route; the spoken form spells the taxiway names. */
function taxiClearance(plan: TaxiPlan): Phrase {
  const { text, spoken } = taxiPhrase(plan);
  const lower = (t: string) => t.replace(/HOLDING POINT|RUNWAY|STAND|ENTRY|SHORT OF/g, (w) => w.toLowerCase());
  return phrase(lower(text), lower(spoken));
}

/** True if the two routes share nodes in opposite order: the flights would meet head on. */
function opposed(mine: Vec[], theirs: Vec[]) {
  const index = new Map(theirs.map((p, i) => [p, i]));
  const shared = mine.filter((p) => index.has(p)).map((p) => index.get(p)!);
  return shared.length > 1 && shared[0] > shared.at(-1)!;
}

function nearBoundary(ac: Aircraft) {
  const path = ac.local!.route;
  return path.length > 0 && dist(ac.pos, path.at(-1)!) < 0.16;
}

export function sector(r: RunwayEnd) {
  return r.thr.y > 0 ? 'N' : 'S';
}

function standFor(ac: Aircraft, r: RunwayEnd) {
  return layout(r, ac.type, ac.local!.alternateExit).stands.find((s) => s.name === ac.local!.stand)!;
}

/** Holding point and line-up path for the intersection a departure was cleared to. */
function accessOf(r: RunwayEnd, ac: Aircraft) {
  const map = layout(r, ac.type);
  return (ac.kind === 'dep' ? runwayAccess(r, ac.local!.intersection) : undefined) ?? { hold: map.hold, lineup: map.lineup };
}

// Along decreases in the landing direction. Protect the whole entry, including angled connectors.
export function pastEntry(r: RunwayEnd, dep: Aircraft, arrival: Aircraft) {
  if (dep.expectedRunway !== r.id || arrival.expectedRunway !== r.id ||
      arrival.kind !== 'arr' || arrival.local?.phase !== 'ROLLOUT') return false;
  const { hold, lineup } = accessOf(r, dep);
  const ahead = runwayFrame(r, arrival.pos).along + FOLLOW_STOP;
  return [hold, ...lineup].every(p => runwayFrame(r, p).along > ahead);
}

/** Remaining movement, including the planned path before a clearance is given. */
export function groundPath(ac: Aircraft, r: RunwayEnd): Vec[] {
  const f = ac.local!;
  if (f.route.length) return f.route;
  if (f.phase === 'ENTRY') return f.remaining!;
  if (f.phase === 'SHORT') return accessOf(r, ac).lineup;
  if (f.phase === 'INBOUND' && f.stand) return standFor(ac, r).arrival;
  if (f.phase === 'READY') {
    const s = standFor(ac, r);
    // GA aircraft taxi out of their stand under their own power.
    return ac.vfr && dist(ac.pos, s.pos) < 0.005 ? [...s.push, ...s.departure] : s.departure;
  }
  if (f.phase === 'STAND') {
    const s = standFor(ac, r);
    return [...s.push, ...s.departure];
  }
  return [];
}

function phrase(text: string, spoken = text): Phrase {
  return { text, spoken };
}

function contact(st: Station) {
  return phrase(`contact ${st.callsign} ${st.freq}`, `contact ${st.callsign} ${spokenFrequency(st.freq)}`);
}

export class Aerodrome {
  constructor(
    private w: World,
    readonly station: LocalStation,
  ) {}

  get linked() {
    return this.station === 'ALL';
  }

  private runway(ac: Aircraft) {
    return this.w.airspace.runways.get(ac.expectedRunway)!;
  }

  private others(ac: Aircraft) {
    const opposite = this.runway(ac).opposite;
    return this.w.aircraft.filter(b => b !== ac && !b.done && b.local &&
      (b.expectedRunway === ac.expectedRunway || b.expectedRunway === opposite));
  }

  enter(ac: Aircraft) {
    const w = this.w;
    if (ac.vfr && ac.kind === 'arr') return this.enterVfr(ac);
    if (this.linked && ac.kind === 'arr') {
      w.addAircraft(ac);
      return;
    }
    const r = this.runway(ac);
    const map = layout(r, ac.type);
    const others = this.others(ac);
    const dep = ac.kind === 'dep';
    const tower = this.station === 'TWR';
    const stand = tower ? undefined : assignStand(ac, map.stands, w.aircraft, w.rng);
    if (!tower && !stand) return;
    if (!dep && others.some((b) => (tower ? b.local!.phase === 'FINAL' || b.local!.phase === 'LANDING' : dist(b.pos, map.exit) < 0.1)))
      return;

    ac.contactAt = null;
    ac.onFrequency = false;
    ac.lastContactCall = w.time;
    ac.alt = r.elevation;
    ac.ias = ac.gs = ac.vs = 0;
    ac.hdg = ac.track = !tower && dep ? bearing(stand!.push[0], stand!.pos) : r.course;
    if (!dep) ac.speedLimit = null;
    // VFR flights need no clearance and taxi out of the GA stands without a pushback.
    const phase = ac.vfr && this.linked ? 'READY'
      : this.linked || this.station === 'DEL' ? 'REQUEST' : tower ? (dep ? 'SHORT' : 'FINAL') : dep ? 'STAND' : 'INBOUND';
    const path = dep ? stand?.departure : stand?.arrival;
    const entry = path?.map((p) => apronEntries.get(p)).find(Boolean);
    ac.local = {
      owner: this.linked && (ac.vfr || (!hasApron && !w.controllers)) ? 'GRD' : this.station === 'ALL' ? 'DEL' : this.station,
      linked: this.linked,
      phase,
      timing: dep && stand ? w.ops?.departureTiming(ac) : undefined,
      stand: stand?.name ?? '',
      standPos: stand?.pos,
      route: [],
      entry,
      intersection: dep ? map.holdName : map.exitName,
    };
    ac.pos = tower ? (dep ? map.hold : map.final) : dep ? stand!.pos : map.exit;
    if (this.station === 'APR' && !dep) {
      if (!entry || !path) return;
      const i = path.findIndex((p) => apronEntries.get(p) === entry);
      ac.pos = path[i];
      if (w.aircraft.some((b) => dist(ac.pos, b.pos) < 0.04)) return;
      ac.local.phase = 'ENTRY';
      ac.local.remaining = path.slice(i + 1);
    }
    if (phase === 'FINAL') {
      ac.approach = { runway: r.id, locCaptured: true, locEstablished: true, gsCaptured: true };
      ac.lateral = { kind: 'loc', runway: r.id };
      ac.alt = gsAltitude(r, 6);
      ac.clearedAlt = r.elevation;
      ac.clearedIsFL = false;
      ac.clearedFL = null;
      ac.gs = ac.ias = 155;
    }
    if (phase === 'SHORT' && others.some((b) => ['SHORT', 'QUEUED', 'ENTERING'].includes(b.local!.phase) && b.pos === map.hold)) {
      ac.local.phase = 'QUEUED';
    }
    w.addAircraft(ac);
    if (tower && dep) w.tower.offer(ac, true);
    if (ac.local.phase !== 'QUEUED') this.checkIn(ac);
  }

  /** A VFR flight calls Tower outside its reporting point. One at a time per reporting point. */
  private enterVfr(ac: Aircraft) {
    const w = this.w;
    const vrp = ac.vfr!.vrp;
    if (w.aircraft.some((b) => !b.done && b.local?.phase === 'VFRIN' && b.vfr?.vrp === vrp)) return;
    const map = layout(this.runway(ac), ac.type);
    ac.local = { phase: 'VFRIN', owner: 'TWR', linked: this.linked, stand: '', route: [], intersection: map.exitName, air: [w.airspace.fixes.get(vrp)!] };
    if (this.linked && !ac.vfr!.exit) {
      // Only as many VFR flights as there are free GA stands, or they wait on the taxiways after landing.
      this.allocateArrival(ac);
      if (!ac.local.stand) return;
    }
    w.addAircraft(ac);
    this.checkIn(ac);
  }

  /** Take over the actual ILS track. No re-placement at a synthetic final fix. */
  receiveFinal(ac: Aircraft) {
    ac.expectedRunway = ac.approach!.runway;
    const map = layout(this.runway(ac), ac.type);
    ac.local = { phase: 'FINAL', owner: 'TWR', linked: true, stand: '', intersection: map.exitName, route: [] };
    this.allocateArrival(ac);
    this.transfer(ac, 'TWR');
  }

  private allocateArrival(ac: Aircraft) {
    const f = ac.local!;
    const stand = assignStand(ac, layout(this.runway(ac), ac.type, f.alternateExit).stands, this.w.aircraft, this.w.rng);
    if (!stand) return;
    f.stand = stand.name;
    f.standPos = stand.pos;
    f.entry = stand.arrival.map((p) => apronEntries.get(p)).find(Boolean);
  }

  private transfer(ac: Aircraft, to: SurfaceUnit | 'APP' | 'DEP') {
    const w = this.w;
    const f = ac.local!;
    ac.onFrequency = false;
    ac.control = 'incoming';
    ac.transferredAt = null;
    ac.contactAt = null;
    w.emitEvent('handoff', ac, ac.callsign + ' → ' + to + ' ' + frequency(ac, w, to).freq, {
      from: to === 'TWR' && ac.kind === 'arr' ? 'APP' : unitOf(ac),
      to,
    });
    if (to === 'DEP' || to === 'APP') {
      ac.local = undefined;
      if (to === 'DEP') ac.contactAt = w.time + 5;
      else
        w.schedule(5, () => {
          if (ac.done) return;
          w.queuePilot(ac, goAroundCall(ac, 'missed approach', w), 0, () => {
            ac.onFrequency = true;
            ac.lastContactCall = w.time;
          });
        });
      return;
    }
    f.owner = to;
    w.schedule(5, () => {
      if (!ac.done && ac.local === f && f.owner === to) this.checkIn(ac);
    });
  }

  private delayDeparture(ac: Aircraft, unit: Station) {
    const f = ac.local!;
    const rng = this.w.living;
    const atStand = f.phase === 'STAND';
    const atTower = f.owner === 'TWR' && (f.phase === 'SHORT' || f.phase === 'TAXI');
    if (rng && ac.kind === 'dep' && (atStand || atTower) && rng.next() < (atStand ? 0.22 : 0.15)) {
      const minutes = rng.int(1, atStand ? 4 : 2);
      const reason = atStand ? rng.pick(['waiting for bags', 'boarding incomplete']) : 'finishing checks';
      const delay = reason + ', ready in ' + minutes + (minutes === 1 ? ' minute' : ' minutes');
      const location = atStand ? 'stand ' + f.stand
        : (f.phase === 'TAXI' ? 'approaching holding point ' : 'holding short at ') + f.intersection;
      const report = phrase(location + ', ' + delay, location.replace(/[A-Z0-9]+$/, spellChars) + ', ' + delay);
      this.w.queuePilot(ac, join([phrase(unit.callsign), callsignPhrase(ac), report]), 0, () => {
        ac.onFrequency = true;
        ac.lastContactCall = this.w.time;
        f.readyAt = this.w.time + minutes * 60;
        this.w.schedule(minutes * 60, () => {
          if (ac.done || ac.local !== f) return;
          const ready = phrase(atStand ? 'ready, request pushback' : 'ready for departure');
          this.w.queuePilot(ac, join([callsignPhrase(ac), ready]), 0, () => {
            f.readyAt = undefined;
            ac.lastContactCall = this.w.time;
          });
        });
      });
      return true;
    }
    return false;
  }

  private checkIn(ac: Aircraft) {
    const r = this.runway(ac);
    const unit = frequency(ac, this.w);
    const f = ac.local!;
    if (!ac.vfr && this.delayDeparture(ac, unit)) return;
    if (f.phase === 'VFRIN') {
      const vrp = ac.vfr!.vrp;
      const alt = Math.round(ac.alt / 100) * 100;
      const v = ac.vfr!;
      const request = v.exit ? (v.mission === 'RESCUE' ? 'rescue helicopter, request priority' :
        v.mission === 'POLICE' ? 'police helicopter, request' : 'request') + ' transit via ' + vrp + ' to ' + v.exit :
        'request entry for full stop landing';
      const call = phrase(
        `${ac.type.icao}, VFR, approaching ${vrp}, ${alt} ft, information ${this.w.atis}, ${request}`,
        `${vfrType(ac)}, V F R, approaching ${vrp.toLowerCase()}, ${spokenAltitude(alt)}, information ${spellChars(this.w.atis)}, ${request.toLowerCase()}`,
      );
      this.w.queuePilot(ac, join([phrase(unit.callsign), callsignPhrase(ac), call]), 0, () => {
        ac.onFrequency = true;
        ac.lastContactCall = this.w.time;
      });
      return;
    }
    const msg =
      f.phase === 'TAXI' && f.owner === 'TWR'
        ? `approaching holding point at ${f.intersection}, runway ${r.id}, ready for departure`
        : f.phase === 'ENTRY' || f.phase === 'TAXI'
        ? `${f.phase === 'ENTRY' ? 'at' : 'approaching'} entry ${f.entry}, request taxi to ${ac.kind === 'dep' ? 'runway ' + r.id : 'stand ' + f.stand}`
        : f.phase === 'MISSED'
          ? 'going around'
          : f.phase === 'REQUEST'
            ? `stand ${f.stand}, request IFR clearance to ${ac.dest}`
            : f.phase === 'STAND'
              ? `stand ${f.stand}, request pushback`
              : f.phase === 'READY'
                ? `stand ${f.stand}, request taxi`
              : f.phase === 'INBOUND'
                ? `vacated ${r.id} via ${f.intersection}, ${f.stand ? 'request taxi to stand ' + f.stand : 'awaiting stand'}`
                : f.phase === 'FINAL'
                  ? `${Math.max(1, Math.round(runwayFrame(r, ac.pos).along))} miles final runway ${r.id}`
                  : `holding short runway ${r.id} at ${f.intersection}, ready for departure`;
    const spoken = msg
      .replace(r.id, spokenRunway(r.id))
      .replace(ac.dest, spellChars(ac.dest))
      .replace(/(stand|via|at|entry) ([A-Z0-9]+)/g, (_, word, code) => word + ' ' + spellChars(code));
    const intent = ac.vfr && ac.kind === 'dep' ? (ac.vfr.vrp ? ', VFR, request to leave control zone via ' + ac.vfr.vrp : ', request traffic circuits, touch and go') : '';
    const immediate = ac.crew && !ac.vfr && ac.kind === 'dep' && f.owner === 'TWR' &&
      (f.phase === 'SHORT' || f.phase === 'TAXI') && this.w.staffed(ac) && this.w.ops &&
      this.w.ops.realism !== 'beginner' && this.w.ops.crews.next() < 0.22;
    if (immediate) ac.crew!.request = 'IMMEDIATE';
    const extra = immediate ? ', able immediate departure' : '';
    const call = phrase(
      (intent ? ac.type.icao + ', ' : '') + msg + intent + extra,
      (intent ? vfrType(ac) + ', ' : '') + spoken + intent.replace('VFR', 'V F R').toLowerCase() + extra,
    );
    // Preparation begins at clearance readback. A slow handoff can absorb
    // part or all of it. VFR singles start at their stand without a tug.
    let wait = 0;
    if (f.timing && (f.phase === 'STAND' || f.phase === 'READY')) {
      const prep = f.phase === 'STAND';
      const start = prep ? f.clearedAt ?? this.w.time : this.w.time;
      wait = Math.max(0, start + (prep ? f.timing.preparation : f.timing.startup) - this.w.time);
      f.readyAt = this.w.time + wait;
      f.preparation = prep ? 'PREP' : 'START';
    }
    this.w.queuePilot(ac, join([phrase(unit.callsign), callsignPhrase(ac), call]), wait, () => {
      f.readyAt = f.preparation = undefined;
      ac.onFrequency = true;
      ac.lastContactCall = this.w.time;
    });
  }

  /**
   * Plan a taxi route from the taxiways the controller names, as the pilot will fly it. Returns the plan,
   * or what is wrong with it (unknown taxiway, no connection for this aircraft, wrong runway).
   */
  plan(ac: Aircraft, word: string, words: string[]): TaxiPlan | string {
    // "ENTRY N4 VIA …" means taxi to that entry; "ENTRY TO ENTRY N4 …" or "ENTRY VIA …" already say what follows.
    const start = word === 'ENTRY' && !['TO', 'VIA', 'ENTRY'].includes(words[0]) ? 'ENTRY' : 'TAXI';
    const planned = planTaxi(ac, this.runway(ac), start + ' ' + words.join(' '));
    if (typeof planned === 'string') return planned;
    if (ac.kind === 'dep' && planned.intersection !== layout(this.runway(ac), ac.type).holdName) {
      const perf = this.w.tower.performance(ac, planned.intersection);
      if (perf.available < perf.required) return 'Insufficient runway from ' + planned.intersection + ' · ' + perf.available + ' m available, ' + perf.required + ' m required';
    }
    return planned;
  }

  /** The holding point and line-up path for the intersection the aircraft was cleared to. */
  holdingPoint(ac: Aircraft) { return this.access(ac).hold; }

  private access(ac: Aircraft) {
    return accessOf(this.runway(ac), ac);
  }

  /**
   * What the AI controllers check before every clearance: a careful colleague does not clear a flight into traffic.
   * Clearances typed by the player are never checked, and have the consequences.
   */
  private clash(ac: Aircraft, cmd: string, plan?: TaxiPlan): string | undefined {
    if (['TO', 'ITO', 'LUAW', 'LAND'].includes(cmd)) {
      const r = this.runway(ac);
      // Line-up behind traffic already rolling or rolling out past this entry, as Tower does to keep the runway busy.
      const entry = cmd === 'LUAW' && Math.min(...[accessOf(r, ac).hold, ...accessOf(r, ac).lineup].map(p => runwayFrame(r, p).along));
      const behind = (b: Aircraft) => entry !== false && b.expectedRunway === ac.expectedRunway && !b.local!.rejected &&
        (b.local!.phase === 'ROLL' || b.local!.phase === 'ROLLOUT') && runwayFrame(r, b.pos).along + FOLLOW_STOP < entry;
      const busy = this.others(ac).some(
        (b) => !behind(b) && (
          ['TO', 'ITO', 'LUAW', 'LAND'].includes(b.local!.pending ?? '') || ['ENTERING', 'LINED', 'ROLL', 'LANDING'].includes(b.local!.phase) ||
          (b.local!.phase === 'ROLLOUT' && cmd !== 'LAND' && !clearOfRunway(this.runway(b), b))),
      );
      return busy || (cmd === 'LAND' && this.runwayBlocked(ac)) ? 'Runway occupied or reserved' : undefined;
    }
    if (cmd !== 'TAXI' && cmd !== 'PUSH' && cmd !== 'ENTRY') return;
    const route = plan?.route ?? this.reservation(ac, cmd);
    const nodes = new Set(route);
    for (const other of this.w.aircraft) {
      if (other === ac || !other.local || other.done) continue;
      const reserved = this.reservation(other, other.local.pending);
      if (!reserved.some((p) => nodes.has(p))) continue;
      // Following traffic on the same path is fine; head-on traffic, a pushback into a busy lane, and a route
      // through a pushback (which would then wait for this aircraft in turn) are not.
      const pushing = (['READY', 'PUSHING'].includes(other.local.phase) && !other.vfr) || other.local.pending === 'PUSH';
      if (cmd !== 'PUSH' && !pushing && !opposed(route, reserved)) continue;
      return 'Route occupied by ' + other.callsign;
    }
  }

  /** Aircraft on the runway that a pilot can see and would not line up or roll into. */
  private obstruction(ac: Aircraft, cmd: string) {
    return this.others(ac).some((b) => {
      const phase = b.local!.phase;
      if (phase === 'ENTERING' || phase === 'LINED') return true;
      if (phase === 'ROLLOUT') return !clearOfRunway(this.runway(b), b) && (isTakeoff(cmd) || !pastEntry(this.runway(ac), ac, b));
      return phase === 'ROLL' && (b.local!.rejected || b.expectedRunway !== ac.expectedRunway);
    });
  }

  /** Resolve the exact instruction without taking radio time, advancing the crew RNG or changing the flight. */
  prepare(ac: Aircraft, tokens: string[]) {
    const f = ac.local!;
    let cmd = tokens[0];
    const conditional = tokens.join(' ');
    const leader = cmd === 'BEHIND' || cmd === 'FOLLOW' ? landingTraffic(this.w, ac) : undefined;
    if (cmd === 'BEHIND' || cmd === 'FOLLOW') {
      if (!leader || !localActions(ac, this.w).some(([key]) => key === conditional))
        return 'Specify the nearest cleared full-stop arrival on this runway';
      tokens = [cmd];
    }
    if (cmd === 'APRON') cmd = 'APR';
    if (cmd === 'IMMEDIATE') cmd = 'ITO';
    if (f.readyAt !== undefined) return 'Wait for pilot to report ready';
    if (f.pending) return 'Awaiting readback';
    // A taxi instruction with a route: "TAXI VIA N W2 D1 TWR" or "TAXI TO HOLDING POINT A13 VIA …".
    // The pilot flies the taxiways in the order named. Without a route it is the standard routing.
    let plan: TaxiPlan | undefined;
    if (cmd === 'TAXI' && requestedEntry(f) && !routeWords(tokens).length)
      tokens = [cmd, 'TO', 'POINT', f.approvedEntry!, ...tokens.slice(1)];
    const words = cmd === 'TAXI' || cmd === 'ENTRY' ? routeWords(tokens) : [];
    if (words.length) {
      const planned = this.plan(ac, cmd, words);
      if (typeof planned === 'string') return planned;
      plan = planned;
      cmd = plan.after ? 'ENTRY' : 'TAXI';
      tokens = [cmd, ...tokens.slice(1 + words.length)];
    } else if (cmd === 'TAXI' && (f.linked || f.owner === 'APR') && hasApron && (f.phase === 'READY' || f.phase === 'INBOUND')) cmd = 'ENTRY';
    const follow = tokens.length > 1 ? nextContact(ac, cmd) : undefined;
    if (follow && cmd === 'ENTRY' && plan?.entry) follow.when = 'at entry ' + plan.entry;
    if (tokens.length > 1 && (tokens.length !== 2 || !follow || follow.to !== tokens[1]))
      return 'Invalid clearance and transfer combination';
    if (!leader && !localActions(ac).some(([key]) => key === cmd)) {
      const next = localActions(ac)
        .map(([key]) => key)
        .join(' or ');
      return `${f.phase} · ${next || 'wait for pilot'}`;
    }
    if (cmd === 'SHORTAPP' && runwayFrame(this.runway(ac), ac.pos).along >= 1.35 - turnLead(ac))
      return 'Too late for short approach';
    if (cmd === 'BASE' && runwayFrame(this.runway(ac), ac.pos).along < BASE_NM - turnLead(ac))
      return 'Too early to turn base · continue downwind to the normal base turn';
    if (this.w.tower.closed(ac.expectedRunway) && ['TO','ITO','LUAW','BEHIND','LAND','TGO'].includes(cmd))
      return 'Runway closed for inspection';
    if (isTakeoff(cmd) && simultaneousMissed(this.w.aircraft, this.w.airspace, ac.expectedRunway))
      return 'Departure restricted · simultaneous missed approaches';
    const restriction = this.w.flow.block(ac);
    if (isTakeoff(cmd) && restriction) return 'Departure restricted · ' + restriction.action;
    const release = this.w.tower.tickets.get('release' + ac.expectedRunway);
    if (isTakeoff(cmd) && release?.flight === ac.id && release.state !== 'approved')
      return 'Departure release ' + release.state + ' · wait or cancel coordination';
    let instruction = plan ? taxiClearance(plan) : this.instruction(ac, leader ? conditional : cmd);
    if (follow) {
      const contact = this.instruction(ac, follow.to);
      instruction = join([
        instruction,
        ...(follow.when ? [phrase(follow.when, follow.when.replace(/\b[NS]\d\b/g, spellChars))] : []),
        contact,
      ]);
    }
    return { instruction, cmd, follow, plan, leader };
  }

  issue(input: string, selected: string | null, controller = false, desk?: string) {
    const tokens = input.trim().toUpperCase().split(/\s+/);
    const result = CALLSIGN_RE.test(tokens[0]) ? this.w.resolveCallsign(tokens.shift()!) : { ac: this.w.get(selected) };
    const ac = result.ac;
    const fail = (error: string) => ({ ok: false, error, acId: ac?.id });
    if (!ac?.local) return fail(result.error ?? 'Select a flight first');
    if (desk && unitOf(ac) !== desk) return fail('Flight belongs to ' + unitOf(ac));
    if (!ac.onFrequency) return fail(ac.control === 'transferred' ? 'Flight transferred' : 'Wait for check-in');
    const f = ac.local;
    if (tokens.length) {
      const prepared = this.prepare(ac, tokens);
      if (typeof prepared === 'string') return fail(prepared);
      const { instruction, cmd, follow, plan, leader } = prepared;
      if (controller) {
        const clash = this.clash(ac, cmd, plan);
        if (clash) return fail(clash);
      }
      // The player's clearances are not checked against traffic: that is the controller's job. A pilot will not, however,
      // line up on top of another aircraft or take off through one, and says so.
      const unable = (cmd === 'LUAW' || isTakeoff(cmd)) && this.obstruction(ac, cmd) ? phrase('unable, runway occupied') : undefined;
      if (cmd === 'TAXI' && f.offer) this.w.tower.answer(ac, false);
      const ops = this.w.ops;
      const mistake = !controller && !unable && !follow && ops && ops.realism !== 'beginner' && ac.crew && !ac.crew.mistaken &&
        (cmd === 'LUAW' || cmd === 'JOIN') && ops.crews.next() < (ops.realism === 'expert' ? 0.14 : 0.05);
      if (mistake) ac.crew!.mistaken = true;
      const wrong = this.runway(ac).opposite;
      f.pending = cmd;
      const phase = f.phase;
      const readback = cmd === 'EXTEND' ? phrase('extending downwind')
        : cmd === 'BASE' ? phrase('turning base, will report final') : undefined;
      this.w.localTransmission(
        ac,
        instruction,
        () => {
          // An approaching flight can reach the limit during its readback.
          const arrived =
            phase === 'TAXI' &&
            (f.phase === 'ENTRY' || (f.phase === 'HOLDING' && cmd === 'TWR') || (f.phase === 'SHORT' && (isTakeoff(cmd) || cmd === 'LUAW'))) &&
            cmd !== 'HOLD';
          const linedUp = phase === 'ENTERING' && f.phase === 'LINED';
          const turnedFinal = phase === 'DOWNWIND' && f.phase === 'FINAL' && (cmd === 'LAND' || cmd === 'TGO');
          if (this.w.tower.closed(ac.expectedRunway) && ['TO','ITO','LUAW','BEHIND','LAND','TGO'].includes(cmd)) {
            this.w.queuePilot(ac, join([callsignPhrase(ac), phrase('unable, runway closed')]));
          } else if (isTakeoff(cmd) && simultaneousMissed(this.w.aircraft, this.w.airspace, ac.expectedRunway)) {
            this.w.queuePilot(ac, join([callsignPhrase(ac), phrase('holding position, missed approach traffic')]));
          } else if (mistake && phase === f.phase) {
            ac.crew!.request = 'CHECK RWY';
          } else if (leader && phase === f.phase) {
            f.behind = { id: leader.id, callsign: leader.callsign };
            if (ac.crew) ac.crew.request = undefined;
            if (cmd === 'FOLLOW') this.apply(ac, 'EXTEND');
          } else if (!unable && (phase === f.phase || arrived || linedUp || turnedFinal)) {
            if (ac.crew && (ac.crew.request === 'CHECK RWY' ||
                (ac.crew.request === 'SHORT APP' && ['EXTEND','SHORTAPP','LAND','TGO'].includes(cmd)) ||
                (ac.crew.request === 'IMMEDIATE' && ['LUAW','TO','ITO','HOLD'].includes(cmd)))) ac.crew.request = undefined;
            this.apply(ac, cmd, plan);
            // At EDDN Ground also issues IFR clearances. Keep the pilot on that frequency.
            if (cmd === 'CLR' && f.linked && !hasApron && !follow && !this.w.controllers) {
              f.phase = 'STAND';
              ac.onFrequency = false;
              this.w.schedule(5, () => {
                if (!ac.done && ac.local === f) this.checkIn(ac);
              });
            } else if (follow) {
              if (follow.when) f.nextContact = follow.to;
              else this.apply(ac, follow.to);
            }
          }
          f.pending = undefined;
        },
        mistake ? phrase('confirm runway ' + wrong + '?', 'confirm runway ' + spokenRunway(wrong) + '?') : unable ?? readback,
      );
    }
    this.w.assume(ac.id);
    return { ok: true, acId: ac.id };
  }

  /** Keep an aircraft at its stand if its push would trap traffic on the apron lane. */
  canPush(ac: Aircraft) {
    const stand = standFor(ac, this.runway(ac));
    const gate = stand.departure.findIndex((p) => apronEntries.has(p));
    // Without apron entries (EDDN) the lane is the first stretch of the taxi route.
    let length = 0;
    const near = stand.departure.filter((p, i) => (length += i ? dist(stand.departure[i - 1], p) : 0) < LANE_NM);
    const lane = new Set([...stand.push, ...(gate >= 0 ? stand.departure.slice(0, gate + 1) : near)]);
    return !this.w.aircraft.some((b) => {
      if (b === ac || !b.local || b.done) return false;
      const f = b.local;
      if (f.phase === 'ENTRY' && b.kind === 'arr' && f.remaining?.some((p) => lane.has(p))) return true;
      // An arrival that has landed (or is about to) and will taxi in along this lane: a push now would meet it head on.
      if (!hasApron && b.kind === 'arr' && f.stand && ['LANDING', 'ROLLOUT', 'VACATED', 'INBOUND'].includes(f.phase) &&
          standFor(b, this.runway(b)).arrival.some((p) => lane.has(p))) return true;
      if (f.phase === 'READY' || f.phase === 'PUSHING' || f.pending === 'PUSH') {
        const s = standFor(b, this.runway(b));
        if (s.departure.some((p) => lane.has(p))) return true;
      }
      return this.reservation(b, f.pending).some((p) => lane.has(p));
    });
  }

  /** Preview just the cleared segment, stopping at an apron boundary or an intermediate hold. */
  previewRoute(ac: Aircraft, cmd: string, plan?: TaxiPlan) {
    const f = ac.local!;
    const route = plan?.route ?? (cmd === 'TAXI' && f.phase === 'STOPPED'
      ? [...f.route, ...(f.resume ?? [])] : this.reservation(ac, cmd));
    return [ac.pos, ...route];
  }

  private reservation(ac: Aircraft, cmd?: string): Vec[] {
    const f = ac.local!;
    const r = this.runway(ac);
    if (cmd === 'TAXI' && requestedEntry(f)) {
      const plan = this.plan(ac, cmd, ['TO', 'POINT', f.approvedEntry!]);
      if (typeof plan !== 'string') return plan.route;
    }
    if (cmd === 'ENTRY') {
      const path = groundPath(ac, r);
      return path.slice(0, path.findIndex((p) => apronEntries.get(p) === f.entry) + 1);
    }
    if (cmd === 'TAXI' && f.phase === 'TAXI' && f.remaining) return [ac.pos, ...f.route, ...f.remaining];
    if (cmd === 'PUSH') return standFor(ac, r).push;
    if (cmd === 'TAXI' || f.route.length) return [ac.pos, ...groundPath(ac, r)];
    if (f.phase === 'ENTRY') return [ac.pos];
    if (f.phase === 'HOLDING' || f.phase === 'SHORT') return [this.access(ac).hold];
    if (f.phase === 'READY') return [standFor(ac, r).push.at(-1)!];
    return [];
  }

  instruction(ac: Aircraft, cmd: string) {
    const r = this.runway(ac);
    const f = ac.local!;
    if (cmd.startsWith('BEHIND ') || cmd.startsWith('FOLLOW ')) {
      const leader = this.w.resolveCallsign(cmd.split(' ')[1]).ac!;
      const traffic = callsignPhrase(leader);
      if (cmd.startsWith('FOLLOW ')) return phrase('number two, follow ' + traffic.text, 'number two, follow ' + traffic.spoken);
      return phrase(
        `behind landing ${traffic.text}, line up runway ${r.id} and wait behind`,
        `behind landing ${traffic.spoken}, line up runway ${spokenRunway(r.id)} and wait behind`,
      );
    }
    switch (cmd) {
      case 'CLR': {
        const sid = sidLabel(ac.sid!);
        return phrase(
          `cleared to ${ac.dest}, ${sid} departure, runway ${r.id}, climb FL${ac.clearedFL}, squawk ${ac.squawk}`,
          `cleared to ${spellChars(ac.dest)}, ${spokenSid(sid)} departure, runway ${spokenRunway(r.id)}, climb ${spokenFL(ac.clearedFL!)}, squawk ${spellChars(ac.squawk)}`,
        );
      }
      case 'APR':
      case 'GRD':
      case 'TWR':
      case 'APP':
      case 'DEP':
        return contact(stationFor(ac, this.w, cmd)!);
      case 'PUSH': {
        const stand = standFor(ac, r);
        const angle = bearing(stand.push.at(-1)!, stand.departure[0]);
        const facing = ['north', 'east', 'south', 'west'][Math.round(angle / 90) % 4];
        const lane = stand.outbound[0];
        const colour = lane?.match(/orange|blue/)?.[0];
        return phrase('pushback approved, facing ' + facing + (colour ? ', ' + colour + ' line' : ''));
      }
      case 'HOLD':
        return phrase('hold position');
      case 'CANCEL': return phrase(f.phase === 'SHORT' ? 'cancel line up clearance, hold position' : 'cancel sequence, extend downwind');
      case 'CONTINUE': return phrase('continue approach');
      case 'REPORT': return phrase('report final');
      case 'SHORTAPP': return phrase('make short approach');
      case 'ORBITL': return phrase('orbit left');
      case 'ORBITR': return phrase('orbit right');
      case 'RESUME': return phrase('resume downwind');
      case 'CROSS': {
        const { vrp, exit } = ac.vfr!;
        return phrase(
          `cross control zone via ${vrp} to ${exit}, maintain ${ac.alt} feet, QNH ${this.w.qnh}, report ${exit}`,
          `cross control zone via ${vrp.toLowerCase()} to ${exit!.toLowerCase()}, maintain ${spokenAltitude(ac.alt)}, Q N H ${spellChars(String(this.w.qnh))}, report ${exit!.toLowerCase()}`,
        );
      }
      case 'EXTEND':
        return phrase('extend downwind');
      case 'BASE':
        return phrase('turn base, report final');
      case 'JOIN': {
        const vrp = ac.vfr!.vrp;
        const side = circuitSide(this.w.airspace, r, vrp) > 0 ? 'right' : 'left';
        return phrase(
          `enter control zone via ${vrp}, QNH ${this.w.qnh}, join ${side} downwind runway ${r.id}, report downwind`,
          `enter control zone via ${vrp.toLowerCase()}, Q N H ${spellChars(String(this.w.qnh))}, join ${side} downwind runway ${spokenRunway(r.id)}, report downwind`,
        );
      }
      case 'TGO':
        return phrase(`runway ${r.id}, cleared touch and go`, `runway ${spokenRunway(r.id)}, cleared touch and go`);
      case 'FCA':
        return phrase('squawk 7000, frequency change approved', 'squawk seven thousand, frequency change approved');
      case 'GA':
        return phrase('go around');
      case 'ENTRY':
      case 'TAXI': {
        if (f.phase === 'STOPPED') return phrase('resume taxi');
        if (cmd === 'TAXI' && requestedEntry(f)) {
          const plan = this.plan(ac, cmd, ['TO', 'POINT', f.approvedEntry!]);
          if (typeof plan !== 'string') return taxiClearance(plan);
        }
        const inbound = ac.kind === 'arr';
        const via = taxiVia(ac, r, cmd);
        const dest = cmd === 'ENTRY' ? 'entry ' + f.entry : inbound ? 'stand ' + f.stand : 'holding point runway ' + r.id;
        const spoken =
          cmd === 'ENTRY'
            ? 'entry ' + spellChars(f.entry!)
            : inbound
              ? 'stand ' + spellChars(f.stand)
              : 'holding point runway ' + spokenRunway(r.id);
        if (!via.length) return phrase('taxi to ' + dest, 'taxi to ' + spoken);
        const speak = (name: string) => name.replace(/\b[A-Z]\d*\b|\d+/g, spellChars);
        return phrase('taxi to ' + dest + ' via ' + via.join(' '), 'taxi to ' + spoken + ' via ' + via.map(speak).join(', '));
      }
      default: {
        const action = cmd === 'LAND' ? 'cleared to land'
          : cmd === 'ITO' ? 'cleared for immediate takeoff'
          : cmd === 'TO' ? 'cleared for takeoff'
          : 'line up and wait';
        const side = ac.vfr && circuitSide(this.w.airspace, r, '') > 0 ? 'right' : 'left';
        const tail = !ac.vfr || !isTakeoff(cmd) ? '' : ac.vfr.vrp ? `, leave control zone via ${ac.vfr.vrp}, report ${ac.vfr.vrp}` : `, ${side} hand circuit, report downwind`;
        const from = f.approvedEntry && (cmd === 'LUAW' || isTakeoff(cmd)) ? f.intersection : '';
        return phrase('runway ' + r.id + (from ? ' from intersection ' + from : '') + ', ' + action + tail,
          'runway ' + spokenRunway(r.id) + (from ? ' from intersection ' + spellChars(from) : '') + ', ' + action + tail.toLowerCase());
      }
    }
  }

  private apply(ac: Aircraft, cmd: string, plan?: TaxiPlan) {
    const f = ac.local!;
    const r = this.runway(ac);
    // Hold the reserved route while the crew releases the brakes.
    if (f.timing && f.phase === 'READY' && (cmd === 'TAXI' || cmd === 'ENTRY'))
      f.moveAt = this.w.time + f.timing.taxi;
    if (plan && (cmd === 'ENTRY' || cmd === 'TAXI')) {
      f.since = this.w.time;
      f.route = [...plan.route];
      f.remaining = plan.after ? [...plan.after] : undefined;
      f.resume = plan.resume;
      f.holdAt = plan.hold;
      if (ac.kind === 'dep' && plan.intersection !== f.intersection) f.approvedEntry = plan.intersection;
      f.intersection = plan.intersection;
      if (plan.entry) f.entry = plan.entry;
      f.via = [...plan.via, ...(plan.afterVia ?? [])];
      f.customRoute = true;
      f.phase = 'TAXI';
      return;
    }
    switch (cmd) {
      case 'CLR':
        f.clearedAt = this.w.time;
        f.phase = 'CLEARED';
        break;
      case 'PUSH':
        f.since = this.w.time;
        if (f.timing) {
          f.moveAt = this.w.time + f.timing.tug;
          f.enginesAt = f.moveAt + f.timing.startup;
        }
        f.phase = 'PUSHING';
        f.route = [...standFor(ac, r).push];
        break;
      case 'HOLD':
        f.moveAt = undefined;
        f.phase = 'STOPPED';
        ac.gs = 0;
        break;
      case 'ENTRY': {
        f.since = this.w.time;
        const full = groundPath(ac, r);
        f.route = this.reservation(ac, 'ENTRY');
        f.remaining = full.slice(f.route.length);
        f.resume = f.holdAt = undefined;
        f.via = taxiVia(ac, r, 'ENTRY');
        f.phase = 'TAXI';
        break;
      }
      case 'TAXI':
        f.since = this.w.time;
        if (f.phase === 'STOPPED') {
          // Carry on to the end of the route, beyond a hold short.
          f.holdAt = undefined;
        } else {
          f.route = f.phase === 'TAXI' && f.remaining ? [...f.route, ...f.remaining] : [...groundPath(ac, r)];
          f.remaining = undefined;
          f.resume = f.holdAt = undefined;
          f.via = taxiVia(ac, r, 'TAXI');
        }
        f.phase = 'TAXI';
        break;
      case 'LUAW':
      case 'TO':
      case 'ITO':
        if (isTakeoff(cmd)) this.w.controllers?.recordRelease(ac);
        if (f.phase === 'LINED') f.phase = 'ROLL';
        // Still lining up: it rolls without stopping once it is on the centre line.
        else if (f.phase === 'ENTERING') f.takeoff = isTakeoff(cmd) ? cmd : undefined;
        else {
          // From the last stretch of the taxi the aircraft carries straight on to the runway without stopping.
          const lineup = this.access(ac).lineup;
          f.route = f.phase === 'TAXI' ? [...f.route, ...lineup] : [...lineup];
          f.phase = 'ENTERING';
          f.takeoff = isTakeoff(cmd) ? cmd : undefined;
        }
        break;
      case 'CANCEL':
        f.behind = undefined;
        break;
      case 'CONTINUE': f.continued = true; break;
      case 'REPORT': f.reportFinal = true; break;
      case 'SHORTAPP': f.shortApproach = true; break;
      case 'ORBITL': case 'ORBITR':
        f.manualOrbit = cmd === 'ORBITL' ? -1 : 1;
        break;
      case 'RESUME': f.manualOrbit = undefined; break;
      case 'CROSS': {
        const v = ac.vfr!;
        const points = this.w.airspace.vfr!.routes;
        const exit = points.get(v.exit!)![0];
        const from = points.get(v.vrp)![0];
        const out = dirVec(bearing(from, exit));
        f.phase = 'VFROUT';
        f.air = [from, exit, { x: exit.x + out.x * 5, y: exit.y + out.y * 5 }];
        break;
      }
      case 'EXTEND': {
        f.autoOrbit = false;
        f.extended = true;
        // AI keeps a compact pattern. Stagger waiting aircraft on each side so
        // a second pilot cannot be directed into an occupied orbit.
        const side = circuitSide(this.w.airspace, r, ac.vfr!.vrp);
        const limits = this.others(ac).filter(b => b.vfr && b.local!.extended &&
          circuitSide(this.w.airspace, r, b.vfr.vrp) === side).map(b => b.local!.orbitLimit ?? EXTEND_NM);
        let limit = this.w.staffed(ac) ? EXTEND_NM : 2.3;
        while (limits.some(p => Math.abs(limit - p) < 1.3)) limit += 1.5;
        f.orbitLimit = limit;
        break;
      }
      case 'BASE':
        f.reportFinal = true;
        f.extended = false;
        break;
      case 'LAND':
      case 'TGO':
        if (ac.vfr && cmd === 'LAND' && ac.kind === 'dep') {
          // Circuit traffic making its full-stop landing taxis in like an arrival.
          ac.kind = 'arr';
          f.intersection = layout(r, ac.type).exitName;
        }
        if (f.phase === 'DOWNWIND') {
          f.landing = cmd;
          f.extended = false;
        }
        else {
          f.phase = 'LANDING';
          f.touchAndGo = cmd === 'TGO';
        }
        break;
      case 'JOIN':
        f.air = joinRoute(this.w.airspace, r, ac.vfr!.vrp);
        f.phase = 'CIRCUIT';
        ac.speedLimit = CIRCUIT_KT;
        ac.clearedAlt = this.w.airspace.vfr!.patternAlt;
        break;
      case 'FCA':
        this.finish(ac, 'left the control zone via ' + (ac.vfr!.exit ?? ac.vfr!.vrp));
        break;
      case 'GA':
        this.missed(ac, true);
        break;
      default:
        if (!this.linked) return this.finish(ac, cmd);
        if (cmd === 'DEP' || cmd === 'APP') return this.transfer(ac, cmd);
        if (ac.kind === 'dep' && (cmd === 'APR' || (!hasApron && cmd === 'GRD' && f.phase === 'CLEARED'))) f.phase = 'STAND';
        if (cmd === 'GRD' && ac.kind === 'arr') f.phase = 'INBOUND';
        // Called while still taxiing: the aircraft keeps rolling and is then already with Tower at the hold.
        if (cmd === 'TWR' && f.phase !== 'TAXI') f.phase = 'SHORT';
        if (cmd === 'GRD' || cmd === 'TWR' || cmd === 'APR') this.transfer(ac, cmd);
    }
  }

  /**
   * True while another aircraft stands on the path ahead. Followers wait behind it. Where two flights
   * would each wait for the other (a merge or crossing) the one cleared earlier goes first.
   */
  private blocked(ac: Aircraft) {
    const f = ac.local!;
    if (!['TAXI', 'PUSHING', 'DONE'].includes(f.phase)) return false;
    const range = f.yielding ? FOLLOW_GO : FOLLOW_STOP;
    return this.w.aircraft.some((b) => {
      if (b === ac || !b.local || b.done || airborne(b) || b.local.phase === 'QUEUED') return false;
      // GA stands lie close to their taxilane: an aircraft standing on its stand is not in the way.
      if (b.vfr && b.local.standPos && dist(b.pos, b.local.standPos) < 0.005) return false;
      if (!this.ahead(ac, b.pos, range)) return false;
      const moving = ['TAXI', 'PUSHING', 'DONE'].includes(b.local.phase) && b.local.route.length > 0;
      if (!moving || !this.ahead(b, ac.pos, range)) return true;
      const mine = f.since ?? 0;
      const theirs = b.local.since ?? 0;
      return mine > theirs || (mine === theirs && ac.id > b.id);
    });
  }

  /** Is `target` on the centre line within `range` ahead of this aircraft? */
  private ahead(ac: Aircraft, target: Vec, range: number) {
    const path = [ac.pos];
    let length = 0;
    for (const p of ac.local!.route) {
      length += dist(path.at(-1)!, p);
      path.push(p);
      if (length > range) break;
    }
    let travelled = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const c = path[i];
      const segment = dist(a, c);
      if (!segment) continue;
      const t = Math.max(0, Math.min(1, ((target.x - a.x) * (c.x - a.x) + (target.y - a.y) * (c.y - a.y)) / segment ** 2));
      const along = travelled + t * segment;
      const off = Math.hypot(target.x - (a.x + t * (c.x - a.x)), target.y - (a.y + t * (c.y - a.y)));
      if (off < FOLLOW_WIDTH && along > 0.004 && along < range) return true;
      travelled += segment;
    }
    return false;
  }

  private finish(ac: Aircraft, destination: string) {
    const w = this.w;
    // A flight handed over while still taxiing finishes its taxi before it is removed.
    const rolling = ac.local!.phase === 'TAXI' && ac.local!.route.length > 0;
    ac.local!.phase = 'DONE';
    if (!rolling) ac.local!.route = [];
    ac.control = 'transferred';
    ac.transferredAt = w.time;
    ac.onFrequency = false;
    if (destination !== 'APP') {
      if (ac.kind === 'dep') w.score.departed++;
      else if (!this.linked && !ac.vfr?.exit) w.score.landed++;
      if (w.credited(ac)) w.score.points += 80;
      const parked = ac.kind === 'arr' && destination.startsWith('parked');
      w.emitEvent(parked ? 'parked' : 'handoff', ac, `${ac.callsign} · ${destination}`);
    }
    if (!rolling)
      w.schedule(6, () => {
        ac.done = 'left';
      });
  }

  /** `penalty` defaults to no reason given: the go-around is the controller's fault. */
  private missed(ac: Aircraft, instructed = false, reason = '', penalty = !reason) {
    ac.local!.nextContact = undefined;
    if (ac.vfr) this.circuit(ac);
    else {
      ac.local!.phase = 'MISSED';
      startMissedApproach(ac, this.w);
    }
    this.w.score.goArounds++;
    this.w.tower.reset(ac.expectedRunway, 'cancelled · go-around');
    if (!instructed && ac.local!.pending !== 'GA' && penalty && this.w.staffed(ac) && !this.w.tower.closed(ac.expectedRunway)) this.w.score.points -= 150;
    this.w.emitEvent('goAround', ac, ac.callsign + ' going around' + (reason ? ' · ' + reason : ''));
    if (!instructed) this.w.queuePilot(ac, join([callsignPhrase(ac), phrase('going around' + (reason ? ', ' + reason : ''))]));
  }

  /** A VFR flight climbs out into the circuit: after takeoff, a touch-and-go or a go-around. */
  private circuit(ac: Aircraft) {
    const f = ac.local!;
    const as = this.w.airspace;
    const r = this.runway(ac);
    f.phase = 'CIRCUIT';
    f.air = circuit(as, r, circuitSide(as, r, ac.vfr!.vrp));
    f.autoOrbit = f.reportFinal = f.shortApproach = f.base = f.extended = false;
    f.landing = undefined;
    f.touchAndGo = false;
    ac.approach = null;
    ac.lateral = { kind: 'heading', heading: r.course };
    ac.clearedAlt = as.vfr!.patternAlt;
    ac.speedLimit = CIRCUIT_KT;
  }

  /** VFR flights fly their own way between the reporting points and the circuit; Tower only clears them. */
  private flyVfr(ac: Aircraft, dt: number) {
    const w = this.w;
    const f = ac.local!;
    const as = w.airspace;
    const r = this.runway(ac);
    const v = ac.vfr!;
    const path = (f.air ??= []);
    const report = (text: string, spoken = text) => w.queuePilot(ac, join([callsignPhrase(ac), phrase(text, spoken)]));
    const side = circuitSide(as, r, v.vrp);
    const { along, xte } = runwayFrame(r, ac.pos);
    const waiting = f.phase === 'VFRIN' && (!path.length || dist(ac.pos, path[0]) < 0.6);
    if (waiting && path.length) {
      path.length = 0;
      report(`orbiting outside ${v.vrp}`, `orbiting outside ${v.vrp.toLowerCase()}`);
    }
    const extending = f.phase === 'DOWNWIND' && f.extended && !f.landing;
    const limit = f.orbitLimit ?? EXTEND_NM;
    if (extending && along >= limit && !f.manualOrbit) f.autoOrbit = true;
    const hold = !!f.manualOrbit || waiting || !!(extending && f.autoOrbit);
    if (hold && extending && !f.orbit && !f.manualOrbit) report('orbiting on extended downwind');
    if ((hold || f.orbit) && orbit(ac, w.wind, f.manualOrbit ?? f.orbit?.side ?? -side, !hold)) {
      updateAircraft(ac, dt, w);
      return;
    }
    if (f.phase === 'DOWNWIND') {
      // The base turn and permission to touch down are independent.
      const base = f.shortApproach ? 1.35 : BASE_NM;
      if (!extending && !['EXTEND', 'ORBITL', 'ORBITR'].includes(f.pending ?? '') && along >= base - turnLead(ac)) f.base = true;
      if (!f.base) {
        flyTrack(ac, bearing(ac.pos, downwind(r, side, along)), w.wind);
      } else {
        ac.clearedAlt = Math.min(as.vfr!.patternAlt, gsAltitude(r, Math.max(along, base)));
        flyTrack(ac, r.course - side * 90, w.wind);
        if (side * xte <= turnLead(ac)) {
          ac.approach = { runway: r.id, locCaptured: true, locEstablished: false, gsCaptured: true };
          ac.lateral = { kind: 'loc', runway: r.id };
          ac.clearedAlt = r.elevation;
          f.phase = f.landing ? 'LANDING' : 'FINAL';
          f.touchAndGo = f.landing === 'TGO';
          f.landing = undefined;
          f.base = false;
          if (ac.crew?.request === 'SHORT APP') ac.crew.request = undefined;
          if (f.phase === 'FINAL' || f.reportFinal) report(`final runway ${r.id}`, `final runway ${spokenRunway(r.id)}`);
        }
      }
    } else if (ac.alt <= r.elevation + 400 && f.phase !== 'VFRIN') {
      flyTrack(ac, r.course, w.wind);
    } else {
      const first = path[0];
      followPath(ac, path, w.wind);
      if (f.phase === 'CIRCUIT' && v.vrp && first === as.vfr!.routes.get(v.vrp)![0] && path[0] !== first) {
        const alt = Math.round(ac.alt / 100) * 100;
        report(`${v.vrp}, ${alt} ft`, `${v.vrp.toLowerCase()}, ${spokenAltitude(alt)}`);
      }
    }
    updateAircraft(ac, dt, w);
    switch (f.phase) {
      case 'CIRCUIT': {
        if (path.length) break;
        f.phase = 'DOWNWIND';
        f.downwindAt = w.time;
        ac.speedLimit = CIRCUIT_KT;
        const leg = side > 0 ? 'right downwind' : 'downwind';
        const short = ac.crew && w.staffed(ac) && w.ops && w.ops.realism !== 'beginner' &&
          w.ops.crews.next() < (w.ops.realism === 'expert' ? 0.4 : 0.2);
        if (short) ac.crew!.request = 'SHORT APP';
        const request = (short ? 'request short approach, ' : '') + (v.circuits ? 'request touch and go' : 'request full stop landing');
        report(`${leg} runway ${r.id}, ${request}`, `${leg} runway ${spokenRunway(r.id)}, ${request}`);
        break;
      }
      case 'VFROUT':
        // Past the reporting point: only the leg out of the control zone is left.
        if (path.length > 1) break;
        f.phase = 'LEAVING';
        const exit = v.exit ?? v.vrp;
        report(`${exit}, leaving control zone`, `${exit.toLowerCase()}, leaving control zone`);
        break;
    }
    if (dist(ac.pos, r.thr) > 12) {
      ac.done = 'left';
      w.score.leftAirspace++;
      if (w.staffed(ac)) w.score.points -= 200;
      w.emitEvent('left', ac, ac.callsign + ' left without frequency change');
    }
  }

  /** Is anything on the runway that an arriving pilot can see from short final? */
  /** Reduced runway separation: a landing may follow an arrival that is 0.8 NM down the runway and exiting normally. */
  runwayBlocked(ac: Aircraft) {
    const r = this.runway(ac);
    return this.others(ac).some((b) => {
      const phase = b.local!.phase;
      if (phase === 'ENTERING' || phase === 'LINED' || phase === 'ROLL') return true;
      return phase === 'ROLLOUT' && !clearOfRunway(this.runway(b), b) && (b.local!.blockedExit || b.local!.alternateExit || b.expectedRunway !== r.id || runwayFrame(r, b.pos).along > -0.8);
    });
  }

  private onRunway(b: Aircraft) {
    const phase = b.local!.phase;
    if (phase === 'ENTERING' || phase === 'LINED' || phase === 'ROLL') return true;
    if (phase === 'ROLLOUT') return !clearOfRunway(this.runway(b), b);
    return (phase === 'FINAL' || phase === 'LANDING' || phase === 'AIRBORNE') && b.alt < this.runway(b).elevation + 60;
  }

  /** Called once per second: two aircraft that meet on the runway have collided. */
  checkRunway() {
    const onRunway = this.w.aircraft.filter((a) => a.local && !a.done && this.onRunway(a));
    for (let i = 0; i < onRunway.length; i++)
      for (let j = i + 1; j < onRunway.length; j++) {
        const a = onRunway[i];
        const b = onRunway[j];
        if ((a.expectedRunway === b.expectedRunway || this.runway(a).opposite === b.expectedRunway) && dist(a.pos, b.pos) < COLLISION_RANGE && (a.gs > 5 || b.gs > 5)) this.collide(a, b);
      }
  }

  private collide(a: Aircraft, b: Aircraft) {
    const w = this.w;
    w.score.collisions++;
    if (w.staffed(a) || w.staffed(b)) w.score.points -= 1000;
    w.emitEvent('collision', a, `${a.callsign} and ${b.callsign} collided on runway ${a.expectedRunway}`);
    for (const x of [a, b]) {
      x.local!.phase = 'DONE';
      x.local!.route = [];
      x.gs = x.ias = x.vs = 0;
      x.onFrequency = false;
      x.control = 'transferred';
      w.schedule(10, () => {
        x.done = 'left';
      });
    }
  }

  private changeFrequency(ac: Aircraft) {
    const f = ac.local!;
    const to = f.nextContact;
    if (!to) return false;
    f.nextContact = undefined;
    this.apply(ac, to);
    return true;
  }

  step(ac: Aircraft, dt: number) {
    const w = this.w;
    const f = ac.local!;
    const r = this.runway(ac);
    if (f.behind && !f.pending) {
      const leader = w.get(f.behind.id);
      const phase = leader?.local?.phase;
      const vacated = phase && ['VACATED', 'INBOUND', 'TAXI', 'ENTRY', 'DONE'].includes(phase);
      const cancelled = !leader || leader.expectedRunway !== r.id || (!vacated && phase !== 'ROLLOUT' && phase !== 'LANDING');
      const passed = f.phase === 'SHORT' && leader && pastEntry(r, ac, leader);
      if (cancelled || vacated || passed) {
        const conflict = w.tower.closed(r.id) || this.others(ac).some(b => b !== leader && (
          ['ENTERING','LINED','ROLL','ROLLOUT'].includes(b.local!.phase) ||
          ['LUAW','TO','ITO'].includes(b.local!.pending ?? '') ||
          (['FINAL','LANDING'].includes(b.local!.phase) && runwayFrame(r, b.pos).along < 3)));
        f.behind = undefined;
        if (cancelled || conflict) {
          const text = f.phase === 'SHORT' ? 'holding position' : 'continuing downwind';
          w.queuePilot(ac, join([callsignPhrase(ac), phrase('condition cancelled, ' + text)]));
        } else if (f.phase === 'SHORT') this.apply(ac, 'LUAW');
        else f.extended = false;
      }
    }
    if (f.phase === 'INBOUND' && !f.stand && ac.onFrequency && this.linked && Math.floor(w.time) % 10 === 0) {
      this.allocateArrival(ac);
      if (f.stand) this.checkIn(ac);
    }
    if (f.phase === 'QUEUED') {
      if (f.offer) return;
      if (this.others(ac).some((b) => b.local!.phase === 'SHORT' && b.pos === ac.pos)) return;
      f.phase = 'SHORT';
      this.checkIn(ac);
    }
    if (ac.onFrequency && f.readyAt === undefined && ac.control === 'incoming' && w.time - ac.lastContactCall > 90) {
      ac.lastContactCall = w.time;
      w.queuePilot(ac, join([callsignPhrase(ac), phrase('how do you read?')]));
    }
    if (VFR_PHASES.includes(f.phase)) this.flyVfr(ac, dt);
    else if (f.phase === 'FINAL' || f.phase === 'LANDING') {
      updateAircraft(ac, dt, w);
      const along = runwayFrame(r, ac.pos).along;
      if (unstable(ac, r, along, w.ops?.realism)) return this.missed(ac, false, 'unstable approach');
      // A landing clearance transmitted before the cutoff can still be awaiting readback.
      if (!ac.approach?.gsCaptured && along < 4) return this.missed(ac, false, 'not established on the glidepath', true);
      // The pilot looks at the runway before touchdown, whatever the clearance says.
      if (along < minimumsNm(r) && (w.tower.closed(r.id) || this.runwayBlocked(ac))) return this.missed(ac, false, 'runway occupied');
      if (f.phase === 'FINAL' && (along <= 0 || (along < minimumsNm(r) && f.pending !== 'LAND' && f.pending !== 'TGO'))) this.missed(ac, false, 'no landing clearance', true);
      else if (along <= 0 && f.touchAndGo) {
        ac.alt = r.elevation;
        ac.vfr!.circuits = Math.max(0, ac.vfr!.circuits - 1);
        this.circuit(ac);
      } else if (along <= 0) {
        f.phase = 'ROLLOUT';
        const map = layout(r, ac.type);
        f.route = [...map.rollout];
        f.exitSpeed = w.living ? Math.max(17, w.tower.performance(ac).exitSpeed + w.living.range(-9, 9)) : undefined;
        ac.alt = r.elevation;
        ac.approach = null;
        ac.vs = 0;
        ac.alerts = { los: false, stca: false, wake: false, msaw: false };
        w.ops?.landed(w, ac);
        w.score.landed++;
        w.emitEvent('landed', ac, `${ac.callsign} landed runway ${r.id}`);
      }
    } else if (f.phase === 'ROLL') {
      const perf = w.tower.performance(ac);
      f.rollAcceleration ??= perf.acceleration + (w.living?.range(-0.25, 0.25) ?? 0);
      if (!f.rejected && ac.gs < 65 && ac.gs + f.rollAcceleration * dt >= 65) w.tower.reject(ac);
      ac.gs = ac.ias = f.rejected ? Math.max(0, ac.gs - dt * 5) : Math.min(perf.rotation, ac.gs + f.rollAcceleration * dt);
      const u = dirVec(r.course);
      ac.pos = { x: ac.pos.x + (u.x * ac.gs * dt) / 3600, y: ac.pos.y + (u.y * ac.gs * dt) / 3600 };
      if (f.rejected) return;
      if (ac.vfr && ac.gs >= perf.rotation) {
        ac.vs = ac.type.climb;
        if (!ac.vfr.vrp) return this.circuit(ac);
        f.phase = 'VFROUT';
        f.air = exitRoute(w.airspace, ac.vfr.vrp);
        ac.lateral = { kind: 'heading', heading: r.course };
        ac.clearedAlt = Math.min(w.airspace.vfr!.maxAlt - 500, 2500);
        ac.speedLimit = CRUISE_KT;
      } else if (ac.gs >= perf.rotation) {
        f.phase = 'AIRBORNE';
        ac.vs = ac.type.climb;
      }
    } else if (f.phase === 'AIRBORNE' || f.phase === 'MISSED') {
      updateAircraft(ac, dt, w);
      if (f.phase === 'AIRBORNE' && ac.alt >= r.elevation + 700 && this.changeFrequency(ac)) return;
      // The NUB missed approach can take a flight outside the local departure boundary.
      if ((f.phase === 'AIRBORNE' || !r.missed.turnDme) && dist(ac.pos, r.thr) > 10) {
        ac.done = 'left';
        w.score.leftAirspace++;
        if (w.staffed(ac)) w.score.points -= 200;
        w.emitEvent('left', ac, ac.callsign + ' left without transfer');
      }
    } else if (f.route.length && f.phase !== 'STOPPED') {
      if (f.moveAt !== undefined) {
        if (w.time < f.moveAt) return;
        f.moveAt = undefined;
      }
      if (this.blocked(ac)) {
        if (!f.yielding) {
          f.waitSince = w.time;
          f.waitReported = false;
        }
        f.yielding = true;
        ac.gs = 0;
        if (!f.waitReported && ac.onFrequency && w.time - (f.waitSince ?? w.time) > 25) {
          f.waitReported = true;
          w.queuePilot(ac, join([callsignPhrase(ac), phrase('holding position, traffic ahead')]));
        }
        return;
      }
      f.yielding = false;
      if (f.phase === 'ROLLOUT') {
        // Decelerate to rapid-exit speed by the selected turnoff.
        if (f.blockedExit || (!f.exitChecked && f.route[0] === layout(r, ac.type, f.alternateExit).rollout[0] && dist(ac.pos, f.route[0]) < 0.26)) {
          f.exitChecked = true;
          w.tower.checkExit(ac);
          if (f.blockedExit) {
            ac.gs = Math.max(0, ac.gs - dt * 6);
            if (!ac.gs) return;
            const target = f.route[0], k = Math.min(1, ac.gs * dt / (3600 * Math.max(0.001, dist(ac.pos, target))));
            ac.pos = { x: ac.pos.x + (target.x - ac.pos.x) * k, y: ac.pos.y + (target.y - ac.pos.y) * k };
            return;
          }
        }
        const turn = layout(r, ac.type, f.alternateExit).rollout[0];
        const distance = f.route[0] === turn ? dist(ac.pos, turn) : 0;
        const deceleration = (ac.gs ** 2 - (f.exitSpeed ?? 30) ** 2) / (7200 * Math.max(distance, 0.001));
        ac.gs = Math.max(f.exitSpeed ? Math.min(25, f.exitSpeed) : 25, ac.gs - dt * (distance ? Math.max(0, deceleration) : 1.4));
      } else ac.gs = f.phase === 'PUSHING' ? 5 : f.phase === 'ENTERING' && f.takeoff !== 'ITO' ? w.tower.performance(ac).entrySpeed : 18;
      // Preserve remaining travel distance across densely digitised curves.
      let remaining = (ac.gs * dt) / 3600;
      while (f.route.length) {
        const target = f.route[0];
        const d = dist(ac.pos, target);
        ac.track = bearing(ac.pos, target);
        ac.hdg = f.phase === 'PUSHING' ? (ac.track + 180) % 360 : ac.track;
        if (d > remaining) {
          ac.pos = { x: ac.pos.x + ((target.x - ac.pos.x) * remaining) / d, y: ac.pos.y + ((target.y - ac.pos.y) * remaining) / d };
          return;
        }
        ac.pos = target;
        remaining -= d;
        f.route.shift();
      }
      // An immediate departure keeps its entry speed through the turn onto the runway.
      ac.ias = ac.gs = f.phase === 'ENTERING' && f.takeoff === 'ITO' ? ac.gs : 0;
      if (f.phase === 'ENTERING') {
        ac.hdg = ac.track = r.course;
        if (f.takeoff && simultaneousMissed(w.aircraft, w.airspace, ac.expectedRunway)) {
          f.takeoff = undefined;
          f.nextContact = undefined;
          w.queuePilot(ac, join([callsignPhrase(ac), phrase('holding in position, missed approach traffic')]));
        }
        f.phase = f.takeoff ? 'ROLL' : 'LINED';
        return;
      }
      if (f.phase === 'PUSHING') {
        ac.hdg = bearing(ac.pos, standFor(ac, r).departure[0]);
        f.phase = 'READY';
        if (f.timing) {
          // Engine start overlaps the push. Even on a long push the crew must
          // wait for tug disconnect and finish the after-start checks.
          f.readyAt = Math.max(f.enginesAt ?? w.time, w.time + f.timing.disconnect);
          f.preparation = 'START';
          w.queuePilot(ac, join([callsignPhrase(ac), phrase('ready to taxi')]), f.readyAt - w.time, () => {
            f.readyAt = f.preparation = undefined;
            ac.lastContactCall = w.time;
          });
          return;
        }
      } else if (f.phase === 'ROLLOUT') f.phase = 'VACATED';
      else if (f.resume?.length) {
        // The clearance ends short of the destination: wait for the next instruction.
        f.route = f.resume;
        f.resume = undefined;
        f.phase = 'STOPPED';
      } else if (f.remaining) f.phase = 'ENTRY';
      else if (f.phase === 'DONE') {
        w.schedule(6, () => {
          ac.done = 'left';
        });
        return;
      } else if (ac.kind === 'dep') f.phase = f.owner === 'TWR' ? 'SHORT' : 'HOLDING';
      else return this.finish(ac, 'parked at stand ' + f.stand);
      if (this.changeFrequency(ac) || !ac.onFrequency) return; // The next check-in reports the new position.
      const report =
        f.phase === 'READY'
          ? 'ready to taxi'
          : f.phase === 'VACATED'
            ? 'runway vacated via ' + f.intersection
            : f.phase === 'ENTRY'
              ? 'holding at entry ' + f.entry
              : f.phase === 'STOPPED'
                ? 'holding ' + (f.holdAt ? f.holdAt.toLowerCase() : 'position')
                : 'holding short at ' + f.intersection;
      w.queuePilot(ac, join([callsignPhrase(ac), phrase(report, report.replace(/\b[A-Z]\d+\b/g, spellChars))]));
    }
  }
}
