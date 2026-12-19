import { describe, expect, it } from 'vitest';
import type { Transmission } from '../src/sim/world';
import { World } from '../src/sim/world';

/** Regression: accepting a flight (click, strip, Accept menu) before its pilot called used to cancel the check-in for good. */
describe('pilot check-in', () => {
  for (const kind of ['arr', 'dep'] as const) {
    it(`${kind === 'arr' ? 'an arrival' : 'a departure'} accepted before it calls still checks in`, () => {
      const w = new World({ seed: 7, meanInterval: kind === 'arr' ? 30 : 0, depInterval: kind === 'dep' ? 30 : 0 });
      const calls: Transmission[] = [];
      w.onTransmission((t) => t.from === 'PILOT' && calls.push(t));
      let id: string | null = null;
      for (let t = 0; t < 600 && !id; t++) {
        w.step(1);
        const ac = w.aircraft.find((a) => a.kind === kind && !a.onFrequency);
        if (ac) id = ac.id;
      }
      expect(id).not.toBeNull();
      w.assume(id!); // controller accepts the track early
      for (let t = 0; t < 90; t++) w.step(1);
      const ac = w.get(id!)!;
      expect(ac.onFrequency).toBe(true);
      expect(calls.some((c) => c.acId === id)).toBe(true);
      expect(w.issue(`${ac.callsign} H200`, null).ok).toBe(true);
    });
  }
});
