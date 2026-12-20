import { describe, it, expect } from 'vitest';
import rules from '../src/data/eddm/operations.json';
import traffic from '../src/data/traffic.json';
import { World } from '../src/sim/world';
import { AIRCRAFT_TYPES as types } from '../src/sim/traffic';
import { apronEntries, layout } from '../src/sim/surface';
import { assignStand, parkingPools, profile } from '../src/sim/parking';
import type { Aircraft } from '../src/sim/types';

const w = new World({ spawn: false });
function flight(airline: string, icao: string) {
  const ac = w.traffic.place(w.traffic.randomSpec([])!, 0, [], 1013)!;
  ac.callsign = airline + '123';
  ac.type = types[icao];
  return ac;
}

describe('Munich ground procedures', () => {
  for (const r of w.airspace.runways.values()) {
    it('uses the correct apron entries on ' + r.id, () => {
      const north = r.id === '08L' || r.id === '26R';
      const east = r.id.startsWith('08');
      for (const airline of traffic.airlines)
        for (const icao of new Set(airline.types)) {
          const ac = flight(airline.icao, icao);
          const m = layout(r, ac.type);
          const tier = parkingPools(ac)[0];
          const stands = m.stands.filter((s) => tier.includes(s.name));
          expect(stands.length, airline.icao + ' ' + icao).toBe(tier.length);
          for (const s of stands) {
            // Terminal 1 stands are numbered 1xx, plus 99 on the new north wing.
            const t1 = s.name.startsWith('1') || s.name === '99';
            const base = north ? (t1 ? 1 : 3) : t1 ? 5 : 7;
            const gate = (out: boolean) =>
              (north ? 'N' : 'S') + (base + Number(out !== east && !(base === 1 && profile(ac.type).span > 52)));
            expect(s.departure.map((p) => apronEntries.get(p)).filter(Boolean), s.name).toEqual([gate(true)]);
            expect(s.arrival.map((p) => apronEntries.get(p)).filter(Boolean), s.name).toEqual([gate(false)]);
            expect(s.outbound).toContain(gate(true));
            expect(s.inbound).toContain(gate(false));
            if (profile(ac.type).span > 52) {
              expect([...s.inbound, ...s.outbound]).not.toContain('N2');
              expect([...s.inbound, ...s.outbound]).not.toContain('C4');
            }
          }
        }
    });
  }
  it.each([
    ['A388', 'A1', 'A10'],
    ['A320', 'A3', 'A8'],
    ['DH8D', 'A6', 'A5'],
    ['C56X', 'A4', 'A5'],
  ])('uses %s departure intersection and arrival turnoff', (icao, hold, exit) => {
    const m = layout(w.airspace.runways.get('08L')!, types[icao]);
    expect([m.holdName, m.exitName]).toEqual([hold, exit]);
    expect(m.lineup.length).toBeGreaterThan(1);
    expect(m.rollout.at(-1)).toBe(m.exit);
  });
  it.each([
    ['UAE', 'A388', 't1Super'],
    ['DLH', 'A388', 't2Super'],
    ['UAL', 'B789', 't2Heavy'],
    ['QTR', 'B77W', 't1Heavy'],
    ['CLH', 'CRJ9', 't2Regional'],
    ['THY', 'B738', 't1Contact'],
    ['DLH', 'A320', 't2Contact'],
    ['SAS', 'A320', 't1Contact'],
    ['DXX', 'C56X', 'business'],
  ] as const)('assigns %s %s to %s', (airline, icao, pool) => {
    const ac = flight(airline, icao);
    const stands = layout(w.airspace.runways.get('26L')!, ac.type).stands;
    const selected = assignStand(ac, stands, [], w.rng)!;
    expect(rules.standPools[pool]).toContain(selected.name);
  });
  it('keeps alternate and physically overlapping stands blocked across runway systems', () => {
    const ac = flight('UAE', 'A388');
    const m = layout(w.airspace.runways.get('26L')!, ac.type);
    const other = flight('QTR', 'B77W');
    other.local = { phase: 'STAND', stand: '113A', intersection: 'A1', route: [] };
    expect(assignStand(ac, m.stands, [other], w.rng)).toBeUndefined();
    other.local.stand = '112';
    other.local.standPos = layout(w.airspace.runways.get('26R')!, types.A320).stands.find((s) => s.name === '112')!.pos;
    expect(assignStand(ac, m.stands, [other], w.rng)).toBeUndefined();
  });
  it.each(['dep', 'arr'])('supports separate apron and ground clearances for %s', (kind) => {
    const game = new World({ station: 'GRD', seed: 39, meanInterval: kind === 'arr' ? 100 : 0, depInterval: kind === 'dep' ? 100 : 0 });
    for (let i = 0; i < 15; i++) game.step();
    game.spawnEnabled = false;
    const ac = game.aircraft[0];
    const issue = (cmd: string, phase: NonNullable<Aircraft['local']>['phase']) => {
      expect(game.issue(cmd, ac.id).ok).toBe(true);
      for (let i = 0; i < 1200 && ac.local!.phase !== phase; i++) game.step();
      expect(ac.local!.phase).toBe(phase);
    };
    if (kind === 'dep') issue('PUSH', 'READY');
    issue('ENTRY', 'ENTRY');
    expect(apronEntries.get(ac.pos)).toBe(ac.local!.entry);
    expect(ac.gs).toBe(0);
    issue('TAXI', kind === 'dep' ? 'HOLDING' : 'DONE');
  });
});
