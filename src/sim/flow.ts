import type { Aircraft } from './types';
import type { World } from './world';

type Action =
  | 'release'
  | 'delay'
  | 'traffic'
  | 'suspend'
  | 'spacing'
  | 'initial'
  | 'gap'
  | 'priority'
  | 'runway'
  | 'climb'
  | 'descent'
  | 'direct'
  | 'handover'
  | 'missed';
interface Request {
  action: Action;
  subject: string;
  from: string;
  to: string;
  value: string;
  created: number;
  deadline: number;
  expires: number;
  state: 'pending' | 'accepted' | 'declined';
}

/** Plans are annotations. Only accepted coordination can constrain another station. */
export class Flow {
  revision = 0;
  private offered = new WeakSet<Aircraft>();
  order: string[] = [];
  readonly plans = new Map<string, { runway?: string; target?: number; slot?: boolean }>();
  readonly requests = new Map<string, Request>();
  constructor(private w: World) {}

  plan(id: string) {
    if (!this.plans.has(id)) this.plans.set(id, {});
    return this.plans.get(id)!;
  }

  move(ids: string[], id: string, before: string) {
    if (id === before || !ids.includes(id) || !ids.includes(before)) return;
    this.order = this.order.filter((i) => !ids.includes(i));
    const list = ids.filter((i) => i !== id);
    list.splice(list.indexOf(before), 0, id);
    this.order.push(...list);
    this.revision++;
  }

  rank(id: string) {
    const n = this.order.indexOf(id);
    return n < 0 ? Infinity : n;
  }

  request(
    action: Action,
    subject: string,
    from: string,
    to: string,
    seconds: number,
    value = '',
    pending = false,
  ) {
    const created = this.w.time;
    const key = (['release', 'delay', 'traffic'].includes(action) ? 'release' : action) + ':' + subject;
    const request: Request = {
      action,
      subject,
      from,
      to,
      value,
      created,
      deadline: created + 30,
      expires: created + seconds,
      state: pending ? 'pending' : 'accepted',
    };
    if (key.startsWith('release:') && !pending) {
      const a = this.w.get(subject);
      if (a) this.offered.add(a);
    }
    this.requests.set(key, request);
    this.revision++;
    return key;
  }

  cancel(key: string) {
    if (this.requests.delete(key)) this.revision++;
  }

  decide(key: string, accept: boolean) {
    const q = this.requests.get(key);
    if (!q || q.state !== 'pending' || this.w.time >= q.deadline) return;
    const a = this.w.get(q.subject);
    if (q.action === 'runway' && a) {
      accept &&=
        !a.approach && !a.local && this.w.arrivalRunways.includes(q.value) && !this.w.tower.closed(q.value);
      if (accept) a.expectedRunway = q.value;
    }
    if (q.action === 'gap')
      accept &&= !this.w.aircraft.some((b) => b.emergency && b.expectedRunway === q.subject);
    if (q.action === 'priority' && a?.emergency && accept) a.emergency.priority = true;
    q.state = accept ? 'accepted' : 'declined';
    if (accept && q.action === 'release') q.expires = this.w.time + 90;
    if (!accept) q.expires = this.w.time + 15;
    this.revision++;
  }

  active(action: Action, id: string) {
    const q = this.requests.get(action + ':' + id);
    return q?.state === 'accepted' && q.expires > this.w.time ? q : undefined;
  }

  /** Short protected windows for departures crossing the arrival feed, and vice versa. */
  protectedStream(kind: 'arr' | 'dep', runway: string) {
    for (const q of this.requests.values()) {
      if (
        q.state !== 'accepted' ||
        q.expires <= this.w.time ||
        !['direct', 'climb', 'descent', 'missed'].includes(q.action)
      )
        continue;
      const a = this.w.get(q.subject);
      if (
        a &&
        a.kind !== kind &&
        (a.expectedRunway === runway || q.action === 'missed' || q.action === 'direct')
      )
        return q;
    }
  }

  block(a: Aircraft) {
    const decision = this.active('release', a.id);
    const pending = this.requests.get('release:' + a.id);
    if (pending && pending.state !== 'accepted' && pending.expires > this.w.time) return pending;
    return (
      this.protectedStream('dep', a.expectedRunway) ??
      this.active('suspend', a.expectedRunway) ??
      this.active('suspend', a.sid ?? '') ??
      (decision?.action === 'release' ? undefined : decision)
    );
  }

  tick() {
    const positions = this.w.controllers?.position.split('/');
    if (positions?.includes('DEP') || positions?.includes('APP')) {
      for (const a of this.w.aircraft) {
        if (this.offered.has(a) || a.vfr) continue;
        if (
          positions.includes('DEP') &&
          a.kind === 'dep' &&
          a.local?.phase === 'SHORT' &&
          this.w.tower.eligible(a) &&
          !this.requests.has('release:' + a.id)
        ) {
          this.request('release', a.id, 'TWR', 'DEP', 90, '', true);
        } else if (positions.includes('DEP') && a.local?.phase === 'MISSED') {
          this.request('missed', a.id, 'TWR', 'DEP', 120, 'Protect climb', true);
        } else if (positions.includes('APP') && a.emergency && a.kind === 'arr' && !a.emergency.priority) {
          this.request('priority', a.id, 'CTR', 'APP', 300, '', true);
        } else continue;
        this.offered.add(a);
      }
    }
    if (!this.requests.size && !this.order.length && !this.plans.size) return;
    const w = this.w;
    for (const id of this.plans.keys()) if (!w.get(id)) this.plans.delete(id);
    this.order = this.order.filter((id) => w.get(id));
    for (const [key, q] of this.requests) {
      const aircraft = w.get(q.subject);
      if (
        w.time >= q.expires ||
        aircraft?.done ||
        (!aircraft &&
          !w.departureRunways.includes(q.subject) &&
          !w.arrivalRunways.includes(q.subject) &&
          !w.airspace.sids.has(q.subject)) ||
        (key.startsWith('release:') &&
          (!aircraft?.local || aircraft.local.takeoff || aircraft.local.phase === 'ROLL'))
      ) {
        this.cancel(key);
      } else if (q.state === 'pending') {
        if (w.time >= q.deadline) this.cancel(key);
        else if (w.time >= q.created + 6 && !w.controllers?.position.split('/').includes(q.to))
          this.decide(key, !aircraft?.alerts.los && !aircraft?.alerts.stca);
      }
    }
  }
}
