import { positions, type Position } from '../sim/controllers';
/** Session settings, carried from the landing page to the game in the URL (shareable, e.g. play.html?seed=42). */
export interface Settings {
  living?: boolean;
  startMinute?: number;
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
  /** Speech recognition: the browser's own (may send audio to its provider) or Vosk in the browser (downloaded once). */
  stt: 'browser' | 'local';
}

/**
 * Browser voices by default. The neural voices load a model from huggingface.co and the runtime from
 * cdn.jsdelivr.net, which discloses the visitor's IP address to them, so they only start on an explicit choice.
 */
export function defaultVoice(): Settings['voice'] {
  return 'browser';
}

export const DEFAULTS: Omit<Settings, 'voice'> = { arr: 110, dep: 100, rwy: 'auto', wx: 'live', seed: null, stt: 'browser' };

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
  const station = q.get('station')?.toUpperCase();
  const role = q.get('position')?.toUpperCase() ?? (station === 'APR/GRD/TWR' ? station : undefined);
  const position = positions.find((p) => p === role);
  const start = q.get('start');
  const startMinute = start && /^\d+$/.test(start) && Number(start) < 1440 ? Number(start) : undefined;
  const seed = q.get('seed');
  const voice = q.get('voice');
  return {
    ...(position
      ? { position }
      : station === 'ALL' || station === 'APR' || station === 'DEL' || station === 'GRD' || station === 'TWR'
        ? { station }
        : {}),
    voice: voice === 'neural' || voice === 'browser' || voice === 'off' ? voice : defaultVoice(),
    stt: q.get('stt') === 'local' ? 'local' : 'browser',
    ...(startMinute !== undefined && q.get('living') === '1' && q.get('wx') === 'random' ? { startMinute } : {}),
    ...(q.get('living') === '1' ? { living: true } : {}),
    arr: num('arr', DEFAULTS.arr),
    dep: num('dep', DEFAULTS.dep),
    rwy: rwy === '26' || rwy === '08' ? rwy : 'auto',
    wx: q.get('wx') === 'random' ? 'random' : 'live',
    seed: seed && /^\d+$/.test(seed) ? Number(seed) : null,
  };
}

export function settingsQuery(s: Settings): string {
  const q = new URLSearchParams({ arr: String(s.arr), dep: String(s.dep), rwy: s.rwy, wx: s.wx, voice: s.voice, stt: s.stt });
  if (s.living && s.wx === 'random' && s.startMinute !== undefined) q.set('start', String(s.startMinute));
  if (s.living) q.set('living', '1');
  if (s.position) q.set('position', s.position);
  else if (s.station) q.set('station', s.station);
  if (s.seed !== null) q.set('seed', String(s.seed));
  return q.toString();
}
