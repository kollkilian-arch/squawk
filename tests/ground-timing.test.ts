import { expect, it, vi } from 'vitest';
import { World } from '../src/sim/world';
import { localActions, groundWait } from '../src/sim/aerodrome';

function departure(seed = 39) {
  const w = new World({ seed, living: true, station: 'ALL', meanInterval: 0, depInterval: 300 });
  // Exclude the separate late boarding event to exercise ordinary preparation.
  vi.spyOn(w.living!, 'next').mockReturnValue(0.9);
  until(w, () => w.aircraft.some(a => a.onFrequency));
  w.spawnEnabled = false;
  const ac = w.aircraft[0];
  return { w, ac, f: ac.local! };
}

function until(w: World, condition: () => boolean) {
  for (let i = 0; i < 600 && !condition(); i++) w.step();
  expect(condition()).toBe(true);
}

it('counts preparation from IFR clearance, including time on Delivery before handoff', () => {
  const { w, ac, f } = departure();
  expect(w.issue('CLR', ac.id).ok).toBe(true);
  until(w, () => f.phase === 'CLEARED');
  const start = w.time;
  for (let i = 0; i < 15; i++) w.step();
  expect(w.issue('APR', ac.id).ok).toBe(true);
  until(w, () => f.preparation === 'PREP');
  expect(f.readyAt).toBe(start + f.timing!.preparation);
  expect(groundWait(f, w.time)).toMatch(/^PREP /);
  expect(w.issue('PUSH', ac.id).ok).toBe(false);
  until(w, () => ac.onFrequency);
  expect(w.time).toBe(start + f.timing!.preparation);
  expect(w.issue('PUSH', ac.id).ok).toBe(true);
});

it('waits for the tug, overlaps engine start with push and waits for radio access before taxi', () => {
  const { w, ac, f } = departure();
  const messages: string[] = [];
  w.onTransmission(t => messages.push(t.text));
  expect(w.issue('CLR APR', ac.id).ok).toBe(true);
  until(w, () => f.phase === 'STAND' && ac.onFrequency);
  expect(w.issue('PUSH', ac.id).ok).toBe(true);
  until(w, () => f.phase === 'PUSHING');
  const push = w.time + f.timing!.tug;
  const stand = ac.pos;
  expect(f.moveAt).toBe(push);
  until(w, () => w.time === push - 1);
  expect(ac.pos).toEqual(stand);
  until(w, () => f.phase === 'READY');
  expect(ac.gs).toBe(0);
  expect(f.readyAt).toBe(Math.max(push + f.timing!.startup, w.time + f.timing!.disconnect));
  expect(groundWait(f, w.time)).toMatch(/^START /);
  const due = f.readyAt!;
  until(w, () => w.time === due - 2);
  const text = 'traffic on the frequency please wait for the next call';
  w.queuePilot(ac, { text, spoken: text });
  until(w, () => w.time === due);
  expect(groundWait(f, w.time)).toBe('CALLING');
  expect(localActions(ac)).toEqual([]);
  expect(w.issue('TAXI', ac.id).ok).toBe(false);
  until(w, () => f.readyAt === undefined);
  expect(messages.at(-1)).toContain('ready to taxi');
  expect(w.issue('TAXI', ac.id).ok).toBe(true);
  until(w, () => f.phase === 'TAXI');
  const position = ac.pos;
  expect(f.moveAt).toBe(w.time + f.timing!.taxi);
  until(w, () => w.time === f.moveAt! - 1);
  expect(ac.pos).toEqual(position);
  w.step();
  expect(ac.gs).toBeGreaterThan(0);
});

it('replays preparation times for a seed and varies them between flights', () => {
  const { ac, w } = departure();
  const replay = departure();
  expect(replay.f.timing).toEqual(ac.local!.timing);
  const timings = Array.from({ length: 10 }, () => w.ops!.departureTiming(ac));
  for (const key of ['preparation', 'tug', 'startup', 'disconnect', 'taxi'] as const)
    expect(new Set(timings.map(t => t[key])).size).toBeGreaterThan(1);
});
