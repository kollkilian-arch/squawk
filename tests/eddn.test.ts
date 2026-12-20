import { describe, it, expect } from 'vitest';

// The airport is chosen when the data module loads, so pick Nuremberg before importing the sim.
(globalThis as { SQUAWK_AIRPORT?: string }).SQUAWK_AIRPORT = 'EDDN';
const { World } = await import('../src/sim/world');
const { layout } = await import('../src/sim/surface');
const { AIRCRAFT_TYPES } = await import('../src/sim/traffic');
const { operations, trafficData } = await import('../src/data/airport');
const { hasApron } = await import('../src/sim/aerodrome');
const { runwayFrame } = await import('../src/sim/airspace');

describe('Nuremberg (EDDN)', () => {
  it('loads the AIP procedures for both runway directions', () => {
    for (const config of ['28', '10']) {
      const w = new World({ seed: 1, config, spawn: false });
      expect(w.airspace.icao).toBe('EDDN');
      expect(w.arrivalRunways).toEqual([config]);
      expect([...w.airspace.transitions.values()].filter((t) => t.config === config)).toHaveLength(4);
      expect([...w.airspace.sids.values()].filter((s) => s.runway === config)).toHaveLength(5);
    }
    expect(hasApron).toBe(false);
  });

  it('reaches every pooled stand from both runways for every type in the traffic mix', () => {
    const w = new World({ seed: 1, spawn: false });
    const pooled = new Set(Object.values(operations.standPools).flat());
    const types = new Set(trafficData.airlines.flatMap((a) => a.types));
    for (const r of w.airspace.runways.values())
      for (const t of types) {
        const stands = new Set(layout(r, AIRCRAFT_TYPES[t]).stands.map((s) => s.name));
        for (const s of pooled) expect(stands.has(s), `stand ${s} for ${t} via ${r.id}`).toBe(true);
      }
  });

  it.each(['28', '10'])('lands and departs traffic on runway %s with every position automated', (config) => {
    // APR does not exist at Nuremberg, so the AI controllers work every flight from stand to Center.
    const w = new World({ seed: 7, config, position: 'APR', meanInterval: 240, depInterval: 200 });
    const events: string[] = [];
    w.onEvent((e) => {
      if (['collision', 'los', 'left', 'goAround'].includes(e.kind)) events.push(e.kind + ' ' + e.text);
    });
    for (let i = 0; i < 3 * 3600; i++) w.step();
    expect(events).toEqual([]);
    expect(w.score.landed).toBeGreaterThan(5);
    expect(w.score.departed).toBeGreaterThan(5);
  }, 60_000);

  it.each(['28', '10'])('mixes VFR flights via the reporting points and circuits into the traffic on runway %s', (config) => {
    const w = new World({ seed: 3, config, position: 'APR', meanInterval: 480, depInterval: 480, vfrInterval: 600 });
    const events: string[] = [];
    let parked = 0;
    let left = 0;
    let touchAndGo = 0;
    w.onEvent((e) => {
      if (['collision', 'los', 'left'].includes(e.kind)) events.push(e.kind + ' ' + e.text);
      if (e.kind === 'parked' && /^D[A-Z]{4}/.test(e.text)) parked++;
      if (e.text.includes('left the control zone')) left++;
    });
    w.onTransmission((t) => {
      if (t.from === 'PILOT' && t.text.endsWith('cleared touch and go, ' + t.callsign)) touchAndGo++;
    });
    for (let i = 0; i < 3 * 3600; i++) w.step();
    expect(events).toEqual([]);
    expect(parked).toBeGreaterThan(2);
    expect(left).toBeGreaterThan(2);
    expect(touchAndGo).toBeGreaterThan(2);
    expect(w.score.departed).toBeGreaterThan(15);
  }, 60_000);

  describe('VFR at Tower', () => {
    const tower = () => new World({ seed: 1, config: '28', station: 'TWR', meanInterval: 0, vfrInterval: 600, spawn: false });
    const run = (w: InstanceType<typeof World>, until: () => boolean) => {
      for (let i = 0; i < 1800 && !until(); i++) w.step();
      expect(until()).toBe(true);
    };

    it('brings an arrival in via its reporting point and the downwind', () => {
      const w = tower();
      const ac = w.vfr!.create('arr', 'OSCAR', 0, 0, []);
      w.local!.enter(ac);
      run(w, () => ac.onFrequency);
      expect(w.local!.instruction(ac, 'JOIN').text).toBe('enter control zone via OSCAR, join right downwind runway 28, report downwind');
      expect(w.issue(ac.callsign + ' JOIN', null).ok).toBe(true);
      run(w, () => ac.local!.phase === 'DOWNWIND');
      expect(ac.alt).toBeLessThanOrEqual(w.airspace.vfr!.maxAlt);
      expect(w.issue(ac.callsign + ' LAND', null).ok).toBe(true);
      // A base leg out at about 2 NM, then lined up on short final, not a dive at the runway.
      const r = w.airspace.runways.get('28')!;
      let furthest = 0;
      let offFinal = 0;
      run(w, () => {
        const p = runwayFrame(r, ac.pos);
        furthest = Math.max(furthest, p.along);
        if (ac.local!.phase === 'LANDING' && p.along < 0.4) offFinal = Math.max(offFinal, Math.abs(p.xte));
        return ac.local!.phase === 'VACATED';
      });
      expect(furthest).toBeGreaterThan(1.7);
      expect(offFinal).toBeLessThan(0.05);
      expect(ac.local!.intersection).toBe('C');
    });

    it('flies a touch-and-go and then lands circuit traffic', () => {
      const w = tower();
      const ac = w.vfr!.create('dep', '', 1, 0, []);
      w.local!.enter(ac);
      run(w, () => ac.onFrequency && ac.local!.phase === 'SHORT');
      expect(ac.local!.intersection).toBe('B');
      expect(w.issue(ac.callsign + ' TO', null).ok).toBe(true);
      run(w, () => ac.local!.phase === 'DOWNWIND');
      expect(w.issue(ac.callsign + ' TGO', null).ok).toBe(true);
      run(w, () => ac.local!.phase === 'CIRCUIT');
      expect(ac.vfr!.circuits).toBe(0);
      run(w, () => ac.local!.phase === 'DOWNWIND');
      expect(w.issue(ac.callsign + ' LAND', null).ok).toBe(true);
      run(w, () => ac.local!.phase === 'VACATED');
    });
  });
});
