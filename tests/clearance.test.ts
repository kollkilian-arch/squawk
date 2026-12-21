import { describe, it, expect } from 'vitest';
import { review } from '../src/game/clearance';
import { makeAircraft, makeWorld } from './helpers';

describe('Radar clearance builder', () => {
  it('previews the complete call and transmits once via the normal command path', () => {
    const w = makeWorld();
    const ac = makeAircraft({ alt: 9000 });
    w.addAircraft(ac);
    const radio: string[] = [];
    w.onTransmission(t => radio.push(t.text));
    const result = review(w, ac, { radar: ['L240', 'A5000', 'S180', 'ILS26R'] });
    if ('error' in result) throw Error(result.error);
    expect(result.text).toContain('turn left heading 240, descend');
    expect(result.text).toContain('reduce speed 180 kt, cleared ILS approach runway 26R');
    expect(radio).toEqual([]);
    expect(ac.assignedHeadingMag).toBeNull();
    expect(w.issue(result.input, ac.id).ok).toBe(true);
    expect(radio).toEqual([result.text]);
  });

  it('blocks invalid combinations, premature transfers and stale drafts', () => {
    const w = makeWorld({ station: 'ALL' });
    const ac = makeAircraft();
    w.addAircraft(ac);
    for (const radar of [['H361'], ['HOLD ROKIL', 'ILS26R'], ['TWR'], ['S110'], ['GA', 'L180']])
      expect(review(w, ac, { radar })).toHaveProperty('error');
    const draft = { radar: ['D GUDEG', 'S190'] };
    expect(review(w, ac, draft)).toHaveProperty('text');
    ac.onFrequency = false;
    expect(review(w, ac, draft)).toHaveProperty('error');
  });
});
