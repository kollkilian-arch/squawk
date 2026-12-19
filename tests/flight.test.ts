import { describe, expect, it } from 'vitest';
import { gsAltitude, headingForTrack, updateAircraft } from '../src/sim/aircraft';
import { runwayFrame } from '../src/sim/airspace';
import { angleDiff, dist } from '../src/sim/geo';
import { Wind } from '../src/sim/wind';
import { makeAircraft, makeWorld } from './helpers';

describe('flight model', () => {
  it('turns at standard rate (3°/s)', () => {
    const w = makeWorld();
    const ac = makeAircraft({ hdg: 0, lateral: { kind: 'heading', heading: 90 } });
    for (let i = 0; i < 10; i++) updateAircraft(ac, 1, w);
    expect(ac.hdg).toBeCloseTo(30, 5);
  });

  it('respects a forced turn direction', () => {
    const w = makeWorld();
    const ac = makeAircraft({ hdg: 0, lateral: { kind: 'heading', heading: 90, turn: 'L' } });
    updateAircraft(ac, 1, w);
    expect(ac.hdg).toBeCloseTo(357, 5);
  });

  it('descends at the type descent rate and levels off', () => {
    const w = makeWorld();
    const ac = makeAircraft({ alt: 10000, clearedAlt: 5000 });
    for (let i = 0; i < 60; i++) updateAircraft(ac, 1, w);
    expect(ac.alt).toBeCloseTo(10000 - ac.type.descent, 0);
    for (let i = 0; i < 300; i++) updateAircraft(ac, 1, w);
    expect(ac.alt).toBe(5000);
  });

  it('crabs into the wind to hold a ground track', () => {
    const wind = new Wind(360, 30); // from north, pushes south
    const hdg = headingForTrack(270, 250, wind.vector(0));
    expect(angleDiff(270, hdg)).toBeGreaterThan(5); // points right (north) of track
    const w = makeWorld();
    (w as unknown as { wind: Wind }).wind = wind;
    const ac = makeAircraft({ alt: 0, clearedAlt: 0, ias: 250, hdg, lateral: { kind: 'heading', heading: hdg } });
    for (let i = 0; i < 120; i++) updateAircraft(ac, 1, w);
    expect(Math.abs(angleDiff(270, ac.track))).toBeLessThan(0.5);
  });

  it('flies an RNAV transition to its end point, then maintains track (AIP: "expect radar vectoring")', () => {
    const w = makeWorld();
    const tr = w.airspace.transitions.get('BETOS26')!;
    const start = w.airspace.fixes.get(tr.fixes[0])!;
    const ac = makeAircraft({ pos: { ...start }, hdg: 40, alt: 11000, clearedAlt: 11000, ias: 250, lateral: { kind: 'route', fixes: tr.fixes, index: 1 } });
    for (let i = 0; i < 1800 && ac.lateral.kind === 'route'; i++) updateAircraft(ac, 1, w);
    expect(ac.lateral.kind).toBe('heading');
    expect(dist(ac.pos, w.airspace.fixes.get('DM459')!)).toBeLessThan(1);
    expect(Math.abs(angleDiff(ac.track, 83.4))).toBeLessThan(5); // downwind 080° magnetic
  });
});

describe('ILS', () => {
  it('captures the localizer from a 30° intercept and the glideslope from below', () => {
    const w = makeWorld();
    const rwy = w.airspace.runways.get('26R')!;
    // 14 NM final, 2 NM right of course (north side for a westbound runway), heading 30° into the course.
    const course = rwy.course;
    const c = (course * Math.PI) / 180;
    const pos = {
      x: rwy.thr.x - Math.sin(c) * 14 + Math.cos(c) * 2,
      y: rwy.thr.y - Math.cos(c) * 14 - Math.sin(c) * 2,
    };
    const hdg = (course - 30 + 360) % 360;
    const ac = makeAircraft({ pos, hdg, track: hdg, alt: 4000, clearedAlt: 4000, ias: 180, gs: 180, lateral: { kind: 'heading', heading: hdg } });
    ac.approach = { runway: '26R', locCaptured: false, locEstablished: false, gsCaptured: false };
    let t = 0;
    for (; t < 600 && !ac.approach?.gsCaptured; t++) updateAircraft(ac, 1, w);
    expect(ac.approach?.locCaptured).toBe(true);
    expect(ac.approach?.locEstablished).toBe(true);
    expect(ac.approach?.gsCaptured).toBe(true);
    const f = runwayFrame(rwy, ac.pos);
    expect(Math.abs(f.xte)).toBeLessThan(0.3);
    expect(Math.abs(ac.alt - gsAltitude(rwy, f.along))).toBeLessThan(300);
  });

  it('lands when handed to Tower; goes around without a handoff', () => {
    for (const handoff of [true, false]) {
      const w = makeWorld();
      const rwy = w.airspace.runways.get('26L')!;
      const c = (rwy.course * Math.PI) / 180;
      const ac = makeAircraft({
        pos: { x: rwy.thr.x - Math.sin(c) * 14, y: rwy.thr.y - Math.cos(c) * 14 },
        hdg: rwy.course, track: rwy.course, alt: 5000, clearedAlt: 5000, ias: 180, // FAF altitude per AIP
        lateral: { kind: 'heading', heading: rwy.course },
      });
      w.addAircraft(ac);
      const events: string[] = [];
      w.onEvent((e) => events.push(e.kind));
      w.transmit(ac, handoff ? [{ k: 'ils', rwy: '26L' }, { k: 'handoff', to: 'TWR' }] : [{ k: 'ils', rwy: '26L' }]);
      for (let t = 0; t < 600 && events.length === 0; t++) w.step(1);
      expect(events[0]).toBe(handoff ? 'landed' : 'goAround');
    }
  });
});

describe('full arrival, vectored like a player would', () => {
  it('ROKIL arrival: STAR → downwind → base → ILS 26R → Tower → landed, no alerts', () => {
    const w = makeWorld();
    const spec = { callsign: 'DLH4AB', tele: 'Lufthansa', flightId: '4AB', type: 'A320', origin: 'EGLL', star: 'ROKIL26', fl: 150 };
    const ac = w.traffic.place(spec, 0, [], w.qnh)!;
    w.addAircraft(ac);
    const kinds: string[] = [];
    const radio: string[] = [];
    w.onEvent((e) => kinds.push(e.kind));
    w.onTransmission((t) => radio.push(`${t.from}: ${t.text}`));
    const rwy = w.airspace.runways.get('26R')!;
    let phase = 0;
    for (let t = 0; t < 3600 && !ac.done; t++) {
      w.step(1);
      const f = runwayFrame(rwy, ac.pos);
      if (phase === 0 && ac.onFrequency) { expect(w.issue('DLH4AB A50 S220', null).ok).toBe(true); phase = 1; }
      else if (phase === 1 && ac.pos.y > 3 && f.along > 15) { w.issue('4AB R170 S180', null); phase = 2; }
      else if (phase === 2 && f.xte < 2) { expect(w.issue('4AB R230 ILS26R', null)).toMatchObject({ ok: true }); phase = 3; }
      else if (phase === 3 && ac.approach?.locEstablished) { w.issue('4AB TWR', null); phase = 4; }
    }
    expect(phase).toBe(4);
    expect(ac.done).toBe('landed');
    expect(kinds).toEqual(['landed']);
    expect(radio.some((r) => r.includes('cleared ILS approach runway 26R, DLH4AB'))).toBe(true);
  });
});
