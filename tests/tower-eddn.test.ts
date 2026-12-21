import { expect, it, vi } from 'vitest';
Object.assign(globalThis, { SQUAWK_AIRPORT: 'EDDN' });
const { makeAircraft, makeWorld } = await import('./helpers');
const { layout, connectors } = await import('../src/sim/surface');
const { finalOrder } = await import('../src/game/tower-board');

const tower = () => makeWorld({ station: 'TWR', living: true, config: '28', emergencies: 'off' });

it('keeps an extended touch-and-go out of the timed order while a jet misses its exit', () => {
  const w = tower();
  const r = w.airspace.runways.get('28')!;
  const jet = makeAircraft({ expectedRunway: r.id });
  const map = layout(r, jet.type);
  jet.pos = map.rollout[0];
  jet.local = { phase: 'ROLLOUT', owner: 'TWR', stand: '', route: [...map.rollout], intersection: map.exitName };
  w.addAircraft(jet);
  const dep = makeAircraft({ kind: 'dep', expectedRunway: r.id, pos: map.exit });
  dep.local = { phase: 'SHORT', owner: 'TWR', stand: '', route: [], intersection: map.exitName };
  w.addAircraft(dep);
  const light = makeAircraft({ expectedRunway: r.id, vfr: { vrp: 'NOVEMBER', circuits: 1 } });
  light.local = { phase: 'DOWNWIND', owner: 'TWR', stand: '', route: [], intersection: '', extended: true };
  w.addAircraft(light);
  w.tower.checkExit(jet);
  expect(jet.local.alternateExit).toBeTruthy();
  expect(jet.local.route.at(-1)).not.toBe(map.exit);
  expect(finalOrder(w, r.id)[0]).toMatchObject({ label: 'EXTENDED T&G', eta: undefined });
  light.local.extended = false;
  expect(finalOrder(w, r.id)[0].eta).toBeGreaterThan(0);
});

it('stays on the runway when every later exit is blocked and resumes once clear', () => {
  const w = tower();
  const r = w.airspace.runways.get('28')!;
  const jet = makeAircraft({ expectedRunway: r.id });
  const map = layout(r, jet.type);
  jet.local = { phase: 'ROLLOUT', owner: 'TWR', stand: '', route: [...map.rollout], intersection: map.exitName };
  w.addAircraft(jet);
  const blockers = connectors(r).map(name => {
    const ac = makeAircraft({ kind: 'dep', expectedRunway: r.id, pos: layout(r, jet.type, name).exit });
    ac.local = { phase: 'SHORT', owner: 'TWR', stand: '', route: [], intersection: name };
    w.addAircraft(ac);
    return ac;
  });
  w.tower.checkExit(jet);
  expect(jet.local.blockedExit).toBe(true);
  for (const ac of blockers) ac.done = 'left';
  w.tower.checkExit(jet);
  expect(jet.local.blockedExit).toBe(false);
});

it('retains the assigned entry on timeout and does not penalize an instructed go-around', () => {
  const w = tower();
  vi.spyOn(w.tower['rng'], 'next').mockReturnValue(0);
  w.spawnEnabled = true;
  for (let i = 0; i < 15; i++) w.step();
  w.spawnEnabled = false;
  const a = w.aircraft.find(a => a.local?.offer)!;
  const original = a.local!.intersection;
  const arrival = w.aircraft.find(a => a.kind === 'arr')!;
  const points = w.score.points;
  expect(w.issue('GA', arrival.id).ok).toBe(true);
  for (let i = 0; i < 46; i++) w.step();
  expect(w.score.goArounds).toBe(1);
  expect(w.score.points).toBe(points);
  expect(a.local!.offer).toBeUndefined();
  expect(a.local!.intersection).toBe(original);
  expect(a.local!.phase).toBe('SHORT');
});

it('runs a full hour of Tower with AI neighbors and intersection departures', async () => {
  const { towerHour } = await import('./tower-session');
  towerHour(makeWorld({ seed: 42, position: 'TWR', living: true, spawn: true, config: '28',
    meanInterval: 300, depInterval: 300, vfrInterval: 900 }));
}, 15000);

it('rejects a shortened departure when the mapped takeoff distance is insufficient', () => {
  const w = makeWorld({ position: 'TWR', living: true, config: '28', meanInterval: 0, spawn: true });
  for (let i = 0; i < 900 && !w.aircraft.some(a => a.local?.phase === 'READY'); i++) w.step();
  const a = w.aircraft.find(a => a.local?.phase === 'READY')!;
  expect(w.local!.plan(a, 'TAXI', ['TO', 'POINT', 'D'])).toMatch(/Insufficient runway/);
});
