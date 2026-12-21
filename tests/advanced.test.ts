import { expect, it } from 'vitest';
import { makeAircraft, makeWorld } from './helpers';
import { RadarForecast } from '../src/game/radar-tools';
import { profile } from '../src/game/profile';
import { energy, gsAltitude, holdAt, performance, unstable, updateAircraft } from '../src/sim/aircraft';
import { parseCommand } from '../src/sim/commands';
import { applyCommand, preflightError, readbackPhrase, unableReason } from '../src/sim/pilot';
import { AIRCRAFT_TYPES } from '../src/sim/traffic';
import { dirVec, dist } from '../src/sim/geo';
import { radarConflict } from '../src/sim/separation';

it.each([
  'Maintain 180 knots until 6 miles final',
  'Resume normal speed',
  'Reduce to minimum clean speed',
  'Maintain maximum speed',
  'Cross ROKIL at or above 5000 feet',
  'Cross ROKIL at or below FL100',
  'Descend at pilot’s discretion',
  'Approximately 25 track miles to touchdown',
  'Expect ILS approach runway 26 right',
  'Hold at ROKIL as published',
  'Expect approach at 1435',
  'After passing 5000 feet, turn right heading 320',
  'Cancel approach clearance, climb to 5000 feet',
  'Turn immediately left heading 180',
  'Expedite climb through FL100',
  'Expedite descent through FL120',
  'Proceed direct AKINI when passing 5000 feet',
])('parses written instruction and its readback · %s', (text) => {
  const w = makeWorld();
  const a = makeAircraft();
  const result = parseCommand('DLH4AB, ' + text);
  expect(result.error).toBeNull();
  expect(result.commands).toHaveLength(1);
  const c = result.commands[0];
  expect(parseCommand(readbackPhrase(a, c, w).text).commands).toEqual([c]);
});

it('limits high, heavy and descending aircraft without consuming randomness', () => {
  const a = makeAircraft({ ias: 300, alt: 20000 });
  const heavy = makeAircraft({ ...a, type: AIRCRAFT_TYPES.B77W });
  const r = makeWorld().airspace.runways.get('26R')!;
  expect(performance(heavy).turn).toBeLessThan(performance(a).turn);
  expect(performance(a).climb).toBeLessThan(a.type.climb);
  expect(performance({ ...a, vs: -1800 }).decel).toBeLessThan(performance(a).decel);
  expect(performance({ ...a, type: AIRCRAFT_TYPES.DH8D }).accel).toBeGreaterThan(performance(a).accel);
  expect(energy({ ...heavy, gs: 340 }, r).required).toBeGreaterThan(energy(heavy, r).required);
});

it.each(['26R', '26L', '08R', '08L'])('projects intercept from sweep through speed expiry on %s', (id) => {
  const w = makeWorld({ config: id.slice(0, 2) });
  const r = w.airspace.runways.get(id)!;
  const u = dirVec(r.course);
  const a = makeAircraft({
    expectedRunway: id,
    track: r.course,
    hdg: r.course,
    ias: 180,
    assignedSpeed: 180,
    until: 6,
    lateral: { kind: 'heading', heading: r.course },
    approach: { runway: id, locCaptured: false, locEstablished: false, gsCaptured: false },
    pos: { x: r.thr.x - 9 * u.x, y: r.thr.y - 9 * u.y },
    alt: gsAltitude(r, 9),
  });
  const p = new RadarForecast(w, [a]);
  const samples = p.project(a.id, [], 120).samples;
  const info = profile(w.airspace, samples);
  expect(info.intercept?.along).toBeCloseTo(9, 0);
  expect(samples.at(-1)?.assignedSpeed).toBeNull();
  for (let i = 1; i <= 120; i++) updateAircraft(a, 1, w);
  expect(samples[120].pos).toEqual(a.pos);
  expect(p.flights.get(a.id)?.until).toBe(6);
  a.alt = gsAltitude(r, 1);
  expect(unstable({ ...a, ias: a.type.app }, r, 1)).toBe(false);
  expect(unstable({ ...a, ias: 240 }, r, 1)).toBe(true);
});

it('applies conditional clearances at level passage and rejects impossible crossings', () => {
  const w = makeWorld();
  const a = makeAircraft({ alt: 4000, clearedAlt: 6000 });
  applyCommand(a, parseCommand('After passing 5000 feet, turn right heading 320').commands[0], w);
  updateAircraft(a, 1, w);
  expect(a.assignedHeadingMag).toBeNull();
  for (let i = 0; i < 30; i++) updateAircraft(a, 1, w);
  expect(a.assignedHeadingMag).toBe(320);
  a.pos = w.airspace.fixes.get('ROKIL')!;
  expect(unableReason(a, parseCommand('Cross ROKIL at or above FL120').commands[0], w)).toMatch(/unable/);
  expect(preflightError(a, { k: 'hold', fix: 'ROKIL' }, w, [{ k: 'altitude', ft: 3000 }])).toMatch(/minimum/);
});

it('separates plan, approved runway coordination and timed restrictions', () => {
  const w = makeWorld();
  const a = makeAircraft(),
    b = makeAircraft({ pos: { x: 30, y: 20 } });
  w.addAircraft(a);
  w.addAircraft(b);
  const f = w.flow;
  f.move([a.id, b.id], b.id, a.id);
  f.plan(b.id).runway = '26L';
  expect(f.rank(b.id)).toBe(0);
  expect(b.expectedRunway).toBe('26R');
  f.request('runway', b.id, 'APP', 'TWR', 60, '26L', true);
  for (let i = 0; i < 6; i++) w.step();
  expect(b.expectedRunway).toBe('26L');
  const stop = f.request('suspend', '26R', 'DEP', 'TWR', 2);
  expect(f.block(a)).toBeDefined();
  f.cancel(stop);
  expect(f.block(a)).toBeUndefined();
  f.request('suspend', '26R', 'DEP', 'TWR', 2);
  w.step();
  w.step();
  expect(f.block(a)).toBeUndefined();
});

it('withdraws parallel protection outside the monitored centerline', () => {
  const w = makeWorld();
  const pair = ['26L', '26R'].map((id) => {
    const r = w.airspace.runways.get(id)!;
    const u = dirVec(r.course);
    return makeAircraft({
      pos: { x: r.thr.x - 8 * u.x, y: r.thr.y - 8 * u.y },
      track: r.course,
      approach: { runway: id, locCaptured: true, locEstablished: true, gsCaptured: true },
    });
  });
  expect(radarConflict(pair[0], pair[1], w.airspace)).toBe(false);
  pair[1].pos = pair[0].pos;
  expect(radarConflict(pair[0], pair[1], w.airspace)).toBe(true);
});

it('keeps a wind-corrected stack and declares fuel based on time in pattern', () => {
  const w = makeWorld({ wind: { dir: 210, speed: 22 } });
  const fix = w.airspace.fixes.get('ROKIL')!;
  const stack = [8000, 9000].map((alt) =>
    makeAircraft({ alt, clearedAlt: alt, pos: fix, lateral: holdAt(w.airspace, 'ROKIL', 'toFix') }),
  );
  stack.forEach((a) => w.addAircraft(a));
  for (let i = 0; i < 3310; i++) w.step();
  expect(w.aircraft).toHaveLength(2);
  for (const a of stack) {
    expect(a.emergency?.reason).toBe('fuel');
    expect(dist(a.pos, fix)).toBeLessThan(12);
    applyCommand(a, { k: 'heading', hdg: 120 }, w);
    expect(a.lateral.kind).toBe('heading');
  }
  expect(w.score.losEvents).toBe(0);
});

it.each(['delay', 'traffic', 'suspend'] as const)(
  'AI Tower observes %s and recovers after expiry',
  async (action) => {
    const w = makeWorld({ position: 'DEP', living: true, config: '26', emergencies: 'off' });
    const sid = [...w.airspace.sids.values()].find((s) => s.runway === '26R')!;
    const a = makeAircraft({ kind: 'dep', sid: sid.name, gs: 0, ias: 0 });
    const r = w.airspace.runways.get(a.expectedRunway)!;
    const { layout } = await import('../src/sim/surface');
    const map = layout(r, a.type);
    a.pos = map.hold;
    a.alt = r.elevation;
    a.local = {
      phase: 'SHORT',
      owner: 'TWR',
      linked: true,
      route: [],
      stand: '',
      intersection: map.holdName,
    };
    w.addAircraft(a);
    w.step();
    expect(w.flow.requests.get('release:' + a.id)?.state).toBe('pending');
    w.flow.request('release', a.id, 'DEP', 'TWR', 90);
    w.flow.request(action, action === 'suspend' ? sid.name : a.id, 'DEP', 'TWR', 60);
    for (let i = 0; i < 55; i++) w.step();
    expect(a.local?.phase).toBe('SHORT');
    expect(a.local?.pending).toBeUndefined();
    for (let i = 0; i < 50; i++) w.step();
    expect(a.local?.phase).not.toBe('SHORT');
  },
);

it('maintains timing and cancels outstanding coordination when the aircraft leaves', () => {
  const w = makeWorld({ position: 'APP/DEP' });
  const a = makeAircraft();
  w.addAircraft(a);
  const key = w.flow.request('descent', a.id, 'APP', 'DEP', 120, '', true);
  w.flow.decide(key, true);
  expect(w.flow.protectedStream('dep', '26R')).toBeDefined();
  w.flow.cancel(key);
  expect(w.flow.protectedStream('dep', '26R')).toBeUndefined();
  w.flow.request('direct', a.id, 'APP', 'DEP', 120, '', true);
  for (let i = 0; i < 30; i++) w.step();
  expect(w.flow.requests.size).toBe(0);
  w.flow.request('direct', a.id, 'APP', 'DEP', 120, '', true);
  a.done = 'left';
  w.step();
  w.step();
  expect(w.flow.requests.size).toBe(0);
});
