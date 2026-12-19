import { describe, it, expect } from 'vitest';
import { displayUnit, unitOf, localActions, frequency } from '../src/sim/aerodrome';
import { dist, dirVec } from '../src/sim/geo';
import { makeWorld, makeAircraft } from './helpers';
import type { Aircraft } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { AIRCRAFT_TYPES } from '../src/sim/traffic';
import { groundPath } from '../src/sim/aerodrome';
import { layout } from '../src/sim/surface';
import { readSettings, settingsQuery } from '../src/game/settings';

function until(w: World, ac: Aircraft, test: () => boolean, max = 1200) {
  const id = ac.id;
  let movement = 0;
  for (let i = 0; i < max && !test(); i++) {
    const pos = ac.pos;
    w.step();
    movement = Math.max(movement, dist(pos, ac.pos));
    if (w.get(id) !== ac) throw Error('Aircraft lost during transfer');
  }
  expect(movement).toBeLessThan(0.16);
  expect(test(), `${ac.callsign} ${unitOf(ac)} ${ac.local?.phase} at ${w.time}`).toBe(true);
}
function command(w: World, ac: Aircraft, cmd: string) {
  const result = w.issue(cmd, ac.id);
  expect(result.ok, cmd + ': ' + result.error).toBe(true);
}
function transfer(w: World, ac: Aircraft, to: string) {
  command(w, ac, to);
  until(w, ac, () => unitOf(ac) === to, 40);
  expect(ac.onFrequency).toBe(false);
  expect(w.issue('TAXI', ac.id).ok).toBe(false);
  expect(ac.control).toBe('incoming');
  until(w, ac, () => ac.onFrequency, 30);
}
function approach(w: World, rwy: string, callsign = 'DLH123', type = AIRCRAFT_TYPES.A320) {
  const r = w.airspace.runways.get(rwy)!;
  const u = dirVec(r.course);
  const ac = makeAircraft({
    callsign,
    type,
    expectedRunway: r.opposite,
    pos: { x: r.thr.x - 14 * u.x, y: r.thr.y - 14 * u.y },
    hdg: r.course,
    track: r.course,
    ias: 180,
    lateral: { kind: 'heading', heading: r.course },
  });
  w.addAircraft(ac);
  command(w, ac, 'ILS' + rwy);
  expect(w.issue('TWR', ac.id).ok).toBe(false);
  until(w, ac, () => !!ac.approach?.gsCaptured);
  transfer(w, ac, 'TWR');
  expect(ac.expectedRunway).toBe(rwy);
  return ac;
}

describe('continuous EDDM', () => {
  it('exposes the combined and apron modes in session URLs', () => {
    for (const station of ['ALL', 'APR']) expect(readSettings(settingsQuery(readSettings('?station=' + station))).station).toBe(station);
  });
  it.each(['08', '26'])('flies the same aircraft from stand to Center on %s', (config) => {
    const w = makeWorld({ station: 'ALL', config });
    const ac = w.traffic.placeDeparture(
      { callsign: 'DLH456', flightId: '456', tele: 'Lufthansa', type: 'A320', sid: w.traffic.sidFor('EDDH')!, dest: 'EDDH', rfl: 350 },
      0,
      [],
      1013,
    )!;
    w.local!.enter(ac);
    const squawk = ac.squawk;
    until(w, ac, () => ac.onFrequency);
    expect(unitOf(ac)).toBe('DEL');
    expect(ac.pos).toBe(ac.local!.standPos);
    command(w, ac, 'CLR');
    until(w, ac, () => ac.local?.phase === 'CLEARED');
    expect(w.issue('GRD', ac.id).ok).toBe(false);
    transfer(w, ac, 'APR');
    expect(frequency(ac, w).freq).toBe('121.710');
    command(w, ac, 'PUSH');
    until(w, ac, () => ac.local?.phase === 'READY');
    command(w, ac, 'ENTRY');
    until(w, ac, () => localActions(ac).some(([cmd]) => cmd === 'GRD'));
    expect(ac.gs).toBeGreaterThan(0);
    const prev = ac.pos;
    transfer(w, ac, 'GRD');
    expect(dist(prev, ac.pos)).toBeGreaterThan(0);
    command(w, ac, 'TAXI');
    until(w, ac, () => ac.local?.phase === 'HOLDING');
    transfer(w, ac, 'TWR');
    command(w, ac, 'TO');
    until(w, ac, () => ac.local?.phase === 'AIRBORNE');
    transfer(w, ac, 'DEP');
    expect(ac.local).toBeUndefined();
    expect(ac.alt).toBeGreaterThan(w.airspace.elevation);
    expect(ac.squawk).toBe(squawk);
    expect(w.score.departed).toBe(0);
    command(w, ac, 'FL150');
    until(w, ac, () => dist(ac.pos, { x: 0, y: 0 }) > 16);
    command(w, ac, 'CTR');
    until(w, ac, () => ac.control === 'transferred');
    expect(displayUnit(ac)).toBe('CTR');
    expect(w.score.departed).toBe(1);
    expect(w.score.msawEvents).toBe(0);
  });
  it.each(['26L', '08R', '26R', '08L'])('continues an ILS through rollout to parking on %s', (rwy) => {
    const w = makeWorld({ station: 'ALL', config: rwy.slice(0, 2) });
    const ac = approach(w, rwy);
    expect(ac.approach?.gsCaptured).toBe(true);
    const pos = ac.local!.standPos!;
    command(w, ac, 'LAND');
    until(w, ac, () => ac.local?.phase === 'VACATED');
    expect(ac.pos).toBe(layout(w.airspace.runways.get(rwy)!, ac.type).exit);
    transfer(w, ac, 'GRD');
    command(w, ac, 'TAXI');
    until(w, ac, () => ac.local?.phase === 'ENTRY');
    expect(w.issue('TAXI', ac.id).ok).toBe(false);
    transfer(w, ac, 'APR');
    command(w, ac, 'TAXI');
    until(w, ac, () => ac.local?.phase === 'DONE');
    expect(displayUnit(ac)).toBe('PARK');
    expect(ac.pos).toBe(pos);
    expect(ac.gs).toBe(0);
    expect(w.score.landed).toBe(1);
    expect(w.score.departed).toBe(0);
    expect(w.score.msawEvents).toBe(0);
  });
  it('returns a missed approach to radar in flight', () => {
    const w = makeWorld({ station: 'ALL' });
    const ac = approach(w, '26R');
    command(w, ac, 'GA');
    until(w, ac, () => ac.local?.phase === 'MISSED');
    transfer(w, ac, 'APP');
    expect(ac.approach).toBeNull();
    command(w, ac, 'H240');
    until(w, ac, () => ac.assignedHeadingMag === 240);
    expect(w.score.goArounds).toBe(1);
  });
  it('spawns mixed traffic at a gate and on a STAR', () => {
    const w = makeWorld({ spawn: true, station: 'ALL' });
    for (let i = 0; i < 35; i++) w.step();
    expect(w.aircraft.map(unitOf)).toEqual(['APP', 'DEL']);
    expect(w.aircraft[0].lateral.kind).toBe('route');
    expect(w.aircraft[1].gs).toBe(0);
  });
});

describe('Apron boundaries', () => {
  it('waits for a compatible stand and retries after the bay is freed', () => {
    const w = makeWorld({ station: 'ALL' });
    const type = AIRCRAFT_TYPES.A388;
    const blocker = makeAircraft({ callsign: 'UAE100', kind: 'dep', type });
    w.local!.enter(blocker);
    const ac = approach(w, '26R', 'UAE200', type);
    command(w, ac, 'LAND');
    until(w, ac, () => ac.local?.phase === 'VACATED');
    transfer(w, ac, 'GRD');
    expect(groundPath(ac, w.airspace.runways.get('26R')!)).toEqual([]);
    expect(w.issue('ENTRY', ac.id).ok).toBe(false);
    blocker.done = 'left';
    until(w, ac, () => ac.local?.stand === '113X');
    command(w, ac, 'ENTRY');
    until(w, ac, () => ac.local?.phase === 'ENTRY');
  });
  it.each(['dep', 'arr'] as const)('supports standalone Apron %s practice', (kind) => {
    const w = makeWorld({ station: 'APR' });
    const ac = makeAircraft({ kind });
    w.local!.enter(ac);
    until(w, ac, () => ac.onFrequency);
    if (kind === 'dep') {
      command(w, ac, 'PUSH');
      until(w, ac, () => ac.local?.phase === 'READY');
      command(w, ac, 'ENTRY');
      until(w, ac, () => ac.local?.phase === 'ENTRY');
      command(w, ac, 'GRD');
    } else {
      expect(ac.local!.phase).toBe('ENTRY');
      command(w, ac, 'TAXI');
    }
    until(w, ac, () => ac.local?.phase === 'DONE');
    if (kind === 'arr') expect(ac.pos).toBe(ac.local!.standPos);
  });

  function departureToHold(w: World, callsign: string, stand?: string) {
    const ac = w.traffic.placeDeparture(
      { callsign, flightId: callsign.slice(3), tele: 'Lufthansa', type: 'A320', sid: w.traffic.sidFor('EDDH')!, dest: 'EDDH', rfl: 350 },
      0,
      [],
      1013,
    )!;
    w.local!.enter(ac);
    until(w, ac, () => ac.onFrequency);
    command(w, ac, 'CLR');
    until(w, ac, () => ac.local?.phase === 'CLEARED');
    transfer(w, ac, 'APR');
    command(w, ac, 'PUSH');
    until(w, ac, () => ac.local?.phase === 'READY');
    void stand;
    return ac;
  }

  it('clears a second aircraft onto a route that is in use and holds it behind the first', () => {
    const w = makeWorld({ station: 'ALL', config: '26' });
    const first = departureToHold(w, 'DLH111');
    const second = departureToHold(w, 'DLH222');
    // Both stands feed the same apron entry. The second flight is cleared while the first is still on that lane.
    command(w, second, 'ENTRY');
    for (let i = 0; i < 20; i++) w.step();
    command(w, first, 'ENTRY');
    let waited = 0;
    let closest = Infinity;
    for (let i = 0; i < 900; i++) {
      w.step();
      if (first.local!.yielding) waited++;
      if (first.gs && second.gs) closest = Math.min(closest, dist(first.pos, second.pos));
    }
    expect(first.local!.phase === 'ENTRY' || first.local!.phase === 'TAXI').toBe(true);
    expect(second.local!.phase).toBe('ENTRY');
    expect(waited).toBeGreaterThan(0);
    expect(closest).toBeGreaterThan(0.03);
  });

  it('lets Ground call Tower on the way to the holding point and arrives already with Tower', () => {
    const w = makeWorld({ station: 'ALL', config: '26' });
    const ac = departureToHold(w, 'DLH333');
    command(w, ac, 'ENTRY');
    until(w, ac, () => localActions(ac).some(([cmd]) => cmd === 'GRD'));
    transfer(w, ac, 'GRD');
    command(w, ac, 'TAXI');
    expect(localActions(ac).some(([cmd]) => cmd === 'TWR')).toBe(false);
    until(w, ac, () => localActions(ac).some(([cmd]) => cmd === 'TWR'));
    expect(ac.local!.phase).toBe('TAXI');
    expect(ac.local!.route.length).toBeGreaterThan(0);
    command(w, ac, 'TWR');
    for (let i = 0; i < 15 && ac.local!.pending; i++) w.step();
    expect(unitOf(ac)).toBe('TWR');
    expect(ac.local!.phase).toBe('TAXI');
    for (let i = 0; i < 1500 && ac.local!.phase === 'TAXI'; i++) w.step();
    expect(ac.local!.phase).toBe('SHORT');
    until(w, ac, () => ac.onFrequency, 60);
    expect(localActions(ac).map(([cmd]) => cmd)).toContain('TO');
  });

  it('lets Tower clear a departure for takeoff while it is still taxiing into the holding point', () => {
    const w = makeWorld({ station: 'ALL', config: '26' });
    const ac = departureToHold(w, 'DLH444');
    command(w, ac, 'ENTRY');
    until(w, ac, () => localActions(ac).some(([cmd]) => cmd === 'GRD'));
    transfer(w, ac, 'GRD');
    command(w, ac, 'TAXI');
    until(w, ac, () => localActions(ac).some(([cmd]) => cmd === 'TWR'));
    command(w, ac, 'TWR');
    for (let i = 0; i < 15 && ac.local!.pending; i++) w.step();
    expect(localActions(ac).some(([cmd]) => cmd === 'TO')).toBe(false);
    until(w, ac, () => localActions(ac).some(([cmd]) => cmd === 'TO'), 600);
    expect(ac.local!.phase).toBe('TAXI');
    command(w, ac, 'TO');
    const phases = new Set<string>();
    for (let i = 0; i < 400 && ac.local!.phase !== 'AIRBORNE'; i++) {
      w.step();
      phases.add(ac.local!.phase);
    }
    expect(ac.local!.phase).toBe('AIRBORNE');
    expect(phases.has('SHORT') || phases.has('HOLDING')).toBe(false);
    expect(phases.has('ENTERING') && phases.has('ROLL')).toBe(true);
  });

  it('accepts a typed taxi route only if it is the assigned one, and names it otherwise', () => {
    const w = makeWorld({ station: 'ALL', config: '26' });
    const ac = departureToHold(w, 'DLH555');
    const plan = w.local!.route(ac, 'ENTRY')!;
    expect(plan.via.length).toBeGreaterThan(0);
    const wrong = w.issue('ENTRY VIA ' + plan.via.slice(1).join(' '), ac.id);
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toContain(plan.via.join(' '));
    expect(w.issue('ENTRY VIA ' + plan.via.slice(0, -1).join(' '), ac.id).ok).toBe(false);
    expect(w.issue('ENTRY VIA ' + plan.via.join(' '), ac.id).ok).toBe(true);
  });
});

describe('Tower line-up', () => {
  function queue() {
    const w = makeWorld({ station: 'TWR', config: '26' });
    const make = (callsign: string) => {
      const ac = w.traffic.placeDeparture(
        { callsign, flightId: callsign.slice(3), tele: 'Lufthansa', type: 'A320', sid: w.traffic.sidFor('EDDH')!, dest: 'EDDH', rfl: 350 },
        0,
        w.aircraft,
        1013,
      )!;
      w.local!.enter(ac);
      return ac;
    };
    const first = make('DLH601');
    const second = make('DLH602');
    until(w, first, () => first.onFrequency);
    return { w, first, second };
  }
  it('refuses line up and wait while the runway is occupied by an aircraft lined up', () => {
    const { w, first, second } = queue();
    command(w, first, 'LUAW');
    until(w, first, () => first.local!.phase === 'LINED');
    until(w, second, () => second.onFrequency);
    expect(w.issue('LUAW', second.id).error).toMatch(/occupied/);
  });
  it('allows line up and wait behind a departure that is rolling and clear of the line-up point, but not takeoff', () => {
    const { w, first, second } = queue();
    command(w, first, 'TO');
    until(w, second, () => second.onFrequency, 600);
    until(w, first, () => first.local!.phase === 'ROLL', 300);
    // At brake release the first aircraft is still at the line-up point.
    expect(w.issue('LUAW', second.id).ok).toBe(false);
    let accepted = false;
    for (let i = 0; i < 60 && first.local!.phase === 'ROLL' && !accepted; i++) {
      w.step();
      accepted = w.issue('LUAW', second.id).ok;
    }
    expect(accepted).toBe(true);
    expect(first.local!.phase).toBe('ROLL');
    expect(w.issue('TO', second.id).ok).toBe(false);
  });
});
