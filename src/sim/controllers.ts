import { parallelThreats, simultaneousMissed } from './parallel';
import { airborne, clearOfRunway, isTakeoff, localActions, requestedEntry, sector, unitOf } from './aerodrome';
import { connectors, runwayAccess } from './surface';
import { pathLength } from './tower';
import { altFromFL, runwayFrame, trueToMag } from './airspace';
import { headingForTrack, minimumsNm, trueAirspeed, updateAircraft } from './aircraft';
import { sidSpeedLimit } from './pilot';
import { angleDiff, bearing, dirVec, dist } from './geo';
import { RELEASE_CUTOFF_NM } from './runway-status';
import { RADAR_MIN_NM, wakeMinimum } from './separation';
import { BASE_NM } from './vfr';
import type { Aircraft, Recat } from './types';
import type { World } from './world';

export const positions = ['DEL', 'APR', 'GRD', 'TWR', 'APP', 'DEP', 'APP/DEP', 'APR/GRD/TWR'] as const;
export type Position = (typeof positions)[number];

/** Time for a clearance and its readback. */
const RADIO_S = 6;

interface Plan {
  next: number;
  base?: number;
  downwind?: { fix: string; lead: number };
  shortcutChecked?: boolean;
}

/** Decisions go through the ordinary clearance, reservation and readback machinery. */
export class Controllers {
  private plans = new WeakMap<Aircraft, Plan>();
  private mergeTimes = new WeakMap<Aircraft, number>();
  /** Earliest takeoff roll for a flight told to line up, by departure spacing. */
  private lineups = new WeakMap<Aircraft, number>();
  /** Expected takeoff roll of the line-up just decided. */
  private booking = 0;
  private releases = new Map<string, { time: number; recat: Recat; id: string; rolling: boolean }>();
  constructor(
    private w: World,
    readonly position: Position,
  ) {}

  // The co-op room covers the union of occupied desks. A player's display represents only its own desk.
  crew?: string[];

  get desks() {
    return this.crew ?? this.position.split('/');
  }

  staffed(ac: Aircraft) {
    return this.desks.includes(unitOf(ac));
  }

  // Meter Center releases by estimated arrival at the shared downwind.
  // Long transitions from the far side of the airport can merge with shorter ones.
  canAccept(ac: Aircraft) {
    if (!ac.emergency && this.w.flow.protectedStream('arr',ac.expectedRunway)) return false;
    // Drain the arrival queue while a missed approach waits for a new slot.
    if (this.w.aircraft.some(b => b.kind === 'arr' && !b.local && b.expectedRunway === ac.expectedRunway &&
      b.lateral.kind === 'hold' && !this.staffed(b))) return false;
    // When the visual circuit has been waiting eight minutes, leave a gap
    // in the inbound stream instead of filling every slot with faster jets.
    if (this.w.aircraft.some(b => b.local?.phase === 'DOWNWIND' && b.local.extended &&
      b.expectedRunway === ac.expectedRunway && !this.staffed(b) &&
      this.w.time - (b.local.downwindAt ?? this.w.time) > 480)) return false;
    const departures = this.w.aircraft
      .filter((b) => b.kind === 'dep' && airborne(b) && b.alt < 17000 && dist(ac.pos, b.pos) < 45)
      .map((b) => structuredClone(b));
    if (departures.length) {
      const incoming = structuredClone(ac);
      for (let t = 0; t < 300; t += 4) {
        // Model the descent APP issues after the entry fix, including radio delay.
        if (incoming.lateral.kind === 'route' && incoming.lateral.index > 0) {
          incoming.clearedAlt = altFromFL(80, this.w.qnh);
          incoming.assignedSpeed = Math.max(220, incoming.type.minHigh);
        }
        updateAircraft(incoming, 4, this.w);
        for (const dep of departures) {
          updateAircraft(dep, 4, this.w);
          if (dist(incoming.pos, dep.pos) < 4 && Math.abs(incoming.alt - dep.alt) < 1300) return false;
        }
      }
    }
    return this.mergeOpen(ac, this.mergeTime(ac));
  }

  private mergeOpen(ac: Aircraft, arrival: number) {
    const gap = !ac.emergency && (this.w.flow.active('gap',ac.expectedRunway) ||
      this.w.tower.tickets.get('spacing' + ac.expectedRunway)?.state === 'approved') ? 360 : 170;
    return !this.w.aircraft.some(
      (b) =>
        b !== ac &&
        b.kind === 'arr' &&
        !b.local &&
        b.star &&
        // Two waiting flights cannot reserve each other out of the same gap.
        !(ac.lateral.kind === 'hold' && b.lateral.kind === 'hold' && ac.spawnTime < b.spawnTime) &&
        b.expectedRunway === ac.expectedRunway &&
        (Math.abs(this.mergeTime(b) - arrival) < gap || (b.star === ac.star && this.w.time - b.spawnTime < 160)),
    );
  }

  // EDDN includes a final base fix on the centreline after the downwind.
  // Compare traffic at the same downwind point whether vectored or on route.
  private mergeIndex(fixes: string[]) {
    return fixes.length - (this.w.airspace.icao === 'EDDN' ? 6 : 5);
  }

  private mergeTime(a: Aircraft) {
    const known = this.mergeTimes.get(a);
    if (known !== undefined) return known;
    const sim = structuredClone(a);
    let elapsed = 0;
    // Fly the actual transition to the common downwind fix, including wind,
    // turn anticipation and the clearance-limit speed reduction.
    while (sim.lateral.kind === 'route' && sim.lateral.index <= this.mergeIndex(sim.lateral.fixes) && elapsed < 1500) {
      if (sim.lateral.index > 0) {
        sim.clearedAlt = 8000;
        sim.assignedSpeed = Math.max(220, sim.type.minHigh);
      }
      updateAircraft(sim, 2, this.w);
      elapsed += 2;
    }
    const t = this.w.time + elapsed;
    this.mergeTimes.set(a, t);
    return t;
  }

  tick(canSpeak: (ac: Aircraft) => boolean, issue: (ac: Aircraft, cmd: string) => boolean) {
    const w = this.w;
    const threats = parallelThreats(w.aircraft, w.airspace);
    // Prioritise time-critical intercepts over routine descent and speed instructions.
    const priority = (a: Aircraft) => threats.has(a.id) ? -3 : a.emergency ? -2 : a.vfr?.mission === 'RESCUE' ? -1 : (this.plans.get(a)?.base || a.approach?.locEstablished ? 0 : 1);
    for (const ac of [...w.aircraft].sort((a, b) => priority(a) - priority(b))) {
      if (this.staffed(ac) || !ac.onFrequency || ac.control === 'transferred' || ac.local?.pending || ac.local?.readyAt !== undefined) continue;
      let plan = this.plans.get(ac);
      if (!plan) this.plans.set(ac, (plan = { next: 0 }));
      if ((!threats.has(ac.id) && w.time < plan.next) || w.time - ac.lastContactCall < 3 || !canSpeak(ac)) continue;
      ac.control = 'assumed';
      const cmd = threats.has(ac.id) && (!ac.local || ['FINAL', 'LANDING'].includes(ac.local.phase))
        ? 'GA' : ac.local ? this.surface(ac) : ac.kind === 'dep' ? this.departure(ac, plan) : this.approach(ac, plan);
      if (!cmd) continue;
      if (!issue(ac, cmd)) {
        plan.next = w.time + 3;
        continue;
      }
      plan.next = w.time + (ac.local ? 4 : 14);
      if (isTakeoff(cmd)) this.release(ac, cmd === 'ITO');
      else if (cmd === 'LUAW') this.releases.set(ac.expectedRunway, { time: this.booking, recat: ac.type.recat, id: ac.id, rolling: false });
    }
  }

  private surface(ac: Aircraft) {
    const w = this.w;
    const phase = ac.local!.phase;
    if (ac.local!.offer) return;
    if (ac.emergency && !ac.emergency.services) {
      ac.emergency.services = ac.emergency.priority = true;
      w.sys(ac.callsign + ' · AI Tower coordinated priority and emergency services', ac);
    }
    if (phase === 'VFRIN' && w.ops?.traffic.has(ac.id)) return;
    if (phase === 'VFRIN' && ac.vfr?.exit) {
      const route = ac.vfr;
      // Do not admit opposing transits on the same corridor.
      if (w.aircraft.some(b => b !== ac && b.vfr?.exit === route.vrp && (b.local?.phase === 'VFROUT' || b.local?.pending === 'CROSS'))) return;
      return 'CROSS';
    }
    if (phase === 'VFRIN' && ac.vfr) {
      // Keep excess joins outside the zone until a circuit position opens up.
      if (w.aircraft.filter(b => b.vfr && b.expectedRunway === ac.expectedRunway &&
        ['CIRCUIT', 'DOWNWIND'].includes(b.local?.phase ?? '')).length >= 2) return;
    }
    if (phase === 'STAND' && !w.local!.canPush(ac)) return;
    // Tower waits until the departure has stopped at the holding point before it applies release spacing.
    if (phase === 'TAXI' && ac.local!.owner === 'TWR') return;
    if (phase === 'AIRBORNE' && ac.alt < w.airspace.elevation + 700) return;
    if (phase === 'MISSED' && ac.alt < w.airspace.elevation + 600) return;
    if (phase === 'ENTERING' && ac.local!.takeoff) return;
    if (phase === 'SHORT' || phase === 'ENTERING' || phase === 'LINED') {
      // On or entering the runway: it cannot leave again, so get it away as soon as that is safe.
      const lined = phase !== 'SHORT';
      const r = w.airspace.runways.get(ac.expectedRunway)!;
      if (w.tower.closed(r.id) || w.flow.block(ac)) return;
      if (ac.kind === 'dep' && w.aircraft.some(b => b !== ac && b.expectedRunway === r.id &&
        (b.local?.phase === 'MISSED' || b.lateral.kind === 'missed'))) return;
      const approved = w.aircraft.find(b => b.expectedRunway === r.id && b.local?.phase === 'SHORT' &&
        w.flow.active('release', b.id)?.action === 'release' && !w.flow.block(b));
      if (approved && approved !== ac && !lined && w.tower.eligible(approved)) return;
      if (w.aircraft.some(b => b.emergency && b.expectedRunway === r.id && b.approach &&
        runwayFrame(r, b.pos).along < 12)) return;
      // Never in front of a VFR flight cleared to land or turning final.
      if (w.aircraft.some(b => {
        if (!b.vfr || b.expectedRunway !== r.id) return false;
        if (['FINAL', 'LANDING'].includes(b.local?.phase ?? '')) return true;
        if (!b.local?.landing) return false;
        // A circuit miles from the threshold still leaves time for a release.
        const p = runwayFrame(r, b.pos);
        const nm = Math.max(0, BASE_NM - p.along) + Math.abs(p.xte) + Math.max(p.along, BASE_NM);
        return nm * 3600 / Math.max(b.gs, 95) < 125;
      })) return;
      // Work out when this flight could start its roll and be airborne, and whether that is well before the next arrival.
      const p = w.tower.performance(ac);
      // A line-up books its takeoff slot, so the parallel runway cannot take it and leave the flight stuck on the runway.
      const releases = [...this.releases.values()].filter((release) => release.id !== ac.id && (!lined || release.rolling));
      const booked = this.releases.get(r.id);
      const last = booked?.id === ac.id ? undefined : booked;
      const spaced = Math.max(lined ? this.lineups.get(ac) ?? 0 : 0, ...releases.map((release) => release.time + 90),
        last && !lined ? last.time + Math.max(Number(w.flow.active("spacing", r.id)?.value ?? 90), 90, wakeMinimum(last.recat, ac.type.recat) * 24) : 0);
      const landed = w.aircraft.find((b) => b.expectedRunway === r.id && b.local?.phase === 'ROLLOUT' && !clearOfRunway(r, b));
      // The landing flight slows to about 30 kt and then turns off.
      const vacated = landed ? w.time + 20 + (pathLength(landed.pos, landed.local!.route) * 3600) / ((landed.gs + 30) / 2) : 0;
      // The next arrival must still be radar separation behind the departure when it lifts off, partway down the runway.
      const run = p.rotation / p.acceleration;
      const behind = RADAR_MIN_NM + 0.2 - ((p.rotation / 2) * run) / 3600 + runwayFrame(r, p.lineup.at(-1)!).along;
      const arrival = Math.min(...w.aircraft.filter((b) => b.approach?.runway === r.id && b.approach.locEstablished && runwayFrame(r, b.pos).along > 0)
        .map((b) => w.time + ((runwayFrame(r, b.pos).along - behind) * 3600) / Math.max(b.gs, 130)));
      const timing = (immediate: boolean) => {
        const ready = w.time + this.rollSeconds(ac, immediate);
        const roll = Math.max(ready, spaced, vacated && vacated + RADIO_S);
        return { roll, go: !landed && ready >= spaced, spare: arrival - roll - run };
      };
      let plan = timing(false);
      // An immediate takeoff enters the runway faster: enough to use a gap that is just too short. Not for heavies.
      const immediate = plan.spare < 10 && !lined && ac.type.wtc !== 'H' && ac.type.wtc !== 'J';
      if (immediate) plan = timing(true);
      const { roll, go, spare } = plan;
      // A flight lined up is stuck if the gap closes, so a line-up needs more in hand.
      if (spare < (lined || immediate ? 0 : go ? 10 : 45) || (immediate && !go)) return;
      if (!go) {
        // A VFR flight on downwind would find the runway occupied every time it is ready to turn in.
        if (lined || w.aircraft.some((b) => b.vfr && b.expectedRunway === r.id && b.local?.phase === 'DOWNWIND')) return;
      }
      // VFR departures are not separated from IFR traffic: no climb check. A flight lined up cannot leave the runway again, so check before that too.
      if (!ac.vfr && !this.clearClimb(ac, true, undefined, this.lineupSeconds(ac) + w.time + RADIO_S - roll)) {
        this.plans.get(ac)!.next = w.time + (lined ? 4 : 10);
        return;
      }
      if (!go) {
        this.lineups.set(ac, spaced);
        this.booking = roll;
        return 'LUAW';
      }
      return immediate || (lined && spare < 20) ? 'ITO' : 'TO';
    }
    if (phase === 'FINAL') {
      const r = w.airspace.runways.get(ac.expectedRunway)!;
      const d = runwayFrame(r, ac.pos).along;
      if (d > 5) return;
      // A landing clearance reserves the runway: hold it back while a departure may still go first.
      if (d > 3.2 && !ac.vfr && w.aircraft.some((b) => b.expectedRunway === r.id && (b.local?.phase === 'SHORT' || b.local?.phase === 'LINED'))) return;
      const closed = w.tower.closed(r.id);
      if (closed) {
        // Keep the approach clear of the runway until Tower actually reopens it.
        // If inspection ends before the 1.5 NM decision, there is still time for LAND.
        const untilDecision = (d - 1.5) * 3600 / Math.max(100,ac.gs);
        return d < 2 && closed - w.time >= untilDecision ? 'GA' : undefined;
      }
      if (
        // Landing clearance can wait until minimums (200 ft AGL); go around just before them if the runway is still not available.
        d < minimumsNm(r) + 0.3 &&
        (w.local!.runwayBlocked(ac) || w.aircraft.some(
          (b) =>
            b !== ac && b.expectedRunway === r.id && b.local && ['ROLL', 'ENTERING', 'LINED', 'LANDING'].includes(b.local.phase),
        ))
      )
        return 'GA';
      return ac.vfr?.circuits ? 'TGO' : 'LAND';
    }
    if (phase === 'DOWNWIND' && ac.vfr) {
      const r = w.airspace.runways.get(ac.expectedRunway)!;
      // A light aircraft on final can lose a large fraction of groundspeed in
      // a headwind. Estimate final separately, from the orbit exit tangent.
      const p = runwayFrame(r, ac.pos);
      const final = Math.max(BASE_NM, ac.local!.orbit ? ac.local!.orbitLimit ?? p.along : p.along);
      const u = dirVec(r.course);
      const wind = w.wind.vector(ac.alt);
      const speed = Math.max(40, ac.type.app + wind.x * u.x + wind.y * u.y);
      const finalTime = final * 3600 / speed;
      const patternTime = (Math.max(0, BASE_NM - p.along) + 1.2) * 3600 / 85;
      // A pilot in an orbit has to regain the downwind tangent before turning
      // base. Reserve the rest of the orbit too, including time for readback.
      const orbit = ac.local!.orbit;
      const remaining = orbit ? ((orbit.track - ac.track) * orbit.side + 360) % 360 : 0;
      const orbitSeconds = orbit ? (remaining < 30 ? 360 : remaining) / 2.6 : 0;
      const needed = orbitSeconds + finalTime + patternTime + (ac.vfr.circuits ? 20 : 60);
      // Bound the delay for circuit traffic even under sustained departure demand.
      const queue = w.aircraft.filter((b) => b.kind === 'dep' && b.expectedRunway === r.id && b.local?.owner === 'TWR' && ['SHORT', 'QUEUED', 'TAXI'].includes(b.local.phase)).length;
      const patient = w.time - (ac.local!.downwindAt ?? w.time) < (queue >= 3 ? 480 : 240);
      const busy = w.aircraft.some((b) => {
        if (b === ac || b.done || b.expectedRunway !== r.id) return false;
        const phase = b.local?.phase ?? '';
        if ((['ENTERING', 'LINED', 'ROLL', 'ROLLOUT'].includes(phase) && !clearOfRunway(r, b)) || (patient && phase === 'SHORT')) return true;
        if (b.vfr) return ['FINAL', 'LANDING'].includes(phase) || !!b.local?.landing;
        // IFR arrivals on the ILS or turned onto base: keep their time to the threshold clear, plus 30 s.
        if (b.kind !== 'arr' || !(b.approach || this.plans.get(b)?.base)) return false;
        const q = runwayFrame(r, b.pos);
        return q.along > -0.5 && ((Math.max(0, q.along) + Math.abs(q.xte)) / Math.max(b.gs, 120)) * 3600 < needed + 30;
      });
      if (ac.local!.landing) return;
      if (busy || w.ops?.traffic.has(ac.id) || w.tower.closed(r.id)) return ac.local!.extended || ac.local!.base ? undefined : 'EXTEND';
      return ac.vfr.circuits ? 'TGO' : 'LAND';
    }
    // HOLD and GA are discretionary, never routine taxi or landing instructions.
    const cmd = localActions(ac).find(([key]) => key !== 'HOLD' && key !== 'GA')?.[0];
    return cmd === 'TAXI' && ['READY', 'ENTRY', 'TAXI'].includes(phase) ? this.holdingPoint(ac) ?? cmd : cmd;
  }

  /** Munich Ground spreads departures over the holding points rather than queueing them all at the standard one. */
  private holdingPoint(ac: Aircraft) {
    const w = this.w, f = ac.local!;
    // shortcut: Munich only; at EDDN it gridlocks the taxiways. Extend once other layouts are checked.
    if (w.airspace.icao !== 'EDDM' || ac.kind !== 'dep' || ac.vfr || requestedEntry(f)) return;
    const r = w.airspace.runways.get(ac.expectedRunway)!;
    const load = (name: string) => w.aircraft.filter((b) => b !== ac && !b.done && b.kind === 'dep' && b.expectedRunway === r.id &&
      b.local?.intersection === name && ['TAXI', 'STOPPED', 'HOLDING', 'QUEUED', 'SHORT'].includes(b.local.phase)).length;
    let best: string | undefined, least = load(f.intersection) - 1;
    if (least < 1) return;
    // Heavies keep the standard runway length to within 100 m; others may take an intersection with enough performance (checked by the plan).
    const full = ac.type.wtc === 'H' || ac.type.wtc === 'J' ? w.tower.performance(ac).available : 0;
    for (const name of connectors(r)) {
      if (name === f.intersection || !runwayAccess(r, name) || w.tower.performance(ac, name).available < full - 100) continue;
      const n = load(name);
      if (n >= least) continue;
      const plan = w.local!.plan(ac, 'TAXI', ['TO', 'POINT', name]);
      if (typeof plan === 'string' || plan.after || plan.intersection !== name) continue;
      best = name;
      least = n;
    }
    return best && 'TAXI TO POINT ' + best;
  }

  private lineupSeconds(ac: Aircraft, immediate = false) {
    const p = this.w.tower.performance(ac);
    // Entry speeds as in the ground movement model.
    return (pathLength(this.w.local!.holdingPoint(ac), p.lineup) * 3600) / (immediate ? 18 : Math.max(p.entrySpeed, 5));
  }

  /** Seconds from a takeoff clearance given now to the start of the roll. */
  private rollSeconds(ac: Aircraft, immediate = false) {
    const f = ac.local!;
    if (f.phase === 'LINED') return RADIO_S;
    if (f.phase !== 'ENTERING') return RADIO_S + this.lineupSeconds(ac, immediate);
    return Math.max(RADIO_S, (pathLength(ac.pos, f.route) * 3600) / Math.max(this.w.tower.performance(ac).entrySpeed, 5));
  }

  /** Spacing counts from the start of the takeoff roll, so a flight that is already lined up gets no extra delay. */
  private release(ac: Aircraft, immediate = false) {
    this.releases.set(ac.expectedRunway, { time: this.w.time + this.rollSeconds(ac, immediate), recat: ac.type.recat, id: ac.id, rolling: true });
  }

  /** AI releases are recorded when sent. Player releases count once read back. */
  recordRelease(ac: Aircraft) {
    if (this.staffed(ac)) this.release(ac);
  }

  releaseAvailable(ac: Aircraft) {
    if (this.w.flow.block(ac) || this.w.tower.closed(ac.expectedRunway) ||
      simultaneousMissed(this.w.aircraft, this.w.airspace, ac.expectedRunway)) return false;
    const r = this.w.airspace.runways.get(ac.expectedRunway)!;
    if (this.w.aircraft.some(b => b.approach?.runway===r.id && b.approach.locEstablished &&
      runwayFrame(r,b.pos).along<RELEASE_CUTOFF_NM)) return false;
    const last = this.releases.get(ac.expectedRunway);
    if (last && this.w.time - last.time < Math.max(90, wakeMinimum(last.recat, ac.type.recat) * 24)) return false;
    return this.clearClimb(ac, true) && !this.w.aircraft.some(b => b !== ac && b.expectedRunway === ac.expectedRunway &&
      (b.local?.phase === 'MISSED' || b.lateral.kind === 'missed' || b.local?.rejected));
  }

  // Check the SID against projected traffic using copies so prediction cannot fly the aircraft.
  private clearClimb(ac: Aircraft, release: boolean, directFix?: string, lined = 0) {
    const w = this.w;
    const traffic = w.aircraft.filter((b) => b !== ac && airborne(b) && b.alt < 17000 && dist(ac.pos, b.pos) < 52);
    if (!traffic.length) return true;
    const dep = structuredClone(ac);
    const others = traffic.map((b) => structuredClone(b));
    const r = w.airspace.runways.get(ac.expectedRunway)!;
    if (release) {
      dep.pos = w.airspace.runways.get(r.opposite)!.thr;
      dep.hdg = dep.track = r.course;
      dep.ias = dep.gs = 155;
      dep.alt = r.elevation + 250;
    }
    if (directFix) {
      dep.lateral = { kind: 'direct', fix: directFix };
      dep.speedLimit = sidSpeedLimit(dep, w);
    } else if (!w.flow.active('initial', ac.id)) dep.clearedAlt = 19000;
    const descentAt = new Map<Aircraft, number>();
    let unrestricted = true;
    let level = true;
    const initial = altFromFL(w.airspace.sidInitialFL, w.qnh);
    for (let t = 0; t < 280; t += 4) {
      // About 76 s from the takeoff clearance to the runway end, less the line-up a lined-up flight has already done.
      const flying = !release || t >= 76 - lined;
      if (flying) updateAircraft(dep, 4, w);
      for (const other of others) {
        if (
          other.kind === 'arr' &&
          other.lateral.kind === 'route' &&
          other.lateral.index > 0 &&
          other.clearedAlt > 8500 &&
          !this.staffed(other)
        ) {
          // Include the time to transmit and read back the descent at the entry fix.
          if (!descentAt.has(other)) descentAt.set(other, t + 12);
          if (t >= descentAt.get(other)!) {
            other.clearedAlt = altFromFL(80, w.qnh);
            other.assignedSpeed = Math.max(220, other.type.minHigh);
          }
        }
        updateAircraft(other, 4, w);
        if (!flying || (other.approach?.gsCaptured && other.alt < r.elevation + 300)) continue;
        // Leave extra room when the other aircraft has yet to receive its descent.
        if (dist(dep.pos, other.pos) > (descentAt.has(other) ? 5 : 3.8)) continue;
        if (Math.abs(dep.alt - other.alt) < 1400) unrestricted = false;
        if (Math.abs(Math.min(dep.alt, initial) - other.alt) < 985) level = false;
        if (!unrestricted && (!release || !level)) return false;
      }
    }
    return true;
  }

  private departure(ac: Aircraft, plan: Plan) {
    if ((ac.clearedFL ?? 0) < 110) {
      if (this.clearClimb(ac, false)) return 'FL' + Math.min(190, ac.rfl ?? 190);
      plan.next = this.w.time + 8;
      return;
    }
    if (dist(ac.pos, { x: 0, y: 0 }) >= 16 && ac.alt > 10000) return 'CTR';
    // Keep the initial SID turn and only request a direct if it saves at least a mile.
    const route = ac.lateral;
    if (route.kind !== 'route' || route.index === 0 || !ac.sid || ac.alt < 8500) return;
    const sid = this.w.airspace.sids.get(ac.sid)!;
    const exit = this.w.airspace.fixes.get(sid.exit)!;
    if (Math.abs(angleDiff(ac.track, bearing(ac.pos, exit))) > 75) return;
    if (sid.legs.slice(route.index, -1).some((leg) => (leg.minAlt ?? 0) > ac.alt)) return;
    let prev = ac.pos;
    let miles = 0;
    for (const fix of route.fixes.slice(route.index)) {
      const next = this.w.airspace.fixes.get(fix)!;
      miles += dist(prev, next);
      prev = next;
    }
    if (miles - dist(ac.pos, exit) < 1) return;
    if (this.clearClimb(ac, false, sid.exit)) return 'D ' + sid.exit;
    plan.next = this.w.time + 15;
  }

  // Cut across the transition to the common downwind. Predict the turn onto
  // downwind too: a direct clearance alone leaves the pilot on the last heading.
  private shortcut(ac: Aircraft, fix: string, speed: number, plan: Plan) {
    const w = this.w;
    const r = w.airspace.runways.get(ac.expectedRunway)!;
    const target = w.airspace.fixes.get(fix)!;
    // Inbound traffic needs space for a near reversal. Traffic already
    // headed outbound only needs a small correction to join the downwind.
    const lead = w.airspace.icao === 'EDDN' ? 2 : runwayFrame(r, ac.pos).along > 0 ? 5 : 2.5;
    const sim = structuredClone(ac);
    const traffic = w.aircraft.filter((b) => b !== ac && airborne(b)).map((b) => structuredClone(b));
    sim.lateral = { kind: 'direct', fix };
    sim.clearedAlt = altFromFL(80, w.qnh);
    sim.assignedSpeed = speed;
    for (let t = 4; t <= 600; t += 4) {
      // Allow about 0.6 NM of travel during the heading readback.
      if (sim.lateral.kind === 'direct' && dist(sim.pos, target) < lead - 0.6) {
        sim.lateral = { kind: 'heading', heading: headingForTrack(r.course + 180, trueAirspeed(sim.ias, sim.alt), w.wind.vector(sim.alt)) };
      }
      updateAircraft(sim, 4, w);
      for (const other of traffic) {
        updateAircraft(other, 4, w);
        if (dist(sim.pos, other.pos) < 5 && Math.abs(sim.alt - other.alt) < 1400) return;
      }
      if (sim.lateral.kind !== 'heading' || Math.abs(angleDiff(sim.track, r.course + 180)) > 5) continue;
      const { along, xte } = runwayFrame(r, sim.pos);
      if (Math.abs(xte) > this.downwindWidth(r.id) - 0.3 || Math.abs(xte) < 3.5) return;
      // Compare both routes at the same point on the downwind.
      const abeam = w.airspace.icao === 'EDDN' ? runwayFrame(r, target).along : 0;
      const eta = w.time + t + ((abeam - along) * 3600) / sim.gs;
      if (!this.mergeOpen(ac, eta)) return;
      plan.downwind = { fix, lead };
      this.mergeTimes.set(ac, eta);
      return 'D ' + fix + ' FL80 S' + speed;
    }
  }

  private departureGapNm(runway: string) {
    let waiting = 0;
    for (const ac of this.w.aircraft) {
      if (ac.done || ac.kind !== 'dep' || ac.expectedRunway !== runway || !ac.local) continue;
      const { phase, owner, pending, takeoff } = ac.local;
      if (isTakeoff(pending)) continue;
      if (
        ['HOLDING', 'QUEUED', 'SHORT', 'LINED'].includes(phase) ||
        (phase === 'ENTERING' && !takeoff) ||
        (phase === 'TAXI' && owner === 'TWR')
      ) {
        waiting++;
      }
    }
    if (this.w.lvp || this.w.flow.active('gap', runway) || this.w.tower.tickets.get('spacing' + runway)?.state === 'approved') return 18;
    if (!waiting) return 0;
    // At roughly 180 kt allow 2 minutes for rollout, vacation and radio
    // calls, then up to two extra minutes for a second release.
    return RELEASE_CUTOFF_NM + 6 + Math.min(waiting - 1, 2) * 3;
  }

  /** Lateral offset that still counts as downwind: 7 NM, or wider where the published downwind lies further out (EDDN ~7.5 NM). */
  private downwindWidth(runway: string) {
    const as = this.w.airspace;
    const r = as.runways.get(runway)!;
    let width = 7;
    for (const t of as.transitions.values())
      if (t.runway === runway) width = Math.max(width, Math.abs(runwayFrame(r, as.fixes.get(t.fixes.at(-5)!)!).xte) + 1.5);
    return width;
  }

  private approach(ac: Aircraft, plan: Plan) {
    const w = this.w;
    const r = w.airspace.runways.get(ac.expectedRunway)!;
    const { along, xte } = runwayFrame(r, ac.pos);
    const heading = (track: number) => {
      const h = headingForTrack(track, trueAirspeed(ac.ias, ac.alt), w.wind.vector(ac.alt));
      return 'H' + String(Math.round(trueToMag(w.airspace, h)) || 360).padStart(3, '0');
    };
    if (ac.approach?.locCaptured) {
      plan.base = undefined;
      if (ac.approach.locEstablished && along <= 9) return 'TWR';
      return;
    }
    if (ac.lateral.kind === 'missed') return;
    if (ac.lateral.kind === 'hold' || (ac.lateral.kind === 'direct' && ac.lateral.thenHold)) {
      // Rejoin the appropriate downwind after the initial missed approach climb.
      if (ac.alt < 4500) return;
      if ((r.missed.turnDme || ac.lateral.kind === 'direct' && ac.lateral.missedRunway) &&
          ac.lateral.kind === 'direct' && ac.lateral.turn) return;
      plan.base = undefined;
      const tr = w.airspace.transitions.get(ac.star!) ?? [...w.airspace.transitions.values()].find((t) => t.runway === r.id)!;
      const fix = tr.fixes[this.mergeIndex(tr.fixes)];
      // A missed approach has lost its original slot. Fly a copy through the
      // turn to the merge point before reserving a new gap or leaving the hold.
      const inbound = structuredClone(ac);
      inbound.lateral = { kind: 'direct', fix };
      inbound.assignedSpeed = 210;
      inbound.clearedAlt = 5000;
      const target = w.airspace.fixes.get(fix)!;
      let seconds = 0;
      while (dist(inbound.pos, target) > 2 && seconds < 900) {
        updateAircraft(inbound, 2, w);
        seconds += 2;
      }
      const eta = w.time + seconds + 2 * 3600 / Math.max(inbound.gs, 100);
      if (seconds >= 900) return;
      // Protect the prospective slot from new shortcuts while an existing
      // arrival completes its turn. Recalculate on every pass of the hold.
      this.mergeTimes.set(ac, eta);
      if (!this.mergeOpen(ac, eta)) return;
      plan.downwind = { fix, lead: 2 };
      return 'D ' + fix + ' A50 S210';
    }
    // A pilot who asked for a repeat is still on the transition. Recheck
    // the slot from the current position before transmitting another direct.
    if (plan.downwind && ac.lateral.kind === 'route') {
      plan.downwind = undefined;
      plan.shortcutChecked = false;
      this.mergeTimes.delete(ac);
    }
    if (plan.downwind) {
      const { fix, lead } = plan.downwind;
      if (ac.lateral.kind === 'direct' && dist(ac.pos, w.airspace.fixes.get(fix)!) > lead) return;
      if (ac.assignedHeadingMag === null) return heading(r.course + 180);
      plan.downwind = undefined;
    }
    const outbound = Math.abs(angleDiff(ac.track, r.course + 180)) < 35;
    const downwind = Math.abs(xte) < this.downwindWidth(r.id) && outbound;
    // A published transition can itself turn onto base at the end of its downwind (EDDN DN430/DN439).
    const onBase = !downwind && ac.alt < 5300 && along > 6 && Math.abs(angleDiff(ac.track, r.course - Math.sign(xte) * 90)) < 35;
    if (!plan.base && !ac.approach && onBase) plan.base = w.time;
    if (!plan.base && !ac.approach) {
      if (!downwind) {
        if (ac.lateral.kind === 'route' && ac.lateral.index > 0 && (ac.clearedAlt > 8500 || ac.clearedFL === 80)) {
          const speed = Math.max(220, ac.type.minHigh);
          const merge = this.mergeIndex(ac.lateral.fixes);
          const fix = ac.lateral.fixes[merge];
          if (fix && ac.lateral.index < merge && !plan.shortcutChecked) {
            plan.shortcutChecked = true;
            const cmd = this.shortcut(ac, fix, speed, plan);
            if (cmd) return cmd;
          }
          if (ac.clearedFL !== 80) return 'FL80 S' + speed;
        }
        return;
      }
      if (ac.clearedAlt > 5300) {
        if (along < 2) return;
        return 'A50 S210';
      }
      if (along < 6) return;
      const speed = Math.max(180, ac.type.minLow);
      // Stagger the two base turns vertically until established on parallel localizers.
      const north = sector(r) === 'N';
      // Never above the FAF altitude, or the glideslope is intercepted from above (EDDN 4200/4000 ft).
      const intercept = Math.min(north ? 5000 : 4000, r.faf.alt);
      if (ac.clearedAlt > intercept + 200) return 'A' + intercept / 100 + ' S' + speed;
      if (north && ac.assignedSpeed !== speed) return 'S' + speed;
      if (along < (north ? 14 : w.arrivalRunways.length > 1 ? 17 : 16)) return;
      // Extend the downwind until preceding traffic has opened a usable final gap.
      // Limit extra vectoring for departures to 20 NM. Keep the remaining
      // downwind available for arrival separation and wake spacing.
      const departureGap = !ac.emergency && along < 20 ? this.departureGapNm(r.id) : 0;
      const closed = w.tower.closed(r.id) - w.time;
      if (closed > along * 15 && along < 23) return;
      const blocked = w.aircraft.some((b) => {
        if (b === ac || b.done || b.expectedRunway !== r.id || b.kind !== 'arr') return false;
        const base = this.plans.get(b)?.base;
        if (departureGap && (base || b.approach)) {
          // The follower still has to fly across base. Compare remaining
          // track miles so we don't add that entire leg to the requested gap.
          const leader = runwayFrame(r, b.pos);
          const spacing = along + Math.abs(xte) - leader.along - Math.abs(leader.xte);
          if (spacing < departureGap) return true;
        }
        const gap = Math.max(5, wakeMinimum(b.type.recat, ac.type.recat) + 1);
        return (base && w.time - base < gap * 21) || (b.approach && runwayFrame(r, b.pos).along > along - gap);
      });
      if (blocked && along < 23) return;
      plan.base = w.time;
    }
    const sign = Math.sign(xte);
    if (!ac.approach && Math.abs(xte) > 3.4) {
      const cmd = heading(r.course - sign * 90);
      if (ac.assignedHeadingMag === null || Math.abs(angleDiff(ac.assignedHeadingMag, Number(cmd.slice(1)))) > 6) return cmd;
      return;
    }
    if (!ac.approach) return heading(r.course - sign * 30) + ' ILS' + r.id;
    // A delayed readback may take the aircraft across the beam before it arms.
    if (Math.abs(xte) > 0.25 && angleDiff(r.course, ac.track) * xte > 0 && along > 6) {
      const correction = heading(r.course - sign * 25);
      if (ac.assignedHeadingMag !== Number(correction.slice(1))) return correction;
    }
  }
}
