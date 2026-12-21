import { runwayFrame } from './airspace';
import { callsignPhrase } from './pilot';
import { join } from './phraseology';
import { visualConflict } from './separation';
import { Rng } from './rng';
import type { Aircraft } from './types';
import type { World } from './world';

export type Realism = 'beginner' | 'standard' | 'expert';
export type EmergencyRate = 'auto' | 'off' | 'rare' | 'regular' | 'training';
const intervals = { off: Infinity, rare: 5400, regular: 1800, training: 300 };
const events = [
  { severity: 'PAN PAN', reason: 'medical emergency' },
  { severity: 'MAYDAY', reason: 'fuel' },
  { severity: 'PAN PAN', reason: 'bird strike' },
  { severity: 'MAYDAY', reason: 'hydraulic failure' },
  { severity: 'MAYDAY', reason: 'one engine inoperative' },
] as const;

export function fullTowerClearance(cmd: string) {
  return ['TO', 'ITO', 'IMMEDIATE', 'LUAW', 'LAND', 'TGO', 'JOIN', 'CROSS'].includes(cmd);
}

export function assistance(ac: Aircraft): [string, string][] {
  const e = ac.emergency;
  if (!e || !ac.onFrequency || ac.control === 'transferred') return [];
  const options: [string, string][] = [];
  if (!e.priority) options.push(['PRIORITY', 'Roger, you have priority']);
  if (!e.services) options.push(['SERVICES', 'Emergency services standing by']);
  return options;
}

/** Separate random streams keep event timing independent of radio traffic and aircraft generation. */
export class Operations {
  readonly crews: Rng;
  private incidents: Rng;
  private ground: Rng;
  private interval: number;
  private due: number;
  readonly traffic = new Map<string, string>();
  readonly inspections = new Map<string, number>();

  constructor(seed: number, readonly realism: Realism, rate: EmergencyRate) {
    this.ground = new Rng(seed ^ 0x61ad);
    this.crews = new Rng(seed ^ 0x37ed);
    this.incidents = new Rng(seed ^ 0x73ad);
    this.interval = realism === 'beginner' ? Infinity :
      intervals[rate === 'auto' ? (realism === 'expert' ? 'regular' : 'rare') : rate];
    this.due = this.interval * this.incidents.range(0.55, 1.45);
  }

  /** Simulated seconds. Draw once per departure, independently of the radio and incident streams. */
  departureTiming(ac: Aircraft) {
    const rng = this.ground;
    const heavy = ac.type.wtc === 'H' || ac.type.wtc === 'J';
    const light = ac.type.wtc === 'L';
    return {
      preparation: heavy ? rng.int(75, 165) : light ? rng.int(25, 65) : rng.int(45, 115),
      tug: rng.int(5, 15),
      startup: heavy ? rng.int(100, 160) : light ? rng.int(35, 65) : rng.int(70, 115),
      disconnect: rng.int(12, 27),
      taxi: rng.int(3, 9),
    };
  }

  updateTraffic(aircraft: Aircraft[]) {
    this.traffic.clear();
    for (let i = 0; i < aircraft.length; i++) {
      const a = aircraft[i];
      for (let j = i + 1; j < aircraft.length; j++) {
        const b = aircraft[j];
        if (!visualConflict(a, b)) continue;
        this.traffic.set(a.id, b.callsign);
        this.traffic.set(b.id, a.callsign);
      }
    }
  }

  tick(w: World) {
    for (const [id, until] of this.inspections) {
      if (until <= w.time) {
        this.inspections.delete(id);
        w.sys('Inspection complete · runway ' + id + ' open');
      }
    }
    if (w.time < this.due || w.aircraft.some(a => a.emergency)) return;
    const eligible = w.aircraft.filter(a => {
      if (a.done || a.vfr || a.kind !== 'arr' || !w.staffed(a) || !a.onFrequency || a.control === 'transferred') return false;
      if (a.local && !['FINAL', 'LANDING'].includes(a.local.phase)) return false;
      const r = w.airspace.runways.get(a.expectedRunway)!;
      return a.alt > r.elevation + 1000 && (!a.approach || runwayFrame(r, a.pos).along > 3);
    });
    if (!eligible.length) return;
    const ac = this.incidents.pick(eligible);
    const event = this.incidents.pick(events);
    ac.emergency = { ...event };
    if (event.severity === 'MAYDAY') ac.squawk = '7700';
    const text = event.reason + ', request priority landing and emergency services';
    w.queuePilot(ac, join([{ text: event.severity, spoken: event.severity }, callsignPhrase(ac), { text, spoken: text }]));
    this.due = w.time + this.interval * this.incidents.range(0.55, 1.45);
  }

  respond(w: World, ac: Aircraft, cmd: string) {
    const action = assistance(ac).find(([key]) => key === cmd);
    if (!action || !w.staffed(ac)) return { ok: false, error: 'No outstanding emergency request on this frequency' };
    if (cmd === 'SERVICES') ac.emergency!.services = true;
    else ac.emergency!.priority = true;
    w.assume(ac.id);
    const text = action[1];
    w.localTransmission(ac, { text, spoken: text }, () => {}, { text: 'roger', spoken: 'roger' });
    return { ok: true, acId: ac.id };
  }

  landed(w: World, ac: Aircraft) {
    const e = ac.emergency;
    if (!e) return;
    const id = ac.expectedRunway;
    if (e.reason === 'hydraulic failure' || e.reason === 'bird strike') {
      const seconds = e.services ? 120 : 240;
      this.inspections.set(id, Math.max(w.tower.closed(id), w.time + seconds));
      w.tower.reset(id, 'cancelled · inspection');
      w.sys('Runway ' + id + ' closed for inspection · ' + seconds + ' seconds', ac);
    }
    w.sys(ac.callsign + ' landed · ' + (e.priority ? 'priority confirmed' : 'priority unacknowledged') +
      (e.services ? ' · emergency crews in position' : ' · emergency crews dispatched late'), ac);
    ac.emergency = undefined;
  }
}
