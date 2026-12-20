import { describe, it, expect } from 'vitest';
import { World } from '../src/sim/world';
import { localActions } from '../src/sim/aerodrome';
import { spellChars } from '../src/sim/phraseology';
import { TAXIWAY_NAMES } from '../src/sim/routing';
import { hear } from '../src/ui/comms/speech';
import { modelWords, telephonyWords, vocabulary } from '../src/ui/comms/vocabulary';
import { TranscriptLog, type TranscriptEntry } from '../src/ui/comms/transcripts';
import traffic from '../src/data/traffic.json';
import { makeAircraft } from './helpers';

function busyGround() {
  const w = new World({ seed: 11, station: 'ALL', meanInterval: 40, depInterval: 40 });
  for (let i = 0; i < 1200; i++) w.step();
  return w;
}

describe('local recogniser vocabulary', () => {
  const w = busyGround();
  const words = vocabulary(w);
  const has = (s: string) => modelWords(s).every((x) => words.includes(x));

  it('is a list of single lowercase words ending in [unk]', () => {
    expect(words.at(-1)).toBe('[unk]');
    for (const x of words.slice(0, -1)) expect(x).toMatch(/^[a-z']+$/);
    expect(new Set(words).size).toBe(words.length);
  });

  it('covers every airline, taxiway and instruction in play', () => {
    expect(w.aircraft.length).toBeGreaterThan(3);
    for (const ac of w.aircraft) expect(has(telephonyWords(ac.tele) + ' ' + spellChars(ac.flightId)), ac.tele + ' ' + spellChars(ac.flightId)).toBe(true);
    for (const name of TAXIWAY_NAMES) expect(has(name.replace(/\b[A-Z]\d*\b|\d+/g, (m) => spellChars(m)))).toBe(true);
    for (const ac of w.aircraft.filter((a) => a.local))
      for (const [key] of localActions(ac)) expect(has(w.local!.instruction(ac, key).spoken)).toBe(true);
  });

  it('spells every airline so the callsign matcher finds the flight', () => {
    for (const { icao, tele } of traffic.airlines) {
      const ac = makeAircraft({ callsign: icao + '4KL', tele, flightId: '4KL' });
      expect(hear([`${telephonyWords(tele)} ${spellChars('4KL')} go around`], [ac], null).cmd).toBe(icao + '4KL GA');
    }
  });
});

it('understands what a restricted vocabulary makes of homophones and dropped words', () => {
  const ac = makeAircraft({ callsign: 'AFR493', tele: 'Airfrans', flightId: '493' });
  expect(hear(['[unk] france four niner three go around'], [ac], null).cmd).toBe('AFR493 GA');
  expect(hear(['air france four niner three cleared four takeoff'], [ac], null).cmd).toBe('AFR493 TO');
  expect(vocabulary(busyGround())).not.toContain('centre');
});

describe('transcript log', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };
  const entry = (n: number): TranscriptEntry => ({ at: String(n), engine: 'local', heard: ['x'], traffic: [] });

  it('keeps the last 200 transmissions', () => {
    const log = new TranscriptLog(memory());
    for (let i = 0; i < 205; i++) log.add(entry(i));
    const all = log.entries();
    expect(all).toHaveLength(200);
    expect(all[0].at).toBe('5');
    log.clear();
    expect(log.entries()).toEqual([]);
  });

  it('survives damaged or missing storage', () => {
    const store = memory();
    store.setItem('squawk.transcripts', '{not json');
    expect(new TranscriptLog(store).entries()).toEqual([]);
    const none = new TranscriptLog(null);
    none.add(entry(1));
    expect(none.entries()).toEqual([]);
  });
});

it('reads common dictation slips in level instructions', () => {
  const ac = makeAircraft({ callsign: 'UAE1599', tele: 'Emirates', flightId: '1599' });
  expect(hear(['emirates one five niner niner descent flat level sevenzero'], [ac], null).cmd).toBe('UAE1599 FL70');
  expect(hear(['descend flight label one two zero'], [ac], ac.id).cmd).toBe('UAE1599 FL120');
});
