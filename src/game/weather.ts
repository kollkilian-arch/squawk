import { configForWind, parseMetar, type Metar } from '../sim/metar';

export interface LiveWeather {
  metar: Metar;
  observed: Date | null;
  /** Minutes since the observation. */
  ageMin: number | null;
}

/** Older observations are treated as unavailable (the scheduled fetch has stopped). */
const MAX_AGE_MIN = 180;

/** Loads the METAR copy deployed next to the game (see scripts/fetch-metar.mjs). Null if missing or stale. */
export async function loadLiveWeather(): Promise<LiveWeather | null> {
  try {
    const res = await fetch('weather/metar.json', { cache: 'no-cache' });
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

/** True course of runway 26R/26L (AD 2.12: 263.40°). */
const COURSE_26 = 263.4;

/** Runway configuration for the reported wind. */
export function runwayConfigFor(metar: Metar): '26' | '08' {
  return configForWind(metar.wind, COURSE_26);
}
