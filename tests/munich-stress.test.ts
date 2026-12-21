import { expect, it } from 'vitest';
import { World } from '../src/sim/world';
import { airborne } from '../src/sim/aerodrome';
import { checkSafety } from '../src/sim/separation';

it.each(['08', '26'])('sequences two hours on Munich parallel runways %s', config => {
  const w = new World({ position: 'DEL', seed: 39, living: true, config, meanInterval: 210, depInterval: 240 });
  const errors = new Set<string>();
  const runways = new Set<string>();
  w.onEvent(e => {
    if (e.kind === 'landed') runways.add(w.get(e.acId)!.expectedRunway);
    if (e.kind === 'collision' || e.kind === 'left') errors.add(e.text);
  });
  for (let t = 0; t < 7200; t++) {
    w.step();
    for (const a of w.aircraft) {
      if (!w.staffed(a) || !a.onFrequency || a.local?.pending) continue;
      if (a.local?.phase === 'REQUEST') expect(w.issue('CLR APR', a.id).ok).toBe(true);
    }
    if (t % 5 === 0) {
      const tracks = w.aircraft.filter(airborne).map(a => ({ ...a }));
      for (const [a,b] of checkSafety(tracks, w.airspace).los) errors.add(a.callsign + '/' + b.callsign);
    }
  }
  expect([...errors]).toEqual([]);
  expect(runways).toEqual(new Set(w.arrivalRunways));
  expect(w.score.departed).toBeGreaterThan(10);
  expect(w.score.landed).toBeGreaterThan(10);
}, 30000);
