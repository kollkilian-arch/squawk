import { AIRCRAFT_TYPES } from '../src/sim/traffic';
import type { Aircraft } from '../src/sim/types';
import { World } from '../src/sim/world';

let n = 0;

export function makeWorld(extra: Partial<ConstructorParameters<typeof World>[0]> = {}) {
  return new World({ seed: 42, spawn: false, qnh: 1013, wind: { dir: 260, speed: 0 }, ...extra });
}

export function makeAircraft(overrides: Partial<Aircraft> = {}): Aircraft {
  const callsign = overrides.callsign ?? `TST${++n}`;
  return {
    id: `${callsign}-${n}`,
    callsign,
    tele: 'Test',
    flightId: callsign.slice(3),
    type: AIRCRAFT_TYPES.A320,
    kind: 'arr',
    origin: 'EGLL',
    dest: 'EDDM',
    star: 'ROKIL26',
    sid: null,
    rfl: null,
    sidSpeeds: false,
    expectedRunway: '26R',
    squawk: '1234',
    pos: { x: 20, y: 0 },
    alt: 5000,
    hdg: 270,
    ias: 220,
    vs: 0,
    gs: 220,
    track: 270,
    lateral: { kind: 'heading', heading: 270 },
    clearedAlt: 5000,
    clearedIsFL: false,
    clearedFL: null,
    assignedSpeed: null,
    speedLimit: null,
    assignedHeadingMag: null,
    approach: null,
    control: 'assumed',
    onFrequency: true,
    contactAt: null,
    lastContactCall: 0,
    spawnTime: 0,
    transferredAt: null,
    alerts: { stca: false, los: false, msaw: false, wake: false },
    done: null,
    ...overrides,
  };
}
