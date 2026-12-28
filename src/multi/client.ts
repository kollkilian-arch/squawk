import { ICAO } from '../data/airport';
import { unitOf } from '../sim/aerodrome';
import type { World } from '../sim/world';
import type { SessionOptions } from '../game/session';
import type { Link } from './firestore';
import { desks, type Desk, type Snapshot } from './state';

const el = (id: string) => document.getElementById(id)!;
const roles = (Object.keys(desks) as Desk[]).filter(d => ICAO !== 'EDDN' || d !== 'APR');
interface Roster { occupied: Desk[]; host: Desk; code: string; airport: string }
interface Chat { desk: Desk; text: string }
type Welcome = Roster & { type: 'welcome'; options: SessionOptions; desk: Desk; messages: Chat[] };
type Packet = Welcome | (Roster & { type: 'roster' }) | (Chat & { type: 'chat' }) |
  { type: 'state'; state: Snapshot; speed: number; paused: boolean } |
  { type: 'error'; text: string } | { type: 'accepted'; id?: string };

export class Crew {
  host = false;
  desk: Desk;
  occupied: Desk[] = [];
  private paused = true;
  private revision = -1;
  private code: string;
  update: (state: Snapshot, speed: number, paused: boolean) => void = () => {};
  error: (text: string) => void = () => {};
  accepted: (id: string) => void = () => {};
  notice: (text: string) => void = () => {};

  constructor(private room: Link, welcome: Welcome) {
    this.desk = welcome.desk;
    this.code = welcome.code;
    const link = new URL('play?apt=' + ICAO + '#room=' + this.code, location.href);
    history.replaceState(null, '', link);
    el('crew-toggle').hidden = false;
    el('crew-code').textContent = this.code;
    el('crew-copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(link.href);
        el('crew-copy').textContent = 'Copied';
        setTimeout(() => { el('crew-copy').textContent = 'Copy invite link'; }, 2000);
      } catch {
        window.prompt('Copy the room invite', link.href);
      }
    };
    el('crew-chat').onsubmit = e => {
      e.preventDefault();
      const input = el('crew-text') as HTMLInputElement;
      if (input.value.trim() && this.send({ type: 'chat', text: input.value.trim() })) input.value = '';
      input.focus();
    };
    el('crew-panel').addEventListener('toggle', () => {
      if (el('crew-panel').matches(':popover-open')) {
        el('crew-toggle').classList.remove('unread');
        el('crew-messages').scrollTop = el('crew-messages').scrollHeight;
      }
    });
    this.roster(welcome);
    for (const msg of welcome.messages) this.chat(msg);
  }

  send(message: object) {
    return this.room.send(message);
  }

  private status() {
    el('crew-status').textContent = this.paused
      ? this.host ? 'Paused. Share the code, then press Resume to start. The room ends when you close this page.' : 'Paused. The host controls the clock and runway changes.'
      : this.host ? 'You control the clock and runway changes.' : 'The host controls the clock and runway changes.';
  }

  private roster(r: Roster) {
    for (const d of this.occupied) if (!r.occupied.includes(d)) this.notice(d + ' left · AI taking over');
    for (const d of r.occupied) if (!this.occupied.includes(d)) this.notice(d + ' joined');
    this.occupied = r.occupied;
    this.host = r.host === this.desk;
    el('crew-toggle').textContent = 'CREW ' + r.occupied.length + '/4';
    el('crew-roster').replaceChildren(...roles.map(d => {
      const row = document.createElement('div');
      row.classList.toggle('vacant', !r.occupied.includes(d));
      row.textContent = d + ' · ' + (this.desk === d ? 'You' : r.occupied.includes(d) ? 'Player' : 'AI') + (d === r.host ? ' ★' : '');
      return row;
    }));
    for (const button of document.querySelectorAll<HTMLButtonElement>('#btn-pause,[data-warp],#atis-change')) {
      button.disabled = !this.host;
    }
    this.status();
  }

  private chat(msg: Chat) {
    const row = document.createElement('div'), label = document.createElement('b');
    label.textContent = msg.desk + '  ';
    row.append(label, msg.text);
    const list = el('crew-messages');
    list.append(row);
    if (list.childElementCount > 50) list.firstChild!.remove();
    list.scrollTop = list.scrollHeight;
    if (!el('crew-panel').matches(':popover-open') && msg.desk !== this.desk)
      el('crew-toggle').classList.add('unread');
  }

  private coordination(state: Snapshot) {
    if (state.flow.revision === this.revision) return;
    this.revision = state.flow.revision;
    const container = el('crew-requests');
    container.replaceChildren();
    let pending = false;
    for (const [key, request] of state.flow.requests) {
      if (request.to !== this.desk && request.from !== this.desk) continue;
      const row = document.createElement('div');
      const subject = state.aircraft.find(a => a.id === request.subject)?.callsign ?? request.subject;
      row.append(request.from + ' → ' + request.to + ' · ' + subject + ' · ' + request.action + ' ' + request.value);
      if (request.state === 'pending' && request.to === this.desk) {
        pending = true;
        for (const accept of [true, false]) {
          const button = document.createElement('button');
          button.textContent = accept ? 'Accept' : 'Decline';
          button.onclick = () => this.send({ type: 'decide', key, accept });
          row.append(button);
        }
      } else row.append(' · ' + request.state);
      container.append(row);
    }
    el('crew-toggle').classList.toggle('request', pending);
  }

  receive(m: Packet) {
    switch (m.type) {
      case 'state':
        if (this.paused !== m.paused) { this.paused = m.paused; this.status(); }
        this.coordination(m.state);
        this.update(m.state, m.speed, m.paused);
        break;
      case 'roster': this.roster(m); break;
      case 'error': this.error(m.text); break;
      case 'accepted': if (m.id) this.accepted(m.id); break;
      case 'chat':
        this.chat(m);
        if (m.desk !== this.desk) this.notice('Crew · ' + m.desk + ' — ' + m.text);
        break;
    }
  }

  /** Route the existing command, context menu, builder and coordination controls to the room. */
  bind(w: World) {
    w.assume = id => {
      const a = w.get(id);
      if (a && w.staffed(a) && a.onFrequency) this.send({ type: 'assume', id });
    };
    w.issue = (text, id) => this.send({ type: 'issue', text, id }) ? { ok: true } : { ok: false, error: 'Connection lost' };
    w.weather.toggleChange = () => { this.send({ type: 'runway', config: w.config, cancel: !!w.weather.pending }); };
    w.tower.answer = (a, accept) => { this.send({ type: 'intersection', id: a.id, accept }); };
    w.tower.request = (kind, runway, a) => { this.send({ type: 'ticket', kind, runway, id: a?.id }); };
    w.tower.cancel = key => { this.send({ type: 'cancelTicket', key }); };
    w.flow.cancel = key => { this.send({ type: 'cancel', key }); };
    w.flow.decide = (key, accept) => { this.send({ type: 'decide', key, accept }); };
    w.flow.request = (action, subject, _from, _to, _duration, value) => {
      this.send({ type: 'request', action, subject, value });
      return action + ':' + subject;
    };
    w.otherController = a => unitOf(a) + (this.occupied.includes(unitOf(a)) ? ' · Player' : ' · AI');
  }
}

export async function connectRoom(code: string | null, desk: string, raw: string | undefined, launch: (opts: SessionOptions, crew: Crew) => void) {
  const message = el('boot-message'), seats = el('lobby-seats');
  el('crew-lobby').hidden = false;
  message.textContent = code ? 'Finding room…' : 'Opening private room…';
  let crew: Crew | undefined;
  const link: Link = { send: m => active?.send(m) ?? false };
  let active: Link | undefined;

  function receive(m: Packet) {
    if (crew) return crew.receive(m);
    if (m.type === 'error') message.textContent = m.text;
    else if (m.type === 'welcome') {
      crew = new Crew(link, m);
      launch({ ...m.options, position: m.desk }, crew);
      if (crew.host) el('crew-panel').showPopover();
    } else if (m.type === 'roster') {
      if (m.airport !== ICAO) { message.textContent = 'Airport mismatch. Use the invite link.'; return; }
      message.textContent = m.occupied.length >= 4 ? 'Room full. Waiting for an opening…' : 'Choose your position';
      el('lobby-title').textContent = ICAO + ' · ' + m.code;
      seats.replaceChildren(...roles.map(role => {
        const button = document.createElement('button');
        const taken = m.occupied.includes(role);
        button.textContent = role + ' · ' + desks[role] + (taken ? ' · Taken' : '');
        button.disabled = taken || m.occupied.length >= 4;
        button.onclick = () => link.send({ type: 'enter', desk: role });
        return button;
      }));
    }
  }
  function closed(text: string) {
    for (const p of document.querySelectorAll<HTMLElement>(':popover-open')) p.hidePopover();
    el('boot').hidden = false;
    message.textContent = text;
    seats.replaceChildren();
    if (!code) return;
    const retry = document.createElement('button');
    retry.textContent = 'Try again';
    retry.onclick = () => location.reload();
    seats.append(retry);
  }
  // Leaving ends the connection, so a page restored by the Back button has to start again.
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });

  try {
    const { hostRoom, joinRoom } = await import('./firestore');
    if (code) active = await joinRoom(code, { receive, closed });
    else {
      const search = new URLSearchParams(location.search);
      for (const key of [...search.keys()]) {
        if (!['arr','dep','vfr','rwy','wx','evolve','seed','living','realism','emergencies','start'].includes(key)) search.delete(key);
      }
      active = await hostRoom(search.toString(), desk, raw, { receive, closed });
    }
  } catch (err) {
    console.error('Co-op unavailable', err);
    closed('Co-op is unavailable. Check your connection. The daily limit may also be used up.');
  }
}
