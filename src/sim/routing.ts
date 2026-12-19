import type { Vec } from './geo';
import { taxiNetwork } from './surface';

/** Taxiway names are compared without spaces or case: "W 2", "w2" and "W2" are the same. */
export const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export interface Leg {
  /** Taxiway name as mapped, e.g. "W2" or "M orange". */
  label: string;
  /** Index in the route of the last node of this taxiway. */
  end: number;
}

/** The named taxiways along a route, in travel order. Unnamed connecting links belong to no leg. */
export function legsOf(path: Vec[]): Leg[] {
  const { ids, graph } = taxiNetwork;
  const legs: Leg[] = [];
  for (let i = 1; i < path.length; i++) {
    const a = ids.get(path[i - 1]);
    const b = ids.get(path[i]);
    const label = a === undefined || b === undefined ? '' : (graph[a].find((e) => e.to === b)?.label ?? '');
    if (!label) continue;
    if (legs.at(-1)?.label === label) legs.at(-1)!.end = i;
    else legs.push({ label, end: i });
  }
  return legs;
}

export interface Progress {
  /** How many of the expected taxiways have been named completely. */
  matched: number;
  /** The last word typed or spoken is part-way through the next taxiway name. */
  partial: boolean;
  /** Everything so far follows the expected route. */
  ok: boolean;
}

/** Compare the taxiways named so far with the route in the order they must be given. */
export function viaProgress(expected: string[], said: string): Progress {
  const typed = squash(said);
  let accumulated = '';
  for (let k = 0; k <= expected.length; k++) {
    if (typed === accumulated) return { matched: k, partial: false, ok: true };
    if (k === expected.length) break;
    const next = accumulated + squash(expected[k]);
    if (typed !== next && next.startsWith(typed)) return { matched: k, partial: true, ok: true };
    if (!typed.startsWith(next)) return { matched: k, partial: false, ok: false };
    accumulated = next;
  }
  return { matched: expected.length, partial: false, ok: false };
}

/** The route up to and including the first `count` expected taxiways. */
export function routeUpTo(path: Vec[], expected: string[], count: number): Vec[] {
  if (count <= 0) return path.slice(0, 1);
  const legs = legsOf(path);
  let from = 0;
  let end = 0;
  for (let k = 0; k < Math.min(count, expected.length); k++) {
    const name = expected[k].toUpperCase();
    const i = legs.findIndex((l, n) => n >= from && (l.label.toUpperCase() === name || l.label.toUpperCase().startsWith(name + ' ')));
    if (i < 0) break;
    end = legs[i].end;
    from = i + 1;
  }
  return path.slice(0, end + 1);
}
