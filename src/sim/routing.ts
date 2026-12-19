import { surface } from './surface';

/** Taxiway names are compared without spaces or case: "W 2", "w2" and "W2" are the same. */
export const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Every mapped taxiway name, as the pilot reads it: "W2", "CENTER 2", "B12 WEST". */
export const TAXIWAY_NAMES = [...new Set(surface.taxiways.map((t) => t.name.toUpperCase()).filter(Boolean))];
const bySquashed = new Map(TAXIWAY_NAMES.map((n) => [squash(n), n]));
const COLOURS = ['BLUE', 'ORANGE'];

/**
 * Split run-together taxiway names into the names themselves: "W2D2CENTER2" → W2, D2, CENTER 2.
 * Speech recognition and typing leave no reliable word boundaries, so every split into mapped names is tried
 * and the one with the fewest names wins. Colour lines ("orange line") attach to the taxiway before them.
 */
export function segmentTaxiways(words: string[]): string[] | undefined {
  const names: string[] = [];
  let run = '';
  const flush = () => {
    if (!run) return true;
    const split = segmentRun(run);
    if (!split) return false;
    names.push(...split);
    run = '';
    return true;
  };
  for (const word of words.map((w) => w.toUpperCase()).filter((w) => w && w !== 'LINE' && w !== 'TAXIWAY')) {
    if (COLOURS.includes(word) && (run || names.length)) {
      if (!flush()) return;
      names[names.length - 1] += ' ' + word;
    } else run += squash(word);
  }
  return flush() ? names : undefined;
}

function segmentRun(run: string): string[] | undefined {
  const best: (string[] | undefined)[] = Array(run.length + 1).fill(undefined);
  best[0] = [];
  for (let end = 1; end <= run.length; end++)
    for (let start = Math.max(0, end - 9); start < end; start++) {
      const name = bySquashed.get(run.slice(start, end));
      const before = best[start];
      if (!name || !before) continue;
      if (!best[end] || before.length + 1 < best[end]!.length) best[end] = [...before, name];
    }
  return best[run.length];
}
