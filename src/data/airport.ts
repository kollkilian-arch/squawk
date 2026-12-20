import eddmAirport from './eddm/airport.json';
import eddmOperations from './eddm/operations.json';
import eddmSurface from './eddm/surface.json';
import eddmTraffic from './traffic.json';
import eddnAirport from './eddn/airport.json';
import eddnOperations from './eddn/operations.json';
import eddnSurface from './eddn/surface.json';
import eddnTraffic from './eddn/traffic.json';

export const AIRPORTS = { EDDM: 'Munich', EDDN: 'Nuremberg' } as const;
export type Icao = keyof typeof AIRPORTS;

/** The airport this page plays, fixed at load: ?apt=EDDN, else Munich. Tests set globalThis.SQUAWK_AIRPORT first. */
function chosen(): Icao {
  const forced = (globalThis as { SQUAWK_AIRPORT?: string }).SQUAWK_AIRPORT;
  const asked = forced ?? (typeof location === 'undefined' ? '' : new URLSearchParams(location.search).get('apt') ?? '');
  return asked.toUpperCase() === 'EDDN' ? 'EDDN' : 'EDDM';
}
export const ICAO = chosen();
const nuremberg = ICAO === 'EDDN';

// Both data sets have the Munich shape; the casts keep the modules typed against it.
export const airportData = (nuremberg ? eddnAirport : eddmAirport) as unknown as typeof eddmAirport;
export const operations = (nuremberg ? eddnOperations : eddmOperations) as unknown as typeof eddmOperations;
export const surfaceData = (nuremberg ? eddnSurface : eddmSurface) as unknown as typeof eddmSurface;
export const trafficData = (nuremberg ? eddnTraffic : eddmTraffic) as unknown as typeof eddnTraffic;

/** Runway configurations, preferred (westerly) first. Object.keys would sort "10" before "28". */
export const CONFIGS: [string, string] = nuremberg ? ['28', '10'] : ['26', '08'];
export const RUNWAY_NAMES: Record<string, string> = nuremberg ? { '28': '28', '10': '10' } : { '26': '26L and 26R', '08': '08L and 08R' };
