import { it, expect } from 'vitest';
import { makeWorld, makeAircraft } from './helpers';
import { spokenCommand } from '../src/ui/comms/speech';
import { frequency, unitOf, taxiVia } from '../src/sim/aerodrome';
import { spellChars, spokenFrequency, spokenRunway } from '../src/sim/phraseology';
import type { World } from '../src/sim/world';
import type { Aircraft } from '../src/sim/types';

function wait(w: World, ready: () => boolean) {
  for (let i = 0; i < 2300 && !ready(); i++) w.step();
  expect(ready(), w.aircraft.map((a) => [a.callsign, unitOf(a), a.local?.phase]).join(' ')).toBe(true);
}
function send(w: World, a: Aircraft, words: string, cmd: string | RegExp) {
  const line = spokenCommand(a.tele + ' ' + spellChars(a.flightId) + ', ' + words, w.aircraft, null, w);
  if (typeof cmd === 'string') expect(line, words).toBe(a.callsign + ' ' + cmd);
  else expect(line, words).toMatch(cmd);
  const result = w.issue(line!, null);
  expect(result, line + ' → ' + result.error).toMatchObject({ ok: true });
}

it('reads back and applies a multi-clause radar vector from a single transmission', () => {
  const w = makeWorld({ position: 'APP' });
  const a = makeAircraft({ callsign: 'DLH123', tele: 'Lufthansa', flightId: '123', alt: 7000 });
  w.addAircraft(a);
  const log: string[] = [];
  w.onTransmission((t) => log.push(t.text));
  send(
    w,
    a,
    'turn left heading two three zero, descend altitude five thousand feet, QNH one zero one three, reduce speed to one eight zero knots and cleared I L S approach runway two six right',
    'L230 A5000 S180 ILS26R',
  );
  expect(log).toHaveLength(1);
  wait(w, () => !!a.approach);
  expect(log).toHaveLength(2);
  expect(a).toMatchObject({ assignedHeadingMag: 230, clearedAlt: 5000, assignedSpeed: 180, approach: { runway: '26R' } });
  for (const bad of [
    'fly heading 220 descend 5000 QNH 1010',
    'heading 250 and something else',
    'heading 250 then turn right heading 200',
    'Lufthansa 124 heading 250',
    'fly heading 240 contact tower 118.700',
  ])
    expect(spokenCommand(bad, w.aircraft, a.id, w), bad).toBeUndefined();
  expect(spokenCommand('Lufthansa one twenty three, turn right heading 270 then reduce speed to 190 knots', w.aircraft, null, w)).toBe(
    'DLH123 R270 S190',
  );
});

it('accepts speed and the correct Tower channel together on an established approach', () => {
  const w = makeWorld({ position: 'APP' });
  const r = w.airspace.runways.get('26R')!;
  const a = makeAircraft({
    pos: { x: r.thr.x + 8, y: r.thr.y + 1 },
    track: r.course,
    hdg: r.course,
    alt: 4000,
    lateral: { kind: 'loc', runway: r.id },
    approach: { runway: r.id, locEstablished: true, locCaptured: true, gsCaptured: true },
  });
  w.addAircraft(a);
  send(w, a, 'maintain speed 170 knots and contact Munich Tower on ' + spokenFrequency(r.tower.freq), 'S170 TWR');
  wait(w, () => unitOf(a) === 'TWR');
  expect(a.assignedSpeed).toBe(170);
});

it('checks the filed IFR clearance before transferring to Apron', () => {
  const w = makeWorld({ station: 'ALL', spawn: true, meanInterval: 0 });
  wait(w, () => !!w.aircraft[0]?.onFrequency);
  const a = w.aircraft[0];
  const clr = w.local!.instruction(a, 'CLR').spoken;
  expect(spokenCommand(clr.replace('squawk', 'squawk zero'), w.aircraft, a.id, w)).toBeUndefined();
  send(w, a, clr + ', contact Munich apron ' + frequency(a, w, 'APR').freq, 'CLR APR');
  wait(w, () => unitOf(a) === 'APR' && a.onFrequency);
  expect(a.local?.phase).toBe('STAND');
});

it.each(['26', '08'])('works Apron, Ground and Tower in one departure on %s', (config) => {
  const w = makeWorld({ position: 'APR/GRD/TWR', config, spawn: true, meanInterval: 0 });
  wait(w, () => w.aircraft.some((a) => unitOf(a) === 'APR' && a.onFrequency));
  w.spawnEnabled = false;
  const a = w.aircraft[0],
    f = a.local!,
    r = w.airspace.runways.get(a.expectedRunway)!;
  const rw = spokenRunway(r.id);
  send(w, a, 'pushback approved', 'PUSH');
  wait(w, () => f.phase === 'READY');
  const entry = w.local!.instruction(a, 'ENTRY').spoken;
  expect(spokenCommand(entry + ' via zulu', w.aircraft, a.id, w)).toBeUndefined();
  expect(spokenCommand(entry + ' contact ground 123.000', w.aircraft, a.id, w)).toBeUndefined();
  send(
    w,
    a,
    entry + ', at entry ' + spellChars(f.entry!) + ', contact Munich ground ' + spokenFrequency(frequency(a, w, 'GRD').freq),
    /^\w+ ENTRY TO ENTRY \w+ VIA [A-Z0-9 ]+ GRD$/,
  );
  wait(w, () => f.phase === 'TAXI');
  expect(unitOf(a)).toBe('APR');
  wait(w, () => unitOf(a) === 'GRD' && a.onFrequency);
  expect(f.phase).toBe('ENTRY');
  const route = taxiVia(a, r, 'TAXI')
    .map((name) => name.replace(/\b[A-Z]\d*/g, spellChars))
    .join(', ');
  const dest = 'holding point ' + spellChars(f.intersection) + ' runway ' + rw;
  expect(spokenCommand('taxi to ' + dest + ' via Zulu, ' + route, w.aircraft, a.id, w)).toBeUndefined();
  expect(
    spokenCommand('taxi to ' + dest + ' via ' + route + ' hold short of runway ' + spokenRunway(r.opposite), w.aircraft, a.id, w),
  ).toBeUndefined();
  // Any route the pilot can fly is a valid clearance, not just the standard one.
  expect(spokenCommand('taxi via ' + route + ' hold short of runway ' + rw, w.aircraft, a.id, w)).toMatch(/^\w+ TAXI VIA [A-Z0-9 ]+ HOLD SHORT OF RUNWAY/);
  send(w, a, 'taxi to ' + dest + ' via ' + route + ', hold short of runway ' + rw + ', contact Munich tower ' + r.tower.freq, /^\w+ TAXI TO HOLDING POINT [A-Z0-9 ]+ RUNWAY \w+ VIA [A-Z0-9 ]+ HOLD SHORT OF RUNWAY \w+ TWR$/);
  wait(w, () => f.phase === 'TAXI');
  expect(unitOf(a)).toBe('GRD');
  wait(w, () => unitOf(a) === 'TWR' && a.onFrequency);
  expect(f.phase).toBe('SHORT');
  const immediate = config === '08';
  const clearance = immediate ? 'cleared for immediate takeoff' : 'cleared for takeoff';
  send(
    w,
    a,
    'runway ' + rw + ' ' + clearance + ', when airborne contact Munich Radar ' + spokenFrequency(frequency(a, w, 'DEP').freq),
    immediate ? 'ITO DEP' : 'TO DEP',
  );
  wait(w, () => f.phase === 'ROLL');
  expect(unitOf(a)).toBe('TWR');
  wait(w, () => unitOf(a) === 'DEP');
  expect(w.staffed(a)).toBe(false);
  wait(w, () => w.score.departed === 1);
});

it('transfers to Ground only after runway vacation and taxis to the assigned stand', () => {
  const w = makeWorld({ position: 'APR/GRD/TWR', spawn: true, depInterval: 0 });
  wait(w, () => w.aircraft.some((a) => unitOf(a) === 'TWR' && a.onFrequency));
  w.spawnEnabled = false;
  const a = w.aircraft.find((a) => unitOf(a) === 'TWR')!,
    f = a.local!;
  send(w, a, 'runway ' + a.expectedRunway + ' cleared to land when vacated contact ground ' + frequency(a, w, 'GRD').freq, 'LAND GRD');
  wait(w, () => f.phase === 'ROLLOUT');
  expect(unitOf(a)).toBe('TWR');
  wait(w, () => unitOf(a) === 'GRD' && a.onFrequency);
  send(w, a, w.local!.instruction(a, 'ENTRY').spoken + ' then contact apron ' + frequency(a, w, 'APR').freq, /^\w+ ENTRY TO ENTRY \w+ VIA [A-Z0-9 ]+ APR$/);
  wait(w, () => unitOf(a) === 'APR' && a.onFrequency);
  send(w, a, w.local!.instruction(a, 'TAXI').spoken, /^\w+ TAXI TO STAND \w+ VIA [A-Z0-9 ]+$/);
  wait(w, () => f.phase === 'DONE');
  expect(a.pos).toBe(f.standPos);
});

it('rejects ambiguous callsigns and incorrect frequencies before sending any instruction', () => {
  const w = makeWorld({ position: 'TWR' });
  const a = makeAircraft({ callsign: 'DLH4AB', tele: 'Lufthansa', flightId: '4AB' });
  const b = makeAircraft({ callsign: 'CLH4AB', tele: 'Lufthansa', flightId: '4AB' });
  expect(spokenCommand('Lufthansa four alpha bravo turn left heading zero niner zero', [a, b], a.id, w)).toBeUndefined();
  expect(spokenCommand('Delta Lima Hotel four alpha bravo fly heading 090', [a, b], null, w)).toBe('DLH4AB H090');
  expect(spokenCommand('Speed 180 contact tower 118.705', [a], a.id, w)).toBe('DLH4AB S180 TWR');
  expect(spokenCommand('Speed 180 contact tower 120.505', [a], a.id, w)).toBeUndefined();
  expect(spokenCommand('Speed 180 contact tower 118.705 descend 4000 feet', [a], a.id, w)).toBeUndefined();
});
