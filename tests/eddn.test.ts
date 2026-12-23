import { describe, it, expect } from 'vitest';

// The airport is chosen when the data module loads, so pick Nuremberg before importing the sim.
(globalThis as { SQUAWK_AIRPORT?: string }).SQUAWK_AIRPORT = 'EDDN';
const { World } = await import('../src/sim/world');
const { layout } = await import('../src/sim/surface');
const { AIRCRAFT_TYPES } = await import('../src/sim/traffic');
const { operations, trafficData } = await import('../src/data/airport');
const { hasApron, nextStation } = await import('../src/sim/aerodrome');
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

  it('generates privately registered IFR traffic in both directions and parks it on the business apron', () => {
    const w = new World({ seed: 3, station: 'ALL', spawn: false });
    const arrivals = new Set<string>();
    const departures = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const arr = w.traffic.randomSpec([]);
      if (arr?.tele === 'Delta') {
        expect(arr.callsign).toMatch(/^DC[A-Z]{3}$/);
        expect(w.airspace.transitions.has(arr.star)).toBe(true);
        arrivals.add(arr.type);
      }
      const dep = w.traffic.randomDepartureSpec([]);
      if (dep?.tele !== 'Delta') continue;
      expect(dep.callsign).toMatch(/^DC[A-Z]{3}$/);
      expect(w.airspace.sids.has(dep.sid)).toBe(true);
      if (departures.has(dep.type)) continue;
      departures.add(dep.type);
      const ac = w.traffic.placeDeparture(dep, 0, w.aircraft, w.qnh)!;
      w.local!.enter(ac);
      expect(operations.standPools.business).toContain(ac.local?.stand);
      expect(ac.vfr).toBeUndefined();
    }
    expect(arrivals).toEqual(new Set(['C25A', 'C56X', 'E55P']));
    expect(departures).toEqual(arrivals);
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
      expect(w.local!.instruction(ac, 'JOIN').text).toBe(`enter control zone via OSCAR, QNH ${w.qnh}, join right downwind runway 28, report downwind`);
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

    it.each(['10', '28'])('flies all entries in crosswind and separates extension, base and landing on %s', async (config) => {
      const { spokenCommand } = await import('../src/ui/comms/speech');
      const { callsignPhrase } = await import('../src/sim/pilot');
      const { angleDiff } = await import('../src/sim/geo');
      for (const vrp of ['OSCAR', 'NOVEMBER', 'FOXTROT', 'SIERRA']) {
        const w = new World({ seed: 1, station: 'TWR', config, spawn: false, vfrInterval: 600, wind: { dir: 180, speed: 12 } });
        const r = w.airspace.runways.get(config)!;
        const ac = w.vfr!.create('arr', vrp, 0, 0, []);
        const calls: string[] = [];
        w.onTransmission(t => { if (t.from === 'PILOT') calls.push(t.text); });
        w.local!.enter(ac);
        run(w, () => ac.onFrequency);
        expect(calls.join(' ')).toContain('full stop landing');
        const hear = (words: string) => spokenCommand(callsignPhrase(ac).spoken + ', ' + words, w.aircraft, null, w);
        const join = w.local!.instruction(ac, 'JOIN');
        expect(hear(join.spoken)).toBe(ac.callsign + ' JOIN');
        expect(hear(join.text.replace(String(w.qnh), '0990'))).toBeUndefined();
        expect(w.issue(join.text, ac.id).ok).toBe(true);
        let turn = 0;
        let last = ac.hdg;
        run(w, () => {
          turn += Math.abs(angleDiff(last, ac.hdg));
          last = ac.hdg;
          return ac.local!.phase === 'DOWNWIND';
        });
        // SIERRA starts northbound and bends east before joining westbound on 10.
        expect(turn, vrp).toBeLessThan(vrp === 'SIERRA' && config === '10' ? 340 : 260);
        expect(runwayFrame(r, ac.pos).along).toBeLessThan(0.5);
        expect(hear('extend downwind')).toBe(ac.callsign + ' EXTEND');
        expect(w.issue('extend downwind', ac.id).ok).toBe(true);
        run(w, () => runwayFrame(r, ac.pos).along > 3);
        expect(Math.abs(runwayFrame(r, ac.pos).xte)).toBeCloseTo(1.2, 1);
        expect(Math.abs(angleDiff(ac.track, r.course + 180))).toBeLessThan(3);
        expect(hear('turn base report final')).toBe(ac.callsign + ' BASE');
        expect(w.issue('turn base, report final', ac.id).ok).toBe(true);
        run(w, () => ac.local!.phase === 'FINAL');
        expect(w.issue('runway ' + config + ', cleared to land', ac.id).ok).toBe(true);
        run(w, () => ac.local!.phase === 'VACATED');
        expect(w.score.landed).toBe(1);
      }
    });

    it.each(['10', '28'])('announces zone exit and follows the assigned outbound route on %s', async (config) => {
      const { spokenCommand } = await import('../src/ui/comms/speech');
      const { dist } = await import('../src/sim/geo');
      for (const vrp of ['OSCAR', 'NOVEMBER', 'FOXTROT', 'SIERRA']) {
        const w = new World({ seed: 1, station: 'TWR', config, spawn: false, vfrInterval: 600 });
        const ac = w.vfr!.create('dep', vrp, 0, 0, []);
        const calls: string[] = [];
        w.onTransmission(t => { if (t.from === 'PILOT') calls.push(t.text); });
        w.local!.enter(ac);
        run(w, () => ac.onFrequency);
        expect(calls.join(' ')).toContain('leave control zone via ' + vrp);
        expect(nextStation(ac, w)).toBeUndefined();
        const takeoff = w.local!.instruction(ac, 'TO');
        expect(spokenCommand(takeoff.spoken, w.aircraft, ac.id, w)).toBe(ac.callsign + ' TO');
        expect(w.issue(takeoff.text, ac.id).ok).toBe(true);
        run(w, () => ac.local!.phase === 'LEAVING');
        expect(dist(ac.pos, w.airspace.vfr!.routes.get(vrp)![0])).toBeLessThan(0.15);
        run(w, () => calls.some(text => text.includes(vrp + ', leaving control zone')));
        expect(w.issue('FCA', ac.id).ok).toBe(true);
      }
    });

    it('can leave an extended downwind orbit and land', () => {
      const w = tower();
      const ac = w.vfr!.create('arr', 'NOVEMBER', 0, 0, []);
      w.local!.enter(ac);
      run(w, () => !!ac.local!.orbit);
      expect(w.issue('JOIN', ac.id).ok).toBe(true);
      run(w, () => ac.local!.phase === 'DOWNWIND');
      expect(w.issue('EXTEND', ac.id).ok).toBe(true);
      run(w, () => !!ac.local!.orbit);
      for (let i = 0; i < 300; i++) w.step();
      expect(ac.done).toBeNull();
      expect(w.issue('LAND', ac.id).ok).toBe(true);
      run(w, () => ac.local!.phase === 'VACATED');
    });

    it('flies a touch-and-go and then lands circuit traffic', () => {
      const w = tower();
      const ac = w.vfr!.create('dep', '', 1, 0, []);
      const calls: string[] = [];
      w.onTransmission(t => { if (t.from === 'PILOT') calls.push(t.text); });
      w.local!.enter(ac);
      run(w, () => ac.onFrequency && ac.local!.phase === 'SHORT');
      expect(ac.local!.intersection).toBe('B');
      expect(nextStation(ac, w)).toBeUndefined();
      expect(calls.join(' ')).toContain('request traffic circuits, touch and go');
      expect(w.issue(ac.callsign + ' TO', null).ok).toBe(true);
      run(w, () => ac.local!.phase === 'DOWNWIND');
      expect(w.issue(ac.callsign + ' TGO', null).ok).toBe(true);
      run(w, () => ac.local!.phase === 'CIRCUIT');
      expect(ac.vfr!.circuits).toBe(0);
      expect(calls.join(' ')).toContain('request touch and go');
      run(w, () => ac.local!.phase === 'DOWNWIND');
      expect(w.issue(ac.callsign + ' LAND', null).ok).toBe(true);
      run(w, () => ac.local!.phase === 'VACATED');
    });
  });
});

describe('Living Airport at EDDN', () => {
  it.each(['28', '10'])('uses conditional shortcuts and handles mixed traffic on %s', (config) => {
    const w = new World({ config, seed: 3, position: 'APR', living: true, meanInterval: 300, depInterval: 300, vfrInterval: 900 });
    const direct = { arr: new Set<string>(), dep: new Set<string>() };
    let delays = 0;
    w.onTransmission(t => {
      const ac = w.get(t.acId);
      if (t.text.includes('ready in')) delays++;
      if (ac && t.from === 'ATC' && t.text.includes('proceed direct')) {
        expect(ac.vfr).toBeFalsy();
        if (ac.kind === 'arr') expect(t.text).toContain('DN');
        else expect(t.text).toContain(w.airspace.sids.get(ac.sid!)!.exit);
        direct[ac.kind].add(ac.id);
      }
    });
    const planned = w.vfr!.schedule!.forecast(0, 900);
    const vfr = new Set<string>();
    for (let t = 0; t < 10800; t++) {
      w.step();
      if (t < 900) for (const a of w.aircraft) if (a.vfr) vfr.add(a.id);
    }
    expect(planned).toBeGreaterThan(0);
    expect(vfr.size).toBe(planned);
    expect(delays).toBeGreaterThan(0);
    expect(direct.arr.size).toBeGreaterThan(0);
    expect(direct.dep.size).toBeGreaterThan(0);
    expect(direct.arr.size).toBeLessThan(w.score.landed);
    expect(direct.dep.size).toBeLessThan(w.score.departed);
    expect(w.score).toMatchObject({ collisions: 0, losEvents: 0, leftAirspace: 0 });
  }, 30000);
});

it('teaches a complete departure and VFR arrival through full typed clearances', async () => {
  const { Lesson, lessonOptions } = await import('../src/game/lesson');
  const w = new World(lessonOptions);
  const radio: string[] = [];
  w.onTransmission(t => { if (t.from === 'ATC') radio.push(t.text); });
  const lesson = new Lesson(w);
  while (lesson.step) {
    const start = lesson.index;
    if (lesson.step.answers) {
      lesson.answer(1 - lesson.step.correct!);
      expect(lesson.index).toBe(start);
      expect(lesson.feedback).toBeTruthy();
      expect(lesson.answered).toBe(false);
      lesson.continueAfterAnswer();
      expect(lesson.index).toBe(start);
      const question = lesson.step;
      lesson.answer(question.correct);
      expect(lesson.feedback).toBe(question.why);
      expect(lesson.answered).toBe(true);
      expect(lesson.index).toBe(start);
      lesson.continueAfterAnswer();
      expect(lesson.feedback).toBe('');
    } else {
      const example = lesson.example;
      if (lesson.step.key === 'CLR') {
        expect(lesson.send(example.replace('runway 28', 'runway 10')).ok).toBe(false);
        expect(lesson.feedback).toContain('runway in the top bar');
        expect(lesson.send(example.replace('2463', '2464')).ok).toBe(false);
        expect(lesson.feedback).toContain('four-digit code');
        expect(lesson.waiting).toBe(false);
        expect(radio).toHaveLength(0);
      }
      if (lesson.step.key === 'TAXI' && example.includes('runway 28')) {
        const a = w.aircraft[0];
        const words = example.toUpperCase().split(' ').slice(2);
        expect(w.local!.plan(a, 'TAXI', words)).toMatchObject({ intersection: 'A' });
        expect(w.local!.plan(a, 'TAXI', words.map(x => x === '28' ? '10' : x))).toBe('Check runway 28');
      }
      expect(lesson.send('WRONG ' + example).ok).toBe(false);
      expect(lesson.send(example.split(',')[0] + ' ' + lesson.step.key).ok).toBe(false);
      expect(lesson.send(example.toLowerCase().replaceAll(',', '')), example).toMatchObject({ ok: true });
      expect(lesson.send(example).ok).toBe(false);
      for (let i = 0; i < 1202 && lesson.waiting; i++) {
        w.step();
        lesson.update();
      }
    }
    expect(lesson.index, lesson.step?.title + ' ' + lesson.feedback).toBe(start + 1);
  }
  expect(w.score).toMatchObject({ landed: 1, departed: 1, collisions: 0, goArounds: 0 });
  expect(radio).toContain('DLH1580, taxi to holding point runway 28 via M3 M2 N2 B A');
  expect(radio.some(t => t.includes('enter control zone via OSCAR'))).toBe(true);
});

it('waits for VFR startup at the stand without issuing a pushback', () => {
  const w = new World({ station: 'ALL', seed: 39, living: true, config: '28', spawn: false, vfrInterval: 600 });
  const ac = w.vfr!.create('dep', 'OSCAR', 0, 0, []);
  w.local!.enter(ac);
  const f = ac.local!;
  expect(f.preparation).toBe('START');
  expect(f.readyAt).toBe(f.timing!.startup);
  expect(w.issue('TAXI', ac.id).ok).toBe(false);
  for (let i = 0; i < f.timing!.startup; i++) w.step();
  expect(ac.onFrequency).toBe(true);
  expect(w.issue('PUSH', ac.id).ok).toBe(false);
  expect(w.issue('TAXI', ac.id).ok).toBe(true);
});

it('switches VFR traffic to runway 10 and suspends new VFR movements during low visibility', () => {
  const w = new World({ station: 'TWR', meanInterval: 0, depInterval: 0, vfrInterval: 120, weatherMode: 'front' });
  w.weather.toggleChange();
  while (w.time < 90) w.step();
  expect(w.aircraft[0].expectedRunway).toBe('10');
  w.spawnEnabled = false;
  while (w.time < 1200) w.step();
  expect(w.lvp).toBe(true);
  expect(w.weather.bulletin).toContain('new VFR traffic suspended');
  const due = w.vfr!.next;
  w.spawnEnabled = true;
  while (w.time < 1799) w.step();
  expect(w.vfr!.next).toBe(due);
  w.step();
  expect(w.lvp).toBe(false);
  expect(w.vfr!.next).toBeGreaterThan(w.time);
});
