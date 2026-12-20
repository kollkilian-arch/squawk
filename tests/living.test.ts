import { describe, expect, it, vi } from 'vitest';
import { readSettings, settingsQuery } from '../src/game/settings';
import { localActions } from '../src/sim/aerodrome';
import { Timetable } from '../src/sim/timetable';
import { World } from '../src/sim/world';
import { makeAircraft, makeWorld } from './helpers';

describe('Living Airport', () => {
  it('keeps old links steady and preserves the new mode in shared links', () => {
    expect(readSettings('').living).toBeFalsy();
    const settings = readSettings('?living=1&seed=9&station=TWR');
    expect(settings.living).toBe(true);
    const morning = readSettings('?living=1&wx=random&start=330');
    expect(readSettings(settingsQuery(morning)).startMinute).toBe(330);
    expect(readSettings('?living=1&wx=live&start=330').startMinute).toBeUndefined();
    expect(readSettings(settingsQuery(settings))).toEqual(settings);
  });

  it('alternates arrival and departure peaks and reduces nighttime demand', () => {
    const count = (hour: number, dep: boolean) => new Timetable(17, hour * 3600, dep, 5).forecast(0, 100);
    expect(count(14, false)).toBeGreaterThan(count(14, true));
    expect(count(14.5, false)).toBeLessThan(count(14.5, true));
    expect(count(1, false)).toBeLessThan(count(14, false));
    expect(new Timetable(17, 0, true, 8).forecast(0, 0)).toBe(0);
  });

  it('forecasts the actual planned slots across midnight without changing them', () => {
    const a = new Timetable(42, 86300, false, 5);
    const b = new Timetable(42, 86300, false, 5);
    const forecast = a.forecast(0, 75);
    let count = 0;
    for (let t = 5; t <= 900;) {
      const next = a.release(t, 75);
      expect(next).toBe(b.release(t, 75));
      count++;
      t = next;
    }
    expect(count).toBe(forecast);
  });

  it.each([['GRD', 'PUSH'], ['TWR', 'ITO']] as const)('holds departures at %s until the ready call', (station, cmd) => {
    const w = new World({ seed: 39, living: true, station, meanInterval: 0 });
    vi.spyOn(w.living!, 'next').mockReturnValue(0);
    const log: string[] = [];
    w.onTransmission(t => log.push(t.text));
    for (let i = 0; i < 10; i++) w.step();
    w.spawnEnabled = false;
    const ac = w.aircraft[0];
    expect(ac.local?.readyAt).toBe(68);
    expect(localActions(ac)).toEqual([]);
    expect(w.issue(cmd, ac.id).ok).toBe(false);
    while (w.time < 68) w.step();
    expect(log[0]).toContain('ready in 1 minute');
    expect(log.at(-1)).toContain('ready');
    expect(w.issue(cmd, ac.id).ok).toBe(true);
  });

  it('lets AI wait through both delays and hand the departure to the player', () => {
    const w = makeWorld({ position: 'DEP', living: true, spawn: true, meanInterval: 0 });
    vi.spyOn(w.living!, 'next').mockReturnValue(0);
    for (let i = 0; i < 10; i++) w.step();
    w.spawnEnabled = false;
    const ac = w.aircraft[0];
    const held = new Set<string>();
    for (let i = 0; i < 1800 && !(w.staffed(ac) && ac.onFrequency); i++) {
      if (ac.local?.readyAt !== undefined) {
        expect(ac.local.pending).toBeUndefined();
        held.add(ac.local.owner!);
      }
      w.step();
    }
    expect([...held]).toEqual(['APR', 'TWR']);
    expect(w.staffed(ac) && ac.onFrequency).toBe(true);
  });

  it('reads back and flies the mistaken vector and accepts the correction', () => {
    const w = makeWorld({ living: true });
    const ac = makeAircraft();
    w.addAircraft(ac);
    vi.spyOn(w.living!, 'next').mockReturnValue(0);
    vi.spyOn(w.rng, 'next').mockReturnValue(0.5);
    const log: string[] = [];
    w.onTransmission(t => log.push(t.text));
    for (const hdg of [290, 270]) {
      expect(w.issue('H270', ac.id).ok).toBe(true);
      for (let i = 0; i < 15; i++) w.step();
      expect(log.at(-1)).toContain('heading ' + hdg);
      expect(ac.assignedHeadingMag).toBe(hdg);
    }
  });

  it('requests a shortcut to the actual SID exit without changing the route', () => {
    const w = new World({ seed: 39, living: true, meanInterval: 0, depInterval: 100 });
    vi.spyOn(w.living!, 'next').mockReturnValue(0);
    const log: string[] = [];
    w.onTransmission(t => log.push(t.text));
    for (let i = 0; i < 62; i++) w.step();
    const ac = w.aircraft[0];
    expect(log[0]).toContain('request direct ' + w.airspace.sids.get(ac.sid!)!.exit);
    expect(ac.lateral.kind).toBe('route');
  });

  it('varies runway occupancy for identical aircraft without changing the exit', () => {
    function landing(draw: number) {
      const w = new World({ seed: 39, living: true, station: 'TWR', depInterval: 0 });
      vi.spyOn(w.living!, 'next').mockReturnValue(draw);
      for (let i = 0; i < 6; i++) w.step();
      w.spawnEnabled = false;
      const ac = w.aircraft[0];
      expect(w.issue('LAND', ac.id).ok).toBe(true);
      while (w.time < 400 && ac.local?.phase !== 'VACATED') w.step();
      expect(ac.local?.phase).toBe('VACATED');
      return w.time;
    }
    expect(landing(0)).toBeGreaterThan(landing(0.99));
  });
});
