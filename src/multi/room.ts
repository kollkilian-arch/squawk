import { CONFIGS, ICAO } from '../data/airport';
import { readSettings } from '../game/settings';
import { runwayConfigFor } from '../game/weather';
import { unitOf } from '../sim/aerodrome';
import { observationTime, stationReport } from '../sim/metar';
import { World, type Transmission, type GameEvent } from '../sim/world';
import { desks, snapshot, type Desk } from './state';

type Message = Record<string, unknown>;
type Send = (id: string, message: object) => void;

function options(search: string, raw: unknown, seed: number) {
  const s = readSettings(search);
  const report = s.wx === 'live' && stationReport(raw, ICAO);
  const metar = report && observationTime(report) !== null ? report : null;
  const interval = (n: number) => n ? Math.max(60, Math.min(3600, n)) : 0;
  return {
    config: s.rwy !== 'auto' ? s.rwy : metar ? runwayConfigFor(metar) : CONFIGS[0],
    seed: Number.isSafeInteger(s.seed) ? s.seed! : seed,
    weatherMode: s.weatherMode, metar, wantedLive: s.wx === 'live',
    startUtc: metar ? Math.floor(Date.now() / 1000) % 86400 : (s.startMinute ?? 840) * 60,
    meanInterval: interval(s.arr), depInterval: interval(s.dep), vfrInterval: interval(s.vfr),
    living: s.living, realism: s.realism, emergencies: s.emergencies,
  };
}

const short = (v: unknown): v is string => typeof v === 'string' && v.length <= 100;

export class Room {
  readonly world: World;
  private opts: ReturnType<typeof options>;
  readonly seats = new Map<string, Desk>();
  private listeners = new Set<string>();
  private tx: Transmission[] = [];
  private events: GameEvent[] = [];
  private messages: { desk: Desk; text: string }[] = [];
  paused = true;
  speed = 1;

  constructor(private code: string, search: string, raw: unknown, seed: number, private send: Send) {
    this.opts = options(search, raw, seed);
    this.world = new World({ ...this.opts, position: 'TWR' });
    this.world.controllers!.crew = [];
    this.world.onTransmission(t => this.tx.push(t));
    this.world.onEvent(e => this.events.push(e));
  }

  /** The hosting browser takes the first seat and keeps it until the room ends. */
  get host() { return this.seats.keys().next().value; }

  private roster() {
    const occupied = [...this.seats.values()];
    return { type: 'roster', code: this.code, occupied, host: occupied[0], airport: ICAO };
  }

  private changed() {
    this.world.controllers!.crew = [...this.seats.values()];
    for (const id of this.listeners) this.send(id, this.roster());
    this.publish();
  }

  watch(id: string) {
    this.listeners.add(id);
    this.send(id, this.roster());
  }

  leave(id: string) {
    this.listeners.delete(id);
    if (this.seats.delete(id)) this.changed();
  }

  private publish() {
    const state = snapshot(this.world, this.tx, this.events);
    this.tx = [];
    this.events = [];
    for (const [id, desk] of this.seats) {
      // Address a readback to its original frequency even if its callback transferred the flight.
      const tx = state.tx.filter(t => !t.unit || t.unit === desk);
      this.send(id, { type: 'state', paused: this.paused, speed: this.speed, state: { ...state, tx } });
    }
  }

  step() {
    if (this.paused || !this.seats.size) return;
    this.world.step();
    this.publish();
  }

  receive(id: string, m: Message) {
    const error = (text: string) => this.send(id, { type: 'error', text });
    const desk = this.seats.get(id);
    if (!desk) {
      const role = m.desk;
      if (m.type !== 'enter' || typeof role !== 'string' || !Object.hasOwn(desks, role) ||
          (role === 'APR' && ICAO === 'EDDN')) return error('Select an available position.');
      if (this.seats.size >= 4) return error('Room full. Four positions are occupied.');
      if ([...this.seats.values()].includes(role as Desk)) return error('Position taken. Select another one.');
      this.seats.set(id, role as Desk);
      this.listeners.add(id);
      this.send(id, { ...this.roster(), type: 'welcome', desk: role, options: this.opts, messages: this.messages });
      this.changed();
      return;
    }
    const w = this.world;
    const ac = short(m.id) ? w.get(m.id) : undefined;
    switch (m.type) {
      case 'chat': {
        if (typeof m.text !== 'string' || !m.text.trim() || m.text.length > 240) return error('Use 1–240 characters.');
        const message = { desk, text: m.text.trim() };
        this.messages.push(message);
        if (this.messages.length > 50) this.messages.shift();
        for (const member of this.seats.keys()) this.send(member, { type: 'chat', ...message });
        return;
      }
      case 'clock':
        if (this.host !== id) return error('Only the host can change the clock.');
        if (typeof m.paused === 'boolean') this.paused = m.paused;
        if (m.speed === 1 || m.speed === 2 || m.speed === 4) this.speed = m.speed;
        break;
      case 'runway':
        if (id !== this.host) return error('Only the host can change runway direction.');
        if (m.config !== w.config || Boolean(m.cancel) !== !!w.weather.pending) return error('Runway plan has changed.');
        w.weather.toggleChange();
        break;
      case 'assume':
        if (!ac || unitOf(ac) !== desk || ac.control !== 'incoming') return;
        w.assume(ac.id);
        break;
      case 'issue': {
        if (typeof m.text !== 'string' || !m.text.trim() || m.text.length > 512) return error('Invalid clearance.');
        const result = w.issue(m.text, ac?.id ?? null, desk);
        if (!result.ok) return error(result.error ?? 'Clearance rejected.');
        this.send(id, { type: 'accepted', id: result.acId });
        break;
      }
      case 'intersection':
        if (!ac || !ac.local?.offer || (desk !== 'TWR' && unitOf(ac) !== desk) ||
            typeof m.accept !== 'boolean') return error('Intersection request unavailable.');
        w.tower.answer(ac, m.accept);
        break;
      case 'ticket': {
        if (desk !== 'TWR' || !short(m.runway) || !w.departureRunways.includes(m.runway)) return error('Tower only.');
        const occupied = w.controllers!.desks;
        if (m.kind === 'spacing' && occupied.includes('APP'))
          w.flow.request('gap', m.runway, 'TWR', 'APP', 300, '18 NM', true);
        else if (m.kind === 'release' && ac && ac.expectedRunway === m.runway && w.tower.eligible(ac) && occupied.includes('DEP'))
          w.flow.request('release', ac.id, 'TWR', 'DEP', 90, '', true);
        else if (m.kind === 'spacing' || m.kind === 'release') w.tower.request(m.kind, m.runway, ac);
        break;
      }
      case 'cancelTicket':
        if (desk !== 'TWR' || !short(m.key)) return error('Tower only.');
        w.tower.cancel(m.key);
        break;
      case 'decide':
      case 'cancel': {
        if (!short(m.key)) return;
        const q = w.flow.requests.get(m.key);
        if (!q || (q.to !== desk && !(m.type === 'cancel' && q.from === desk))) return error('Coordination unavailable.');
        if (m.type === 'cancel') w.flow.cancel(m.key);
        else if (typeof m.accept === 'boolean') w.flow.decide(m.key, m.accept);
        break;
      }
      case 'request':
        if (!this.request(desk, m)) return error('Coordination unavailable for this position.');
        break;
      default: return error('Unsupported room action.');
    }
    this.publish();
  }

  private request(desk: Desk, m: Message) {
    const w = this.world, { action, subject, value } = m;
    if (!short(subject)) return;
    const a = w.get(subject);
    if (desk === 'DEP') {
      if (action === 'suspend' && (w.departureRunways.includes(subject) || w.airspace.sids.has(subject)))
        return w.flow.request(action, subject, desk, 'TWR', 120);
      if (action === 'spacing' && w.departureRunways.includes(subject) && (value === '120' || value === '180'))
        return w.flow.request(action, subject, desk, 'TWR', 300, value);
      if (a?.kind === 'dep' && a.local && !a.vfr && !a.local.takeoff &&
          (action === 'release' || action === 'delay' || action === 'traffic' || action === 'initial'))
        return w.flow.request(action, subject, desk, 'TWR', { release: 90, delay: 60, traffic: 120, initial: 300 }[action]);
    }
    if (desk === 'APP' && action === 'gap' && w.arrivalRunways.includes(subject))
      return w.flow.request(action, subject, desk, 'TWR', 300, '18 NM', true);
    if (!a || a.local || unitOf(a) !== desk) return;
    if (action === 'direct' || (desk === 'DEP' && action === 'climb') || (desk === 'APP' && action === 'descent'))
      return w.flow.request(action, subject, desk, desk === 'DEP' ? 'APP' : 'DEP', 120, 'Protect 2m', true);
    if (desk === 'DEP' && action === 'handover')
      return w.flow.request(action, subject, desk, 'CTR', 180, 'Below FL100', true);
    if (desk === 'APP' && action === 'runway' && short(value) && w.arrivalRunways.includes(value))
      return w.flow.request(action, subject, desk, 'TWR', 180, value, true);
    if (a.emergency && action === 'priority') return w.flow.request(action, subject, desk, 'TWR', 300, '', true);
  }
}
