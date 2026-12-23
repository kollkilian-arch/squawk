/** Minimal METAR decoder for what the simulation and HUD need: wind, QNH, visibility, cloud, temperature. */

export interface MetarWind {
  /** Degrees true; null for variable (VRB). */
  dir: number | null;
  speed: number; // kt
  gust: number | null; // kt
  /** Variable sector, e.g. 220V290. */
  variable: [number, number] | null;
}

export interface MetarCloud {
  cover: 'FEW' | 'SCT' | 'BKN' | 'OVC' | 'VV';
  base: number; // ft AGL
  type: 'CB' | 'TCU' | null;
}

export interface Metar {
  raw: string;
  station: string;
  /** Observation day/hour/minute (UTC) as reported. */
  time: { day: number; hour: number; minute: number } | null;
  auto: boolean;
  wind: MetarWind | null;
  /** Prevailing visibility in metres (9999 = 10 km or more). */
  visibility: number | null;
  cavok: boolean;
  weather: string[];
  clouds: MetarCloud[];
  temp: number | null;
  dewpoint: number | null;
  qnh: number | null;
  trend: string | null;
}

const WX = /^(-|\+|VC)?(MI|BC|PR|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)+$/;

export function parseMetar(raw: string): Metar {
  const toks = raw.trim().replace(/=$/, '').split(/\s+/);
  const m: Metar = {
    raw: raw.trim(),
    station: '',
    time: null,
    auto: false,
    wind: null,
    visibility: null,
    cavok: false,
    weather: [],
    clouds: [],
    temp: null,
    dewpoint: null,
    qnh: null,
    trend: null,
  };
  let i = 0;
  if (toks[i] === 'METAR' || toks[i] === 'SPECI') i++;
  if (toks[i] === 'COR') i++;
  if (/^[A-Z]{4}$/.test(toks[i] ?? '')) m.station = toks[i++];
  const t = /^(\d{2})(\d{2})(\d{2})Z$/.exec(toks[i] ?? '');
  if (t) {
    m.time = { day: +t[1], hour: +t[2], minute: +t[3] };
    i++;
  }
  for (; i < toks.length; i++) {
    const tok = toks[i];
    if (tok === 'AUTO') m.auto = true;
    else if (/^(NOSIG|BECMG|TEMPO)$/.test(tok)) {
      m.trend = toks.slice(i).join(' ');
      break;
    } else if (/^(RMK)$/.test(tok)) break;
    else if (/^(VRB|\d{3})(\d{2,3})(G(\d{2,3}))?(KT|MPS)$/.test(tok)) {
      const w = /^(VRB|\d{3})(\d{2,3})(G(\d{2,3}))?(KT|MPS)$/.exec(tok)!;
      const f = w[5] === 'MPS' ? 1.94384 : 1;
      m.wind = {
        dir: w[1] === 'VRB' ? null : +w[1],
        speed: Math.round(+w[2] * f),
        gust: w[4] ? Math.round(+w[4] * f) : null,
        variable: null,
      };
    } else if (/^(\d{3})V(\d{3})$/.test(tok) && m.wind) {
      const v = /^(\d{3})V(\d{3})$/.exec(tok)!;
      m.wind.variable = [+v[1], +v[2]];
    } else if (tok === 'CAVOK') {
      m.cavok = true;
      m.visibility = 9999;
    } else if (/^\d{4}(NDV)?$/.test(tok) && m.visibility === null) {
      m.visibility = +tok.slice(0, 4);
    } else if (/^(FEW|SCT|BKN|OVC)(\d{3})(CB|TCU|\/\/\/)?$/.test(tok)) {
      const c = /^(FEW|SCT|BKN|OVC)(\d{3})(CB|TCU|\/\/\/)?$/.exec(tok)!;
      m.clouds.push({ cover: c[1] as MetarCloud['cover'], base: +c[2] * 100, type: c[3] === 'CB' || c[3] === 'TCU' ? c[3] : null });
    } else if (/^VV(\d{3})$/.test(tok)) {
      m.clouds.push({ cover: 'VV', base: +tok.slice(2) * 100, type: null });
    } else if (/^(M?\d{2})\/(M?\d{2})?$/.test(tok)) {
      const p = /^(M?\d{2})\/(M?\d{2})?$/.exec(tok)!;
      const n = (s: string) => (s.startsWith('M') ? -Number(s.slice(1)) : Number(s));
      m.temp = n(p[1]);
      m.dewpoint = p[2] ? n(p[2]) : null;
    } else if (/^Q(\d{4})$/.test(tok)) {
      m.qnh = +tok.slice(1);
    } else if (/^A(\d{4})$/.test(tok)) {
      m.qnh = Math.round((+tok.slice(1) / 100) * 33.8639);
    } else if (WX.test(tok)) {
      m.weather.push(tok);
    }
  }
  return m;
}

/** Lowest broken/overcast layer or vertical visibility, ft AGL (null = none). */
export function ceiling(m: Metar): number | null {
  const c = m.clouds.filter((c) => c.cover === 'BKN' || c.cover === 'OVC' || c.cover === 'VV').map((c) => c.base);
  return c.length ? Math.min(...c) : null;
}

/** Headwind component (kt) on a runway of the given true course; negative = tailwind. */
export function headwind(windDir: number, windSpeed: number, runwayCourse: number): number {
  return windSpeed * Math.cos(((windDir - runwayCourse) * Math.PI) / 180);
}

/**
 * Runway configuration for the wind: the direction with a headwind, keeping the preferred (westerly)
 * one when the wind is light or variable and its tailwind stays within 3 kt.
 */
export function configForWind(wind: MetarWind | null, preferredCourse: number, [preferred, other] = ['26', '08']): string {
  if (!wind || wind.dir === null || wind.speed < 4) return preferred;
  return headwind(wind.dir, wind.gust ?? wind.speed, preferredCourse) >= -3 ? preferred : other;
}

/** Low-visibility conditions (visibility below 1500 m or ceiling below 300 ft): shown in the HUD. */
export function lowVisibility(m: Metar): boolean {
  const c = ceiling(m);
  return (m.visibility !== null && m.visibility < 1500) || (c !== null && c < 300);
}

/** METARs omit the month. Check adjacent UTC months without rolling an invalid day into another month. */
export function observationTime(m: Metar, now = Date.now()): number | null {
  if (!m.time) return null;
  const { day, hour, minute } = m.time;
  if (!day || day > 31 || hour > 23 || minute > 59) return null;
  const date = new Date(now);
  for (const offset of [1, 0, -1]) {
    const t = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, day, hour, minute);
    if (new Date(t).getUTCDate() === day && validAge(t, now)) return t;
  }
  return null;
}

export function validAge(observed: number, now = Date.now()) {
  return observed >= now - 12 * 3600000 && observed <= now + 5 * 60000;
}

/** Never mix stations, accept NIL reports or fill missing live wind/pressure with random data. */
export function stationReport(raw: unknown, station: string) {
  if (typeof raw !== 'string' || raw.length > 1024) return null;
  const m = parseMetar(raw.trim().replace(/^(METAR|SPECI)\s+/, '').replace(/=$/, ''));
  if (m.station !== station || !m.time || !m.time.day || m.time.day > 31 ||
      m.time.hour > 23 || m.time.minute > 59 || !m.wind || (m.wind.dir ?? 0) > 360 ||
      m.wind.speed > 200 || m.qnh === null || m.qnh < 850 || m.qnh > 1100) return null;
  return m;
}
