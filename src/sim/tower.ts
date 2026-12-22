import { simultaneousMissed } from './parallel';
import { runwayFrame } from './airspace';
import { airborne } from './aerodrome';
import { dirVec, dist, type Vec } from './geo';
import { lowVisibility } from './metar';
import { callsignPhrase } from './pilot';
import { join, spellChars } from './phraseology';
import { Rng } from './rng';
import { connectors, laterExits, layout, runwayAccess, apronEntries } from './surface';
import type { Aircraft } from './types';
import type { World } from './world';
import type { EmergencyRate } from './operations';

export function pathLength(start: Vec, path: Vec[]) {
  let total = 0;
  for (const p of path) {
    total += dist(start, p);
    start = p;
  }
  return total;
}

type Ticket = {
  kind: 'spacing' | 'release';
  runway: string;
  flight?: string;
  state: 'requested' | 'approved' | 'unable';
  reply: number;
  expires: number;
};

export class TowerOps {
  revision = 0;
  private pairedMissed = false;
  readonly tickets = new Map<string, Ticket>();
  private rng: Rng;
  private disruptions: Rng;
  private rate: number;
  private offered = new WeakSet<Aircraft>();

  constructor(private w: World, seed: number, rate: EmergencyRate) {
    this.rng = new Rng(seed ^ 0x3e27);
    this.disruptions = new Rng(seed ^ 0x60b1);
    this.rate = !w.ops || w.ops.realism === 'beginner' || rate === 'off' ? 0 :
      rate === 'training' ? 0.22 : rate === 'regular' || (rate === 'auto' && w.ops.realism === 'expert') ? 0.012 : 0.003;
  }

  private runway(ac: Aircraft) { return this.w.airspace.runways.get(ac.expectedRunway)!; }

  closed(id: string) {
    const map = this.w.ops?.inspections;
    if (!map?.size) return 0;
    return Math.max(map.get(id) ?? 0, map.get(this.w.airspace.runways.get(id)!.opposite) ?? 0);
  }

  /** Simplified game performance, using the same speed and acceleration as the ground movement model. */
  performance(ac: Aircraft, intersection = ac.local!.intersection) {
    const r = this.runway(ac);
    const map = layout(r, ac.type);
    const access = runwayAccess(r, intersection);
    const lineup = access?.lineup ?? map.lineup;
    const threshold = this.w.airspace.runways.get(r.opposite)!.thr;
    const remaining = dist(r.thr, threshold) + runwayFrame(r, lineup.at(-1)!).along;
    const heavy = ac.type.wtc === 'H' || ac.type.wtc === 'J';
    const wind = this.w.wind.vector(r.elevation);
    const u = dirVec(r.course);
    const tail = Math.max(-18, Math.min(12, wind.x * u.x + wind.y * u.y));
    const wet = this.w.metar?.weather.some(code => /RA|SN|DZ/.test(code));
    const slow = this.w.metar && lowVisibility(this.w.metar);
    const crew = ac.crew?.delay ?? 2;
    const speed = ac.vfr ? ac.type.app : ac.type.wtc === 'L' ? 125 : 155;
    const rotation = this.w.living ? Math.round(speed + tail * 0.6) : ac.vfr ? speed : 155;
    const acceleration = this.w.living ? (heavy ? 3.55 : 4.25) - (crew - 2) * 0.18 - (wet ? 0.18 : 0) : 4;
    const required = Math.ceil((rotation ** 2 / (2 * (acceleration - (this.w.living ? 0.25 : 0))) + rotation) * 1852 / 3600 + (wet ? 150 : 90));
    const available = Math.floor(remaining * 1852);
    const entrySpeed = this.w.living ? (slow ? 9 : 14) - crew - (heavy ? 1 : 0) : 12;
    const exitSpeed = this.w.living ? Math.round((wet || slow ? 26 : 35) - crew * 2 - (heavy ? 3 : 0)) : 30;
    return { lineup, rotation, acceleration, entrySpeed, exitSpeed, required, available };
  }

  /** The requested intersection must be ahead of the normal entry and reachable from the current taxi clearance. */
  offer(ac: Aircraft, upstream = false) {
    const w = this.w, f = ac.local!;
    if (!w.ops || ac.vfr || ac.kind !== 'dep' || this.offered.has(ac) || this.closed(ac.expectedRunway)) return;
    if (!upstream && (f.owner !== 'GRD' || !ac.onFrequency || f.pending || f.readyAt !== undefined ||
        !(f.phase === 'READY' || f.phase === 'ENTRY' || (f.phase === 'TAXI' && f.remaining)))) return;
    if (!w.staffed(ac) && w.controllers?.position !== 'TWR') return;
    this.offered.add(ac);
    if (this.rng.next() > (this.rate > 0.1 ? 1 : 0.36)) return;
    const r = this.runway(ac);
    const normal = this.performance(ac);
    for (const name of connectors(r)) {
      if (!runwayAccess(r, name)) continue;
      const p = this.performance(ac, name);
      if (p.available >= normal.available - 100 || p.available < p.required) continue;
      if (!upstream) {
        const plan = w.local!.plan(ac, 'TAXI', ['TO', 'POINT', name]);
        if (typeof plan === 'string' || plan.after || plan.intersection !== name) continue;
      }
      f.offer = { name, expires: w.time + 45 };
      if (upstream) f.phase = 'QUEUED';
      if (upstream || !w.staffed(ac)) w.sys('Ground · ' + ac.callsign + ' requests intersection ' + name);
      else {
        const text = 'request departure from intersection ';
        w.queuePilot(ac, join([callsignPhrase(ac), { text: text + name, spoken: text + spellChars(name) }]));
      }
      return;
    }
  }

  answer(ac: Aircraft, accept: boolean) {
    const f = ac.local, offer = f?.offer;
    if (!f || !offer || ac.done) return;
    const p = this.performance(ac, offer.name);
    const upstream = f.phase === 'QUEUED';
    const ok = accept && !f.pending && !this.closed(ac.expectedRunway) && p.available >= p.required && offer.expires > this.w.time &&
      (upstream || typeof this.w.local!.plan(ac, 'TAXI', ['TO', 'POINT', offer.name]) !== 'string');
    if (ok) {
      f.intersection = offer.name;
      f.approvedEntry = offer.name;
      // In isolated Tower practice the flight is still upstream and has not appeared at a holding point.
      if (upstream) ac.pos = runwayAccess(this.runway(ac), offer.name)!.hold;
    }
    this.revision++;
    f.offer = undefined;
    this.w.sys(ac.callsign + ' · intersection ' + offer.name + (ok ? ' approved' : ' declined · retain ' + f.intersection));
  }

  request(kind: Ticket['kind'], id: string, ac?: Aircraft) {
    const w = this.w;
    if (kind === 'spacing') ac = undefined;
    if (!w.controllers?.position.split('/').includes('TWR') || this.closed(id) || !w.departureRunways.includes(id)) return;
    if (kind === 'release' && (!ac || ac.expectedRunway !== id || !this.eligible(ac))) return;
    const key = kind + id;
    if (this.tickets.has(key)) return;
    this.revision++;
    this.tickets.set(key, { kind, runway: id, flight: ac?.id, state: 'requested', reply: w.time + 5, expires: w.time + 30 });
    w.sys('Tower → ' + (kind === 'spacing' ? 'Approach · request 18 NM spacing' : 'Departure · request release ' + ac!.callsign) + ' RWY ' + id);
  }

  eligible(ac: Aircraft) {
    return !ac.done && !ac.vfr && ac.kind === 'dep' && ac.local?.owner === 'TWR' &&
      ['SHORT','ENTERING','LINED','TAXI'].includes(ac.local.phase) && !ac.local.takeoff && ac.onFrequency && !ac.local.pending && ac.local.readyAt === undefined;
  }

  cancel(key: string, reason = 'cancelled') {
    const ticket = this.tickets.get(key);
    if (!ticket) return;
    this.revision++;
    this.tickets.delete(key);
    this.w.sys('RWY ' + ticket.runway + ' · ' + ticket.kind + ' ' + reason);
  }

  reset(id: string, reason: string) {
    for (const key of ['release','spacing']) this.cancel(key + id, reason);
  }

  tick() {
    const w = this.w;
    for (const ac of w.aircraft) {
      const f = ac.local;
      if (!f || ac.done || ac.kind !== 'dep') continue;
      if (f.offer && (f.offer.expires <= w.time || this.closed(ac.expectedRunway))) this.answer(ac, false);
      else this.offer(ac);
    }
    const paired = simultaneousMissed(w.aircraft, w.airspace, w.departureRunways[0]);
    if (paired !== this.pairedMissed) {
      this.pairedMissed = paired;
      this.revision++;
      w.sys(paired ? 'Tower → Approach / Departure · simultaneous missed approaches · both departure streams held'
        : 'Tower → Departure · parallel missed approach hold lifted · normal release checks apply');
    }
    for (const [key, t] of this.tickets) {
      const ac = w.get(t.flight);
      if (this.closed(t.runway)) this.cancel(key, 'cancelled · runway closed');
      else if (paired && t.kind === 'release') this.cancel(key, 'cancelled · simultaneous missed approaches');
      else if (t.expires <= w.time) this.cancel(key, 'expired');
      else if (t.flight && (!ac || ac.expectedRunway !== t.runway || ac.done || ac.local?.owner !== 'TWR')) this.cancel(key);
      else if (ac?.local?.phase === 'ROLL' || ac?.local?.takeoff) this.cancel(key, 'used');
      else if (t.state === 'requested' && w.time >= t.reply) {
        const approved = ac ? this.eligible(ac) && w.controllers!.releaseAvailable(ac) :
          !w.aircraft.some(b => b.emergency && b.expectedRunway === t.runway);
        t.state = approved ? 'approved' : 'unable';
        t.expires = w.time + (approved ? ac ? 90 : 300 : 20);
        w.sys((ac ? 'Departure · ' + ac.callsign : 'Approach · increased spacing') + ' ' + t.state + ' RWY ' + t.runway);
      }
    }
  }

  reject(ac: Aircraft) {
    if (!this.rate || ac.vfr || this.disruptions.next() >= this.rate) return false;
    const w = this.w, f = ac.local!;
    f.rejected = true;
    f.nextContact = undefined;
    const until = w.time + 150;
    w.ops!.inspections.set(ac.expectedRunway, Math.max(until, this.closed(ac.expectedRunway)));
    this.reset(ac.expectedRunway, 'cancelled · rejected takeoff');
    const text = 'stopping, rejecting takeoff';
    w.queuePilot(ac, join([callsignPhrase(ac), { text, spoken: text }]));
    w.sys(ac.callsign + ' rejected takeoff · recovery and runway inspection', ac);
    w.schedule(110, () => {
      if (!ac.done && ac.local === f) {
        ac.done = 'left';
        w.sys(ac.callsign + ' removed from runway · inspection continues');
      }
    });
    return true;
  }

  /** Use a later connector only if it leads back to the assigned stand. */
  checkExit(ac: Aircraft) {
    const w = this.w, f = ac.local!, r = this.runway(ac);
    const original = layout(r, ac.type, f.alternateExit);
    const blocked = (pos: Vec) => w.aircraft.some(b => b !== ac && b.local && !b.done &&
      b.local.phase !== 'QUEUED' && !airborne(b) && dist(b.pos, pos) < 0.045);
    const occupied = blocked(original.exit);
    if (f.blockedExit && !occupied) {
      f.blockedExit = false;
      w.sys(ac.callsign + ' · exit clear, resuming vacation', ac);
      return;
    }
    if (!occupied && (f.alternateExit || !this.rate || ac.vfr || this.disruptions.next() >= Math.min(0.5, this.rate * 6))) return;
    const candidate = laterExits(r, original.rollout[0]).find(c => !blocked(c.exit) &&
      (!f.stand || layout(r, ac.type, c.name).stands.some(s => s.name === f.stand)));
    const next = candidate && layout(r, ac.type, candidate.name);
    if (!next) {
      if (occupied && !f.blockedExit) {
        f.blockedExit = true;
        this.reset(r.id, 'cancelled · exit blocked');
        // A departure holding at the final exit cannot enter an occupied runway to free the exit.
        // Leave time for it to clear normally before dispatching runway recovery.
        const blockedAt = f.blockedAt = w.time;
        w.schedule(120, () => {
          if (ac.done || ac.local !== f || !f.blockedExit || f.blockedAt !== blockedAt) return;
          ac.done = 'left';
          w.sys(ac.callsign + ' · runway crew towed aircraft clear of blocked exit');
        });
        const text = 'unable to vacate, exit blocked';
        w.queuePilot(ac, join([callsignPhrase(ac), { text, spoken: text }]));
      }
      return;
    }
    f.exitChecked = false;
    f.blockedExit = false;
    f.alternateExit = f.intersection = next.exitName;
    f.route = [...next.rollout];
    const stand = next.stands.find(s => s.name === f.stand);
    if (stand) f.entry = stand.arrival.map(p => apronEntries.get(p)).find(Boolean);
    const text = 'unable ' + original.exitName + ', vacating via ' + f.intersection;
    w.queuePilot(ac, join([callsignPhrase(ac), { text, spoken: 'unable ' + spellChars(original.exitName) + ', vacating via ' + spellChars(f.intersection) }]));
    w.sys(ac.callsign + (occupied ? ' · exit blocked' : ' · missed exit') + ' · now vacating via ' + f.intersection, ac);
  }
}
