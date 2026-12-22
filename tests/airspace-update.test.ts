import { describe, it, expect, vi } from 'vitest';
Object.assign(globalThis, { SQUAWK_AIRPORT: 'EDDN' });
const { review } = await import('../src/game/clearance');
const { World } = await import('../src/sim/world');
const { localActions } = await import('../src/sim/aerodrome');
const { readSettings, settingsQuery } = await import('../src/game/settings');
const { runwayAccess } = await import('../src/sim/surface');
const { runwayStatus } = await import('../src/sim/runway-status');
const { runwayFrame } = await import('../src/sim/airspace');
const { spokenCommand } = await import('../src/ui/comms/speech');
const tower = (options = {}) => new World({
  station: 'TWR', seed: 39, living: true, config: '28', meanInterval: 300, depInterval: 300,
  vfrInterval: 600, emergencies: 'off', spawn: false, ...options,
});
type Sim = InstanceType<typeof World>;
function run(w: Sim, done: () => boolean, limit = 1200) {
  for (let i = 0; i < limit && !done(); i++) w.step();
  expect(done(), JSON.stringify(w.aircraft.map(a => [a.callsign, a.local?.phase, a.local?.pending, a.local?.behind]))).toBe(true);
}
function pair(w: Sim) {
  w.spawnEnabled = true;
  run(w, () => w.aircraft.some(a => a.onFrequency && a.local?.phase === 'SHORT') && w.aircraft.some(a => a.onFrequency && a.local?.phase === 'FINAL'));
  w.spawnEnabled = false;
  const arr = w.aircraft.find(a => a.local?.phase === 'FINAL')!;
  const dep = w.aircraft.find(a => a.local?.phase === 'SHORT')!;
  return { arr, dep };
}
describe('Tower sequencing', () => {
  it.each(['land', 'go around', 'cancel'])('holds behind a specific arrival until %s', outcome => {
    const w = tower();
    const { arr, dep } = pair(w);
    expect(w.issue('BEHIND ' + arr.callsign + ' LUAW', dep.id).ok).toBe(false);
    expect(w.issue('continue approach', arr.id).ok).toBe(true);
    run(w, () => !!arr.local?.continued);
    expect(arr.local?.phase).toBe('FINAL');
    expect(w.issue('LAND', arr.id).ok).toBe(true);
    run(w, () => localActions(dep, w).some(([k]) => k.startsWith('BEHIND')));
    expect(w.issue('BEHIND UNKNOWN LUAW', dep.id).ok).toBe(false);
    const cmd = 'BEHIND ' + arr.callsign + ' LUAW';
    const instruction = w.local!.instruction(dep, cmd);
    const body = outcome === 'land' ? 'behind the landing ' + arr.type.icao + ' on short final, line up runway 28 and wait behind' : instruction.text;
    expect(w.issue(dep.callsign + ', ' + body, null).ok).toBe(true);
    run(w, () => !!dep.local?.behind);
    expect(w.issue('TO', dep.id).ok).toBe(false);
    if (outcome === 'go around') expect(w.issue('GA', arr.id).ok).toBe(true);
    if (outcome === 'cancel') expect(w.issue('CANCEL', dep.id).ok).toBe(true);
    run(w, () => !dep.local?.behind);
    if (outcome === 'land') {
      expect(arr.local?.phase).toBe('ROLLOUT');
      expect(dep.local?.phase).toBe('ENTERING');
      run(w, () => dep.local?.phase === 'LINED');
    } else expect(dep.local?.phase).toBe('SHORT');
  });

  it.each(['10', '28'])('accepts a conditional line-up during rollout on %s and holds takeoff', config => {
    const w = tower({ config, realism: 'beginner' });
    const { arr, dep } = pair(w);
    const r = w.airspace.runways.get(config)!;
    expect(w.issue('LAND', arr.id).ok).toBe(true);
    run(w, () => arr.local?.phase === 'ROLLOUT');
    const key = 'BEHIND ' + arr.callsign + ' LUAW';
    const draft = review(w, dep, { action: key });
    if ('error' in draft) throw Error(draft.error);
    expect(w.issue(draft.text, null).ok).toBe(true);
    run(w, () => dep.local?.phase === 'LINED');
    expect(arr.local?.phase).toBe('ROLLOUT');
    const status = runwayStatus(r, w.airspace.runways.get(r.opposite)!, w.aircraft);
    expect(status.state).toBe('OCCUPIED');
    expect(status.traffic).toHaveLength(2);
    const radio: string[] = [];
    w.onTransmission(t => radio.push(t.text));
    expect(w.issue('TO', dep.id).ok).toBe(true);
    run(w, () => !dep.local?.pending);
    expect(radio.join(' ')).toContain('unable, runway occupied');
    expect(dep.local?.phase).toBe('LINED');
    run(w, () => arr.local?.phase === 'VACATED');
    expect(w.issue('TO', dep.id).ok).toBe(true);
    run(w, () => dep.local?.phase === 'ROLL');
    expect(w.score.collisions).toBe(0);
  });

  it('waits for the landing aircraft to pass the assigned intersection', () => {
    const w = tower({ realism: 'beginner' });
    const { arr, dep } = pair(w);
    const r = w.airspace.runways.get('28')!;
    const entry = runwayAccess(r, 'B')!;
    dep.local!.intersection = 'B';
    dep.pos = entry.hold;
    expect(w.issue('LAND', arr.id).ok).toBe(true);
    const key = 'BEHIND ' + arr.callsign + ' LUAW';
    run(w, () => localActions(dep, w).some(([k]) => k === key));
    expect(w.issue(key, dep.id).ok).toBe(true);
    run(w, () => arr.local?.phase === 'ROLLOUT');
    expect(dep.local?.phase).toBe('SHORT');
    expect(dep.local?.behind?.id).toBe(arr.id);
    run(w, () => dep.local?.phase === 'ENTERING');
    expect(arr.local?.phase).toBe('ROLLOUT');
    expect(runwayFrame(r, arr.pos).along).toBeLessThan(runwayFrame(r, entry.lineup.at(-1)!).along);
  });

  it('sequences number two without granting a landing clearance', () => {
    const w = tower({ realism: 'beginner', depInterval: 0 });
    const vfr = w.vfr!.create('arr', 'NOVEMBER', 0, 0, []);
    w.local!.enter(vfr);
    run(w, () => vfr.onFrequency);
    expect(w.issue('JOIN', vfr.id).ok).toBe(true);
    run(w, () => vfr.local?.phase === 'DOWNWIND');
    const spec = w.traffic.randomSpec(w.aircraft)!;
    const lead = w.traffic.place(spec, w.time, w.aircraft, w.qnh)!;
    w.local!.enter(lead);
    run(w, () => lead.onFrequency);
    expect(w.issue('LAND', lead.id).ok).toBe(true);
    run(w, () => localActions(vfr, w).some(([k]) => k.startsWith('FOLLOW')));
    expect(w.issue('number two, follow ' + lead.callsign, vfr.id).ok).toBe(true);
    run(w, () => !!vfr.local?.behind);
    expect(vfr.local?.extended).toBe(true);
    expect(w.issue('LAND', vfr.id).ok).toBe(false);
    run(w, () => !vfr.local?.behind);
    expect(lead.local?.phase).toBe('VACATED');
    expect(vfr.local?.landing).toBeUndefined();
    expect(w.issue('report final', vfr.id).ok).toBe(true);
    run(w, () => !!vfr.local?.reportFinal);
    expect(w.issue('LAND', vfr.id).ok).toBe(true);
    run(w, () => vfr.local?.phase === 'VACATED');
    expect(w.score.landed).toBe(2);
  });

  it.each(['10', '28'])('keeps overflights off the apron and releases at the exit on %s', config => {
    for (const [i, vrp] of ['OSCAR','NOVEMBER','SIERRA','FOXTROT'].entries()) {
      const w = tower({ config, station: 'ALL' });
      const ac = w.vfr!.transit(vrp, i === 0 ? 'POLICE' : i === 1 ? 'RESCUE' : 'TRANSIT', 0, []);
      w.local!.enter(ac);
      expect(ac.local?.stand).toBe('');
      if (i < 2) expect(ac.callsign).toMatch(/^DH[A-Z]{3}$/);
      run(w, () => ac.onFrequency);
      expect(w.issue('JOIN', ac.id).ok).toBe(false);
      const cmd = w.local!.instruction(ac, 'CROSS');
      expect(spokenCommand(cmd.spoken, w.aircraft, ac.id, w)).toBe(ac.callsign + ' CROSS');
      expect(w.issue(cmd.text, ac.id).ok).toBe(true);
      run(w, () => ac.local?.phase === 'LEAVING');
      expect(ac.alt).toBe(2500);
      expect(w.issue('FCA', ac.id).ok).toBe(true);
      run(w, () => !!ac.done);
      expect(w.score.landed).toBe(0);
    }
  });

  it.each(['left', 'right'])('orbits %s, resumes and makes a short approach', direction => {
    const w = tower({ realism: 'beginner' });
    const ac = w.vfr!.create('arr', 'NOVEMBER', 0, 0, []);
    w.local!.enter(ac);
    run(w, () => ac.onFrequency);
    expect(w.issue('JOIN', ac.id).ok).toBe(true);
    run(w, () => ac.local?.phase === 'DOWNWIND');
    expect(w.issue('orbit ' + direction, ac.id).ok).toBe(true);
    run(w, () => !!ac.local?.orbit);
    for (let i = 0; i < 140; i++) w.step();
    expect(ac.local?.orbit?.side).toBe(direction === 'left' ? -1 : 1);
    expect(w.issue('resume downwind', ac.id).ok).toBe(true);
    run(w, () => !ac.local?.orbit);
    expect(w.issue('make short approach', ac.id).ok).toBe(true);
    run(w, () => !!ac.local?.shortApproach);
    expect(w.issue('LAND', ac.id).ok).toBe(true);
    run(w, () => ac.local?.phase === 'LANDING');
    expect(runwayFrame(w.airspace.runways.get('28')!, ac.pos).along).toBeLessThan(1.65);
    run(w, () => ac.local?.phase === 'VACATED');
  });
});

describe('Living Airspace', () => {
  it('saves realism and event rate, protects beginner sessions and requires full expert clearances', () => {
    const s = readSettings('?living=1&realism=expert&emergencies=training');
    expect(readSettings(settingsQuery(s))).toEqual(s);
    for (const realism of ['beginner', 'expert']) {
      const w = tower({ realism, emergencies: 'training' });
      const { arr } = pair(w);
      w.time = 600;
      w.step();
      expect(!!arr.emergency).toBe(realism === 'expert');
      if (realism === 'expert')
        for (const callsign of [arr.callsign, arr.flightId]) expect(w.issue(callsign + ' LAND', null).error).toContain('Expert Tower');
      expect(w.issue('LAND', arr.id).ok).toBe(realism === 'beginner');
      if (realism === 'expert') expect(w.issue('runway 28, cleared to land', arr.id).ok).toBe(true);
    }
  });
  it('keeps the Ground readback visible during the EDDN change to stand preparation', () => {
    const w = new World({ seed: 42, station: 'ALL', config: '28', living: true, realism: 'beginner',
      meanInterval: 0, depInterval: 300, vfrInterval: 0 });
    run(w, () => !!w.aircraft[0]?.onFrequency);
    const ac = w.aircraft[0];
    expect(w.issue('CLR', ac.id).ok).toBe(true);
    run(w, () => ac.local?.phase === 'STAND');
    expect(ac.onFrequency).toBe(false);
    expect(w.radioStatus(ac)).toMatchObject({ freq: '121.760', readback: expect.stringContaining('squawk') });
    run(w, () => !w.radioStatus(ac).seconds);
    expect(w.radioStatus(ac).readback).toBeUndefined();
  });

  it('reviews a full Expert landing clearance with a transfer on vacating at EDDN', () => {
    const w = tower({ realism: 'expert' });
    const { arr } = pair(w);
    const radio: string[] = [];
    w.onTransmission(t => radio.push(t.text));
    const result = review(w, arr, { action: 'LAND', contact: true });
    if ('error' in result) throw Error(result.error);
    expect(result.input).toContain('runway 28, cleared to land, when vacated, contact');
    expect(w.issue(result.input.replace('28', '10'), arr.id).ok).toBe(false);
    expect(w.issue('LAND GRD', arr.id).ok).toBe(false);
    expect(w.issue(result.input, arr.id).ok).toBe(true);
    expect(radio).toEqual([result.text]);
  });

  it('accepts a complete expert transit clearance and rejects the shorthand and wrong exit', () => {
    const w = tower({ realism: 'expert' });
    const ac = w.vfr!.transit('OSCAR', 'RESCUE', 0, []);
    w.local!.enter(ac);
    run(w, () => ac.onFrequency);
    const cmd = w.local!.instruction(ac, 'CROSS');
    expect(w.issue('CROSS CTR', ac.id).ok).toBe(false);
    expect(w.issue(cmd.text.replace('NOVEMBER', 'FOXTROT'), ac.id).ok).toBe(false);
    const spoken = spokenCommand(cmd.spoken, w.aircraft, ac.id, w);
    expect(!!spoken).toBe(true);
    expect(w.issue(spoken!, null).ok).toBe(true);
    run(w, () => ac.local?.phase === 'VFROUT');
  });
  it('warns both converging VFR crews on Tower without scoring IFR separation loss', () => {
    const w = tower();
    const a = w.vfr!.transit('OSCAR', 'POLICE', 0, []);
    const b = w.vfr!.transit('NOVEMBER', 'TRANSIT', 0, [a]);
    a.pos = { x: -1, y: 4 };
    b.pos = { x: 1, y: 4 };
    a.track = 90;
    b.track = 270;
    w.ops!.updateTraffic([a,b]);
    expect(w.ops!.traffic.get(a.id)).toBe(b.callsign);
    expect(w.ops!.traffic.get(b.id)).toBe(a.callsign);
    b.alt += 500;
    w.ops!.updateTraffic([a,b]);
    expect(w.ops!.traffic.size).toBe(0);
  });
  it('requires a correction before a confused crew lines up', () => {
    const w = tower();
    const { dep } = pair(w);
    vi.spyOn(w.ops!.crews, 'next').mockReturnValue(0);
    expect(w.issue('LUAW', dep.id).ok).toBe(true);
    run(w, () => !!dep.crew?.request);
    expect(dep.local?.phase).toBe('SHORT');
    expect(w.issue('LUAW', dep.id).ok).toBe(true);
    run(w, () => dep.local?.phase === 'LINED');
    expect(dep.crew?.request).toBeUndefined();
  });
  it.each([true, false])('closes and reopens the runway after a bird strike, services %s', services => {
    const w = tower();
    const { arr, dep } = pair(w);
    arr.emergency = { severity: 'PAN PAN', reason: 'bird strike' };
    expect(w.issue(arr.callsign + ' PRIORITY', null).ok).toBe(true);
    if (services) expect(w.issue('SERVICES', arr.id).ok).toBe(true);
    expect(w.issue('LAND', arr.id).ok).toBe(true);
    run(w, () => w.ops!.inspections.has('28'));
    expect(w.ops!.inspections.get('28')! - w.time).toBe(services ? 120 : 240);
    run(w, () => arr.local?.phase === 'VACATED');
    expect(w.issue('TO', dep.id).ok).toBe(false);
    run(w, () => !w.ops!.inspections.has('28'));
    expect(w.issue('TO', dep.id).ok).toBe(true);
  });
});
