import { expect, it } from 'vitest';
import {
  approachZone,
  NTZ_HALF_NM,
  parallelDeviation,
  parallelThreats,
  simultaneousMissed,
} from '../src/sim/parallel';
import { runwayFrame, type RunwayEnd } from '../src/sim/airspace';
import { dirVec } from '../src/sim/geo';
import { gsAltitude, updateAircraft } from '../src/sim/aircraft';
import { radarConflict } from '../src/sim/separation';
import { startMissedApproach } from '../src/sim/pilot';
import { RadarForecast } from '../src/game/radar-tools';
import { makeAircraft, makeWorld } from './helpers';

function onFinal(r: RunwayEnd, along: number, xte = 0) {
  const track = dirVec(r.course),
    right = dirVec(r.course + 90);
  return makeAircraft({
    pos: { x: r.thr.x - track.x * along + right.x * xte, y: r.thr.y - track.y * along + right.y * xte },
    alt: gsAltitude(r, along),
    ias: 150,
    gs: 150,
    track: r.course,
    hdg: r.course,
    expectedRunway: r.id,
    lateral: { kind: 'loc', runway: r.id },
    approach: { runway: r.id, locCaptured: true, locEstablished: true, gsCaptured: true },
  });
}

it.each(['08', '26'])('protects and monitors both %s final approach streams', (config) => {
  const w = makeWorld({ config });
  const [left, right] = ['L', 'R'].map((side) => w.airspace.runways.get(config + side)!);
  const a = onFinal(left, 10),
    b = onFinal(right, 10);
  expect(radarConflict(a, b, w.airspace)).toBe(false);
  b.approach!.locEstablished = false;
  expect(radarConflict(a, b, w.airspace)).toBe(true);
  b.approach!.locEstablished = true;
  const mid = runwayFrame(left, right.thr).xte / 2;
  const zone = approachZone(w.airspace, left.id)!;
  expect(runwayFrame(left, zone[0]).xte).toBeCloseTo(mid - NTZ_HALF_NM);
  expect(runwayFrame(left, zone[3]).xte).toBeCloseTo(mid + NTZ_HALF_NM);
  expect(parallelDeviation(onFinal(left, 10, mid - NTZ_HALF_NM - 0.02), w.airspace)).toBe('deviation');
  const intrusion = onFinal(left, 10, mid);
  expect(parallelDeviation(intrusion, w.airspace)).toBe('NTZ');
  expect(parallelThreats([intrusion, b], w.airspace).get(b.id)).toBe(intrusion);
  expect(radarConflict(intrusion, b, w.airspace)).toBe(true);
  w.addAircraft(intrusion);
  w.addAircraft(b);
  const sweep = new RadarForecast(w);
  intrusion.pos = a.pos;
  expect(sweep.ntzThreats.get(b.id)?.id).toBe(intrusion.id);
  expect(sweep.project(intrusion.id, [], 30).ntzAt).toBe(0);
  expect(new RadarForecast(w).ntzThreats.size).toBe(0);
});

it.each(['08', '26'])('flies a simultaneous missed approach on %s and clears the release hold', (config) => {
  const w = makeWorld({ config, wind: { dir: 210, speed: 14 } });
  const r = ['L', 'R'].map((side) => w.airspace.runways.get(config + side)!);
  const a = r.map((runway) => onFinal(runway, 1));
  for (const ac of a) startMissedApproach(ac, w);
  expect(simultaneousMissed(a, w.airspace, r[0].id)).toBe(true);
  expect(simultaneousMissed(a, w.airspace, r[1].id)).toBe(true);
  const turned = new Set<string>();
  for (let t = 0; t < 270; t++) {
    for (const [i, ac] of a.entries()) {
      updateAircraft(ac, 1, w);
      if (ac.lateral.kind === 'direct' && !turned.has(ac.id)) {
        const gate = r[i].missed.outboundDme!;
        const beacon = w.airspace.fixInfo.get(gate.station)!;
        const frame = runwayFrame(r[i], ac.pos);
        const antenna = runwayFrame(r[i], beacon.pos);
        expect(frame.along).toBeLessThan(antenna.along);
        const range = Math.hypot(frame.along - antenna.along, frame.xte - antenna.xte,
          (ac.alt - beacon.elevation!) / 6076.12);
        expect(range).toBeGreaterThanOrEqual(gate.nm);
        expect(range).toBeLessThan(gate.nm + .11);
        expect(ac.lateral.fix).toBe(r[i].missed.fix);
        expect(ac.alt).toBeGreaterThanOrEqual(r[i].missed.turnAlt!);
        turned.add(ac.id);
      }
    }
    expect(radarConflict(a[0], a[1], w.airspace)).toBe(false);
  }
  expect(turned.size).toBe(2);
  expect(simultaneousMissed(a, w.airspace, r[0].id)).toBe(false);
});

it.each(['08', '26'])(
  'cancels the existing Tower release during paired missed approaches on %s',
  async (config) => {
    const w = makeWorld({ config, position: 'TWR' });
    const [id] = w.departureRunways;
    const r = w.airspace.runways.get(id)!;
    const { layout } = await import('../src/sim/surface');
    const dep = makeAircraft({ kind: 'dep', expectedRunway: id, gs: 0, ias: 0, alt: r.elevation });
    const m = layout(r, dep.type);
    dep.pos = m.hold;
    dep.local = {
      phase: 'SHORT',
      owner: 'TWR',
      linked: true,
      route: [],
      stand: '',
      intersection: m.holdName,
    };
    w.addAircraft(dep);
    w.tower.request('release', id, dep);
    for (let i = 0; i < 5; i++) w.step();
    expect(w.tower.tickets.get('release' + id)?.state).toBe('approved');
    for (const approach of w.arrivalRunways) {
      const ac = onFinal(w.airspace.runways.get(approach)!, 1);
      startMissedApproach(ac, w);
      w.addAircraft(ac);
    }
    expect(w.issue('TO', dep.id).error).toMatch(/simultaneous missed/);
    w.step();
    expect(w.tower.tickets.has('release' + id)).toBe(false);
    for (const a of w.aircraft.filter((a) => a.kind === 'arr')) a.done = 'left';
    w.step();
    expect(w.issue('TO', dep.id).ok).toBe(true);
  },
);

it('AI sends a go-around to the threatened arrival without clearing the intruder to the other runway', () => {
  const w = makeWorld({ position: 'DEL', config: '26', living: true, realism: 'beginner' });
  const left = w.airspace.runways.get('26L')!;
  const right = w.airspace.runways.get('26R')!;
  const a = onFinal(left, 9, runwayFrame(left, right.thr).xte / 2);
  a.lateral = { kind: 'heading', heading: left.course };
  const b = onFinal(right, 9);
  a.lastContactCall = b.lastContactCall = -30;
  const calls: string[] = [];
  w.onTransmission(tx => calls.push(tx.text));
  w.addAircraft(a);
  w.addAircraft(b);
  w.step();
  expect(calls.some(t => t.includes(b.callsign + ', go around'))).toBe(true);
  for (let t = 0; t < 20; t++) w.step();
  expect(b.lateral.kind).toBe('missed');
  expect(a.expectedRunway).toBe(left.id);
  expect(w.score.points).toBe(0);
});

it.each([
  ['08L', 'DMN', 'L', 'MIQ'], ['26R', 'DMN', 'R', 'MIQ'],
  ['08R', 'DMS', 'R', 'OTT'], ['26L', 'DMS', 'L', 'OTT'],
])('%s waits for both the outbound %s range and 1,900 ft', (id, station, turn, fix) => {
  const w = makeWorld({ config: id.slice(0, 2) });
  const runway = w.airspace.runways.get(id)!;
  const beacon = w.airspace.fixInfo.get(station)!;
  expect(runway.missed).toMatchObject({
    turnAlt: 1900, outboundDme: { station, nm: 1 }, turn, fix, alt: 5000,
  });
  const course = dirVec(runway.course);
  const at = (outbound: number, altitude: number) => {
    const ac = onFinal(runway, 1);
    ac.pos = { x: beacon.pos.x + outbound * course.x, y: beacon.pos.y + outbound * course.y };
    ac.alt = altitude;
    startMissedApproach(ac, w);
    updateAircraft(ac, .1, w);
    return ac;
  };
  expect(at(-1.1, 2000).lateral.kind).toBe('missed'); // Same DME on the inbound side.
  expect(at(.9, 2000).lateral.kind).toBe('missed'); // Altitude reached first.
  expect(at(1.1, 1800).lateral.kind).toBe('missed'); // DME reached first.
  expect(at(1.1, 1900).lateral).toMatchObject({ kind: 'direct', fix, thenHold: true });
  const height = (1900 - beacon.elevation!) / 6076.12;
  const acrossAt = Math.sqrt(1 - height * height);
  expect(at(acrossAt + .0001, 1900).lateral.kind).toBe('direct'); // Slant range, slightly under one ground NM.
  expect(at(acrossAt - .0001, 1900).lateral.kind).toBe('missed');
});
