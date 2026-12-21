import { describe, expect, it } from 'vitest';
import { RadarForecast } from '../src/game/radar-tools';
import { gsAltitude } from '../src/sim/aircraft';
import { dirVec } from '../src/sim/geo';
import { startMissedApproach } from '../src/sim/pilot';
import type { World } from '../src/sim/world';
import { makeAircraft, makeWorld } from './helpers';

function vector(x: number, y: number, heading: number, speed = 180, altitude = 0) {
  return makeAircraft({ pos: { x, y }, alt: altitude, clearedAlt: altitude, track: heading, hdg: heading,
    gs: speed, ias: speed, assignedSpeed: speed, lateral: { kind: 'heading', heading } });
}

function approach(w: World, id: string, miles: number) {
  const r = w.airspace.runways.get(id)!;
  const u = dirVec(r.course);
  const a = makeAircraft({
    expectedRunway: id, alt: gsAltitude(r, miles), track: r.course, hdg: r.course, ias: 170, gs: 170,
    pos: { x: r.thr.x - miles * u.x, y: r.thr.y - miles * u.y },
    approach: { runway: id, locCaptured: true, locEstablished: true, gsCaptured: true },
    lateral: { kind: 'loc', runway: id },
  });
  w.addAircraft(a);
  return a;
}

describe('Radar planning tools', () => {
  it('finds closest approach for crossing, opening, parallel and overtaking pairs', () => {
    const w = makeWorld();
    const east = vector(-5, 0, 90);
    const north = vector(0, -5, 360);
    const parallel = vector(-5, 4, 90);
    const opening = vector(-6, 0, 270);
    const fast = vector(-7, 0, 90, 240);
    const p = new RadarForecast(w, [east, north, parallel, opening, fast]);
    expect(p.closest(east.id, north.id)).toMatchObject({ time: 100, opening: false });
    expect(p.closest(east.id, north.id)!.distance).toBeLessThan(0.001);
    expect(p.closest(east.id, north.id, 60)?.limited).toBe(true);
    expect(p.closest(east.id, opening.id)?.opening).toBe(true);
    expect(p.closest(east.id, parallel.id)).toMatchObject({ distance: 4, opening: false });
    expect(p.closest(east.id, fast.id)?.time).toBe(120);
    expect(p.closest(east.id, 'missing')).toBeUndefined();
  });

  it('uses vertical spacing at closest approach and integrates assigned turns', () => {
    const w = makeWorld();
    const a = vector(0, 0, 90, 200, 4000);
    const b = vector(10, 0, 270, 200, 4000);
    b.clearedAlt = 5200;
    const before = new RadarForecast(w, [a, b]);
    expect(before.closest(a.id, b.id)?.vertical).toBe(1200);
    a.lateral = { kind: 'heading', heading: 180, turn: 'R' };
    const after = new RadarForecast(w, [a, b]);
    expect(after.closest(a.id, b.id)!.distance).toBeGreaterThan(3);
    expect(before.closest(a.id, b.id)!.distance).toBeLessThan(1);
  });

  it('compares conflict intervals without changing the radio, traffic, alerts or score', () => {
    const w = makeWorld();
    const a = vector(-5, 0, 90), b = vector(0, -5, 360);
    w.addAircraft(a);
    w.addAircraft(b);
    const tx: string[] = [];
    w.onTransmission(t => tx.push(t.text));
    const before = structuredClone([w.aircraft, w.score, w.radioStatus(a)]);
    const p = new RadarForecast(w);
    const current = p.project(a.id, [], 180);
    const draft = p.project(a.id, [{ k: 'heading', hdg: 180, turn: 'R' }], 180);
    expect(current.conflicts).toEqual([{ id: b.id, callsign: b.callsign, start: 58, end: 142 }]);
    expect(draft.conflicts).toEqual([]);
    expect(p.project(a.id, [], 60).samples).toHaveLength(61);
    expect(p.project(a.id, [], 60).conflicts[0].end).toBe(60);
    expect([w.aircraft, w.score, w.radioStatus(a)]).toEqual(before);
    expect(tx).toEqual([]);
  });

  it('sequences each parallel independently and compares a draft speed before transmission', () => {
    const w = makeWorld({ config: '26' });
    const lead = approach(w, '26L', 5);
    lead.type = { ...lead.type, recat: 'A' };
    const follower = approach(w, '26L', 9);
    const parallel = approach(w, '26R', 5);
    const p = new RadarForecast(w);
    expect(p.project(lead.id, [], 120).conflicts.some(c => c.id === parallel.id)).toBe(false);
    const sequence = p.arrivals();
    const row = sequence.find(r => r.id === follower.id)!;
    expect(row.gap).toBe(row.eta - sequence.find(r => r.id === lead.id)!.eta);
    expect(row.required).toBe(5);
    expect(row.spacing).toBeGreaterThan(2);
    expect(sequence.find(r => r.id === parallel.id)?.gap).toBeUndefined();
    const trial = p.arrivals({ id: follower.id, commands: [{ k: 'speed', kt: 160 }] });
    expect(trial.find(r => r.id === follower.id)!.gap).toBeGreaterThan(row.gap!);
    expect(p.arrivals()).toEqual(sequence);
    expect(follower.assignedSpeed).toBeNull();
    startMissedApproach(lead, w);
    expect(new RadarForecast(w).arrivals().some(r => r.id === lead.id)).toBe(false);
    expect(p.arrivals()).toHaveLength(3);
  });

  it('updates assignments only on a fresh sweep and drops withdrawn arrivals', () => {
    const w = makeWorld({ config: '26' });
    const a = vector(25, 0, 270);
    w.addAircraft(a);
    const p = new RadarForecast(w);
    a.expectedRunway = '26L';
    expect(p.arrivals()[0]).toMatchObject({ runway: '26R', provisional: true });
    expect(new RadarForecast(w).arrivals()[0].runway).toBe('26L');
    a.done = 'left';
    expect(new RadarForecast(w).arrivals()).toEqual([]);
  });
});
