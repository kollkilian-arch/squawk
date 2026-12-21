import { describe, expect, it } from 'vitest';
import { review } from '../src/game/clearance';
import { assistanceMode, guidance, suggestion } from '../src/game/guidance';
import { makeAircraft, makeWorld } from './helpers';

describe('Clearance guidance', () => {
  it('uses the entire draft in a two-minute forecast without changing aircraft or radio', () => {
    const w = makeWorld();
    const ac = makeAircraft();
    const traffic = makeAircraft({ pos: { x: 10, y: 0 }, hdg: 90, track: 90, lateral: { kind: 'heading', heading: 90 } });
    w.addAircraft(ac);
    w.addAircraft(traffic);
    const before = structuredClone(w.aircraft);
    const preview = (radar: string[], enabled = true) => guidance(w, ac, '', review(w, ac, { radar }), enabled);
    expect(preview(['H267']).warning).toContain(traffic.callsign);
    expect(preview(['H267'], false).warning).toBeUndefined();
    const climb = preview(['H267', 'FL90', 'S180']);
    expect(climb.path).toHaveLength(25);
    expect(climb.warning).toBeUndefined();
    expect(climb.estimate).toContain('180 kt');
    expect(preview(['R040']).path?.at(-1)?.y).toBeGreaterThan(2);
    expect(w.aircraft).toEqual(before);
    expect(w.radioStatus(ac)).toMatchObject({ seconds: 0, pending: false });
  });

  it('keeps assistance optional in standard and limits expert to optional previews', () => {
    const mode = (realism: 'beginner' | 'standard' | 'expert', enabled: boolean) =>
      assistanceMode(makeWorld({ living: true, realism }), enabled);
    expect(mode('beginner', false)).toEqual({ path: true, advice: true, explain: true });
    expect(mode('standard', false)).toEqual({ path: true, advice: false, explain: false });
    expect(mode('standard', true).advice).toBe(true);
    expect(mode('expert', false).path).toBe(false);
    expect(mode('expert', true)).toEqual({ path: true, advice: false, explain: false });
  });

  it('offers requests as drafts only when the corresponding action is available', () => {
    const ac = makeAircraft({ crew: { delay: 1, request: 'DCT GUDEG' } });
    expect(suggestion(ac, [])?.track).toBe('D GUDEG');
    ac.crew!.request = 'LOWER';
    expect(suggestion(ac, [])?.level).toBe(true);
    ac.local = { phase: 'SHORT', route: [], stand: '1', intersection: 'A' };
    ac.crew!.request = 'IMMEDIATE';
    expect(suggestion(ac, [])).toBeUndefined();
    expect(suggestion(ac, [['ITO','Immediate departure']])?.key).toBe('ITO');
  });

  it('warns about runway occupants and excludes the selected flight itself', () => {
    const w = makeWorld({ station: 'ALL' });
    const r = w.airspace.runways.get('26R')!;
    const ac = makeAircraft({ kind: 'dep', pos: r.thr, local: { phase: 'LINED', owner: 'TWR', route: [], stand: '1', intersection: 'A' } });
    w.addAircraft(ac);
    const result = review(w, ac, { action: 'TO' });
    const view = () => guidance(w, ac, 'TO', result, true);
    expect(view().runway?.[0]).toEqual(r.thr);
    expect(view().warning).toBeUndefined();
    const other = makeAircraft({ pos: r.thr, local: { phase: 'ROLLOUT', owner: 'TWR', route: [], stand: '2', intersection: 'A' } });
    w.addAircraft(other);
    expect(view().warning).toContain(other.callsign);
    expect(guidance(w, ac, 'TO', result, false).warning).toBeUndefined();
  });

  it('distinguishes a queued response, active readback and free frequency', () => {
    const w = makeWorld({ living: true, realism: 'beginner', station: 'ALL' });
    const ac = makeAircraft();
    const twr = makeAircraft({ local: { owner: 'TWR', phase: 'SHORT', route: [], stand: '1', intersection: 'A' } });
    w.addAircraft(ac);
    expect(w.issue('H180', ac.id).ok).toBe(true);
    expect(w.radioStatus(ac).seconds).toBeGreaterThan(0);
    expect(w.radioStatus(ac).pending).toBe(true);
    expect(w.radioStatus(twr).seconds).toBe(0);
    expect(review(w, ac, { radar: ['S200'] })).toHaveProperty('text');
    for (let i = 0; i < 20 && w.radioStatus(ac).pending; i++) w.step();
    expect(w.radioStatus(ac).readback).toContain('180');
    for (let i = 0; i < 20 && w.radioStatus(ac).seconds; i++) w.step();
    expect(w.radioStatus(ac)).toMatchObject({ seconds: 0, pending: false, readback: undefined });
    expect(ac.assignedSpeed).toBeNull();
  });
});
