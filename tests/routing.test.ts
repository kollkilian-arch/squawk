import { describe, expect, it } from 'vitest';
import { routeUpTo, viaProgress } from '../src/sim/routing';
import { dist } from '../src/sim/geo';
import { surface } from '../src/sim/surface';
import { spokenTaxi } from '../src/ui/comms/speech';
import { makeAircraft, makeWorld } from './helpers';

describe('taxi route progress', () => {
  const route = ['D5', 'W2', 'D2', 'Center 2', 'D1'];
  it('follows the taxiways in order, whatever the spacing', () => {
    expect(viaProgress(route, '')).toEqual({ matched: 0, partial: false, ok: true });
    expect(viaProgress(route, 'D5 W 2')).toEqual({ matched: 2, partial: false, ok: true });
    expect(viaProgress(route, 'd5w2d2')).toMatchObject({ matched: 3, ok: true });
    expect(viaProgress(route, 'D5 W')).toEqual({ matched: 1, partial: true, ok: true });
    expect(viaProgress(route, 'D5 center 2 D1').ok).toBe(false);
    expect(viaProgress(route, 'D5 W2 D2 Center 2 D1')).toMatchObject({ matched: 5, ok: true, partial: false });
    expect(viaProgress(route, 'D5 W2 D2 Center 2 D1 D1').ok).toBe(false);
  });
  it('builds the drawn route one taxiway at a time', () => {
    const w = makeWorld({ station: 'ALL', config: '26' });
    const ac = w.traffic.placeDeparture(
      { callsign: 'DLH701', flightId: '701', tele: 'Lufthansa', type: 'A320', sid: w.traffic.sidFor('EDDH')!, dest: 'EDDH', rfl: 350 },
      0,
      [],
      1013,
    )!;
    w.local!.enter(ac);
    ac.local!.phase = 'READY';
    ac.onFrequency = true;
    const plan = w.local!.route(ac, 'ENTRY')!;
    const lengths = plan.via.map((_, i) => routeUpTo(plan.path, plan.via, i + 1).length);
    expect(lengths[0]).toBeGreaterThan(1);
    for (let i = 1; i < lengths.length; i++) expect(lengths[i]).toBeGreaterThan(lengths[i - 1]);
    expect(lengths.at(-1)!).toBeLessThanOrEqual(plan.path.length);
    expect(routeUpTo(plan.path, plan.via, 0)).toHaveLength(1);
    expect(surface.taxiways.length).toBeGreaterThan(0);
    expect(dist(routeUpTo(plan.path, plan.via, plan.via.length).at(-1)!, plan.path.at(-1)!)).toBeLessThan(0.3);
  });
});

describe('spoken taxi clearance', () => {
  const w = makeWorld({ station: 'ALL', config: '26' });
  const ac = makeAircraft({ callsign: 'DLH123', tele: 'Lufthansa', flightId: '123', kind: 'dep' });
  ac.local = { phase: 'READY', stand: '214', route: [], intersection: 'A13' };
  void w;
  it('reports the instruction and the taxiways named so far', () => {
    expect(spokenTaxi('Lufthansa one two three taxi to entry', [ac], null)).toMatchObject({ word: 'ENTRY', via: undefined });
    expect(spokenTaxi('Lufthansa 123 taxi to holding point via', [ac], null)).toMatchObject({ word: 'TAXI', via: '' });
    const heard = spokenTaxi('taxi to entry via whiskey two, delta one, contact ground', [ac], ac.id);
    expect(heard?.via?.replace(/\s+/g, '').toUpperCase()).toBe('W2D1');
    expect(spokenTaxi('cleared to land', [ac], ac.id)).toBeUndefined();
  });
});
