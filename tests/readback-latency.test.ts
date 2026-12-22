import { expect, it } from 'vitest';
import { World } from '../src/sim/world';

/** Regression: readbacks queued behind check-ins and repeat calls, so pilots answered after minutes. */
// Seed-sensitive: the worst readback ranges 13–23 s across seeds with the same code.
it('readbacks keep up with a controller typing a command every 8 s', () => {
  const w = new World({ seed: 8, position: 'APP', living: true, realism: 'standard' });
  const sent = new Map<string, number>();
  const lat: number[] = [];
  w.onTransmission((t) => {
    if (!t.acId) return;
    if (t.from === 'ATC') sent.set(t.acId, sent.get(t.acId) ?? w.time);
    else if (t.from === 'PILOT' && sent.has(t.acId)) lat.push(w.time - sent.get(t.acId)!), sent.delete(t.acId);
  });
  for (let i = 0; i < 1800; i++) {
    w.step();
    if (i % 8) continue;
    const mine = w.aircraft.filter((a) => w.staffed(a) && a.onFrequency && !a.local && a.control !== 'transferred');
    const ac = mine[(i / 8) % Math.max(1, mine.length)];
    if (ac) w.issue(`${ac.callsign} S${ac.ias > 230 ? 220 : 210}`, null);
  }
  expect(lat.length).toBeGreaterThan(100);
  expect(Math.max(...lat)).toBeLessThan(20);
}, 30000);
