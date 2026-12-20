import { expect, it } from 'vitest';
import { gsAltitude } from '../src/sim/aircraft';
import { runwayFrame } from '../src/sim/airspace';
import { dirVec, norm360 } from '../src/sim/geo';
import { makeAircraft, makeWorld } from './helpers';

// Measure Tower's usable time from runway vacation to the next arrival at 6 NM.
function releaseWindow(config: string, waiting: number, parallel = false) {
  const w = makeWorld({ position: 'TWR', config });
  const runway = config === '26' ? '26R' : '08L';
  const r = w.airspace.runways.get(runway)!;
  const u = dirVec(r.course);
  const pos = (along: number, xte: number) => ({
    x: r.thr.x - along * u.x + xte * u.y,
    y: r.thr.y - along * u.y - xte * u.x,
  });
  const leader = makeAircraft({
    expectedRunway: runway, pos: pos(9, 0), alt: gsAltitude(r, 9), hdg: r.course, track: r.course,
    ias: 180, assignedSpeed: 180, lateral: { kind: 'loc', runway },
    approach: { runway, locCaptured: true, locEstablished: true, gsCaptured: true },
    local: { phase: 'LANDING', owner: 'TWR', stand: '', intersection: '', route: [] },
  });
  const heading = norm360(r.course + 180);
  const follower = makeAircraft({
    expectedRunway: runway, pos: pos(14, config === '26' ? 5 : -5), hdg: heading, track: heading,
    ias: 180, assignedSpeed: 180, lateral: { kind: 'heading', heading },
  });
  w.addAircraft(leader);
  w.addAircraft(follower);
  for (let i = 0; i < waiting; i++) {
    w.addAircraft(makeAircraft({
      kind: 'dep', expectedRunway: parallel ? w.arrivalRunways.find(id => id !== runway)! : runway,
      local: { phase: 'SHORT', owner: 'TWR', stand: '', intersection: '', route: [] },
    }));
  }
  let vacated = 0;
  let cutoff = 0;
  for (let i = 0; i < 650; i++) {
    w.step();
    if (!vacated && leader.local?.phase === 'VACATED') vacated = w.time;
    if (!cutoff && follower.approach?.locEstablished && runwayFrame(r, follower.pos).along < 6) cutoff = w.time;
    if (vacated && cutoff) return cutoff - vacated;
  }
  throw new Error('Follower never reached 6 NM final');
}

it.each(['26', '08'])('opens progressively larger departure windows on runway configuration %s', config => {
  const windows = [0, 1, 2, 3, 6].map(count => releaseWindow(config, count));
  expect(windows[1]).toBeGreaterThan(0);
  expect(windows[1]).toBeGreaterThan(windows[0]);
  expect(windows[2]).toBeGreaterThan(windows[1]);
  expect(windows[3]).toBeGreaterThan(windows[2]);
  expect(windows[3]).toBeGreaterThan(90);
  expect(windows[4]).toBe(windows[3]);
  expect(releaseWindow(config, 3, true)).toBe(windows[0]);
});
