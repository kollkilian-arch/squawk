import { review } from '../../game/clearance';
import type { Arrival, Projection, RadarForecast } from '../../game/radar-tools';
import { mmss } from '../../sim/predict';
import type { World } from '../../sim/world';
import type { RadarScope, ScopeOptions } from './scope';

const presets = {
  Arrival: { vectorMinutes: 2, historyDots: 6, compact: false, showSids: false, showStars: true, showMva: true, showAirspace: true, showRings: true },
  Departure: { vectorMinutes: 1, historyDots: 4, compact: false, showSids: true, showStars: false, showMva: false, showAirspace: true, showRings: true },
  Final: { vectorMinutes: 1, historyDots: 2, compact: true, showSids: false, showStars: false, showMva: false, showAirspace: false, showRings: true },
} satisfies Record<string, ScopeOptions>;
type Preset = keyof typeof presets;
type Panel = 'Arrivals' | 'Probe' | 'Display';

function saved(name: Preset): ScopeOptions {
  const options: ScopeOptions = { ...presets[name] };
  try {
    const data = JSON.parse(localStorage.getItem('squawk.display.' + name) ?? 'null');
    if (!data) return options;
    for (const k of Object.keys(options) as (keyof ScopeOptions)[]) {
      if (k === 'vectorMinutes' || k === 'historyDots') {
        if (Number.isInteger(data[k]) && data[k] >= 0 && data[k] <= (k === 'vectorMinutes' ? 3 : 6)) options[k] = data[k];
      } else if (typeof data[k] === 'boolean') options[k] = data[k];
    }
  } catch { /* Storage may be disabled. Keep the factory preset. */ }
  return options;
}

/** One dock per interactive scope. Only the sampled traffic and selection are shared. */
export class RadarTools {
  private root: HTMLElement;
  private panel: HTMLElement;
  private bar: HTMLElement;
  private active?: Panel;
  private last?: RadarForecast;
  private key = '';
  private lastGuidance?: RadarScope['guidance'];
  private horizon = 120;
  private preset: Preset = 'Arrival';

  constructor(private scope: RadarScope, private world: World, private input: HTMLInputElement,
    private sync: () => void, popup = false) {
    const parent = scope.canvas.parentElement!;
    this.root = this.el(parent, 'div', 'radar-tools');
    this.panel = this.el(this.root, 'div', 'rt-panel');
    this.panel.hidden = true;
    this.bar = this.el(this.root, 'div', 'rt-bar');
    for (const name of ['Arrivals','Probe','Display'] as const) {
      const button = this.button(this.bar, name, () => {
        this.active = this.active === name ? undefined : name;
        this.panel.hidden = !this.active;
        for (const b of this.bar.querySelectorAll('button')) {
          const on = b === button && !!this.active;
          b.classList.toggle('on', on);
          b.setAttribute('aria-expanded', String(on));
        }
        this.scope.probe = undefined;
        this.last = undefined;
        if (this.active === 'Display') this.display();
        this.update();
      });
      button.setAttribute('aria-expanded', 'false');
    }
    if (popup && world.local?.linked) {
      const button = this.button(parent, '', () => {
        const modes = ['radar','tower','surface'] as const;
        scope.setMode(modes[(modes.indexOf(scope.view) + 1) % modes.length]);
        label();
        this.update();
      });
      button.className = 'rt-mode';
      const label = () => { button.textContent = 'View  ' + scope.view.toUpperCase() + ' ↻'; };
      label();
    }
    this.update();
  }

  private el<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, cls = '', text = '') {
    const node = parent.ownerDocument.createElement(tag);
    node.className = cls;
    node.textContent = text;
    parent.append(node);
    return node;
  }

  private button(parent: HTMLElement, label: string, click: () => void) {
    const button = this.el(parent, 'button', '', label);
    button.onclick = click;
    return button;
  }

  update() {
    const { scope } = this;
    const hidden = scope.view !== 'radar';
    if (this.root.hidden !== hidden) this.root.hidden = hidden;
    const picture = scope.forecast;
    if (hidden || !picture || !this.active || this.active === 'Display') return;
    const key = this.active === 'Probe' ? [scope.selectedId, this.horizon, this.input.value].join('|') : scope.selectedId ?? '';
    if (this.last === picture && this.key === key && this.lastGuidance === scope.guidance) return;
    this.lastGuidance = scope.guidance;
    this.last = picture;
    this.key = key;
    const scroll = this.panel.scrollTop;
    this.panel.replaceChildren();
    if (this.active === 'Arrivals') this.arrivals(picture);
    else this.probe(picture);
    this.panel.scrollTop = scroll;
  }

  private arrivals(picture: RadarForecast) {
    const rows = picture.arrivals();
    for (const runway of picture.runways) {
      const flights = rows.filter(r => r.runway === runway);
      const header = this.el(this.panel, 'div', 'rt-grid rt-heading');
      for (const text of ['RWY ' + runway, 'ETA', 'GAP', 'NM / MIN']) this.el(header, 'span', '', text);
      if (!flights.length) this.el(this.panel, 'div', 'rt-help', 'No inbound traffic');
      for (const row of flights) {
        const button = this.button(this.panel, '', () => this.scope.locate(row.id));
        button.className = 'rt-grid' + (this.scope.selectedId === row.id ? ' on' : '');
        button.title = 'Locate ' + row.callsign + '  RECAT ' + row.recat;
        this.el(button, 'strong', '', row.callsign);
        this.el(button, 'span', '', (row.provisional ? '~' : '') + mmss(row.eta));
        this.el(button, 'span', '', row.gap === undefined ? '—' : mmss(row.gap));
        const short = row.spacing !== undefined && row.required !== undefined && row.spacing < row.required;
        this.el(button, 'span', short ? 'rt-warn' : '', row.required ? (row.spacing?.toFixed(1) ?? '—') + ' / ' + row.required : '—');
      }
    }
    this.el(this.panel, 'div', 'rt-help', 'ETA to threshold. A tilde marks a direct estimate. NM at leader crossing / wake minimum. Select to locate.');
  }

  private probe(picture: RadarForecast) {
    this.scope.probe = undefined;
    const id = this.scope.selectedId;
    const ac = id && picture.flights.get(id);
    const top = this.el(this.panel, 'div', 'rt-heading rt-line');
    this.el(top, 'strong', '', ac ? ac.callsign : 'Conflict probe');
    for (const minutes of [2, 3, 5]) {
      const b = this.button(top, minutes + ' min', () => { this.horizon = minutes * 60; this.update(); });
      b.classList.toggle('on', this.horizon === minutes * 60);
    }
    if (!ac || ac.vfr) {
      this.el(this.panel, 'div', 'rt-help', 'Select an IFR target. Shift-drag between two aircraft to measure closest approach.');
      return;
    }
    const builder = this.scope.guidance;
    let commands = builder.draft?.id === ac.id ? builder.draft.commands : undefined;
    let source = 'Builder';
    let hint = 'Draft a turn, speed or level in BUILD or the text bar. No transmission required.';
    if (!commands && this.input.value.trim()) {
      const tokens = this.input.value.trim().toUpperCase().replace(/,/g, ' ').split(/\s+/);
      if (tokens[0] === ac.callsign) tokens.shift();
      const result = review(this.world, ac, { radar: tokens });
      source = 'Text bar';
      if ('error' in result) hint = result.error;
      else commands = result.commands;
    }
    const reuse = this.horizon === 120 && commands === builder.draft?.commands && builder.draft?.id === ac.id ? builder.comparison : undefined;
    const current = reuse?.current ?? picture.project(ac.id, [], this.horizon);
    const proposed = commands && (reuse?.proposed ?? picture.project(ac.id, commands, this.horizon));
    this.scope.probe = { current, proposed };
    const arriving = ac.kind === 'arr' && (ac.approach || commands?.some(c => c.k === 'ils'));
    const timing = (arrivals: Arrival[]) => arrivals.find(row => row.id === ac.id && !row.provisional);
    this.projection('Current', current, arriving ? timing(picture.arrivals()) : undefined);
    if (proposed && commands) this.projection('Draft  ' + source, proposed,
      arriving ? timing(picture.arrivals({ id: ac.id, commands })) : undefined);
    this.el(this.panel, 'div', 'rt-help', proposed ? 'Amber marks predicted IFR conflicts. Times from the last sweep. Check wake and terrain separately.' : hint);
  }

  private projection(label: string, projection: Projection, arrival?: Arrival) {
    const box = this.el(this.panel, 'div', 'rt-result');
    this.el(box, 'strong', label === 'Current' ? 'rt-current' : 'rt-draft', label);
    if (arrival) this.el(box, 'div', '', 'RWY ' + arrival.runway + '  ETA ' + mmss(arrival.eta) +
      (arrival.gap === undefined ? '  first' : '  gap ' + mmss(arrival.gap)));
    if (!projection.conflicts.length) this.el(box, 'div', '', 'No IFR conflict projected');
    for (const hit of projection.conflicts) {
      this.el(box, 'div', 'rt-warn', hit.callsign + '  +' + mmss(hit.start) + ' – +' + mmss(hit.end) +
        (hit.end === this.horizon ? ' …' : ''));
    }
  }

  private display(message = '') {
    const p = this.panel;
    p.replaceChildren();
    const row = this.el(p, 'div', 'rt-line');
    for (const name of Object.keys(presets) as Preset[]) {
      const b = this.button(row, name, () => {
        this.preset = name;
        this.scope.applyOptions(saved(name));
        this.sync();
        this.display('Loaded ' + name);
      });
      b.classList.toggle('on', name === this.preset);
    }
    const opts = this.scope.opts;
    for (const [field, label, values] of [
      ['compact', 'Labels', ['Full', 'Compact']],
      ['historyDots', 'History', ['Off','1','2','3','4','5','6']],
      ['vectorMinutes', 'Vector', ['Off','1 min','2 min','3 min']],
    ] as const) {
      const line = this.el(p, 'label', 'rt-line', label);
      const select = this.el(line, 'select');
      for (const value of values) this.el(select, 'option', '', value);
      select.selectedIndex = Number(opts[field]);
      select.onchange = () => {
        if (field === 'compact') this.scope.setOption(field, !!select.selectedIndex);
        else this.scope.setOption(field, select.selectedIndex);
        this.sync();
        this.display();
      };
    }
    const layers = this.el(p, 'div', 'rt-line');
    for (const [field, title] of [['showSids','SID'],['showStars','STAR'],['showAirspace','Air'],['showMva','MVA'],['showRings','Rings']] as const) {
      const b = this.button(layers, title, () => {
        this.scope.setOption(field, !opts[field]);
        this.sync();
        this.display();
      });
      b.classList.toggle('on', opts[field]);
    }
    const footer = this.el(p, 'div', 'rt-line');
    this.button(footer, 'Save ' + this.preset, () => {
      try {
        localStorage.setItem('squawk.display.' + this.preset, JSON.stringify(opts));
        this.display('Saved on this device');
      } catch { this.display('Storage unavailable'); }
    });
    this.el(footer, 'small', '', message || 'This scope only');
  }

  syncOptions() {
    if (this.active === 'Display') this.display();
  }
}
