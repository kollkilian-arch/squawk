import type { MissedTurn } from './airspace';
import type { Vec } from './geo';

export type WakeIcao = 'L' | 'M' | 'H' | 'J';
export type Recat = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface AircraftType {
  icao: string;
  wtc: WakeIcao;
  recat: Recat;
  climb: number; // ft/min
  descent: number; // ft/min
  app: number; // final approach speed, kt IAS
  minLow: number; // lowest acceptable IAS below FL100 when not established
  minHigh: number; // lowest acceptable IAS above FL100
}

export type LateralMode =
  | { kind: 'route'; fixes: string[]; index: number }
  | { kind: 'heading'; heading: number; turn?: 'L' | 'R' } // heading in degrees TRUE
  | { kind: 'direct'; fix: string; turn?: 'L' | 'R'; thenHold?: boolean; missedRunway?: string }
  /** inbound: course TRUE; null = take the track on arrival (unpublished hold). */
  | { kind: 'hold'; fix: string; entry?: 'direct' | 'parallel' | 'teardrop'; phase: 'toFix' | 'outbound' | 'inbound'; inbound: number | null; turn: 'L' | 'R'; timer: number }
  | { kind: 'loc'; runway: string }
  /** Runway track to the missed-approach turn, then direct to the hold. */
  | (MissedTurn & { kind: 'missed'; missedRunway?: string; heading: number; turn: 'L' | 'R'; fix: string });

/** Who controls the flight from the player's perspective. */
export type ControlState = 'incoming' | 'assumed' | 'transferred';

export interface Approach {
  warned?: boolean;
  runway: string;
  locCaptured: boolean;
  locEstablished: boolean;
  gsCaptured: boolean;
}

export interface Alerts {
  stca: boolean;
  los: boolean;
  msaw: boolean;
  wake: boolean;
}

export interface Aircraft {
  holdTime?: number;
  eat?: string;
  until?: number;
  miles?: number;
  expedite?: number;
  discretion?: boolean;
  crossing?: { fix: string; above: boolean; level: string };
  conditional?: { after: number; up: boolean; lateral: LateralMode; mag: number | null };
  fuelStage?: number;
  local?: import('./aerodrome').LocalFlight;
  id: string;
  callsign: string;
  tele: string; // telephony designator, e.g. "Lufthansa"
  flightId: string; // part after the ICAO prefix, e.g. "4AB"
  type: AircraftType;
  kind: 'arr' | 'dep';
  origin: string;
  dest: string;
  star: string; // RNAV transition, e.g. ROKIL26 ('' for departures)
  /** Departures: coded SID name, e.g. GIVMI6S. */
  sid: string | null;
  /** Departures: requested cruising level (FL). */
  rfl: number | null;
  /** Departures: still applying the SID speed limits (cancelled by any ATC speed instruction). */
  sidSpeeds: boolean;
  expectedRunway: string; // arrivals: expected landing runway; departures: departure runway
  squawk: string;

  pos: Vec;
  alt: number; // ft above MSL (QNH)
  hdg: number; // true
  ias: number;
  vs: number; // ft/min
  gs: number;
  track: number; // true

  lateral: LateralMode;
  clearedAlt: number; // ft MSL
  clearedIsFL: boolean;
  clearedFL: number | null; // FL value when clearedIsFL
  assignedSpeed: number | null;
  /** Speed restriction from the arrival route (e.g. MAX 250 KT at LANDU), cancelled by any ATC speed instruction. */
  speedLimit: number | null;
  assignedHeadingMag: number | null; // for strip/label display
  approach: Approach | null;

  control: ControlState;
  onFrequency: boolean;
  /** Sim time when the pilot checks in on your frequency; null once checked in. Independent of `control`, so a flight you accepted early still calls. */
  contactAt: number | null;
  lastContactCall: number;
  spawnTime: number;
  transferredAt: number | null;
  alerts: Alerts;
  done: null | 'landed' | 'left';
  /** VFR flights: the reporting point they enter or leave by ('' for circuit traffic), and touch-and-goes still to fly. */
  vfr?: { vrp: string; circuits: number; exit?: string; mission?: 'TRANSIT' | 'RESCUE' | 'POLICE' };
  crew?: { delay: number; mistaken?: boolean; request?: string };
  emergency?: { reason: string; severity: 'PAN PAN' | 'MAYDAY'; services?: boolean; priority?: boolean };
}
