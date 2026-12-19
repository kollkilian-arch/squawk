import { bearing, makeProjection, norm360, pointInPolygon, type LatLon, type Vec } from './geo';

export interface Station {
  callsign: string;
  freq: string;
}

export interface RunwayEnd {
  id: string;
  thr: Vec;
  /** Landing direction, degrees true. */
  course: number;
  elevation: number;
  opposite: string;
  ils: { ident: string; freq: string; course: number; gp: number };
  faf: { fix: string; alt: number };
  tower: Station;
  /** Published missed approach: straight ahead to turnAlt, then turn direct fix, climb alt (and hold there). */
  missed: { turnAlt: number; turn: 'L' | 'R'; fix: string; alt: number };
}

export type FixType = 'wpt' | 'iaf' | 'faf' | 'vor' | 'ndb' | 'dme';

export interface Fix {
  name: string;
  pos: Vec;
  type: FixType;
}

export interface Hold {
  /** Inbound course, degrees MAGNETIC as published. */
  inbound: number;
  turn: 'L' | 'R';
  minAlt: number;
}

export interface Entry {
  fix: string;
  /** Inbound course to the clearance limit, magnetic (aligned with its holding). */
  inbound: number;
  crossMaxFL: number;
  maxIas: number;
  side: 'N' | 'S';
}

/** RNAV transition to final approach (e.g. ROKIL26): clearance limit → downwind, then "maintain track, expect vectors". */
export interface Transition {
  name: string;
  config: string;
  entry: string;
  runway: string;
  fixes: string[];
}

export interface SidLeg {
  fix: string;
  /** MAX IAS until this fix. */
  maxIas?: number;
  /** Cross at or above (ft / FL×100). */
  minAlt?: number;
}

/** Standard instrument departure (GPS/FMS RNAV overlay sequence), e.g. GIVMI 6S off runway 26L. */
export interface Sid {
  /** Coded name, e.g. GIVMI6S. */
  name: string;
  runway: string;
  exit: string;
  /** Departure radar sector: N 123.905 / S 127.955. */
  sector: 'N' | 'S';
  legs: SidLeg[];
}

export interface RunwayConfig {
  arrivals: string[];
  departures: { north: string; south: string };
}

/** "GIVMI6S" → "GIVMI 6S" (as printed on the chart). */
export function sidLabel(name: string): string {
  return name.replace(/(\d+[A-Z])$/, ' $1');
}

export interface Airspace {
  icao: string;
  name: string;
  elevation: number;
  magVar: number;
  transitionAltitude: number;
  stations: { approach: Station; departure: { N: Station; S: Station }; center: Station };
  runways: Map<string, RunwayEnd>;
  runwayPairs: [RunwayEnd, RunwayEnd][];
  configs: Record<string, RunwayConfig>;
  /** Fix positions by name (kept as a plain map for the flight model). */
  fixes: Map<string, Vec>;
  fixInfo: Map<string, Fix>;
  holds: Map<string, Hold>;
  entries: Map<string, Entry>;
  transitions: Map<string, Transition>;
  sids: Map<string, Sid>;
  /** Initial climb of all SIDs (FL). */
  sidInitialFL: number;
  tma: Vec[];
  mva: { alt: number; poly: Vec[] }[];
}

interface RunwayDataJson {
  elevation: number;
  ils: RunwayEnd['ils'];
  faf: RunwayEnd['faf'];
  tower: Station;
  missed: RunwayEnd['missed'];
}

interface AirportJson {
  icao: string;
  name: string;
  arp: LatLon;
  elevation: number;
  magVar: number;
  transitionAltitude: number;
  stations: Airspace['stations'];
  runways: { ids: [string, string]; ends: [LatLon, LatLon] }[];
  runwayData: Record<string, RunwayDataJson>;
  configs: Record<string, RunwayConfig>;
  fixes: Record<string, LatLon & { type?: FixType }>;
  holds: Record<string, Hold>;
  entries: Record<string, Omit<Entry, 'fix'>>;
  transitions: Record<string, Omit<Transition, 'name'>>;
  sids: Record<string, Omit<Sid, 'name'>>;
  sidInitialFL: number;
  tma: [number, number][];
  mva: { alt: number; poly: [number, number][] }[];
}

export function loadAirspace(json: unknown): Airspace {
  const j = json as AirportJson;
  const proj = makeProjection(j.arp);
  const runways = new Map<string, RunwayEnd>();
  const runwayPairs: [RunwayEnd, RunwayEnd][] = [];
  const end = (id: string, thr: Vec, other: Vec, opposite: string): RunwayEnd => {
    const d = j.runwayData[id];
    if (!d) throw new Error(`runwayData missing for ${id}`);
    return { id, thr, course: bearing(thr, other), opposite, ...d };
  };
  for (const r of j.runways) {
    const a = proj(r.ends[0]);
    const b = proj(r.ends[1]);
    const ea = end(r.ids[0], a, b, r.ids[1]);
    const eb = end(r.ids[1], b, a, r.ids[0]);
    runways.set(ea.id, ea);
    runways.set(eb.id, eb);
    runwayPairs.push([ea, eb]);
  }
  const fixes = new Map<string, Vec>();
  const fixInfo = new Map<string, Fix>();
  for (const [name, p] of Object.entries(j.fixes)) {
    const pos = proj(p);
    fixes.set(name, pos);
    fixInfo.set(name, { name, pos, type: p.type ?? 'wpt' });
  }
  const check = (name: string, where: string) => {
    if (!fixes.has(name)) throw new Error(`Unknown fix ${name} in ${where}`);
  };
  const transitions = new Map<string, Transition>();
  for (const [name, t] of Object.entries(j.transitions)) {
    t.fixes.forEach((f) => check(f, name));
    transitions.set(name, { name, ...t });
  }
  const sids = new Map<string, Sid>();
  for (const [name, sd] of Object.entries(j.sids ?? {})) {
    sd.legs.forEach((l) => check(l.fix, name));
    if (!runways.has(sd.runway)) throw new Error(`Unknown runway ${sd.runway} in ${name}`);
    sids.set(name, { name, ...sd });
  }
  const holds = new Map<string, Hold>(Object.entries(j.holds));
  const entries = new Map<string, Entry>(Object.entries(j.entries).map(([fix, e]) => [fix, { fix, ...e }]));
  for (const r of runways.values()) [r.faf.fix, r.missed.fix].forEach((f) => check(f, r.id));
  const toVec = ([x, y]: [number, number]): Vec => ({ x, y });
  return {
    icao: j.icao,
    name: j.name,
    elevation: j.elevation,
    magVar: j.magVar,
    transitionAltitude: j.transitionAltitude,
    stations: j.stations,
    runways,
    runwayPairs,
    configs: j.configs,
    fixes,
    fixInfo,
    holds,
    entries,
    transitions,
    sids,
    sidInitialFL: j.sidInitialFL ?? 70,
    tma: j.tma.map(toVec),
    mva: j.mva.map((m) => ({ alt: m.alt, poly: m.poly.map(toVec) })),
  };
}

export function magToTrue(as: Airspace, mag: number): number {
  return norm360(mag + as.magVar);
}

export function trueToMag(as: Airspace, tru: number): number {
  return norm360(tru - as.magVar);
}

/** Minimum vectoring altitude at a position (highest matching sector), or null outside all sectors. */
export function mvaAt(as: Airspace, p: Vec): number | null {
  let best: number | null = null;
  for (const m of as.mva) if (pointInPolygon(p, m.poly) && (best === null || m.alt > best)) best = m.alt;
  return best;
}

// --- Pressure altitude helpers (ISA, ~27 ft per hPa) ---
const FT_PER_HPA = 27.3;

export function altFromFL(fl: number, qnh: number): number {
  return fl * 100 + (qnh - 1013.25) * FT_PER_HPA;
}

export function flFromAlt(alt: number, qnh: number): number {
  return (alt - (qnh - 1013.25) * FT_PER_HPA) / 100;
}

/** Lowest flight level giving at least 1000 ft above the transition altitude. */
export function transitionLevel(ta: number, qnh: number): number {
  const taPressure = flFromAlt(ta, qnh) * 100;
  return Math.ceil((taPressure + 1000) / 1000) * 10;
}

/** Position helpers for runway-relative geometry. */
export function runwayFrame(rwy: RunwayEnd, p: Vec) {
  const dx = p.x - rwy.thr.x;
  const dy = p.y - rwy.thr.y;
  const c = rwy.course * (Math.PI / 180);
  // unit vector along landing direction
  const ux = Math.sin(c);
  const uy = Math.cos(c);
  /** Distance from threshold out along the approach (positive = on final side). */
  const along = -(dx * ux + dy * uy);
  /** Cross-track error, positive = right of the inbound course (looking toward the runway). */
  const xte = dx * uy - dy * ux;
  return { along, xte };
}
