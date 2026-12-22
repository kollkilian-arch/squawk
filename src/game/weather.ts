import { CONFIGS, ICAO } from '../data/airport';
import { configForWind, parseMetar, type Metar } from '../sim/metar';

export interface LiveWeather {
  metar: Metar;
  observed: Date | null;
  /** Minutes since the observation. */
  ageMin: number | null;
}

/** Older observations are treated as unavailable. GitHub often runs the half-hourly fetch hours late, so allow for that. */
const MAX_AGE_MIN = 720;

/** Loads the METAR copy deployed next to the game (see scripts/fetch-metar.mjs). Null if missing or stale. */
export async function loadLiveWeather(): Promise<LiveWeather | null> {
  try {
    const res = await fetch(ICAO === 'EDDM' ? 'weather/metar.json' : `weather/metar-${ICAO}.json`, { cache: 'no-cache' });
    if (!res.ok) return null;
    const j = (await res.json()) as { raw?: string; observed?: string | null };
    if (!j.raw) return null;
    const metar = parseMetar(j.raw);
    const observed = j.observed ? new Date(j.observed) : null;
    const ageMin = observed ? (Date.now() - observed.getTime()) / 60000 : null;
    if (ageMin !== null && ageMin > MAX_AGE_MIN) return null;
    return { metar, observed, ageMin };
  } catch {
    return null;
  }
}

/** True course of the preferred runway direction (AD 2.12: EDDM 26R/26L 263.40°, EDDN 28 278.59°). */
const PREFERRED_COURSE = { EDDM: 263.4, EDDN: 278.59 }[ICAO];

/** Runway configuration for the reported wind. */
export function runwayConfigFor(metar: Metar): string {
  return configForWind(metar.wind, PREFERRED_COURSE, CONFIGS);
}
