import { expect, it } from 'vitest';
Object.assign(globalThis, { SQUAWK_AIRPORT: 'EDDN' });
const { World } = await import('../src/sim/world');
const { runwayFrame } = await import('../src/sim/airspace');
const { dist } = await import('../src/sim/geo');

function setup(config: string, late: boolean, entry = 'DODAS', combined = false) {
  const w = new World({ seed: 39, position: 'TWR', config, spawn: false, living: true, qnh: 1001, wind: { dir: 110, speed: 6 } });
  const a = w.traffic.place({ ...w.traffic.randomSpec([])!, callsign: 'EWG2565', flightId: '2565', tele: 'Eurowings',
    type: 'A320', star: entry + config, origin: 'EDDH', fl: 100 }, 0, [], w.qnh)!;
  w.local!.enter(a);
  const r = w.airspace.runways.get(config)!;
  const wait = (ready: () => boolean) => {
    for (let i = 0; i < 2200 && !ready() && !a.done; i++) w.step();
    expect(ready(), JSON.stringify([w.time, a.lateral, a.pos, a.alt, a.local?.phase, a.done])).toBe(true);
  };
  const final = () => a.local?.phase === 'FINAL' && a.onFrequency;
  wait(final);
  if (late) wait(() => runwayFrame(r, a.pos).along < 1.5);
  expect(w.issue(combined ? 'GA APP' : 'GA', a.id).ok).toBe(true);
  wait(() => combined ? !a.local : a.local?.phase === 'MISSED');
  return { w, a, r, wait, final };
}

it.each(['10', '28'])('flies the outbound leg and holds at NUB while awaiting handoff on %s', config => {
  for (const late of [false, true]) {
    const { w, a, r, wait } = setup(config, late);
    const nub = w.airspace.fixes.get('NUB')!;
    const start = a.alt;
    let peak = 0;
    for (let i = 0; i < 600 && a.lateral.kind === 'missed'; i++) {
      w.step();
      peak = Math.max(peak, a.gs);
      expect(a.alt).toBeGreaterThanOrEqual(start);
    }
    expect(a.lateral).toMatchObject({ kind: 'direct', fix: 'NUB', thenHold: true, turn: 'R' });
    expect(runwayFrame(r, a.pos).along).toBeLessThan(0);
    const radius = config === '10' ? 8 : 9;
    expect(dist(a.pos, nub)).toBeGreaterThanOrEqual(radius);
    expect(dist(a.pos, nub)).toBeLessThan(radius + 0.2);
    wait(() => a.lateral.kind === 'hold');
    for (let i = 0; i < 300; i++) {
      w.step();
      peak = Math.max(peak, a.gs);
      expect(a.alt).toBe(5000);
    }
    expect(peak).toBeLessThan(240);
    expect(a.local?.phase).toBe('MISSED');
    expect(w.score.leftAirspace).toBe(0);
    expect(w.issue('APP', a.id).ok).toBe(true);
    wait(() => a.local?.phase === 'FINAL' && a.onFrequency);
  }
});

it.each(['10', '28'])('AI Approach re-sequences a prompt Tower handoff on %s', config => {
  for (const entry of ['DODAS','PIVIR','LETKU','UPALA']) {
    const { w, a, wait, final } = setup(config, false, entry);
    expect(w.issue('APP', a.id).ok).toBe(true);
    wait(final);
    expect(w.score.goArounds).toBe(1);
    expect(w.score.leftAirspace).toBe(0);
  }
});

it.each(['10', '28'])('keeps climbing during a combined GA APP transfer on %s', config => {
  const { w, a, wait, final } = setup(config, true, 'DODAS', true);
  expect(a.lateral.kind).toBe('missed');
  wait(() => a.alt === 5000);
  expect(a.lateral.kind).toBe('missed');
  wait(final);
  expect(w.score).toMatchObject({ goArounds: 1, leftAirspace: 0, msawEvents: 0 });
});
