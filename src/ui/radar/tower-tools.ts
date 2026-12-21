import { departureTimes, finalOrder, vacation } from '../../game/tower-board';
import { mmss } from '../../sim/predict';
import type { World } from '../../sim/world';
import type { RadarScope } from './scope';

const times = ([lo, hi]: readonly number[]) => lo + '–' + hi + 's';

export class TowerTools {
  private root: HTMLElement;
  private expanded?: boolean;
  private runway?: string;
  private last = '';
  private selected?: string | null;

  constructor(private scope: RadarScope, private w: World, private refresh: () => void) {
    const parent = scope.canvas.parentElement!;
    this.root = parent.ownerDocument.createElement('section');
    this.root.className = 'tower-tools';
    this.root.setAttribute('aria-label', 'Tower operations');
    parent.append(this.root);
  }

  update() {
    const { scope, root, w } = this;
    const ids = [...new Set([...w.arrivalRunways, ...w.departureRunways])];
    const key = [w.time, w.tower.revision, scope.view, scope.selectedId, ...ids].join('/');
    if (key === this.last) return;
    this.last = key;
    root.hidden = scope.view === 'radar';
    if (root.hidden) return;
    const tower = scope.view === 'tower';
    const tall = tower || w.controllers?.position === 'APR/GRD/TWR';
    root.style.bottom = 55 + w.arrivalRunways.length * (tall ? 42 : 22) + 'px';
    const selected = w.get(scope.selectedId);
    if (scope.selectedId !== this.selected) {
      this.selected = scope.selectedId;
      if (selected) this.runway = selected.expectedRunway;
    }
    const id = this.runway && ids.includes(this.runway) ? this.runway : ids[0];
    const offers = w.aircraft.filter(a => a.local?.offer && !a.done);
    const open = this.expanded ?? (tower || !!offers.length);
    // Keep controls mounted across sweeps so a click or keyboard focus survives a clock tick.
    const used = new Set<string>();
    const row = (name: string, label: string, action?: () => void, style = '') => {
      let el = Array.from(root.children).find(e => e.id === name) as HTMLElement | undefined;
      if (!el) {
        el = root.ownerDocument.createElement(action ? 'button' : 'div');
        el.id = name;
      }
      const before = root.children[used.size];
      if (before !== el) root.insertBefore(el, before ?? null);
      used.add(name);
      el.className = style;
      el.textContent = label;
      el.onclick = action ? () => { action(); this.last = ''; this.refresh(); this.update(); } : null;
      return el;
    };
    row('tw-toggle', (open ? '▾' : '▸') + ' TOWER OPS' + (offers.length ? ' · ' + offers.length + ' REQ' : ''),
      () => { this.expanded = !open; }, offers.length ? 'warn' : '').setAttribute('aria-expanded', String(open));
    if (open) {
      for (const n of ids) row('tw-tab-' + n, n, () => { this.runway = n; }, id === n ? 'on' : '');
      for (const a of offers) {
        const offer = a.local!.offer!, p = w.tower.performance(a, offer.name);
        row('tw-req-' + a.id, a.callsign + ' · RWY ' + a.expectedRunway + ' via ' + offer.name + ' · ' + Math.ceil(offer.expires - w.time) + 's', undefined, 'warn');
        row('tw-metres-' + a.id, p.available + ' m available / ' + p.required + ' m needed');
        row('tw-ok-' + a.id, 'Approve ' + offer.name, () => w.tower.answer(a, true));
        row('tw-no-' + a.id, 'Decline', () => w.tower.answer(a, false));
      }
      const traffic = w.aircraft.filter(a => !a.done && a.expectedRunway === id && a.local);
      const closed = w.tower.closed(id);
      if (closed) row('tw-closed', 'INSPECTION · ' + mmss(Math.ceil(closed - w.time)), undefined, 'warn');
      const queue = finalOrder(w, id, scope.forecast);
      const next = queue[0];
      const dep = traffic.filter(a => a.kind === 'dep' && ['ROLL','ENTERING','LINED','SHORT','TAXI'].includes(a.local!.phase) &&
        a.local!.owner === 'TWR').sort((a,b) => {
          const rank = (v: typeof a) => ['ROLL','ENTERING','LINED'].includes(v.local!.phase) ? 0 : v === selected ? 1 : v.local!.phase === 'SHORT' ? 2 : 3;
          return rank(a) - rank(b);
        })[0];
      const landing = traffic.find(a => a.local!.phase === 'ROLLOUT');
      for (const a of traffic) {
        if (a.local!.phase === 'MISSED') row('tw-ga-' + a.id, a.callsign + ' · GO-AROUND', undefined, 'warn');
      }
      if (landing) {
        const f = landing.local!;
        row('tw-exit', landing.callsign + ' · ' + (f.blockedExit ? 'BLOCKED · tow ' + mmss(Math.ceil(f.blockedAt! + 120 - w.time)) : 'clear in ' + times(vacation(w, landing))) +
          ' via ' + f.intersection, undefined, f.alternateExit || f.blockedExit ? 'warn' : '');
      }
      if (dep) {
        const f = dep.local!;
        const t = departureTimes(w, dep);
        row('tw-dep', dep.callsign + ' · ' + f.intersection + ' · ' + (f.rejected ? 'REJECTED TAKEOFF' : f.phase), undefined, f.rejected ? 'warn' : 'heading');
        if (!f.rejected) {
          row('tw-time', (t.entry[1] ? 'Entry ' + times(t.entry) + ' · ' : '') + 'Roll ' + times(t.roll));
          if (!closed && !landing && next?.eta !== undefined && !f.behind && !f.yielding) {
            const margin = Math.floor(next.eta - t.total[1]);
            row('tw-gap', 'Est. airborne to arrival ' + (margin > 0 ? '+' : '') + margin + 's', undefined, margin < 30 ? 'warn' : '');
          }
        }
      }
      row('tw-order', queue.length ? 'FINAL ORDER · ~ estimate' : 'No arrivals in sequence', undefined, 'heading');
      for (const { ac, eta, label, provisional } of queue.filter((a, i) => i < 5 || a.ac.vfr)) {
        const time = eta === undefined ? '—' : (provisional ? '~' : '') + mmss(Math.round(eta));
        row('tw-arr-' + ac.id, time.padEnd(7) + ac.callsign.padEnd(9) + label, () => scope.onSelect(ac.id), 'flight');
      }
      if (next?.ac.local && next.eta !== undefined && !next.label.includes('T&G') && !landing)
        row('tw-vac', 'After touchdown · clear in ' + times(vacation(w, next.ac)));
      if (!closed && w.controllers?.position.split('/').includes('TWR')) {
        for (const kind of ['spacing','release'] as const) {
          const k = kind + id;
          const t = w.tower.tickets.get(k);
          if (t) {
            const name = t.flight ? 'DEP ' + w.get(t.flight)?.callsign : 'APP 18 NM';
            row('tw-ticket-' + k, name + ' · ' + t.state + ' ' + Math.ceil((t.state === 'requested' ? t.reply : t.expires) - w.time) + 's · ×',
              () => w.tower.cancel(k), t.state === 'approved' ? 'on' : '').title = 'Cancel ' + kind;
          } else if (kind === 'spacing' || (dep && w.tower.eligible(dep))) {
            row('tw-ask-' + k, kind === 'spacing' ? 'APP +spacing' : 'DEP release', () => w.tower.request(kind, id, kind === 'release' ? dep : undefined));
          }
        }
      }
    }
    for (const el of Array.from(root.children)) if (!used.has(el.id)) el.remove();
  }
}
