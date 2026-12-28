import { expect, it } from 'vitest';
import { frameReader, Outbox } from '../src/multi/frame';
import { Room } from '../src/multi/room';
import { applySnapshot, type Snapshot } from '../src/multi/state';
import { World } from '../src/sim/world';

function setup(search = '?wx=random&arr=0&dep=120&seed=11') {
  const packets: { id: string; type: string; state?: Snapshot; text?: string }[] = [];
  const room = new Room('M2345678', search, undefined, 77, (id, msg) => {
    packets.push({ id, ...JSON.parse(JSON.stringify(msg)) });
  });
  const enter = (id: string, desk: string) => room.receive(id, { type: 'enter', desk });
  const state = (id: string) => packets.filter(p => p.id === id && p.type === 'state').at(-1)!.state!;
  function advance(n: number) {
    for (let i = 0; i < n; i++) room.step();
  }
  return { room, w: room.world, enter, packets, state, advance };
}

it('limits the room to four distinct positions and frees a position when a guest leaves', () => {
  const { room, w, enter, packets, advance } = setup();
  enter('1', 'TWR');
  enter('2', 'TWR');
  expect(packets.at(-1)?.type).toBe('error');
  enter('2', 'GRD');
  enter('3', 'APP');
  enter('4', 'DEP');
  enter('5', 'APR');
  expect(room.seats.size).toBe(4);
  expect(room.host).toBe('1');
  room.receive('2', {type: 'clock', paused: false, speed: 4});
  room.receive('2', {type: 'runway', config: '26'});
  advance(5);
  expect(w.time).toBe(0);
  expect(w.weather.pending).toBeUndefined();
  expect(room.speed).toBe(1);
  room.receive('1', {type: 'clock', paused: false, speed: 4});
  advance(3);
  room.leave('2');
  advance(3);
  expect(room.paused).toBe(false);
  expect(room.host).toBe('1');
  expect(w.time).toBe(6);
  expect(w.controllers?.desks).not.toContain('GRD');
  enter('5', 'GRD');
  expect(room.seats.get('5')).toBe('GRD');
});

it('keeps clearances and readbacks on the correct desks through a human handoff and AI takeover', () => {
  const { room, w, enter, advance, state, packets } = setup();
  enter('1', 'DEL');
  enter('2', 'APR');
  room.receive('1', { type: 'clock', paused: false });
  advance(13);
  const a = w.aircraft[0];
  expect(a.local?.owner).toBe('DEL');
  expect(a.onFrequency).toBe(true);
  room.receive('2', { type: 'issue', text: a.callsign + ' CLR APR', desk: 'DEL' });
  expect(packets.at(-1)?.text).toContain('belongs to DEL');
  room.receive('2', { type: 'issue', id: a.id, text: 'CLR' });
  expect(a.local?.pending).toBeUndefined();
  room.receive('1', { type: 'issue', id: a.id, text: 'CLR APR' });
  expect(state('1').tx.some(t => t.from === 'ATC')).toBe(true);
  expect(state('2').tx).toHaveLength(0);
  expect(state('2').aircraft).toEqual(state('1').aircraft);
  advance(45);
  expect(a.local?.owner).toBe('APR');
  expect(a.local?.phase).toBe('STAND');
  expect(a.onFrequency).toBe(true);
  const heard = (id: string) => packets.filter(p => p.id === id).flatMap(p => p.state?.tx ?? []);
  expect(heard('1').some(t => t.from === 'PILOT' && t.unit === 'DEL')).toBe(true);
  expect(heard('2').some(t => t.from === 'PILOT' && t.unit === 'APR')).toBe(true);
  expect(heard('2').some(t => t.unit === 'DEL')).toBe(false);
  room.receive('1', {type: 'issue', id: a.id, text: 'PUSH'});
  expect(packets.at(-1)?.type).toBe('error');
  room.leave('2');
  advance(35);
  expect(a.local?.phase).not.toBe('STAND');
});

it('routes coordination to human desks, then resumes AI responses after they leave', () => {
  const { room, w, enter, advance } = setup();
  enter('1', 'TWR');
  enter('2', 'APP');
  room.receive('1', {type: 'clock', paused: false});
  room.receive('1', {type: 'ticket', kind: 'spacing', runway: '26R'});
  advance(8);
  const key = 'gap:26R';
  expect(w.flow.requests.get(key)?.state).toBe('pending');
  room.receive('1', {type: 'decide', key, accept: true});
  expect(w.flow.requests.get(key)?.state).toBe('pending');
  room.receive('2', {type: 'decide', key, accept: true});
  expect(w.flow.active('gap', '26R')).toBeDefined();
  room.receive('1', {type: 'ticket', kind: 'spacing', runway: '26L'});
  room.leave('2');
  advance(8);
  expect(w.flow.active('gap', '26L')).toBeDefined();
});

it('synchronizes a late join, runway reversal, weather, radio status and shared score', () => {
  const { room, w, enter, advance, state } = setup('?wx=random&evolve=front&living=1&seed=11');
  enter('1', 'DEL');
  room.receive('1', {type: 'runway', config: w.config});
  room.receive('1', {type: 'clock', paused: false});
  advance(95);
  enter('2', 'APP');
  const view = new World({ position: 'APP', living: true });
  applySnapshot(view, state('2'));
  expect(view.config).toBe('08');
  expect(view.aircraft.length).toBeGreaterThan(0);
  expect(view.time).toBe(w.time);
  expect(view.weather.outlook).toBe(w.weather.outlook);
  expect(view.weather.bulletin).toBe(w.weather.bulletin);
  expect(view.score).toEqual(w.score);
  expect(view.wind.at(0)).toEqual(w.wind.at(0));
  expect(view.radioStatus(view.aircraft[0])).toEqual(w.radioStatus(w.aircraft[0]));
  expect(view.aircraft.filter(a => view.staffed(a)).map(a => a.kind)).toEqual(['arr']);
});

it('delivers every message once and only to its member, even when frames are skipped or repeated', () => {
  const out = new Outbox(), got: any[] = [];
  const read = frameReader('a', m => got.push(m));
  const deliver = (now: number) => JSON.parse(JSON.stringify(out.frame(now)));
  const state = (time: number, tx: string[]) => ({ type: 'state', state: { time, tx, events: [] } as unknown as Snapshot });
  out.push('a', { type: 'welcome' });
  out.push('a', state(1, ['one']));
  deliver(0); // skipped
  out.push('b', { type: 'chat', text: 'private' });
  out.push('a', state(2, ['two']));
  const frame = deliver(1000);
  read(frame);
  expect(got).toEqual([{ type: 'welcome' }, state(2, ['one', 'two'])]);
  read(frame);
  expect(got.at(-1)).toEqual(state(2, []));
  expect(out.dirty).toBe(false);
  expect(deliver(30000).log).toEqual([]);
});
