import { expect, it } from 'vitest';
import { gsAltitude } from '../src/sim/aircraft';
import { dirVec } from '../src/sim/geo';
import { makeAircraft, makeWorld } from './helpers';

/** Regression: AI Tower sent every arrival 3 NM behind another around, because it waited for a fully vacated runway and decided at 1.6 NM. */
it('AI Tower lands an arrival 3 NM behind the previous one', () => {
  const w = makeWorld({ position: 'APP', config: '26', emergencies: 'off' });
  const r = w.airspace.runways.get('26R')!;
  const u = dirVec(r.course);
  const pair = [5, 8].map((nm) =>
    makeAircraft({
      expectedRunway: '26R',
      pos: { x: r.thr.x - nm * u.x, y: r.thr.y - nm * u.y },
      hdg: r.course, track: r.course, alt: gsAltitude(r, nm), clearedAlt: 4000, ias: 150, gs: 150,
      lateral: { kind: 'heading', heading: r.course },
      approach: { runway: '26R', locCaptured: true, locEstablished: true, gsCaptured: true },
    }),
  );
  for (const ac of pair) {
    w.addAircraft(ac);
    w.local!.receiveFinal(ac);
  }
  for (let i = 0; i < 400; i++) w.step();
  expect(w.score.goArounds).toBe(0);
  expect(pair.every((ac) => ac.local && !['FINAL', 'LANDING', 'MISSED'].includes(ac.local.phase))).toBe(true);
});

/** Regression: a departure refused take-off while an arrival that had left the runway was still moving along its exit. */
it.each([[15, true], [133, false]])('take-off with an arrival %i m from the centreline on its exit: refused %s', async (offsetM, refused) => {
  const { layout } = await import('../src/sim/surface');
  const { runwayFrame } = await import('../src/sim/airspace');
  const w = makeWorld({ position: 'TWR', config: '26', emergencies: 'off' });
  const r = w.airspace.runways.get('26R')!;
  const sid = [...w.airspace.sids.values()].find((s) => s.runway === '26R')!;
  const dep = makeAircraft({ kind: 'dep', sid: sid.name, expectedRunway: '26R', gs: 0, ias: 0, alt: r.elevation });
  const map = layout(r, dep.type);
  dep.pos = map.hold;
  dep.local = { phase: 'SHORT', owner: 'TWR', linked: true, route: [], stand: '', intersection: map.holdName };
  const arr = makeAircraft({ expectedRunway: '26R', gs: 0, ias: 0, alt: r.elevation, approach: null });
  const exit = layout(r, arr.type).rollout;
  const at = exit.find((p) => Math.abs(runwayFrame(r, p).xte) * 1852 >= offsetM)!;
  arr.pos = at;
  arr.local = { phase: 'ROLLOUT', owner: 'TWR', linked: true, route: exit.slice(exit.indexOf(at)), stand: '', intersection: '' };
  w.addAircraft(dep);
  w.addAircraft(arr);
  const replies: string[] = [];
  w.onTransmission((t) => t.from === 'PILOT' && t.acId === dep.id && replies.push(t.text));
  expect(w.issue('TO', dep.id).ok).toBe(true);
  for (let i = 0; i < 10; i++) w.step();
  expect(replies.some((t) => t.includes('unable'))).toBe(refused);
});
