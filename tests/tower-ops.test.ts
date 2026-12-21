import { expect, it, vi } from 'vitest';
import { makeAircraft, makeWorld } from './helpers';
import { layout, runwayAccess } from '../src/sim/surface';
import { departureTimes, vacation } from '../src/game/tower-board';

function setup() {
  const w = makeWorld({ position: 'TWR', living: true, config: '26', emergencies: 'regular' });
  const a = makeAircraft({ kind: 'dep', onFrequency: true, gs: 0 });
  const r = w.airspace.runways.get(a.expectedRunway)!;
  const map = layout(r, a.type);
  a.pos = map.hold;
  a.alt = r.elevation;
  a.local = { phase: 'SHORT', owner: 'TWR', linked: true, route: [], stand: '', intersection: map.holdName };
  w.addAircraft(a);
  return { w, a, r, map };
}

it('coordinates a release, waits for reply and protects both directions of just one strip', () => {
  const { w, a, r } = setup();
  w.tower.request('release', r.id, a);
  w.tower.request('spacing', '26L');
  expect(w.issue('TO', a.id).error).toContain('requested');
  for (let i = 0; i < 5; i++) w.step();
  expect(w.tower.tickets.get('release26R')?.state).toBe('approved');
  expect(w.controllers!['departureGapNm']('26L')).toBe(18);
  w.ops!.inspections.set(r.opposite, 60);
  w.step();
  expect(w.tower.tickets.has('release26R')).toBe(false);
  expect(w.issue('LUAW', a.id).error).toContain('closed');
  expect(w.tower.closed('26L')).toBe(0);
  expect(w.tower.tickets.get('spacing26L')?.state).toBe('approved');
  for (let i = 0; i < 300; i++) w.step();
  expect(w.tower.tickets.size).toBe(0);
});

it('stops a rejected departure, removes it and waits for inspection', () => {
  const { w, a, r } = setup();
  vi.spyOn(w.tower['disruptions'], 'next').mockReturnValue(0);
  const t = departureTimes(w, a);
  expect(t.entry[0]).toBeGreaterThan(0);
  expect(t.roll[1]).toBeGreaterThan(t.roll[0]);
  expect(w.issue('TO', a.id).ok).toBe(true);
  for (let i = 0; i < 150 && !a.local?.rejected; i++) w.step();
  expect(a.local?.rejected).toBe(true);
  for (let i = 0; i < 25; i++) w.step();
  expect(a.gs).toBe(0);
  expect(w.tower.closed(r.opposite)).toBeGreaterThan(w.time);
  for (let i = 0; i < 90; i++) w.step();
  expect(w.get(a.id)).toBeFalsy();
  expect(w.tower.closed(r.id)).toBeGreaterThan(w.time);
  for (let i = 0; i < 40; i++) w.step();
  expect(w.tower.closed(r.id)).toBe(0);
  expect(w.score.departed).toBe(0);
});

it('replans a missed exit with a reachable stand and recalculates vacation', () => {
  const { w, a, r, map } = setup();
  a.kind = 'arr';
  a.pos = map.rollout[0];
  a.gs = 30;
  Object.assign(a.local!, { phase: 'ROLLOUT', stand: map.stands[0].name, intersection: map.exitName, route: [...map.rollout] });
  const before = vacation(w, a);
  vi.spyOn(w.tower['disruptions'], 'next').mockReturnValue(0);
  w.tower.checkExit(a);
  const f = a.local!;
  expect(f.intersection).not.toBe(map.exitName);
  const next = layout(r, a.type, f.alternateExit);
  expect(next.stands.some(s => s.name === f.stand)).toBe(true);
  expect(f.route.at(-1)).toBe(next.exit);
  expect(vacation(w, a)[1]).toBeGreaterThan(before[1]);
});

it('carries a Ground request through the taxi preview, readback and movement', () => {
  const w = makeWorld({ position: 'TWR', living: true, config: '26', spawn: true, meanInterval: 0, depInterval: 300 });
  vi.spyOn(w.tower['rng'], 'next').mockReturnValue(0);
  for (let i = 0; i < 1800 && !w.aircraft.some(a => a.local?.offer); i++) w.step();
  const a = w.aircraft.find(a => a.local?.offer)!;
  const name = a.local!.offer!.name;
  const r = w.airspace.runways.get(a.expectedRunway)!;
  const hold = runwayAccess(r, name)!.hold;
  w.tower.answer(a, true);
  const result = w.local!.prepare(a, ['TAXI']);
  if (typeof result === 'string') throw Error(result);
  expect(result.instruction.text).toContain(name);
  expect(w.local!.previewRoute(a, 'TAXI', result.plan).at(-1)).toBe(hold);
  const radio: string[] = [];
  w.onTransmission(t => { if (t.callsign === a.callsign && t.from === 'PILOT') radio.push(t.text); });
  for (let i = 0; i < 900 && a.local!.phase !== 'SHORT'; i++) w.step();
  expect(a.pos).toBe(hold);
  expect(a.local!.intersection).toBe(name);
  expect(radio.some(text => text.includes(name))).toBe(true);
});

it('runs a full hour of Tower with AI neighbors and intersection departures', async () => {
  const { towerHour } = await import('./tower-session');
  towerHour(makeWorld({ seed: 42, position: 'TWR', living: true, spawn: true, config: '26',
    meanInterval: 300, depInterval: 300, vfrInterval: 900 }));
}, 15000);

it('withdraws coordination on a go-around and lets the player cancel an unanswered request', () => {
  const { w, a, r, map } = setup();
  w.tower.request('release', r.id, a);
  w.tower.cancel('release' + r.id);
  w.tower.request('spacing', r.id);
  const b = makeAircraft({ pos: map.final, onFrequency: true, expectedRunway: r.id, gs: 155, ias: 155,
    hdg: r.course, track: r.course, lateral: { kind: 'loc', runway: r.id },
    approach: { runway: r.id, locCaptured: true, gsCaptured: true, locEstablished: true } });
  b.local = { phase: 'FINAL', route: [], stand: '', intersection: map.exitName, owner: 'TWR', linked: true };
  w.addAircraft(b);
  expect(w.tower.tickets.size).toBe(1);
  expect(w.issue('GA', b.id).ok).toBe(true);
  for (let i = 0; i < 20; i++) w.step();
  expect(b.local.phase).toBe('MISSED');
  expect(w.tower.tickets.size).toBe(0);
});
