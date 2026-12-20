import { expect, it } from 'vitest';
import { dirVec } from '../src/sim/geo';
import { runwayStatus } from '../src/sim/runway-status';
import { makeAircraft, makeWorld } from './helpers';

const { runways } = makeWorld().airspace;
function final(id: string, miles: number, gs = 180) {
  const r = runways.get(id)!;
  const u = dirVec(r.course);
  return makeAircraft({
    expectedRunway: id,
    pos: { x: r.thr.x - miles * u.x, y: r.thr.y - miles * u.y },
    track: r.course,
    gs,
    lateral: { kind: 'loc', runway: id },
    approach: { runway: id, locCaptured: true, locEstablished: true, gsCaptured: true },
  });
}

it.each(['26R', '26L', '08L', '08R'])('tracks the nearest established arrival on %s before the Tower handoff', id => {
  const r = runways.get(id)!;
  const other = final(id.endsWith('R') ? id.slice(0, 2) + 'L' : id.slice(0, 2) + 'R', 3);
  const intercept = final(id, 4);
  intercept.approach!.locEstablished = false;
  const first = final(id, 9);
  const second = final(id, 13);
  const next = () => runwayStatus(r, runways.get(r.opposite)!, [second, first, intercept, other]).nextArrival;
  expect(next()?.callsign).toBe(first.callsign);
  expect(next()?.distanceNm).toBeCloseTo(9);
  expect(next()?.thresholdSeconds).toBe(180);
  expect(next()?.releaseSeconds).toBe(60);
  first.local = { owner: 'TWR', phase: 'MISSED', route: [], stand: '', intersection: '' };
  expect(next()?.callsign).toBe(second.callsign);
  second.done = 'left';
  expect(next()).toBeNull();
});

it('keeps the runway alert and closes the departure countdown on short final', () => {
  const r = runways.get('26R')!;
  const lined = makeAircraft({
    kind: 'dep',
    local: { phase: 'LINED', owner: 'TWR', route: [], stand: '', intersection: '' },
  });
  const a = final(r.id, 1.5);
  a.local = { phase: 'LANDING', owner: 'TWR', route: [], stand: '', intersection: '' };
  const status = runwayStatus(r, runways.get(r.opposite)!, [lined, a]);
  expect(status.state).toBe('CONFLICT');
  expect(status.nextArrival?.releaseSeconds).toBe(0);
  expect(status.nextArrival?.thresholdSeconds).toBe(30);
});

it('updates with closing speed and suppresses estimates without a valid inbound speed', () => {
  const r = runways.get('08L')!;
  const a = final(r.id, 10, 120);
  const next = () => runwayStatus(r, runways.get(r.opposite)!, [a]).nextArrival;
  expect(next()?.releaseSeconds).toBe(120);
  a.gs = 0;
  expect(next()?.releaseSeconds).toBeNull();
  expect(next()?.thresholdSeconds).toBeNull();
});
