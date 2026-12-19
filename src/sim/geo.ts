/** Local flat-earth geometry. Units: nautical miles, x = east, y = north, angles in degrees true. */
export interface Vec {
  x: number;
  y: number;
}

export const DEG = Math.PI / 180;

export function norm360(a: number): number {
  return ((a % 360) + 360) % 360;
}

/** Signed shortest angle from a to b, in (-180, 180]. Positive = clockwise (right turn). */
export function angleDiff(a: number, b: number): number {
  let d = norm360(b - a);
  if (d > 180) d -= 360;
  return d;
}

export function bearing(from: Vec, to: Vec): number {
  return norm360(Math.atan2(to.x - from.x, to.y - from.y) / DEG);
}

export function dist(a: Vec, b: Vec): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function dirVec(hdg: number): Vec {
  return { x: Math.sin(hdg * DEG), y: Math.cos(hdg * DEG) };
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export interface LatLon {
  lat: number;
  lon: number;
}

export function makeProjection(origin: LatLon) {
  const k = Math.cos(origin.lat * DEG);
  return (p: LatLon): Vec => ({ x: (p.lon - origin.lon) * 60 * k, y: (p.lat - origin.lat) * 60 });
}

export function pointInPolygon(p: Vec, poly: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Standard-rate (3°/s) turn radius in NM for a given ground speed in kt. */
export function turnRadius(gs: number): number {
  return gs / (3600 * 3 * DEG);
}
