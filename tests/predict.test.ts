import { describe, expect, it } from 'vitest';
import { updateAircraft } from '../src/sim/aircraft';
import { magToTrue, trueToMag } from '../src/sim/airspace';
import { angleDiff, dist } from '../src/sim/geo';
import { planToPoint, predictPath } from '../src/sim/predict';
import { makeAircraft, makeWorld } from './helpers';

describe('planning tools', () => {
  it('the ruler heading, flown in a crosswind, gets the aircraft to the point', () => {
    const w = makeWorld({ wind: { dir: 180, speed: 30 } });
    const ac = makeAircraft({ pos: { x: 20, y: 0 }, hdg: magToTrue(w.airspace, 270), ias: 220, alt: 6000, clearedAlt: 6000, assignedSpeed: 220 });
    const target = { x: 0, y: 0 };
    const plan = planToPoint(ac, w, target);
    // With a southerly wind a westbound aircraft crabs left of its track, into the wind.
    expect(angleDiff(plan.trackMag, plan.headingMag)).toBeLessThan(-3);
    ac.lateral = { kind: 'heading', heading: magToTrue(w.airspace, plan.headingMag) };
    let closest = Infinity;
    let t = 0;
    for (; t < 1200; t++) {
      updateAircraft(ac, 1, w);
      closest = Math.min(closest, dist(ac.pos, target));
      if (dist(ac.pos, target) > closest + 0.5) break;
    }
    expect(closest).toBeLessThan(0.3);
    expect(Math.abs(t - plan.seconds)).toBeLessThan(plan.seconds * 0.1);
  });

  it('the heading preview turns the way it was told and ends on the new heading', () => {
    const w = makeWorld();
    const ac = makeAircraft({ hdg: magToTrue(w.airspace, 270), ias: 220 });
    const before = structuredClone(ac);
    const path = predictPath(ac, w, { kind: 'heading', mag: 180, turn: 'R' }, 180);
    expect(ac).toEqual(before); // the real aircraft is untouched
    const [a, b] = path.slice(-2);
    const trk = trueToMag(w.airspace, (Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI);
    expect(Math.abs(angleDiff(trk, 180))).toBeLessThan(4); // track, so a little wind drift
    // Right turn from west to south passes through north: the path goes north of the start first.
    expect(Math.max(...path.map((p) => p.y))).toBeGreaterThan(ac.pos.y + 1);
  });

  it('the direct-to preview heads for the fix', () => {
    const w = makeWorld();
    const ac = makeAircraft({ hdg: 0, ias: 220 });
    const fix = w.airspace.fixes.get('MIQ')!;
    const path = predictPath(ac, w, { kind: 'direct', fix: 'MIQ' }, 180);
    expect(dist(path.at(-1)!, fix)).toBeLessThan(dist(ac.pos, fix) - 5);
  });
});

describe('pilot voice choice', async () => {
  const { pickVoices } = await import('../src/ui/comms/tts');
  const v = (name: string, lang = 'en-US', localService = true) => ({ name, lang, localService });

  it('prefers neural and online voices and drops novelty voices', () => {
    const all = [
      v('Samantha'),
      v('Bubbles'),
      v('Microsoft Ryan Online (Natural) - English (United Kingdom)', 'en-GB', false),
      v('Google UK English Male', 'en-GB', false),
      v('Google US English', 'en-US', false),
      v('Anna', 'de-DE'),
    ];
    expect(pickVoices(all).map((x) => x.name)).toEqual([
      'Microsoft Ryan Online (Natural) - English (United Kingdom)',
      'Google UK English Male',
      'Google US English',
    ]);
  });

  it('falls back to the best basic English voices', () => {
    const names = pickVoices([v('Daniel', 'en-GB'), v('Zarvox'), v('Karen', 'en-AU'), v('Thomas', 'fr-FR')]).map((x) => x.name);
    expect(names).toEqual(['Daniel', 'Karen']);
  });
});

describe('neural voice phrasing', async () => {
  const { phrases } = await import('../src/ui/comms/phrases');
  it('splits a call at commas and keeps short pieces with their neighbour', () => {
    expect(phrases('Munich Radar, Lufthansa niner romeo sierra, flight level one one zero descending flight level one hundred, information Charlie')).toEqual([
      'Munich Radar, Lufthansa niner romeo sierra',
      'flight level one one zero descending flight level one hundred, information Charlie',
    ]);
    expect(phrases('Wilco')).toEqual(['Wilco']);
  });
});
