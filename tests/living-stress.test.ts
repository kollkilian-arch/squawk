import { it, expect } from 'vitest';
Object.assign(globalThis, { SQUAWK_AIRPORT: 'EDDN' });
const { airborne } = await import('../src/sim/aerodrome');
const { checkSafety } = await import('../src/sim/separation');
const { World } = await import('../src/sim/world');

// APR does not exist at EDDN. This lets the AI work every position for a reproducible endurance run.
it.each([
  { config: '10', seed: 82, dir: 130 },
  { config: '28', seed: 24, dir: 240 },
])('runs three hours of mixed traffic on $config', ({ config, seed, dir }) => {
  const w = new World({ config, seed, wind: { dir, speed: 13 }, position: 'APR', living: true,
    realism: 'expert', meanInterval: 300, depInterval: 300, vfrInterval: 420 });
  const errors: string[] = [];
  const missions = new Set<string>();
  const exits = new Set<string>();
  w.onEvent(e => {
    if (['collision','left','los'].includes(e.kind)) errors.push(e.text);
    if (e.text.includes('left the control zone') && missions.has(e.acId)) exits.add(e.acId);
  });
  for (let t = 0; t < 10800; t++) {
    w.step();
    // Independently check AI pairs, which do not contribute to player penalties.
    if (t % 5 === 0) {
      const tracks = w.aircraft.filter(a => airborne(a) && !a.vfr).map(a => ({ ...a }));
      for (const [a, b] of checkSafety(tracks, w.airspace).los) errors.push(t + ' ' + a.callsign + '/' + b.callsign);
    }
    for (const a of w.aircraft) {
      if (!a.vfr?.exit) continue;
      missions.add(a.id);
      if (w.time - a.spawnTime > 1500) throw new Error('Stalled transit ' + a.callsign);
    }
  }
  expect(errors).toEqual([]);
  expect(exits.size).toBeGreaterThan(1);
  expect(w.score.landed).toBeGreaterThan(10);
  expect(w.score.departed).toBeGreaterThan(10);
}, 30000);
