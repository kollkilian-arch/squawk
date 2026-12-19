import { positions, type Position } from '../sim/controllers';
/** Session settings, carried from the landing page to the game in the URL (shareable, e.g. play.html?seed=42). */
export interface Settings {
  position?: Position;
  station?: import('../sim/aerodrome').LocalStation;
  /** Mean seconds between arrivals (0 = none). */
  arr: number;
  /** Mean seconds between departures (0 = none). */
  dep: number;
  rwy: 'auto' | '26' | '08';
  wx: 'live' | 'random';
  seed: number | null;
  /** Pilot voices: Kokoro neural (downloaded once), the browser's own, or none. */
  voice: 'neural' | 'browser' | 'off';
}

/** Neural voices by default, except on touch devices or with data saver on (the model is about 90 MB). */
export function defaultVoice(): Settings['voice'] {
  if (typeof window === 'undefined') return 'neural';
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  return saveData || window.matchMedia?.('(pointer: coarse)').matches ? 'browser' : 'neural';
}

export const DEFAULTS: Omit<Settings, 'voice'> = { arr: 110, dep: 100, rwy: 'auto', wx: 'live', seed: null };

export const RATES = {
  arr: [
    { value: 0, label: 'None' },
    { value: 160, label: 'Light, about 22 per hour' },
    { value: 110, label: 'Medium, about 33 per hour' },
    { value: 75, label: 'Busy, about 48 per hour' },
  ],
  dep: [
    { value: 0, label: 'None' },
    { value: 150, label: 'Light, about 24 per hour' },
    { value: 100, label: 'Medium, about 36 per hour' },
    { value: 70, label: 'Busy, about 51 per hour' },
  ],
};

export function readSettings(search: string): Settings {
  const q = new URLSearchParams(search);
  const num = (k: string, d: number) => {
    const v = q.get(k);
    return v !== null && v !== '' && Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : d;
  };
  const rwy = q.get('rwy');
  const position = positions.find((p) => p === q.get('position')?.toUpperCase());
  const station = q.get('station')?.toUpperCase();
  const seed = q.get('seed');
  const voice = q.get('voice');
  return {
    ...(position
      ? { position }
      : station === 'ALL' || station === 'APR' || station === 'DEL' || station === 'GRD' || station === 'TWR'
        ? { station }
        : {}),
    voice: voice === 'neural' || voice === 'browser' || voice === 'off' ? voice : defaultVoice(),
    arr: num('arr', DEFAULTS.arr),
    dep: num('dep', DEFAULTS.dep),
    rwy: rwy === '26' || rwy === '08' ? rwy : 'auto',
    wx: q.get('wx') === 'random' ? 'random' : 'live',
    seed: seed && /^\d+$/.test(seed) ? Number(seed) : null,
  };
}

export function settingsQuery(s: Settings): string {
  const q = new URLSearchParams({ arr: String(s.arr), dep: String(s.dep), rwy: s.rwy, wx: s.wx, voice: s.voice });
  if (s.position) q.set('position', s.position);
  else if (s.station) q.set('station', s.station);
  if (s.seed !== null) q.set('seed', String(s.seed));
  return q.toString();
}
