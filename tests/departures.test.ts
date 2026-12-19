import { describe, expect, it } from 'vitest';
import { altFromFL, sidLabel } from '../src/sim/airspace';
import { bearing, dist } from '../src/sim/geo';
import { checkSafety } from '../src/sim/separation';
import type { Aircraft } from '../src/sim/types';
import trafficJson from '../src/data/traffic.json';
import { makeAircraft, makeWorld } from './helpers';

function departure(w: ReturnType<typeof makeWorld>, sid: string, callsign = 'DLH1AB', time = w.time): Aircraft {
  const ac = w.traffic.placeDeparture(
    { callsign, tele: 'Lufthansa', flightId: callsign.slice(3), type: 'A320', dest: 'EDDH', sid, rfl: 350 },
    time,
    w.aircraft,
    w.qnh,
  );
  if (!ac) throw new Error('departure not placed');
  w.addAircraft(ac);
  return ac;
}

function run(w: ReturnType<typeof makeWorld>, s: number, each?: () => void) {
  for (let i = 0; i < s; i++) {
    w.step(1);
    each?.();
  }
}

describe('SID data (AIP Germany AD 2 EDDM 5-7)', () => {
  const w = makeWorld();
  const as = w.airspace;

  it('loads the RNAV overlay SIDs for all four runways', () => {
    expect(as.sids.size).toBeGreaterThan(50);
    for (const rwy of ['08L', '08R', '26L', '26R']) {
      expect([...as.sids.values()].filter((s) => s.runway === rwy).length).toBeGreaterThan(10);
    }
    expect(sidLabel('GIVMI6S')).toBe('GIVMI 6S');
  });

  it('uses the current AIP designators', () => {
    for (const n of ['TULSI7S', 'BIBAG4N', 'KIRDI4N', 'OBAXA6N', 'ROTAX4N', 'TULSI4N', 'TURBU7N', 'VAVOR4N', 'TULSI3E', 'TULSI2Q', 'ALG2N', 'GIVMI1N']) {
      expect(as.sids.has(n), n).toBe(true);
    }
    expect(as.sids.has('TULSI6S')).toBe(false);
  });

  it('GIVMI 6S / RIDAR 6S legs match the RNAV overlay chart (5-7-30)', () => {
    const f = (n: string) => as.fixes.get(n)!;
    const der = as.runways.get('08R')!.thr; // departure end of 26L
    const legs: [ReturnType<typeof f>, string, number, number][] = [
      [der, 'DM052', 263.8, 4.9],
      [f('DM052'), 'DM055', 306.8, 9.4],
      [f('DM055'), 'GIVMI', 349.7, 16.8],
      [f('DM053'), 'DM054', 263.3, 1.6],
      [f('DM054'), 'RIDAR', 314.0, 24.7],
    ];
    for (const [a, b, trk, nm] of legs) {
      expect(dist(a, f(b)), b).toBeCloseTo(nm, 0);
      expect(Math.abs(bearing(a, f(b)) - trk), b).toBeLessThan(1.5);
    }
    expect(as.sids.get('GIVMI6S')!.legs.map((l) => l.fix)).toEqual(['DM052', 'DM055', 'GIVMI']);
    expect(as.sids.get('GIVMI6S')!.legs[0].maxIas).toBe(220);
  });

  it('north SIDs use Munich Radar 123.905, south SIDs 127.955', () => {
    expect(as.sids.get('GIVMI6S')!.sector).toBe('N');
    expect(as.sids.get('ALG2N')!.sector).toBe('S');
    expect(as.stations.departure.N.freq).toBe('123.905');
    expect(as.stations.departure.S.freq).toBe('127.955');
  });

  it('every destination has a SID in both configurations, off the right runway', () => {
    for (const config of ['26', '08']) {
      const cw = makeWorld({ config });
      for (const [dest, exit] of Object.entries(trafficJson.destExit)) {
        const sid = cw.traffic.sidFor(dest);
        expect(sid, `${dest} ${config}`).not.toBeNull();
        const s = cw.airspace.sids.get(sid!)!;
        expect(s.exit).toBe(exit);
        const north = ['GIVMI', 'EVIVA', 'INPUD', 'ANKER', 'AKINI'].includes(exit);
        expect(s.runway).toBe(config === '26' ? (north ? '26R' : '26L') : north ? '08L' : '08R');
      }
    }
  });
});

describe('departures', () => {
  it('appear just past the departure end, climbing, and call Munich Radar with the SID', () => {
    const w = makeWorld();
    const tx: string[] = [];
    w.onTransmission((t) => tx.push(t.text));
    const ac = departure(w, 'GIVMI6S');
    const der = w.airspace.runways.get('08R')!.thr;
    expect(dist(ac.pos, der)).toBeLessThan(2);
    expect(ac.kind).toBe('dep');
    expect(ac.clearedFL).toBe(70);
    run(w, 30);
    expect(tx.some((t) => /^Munich Radar, DLH1AB, GIVMI 6S, passing \d+ ft climbing FL070/.test(t))).toBe(true);
    expect(ac.alt).toBeGreaterThan(3000);
  });

  it('fly the SID, keep the speed limits and level off at FL70', () => {
    const w = makeWorld();
    const ac = departure(w, 'GIVMI6S');
    const events: string[] = [];
    w.onEvent((e) => events.push(e.kind));
    let nearDM055 = Infinity;
    let maxIasBeforeDM052 = 0;
    const dm052 = w.airspace.fixes.get('DM052')!;
    const dm055 = w.airspace.fixes.get('DM055')!;
    run(w, 600, () => {
      nearDM055 = Math.min(nearDM055, dist(ac.pos, dm055));
      if (ac.lateral.kind === 'route' && ac.lateral.index === 0 && dist(ac.pos, dm052) > 1) maxIasBeforeDM052 = Math.max(maxIasBeforeDM052, ac.ias);
    });
    expect(nearDM055).toBeLessThan(1.5);
    expect(maxIasBeforeDM052).toBeLessThanOrEqual(221);
    expect(Math.abs(ac.alt - altFromFL(70, w.qnh))).toBeLessThan(50);
    expect(events).not.toContain('msaw');
  });

  it('Center accepts only departures, and only away from the airport', () => {
    const w = makeWorld();
    const ac = departure(w, 'GIVMI6S');
    run(w, 30);
    expect(w.issue('DLH1AB CTR', null).error).toMatch(/not accept yet/);
    expect(w.issue('DLH1AB TWR', null).error).toMatch(/Center/);
    expect(w.issue('DLH1AB ILS26L', null).error).toMatch(/departure/);
    const arr = makeAircraft({ callsign: 'BAW1' });
    w.addAircraft(arr);
    expect(w.issue('BAW1 CTR', null).error).toMatch(/Tower/);
    ac.pos = { x: -10, y: 15 };
    expect(w.issue('DLH1AB CTR', null).ok).toBe(true);
  });

  it('score a handoff, penalise one still level at FL70, and Center climbs them to cruise', () => {
    const w = makeWorld();
    const a = departure(w, 'GIVMI1N', 'DLH1AB');
    const b = departure(w, 'ALG2S', 'DLH2CD');
    run(w, 30);
    a.pos = { x: -10, y: 15 };
    b.pos = { x: -25, y: -10 };
    expect(w.issue('DLH1AB F240 CTR', null).ok).toBe(true);
    expect(w.issue('DLH2CD CTR', null).ok).toBe(true);
    run(w, 40);
    expect(a.control).toBe('transferred');
    expect(b.control).toBe('transferred');
    expect(w.score.departed).toBe(2);
    expect(w.score.lowHandoffs).toBe(1);
    run(w, 60);
    expect(a.clearedFL).toBe(350);
    expect(b.clearedFL).toBe(350);
  });

  it('simultaneous departures off both parallel runways are not a loss of separation', () => {
    const w = makeWorld();
    const a = departure(w, 'GIVMI1N', 'DLH1AB'); // 26R
    const b = departure(w, 'ALG2S', 'DLH2CD'); // 26L
    b.alt = a.alt;
    const res = checkSafety(w.aircraft, w.airspace);
    expect(dist(a.pos, b.pos)).toBeLessThan(3);
    expect(res.los.length).toBe(0);
    expect(res.msaw.length).toBe(0);
  });

  it('spawn from the generator in a mixed session', () => {
    const w = makeWorld({ spawn: true, depInterval: 90, meanInterval: 100 });
    run(w, 1800);
    const kinds = new Set<string>();
    // completed or live: count departures seen via strips of live aircraft
    for (const a of w.aircraft) kinds.add(a.kind);
    expect(kinds.has('dep')).toBe(true);
  });
});
