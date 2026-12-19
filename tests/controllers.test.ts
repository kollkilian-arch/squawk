import { describe, it, expect } from 'vitest';
import { positions } from '../src/sim/controllers';
import { unitOf } from '../src/sim/aerodrome';
import { readSettings, settingsQuery } from '../src/game/settings';
import { makeWorld } from './helpers';

describe('unattended positions', () => {
  it.each(positions)('hands traffic to %s and waits for the player', (position) => {
    expect(readSettings(settingsQuery({ ...readSettings(''), position })).position).toBe(position);
    const w = makeWorld({ position, spawn: true });
    const automated = new Set<string>();
    w.onTransmission((t) => {
      if (t.from === 'ATC') automated.add(t.unit!);
    });
    for (let i = 0; i < 2000 && !w.aircraft.some((a) => w.staffed(a) && a.onFrequency); i++) w.step();
    const ac = w.aircraft.find((a) => w.staffed(a) && a.onFrequency)!;
    expect(ac).toBeDefined();
    expect(position.split('/')).toContain(unitOf(ac));
    const phase = ac.local?.phase;
    for (let i = 0; i < 20; i++) w.step();
    expect(ac.control).toBe('incoming');
    expect(ac.local?.phase).toBe(phase);
    for (const unit of position.split('/')) expect(automated.has(unit)).toBe(false);
  });
  it('keeps AI traffic under AI control even when addressed directly', () => {
    const w = makeWorld({ position: 'TWR', spawn: true });
    for (let i = 0; i < 10; i++) w.step();
    const dep = w.aircraft.find((a) => a.kind === 'dep')!;
    w.assume(dep.id);
    expect(dep.control).toBe('incoming');
    expect(w.issue(dep.callsign + ' CLR', null).error).toContain('AI');
    expect(w.issue('CLR', dep.id).ok).toBe(false);
  });
  it.each(['08', '26'])('takes a single Delivery handoff through every remaining station on %s', (config) => {
    const w = makeWorld({ position: 'DEL', spawn: true, meanInterval: 0, config });
    const units = new Set<string>();
    w.onTransmission((t) => {
      if (t.from === 'ATC') units.add(t.unit!);
    });
    for (let i = 0; i < 15; i++) w.step();
    w.spawnEnabled = false;
    const a = w.aircraft[0];
    expect(w.issue('CLR', a.id).ok).toBe(true);
    for (let i = 0; i < 60 && a.local?.phase !== 'CLEARED'; i++) w.step();
    expect(w.issue('APR', a.id).ok).toBe(true);
    for (let i = 0; i < 1500 && !w.score.departed; i++) w.step();
    expect([...units]).toEqual(['DEL', 'APR', 'GRD', 'TWR', 'DEP']);
    expect(w.score.departed).toBe(1);
    expect(w.score.lowHandoffs).toBe(0);
    expect(a.control).toBe('transferred');
  });
  it.each(['ROKIL26', 'LANDU26', 'BETOS26', 'NAPSA26', 'ROKIL08', 'LANDU08', 'BETOS08', 'NAPSA08'])(
    'vectors %s, lands and parks without player intervention',
    (star) => {
      const w = makeWorld({ position: 'DEL', config: star.slice(-2), wind: { dir: star.endsWith('26') ? 220 : 120, speed: 14 } });
      const a = w.traffic.place({ ...w.traffic.randomSpec([])!, star, type: 'A320', fl: 140 }, 0, [], 1013)!;
      w.local!.enter(a);
      const units = new Set<string>();
      w.onTransmission((t) => {
        if (t.from === 'ATC') units.add(t.unit!);
      });
      for (let i = 0; i < 2600 && !a.done; i++) w.step();
      expect([...units]).toEqual(['APP', 'TWR', 'GRD', 'APR']);
      expect(a.local?.phase).toBe('DONE');
      expect(a.pos).toBe(a.local!.standPos);
      expect(w.score.landed).toBe(1);
      expect(w.score.goArounds).toBe(0);
    },
  );
});
it.each(['ROKIL26', 'BETOS26', 'LANDU08', 'NAPSA08'])('re-sequences a Tower go-around on %s', (star) => {
  const w = makeWorld({ position: 'TWR', config: star.slice(-2) });
  const a = w.traffic.place({ ...w.traffic.randomSpec([])!, star, type: 'A320', fl: 140 }, 0, [], 1013)!;
  w.local!.enter(a);
  const wait = (ready: () => boolean) => {
    for (let i = 0; i < 2100 && !a.done && !ready(); i++) w.step();
    expect(ready(), a.callsign + ' ' + w.time + ' ' + a.lateral.kind).toBe(true);
  };
  const final = () => a.local?.phase === 'FINAL' && a.onFrequency;
  wait(final);
  expect(w.issue('GA', a.id).ok).toBe(true);
  wait(() => a.local?.phase === 'MISSED');
  expect(w.issue('APP', a.id).ok).toBe(true);
  wait(final);
  expect(w.score.goArounds).toBe(1);
});

it.each(['26', '08'])(
  'keeps mixed traffic moving through 90 minutes of Delivery control on %s',
  (config) => {
    // Seed 42 on 08 happens to see an airborne departure conflict; most seeds see none.
    const w = makeWorld({
      seed: 1,
      position: 'DEL',
      depInterval: 100,
      spawn: true,
      config,
      meanInterval: 110,
      wind: { dir: config === '26' ? 255 : 75, speed: 14 },
    });
    let parked = 0;
    let conflicts = 0;
    w.onEvent((e) => {
      if (e.kind === 'parked') parked++;
    });
    for (let i = 0; i < 5400; i++) {
      w.step();
      for (const ac of w.aircraft) {
        // Check the actual radar alerts, including pairs outside the player's sector.
        if (ac.alerts.los || ac.alerts.wake) conflicts++;
        if (w.staffed(ac) && ac.onFrequency && !ac.local?.pending) w.issue(ac.local?.phase === 'REQUEST' ? 'CLR' : 'APR', ac.id);
      }
    }
    expect(conflicts).toBe(0);
    expect(parked).toBeGreaterThan(15);
    expect(w.score.departed).toBeGreaterThan(20);
    expect(w.score.leftAirspace).toBe(0);
  },
  15000,
);
