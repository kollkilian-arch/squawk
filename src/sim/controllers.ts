import { airborne, localActions, sector, unitOf } from './aerodrome';
import { altFromFL, runwayFrame, trueToMag } from './airspace';
import { headingForTrack, trueAirspeed, updateAircraft } from './aircraft';
import { angleDiff, dist } from './geo';
import { wakeMinimum } from './separation';
import type { Aircraft, Recat } from './types';
import type { World } from './world';

export const positions = ['DEL', 'APR', 'GRD', 'TWR', 'APP', 'DEP', 'APP/DEP', 'APR/GRD/TWR'] as const;
export type Position = (typeof positions)[number];

interface Plan {
  next: number;
  base?: number;
  rejoin?: boolean;
}

/** Decisions go through the ordinary clearance, reservation and readback machinery. */
export class Controllers {
  private plans = new WeakMap<Aircraft, Plan>();
  private mergeTimes = new WeakMap<Aircraft, number>();
  private releases = new Map<string, { time: number; recat: Recat }>();
  constructor(
    private w: World,
    readonly position: Position,
  ) {}

  staffed(ac: Aircraft) {
    return this.position.split('/').includes(unitOf(ac));
  }

  // Meter Center releases by estimated arrival at the shared downwind.
  // Long transitions from the far side of the airport can merge with shorter ones.
  canAccept(ac: Aircraft) {
    const departures = this.w.aircraft
      .filter((b) => b.kind === 'dep' && airborne(b) && b.alt < 17000 && dist(ac.pos, b.pos) < 45)
      .map((b) => structuredClone(b));
    if (departures.length) {
      const incoming = structuredClone(ac);
      for (let t = 0; t < 200; t += 4) {
        updateAircraft(incoming, 4, this.w);
        for (const dep of departures) {
          updateAircraft(dep, 4, this.w);
          if (dist(incoming.pos, dep.pos) < 4 && Math.abs(incoming.alt - dep.alt) < 1300) return false;
        }
      }
    }
    const eta = (a: Aircraft) => {
      const known = this.mergeTimes.get(a);
      if (known !== undefined) return known;
      const sim = structuredClone(a);
      let elapsed = 0;
      // Fly the actual transition to the common downwind fix, including wind,
      // turn anticipation and the clearance-limit speed reduction.
      while (sim.lateral.kind === 'route' && sim.lateral.index < sim.lateral.fixes.length - 4 && elapsed < 1500) {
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
    };
    const arrival = eta(ac);
    return !this.w.aircraft.some(
      (b) =>
        b.kind === 'arr' &&
        !b.local &&
        b.star &&
        b.expectedRunway === ac.expectedRunway &&
        (Math.abs(eta(b) - arrival) < 170 || (b.star === ac.star && this.w.time - b.spawnTime < 160)),
    );
  }

  tick(canSpeak: (ac: Aircraft) => boolean, issue: (ac: Aircraft, cmd: string) => boolean) {
    const w = this.w;
    // Prioritise time-critical intercepts over routine descent and speed instructions.
    const priority = (a: Aircraft) => (this.plans.get(a)?.base || a.approach?.locEstablished ? 0 : 1);
    for (const ac of [...w.aircraft].sort((a, b) => priority(a) - priority(b))) {
      if (this.staffed(ac) || !ac.onFrequency || ac.control === 'transferred' || ac.local?.pending) continue;
      let plan = this.plans.get(ac);
      if (!plan) this.plans.set(ac, (plan = { next: 0 }));
      if (w.time < plan.next || w.time - ac.lastContactCall < 3 || !canSpeak(ac)) continue;
      ac.control = 'assumed';
      const cmd = ac.local ? this.surface(ac) : ac.kind === 'dep' ? this.departure(ac) : this.approach(ac, plan);
      if (!cmd) continue;
      if (!issue(ac, cmd)) {
        plan.next = w.time + 3;
        continue;
      }
      plan.next = w.time + (ac.local ? 4 : 14);
      if (cmd === 'TO') this.releases.set(ac.expectedRunway, { time: w.time, recat: ac.type.recat });
    }
  }

  private surface(ac: Aircraft) {
    const w = this.w;
    const phase = ac.local!.phase;
    if (phase === 'STAND' && !w.local!.canPush(ac)) return;
    // Tower waits until the departure has stopped at the holding point before it applies release spacing.
    if (phase === 'TAXI' && ac.local!.owner === 'TWR') return;
    if (phase === 'AIRBORNE' && ac.alt < w.airspace.elevation + 700) return;
    if (phase === 'MISSED' && ac.alt < w.airspace.elevation + 600) return;
    if (phase === 'SHORT' || phase === 'LINED') {
      const r = w.airspace.runways.get(ac.expectedRunway)!;
      const last = this.releases.get(r.id);
      if ([...this.releases.values()].some((release) => w.time - release.time < 75)) return;
      if (last && w.time - last.time < Math.max(90, wakeMinimum(last.recat, ac.type.recat) * 24)) return;
      // Leave room for line-up and the roll before a landing aircraft reaches the threshold.
      if (w.aircraft.some((b) => b.approach?.runway === r.id && b.approach.locEstablished && runwayFrame(r, b.pos).along < 6)) return;
      if (!this.clearClimb(ac, true)) {
        this.plans.get(ac)!.next = w.time + 10;
        return;
      }
      return 'TO';
    }
    if (phase === 'FINAL') {
      const r = w.airspace.runways.get(ac.expectedRunway)!;
      const d = runwayFrame(r, ac.pos).along;
      if (d > 5) return;
      if (
        d < 1.6 &&
        w.aircraft.some(
          (b) =>
            b !== ac && b.expectedRunway === r.id && b.local && ['ROLL', 'ENTERING', 'LINED', 'ROLLOUT', 'LANDING'].includes(b.local.phase),
        )
      )
        return 'GA';
      return 'LAND';
    }
    // HOLD and GA are discretionary, never routine taxi or landing instructions.
    return localActions(ac).find(([key]) => key !== 'HOLD' && key !== 'GA')?.[0];
  }

  // Check the SID against projected low-level traffic before release and again
  // before climbing through the arrivals. Use copies so prediction cannot fly the aircraft.
  private clearClimb(ac: Aircraft, release: boolean) {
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
    dep.clearedAlt = 19000;
    let unrestricted = true;
    let level = true;
    const initial = altFromFL(70, w.qnh);
    for (let t = 0; t < 280; t += 4) {
      const flying = !release || t >= 76;
      if (flying) updateAircraft(dep, 4, w);
      for (const other of others) {
        if (
          other.kind === 'arr' &&
          other.lateral.kind === 'route' &&
          other.lateral.index > 0 &&
          other.clearedAlt > 8500 &&
          !this.staffed(other)
        ) {
          other.clearedAlt = altFromFL(80, w.qnh);
          other.assignedSpeed = Math.max(220, other.type.minHigh);
        }
        updateAircraft(other, 4, w);
        if (!flying || (other.approach?.gsCaptured && other.alt < r.elevation + 300)) continue;
        if (dist(dep.pos, other.pos) > 3.8) continue;
        if (Math.abs(dep.alt - other.alt) < 1400) unrestricted = false;
        if (Math.abs(Math.min(dep.alt, initial) - other.alt) < 985) level = false;
        if (!unrestricted && (!release || !level)) return false;
      }
    }
    return true;
  }

  private departure(ac: Aircraft) {
    if ((ac.clearedFL ?? 0) < 110) {
      if (this.clearClimb(ac, false)) return 'FL' + Math.min(190, ac.rfl ?? 190);
      this.plans.get(ac)!.next = this.w.time + 8;
      return;
    }
    if (dist(ac.pos, { x: 0, y: 0 }) >= 16 && ac.alt > 10000) return 'CTR';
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
      plan.rejoin = true;
      plan.base = undefined;
      const tr = w.airspace.transitions.get(ac.star!) ?? [...w.airspace.transitions.values()].find((t) => t.runway === r.id)!;
      const fix = tr.fixes.at(-5)!;
      return 'D ' + fix + ' A50 S210';
    }
    if (plan.rejoin && ac.lateral.kind === 'direct') {
      if (dist(ac.pos, w.airspace.fixes.get(ac.lateral.fix)!) > 2) return;
      return heading(r.course + 180);
    }
    const outbound = Math.abs(angleDiff(ac.track, r.course + 180)) < 35;
    const downwind = Math.abs(xte) < 7 && outbound;
    if (!plan.base && !ac.approach) {
      if (!downwind) {
        if (ac.lateral.kind === 'route' && ac.lateral.index > 0 && ac.clearedAlt > 8500) return 'FL80 S' + Math.max(220, ac.type.minHigh);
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
      if (!north && ac.clearedAlt > 4200) return 'A40 S' + speed;
      if (north && ac.assignedSpeed !== speed) return 'S' + speed;
      if (along < (north ? 16 : 19)) return;
      // Extend the downwind until preceding traffic has opened a usable final gap.
      const blocked = w.aircraft.some((b) => {
        if (b === ac || b.expectedRunway !== r.id || b.kind !== 'arr') return false;
        const base = this.plans.get(b)?.base;
        const gap = Math.max(5, wakeMinimum(b.type.recat, ac.type.recat) + 1);
        return (base && w.time - base < gap * 21) || (b.approach && runwayFrame(r, b.pos).along > along - gap);
      });
      if (blocked && along < 23) return;
      plan.base = w.time;
    }
    const sign = Math.sign(xte);
    if (!ac.approach && Math.abs(xte) > 3.4) {
      const cmd = heading(r.course - sign * 90);
      if (ac.lateral.kind !== 'heading' || Math.abs(angleDiff(ac.assignedHeadingMag ?? 0, Number(cmd.slice(1)))) > 6) return cmd;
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
