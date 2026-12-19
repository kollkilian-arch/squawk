import { describe, it, expect } from 'vitest';
import { World } from '../src/sim/world';
import { AIRCRAFT_TYPES as types } from '../src/sim/traffic';
import { layout, surface } from '../src/sim/surface';
import { runwayFrame } from '../src/sim/airspace';
import { dist, type Vec } from '../src/sim/geo';
import { groundPath } from '../src/sim/aerodrome';

describe('EDDM surface', () => {
  const as = new World().airspace;
  const links = new Map<Vec, Set<Vec>>();
  for (const { path } of [...surface.parking, ...surface.taxiways]) {
    path.forEach((p, i) => {
      if (!links.has(p)) links.set(p, new Set());
      if (i > 0) {
        links.get(p)!.add(path[i - 1]);
        links.get(path[i - 1])!.add(p);
      }
    });
  }
  function mapped(route: Vec[]) {
    return route.every((p, i) => !i || links.get(route[i - 1])?.has(p));
  }

  it('retains the airport footprint and display-only parking lines', () => {
    expect(surface.aprons.map((a) => a.name)).toEqual(expect.arrayContaining(['Ramp1', 'Ramp2', 'Ramp3']));
    expect(surface.buildings.map((b) => b.name)).toContain('Terminal 2 Satellit');
    expect(surface.parking.filter((s) => s.name)).toHaveLength(195);
    expect(surface.taxiways).toHaveLength(603);
    for (const a of [...surface.aprons, ...surface.buildings]) for (const ring of a.rings) expect(ring[0]).toBe(ring.at(-1));
  });

  it.each([
    ['08L', 'A3', 'A8'],
    ['08R', 'B3', 'B7'],
    ['26L', 'B13', 'B8'],
    ['26R', 'A13', 'A9'],
  ])('routes all assigned stands along mapped edges for %s', (id, entry, exit) => {
    const r = as.runways.get(id)!;
    const m = layout(r, types.A320);
    expect(m.stands.length).toBeGreaterThan(140);
    expect(m.holdName).toBe(entry);
    expect(m.exitName).toBe(exit);
    expect(mapped([m.hold, ...m.lineup])).toBe(true);
    expect(mapped(m.rollout)).toBe(true);
    expect(m.rollout.at(-1)).toBe(m.exit);
    expect(dist(m.lineup.at(-1)!, r.thr)).toBeLessThan(0.14);
    expect(Math.abs(runwayFrame(r, m.rollout[0]).xte)).toBeLessThan(0.01);
    expect(runwayFrame(r, m.rollout[0]).along).toBeLessThan(-0.82);
    for (const s of m.stands) {
      expect(mapped([s.pos, ...s.push, ...s.departure]), s.name).toBe(true);
      expect(mapped([m.exit, ...s.arrival]), s.name).toBe(true);
      expect(s.arrival.at(-1)).toBe(s.pos);
      expect(s.departure.at(-1)).toBe(m.hold);
      expect(s.inbound[0]).toBe(exit);
      expect(s.outbound.at(-1)).toBe(entry);
    }
  });

  it('shares stands across runway configurations without moving them', () => {
    const east = layout(as.runways.get('08R')!, types.C56X);
    const west = layout(as.runways.get('26R')!, types.C56X);
    expect(east.stands).toHaveLength(183);
    for (const s of east.stands) expect(west.stands.find((t) => t.name === s.name)?.pos).toBe(s.pos);
  });

  it('blocks intersecting routes during readback even across different runways', () => {
    const w = new World({ station: 'GRD', spawn: false });
    for (const id of ['26R', '26L']) {
      const ac = w.traffic.place(w.traffic.randomSpec(w.aircraft)!, w.time, w.aircraft, w.qnh)!;
      ac.expectedRunway = id;
      w.local!.enter(ac);
    }
    const [a, b] = w.aircraft;
    const north = w.airspace.runways.get('26R')!;
    const south = w.airspace.runways.get('26L')!;
    a.local!.stand = '207B';
    const route = new Set(groundPath(a, north));
    const conflict = layout(south, b.type).stands.find((s) => s.name !== '207B' && s.arrival.some((p) => route.has(p)))!;
    b.local!.stand = conflict.name;
    for (let i = 0; i < 20; i++) w.step();
    expect(w.issue('TAXI', a.id).ok).toBe(true);
    expect(w.issue('TAXI', b.id).error).toContain(a.callsign);
    b.local!.stand = layout(south, b.type).stands.find((s) => s.arrival.every((p) => !route.has(p)))!.name;
    expect(w.issue('TAXI', b.id).ok).toBe(true);
  });
});
