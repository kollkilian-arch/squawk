import { CONFIGS, ICAO } from '../data/airport';
import { configForWind, observationTime, stationReport, validAge, type Metar } from '../sim/metar';

export interface LiveWeather {
  metar: Metar;
  observed: Date;
  ageMin: number;
  source: 'NOAA' | 'MET Norway';
}

const key = 'squawk.metar.' + ICAO;
const path = ICAO === 'EDDM' ? 'weather/metar.json' : 'weather/metar-' + ICAO + '.json';

function decode(data: unknown, direct = false): LiveWeather | null {
  if (!data || typeof data !== 'object' || !('raw' in data)) return null;
  if ('station' in data && data.station !== ICAO) return null;
  const metar = stationReport(data.raw, ICAO);
  if (!metar) return null;
  const now = Date.now();
  const time = direct ? observationTime(metar, now)
    : 'observed' in data && typeof data.observed === 'string' ? Date.parse(data.observed) : null;
  if (time === null || !validAge(time, now)) return null;
  if (!direct && 'station' in data) {
    const stamp = observationTime(metar, now);
    if (stamp === null || Math.abs(time - stamp) > 30 * 60000) return null;
  }
  return { metar, observed: new Date(time), ageMin: Math.max(0, (now - time) / 60000),
    source: direct || ('source' in data && data.source === 'MET Norway') ? 'MET Norway' : 'NOAA' };
}

function cached() {
  try {
    return decode(JSON.parse(sessionStorage.getItem(key) ?? 'null'));
  } catch {
    return null;
  }
}

function newest(reports: (LiveWeather | null)[]) {
  let best: LiveWeather | null = null;
  for (const report of reports) {
    if (report && (!best || report.observed > best.observed)) best = report;
  }
  if (best) {
    try {
      sessionStorage.setItem(key, JSON.stringify({ station: ICAO, raw: best.metar.raw, observed: best.observed, source: best.source }));
    } catch { /* Storage can be disabled. The network report is still usable. */ }
  }
  return best;
}

/** Start and play share a station-specific fallback even if the second request fails. */
export async function loadLiveWeather(): Promise<LiveWeather | null> {
  const saved = cached();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(path, { cache: 'no-cache', signal: AbortSignal.timeout(2000) });
      if (res.ok) return newest([decode(await res.json()), saved]);
      if (res.status < 500) break;
    } catch { /* One retry for network errors, timeouts and truncated JSON. */ }
    if (saved) break;
  }
  return saved;
}

/** Only called by the explicit refresh button. Normal page loads stay same-origin. */
export async function refreshMetar(): Promise<LiveWeather | null> {
  try {
    const res = await fetch('https://api.met.no/weatherapi/tafmetar/1.0/metar.txt?icao=' + ICAO, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const reports = (await res.text()).split(/\r?\n/).map(raw => decode({ raw }, true));
    if (!reports.some(Boolean)) return null;
    const best = newest([...reports, cached()]);
    // A direct refresh must survive navigation to the game.
    return cached()?.metar.raw === best?.metar.raw ? best : null;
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
