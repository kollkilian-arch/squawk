import { describe, expect, it } from 'vitest';
import { localActions, nextStation } from '../src/sim/aerodrome';
import { World } from '../src/sim/world';
import { makeAircraft, makeWorld } from './helpers';

describe('next frequency notes', () => {
  it('sends radar arrivals to their runway tower and departures to the centre', () => {
    const w = makeWorld();
    const arr = makeAircraft({ kind: 'arr', expectedRunway: '26L' });
    expect(nextStation(arr, w)).toEqual({ unit: 'TWR', station: w.airspace.runways.get('26L')!.tower });
    const dep = makeAircraft({ kind: 'dep', expectedRunway: '26R' });
    expect(nextStation(dep, w)?.unit).toBe('CTR');
    expect(nextStation({ ...dep, control: 'transferred' }, w)).toBeUndefined();
  });

  it('agrees with the frequency the controller says in the handoff', () => {
    // Simulate 90 minutes with AI neighbors to exercise the entire departure handoff chain.
    const w = new World({ seed: 11, station: 'ALL', position: 'APP', meanInterval: 60, depInterval: 40 });
    const seen = new Set<string>();
    for (let i = 0; i < 5400; i++) {
      w.step();
      if (i % 20) continue;
      for (const ac of w.aircraft.filter((a) => a.local && !a.done)) {
        const next = nextStation(ac, w);
        const contact = localActions(ac).find(([key]) => ['APR', 'GRD', 'TWR', 'DEP', 'APP'].includes(key))?.[0];
        if (contact) expect(next?.unit).toBe(contact);
        if (!next || !['APR', 'GRD', 'TWR', 'DEP', 'APP'].includes(next.unit)) continue;
        seen.add(next.unit);
        expect(w.local!.instruction(ac, next.unit).text).toContain(next.station.freq);
      }
    }
    // The sample covers the whole chain on the ground.
    expect([...seen].sort()).toEqual(expect.arrayContaining(['APR', 'DEP', 'GRD', 'TWR']));
  }, 30000);
});
