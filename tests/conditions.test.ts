import { expect, it } from 'vitest';
import { readSettings, settingsQuery } from '../src/game/settings';
import { altFromFL } from '../src/sim/airspace';
import { parseMetar } from '../src/sim/metar';
import { makeAircraft, makeWorld } from './helpers';

it('keeps old links steady and shares weather scenarios', () => {
  const legacy = readSettings('?wx=random&seed=11');
  expect(makeWorld({ weatherMode: legacy.weatherMode }).weather.mode).toBe('steady');
  for (const weatherMode of ['dynamic', 'front'] as const) {
    expect(readSettings(settingsQuery({ ...legacy, weatherMode })).weatherMode).toBe(weatherMode);
  }
});

it('evolves reproducibly without advancing the traffic RNG or changing the source METAR', () => {
  const metar = parseMetar('EDDM 122350Z 26012KT CAVOK 10/03 Q1012');
  const a = makeWorld({ metar, weatherMode: 'dynamic' });
  const b = makeWorld({ metar, weatherMode: 'dynamic' });
  const steady = makeWorld({ metar });
  for (let i = 0; i < 1800; i++) {
    a.step();
    b.step();
    steady.step();
  }
  expect(a.weather.bulletin).toBe(b.weather.bulletin);
  expect(a.weather.bulletin).not.toBe(steady.weather.bulletin);
  expect(a.rng.next()).toBe(steady.rng.next());
  expect(metar.wind?.dir).toBe(260);
  expect(metar.qnh).toBe(1012);
  expect(metar.cavok).toBe(true);
});

it('moves FL targets with QNH, preserves altitude clearances and advises a reversal without forcing one', () => {
  const w = makeWorld({ weatherMode: 'front' });
  const fl = makeAircraft({ clearedFL: 100, clearedIsFL: true, clearedAlt: altFromFL(100, w.qnh) });
  const alt = makeAircraft();
  w.addAircraft(fl);
  w.addAircraft(alt);
  for (let i = 0; i < 160; i++) w.step();
  expect(fl.clearedAlt).toBe(altFromFL(100, 1012));
  expect(alt.clearedAlt).toBe(5000);
  while (w.time < 600) w.step();
  expect(w.weather.advisory).toContain('08');
  expect(w.config).toBe('26');
  expect(w.weather.bulletin).toContain('4000 m');
  expect(w.weather.bulletin).toContain('QNH 1011');
});

it('pauses new movements while old traffic is active and supports cancellation and ATIS wraparound', () => {
  const w = makeWorld({ spawn: true, station: 'TWR' });
  while (w.time < 15) w.step();
  const flights = w.aircraft.map(a => a.callsign);
  expect(flights.length).toBeGreaterThan(0);
  w.atis = 'Z';
  w.weather.toggleChange();
  expect(w.atis).toBe('A');
  expect(w.weather.bulletin).toContain('ALPHA');
  expect(w.changeBlockers()).toEqual(flights);
  for (let i = 0; i < 150; i++) w.step();
  expect(w.aircraft.map(a => a.callsign)).toEqual(flights);
  expect(w.config).toBe('26');
  w.weather.toggleChange();
  expect(w.weather.pending).toBeUndefined();
  expect(w.weather.bulletin).not.toContain('planned');
  w.step();
  expect(w.aircraft.length).toBeGreaterThan(flights.length);
});

it('restarts the clear interval after a reciprocal inspection and routes new arrivals and departures east', () => {
  const w = makeWorld({ spawn: true, living: true, station: 'ALL' });
  w.weather.toggleChange();
  while (w.time < 75) w.step();
  w.ops!.inspections.set('08L', 100);
  w.step();
  expect(w.weather.bulletin).toContain('Closed for inspection');
  while (w.time < 189) w.step();
  expect(w.config).toBe('26');
  w.step();
  expect(w.config).toBe('08');
  expect(w.weather.bulletin).not.toContain('Closed');
  expect(w.aircraft.find(a => a.kind === 'arr')?.star).toMatch(/08$/);
  const dep = w.aircraft.find(a => a.kind === 'dep')!;
  expect(w.airspace.sids.get(dep.sid!)?.runway).toMatch(/^08/);
});

it('records the spoken and written ATIS together and keeps them stable between issues', () => {
  const w = makeWorld({ weatherMode: 'front', startUtc: 86390 });
  const first = w.weather.spoken;
  expect(first).toContain('two six right');
  expect(first).toContain('Q N H one zero one three');
  for (let i = 0; i < 20; i++) w.step();
  expect(w.weather.spoken).toBe(first);
  w.weather.toggleChange();
  expect(w.weather.spoken).toContain('Expect change to runway zero eight');
  expect(w.weather.bulletin).toContain('00:00Z');
  for (let i = 0; i < 90; i++) w.step();
  expect(w.weather.spoken).toContain('zero eight left');
  expect(w.weather.spoken).not.toContain('Expect change');
});
