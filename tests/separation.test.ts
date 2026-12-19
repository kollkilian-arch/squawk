import { describe, expect, it } from 'vitest';
import { checkSafety, RECAT_EU, stcaConflict, wakeMinimum } from '../src/sim/separation';
import { AIRCRAFT_TYPES } from '../src/sim/traffic';
import { World } from '../src/sim/world';
import { makeAircraft, makeWorld } from './helpers';

describe('RECAT-EU', () => {
  it('uses the published pair minima', () => {
    expect(wakeMinimum('A', 'F')).toBe(8);
    expect(wakeMinimum('B', 'D')).toBe(4);
    expect(wakeMinimum('D', 'D')).toBe(3);
    expect(wakeMinimum('F', 'A')).toBe(3);
    expect(RECAT_EU.C.E).toBe(4);
  });
});

describe('separation', () => {
  it('flags loss of separation below 3 NM / 1000 ft', () => {
    const w = makeWorld();
    const a = makeAircraft({ pos: { x: 0, y: 20 }, alt: 6000 });
    const b = makeAircraft({ pos: { x: 2, y: 20 }, alt: 6500 });
    const c = makeAircraft({ pos: { x: 2, y: 25 }, alt: 7000 });
    const res = checkSafety([a, b, c], w.airspace);
    expect(res.los).toHaveLength(1);
    expect(a.alerts.los && b.alerts.los).toBe(true);
    expect(c.alerts.los).toBe(false);
  });

  it('accepts 1000 ft vertical separation at the same position', () => {
    const w = makeWorld();
    const a = makeAircraft({ pos: { x: 0, y: 20 }, alt: 6000 });
    const b = makeAircraft({ pos: { x: 0, y: 20 }, alt: 7000 });
    expect(checkSafety([a, b], w.airspace).los).toHaveLength(0);
  });

  it('predicts head-on conflicts with STCA', () => {
    const a = makeAircraft({ pos: { x: -6, y: 20 }, track: 90, gs: 250, alt: 6000 });
    const b = makeAircraft({ pos: { x: 6, y: 20 }, track: 270, gs: 250, alt: 6000 });
    expect(stcaConflict(a, b)).toBe(true);
    const c = makeAircraft({ pos: { x: 6, y: 30 }, track: 270, gs: 250, alt: 6000 });
    expect(stcaConflict(a, c)).toBe(false);
  });

  it('flags wake infringement on the same final', () => {
    const w = makeWorld();
    const rwy = w.airspace.runways.get('26R')!;
    const c = (rwy.course * Math.PI) / 180;
    const at = (d: number) => ({ x: rwy.thr.x - Math.sin(c) * d, y: rwy.thr.y - Math.cos(c) * d });
    const appr = () => ({ runway: '26R', locCaptured: true, locEstablished: true, gsCaptured: true });
    const leader = makeAircraft({ type: AIRCRAFT_TYPES.A388, pos: at(6), alt: 3400, approach: appr() });
    const follower = makeAircraft({ type: AIRCRAFT_TYPES.A320, pos: at(10.5), alt: 4800, approach: appr() });
    const res = checkSafety([leader, follower], w.airspace);
    expect(res.wake).toHaveLength(1);
    expect(res.wake[0].required).toBe(5);
    expect(res.los).toHaveLength(0);
  });

  it('allows independent parallel approaches', () => {
    const w = makeWorld();
    const r = w.airspace.runways.get('26R')!;
    const l = w.airspace.runways.get('26L')!;
    const c = (r.course * Math.PI) / 180;
    const at = (thr: { x: number; y: number }) => ({ x: thr.x - Math.sin(c) * 10, y: thr.y - Math.cos(c) * 10 });
    const a = makeAircraft({ pos: at(r.thr), alt: 4500, approach: { runway: '26R', locCaptured: true, locEstablished: true, gsCaptured: true } });
    const b = makeAircraft({ pos: at(l.thr), alt: 4500, approach: { runway: '26L', locCaptured: true, locEstablished: true, gsCaptured: true } });
    expect(checkSafety([a, b], w.airspace).los).toHaveLength(0);
  });

  it('raises MSAW below the minimum vectoring altitude', () => {
    const w = makeWorld();
    const a = makeAircraft({ pos: { x: 0, y: -25 }, alt: 4000 }); // 5000 ft sector
    expect(checkSafety([a], w.airspace).msaw).toHaveLength(1);
  });
});

describe('scenario', () => {
  it('runs 30 sim-minutes headless deterministically', () => {
    const run = () => {
      const w = new World({ seed: 7 });
      for (let t = 0; t < 1800; t++) w.step(1);
      return { score: w.score, n: w.aircraft.length, cs: w.aircraft.map((a) => a.callsign).join() };
    };
    const a = run();
    const b = run();
    expect(a).toEqual(b);
    expect(a.n).toBeGreaterThan(3);
  });
});

