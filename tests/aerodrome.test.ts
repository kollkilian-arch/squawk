import { runwayStatus } from '../src/sim/runway-status';
import { describe, expect, it } from 'vitest';
import { readSettings, settingsQuery } from '../src/game/settings';
import type { Aircraft } from '../src/sim/types';
import { World } from '../src/sim/world';
import { localActions, type LocalStation } from '../src/sim/aerodrome';

function flight(station: LocalStation, kind: 'arr' | 'dep', config = '26') {
  const w = new World({ seed: 39, station, config, meanInterval: kind === 'arr' ? 100 : 0, depInterval: kind === 'dep' ? 100 : 0 });
  for (let i = 0; i < 100 && !w.aircraft.length; i++) w.step();
  w.spawnEnabled = false;
  const ac = w.aircraft[0];
  expect(ac.kind).toBe(kind);
  return { w, ac };
}

function wait(w: World, ac: Aircraft, phase: string) {
  for (let i = 0; i < 600 && ac.local?.phase !== phase; i++) w.step();
  expect(ac.local?.phase).toBe(phase);
}

function issue(w: World, ac: Aircraft, cmd: string) {
  expect(w.issue(cmd, ac.id)).toMatchObject({ ok: true });
  for (let i = 0; i < 30 && ac.local?.pending; i++) w.step();
  expect(ac.local?.pending).toBeUndefined();
}

describe('Munich local stations', () => {
  it('round-trips the selected position and ignores unknown stations', () => {
    for (const station of ['DEL', 'GRD', 'TWR']) {
      const settings = readSettings('?station=' + station);
      expect(readSettings(settingsQuery(settings)).station).toBe(station);
    }
    expect(readSettings('?station=unknown').station).toBeUndefined();
  });

  it('Delivery clears the filed SID and squawk before releasing to Ground', () => {
    const { w, ac } = flight('DEL', 'dep');
    const radio: string[] = [];
    w.onTransmission((t) => radio.push(t.text));
    expect(w.issue('GRD', ac.id).ok).toBe(false);
    expect(w.issue('H180', ac.id).ok).toBe(false);
    expect(w.issue(ac.callsign + ' clr', null).ok).toBe(true);
    expect(w.issue('CLR', ac.id).ok).toBe(false);
    wait(w, ac, 'CLEARED');
    expect(radio.filter((t) => t.includes(ac.squawk))).toHaveLength(2);
    expect(radio.join(' ')).toContain(ac.dest);
    issue(w, ac, 'GRD');
    expect(radio.join(' ')).toContain('Munich Ground');
    expect(w.score.departed).toBe(1);
    expect(w.issue('GRD', ac.id).ok).toBe(false);
  });

  it('does not apply airborne departure spacing to traffic at stands', () => {
    const w = new World({ seed: 39, station: 'GRD' });
    for (let i = 0; i < 12; i++) w.step();
    expect(w.aircraft.map((a) => a.local?.phase)).toEqual(['INBOUND', 'STAND']);
  });

  it('Ground can pause and resume taxi to the holding point', () => {
    const { w, ac } = flight('GRD', 'dep');
    expect(w.issue('TAXI', ac.id).ok).toBe(false);
    issue(w, ac, 'PUSH');
    wait(w, ac, 'READY');
    issue(w, ac, 'TAXI');
    issue(w, ac, 'HOLD');
    const pos = { ...ac.pos };
    for (let i = 0; i < 10; i++) w.step();
    expect(ac.pos).toEqual(pos);
    issue(w, ac, 'TAXI');
    wait(w, ac, 'HOLDING');
    issue(w, ac, 'TWR');
    expect(w.score.departed).toBe(1);
  });

  it('Ground parks an inbound flight', () => {
    const { w, ac } = flight('GRD', 'arr', '08');
    issue(w, ac, 'TAXI');
    wait(w, ac, 'DONE');
    expect(w.score.landed).toBe(1);
    expect(w.score.losEvents).toBe(0);
  });

  it.each(['08', '26'])('Tower clears a landing and transfers after rollout on %s', (config) => {
    const { w, ac } = flight('TWR', 'arr', config);
    issue(w, ac, 'LAND');
    expect(w.issue('GRD', ac.id).ok).toBe(false);
    wait(w, ac, 'VACATED');
    expect(w.score.landed).toBe(1);
    issue(w, ac, 'GRD');
    expect(ac.control).toBe('transferred');
  });

  it('Tower sends an uncleared arrival around for Approach', () => {
    const { w, ac } = flight('TWR', 'arr');
    wait(w, ac, 'MISSED');
    expect(w.score.goArounds).toBe(1);
    issue(w, ac, 'APP');
    expect(w.score.points).toBe(-150);
  });

  it.each(['TO', 'ITO'])('accepts %s while lining up and rolls without stopping', (cmd) => {
    const { w, ac } = flight('TWR', 'dep');
    issue(w, ac, 'LUAW');
    wait(w, ac, 'ENTERING');
    expect(w.issue(cmd, ac.id).ok).toBe(true);
    const phases = new Set<string>();
    for (let i = 0; i < 90 && ac.local!.phase !== 'ROLL'; i++) {
      w.step();
      phases.add(ac.local!.phase);
    }
    expect([...phases]).toEqual(['ENTERING', 'ROLL']);
  });

  it('applies a takeoff clearance when the aircraft reaches the centre line during the readback', () => {
    const { w, ac } = flight('TWR', 'dep');
    issue(w, ac, 'LUAW');
    wait(w, ac, 'ENTERING');
    ac.local!.route = ac.local!.route.slice(-1);
    ac.pos = { ...ac.local!.route[0] };
    expect(w.issue('TO', ac.id).ok).toBe(true);
    w.step();
    expect(ac.local!.phase).toBe('LINED');
    wait(w, ac, 'ROLL');
  });

  it('expedites runway entry and keeps rolling on an immediate departure', () => {
    const normal = flight('TWR', 'dep');
    const { w, ac } = flight('TWR', 'dep');
    const replies: string[] = [];
    w.onTransmission(t => { if (t.from === 'PILOT') replies.push(t.text); });
    expect(localActions(ac)).toContainEqual(['ITO', 'Immediate departure']);
    issue(w, ac, 'ITO');
    expect(replies.join(' ')).toContain('cleared for immediate takeoff');
    wait(w, ac, 'ROLL');
    expect(ac.gs).toBeGreaterThan(0);
    wait(w, ac, 'AIRBORNE');
    issue(normal.w, normal.ac, 'TO');
    wait(normal.w, normal.ac, 'AIRBORNE');
    expect(w.time).toBeLessThan(normal.w.time);
  });

  it('accepts immediate departure after lineup but not for an arrival', () => {
    const { w, ac } = flight('TWR', 'dep');
    issue(w, ac, 'LUAW');
    wait(w, ac, 'LINED');
    issue(w, ac, 'IMMEDIATE');
    expect(ac.local?.phase).toBe('ROLL');
    const inbound = flight('TWR', 'arr');
    expect(inbound.w.issue('ITO', inbound.ac.id).ok).toBe(false);
  });

  it('Tower clears takeoff and transfers after liftoff while an arrival has its own clearance', () => {
    const { w, ac } = flight('TWR', 'dep');
    const arrival = flight('TWR', 'arr').ac;
    arrival.expectedRunway = ac.expectedRunway;
    w.local!.enter(arrival);
    while (!arrival.onFrequency && w.time < 40) w.step();
    expect(arrival.onFrequency).toBe(true);
    expect(w.issue('LUAW', ac.id).ok).toBe(true);
    // Clearances are not checked against traffic. The consequences come later.
    expect(w.issue('LAND', arrival.id).ok).toBe(true);
    wait(w, ac, 'LINED');
    expect(w.issue('DEP', ac.id).ok).toBe(false);
    issue(w, ac, 'TO');
    wait(w, ac, 'AIRBORNE');
    issue(w, ac, 'DEP');
    expect(w.score.departed).toBe(1);
    expect(w.score.collisions).toBe(0);
  });

  it('sends an arrival around when the runway is occupied on short final, whatever the clearance', () => {
    const { w, ac } = flight('TWR', 'dep');
    const arrival = flight('TWR', 'arr').ac;
    arrival.expectedRunway = ac.expectedRunway;
    w.local!.enter(arrival);
    while (!arrival.onFrequency && w.time < 40) w.step();
    expect(w.issue('LAND', arrival.id).ok).toBe(true);
    expect(w.issue('LUAW', ac.id).ok).toBe(true);
    const said: string[] = [];
    w.onTransmission((t) => said.push(t.text));
    for (let i = 0; i < 400 && arrival.local?.phase !== 'MISSED'; i++) w.step();
    expect(arrival.local?.phase).toBe('MISSED');
    expect(said.join(' ')).toMatch(/going around.*runway occupied/);
    expect(w.score.goArounds).toBe(1);
    expect(w.score.collisions).toBe(0);
  });

  it('a collision on the runway is scored and removes both aircraft', () => {
    const { w, ac } = flight('TWR', 'dep');
    const other = flight('TWR', 'dep').ac;
    other.expectedRunway = ac.expectedRunway;
    w.local!.enter(other);
    ac.local!.phase = 'ROLL';
    other.local!.phase = 'ROLLOUT';
    other.pos = { ...ac.pos };
    ac.gs = 80;
    other.gs = 60;
    w.step();
    expect(w.score.collisions).toBe(1);
    expect(w.score.points).toBeLessThanOrEqual(-1000);
    expect(ac.local?.phase).toBe('DONE');
    expect(other.local?.phase).toBe('DONE');
  });
});

describe('ASDE runway monitor', () => {
  function status(w: World, ac: Aircraft) {
    const r = w.airspace.runways.get(ac.expectedRunway)!;
    return runwayStatus(r, w.airspace.runways.get(r.opposite)!, w.aircraft);
  }

  it.each(['08', '26'])('tracks lineup through liftoff on %s without counting a pending clearance', config => {
    const { w, ac } = flight('TWR', 'dep', config);
    expect(w.issue('LUAW', ac.id).ok).toBe(true);
    expect(status(w, ac).state).toBe('VACANT');
    wait(w, ac, 'ENTERING');
    expect(status(w, ac).state).toBe('OCCUPIED');
    wait(w, ac, 'LINED');
    expect(status(w, ac).state).toBe('OCCUPIED');
    issue(w, ac, 'TO');
    expect(status(w, ac).state).toBe('OCCUPIED');
    wait(w, ac, 'AIRBORNE');
    expect(status(w, ac).state).toBe('VACANT');
  });

  it('counts rollout until the arrival vacates, not when cleared to land', () => {
    const { w, ac } = flight('TWR', 'arr');
    issue(w, ac, 'LAND');
    expect(status(w, ac).state).toBe('VACANT');
    wait(w, ac, 'ROLLOUT');
    expect(status(w, ac).state).toBe('OCCUPIED');
    wait(w, ac, 'VACATED');
    expect(status(w, ac).state).toBe('VACANT');
  });

  it('warns both flights on short final and clears the conflict after a go-around', () => {
    const { w, ac } = flight('TWR', 'dep');
    const arrival = flight('TWR', 'arr').ac;
    arrival.expectedRunway = ac.expectedRunway;
    w.local!.enter(arrival);
    while (!arrival.onFrequency && w.time < 40) w.step();
    issue(w, arrival, 'LAND');
    issue(w, ac, 'LUAW');
    wait(w, ac, 'LINED');
    expect(status(w, ac).state).toBe('OCCUPIED');
    for (let i = 0; i < 300 && status(w, ac).state !== 'CONFLICT'; i++) w.step();
    expect(status(w, ac).traffic).toEqual([ac, arrival]);
    expect(status(w, ac).state).toBe('CONFLICT');
    wait(w, arrival, 'MISSED');
    expect(status(w, ac).state).toBe('OCCUPIED');
  });

  it('distinguishes a departure still approaching the hold from two occupants', () => {
    const { w, ac } = flight('TWR', 'dep');
    ac.local!.phase = 'ENTERING';
    ac.local!.route = [ac.pos];
    expect(status(w, ac).state).toBe('VACANT');
    ac.local!.route = [];
    const other = { ...ac, id: 'other', callsign: 'DLH123', local: { ...ac.local!, phase: 'ROLLOUT' as const } };
    w.aircraft.push(other);
    expect(status(w, ac).state).toBe('CONFLICT');
    expect(status(w, ac).traffic).toEqual([ac, other]);
  });

  it('detects an unauthorized entry on the parallel runway even off frequency', () => {
    const { w, ac } = flight('GRD', 'dep');
    const r = w.airspace.runways.get(w.arrivalRunways.find(id => id !== ac.expectedRunway)!)!;
    const opposite = w.airspace.runways.get(r.opposite)!;
    ac.onFrequency = false;
    ac.local!.phase = 'TAXI';
    ac.pos = { x: (r.thr.x + opposite.thr.x) / 2, y: (r.thr.y + opposite.thr.y) / 2 };
    expect(status(w, ac).state).toBe('VACANT');
    expect(runwayStatus(r, opposite, w.aircraft).state).toBe('INCURSION');
    ac.done = 'left';
    expect(runwayStatus(r, opposite, w.aircraft).state).toBe('VACANT');
  });
});
