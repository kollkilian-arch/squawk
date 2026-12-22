import { intention, vfrLeg } from '../../sim/vfr';
import { displayUnit, groundWait, nextStation } from '../../sim/aerodrome';
import { procLabel } from '../../sim/airspace';
import type { Aircraft } from '../../sim/types';
import type { World } from '../../sim/world';

type Section = 'pending' | 'controlled' | 'transferred';

interface StripRec {
  id: string;
  section: Section;
  kind: 'arr' | 'dep';
  outcome: '' | 'PARK' | 'LDG' | 'XFR' | 'LEFT';
  finishedAt: number | null;
  alert: string;
  html: string;
}

const KEEP_FINISHED_S = 180;

/** Electronic flight strip bay: Pending → Controlled (reorderable sequence) → Transferred. */
export class StripBay {
  private strips = new Map<string, StripRec>();
  private order: string[] = []; // sequence of controlled strips, controller-defined
  private dragging: string | null = null;
  private pressed = false;
  selectedId: string | null = null;
  onSelect: (id: string) => void = () => {};
  /** Right-click on a strip: quick actions, like a click on the radar label. */
  onContext: (id: string, e: MouseEvent) => void = () => {};

  constructor(
    private root: HTMLElement,
    private world: World,
  ) {
    root.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('.strip');
      if (el?.dataset.id && this.world.get(el.dataset.id)) this.onSelect(el.dataset.id);
    });
    root.addEventListener('contextmenu', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('.strip');
      if (!el?.dataset.id || !this.world.get(el.dataset.id)) return;
      e.preventDefault();
      this.onSelect(el.dataset.id);
      this.onContext(el.dataset.id, e);
    });
    // Not :active, which Chrome leaves set after a drag. A drag ends the press with pointercancel.
    root.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !(e.target as HTMLElement).closest('.strip')) return;
      this.pressed = true;
      const release = () => (this.pressed = false);
      for (const end of ['pointerup', 'pointercancel']) root.ownerDocument.addEventListener(end, release, { once: true });
    });
    root.addEventListener('dragstart', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('.strip');
      if (!el?.dataset.id) return;
      this.dragging = el.dataset.id;
      e.dataTransfer?.setData('text/plain', el.dataset.id);
      el.classList.add('dragging');
    });
    root.addEventListener('dragover', (e) => {
      if (!this.dragging) return;
      const el = (e.target as HTMLElement).closest<HTMLElement>('.strip');
      if (el && el.dataset.section === 'controlled') e.preventDefault();
    });
    root.addEventListener('drop', (e) => {
      e.preventDefault();
      const el = (e.target as HTMLElement).closest<HTMLElement>('.strip');
      const from = this.dragging;
      if (!from || !el?.dataset.id || el.dataset.id === from) return;
      const r = el.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      this.order = this.order.filter((id) => id !== from);
      const idx = this.order.indexOf(el.dataset.id);
      this.order.splice(after ? idx + 1 : idx, 0, from);
    });
    root.addEventListener('dragend', () => {
      this.dragging = null;
      this.render();
    });
  }

  update() {
    const w = this.world;
    const live = new Set<string>();
    for (const ac of w.aircraft) {
      if (!w.local?.linked && ac.local && ac.control === 'incoming' && !ac.onFrequency && !ac.local.preparation) continue;
      if (!w.staffed(ac)) {
        const old = this.strips.get(ac.id);
        if (old && old.finishedAt === null) {
          old.section = 'transferred';
          old.outcome = 'XFR';
          old.finishedAt = w.time;
          old.html = this.stripHtml(ac);
          this.order = this.order.filter((id) => id !== ac.id);
        }
        continue;
      }
      live.add(ac.id);
      const section: Section = ac.control === 'incoming' ? 'pending' : ac.control === 'assumed' ? 'controlled' : 'transferred';
      if (section === 'controlled' && !this.order.includes(ac.id)) this.order.push(ac.id);
      if (section !== 'controlled') this.order = this.order.filter((id) => id !== ac.id);
      const alert = ac.emergency || ac.alerts.los || ac.alerts.stca || ac.alerts.wake ? 'alert' : ac.alerts.msaw ? 'warn' : '';
      this.strips.set(ac.id, { id: ac.id, kind: ac.kind, section, outcome: '', finishedAt: null, alert, html: this.stripHtml(ac) });
    }
    for (const s of this.strips.values()) {
      if (live.has(s.id)) continue;
      if (s.finishedAt === null) {
        s.finishedAt = w.time;
        s.outcome =
          s.section !== 'transferred'
            ? 'LEFT'
            : s.kind === 'dep'
              ? 'XFR'
              : w.local && w.local.station !== 'TWR'
                ? 'PARK'
                : w.local
                  ? 'XFR'
                  : 'LDG';
        s.section = 'transferred';
        s.alert = '';
        this.order = this.order.filter((id) => id !== s.id);
      } else if (w.time - s.finishedAt > KEEP_FINISHED_S) {
        this.strips.delete(s.id);
      }
    }
    // Replacing a strip between mouse down and up would lose the click.
    if (!this.dragging && !this.pressed) this.render();
  }

  /**
   * Strip layout (4 columns, 2 rows):
   *   callsign      | origin or destination | cleared level | runway
   *   type/wake cat | procedure             | clearances    | squawk
   * plus, on flights you work, a note of the next station and its frequency.
   */
  private stripHtml(ac: Aircraft): string {
    const cfl =
      ac.clearedIsFL && ac.clearedFL !== null ? `FL${String(ac.clearedFL).padStart(3, '0')}` : `A${Math.round(ac.clearedAlt / 100)}`;
    const clr: string[] = [];
    if (ac.assignedHeadingMag !== null) clr.push(`H${String(ac.assignedHeadingMag).padStart(3, '0')}`);
    if (ac.lateral.kind === 'direct') clr.push(`DCT ${ac.lateral.fix}`);
    if (ac.lateral.kind === 'hold') clr.push(`HOLD ${ac.lateral.fix}`);
    if (ac.assignedSpeed !== null) clr.push(`S${ac.assignedSpeed}`);
    const dep = ac.kind === 'dep';
    const rwy = dep
      ? `<span class="tag">DEP</span>${ac.expectedRunway}`
      : ac.approach && !ac.vfr
        ? `<span class="tag">ILS</span>${ac.approach.runway}`
        : `<span class="exp">${ac.expectedRunway}</span>`;
    const place = dep ? `<span class="tag">TO</span>${ac.dest}` : `<span class="tag">FROM</span>${ac.origin}`;
    if (dep && ac.rfl !== null) clr.unshift(`<span class="tag">RFL</span>${ac.rfl}`);
    const proc =
      ac.vfr && ac.local?.owner === 'TWR' ? intention(ac) :
      ac.local && ac.local.owner !== 'DEL' && ac.local.phase !== 'REQUEST'
        ? [ac.local.entry, ac.local.intersection].filter(Boolean).join(' / ')
        : procLabel(this.world.airspace, ac);
    if (ac.local)
      clr.splice(
        0,
        clr.length,
        groundWait(ac.local, this.world.time) ?? (ac.local.pending ? ac.local.pending + '…' : ac.local.nextContact ? ac.local.phase + '→' + ac.local.nextContact : ac.vfr ? vfrLeg(ac) : ac.local.phase),
      );
    const unit = displayUnit(ac);
    const owner = this.world.local?.linked
      ? `<div class="s-unit">${unit}${!ac.onFrequency && ac.control === 'incoming' ? ' …' : ''}</div>`
      : '';
    const note = ac.emergency ? ac.emergency.severity + ' · ' + ac.emergency.reason :
      ac.local?.offer ? 'REQ INT ' + ac.local.offer.name : ac.local?.rejected ? 'REJECTED TAKEOFF' :
      ac.local?.behind ? 'WAIT FOR ' + ac.local.behind.callsign :
      ac.crew?.request ? 'REQ ' + ac.crew.request : ac.local?.continued && ac.local.phase === 'FINAL' ? 'NO LANDING CLEARANCE' : '';
    return `${owner}
      <div class="s-cs">${ac.callsign}</div>
      <div class="s-place">${place}</div>
      <div class="s-cfl">${ac.local?.stand || (ac.local && !dep ? Math.round(ac.gs) + 'KT' : cfl)}</div>
      <div class="s-rwy">${rwy}</div>
      <div class="s-type">${ac.type.icao}/${ac.type.wtc} <span class="recat">${ac.type.recat}</span></div>
      <div class="s-proc">${proc}</div>
      <div class="s-clr">${clr.join(' ')}</div>
      <div class="s-sq">${ac.squawk}</div>${this.nextNote(ac)}
      ${note ? `<div class="s-request">${note}</div>` : ''}`;
  }

  private nextNote(ac: Aircraft) {
    const w = this.world;
    if (!w.staffed(ac)) return '';
    const next = nextStation(ac, w);
    return next
      ? `<div class="s-next" title="${next.station.callsign} ${next.station.freq}"><span class="tag">NEXT</span>${next.unit} ${next.station.freq}</div>`
      : '';
  }

  private render() {
    const by = (sec: Section) => [...this.strips.values()].filter((s) => s.section === sec);
    const controlled = this.order.map((id) => this.strips.get(id)).filter((s): s is StripRec => !!s);
    const transferred = by('transferred').reverse();
    const sec = (title: string, hint: string, list: StripRec[], section: Section) => `
      <div class="bay-section"><div class="bay-title"><span class="name">${title}</span><span class="count">${list.length}</span>${hint ? `<span class="hint">${hint}</span>` : ''}</div>
      ${list
        .map((s) => {
          const cls = ['strip', s.kind, section, s.id === this.selectedId ? 'selected' : '', s.alert, s.outcome ? 'done' : ''].join(' ');
          return `<div class="${cls}" data-id="${s.id}" data-section="${section}" draggable="${section === 'controlled'}">${s.html}${s.outcome ? `<div class="s-stamp">${s.outcome}</div>` : ''}</div>`;
        })
        .join('')}</div>`;
    const { traffic, time, vfr } = this.world;
    const plan = traffic.schedule;
    const forecast = plan
      ? `<div class="bay-title" title="Scheduled entries across the airport, before spacing and capacity checks"><span class="name">Next 15 min</span>
          <span class="count">ARR ${plan.arrivals.forecast(time, traffic.meanInterval)}</span>
          <span class="count">DEP ${plan.departures.forecast(time, traffic.depInterval)}</span>
          ${vfr?.schedule ? `<span class="count">VFR ${vfr.schedule.forecast(time, vfr.interval)}</span>` : ''}</div>`
      : '';
    this.root.innerHTML = forecast +
      sec('Pending', 'calling or about to call', by('pending'), 'pending') +
      sec('Controlled', 'drag to set the sequence', controlled, 'controlled') +
      sec('Transferred', '', transferred, 'transferred');
  }

  setSelected(id: string | null) {
    this.selectedId = id;
    if (!this.dragging) this.render();
  }
}
