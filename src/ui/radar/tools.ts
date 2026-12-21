import { profile, drawProfile } from '../../game/profile';
import { angleDiff, bearing, dist } from '../../sim/geo';
import { trueToMag } from '../../sim/airspace';
import { energy } from '../../sim/aircraft';
import { parallelDeviation } from '../../sim/parallel';
import { wakeMinimum } from '../../sim/separation';
import { review } from '../../game/clearance';
import type { Arrival, Projection, RadarForecast } from '../../game/radar-tools';
import { mmss } from '../../sim/predict';
import type { World } from '../../sim/world';
import type { RadarScope, ScopeOptions } from './scope';

const presets = {
  Holding: { vectorMinutes: 1, historyDots: 6, compact: true, showSids: false, showStars: true, showMva: true, showAirspace: true, showRings: false },
  Combined: { vectorMinutes: 2, historyDots: 4, compact: true, showSids: true, showStars: true, showMva: true, showAirspace: true, showRings: true },
  Arrival: { vectorMinutes: 2, historyDots: 6, compact: false, showSids: false, showStars: true, showMva: true, showAirspace: true, showRings: true },
  Departure: { vectorMinutes: 1, historyDots: 4, compact: false, showSids: true, showStars: false, showMva: false, showAirspace: true, showRings: true },
  Final: { vectorMinutes: 1, historyDots: 2, compact: true, showSids: false, showStars: false, showMva: false, showAirspace: false, showRings: true },
} satisfies Record<string, ScopeOptions>;
type Preset = keyof typeof presets;
export type Panel = 'DMAN' | 'Holds' | 'Coord' | 'Arrivals' | 'Probe' | 'Display';

function saved(name: Preset): ScopeOptions {
  const options: ScopeOptions = { showHolds:true, showTrends:false, showWake:name==='Final', showNtz:name==='Final', marks:name==='Final'?3:0, ...presets[name] };
  try {
    const data = JSON.parse(localStorage.getItem('squawk.display.' + name) ?? 'null');
    if (!data) return options;
    for (const k of Object.keys(options) as (keyof ScopeOptions)[]) {
      if (k==='marks') {
        if ([0,1,2,3,4,5].includes(data[k])) options.marks=data[k];
      } else if (k === 'vectorMinutes' || k === 'historyDots') {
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
  private lastRevision=-1;
  private key = '';
  private lastGuidance?: RadarScope['guidance'];
  private horizon = 120;
  private preset: Preset = 'Arrival';

  constructor(private scope: RadarScope, private world: World, private input: HTMLInputElement,
    private sync: () => void, popup = false,
    private popPanel?: (panel: Panel) => void, initialPanel?: Panel) {
    const parent = scope.canvas.parentElement!;
    this.root = this.el(parent, 'div', 'radar-tools');
    this.panel = this.el(this.root, 'div', 'rt-panel');
    this.panel.hidden = true;
    this.bar = this.el(this.root, 'div', 'rt-bar');
    for (const name of ['Arrivals','DMAN','Probe','Holds','Coord','Display'] as const) {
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
      button.dataset.panel = name;
    }
    let dragging = '';
    scope.canvas.addEventListener('pointerdown', e => {
      if (!e.altKey || e.shiftKey || e.button || scope.view !== 'radar' || !scope.selectedId ||
        !scope.forecast?.flights.has(scope.selectedId)) return;
      e.stopImmediatePropagation();
      dragging = scope.selectedId;
      scope.canvas.setPointerCapture(e.pointerId);
      if (this.active !== 'Probe') this.bar.querySelectorAll('button')[2].click();
    }, true);
    scope.canvas.addEventListener('pointermove', e => {
      const a = dragging && scope.forecast?.flights.get(dragging);
      if (!a || dragging !== scope.selectedId) return;
      const rect = scope.canvas.getBoundingClientRect();
      const h = bearing(a.pos, scope.toWorld({ x:e.clientX-rect.left, y:e.clientY-rect.top }));
      const heading = Math.round(trueToMag(world.airspace,h)) || 360;
      this.input.value = (angleDiff(a.hdg,h) < 0 ? 'L' : 'R') + String(heading).padStart(3,'0');
      this.update();
    });
    scope.canvas.addEventListener('lostpointercapture', () => { dragging = ''; });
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
    if (initialPanel) this.bar.querySelector<HTMLButtonElement>('[data-panel="' + initialPanel + '"]')!.click();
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
    if (this.lastRevision!==this.world.flow.revision) {
      this.lastRevision=this.world.flow.revision;
      const count = [...this.world.flow.requests.values()].filter(q => q.state === 'pending').length;
      const coord = this.bar.querySelectorAll('button')[4];
      const label = count ? 'Coord ' + count : 'Coord';
      if (coord.textContent !== label) {
        coord.textContent = label;
        coord.classList.toggle('rt-warn', !!count);
      }
    }
    const hidden = scope.view !== 'radar';
    if (this.root.hidden !== hidden) this.root.hidden = hidden;
    const picture = scope.forecast;
    if (hidden || !picture || !this.active || this.active === 'Display') return;
    const key = this.world.flow.revision + '/' + this.world.tower.revision + '/' + (this.active === 'Probe' ? [scope.selectedId, this.horizon, this.input.value].join('|') : scope.selectedId ?? '');
    if (this.last === picture && this.key === key && this.lastGuidance === scope.guidance) return;
    this.lastGuidance = scope.guidance;
    this.last = picture;
    this.key = key;
    const scroll = this.panel.scrollTop;
    this.panel.replaceChildren();
    if (this.popPanel) {
      const row = this.el(this.panel, 'div', 'rt-line');
      this.button(row, 'Pop out ' + this.active, () => this.popPanel!(this.active!));
    }
    this.scope.probe = undefined;
    if (this.active === 'Arrivals') this.arrivals(picture);
    else if (this.active === 'DMAN') this.departures(picture);
    else if (this.active === 'Coord') this.coord(picture);
    else if (this.active === 'Holds') this.holds(picture);
    else this.probe(picture);
    this.panel.scrollTop = scroll;
  }

  private sortable(node: HTMLElement, id: string, ids: string[]) {
    node.draggable = true;
    node.ondragstart = e => e.dataTransfer?.setData('text/plain',id);
    node.ondragover = e => e.preventDefault();
    node.ondrop = e => {
      e.preventDefault();
      this.world.flow.move(ids,e.dataTransfer?.getData('text/plain') ?? '',id);
      this.update();
    };
  }

  private arrivals(picture: RadarForecast) {
    const w = this.world, flow = w.flow;
    const rows = picture.arrivals();
    this.el(this.panel,'div','rt-help','AMAN · drag above another flight to plan. # is predicted order. ETA / GAP / NM vs minimum stay with actual runway.');
    for (const runway of picture.runways) {
      const actual = rows.filter(r => r.runway === runway);
      const flights = rows.filter(r => (flow.plans.get(r.id)?.runway ?? r.runway) === runway)
        .sort((a,b) => flow.rank(a.id) - flow.rank(b.id));
      const gap = w.tower.tickets.get('spacing'+runway)?.state === 'approved' || flow.active('gap',runway);
      const header = this.el(this.panel,'div','rt-grid rt-heading');
      for (const label of ['RWY '+runway+(gap?' · 18 NM':''),'ETA','GAP','NM / MIN']) this.el(header,'span','',label);
      if (!flights.length) this.el(this.panel,'div','rt-help','No inbound traffic');
      flights.forEach((row,n) => {
        const a = picture.flights.get(row.id)!;
        const plan = flow.plan(a.id);
        const lead = flights[n-1];
        const min = lead ? wakeMinimum(lead.recat,row.recat) : 3;
        const baseTarget = Math.max(min,plan.target ?? min+1);
        const target = Math.max(baseTarget,gap || plan.slot ? 18 : 0);
        const b = this.button(this.panel,'',() => this.scope.locate(a.id));
        this.sortable(b,a.id,flights.map(f=>f.id));
        b.className = 'rt-grid'+(this.scope.selectedId === a.id?' on':'');
        const index = actual.indexOf(row);
        this.el(b,'strong', index !== n ? 'rt-warn':'', (index < 0 ? row.runway : '#'+(index+1))+' '+a.callsign);
        this.el(b,'span','',(row.provisional?'~':'')+mmss(row.eta));
        this.el(b,'span','',row.gap === undefined?'—':mmss(row.gap));
        const short = row.spacing !== undefined && row.spacing < (index===n ? target : row.required ?? 3);
        this.el(b,'span',short?'rt-warn':'',row.required ? (row.spacing?.toFixed(1)??'—')+' / '+row.required:'—');
        const line = this.el(this.panel,'div','rt-line');
        const deviation = parallelDeviation(a, w.airspace);
        const status = picture.ntzThreats.has(a.id) ? 'NTZ TRAFFIC' : deviation === 'NTZ' ? 'NTZ' : deviation ? 'PARALLEL DEV' : a.approach?.locCaptured ? energy(a,w.airspace.runways.get(runway)!).status : '';
        this.el(line,'small',a.emergency || status && status !== 'ON PROFILE'?'rt-warn':'',
          (a.emergency?'PRI ':'')+a.type.icao+' '+row.recat+(status==='ON PROFILE'?'':' '+status));
        if (lead) {
          this.button(line,'−',()=>{plan.target=Math.max(min,baseTarget-1);flow.revision++;});
          this.el(line,'span','',target+' NM');
          this.button(line,'+',()=>{plan.target=Math.min(25,baseTarget+1);flow.revision++;});
          this.button(line,plan.slot?'Free':'DEP gap',()=>{plan.slot=!plan.slot;flow.revision++;});
        }
        for (const r of picture.runways) if (r!==runway)
          this.button(line,'→'+r,()=>{plan.runway=r;flow.revision++;});
        if (short && w.ops?.realism !== 'expert' && index === n && this.scope.selectedId === a.id) {
          const speed = Math.max(170, a.approach?.locEstablished ? a.type.app + 10 :
            a.alt > 10000 ? a.type.minHigh : a.type.minLow);
          const trial = a.ias > speed + 5 && picture.arrivals({ id: a.id, commands: [{ k: 'speed', kt: speed }] })
            .find(candidate => candidate.id === a.id);
          const improvement = trial && trial.spacing !== undefined && trial.spacing >= row.spacing! + .2;
          const hint = improvement
            ? 'Try ' + speed + ' kt in Probe · estimated gap ' + trial.spacing!.toFixed(1) + ' NM'
            : 'Below target · consider additional track miles';
          this.el(this.panel, 'div', 'rt-help', hint);
        }
      });
    }
  }

  private departures(p: RadarForecast) {
    const w = this.world, flow = w.flow;
    const dep = w.controllers?.position.includes('DEP') || w.local?.linked && !w.controllers;
    if (p.pairedMissed) this.el(this.panel, 'div', 'rt-warn', 'Parallel missed approaches · departures held on both runways');
    this.el(this.panel,'div','rt-help','DMAN · drag to plan. Times from sweep. Approvals give priority subject to AI safety checks. Restrictions expire automatically.');
    for (const r of w.departureRunways) {
      const header = this.el(this.panel,'div','rt-line rt-heading','RWY '+r+(w.tower.closed(r)?' CLOSED':''));
      if (dep) {
        this.button(header,'Stop 2m',()=>flow.request('suspend',r,'DEP','TWR',120));
        for (const s of [120,180]) this.button(header,s+'s gap',()=>flow.request('spacing',r,'DEP','TWR',300,String(s)));
      }
      const list = p.departures.filter(d=>d.ac.expectedRunway===r).sort((a,b)=>
        flow.rank(a.ac.id)-flow.rank(b.ac.id) || a.ready+a.taxi+a.entry-b.ready-b.taxi-b.entry);
      let time = 0;
      list.forEach(({ac:a, ready, taxi, entry, roll},n)=>{
        const lead = list[n-1]?.ac;
        const shared = lead && a.sid && lead.sid === a.sid;
        const wake = lead ? Math.max(90, wakeMinimum(lead.type.recat,a.type.recat)*24) : 0;
        const block = flow.block(a);
        const release = flow.active('release',a.id);
        time = Math.max(time + (lead?Math.max(wake,Number(flow.active('spacing',r)?.value??0)):0),
          ready+taxi+entry+roll, (block?.expires ?? 0)-p.time, w.tower.closed(r)-p.time);
        const arrivals = [];
        for (const b of p.arrivals()) if (b.runway===r && b.eta>time-60 && b.eta<time+150) {
          arrivals.push(b.callsign);
          time=b.eta+60;
        }
        const arrival=arrivals.join(' / ');
        const box = this.el(this.panel,'div','rt-result');
        this.sortable(box,a.id,list.map(d=>d.ac.id));
        this.el(box,'strong',shared || arrival || block?'rt-warn':'',a.callsign+' '+(a.sid??'VFR')+' · '+a.local!.phase+' ~'+mmss(time));
        this.el(box,'div','rt-help','Ready '+mmss(ready)+' · taxi '+mmss(taxi)+' · entry '+entry+'s · roll '+roll+'s · wake '+wake+'s'+
          (shared?' · SAME SID':'')+(arrival?' · '+arrival:'')+' · '+(a.local!.pending??(a.local!.takeoff??(a.local!.phase==='REQUEST'?'IFR pending':'cleared'))));
        const hold = flow.active('initial',a.id);
        if (hold) this.el(box,'div','rt-warn','Keep initial FL'+w.airspace.sidInitialFL+' · '+mmss(hold.expires-p.time));
        if (block || release) this.el(box,'div','rt-warn',(block??release)!.action+' '+mmss((block??release)!.expires-p.time));
        if (dep && !a.local!.takeoff && !a.vfr) {
          const line = this.el(box,'div','rt-line');
          for (const [label,action,seconds] of [['Release 90s','release',90],['Wait 60s','delay',60],['Refuse · traffic','traffic',120],['Keep initial 5m','initial',300]] as const)
            this.button(line,label,()=>flow.request(action,a.id,'DEP','TWR',seconds));
          if (a.sid) this.button(line,'Stop SID 2m',()=>flow.request('suspend',a.sid!,'DEP','TWR',120));
        } else if (w.tower.eligible(a) && w.controllers?.position.includes('TWR'))
          this.button(box,'Request release',()=>w.tower.request('release',r,w.get(a.id)));
      });
      if (!list.length) this.el(this.panel,'div','rt-help','No ground departures');
    }
  }

  private holds(p: RadarForecast) {
    this.el(this.panel,'div','rt-help','Stack · altitude / elapsed / endurance. Select a row then use a heading or direct to release. EAT is advisory.');
    const list = [...p.flights.values()].filter(a=>a.lateral.kind==='hold').sort((a,b)=>a.alt-b.alt);
    const selected = list.find(a=>a.id===this.scope.selectedId);
    if (selected) this.scope.probe={current:p.project(selected.id,[],300,false)};
    const seen = new Map<string,number>();
    for (const a of list) {
      const l = a.lateral;
      if (l.kind!=='hold') continue;
      const prev = seen.get(l.fix);
      const b = this.button(this.panel,l.fix+' '+a.callsign+' '+Math.round(a.alt)+' ft '+(prev===undefined?'NEXT':''),()=>this.scope.locate(a.id));
      b.className = 'rt-line';
      this.el(this.panel,'div',prev!==undefined && a.alt-prev<975?'rt-warn':'rt-help',
        l.phase+' '+(l.entry??'')+' '+mmss(a.holdTime??0)+' · fuel '+mmss(Math.max(0,3600-(a.holdTime??0)))+' · EAT '+(a.eat??'—'));
      seen.set(l.fix,a.alt);
    }
    for (const [fix,h] of this.world.airspace.holds)
      this.el(this.panel,'div','rt-result',fix+' · '+h.inbound+'° '+h.turn+' · min '+h.minAlt+' ft'+(h.maxIas?' · max '+h.maxIas+' kt':''));
  }

  private coord(p: RadarForecast) {
    const w = this.world, flow = w.flow;
    const a = p.flights.get(this.scope.selectedId??'');
    if (p.pairedMissed) this.el(this.panel, 'div', 'rt-warn', 'Tower → APP / DEP · simultaneous missed approaches');
    this.el(this.panel,'div','rt-heading','COORDINATION · select traffic for options');
    for (const r of p.runways) {
      const line = this.el(this.panel,'div','rt-line','RWY '+r);
      if (w.controllers?.position.includes('TWR')) this.button(line,'Request 18 NM',()=>w.tower.request('spacing',r));
      else if (w.controllers?.position.includes('APP')) this.button(line,'Offer 18 NM',()=>flow.request('gap',r,'APP','TWR',300,'18 NM',true));
    }
    if (a && w.staffed(a) && !a.local) {
      const line = this.el(this.panel,'div','rt-line',a.callsign);
      const dep = a.kind==='dep';
      const from = dep?'DEP':'APP', to = dep?'APP':'DEP';
      this.button(line,dep?'Early climb':'Early descent',()=>flow.request(dep?'climb':'descent',a.id,from,to,120,'Protect 2m',true));
      this.button(line,'Crossing direct',()=>flow.request('direct',a.id,from,to,120,'Protect 2m',true));
      if (dep) this.button(line,'Low transfer',()=>flow.request('handover',a.id,'DEP','CTR',180,'Below FL100',true));
      if (a.kind==='arr' && !a.approach) for (const r of p.runways) if (r!==a.expectedRunway)
        this.button(line,'Assign '+r,()=>flow.request('runway',a.id,'APP','TWR',180,r,true));
      if (a.emergency) this.button(line,'Priority',()=>flow.request('priority',a.id,'APP','TWR',300,'',true));
    }
    for (const [key,t] of w.tower.tickets) {
      const row = this.el(this.panel,'div','rt-line','TWR '+t.runway+' '+t.kind+' '+t.state);
      this.button(row,'Cancel',()=>w.tower.cancel(key));
    }
    for (const [key,q] of flow.requests) {
      const name = p.flights.get(q.subject)?.callsign ?? p.departures.find(d=>d.ac.id===q.subject)?.ac.callsign ?? q.subject;
      const row = this.el(this.panel,'div','rt-result',q.from+' → '+q.to+' · '+name+' '+q.action+' '+q.value);
      const line = this.el(row,'div','rt-line',q.state+' '+mmss(Math.max(0,(q.state==='pending'?q.deadline:q.expires)-w.time)));
      if (q.state==='pending' && w.controllers?.position.split('/').includes(q.to)) {
        this.button(line,'Accept',()=>flow.decide(key,true));
        if (q.action==='release') this.button(line,'Counter +60s',()=>flow.request('delay',q.subject,'DEP','TWR',60));
        this.button(line,'Decline',()=>flow.decide(key,false));
      }
      this.button(line,'Cancel',()=>flow.cancel(key));
    }
  }

  private probe(picture: RadarForecast) {
    this.scope.probe = undefined;
    const id = this.scope.selectedId;
    const ac = id && picture.flights.get(id);
    const top = this.el(this.panel, 'div', 'rt-heading rt-line');
    this.el(top,'strong','',ac ? ac.callsign : 'Conflict probe');
    if (ac && this.input.value) this.el(this.panel,'div','rt-draft',this.input.value);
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
      // Radio availability can change between sweeps. Retain the sampled geometry.
      const current = this.world.get(ac.id);
      const result = review(this.world, current ? {...ac,onFrequency:current.onFrequency,control:current.control} : ac, { radar: tokens });
      source = 'Text bar';
      if ('error' in result) hint = result.error;
      else commands = result.commands;
    }
    const reuse = this.horizon === 120 && commands === builder.draft?.commands && builder.draft?.id === ac.id ? builder.comparison : undefined;
    const current = reuse?.current ?? picture.project(ac.id, [], this.horizon);
    const proposed = commands && (reuse?.proposed ?? picture.project(ac.id, commands, this.horizon));
    this.scope.probe = { current, proposed };
    const info = this.el(this.panel,'div','rt-help');
    info.textContent = ac.type.icao + ' · ' + Math.round(ac.alt) + ' → ' + Math.round(ac.clearedAlt) +
      ' ft · IAS ' + Math.round(ac.ias) + ' GS ' + Math.round(ac.gs) + ' TRK ' + Math.round(ac.track) + '° · VS ' + Math.round(ac.vs);
    const l = ac.lateral;
    const sid = ac.sid && this.world.airspace.sids.get(ac.sid);
    const constraint = sid && l.kind==='route' && sid.legs.slice(l.index).find(leg=>leg.minAlt);
    const intruder = picture.ntzThreats.get(ac.id);
    const deviation = parallelDeviation(ac, this.world.airspace);
    if (intruder || deviation) this.el(this.panel, 'div', 'rt-warn', intruder ? 'NTZ traffic · ' + intruder.callsign :
      deviation === 'NTZ' ? 'NTZ penetration · check adjacent final' : 'Parallel localizer deviation');
    const gate = l.kind === 'missed' ? l.outboundDme : undefined;
    if (gate && l.kind === 'missed') {
      this.el(this.panel, 'div', 'rt-heading',
        'MISSED · turn at ' + gate.nm.toFixed(1) + ' DME outbound ' + gate.station + ' and ' + l.turnAlt + ' ft');
    }
    const restrictions = [
      ac.assignedSpeed && ('S'+ac.assignedSpeed+(ac.until?' until '+ac.until+' NM':'')),
      ac.crossing && (ac.crossing.fix+(ac.crossing.above?' ≥ ':' ≤ ')+ac.crossing.level),
      ac.conditional && ('After '+ac.conditional.after+' ft → '+(ac.conditional.lateral.kind==='direct'?ac.conditional.lateral.fix:ac.conditional.mag+'°')),
      ac.expedite && ('Expedite through '+Math.round(ac.expedite)+' ft'),ac.discretion && 'Pilot discretion',
      ac.miles && ('Advised '+ac.miles+' NM'), ac.eat && ('EAT '+ac.eat),
      constraint && (constraint.fix+' ≥ '+constraint.minAlt+' ft'),
    ].filter(Boolean);
    if (restrictions.length) this.el(this.panel,'div','rt-heading',restrictions.join(' · '));
    const arriving = ac.kind === 'arr' && (ac.approach || commands?.some(c => c.k === 'ils'));
    const timing = (arrivals: Arrival[]) => arrivals.find(row => row.id === ac.id && !row.provisional);
    if (this.world.ops?.realism==='beginner') this.el(this.panel,'div','rt-help','Alt-drag to draft a turn. Green shows the draft. Amber marks risk. Check the slope before clearing ILS.');
    this.projection('Current', current, arriving ? timing(picture.arrivals()) : undefined);
    if (proposed && commands) this.projection('Draft  ' + source, proposed,
      arriving ? timing(picture.arrivals({ id: ac.id, commands })) : undefined);
    this.el(this.panel, 'div', 'rt-help', proposed ? 'Amber marks predicted IFR conflicts. Times from the last sweep. Check wake and terrain separately.' : hint);
  }

  private projection(label: string, projection: Projection, arrival?: Arrival) {
    const box = this.el(this.panel, 'div', 'rt-result');
    this.el(box, 'strong', label === 'Current' ? 'rt-current' : 'rt-draft', label);
    const samples = projection.samples;
    const a = samples[0];
    const p = profile(this.world.airspace,samples);
    const i = p.intercept;
    const nm = (n: number) => n.toFixed(1);
    if (label !== 'Current') this.el(box,'div','rt-draft','Projected HDG '+(Math.round(trueToMag(this.world.airspace,samples.at(-1)!.hdg))||360)+'°');
    this.el(box,'div','', 'RWY ' + p.r.id + ' · ' + nm(dist(a.pos,p.r.thr)) + ' NM · radius ' + nm(p.radius));
    if (p.mva) this.el(box,'div','rt-warn','MVA ' + p.mva.floor + ' ft +' + mmss(p.mva.time));
    if (a.kind === 'arr') {
      this.el(box,'div',p.status === 'ON PROFILE' ? '' : 'rt-warn',
        p.status + ' ' + Math.round(p.error) + ' ft · ' + (i ? '' : '~') + nm(p.available) + ' / ' + nm(p.required) + ' NM required');
      this.el(box,'div','',i ? 'LOC ' + nm(i.along) + ' NM · ' + Math.round(i.angle) + '° · ' +
        Math.round(i.point.alt) + ' ft · ' + Math.round(i.point.ias) + ' kt' : 'No intercept within horizon');
      this.el(box,'small','rt-help','Descent '+nm(p.descent)+' NM · deceleration '+nm(p.slow)+' NM');
      const chart = this.el(box,'canvas');
      chart.width = 305; chart.height = 94;
      drawProfile(chart,samples,p);
      this.el(box,'small','rt-help',p.r.faf.fix + ' ' + p.r.faf.alt + ' ft · gold GP / 3 NM · grey assigned');
    }
    if (arrival?.spacing !== undefined) this.el(box,'div','',nm(arrival.spacing) + ' NM / min ' + arrival.required);
    if (arrival) this.el(box, 'div', '', 'RWY ' + arrival.runway + '  ETA ' + mmss(arrival.eta) +
      (arrival.gap === undefined ? '  first' : '  gap ' + mmss(arrival.gap)));
    if (projection.ntzAt !== undefined)
      this.el(box, 'div', 'rt-warn', 'NTZ penetration +' + mmss(projection.ntzAt));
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
      ['marks', 'Final marks', ['Off','1 NM','2 NM','3 NM','4 NM','5 NM']],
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
    for (const [field, title] of [['showSids','SID'],['showStars','STAR'],['showAirspace','Air'],['showMva','MVA'],['showRings','Rings'],['showTrends','Trends'],['showHolds','Holds'],['showWake','Wake'],['showNtz','NTZ']] as const) {
      if (field === 'showNtz' && this.world.airspace.icao !== 'EDDM') continue;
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
