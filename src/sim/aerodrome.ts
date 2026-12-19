import { runwayFrame, sidLabel, type RunwayEnd, type Station } from './airspace';
import { gsAltitude, updateAircraft } from './aircraft';
import { CALLSIGN_RE } from './commands';
import { bearing, dirVec, dist, type Vec } from './geo';
import { callsignPhrase, goAroundCall, playerStation, spokenSid, startMissedApproach } from './pilot';
import { join, spellChars, spokenFL, spokenFrequency, spokenRunway, type Phrase } from './phraseology';
import type { Aircraft } from './types';
import { assignStand } from './parking';
import { viaProgress } from './routing';
import { apronEntries, layout } from './surface';
import type { World } from './world';

type SurfaceUnit = 'DEL' | 'APR' | 'GRD' | 'TWR';
export type LocalStation = SurfaceUnit | 'ALL';

export function unitOf(ac: Aircraft) {
  return ac.local?.owner ?? (ac.kind === 'dep' ? 'DEP' : 'APP');
}

export function displayUnit(ac: Aircraft) {
  if (ac.control === 'transferred') return ac.kind === 'dep' ? 'CTR' : 'PARK';
  return unitOf(ac);
}

export function airborne(ac: Aircraft) {
  return !ac.local || ['FINAL', 'LANDING', 'AIRBORNE', 'MISSED'].includes(ac.local.phase);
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

const actions = {
  REQUEST: { CLR: 'Issue IFR clearance' },
  CLEARED: { GRD: 'Contact Ground' },
  STAND: { PUSH: 'Approve pushback' },
  PUSHING: {},
  READY: { TAXI: 'Taxi to holding point', ENTRY: 'Taxi to apron entry' },
  ENTRY: { TAXI: 'Continue taxi' },
  TAXI: { HOLD: 'Hold position' },
  STOPPED: { TAXI: 'Resume taxi' },
  HOLDING: { TWR: 'Contact Tower' },
  QUEUED: {},
  SHORT: { LUAW: 'Line up and wait', TO: 'Clear for takeoff' },
  ENTERING: {},
  LINED: { TO: 'Clear for takeoff' },
  ROLL: {},
  AIRBORNE: { DEP: 'Contact Departure' },
  FINAL: { LAND: 'Clear to land', GA: 'Go around' },
  LANDING: { GA: 'Go around' },
  ROLLOUT: {},
  VACATED: { GRD: 'Contact Ground' },
  INBOUND: { TAXI: 'Taxi to stand', ENTRY: 'Taxi to apron entry' },
  MISSED: { APP: 'Contact Approach' },
  DONE: {},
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
  nextContact?: string;
  takeoff?: boolean;
  entry?: string;
  remaining?: Vec[];
  intersection: string;
  /** Time of the last movement clearance. Resolves who gives way when two flights meet. */
  since?: number;
  /** Waiting for traffic ahead. */
  yielding?: boolean;
}

// A frequency change can be issued with the clearance which leads to it.
// Keep the original controller responsible until the aircraft reaches the limit.
export function nextContact(ac: Aircraft, cmd: string) {
  const f = ac.local!;
  if (cmd === 'CLR') return { to: f.linked ? 'APR' : 'GRD', when: '' };
  if (cmd === 'ENTRY' && (f.linked || f.owner === 'APR')) return { to: ac.kind === 'dep' ? 'GRD' : 'APR', when: 'at entry ' + f.entry };
  if (cmd === 'TAXI' && ac.kind === 'dep' && f.owner === 'GRD' && f.phase !== 'STOPPED') return { to: 'TWR', when: 'at the holding point' };
  if (cmd === 'TO') return { to: 'DEP', when: 'when airborne' };
  if (cmd === 'LAND') return { to: 'GRD', when: 'when vacated' };
  if (cmd === 'GA') return { to: 'APP', when: '' };
}

export function taxiVia(ac: Aircraft, r: RunwayEnd, cmd: string) {
  const f = ac.local!;
  const stand = standFor(ac, r);
  const names = ac.kind === 'arr' ? stand.inbound : stand.outbound;
  const boundary = names.indexOf(f.entry!);
  return cmd === 'ENTRY' ? names.slice(0, Math.max(0, boundary)) : f.phase === 'ENTRY' || f.remaining ? names.slice(boundary + 1) : names;
}

export function localActions(ac: Aircraft): [string, string][] {
  const f = ac.local!;
  if (!ac.onFrequency || f.pending || (f.phase === 'AIRBORNE' && f.nextContact)) return [];
  if (f.phase === 'INBOUND' && !f.stand) return [];
  const boundary = ac.kind === 'dep' ? 'APR' : 'GRD';
  if (f.linked || f.owner === 'APR') {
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
      ['TO', 'Clear for takeoff'],
      ['HOLD', 'Hold position'],
    ];
  // Ground may hand a departure to Tower on the last stretch to the holding point, before it stops.
  if (f.phase === 'TAXI' && ac.kind === 'dep' && f.owner === 'GRD' && !f.remaining && !f.nextContact && routeLength(ac) < HANDOFF_RANGE)
    return [
      ['TWR', 'Contact Tower'],
      ['HOLD', 'Hold position'],
    ];
  return Object.entries(actions[f.phase]).filter(([key]) => key !== 'ENTRY' || f.entry);
}

/** Taxi distance to the holding point within which Ground can call Tower. */
const HANDOFF_RANGE = 0.4;
/** Taxi distance to the holding point within which Tower can give line-up or takeoff clearance. */
const CLEARANCE_RANGE = 0.25;
/** A rolling or rolling-out aircraft this far beyond the line-up point no longer blocks a line-up clearance. */
const CLEAR_OF_LINEUP = 0.3;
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

/** True if the two routes share nodes in opposite order: the flights would meet head on. */
function opposed(mine: Vec[], theirs: Vec[]) {
  const index = new Map(theirs.map((p, i) => [p, i]));
  const shared = mine.filter((p) => index.has(p)).map((p) => index.get(p)!);
  return shared.length > 1 && shared[0] > shared.at(-1)!;
}

/** Words after the instruction that name taxiways, up to a following frequency change. */
function routeWords(tokens: string[]) {
  const end = tokens.findIndex((t, i) => i > 0 && ['APR', 'GRD', 'TWR', 'DEP', 'APP'].includes(t));
  return tokens.slice(1, end < 0 ? undefined : end);
}

function nearBoundary(ac: Aircraft) {
  const path = ac.local!.route;
  return path.length > 0 && dist(ac.pos, path.at(-1)!) < 0.16;
}

export function sector(r: RunwayEnd) {
  return r.thr.y > 0 ? 'N' : 'S';
}

function standFor(ac: Aircraft, r: RunwayEnd) {
  return layout(r, ac.type).stands.find((s) => s.name === ac.local!.stand)!;
}

/** Remaining movement, including the planned path before a clearance is given. */
export function groundPath(ac: Aircraft, r: RunwayEnd): Vec[] {
  const f = ac.local!;
  if (f.route.length) return f.route;
  if (f.phase === 'ENTRY') return f.remaining!;
  if (f.phase === 'SHORT') return layout(r, ac.type).lineup;
  if (f.phase === 'INBOUND' && f.stand) return standFor(ac, r).arrival;
  if (f.phase === 'READY') return standFor(ac, r).departure;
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
    return this.w.aircraft.filter((b) => b !== ac && !b.done && b.expectedRunway === ac.expectedRunway && b.local);
  }

  enter(ac: Aircraft) {
    const w = this.w;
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
    const phase = this.linked || this.station === 'DEL' ? 'REQUEST' : tower ? (dep ? 'SHORT' : 'FINAL') : dep ? 'STAND' : 'INBOUND';
    const path = dep ? stand?.departure : stand?.arrival;
    const entry = path?.map((p) => apronEntries.get(p)).find(Boolean);
    ac.local = {
      owner: this.station === 'ALL' ? 'DEL' : this.station,
      linked: this.linked,
      phase,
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
    if (ac.local.phase !== 'QUEUED') this.checkIn(ac);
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
    const stand = assignStand(ac, layout(this.runway(ac), ac.type).stands, this.w.aircraft, this.w.rng);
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

  private checkIn(ac: Aircraft) {
    const r = this.runway(ac);
    const unit = frequency(ac, this.w);
    const f = ac.local!;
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
              : f.phase === 'INBOUND'
                ? `vacated ${r.id} via ${f.intersection}, ${f.stand ? 'request taxi to stand ' + f.stand : 'awaiting stand'}`
                : f.phase === 'FINAL'
                  ? `${Math.max(1, Math.round(runwayFrame(r, ac.pos).along))} miles final runway ${r.id}`
                  : `holding short runway ${r.id} at ${layout(r, ac.type).holdName}, ready for departure`;
    const spoken = msg
      .replace(r.id, spokenRunway(r.id))
      .replace(ac.dest, spellChars(ac.dest))
      .replace(/(stand|via|at|entry) ([A-Z0-9]+)/g, (_, word, code) => word + ' ' + spellChars(code));
    this.w.queuePilot(ac, join([phrase(unit.callsign), callsignPhrase(ac), phrase(msg, spoken)]), 0, () => {
      ac.onFrequency = true;
      ac.lastContactCall = this.w.time;
    });
  }

  issue(input: string, selected: string | null) {
    let tokens = input.trim().toUpperCase().split(/\s+/);
    const result = CALLSIGN_RE.test(tokens[0]) ? this.w.resolveCallsign(tokens.shift()!) : { ac: this.w.get(selected) };
    const ac = result.ac;
    const fail = (error: string) => ({ ok: false, error, acId: ac?.id });
    if (!ac?.local) return fail(result.error ?? 'Select a flight first');
    if (!ac.onFrequency) return fail(ac.control === 'transferred' ? 'Flight transferred' : 'Wait for check-in');
    const f = ac.local;
    if (tokens.length) {
      let cmd = tokens[0];
      if (cmd === 'APRON') cmd = 'APR';
      if (cmd === 'TAXI' && (f.linked || f.owner === 'APR') && (f.phase === 'READY' || f.phase === 'INBOUND')) cmd = 'ENTRY';
      // Taxiways may be named after the instruction: "TAXI VIA N W2 D1 TWR". They must be the assigned route, in order.
      const said = routeWords(tokens);
      if ((cmd === 'TAXI' || cmd === 'ENTRY') && said.length) {
        tokens = [tokens[0], ...tokens.slice(1 + said.length)];
        const plan = this.route(ac, cmd);
        if (plan) {
          const names = said.filter((t) => t !== 'VIA').join(' ');
          const progress = viaProgress(plan.via, names);
          const complete = progress.ok && !progress.partial && (progress.matched === plan.via.length || (plan.optionalLast && progress.matched === plan.via.length - 1 && plan.via.at(-1) === plan.optionalLast));
          if (!complete) return fail('Taxi route is ' + (plan.via.join(' ') || 'direct'));
        }
      }
      if (f.pending) return fail('Awaiting readback');
      const follow = tokens.length > 1 ? nextContact(ac, cmd) : undefined;
      if (tokens.length > 1 && (tokens.length !== 2 || !follow || follow.to !== tokens[1]))
        return fail('Invalid clearance and transfer combination');
      if (!localActions(ac).some(([key]) => key === cmd)) {
        const next = localActions(ac)
          .map(([key]) => key)
          .join(' or ');
        return fail(`${f.phase} · ${next || 'wait for pilot'}`);
      }
      const others = this.others(ac);
      if (['TO', 'LUAW', 'LAND'].includes(cmd)) {
        const r = this.runway(ac);
        const lineup = runwayFrame(r, layout(r, ac.type).lineup.at(-1)!).along;
        const reserved = (b: Aircraft) => ['TO', 'LUAW', 'LAND'].includes(b.local!.pending ?? '');
        // Line up and wait only needs the runway to be free of aircraft that are not already clear of the line-up point:
        // behind a departure that is rolling, or an arrival that has rolled out past it.
        const rolling = (b: Aircraft) => runwayFrame(r, b.pos).along < lineup - CLEAR_OF_LINEUP;
        const blocked = others.some((b) => {
          const phase = b.local!.phase;
          if (reserved(b)) return true;
          if (cmd === 'LUAW' && (phase === 'ROLL' || phase === 'ROLLOUT')) return !rolling(b);
          return ['ENTERING', 'LINED', 'ROLL', 'LANDING', 'ROLLOUT'].includes(phase);
        });
        if (blocked) return fail('Runway occupied or reserved');
        // Do not line up through an aircraft that is already at the holding point.
        if (f.phase === 'TAXI') {
          const hold = layout(r, ac.type).hold;
          if (others.some((b) => ['SHORT', 'HOLDING', 'QUEUED', 'ENTERING', 'LINED'].includes(b.local!.phase) && dist(b.pos, hold) < 0.08))
            return fail('Holding point occupied');
        }
      }
      if (cmd === 'TAXI' || cmd === 'PUSH' || cmd === 'ENTRY') {
        // Reserve only the remaining mapped nodes, including pending readbacks.
        const route = this.reservation(ac, cmd);
        const nodes = new Set(route);
        for (const other of this.w.aircraft) {
          if (other === ac || !other.local || other.done) continue;
          const reserved = this.reservation(other, other.local.pending);
          if (!reserved.some((p) => nodes.has(p))) continue;
          // Traffic on the same path in the same direction is simply followed and the aircraft waits
          // behind it. Only a head-on conflict, or a pushback into a busy lane, cannot be cleared.
          if (cmd !== 'PUSH' && !opposed(route, reserved)) continue;
          return fail('Route occupied by ' + other.callsign);
        }
      }
      let instruction = this.instruction(ac, cmd);
      if (follow) {
        const contact = this.instruction(ac, follow.to);
        instruction = join([
          instruction,
          ...(follow.when ? [phrase(follow.when, follow.when.replace(/\b[NS]\d\b/g, spellChars))] : []),
          contact,
        ]);
      }
      f.pending = cmd;
      const phase = f.phase;
      this.w.localTransmission(ac, instruction, () => {
        // An approaching flight can reach the limit during its readback.
        if (phase === f.phase || (phase === 'TAXI' && (f.phase === 'ENTRY' || (f.phase === 'HOLDING' && cmd === 'TWR') || (f.phase === 'SHORT' && (cmd === 'TO' || cmd === 'LUAW'))) && cmd !== 'HOLD')) {
          this.apply(ac, cmd);
          if (follow) {
            if (follow.when) f.nextContact = follow.to;
            else this.apply(ac, follow.to);
          }
        }
        f.pending = undefined;
      });
    }
    this.w.assume(ac.id);
    return { ok: true, acId: ac.id };
  }

  /** The route a TAXI or ENTRY instruction would assign, and the taxiway names to say for it. */
  route(ac: Aircraft, word: 'TAXI' | 'ENTRY') {
    const f = ac.local!;
    const cmd = word === 'TAXI' && (f.linked || f.owner === 'APR') && (f.phase === 'READY' || f.phase === 'INBOUND') ? 'ENTRY' : word;
    if (!localActions(ac).some(([key]) => key === cmd)) return;
    return {
      cmd,
      path: this.reservation(ac, cmd),
      via: taxiVia(ac, this.runway(ac), cmd),
      /** A departure's last taxiway may be left out if it is the holding point's own name. */
      optionalLast: cmd === 'TAXI' && ac.kind === 'dep' ? f.intersection : undefined,
    };
  }

  /** Keep an aircraft at its stand if its push would trap traffic on the apron lane. */
  canPush(ac: Aircraft) {
    const stand = standFor(ac, this.runway(ac));
    const lane = new Set([...stand.push, ...stand.departure.slice(0, stand.departure.findIndex((p) => apronEntries.has(p)) + 1)]);
    return !this.w.aircraft.some((b) => {
      if (b === ac || !b.local || b.done) return false;
      const f = b.local;
      if (f.phase === 'ENTRY' && b.kind === 'arr' && f.remaining?.some((p) => lane.has(p))) return true;
      if (f.phase === 'READY' || f.phase === 'PUSHING' || f.pending === 'PUSH') {
        const s = standFor(b, this.runway(b));
        if (s.departure.some((p) => lane.has(p))) return true;
      }
      return this.reservation(b, f.pending).some((p) => lane.has(p));
    });
  }

  private reservation(ac: Aircraft, cmd?: string): Vec[] {
    const f = ac.local!;
    const r = this.runway(ac);
    if (cmd === 'ENTRY') {
      const path = groundPath(ac, r);
      return path.slice(0, path.findIndex((p) => apronEntries.get(p) === f.entry) + 1);
    }
    if (cmd === 'TAXI' && f.phase === 'TAXI' && f.remaining) return [ac.pos, ...f.route, ...f.remaining];
    if (cmd === 'PUSH') return standFor(ac, r).push;
    if (cmd === 'TAXI' || f.route.length) return [ac.pos, ...groundPath(ac, r)];
    if (f.phase === 'ENTRY') return [ac.pos];
    if (f.phase === 'HOLDING' || f.phase === 'SHORT') return [layout(r, ac.type).hold];
    if (f.phase === 'READY') return [standFor(ac, r).push.at(-1)!];
    return [];
  }

  instruction(ac: Aircraft, cmd: string) {
    const r = this.runway(ac);
    const st = this.w.airspace.stations;
    const f = ac.local!;
    switch (cmd) {
      case 'CLR': {
        const sid = sidLabel(ac.sid!);
        return phrase(
          `cleared to ${ac.dest}, ${sid} departure, runway ${r.id}, climb FL${ac.clearedFL}, squawk ${ac.squawk}`,
          `cleared to ${spellChars(ac.dest)}, ${spokenSid(sid)} departure, runway ${spokenRunway(r.id)}, climb ${spokenFL(ac.clearedFL!)}, squawk ${spellChars(ac.squawk)}`,
        );
      }
      case 'APR':
        return contact(frequency(ac, this.w, 'APR'));
      case 'GRD':
        return contact(st.ground[sector(r)]);
      case 'TWR':
        return contact(r.tower);
      case 'APP':
        return contact(st.approach);
      case 'DEP':
        return contact(st.departure[this.w.airspace.sids.get(ac.sid!)!.sector]);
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
      case 'GA':
        return phrase('go around');
      case 'ENTRY':
      case 'TAXI': {
        if (f.phase === 'STOPPED') return phrase('resume taxi');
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
        const action = cmd === 'LAND' ? 'cleared to land' : cmd === 'TO' ? 'cleared for takeoff' : 'line up and wait';
        return phrase(`runway ${r.id}, ${action}`, `runway ${spokenRunway(r.id)}, ${action}`);
      }
    }
  }

  private apply(ac: Aircraft, cmd: string) {
    const f = ac.local!;
    const r = this.runway(ac);
    const map = layout(r, ac.type);
    switch (cmd) {
      case 'CLR':
        f.phase = 'CLEARED';
        break;
      case 'PUSH':
        f.since = this.w.time;
        f.phase = 'PUSHING';
        f.route = [...standFor(ac, r).push];
        break;
      case 'HOLD':
        f.phase = 'STOPPED';
        ac.gs = 0;
        break;
      case 'ENTRY': {
        f.since = this.w.time;
        const full = groundPath(ac, r);
        f.route = this.reservation(ac, 'ENTRY');
        f.remaining = full.slice(f.route.length);
        f.phase = 'TAXI';
        break;
      }
      case 'TAXI':
        f.since = this.w.time;
        if (f.phase !== 'STOPPED') {
          f.route = f.phase === 'TAXI' && f.remaining ? [...f.route, ...f.remaining] : [...groundPath(ac, r)];
          f.remaining = undefined;
        }
        f.phase = 'TAXI';
        break;
      case 'LUAW':
      case 'TO':
        if (f.phase === 'LINED') f.phase = 'ROLL';
        else {
          // From the last stretch of the taxi the aircraft carries straight on to the runway without stopping.
          f.route = f.phase === 'TAXI' ? [...f.route, ...map.lineup] : [...map.lineup];
          f.phase = 'ENTERING';
          f.takeoff = cmd === 'TO';
        }
        break;
      case 'LAND':
        f.phase = 'LANDING';
        break;
      case 'GA':
        this.missed(ac, true);
        break;
      default:
        if (!this.linked) return this.finish(ac, cmd);
        if (cmd === 'DEP' || cmd === 'APP') return this.transfer(ac, cmd);
        if (cmd === 'APR' && ac.kind === 'dep') f.phase = 'STAND';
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
      else if (!this.linked) w.score.landed++;
      w.score.points += 80;
      const parked = ac.kind === 'arr' && destination.startsWith('parked');
      w.emitEvent(parked ? 'parked' : 'handoff', ac, `${ac.callsign} · ${destination}`);
    }
    if (!rolling)
      w.schedule(6, () => {
        ac.done = 'left';
      });
  }

  private missed(ac: Aircraft, instructed = false) {
    ac.local!.nextContact = undefined;
    ac.local!.phase = 'MISSED';
    startMissedApproach(ac, this.w);
    this.w.score.goArounds++;
    this.w.score.points -= 150;
    this.w.emitEvent('goAround', ac, ac.callsign + ' going around');
    if (!instructed) this.w.queuePilot(ac, join([callsignPhrase(ac), phrase('going around')]));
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
    if (f.phase === 'INBOUND' && !f.stand && ac.onFrequency && this.linked && Math.floor(w.time) % 10 === 0) {
      this.allocateArrival(ac);
      if (f.stand) this.checkIn(ac);
    }
    if (f.phase === 'QUEUED') {
      if (this.others(ac).some((b) => b.local!.phase === 'SHORT' && b.pos === ac.pos)) return;
      f.phase = 'SHORT';
      this.checkIn(ac);
    }
    if (ac.onFrequency && ac.control === 'incoming' && w.time - ac.lastContactCall > 90) {
      ac.lastContactCall = w.time;
      w.queuePilot(ac, join([callsignPhrase(ac), phrase('how do you read?')]));
    }
    if (f.phase === 'FINAL' || f.phase === 'LANDING') {
      updateAircraft(ac, dt, w);
      const along = runwayFrame(r, ac.pos).along;
      // A landing clearance transmitted before the cutoff can still be awaiting readback.
      if (!ac.approach?.gsCaptured && along < 4) return this.missed(ac);
      if (f.phase === 'FINAL' && (along <= 0 || (along < 1 && f.pending !== 'LAND'))) this.missed(ac);
      else if (along <= 0) {
        f.phase = 'ROLLOUT';
        const map = layout(r, ac.type);
        f.route = [...map.rollout];
        ac.alt = r.elevation;
        ac.approach = null;
        ac.vs = 0;
        ac.alerts = { los: false, stca: false, wake: false, msaw: false };
        w.score.landed++;
        w.emitEvent('landed', ac, `${ac.callsign} landed runway ${r.id}`);
      }
    } else if (f.phase === 'ROLL') {
      ac.gs = ac.ias = Math.min(160, ac.gs + 4 * dt);
      const u = dirVec(r.course);
      ac.pos = { x: ac.pos.x + (u.x * ac.gs * dt) / 3600, y: ac.pos.y + (u.y * ac.gs * dt) / 3600 };
      if (ac.gs >= 155) {
        f.phase = 'AIRBORNE';
        ac.vs = ac.type.climb;
      }
    } else if (f.phase === 'AIRBORNE' || f.phase === 'MISSED') {
      updateAircraft(ac, dt, w);
      if (f.phase === 'AIRBORNE' && ac.alt >= r.elevation + 700 && this.changeFrequency(ac)) return;
      if (dist(ac.pos, r.thr) > 10) {
        ac.done = 'left';
        w.score.leftAirspace++;
        w.score.points -= 200;
        w.emitEvent('left', ac, ac.callsign + ' left without transfer');
      }
    } else if (f.route.length && f.phase !== 'STOPPED') {
      if (this.blocked(ac)) {
        f.yielding = true;
        ac.gs = 0;
        return;
      }
      f.yielding = false;
      if (f.phase === 'ROLLOUT') {
        // Decelerate to rapid-exit speed by the selected turnoff.
        const turn = layout(r, ac.type).rollout[0];
        const distance = f.route[0] === turn ? dist(ac.pos, turn) : 0;
        const deceleration = (ac.gs ** 2 - 30 ** 2) / (7200 * Math.max(distance, 0.001));
        ac.gs = Math.max(25, ac.gs - dt * (distance ? Math.max(0, deceleration) : 1.4));
      } else ac.gs = f.phase === 'PUSHING' ? 5 : f.phase === 'ENTERING' ? 12 : 18;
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
      ac.gs = ac.ias = 0;
      if (f.phase === 'ENTERING') {
        ac.hdg = ac.track = r.course;
        f.phase = f.takeoff ? 'ROLL' : 'LINED';
        return;
      }
      if (f.phase === 'PUSHING') {
        ac.hdg = bearing(ac.pos, standFor(ac, r).departure[0]);
        f.phase = 'READY';
      } else if (f.phase === 'ROLLOUT') f.phase = 'VACATED';
      else if (f.remaining) f.phase = 'ENTRY';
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
              : 'holding short at ' + f.intersection;
      w.queuePilot(ac, join([callsignPhrase(ac), phrase(report, report.replace(/\b[A-Z]\d+\b/g, spellChars))]));
    }
  }
}
