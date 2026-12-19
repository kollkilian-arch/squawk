import { describe, expect, it } from 'vitest';
import airport from '../src/data/eddm/airport.json';
import { flFromAlt, loadAirspace, starLabel } from '../src/sim/airspace';
import { angleDiff, dist, pointInPolygon } from '../src/sim/geo';
import { World } from '../src/sim/world';
import { makeAircraft, makeWorld } from './helpers';

describe('EDDM AIP data', () => {
  it('runway geometry matches AD 2.12 (true bearing 083.40°/263.40°, 4000 m)', () => {
    const w = makeWorld();
    for (const [a, b] of w.airspace.runwayPairs) {
      expect(Math.abs(angleDiff(a.course, 83.4))).toBeLessThan(0.1);
      expect(Math.abs(angleDiff(b.course, 263.4))).toBeLessThan(0.1);
      expect(dist(a.thr, b.thr) * 1852).toBeGreaterThan(3950);
      expect(dist(a.thr, b.thr) * 1852).toBeLessThan(4050);
    }
  });

  it('FAFs lie on the extended centreline at the published distance', () => {
    const w = makeWorld();
    const cases: [string, string, number][] = [['26R', 'GUDEG', 11.0], ['26L', 'NELBI', 10.9], ['08L', 'MAGAT', 10.9], ['08R', 'BEGEN', 10.9]];
    for (const [rwy, fix, d] of cases) {
      expect(dist(w.airspace.runways.get(rwy)!.thr, w.airspace.fixes.get(fix)!)).toBeCloseTo(d, 1);
    }
  });

  it('every transition starts at its clearance limit and its legs are plausible', () => {
    const w = makeWorld();
    expect(w.airspace.transitions.size).toBe(8);
    for (const t of w.airspace.transitions.values()) {
      expect(t.fixes[0]).toBe(t.entry);
      for (let i = 1; i < t.fixes.length; i++) {
        const leg = dist(w.airspace.fixes.get(t.fixes[i - 1])!, w.airspace.fixes.get(t.fixes[i])!);
        expect(leg).toBeGreaterThan(3.5);
        expect(leg).toBeLessThan(21);
      }
    }
  });

  it('arrivals spawn upstream of the clearance limit, descending to its crossing level', () => {
    for (const config of ['26', '08']) {
      const w = new World({ seed: 3, config, meanInterval: 30 });
      const seen = new Set<string>();
      for (let t = 0; t < 1200; t++) {
        w.step(1);
        for (const a of w.aircraft) {
          if (seen.has(a.id)) continue;
          seen.add(a.id);
          const tr = w.airspace.transitions.get(a.star)!;
          expect(tr.config).toBe(config);
          const ent = w.airspace.entries.get(tr.entry)!;
          expect(a.clearedFL).toBe(tr.crossMaxFL ?? ent.crossMaxFL);
          expect(Math.round(flFromAlt(a.alt, w.qnh))).toBeGreaterThan(tr.crossMaxFL ?? ent.crossMaxFL);
        }
      }
      expect(seen.size).toBeGreaterThan(10);
    }
  });

  it('hands over to the Tower frequency of the runway (north 118.705 / south 120.505)', () => {
    const w = makeWorld();
    const msgs: string[] = [];
    w.onTransmission((t) => msgs.push(t.text));
    const a = makeAircraft({ callsign: 'DLH1' });
    a.approach = { runway: '26L', locCaptured: true, locEstablished: true, gsCaptured: true };
    w.addAircraft(a);
    w.transmit(a, [{ k: 'handoff', to: 'TWR' }]);
    expect(msgs[0]).toContain('Munich Tower 120.505');
  });

  it('flies the published missed approach 26R: straight ahead, right turn direct MIQ, hold as published', () => {
    const w = makeWorld();
    const rwy = w.airspace.runways.get('26R')!;
    const ac = makeAircraft({ pos: { ...rwy.thr }, alt: 1600, clearedAlt: 1600, hdg: rwy.course, track: rwy.course, ias: 150 });
    ac.approach = { runway: '26R', locCaptured: true, locEstablished: true, gsCaptured: false };
    w.addAircraft(ac);
    w.transmit(ac, [{ k: 'goAround' }]);
    let turnedRight = false;
    for (let t = 0; t < 900 && ac.lateral.kind !== 'hold'; t++) {
      const before = ac.hdg;
      w.step(1);
      if (ac.lateral.kind === 'direct' && angleDiff(before, ac.hdg) > 0.5) turnedRight = true;
    }
    expect(turnedRight).toBe(true);
    expect(ac.lateral.kind).toBe('hold');
    expect(ac.lateral.kind === 'hold' && ac.lateral.fix).toBe('MIQ');
    expect(ac.lateral.kind === 'hold' && ac.lateral.inbound).toBeCloseTo(83, 0); // 080° M + 3° E
    expect(ac.clearedAlt).toBe(5000);
  });
  it('publishes per-direction STARs with their crossing restrictions (AD 2 EDDM 3-1-2 / 3-1-4)', () => {
    const as = loadAirspace(airport);
    expect(as.transitions.get('ROKIL26')!.star).toBe('ROKIL1B');
    expect(as.transitions.get('ROKIL26')!.crossMaxFL).toBe(130);
    expect(as.transitions.get('ROKIL08')!.crossMaxFL).toBe(100);
    expect(as.transitions.get('LANDU08')!.maxIas).toBe(280);
    expect(starLabel(as, 'NAPSA08')).toBe('NAPSA 4A');
    for (const t of as.transitions.values()) expect(as.fixes.has(t.starTo!)).toBe(true);
  });

  it('includes the München CTR and TMA sectors around the airport', () => {
    const as = loadAirspace(airport);
    const ctr = as.airspaces.find((a) => a.kind === 'CTR')!;
    expect(pointInPolygon({ x: 0, y: 0 }, ctr.poly)).toBe(true);
    const tmaA = as.airspaces.find((a) => a.name === 'TMA A')!;
    expect(pointInPolygon({ x: 0, y: 0 }, tmaA.poly)).toBe(true);
    expect(as.airspaces.filter((a) => a.kind === 'TMA')).toHaveLength(5);
  });
});
