import { expect, it } from 'vitest';
Object.assign(globalThis, { SQUAWK_AIRPORT: 'EDDN' });
const { makeAircraft, makeWorld } = await import('./helpers');
const { holdAt, targetSpeed } = await import('../src/sim/aircraft');
const { unableReason } = await import('../src/sim/pilot');

it.each(['DODAS','LETKU','PIVIR','UPALA'])('keeps the charted 230 kt limit at %s above FL140', fix => {
  const w = makeWorld();
  const ac = makeAircraft({ lateral: holdAt(w.airspace, fix, 'outbound'), alt: 15000, assignedSpeed: 260 });
  expect(targetSpeed(ac, w, null)).toBe(230);
  expect(unableReason(ac, { k: 'speed', kt: 250 }, w)).toContain('holding maximum 230');
});
