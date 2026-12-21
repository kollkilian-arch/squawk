import { guidance } from '../src/game/guidance';
import { review } from '../src/game/clearance';
import { describe, it, expect } from 'vitest';
import { displayUnit, unitOf, localActions, frequency } from '../src/sim/aerodrome';
import { dist, dirVec } from '../src/sim/geo';
import { makeWorld, makeAircraft } from './helpers';
import type { Aircraft } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { AIRCRAFT_TYPES } from '../src/sim/traffic';
import { groundPath, taxiVia } from '../src/sim/aerodrome';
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

  it.each(['TO', 'ITO'])('lets Tower issue %s while taxiing into the holding point', (cmd) => {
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
    command(w, ac, cmd);
    const phases = new Set<string>();
    for (let i = 0; i < 400 && ac.local!.phase !== 'AIRBORNE'; i++) {
      w.step();
      phases.add(ac.local!.phase);
    }
    expect(ac.local!.phase).toBe('AIRBORNE');
    expect(phases.has('SHORT') || phases.has('HOLDING')).toBe(false);
    expect(phases.has('ENTERING') && phases.has('ROLL')).toBe(true);
  });

  it('reviews a custom taxi route and deferred transfer without moving the aircraft', () => {
    const w = makeWorld({ station: 'ALL', config: '26' });
    const ac = departureToHold(w, 'DLH555');
    const radio: string[] = [];
    w.onTransmission(t => radio.push(t.text));
    const draft = { action: 'ENTRY', via: 'w2 d1', contact: true };
    expect(review(w, ac, { ...draft, via: 'ZZ9' })).toMatchObject({ error: expect.stringMatching(/Unknown taxiway/) });
    expect(review(w, ac, { ...draft, via: 'W2 D1 GRD', contact: false })).toHaveProperty('error');
    const result = review(w, ac, draft);
    if ('error' in result) throw Error(result.error);
    expect(result.text).toContain('at entry N4, contact Munich Ground');
    const custom = guidance(w, ac, 'ENTRY', result, false);
    expect(custom.taxi?.path).toEqual([ac.pos, ...result.plan!.route]);
    expect(custom.taxi?.label).toBe('ENTRY N4');
    const standard = guidance(w, ac, 'ENTRY', review(w, ac, { action: 'ENTRY' }), false);
    expect(standard.taxi?.path.at(-1)).toEqual(custom.taxi?.path.at(-1));
    expect(standard.taxi?.path).not.toEqual(custom.taxi?.path);
    expect(ac.local?.pending).toBeUndefined();
    expect(radio).toEqual([]);
    command(w, ac, result.input);
    expect(radio).toEqual([result.text]);
    expect(review(w, ac, draft)).toHaveProperty('error');
  });

  it('flies a taxi route built from the taxiways the controller names', () => {
    const w = makeWorld({ station: 'ALL', config: '26' });
    const ac = departureToHold(w, 'DLH555');
    const r = w.airspace.runways.get(ac.expectedRunway)!;
    const standard = taxiVia(ac, r, 'ENTRY');
    expect(standard).toEqual(['D5', 'W2', 'D2', 'Center 2', 'D1']);
    // A route the controller composes, not the standard one: straight from W2 to D1.
    expect(w.issue('ENTRY VIA ZZ9', ac.id).error).toMatch(/Unknown taxiway/);
    const bad = w.issue('ENTRY VIA E2 D1', ac.id);
    expect(bad.ok).toBe(false);
    command(w, ac, 'ENTRY VIA W2 D1');
    for (let i = 0; i < 20 && ac.local!.pending; i++) w.step();
    expect(ac.local!.customRoute).toBe(true);
    expect(ac.local!.via!.slice(0, 3)).toEqual(['D5', 'W2', 'D1']);
    expect(ac.local!.via).not.toContain('D2');
    until(w, ac, () => ac.local!.phase === 'ENTRY');
    expect(ac.local!.entry).toBe('N4');
  });

  it('holds short of a taxiway when told to, and carries on when told to', () => {
    const w = makeWorld({ station: 'ALL', config: '26' });
    const ac = departureToHold(w, 'DLH556');
    command(w, ac, 'ENTRY VIA D5 W2 D2 CENTER 2 D1 HOLD SHORT OF D1');
    for (let i = 0; i < 20 && ac.local!.pending; i++) w.step();
    until(w, ac, () => ac.local!.phase === 'STOPPED', 900);
    expect(ac.gs).toBe(0);
    expect(localActions(ac).some(([cmd]) => cmd === 'TAXI')).toBe(true);
    command(w, ac, 'TAXI');
    for (let i = 0; i < 20 && ac.local!.pending; i++) w.step();
    until(w, ac, () => ac.local!.phase === 'ENTRY', 900);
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
  function radio(w: World) {
    const said: string[] = [];
    w.onTransmission((t) => {
      if (t.from === 'PILOT') said.push(t.text);
    });
    return said;
  }
  it.each(['LUAW', 'ITO'])('refuses %s when another aircraft is lined up', (cmd) => {
    const { w, first, second } = queue();
    const said = radio(w);
    command(w, first, 'LUAW');
    until(w, first, () => first.local!.phase === 'LINED');
    until(w, second, () => second.onFrequency);
    // The clearance is accepted. The pilot looks out of the window and says no.
    command(w, second, cmd);
    for (let i = 0; i < 20 && second.local!.pending; i++) w.step();
    expect(said.some((t) => /unable, runway occupied/.test(t))).toBe(true);
    expect(second.local!.phase).toBe('SHORT');
  });
  it('lets the controller line up and clear for takeoff behind a departure that is rolling', () => {
    const { w, first, second } = queue();
    command(w, first, 'TO');
    until(w, second, () => second.onFrequency, 600);
    until(w, first, () => first.local!.phase === 'ROLL', 300);
    command(w, second, 'TO');
    for (let i = 0; i < 20 && second.local!.pending; i++) w.step();
    expect(['ENTERING', 'LINED', 'ROLL']).toContain(second.local!.phase);
    for (let i = 0; i < 300 && second.local!.phase !== 'AIRBORNE'; i++) w.step();
    expect(second.local!.phase).toBe('AIRBORNE');
    expect(w.score.collisions).toBe(0);
  });
});
