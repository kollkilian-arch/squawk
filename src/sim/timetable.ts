import { Rng } from './rng';

// Synthetic connection banks. Each row averages 1 over a daytime hour.
const arrivals = [1.45, 1.15, 0.8, 0.6];
const departures = [0.8, 0.6, 1.45, 1.15];

type Flow = boolean | 'vfr';
export function demand(utc: number, departure: Flow) {
  const hour = Math.floor(utc / 3600) % 24;
  // Local flying peaks in the daytime independently of airline banks.
  if (departure === 'vfr') return hour < 6 || hour >= 19 ? 0.2 : hour < 9 || hour >= 16 ? 0.75 : 1.15;
  const bank = (departure ? departures : arrivals)[Math.floor(utc / 900) % 4];
  if (hour < 4 || hour >= 22) return bank * 0.35;
  if (hour < 7) return bank * (departure ? 1.25 : 0.85);
  if (hour >= 19) return bank * (departure ? 0.8 : 1.1);
  return bank;
}

const dailyDemandSeconds = ([false, true, 'vfr'] as const).map(dep =>
  Array.from({ length: 96 }, (_, i) => demand(i * 900, dep) * 900).reduce((a, b) => a + b),
);

/** Planned entries into the simulation, independent of pilot and controller RNG. */
export class Timetable {
  private slots: number[] = [];
  private rng: Rng;

  constructor(seed: number, private start: number, private departure: Flow, first: number) {
    this.rng = new Rng(seed);
    this.slots.push(first);
  }

  private extend(interval: number) {
    let utc = this.start + this.slots.at(-1)!;
    let remaining = Math.min(1e9, Math.max(1, interval)) * this.rng.range(0.82, 1.18);
    // A custom URL may specify an interval longer than a day.
    const dailyDemand = dailyDemandSeconds[this.departure === 'vfr' ? 2 : Number(this.departure)];
    const days = Math.floor(remaining / dailyDemand);
    utc += days * 86400;
    remaining %= dailyDemand;
    // Integrate demand across bank changes, including midnight.
    while (remaining > 0) {
      const rate = demand(utc, this.departure);
      const span = 900 - utc % 900;
      if (remaining <= span * rate) {
        utc += remaining / rate;
        break;
      }
      remaining -= span * rate;
      utc += span;
    }
    this.slots.push(utc - this.start);
  }

  forecast(time: number, interval: number) {
    if (interval <= 0) return 0;
    while (this.slots.at(-1)! < time + 900) this.extend(interval);
    return this.slots.filter(t => t > time && t <= time + 900).length;
  }

  // Consume the released slot and skip stale slots after a long hold.
  release(time: number, interval: number) {
    do {
      if (this.slots.length === 1) this.extend(interval);
      this.slots.shift();
    } while (this.slots[0] <= time + Math.min(20, interval * 0.3));
    return this.slots[0];
  }
}
