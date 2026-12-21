import type { Aircraft } from './types';
import { bearing, makeProjection, norm360, pointInPolygon, type LatLon, type Vec } from './geo';

export interface Station {
  callsign: string;
  freq: string;
}

export type MissedTurn =
  | { turnAlt: number; outboundDme?: { station: string; nm: number }; turnDme?: never }
  | { turnDme: number; turnAlt?: never; outboundDme?: never };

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
  /** Straight ahead to the required altitude and/or outbound DME, then direct to the holding fix. */
  missed: MissedTurn & { turn: 'L' | 'R'; fix: string; alt: number };
}

export type FixType = 'wpt' | 'iaf' | 'faf' | 'vor' | 'ndb' | 'dme' | 'vrp';

export interface Fix {
  name: string;
  pos: Vec;
  type: FixType;
  elevation?: number; // DME antenna in ft MSL
}

export interface Hold {
  /** Inbound course, degrees MAGNETIC as published. */
  inbound: number;
  turn: 'L' | 'R';
  minAlt: number;
  /** Published holding speed limit in kt IAS, where charted. */
  maxIas?: number;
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
  /** Published STAR of this runway direction that leads to the clearance limit, e.g. ROKIL1B (ends at the holding starTo). */
  star?: string;
  starTo?: string;
  /** Crossing restriction at the clearance limit for this runway direction (overrides the entry's default). */
  crossMaxFL?: number;
  maxIas?: number;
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

/** A published airspace volume (AIP ENR 2.1 / AD 2.17 / ENR 5.1), drawn on the radar map. */
export interface AirspaceVolume {
  name: string;
  /** CTR, TMA (with its class), restricted/danger area, or a neighbouring aerodrome's CTR. */
  kind: 'CTR' | 'TMA' | 'R' | 'D' | 'TMZ' | 'RMZ';
  cls: string | null;
  /** As published, e.g. "GND", "1500 ft MSL", "FL100". */
  lower: string;
  upper: string;
  poly: Vec[];
  /** Where the label goes (top-left of its text block). */
  label?: Vec;
}

export interface RunwayConfig {
  arrivals: string[];
  departures: { north: string; south: string };
}

/** STAR designator of an arrival's transition as printed on the chart, e.g. "ROKIL 1B"; falls back to the transition name. */
export function starLabel(as: Airspace, transition: string): string {
  const t = as.transitions.get(transition);
  return t?.star ? sidLabel(t.star) : transition;
}

/** Procedure an aircraft is cleared on, as shown on strips and labels: its SID, or the STAR of its transition. */
export function procLabel(as: Airspace, ac: Aircraft): string {
  if (ac.vfr) return 'VFR ' + (ac.vfr.vrp || 'CIRCUITS');
  if (ac.kind === 'dep') return ac.sid ? sidLabel(ac.sid) : '';
  return starLabel(as, ac.star);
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
  stations: { apron: Record<string, Station>; delivery: Station; ground: { N: Station; S: Station }; approach: Station; departure: { N: Station; S: Station }; center: Station };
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
  airspaces: AirspaceVolume[];
  mva: { alt: number; poly: Vec[] }[];
  /** VFR: circuit altitude, CTR ceiling for VFR flights, and the routes from each reporting point to the field. */
  vfr?: { patternAlt: number; maxAlt: number; routes: Map<string, Vec[]> };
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
  fixes: Record<string, LatLon & { type?: FixType; elevation?: number }>;
  holds: Record<string, Hold>;
  entries: Record<string, Omit<Entry, 'fix'>>;
  transitions: Record<string, Omit<Transition, 'name'>>;
  sids: Record<string, Omit<Sid, 'name'>>;
  sidInitialFL: number;
  airspaces?: (Omit<AirspaceVolume, 'poly' | 'label'> & { poly: [number, number][]; label?: [number, number] })[];
  mva: { alt: number; poly: [number, number][] }[];
  vfr?: { patternAlt: number; maxAlt: number; routes: Record<string, [number, number][]> };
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
    fixInfo.set(name, { name, pos, type: p.type ?? 'wpt', elevation: p.elevation });
  }
  const check = (name: string, where: string) => {
    if (!fixes.has(name)) throw new Error(`Unknown fix ${name} in ${where}`);
  };
  const transitions = new Map<string, Transition>();
  for (const [name, t] of Object.entries(j.transitions)) {
    t.fixes.forEach((f) => check(f, name));
    if (t.starTo) check(t.starTo, name);
    // EDDN lists the entry separately from the legs that follow it.
    check(t.entry, name);
    const route = t.fixes[0] === t.entry ? t.fixes : [t.entry, ...t.fixes];
    transitions.set(name, { name, ...t, fixes: route });
  }
  const sids = new Map<string, Sid>();
  for (const [name, sd] of Object.entries(j.sids ?? {})) {
    sd.legs.forEach((l) => check(l.fix, name));
    if (!runways.has(sd.runway)) throw new Error(`Unknown runway ${sd.runway} in ${name}`);
    sids.set(name, { name, ...sd });
  }
  const holds = new Map<string, Hold>(Object.entries(j.holds));
  const entries = new Map<string, Entry>(Object.entries(j.entries).map(([fix, e]) => [fix, { fix, ...e }]));
  for (const r of runways.values()) {
    [r.faf.fix, r.missed.fix].forEach(f => check(f, r.id));
    const gate = r.missed.outboundDme;
    if (!gate) continue;
    const antenna = fixInfo.get(gate.station);
    if (antenna?.type !== 'dme' || !Number.isFinite(antenna.elevation) || !Number.isFinite(gate.nm) || gate.nm <= 0)
      throw new Error(`Invalid missed approach DME gate for ${r.id}`);
  }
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
    // Airspace polygons are published as lat/lon vertices.
    airspaces: (j.airspaces ?? []).map((a) => ({
      ...a,
      poly: a.poly.map(([lat, lon]) => proj({ lat, lon })),
      label: a.label ? proj({ lat: a.label[0], lon: a.label[1] }) : undefined,
    })),
    mva: j.mva.map((m) => ({ alt: m.alt, poly: m.poly.map(toVec) })),
    vfr: j.vfr && {
      patternAlt: j.vfr.patternAlt,
      maxAlt: j.vfr.maxAlt,
      routes: new Map(Object.entries(j.vfr.routes).map(([vrp, pts]) => [vrp, pts.map(([lat, lon]) => proj({ lat, lon }))])),
    },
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
