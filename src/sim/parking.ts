import { operations as rules } from '../data/airport';
import type { Aircraft, AircraftType } from './types';
import type { Stand } from './surface';

import type { Rng } from './rng';
import { dist } from './geo';

export function profile(type: AircraftType) {
  const span: number = rules.spanClassMetres[type.icao as keyof typeof rules.spanClassMetres];
  if (!span) throw new Error('Missing wingspan class for ' + type.icao);
  // GA: light singles up to 2 t MTOW, which have their own intersections and stands (EDDN only).
  const category = span >= 65 ? 'heavy' : type.icao === 'DH8D' ? 'prop' : span <= 15 ? 'ga' : type.wtc === 'L' ? 'light' : 'jet';
  return { span, category } as const;
}

export function intersections(runway: string, type: AircraftType) {
  return (rules.runways[runway as keyof typeof rules.runways] as Record<string, string[]>)[profile(type).category];
}

// Preference tiers are a simulation policy. Never spill into an incompatible bay.
export function parkingPools(ac: Aircraft) {
  const p = rules.standPools;
  const t2 = rules.terminal2.includes(ac.callsign.slice(0, 3));
  const { span } = profile(ac.type);
  if (span === 80) return [t2 ? p.t2Super : p.t1Super];
  if (span === 65) return t2 ? [p.t2Heavy, p.t2Super] : [p.t1Heavy, p.t1Super];
  if (profile(ac.type).category === 'light') return [p.business];
  if (profile(ac.type).category === 'ga') return [(p as { ga?: string[] }).ga ?? []];
  if (!t2) return [p.t1Contact, p.t1Remote];
  return rules.regional.includes(ac.type.icao) ? [p.t2Regional, p.t2Contact] : [p.t2Contact];
}

export function assignStand(ac: Aircraft, stands: Stand[], traffic: Aircraft[], rng: Rng) {
  const occupied = traffic.filter((b) => !b.done && b.local?.stand);
  const { span } = profile(ac.type);
  for (const tier of parkingPools(ac)) {
    const free = stands.filter(
      (s) =>
        tier.includes(s.name) &&
        !occupied.some((b) => {
          const name = b.local!.stand;
          if (name.slice(0, 3) === s.name.slice(0, 3)) return true;
          // Also keep neighbouring bays clear when the estimated wing envelopes overlap.
          const adjacent = b.local!.standPos;
          return adjacent && dist(s.pos, adjacent) * 1852 < (span + profile(b.type).span) / 2 + 5;
        }),
    );
    if (free.length) return rng.pick(free);
  }
  return undefined;
}
