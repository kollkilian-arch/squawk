import type { RadarForecast } from '../game/radar-tools';
import { assistanceMode, explanation, guidance, suggestion, type Guidance } from '../game/guidance';
import { procedureFixes } from './quick-actions';
import { contactOption, review, unavailable, type Draft } from '../game/clearance';
import { localActions, unitOf } from '../sim/aerodrome';
import { assistance } from '../sim/operations';
import type { Aircraft } from '../sim/types';
import type { World } from '../sim/world';

const element = (id: string) => document.getElementById(id)!;

export class ClearanceBuilder {
  private panel = element('builder');
  private toggleButton = element('btn-build');
  private controls = element('build-controls');
  private output = element('build-output');
  private transmit = element('build-send') as HTMLButtonElement;
  private signature = '';
  private action = '';
  private via = document.createElement('input');
  private contact = document.createElement('input');
  private radar: HTMLSelectElement[] = [];
  private extra = document.createElement('input');
  private heading = document.createElement('input');
  private reviewed = '';

  private enabled = false;
  private previewKey = '';
  private view: Guidance = {};
  private aids = element('build-aids') as HTMLButtonElement;
  private suggest = element('build-suggest') as HTMLButtonElement;

  constructor(private world: World, private selected: () => Aircraft | undefined,
    private send: (text: string) => boolean, private sweep: () => RadarForecast | undefined, private display: (view: Guidance) => void) {
    const mode = world.ops?.realism;
    this.aids.hidden = mode === 'beginner';
    this.aids.onclick = () => {
      this.enabled = !this.enabled;
      this.refresh();
    };
    this.toggleButton.onclick = () => this.toggle();
    element('build-close').onclick = () => this.toggle();
    element('build-reset').onclick = () => this.reset();
    this.controls.oninput = () => this.refresh();
    this.transmit.onclick = () => {
      const expected = this.reviewed;
      const input = this.refresh();
      if (input && expected === this.reviewed && this.send(input)) this.reset();
    };
  }

  get open() { return !this.panel.hidden; }

  toggle() {
    this.panel.hidden = this.open;
    this.toggleButton.classList.toggle('on', this.open);
    this.toggleButton.setAttribute('aria-expanded', String(this.open));
    this.reset();
    if (!this.open) element('cmd').focus();
  }

  private reset() {
    this.signature = '';
    this.action = '';
    this.previewKey = '';
    this.display({});
    this.refresh();
  }

  addTaxiway(name: string) {
    const ac = this.selected();
    if (!ac?.local || ac.local.phase === 'STOPPED') return false;
    const key = localActions(ac).find(([k]) => k === 'ENTRY' || k === 'TAXI')?.[0];
    if (!key) return false;
    if (!this.via.isConnected) this.choose(key);
    if (!this.via.isConnected) return false;
    const via = this.via.value.trim().toUpperCase().split(/\s+/).filter(Boolean);
    if (via.at(-1) !== name) via.push(name);
    this.via.value = via.join(' ');
    this.refresh();
    return true;
  }

  private choose(key: string) {
    this.action = key;
    this.signature = '';
    this.refresh(true);
    this.controls.querySelector<HTMLButtonElement>('button.on')?.focus();
  }

  private draft(): Draft {
    if (this.action) return { action: this.action, via: this.via.value, contact: this.contact.checked };
    const radar = this.radar.map(s => s.value);
    const vector = ['H','L','R'].includes(radar[0]);
    this.heading.hidden = !vector;
    if (vector) radar[0] += /^\d{1,3}$/.test(this.heading.value) ? this.heading.value.padStart(3, '0') : '000';
    if (this.extra.value.trim()) radar.splice(radar.length-1,0,this.extra.value.trim());
    return { radar };
  }

  refresh(keepAction = false) {
    if (!this.open) return;
    const ac = this.selected();
    const blocked = ac ? unavailable(this.world, ac) : 'Select an aircraft on the scope or a flight strip.';
    const f = ac?.local;
    const choices = !ac || blocked ? [] : [...assistance(ac), ...(f ? localActions(ac, this.world) : [])];
    const signature = JSON.stringify([ac?.id, ac && unitOf(ac), ac?.expectedRunway, f?.phase, f?.intersection, blocked, choices,
      !!ac?.approach, this.world.transitionLevel, this.world.arrivalRunways]);
    if (signature !== this.signature) {
      this.signature = signature;
      if (!keepAction) this.action = '';
      this.controls.replaceChildren();
      this.radar = [];
      this.via.value = '';
      this.contact.checked = false;
      this.extra.value = '';
      this.heading.value = '';
      this.previewKey = '';
      element('build-flight').textContent = ac ? [ac.callsign, unitOf(ac), f?.phase, 'RWY ' + ac.expectedRunway].filter(Boolean).join('  ') : 'CLEARANCE BUILDER';
      if (ac && !blocked) {
        for (const [key, label] of choices) {
          const button = document.createElement('button');
          button.textContent = label.replace(' (standard route)', '');
          button.classList.toggle('on', key === this.action);
          button.setAttribute('aria-pressed', String(key === this.action));
          button.onclick = () => this.choose(key === this.action ? '' : key);
          this.controls.append(button);
        }
        if (f) this.localFields(ac);
        else if (!this.action) this.radarFields(ac);
      }
    }
    let waiting = blocked;
    if (!waiting && f && !choices.length) {
      if (f.pending) waiting = 'Awaiting readback';
      else if (f.readyAt !== undefined) waiting = 'Wait for the pilot to report ready';
      else if (f.nextContact) waiting = 'Automatic transfer to ' + f.nextContact;
      else waiting = 'Wait for the next pilot call';
    }
    const result = ac && !waiting ? review(this.world, ac, this.draft()) : { error: waiting };
    this.reviewed = 'text' in result ? JSON.stringify([ac?.id, result.input, result.text]) : '';
    const selectedRadio = ac && this.world.radioStatus(ac);
    const radio = !blocked || selectedRadio?.readback ? selectedRadio : undefined;
    const busy = radio && (radio.seconds > 0 || radio.pending);
    this.transmit.disabled = !this.reviewed || !!busy;
    const status = element('build-radio');
    status.classList.toggle('busy', !!busy);
    status.textContent = radio ? radio.freq + '  ' +
      (radio.pending ? 'AWAITING READBACK' : (radio.seconds ? (radio.readback ? 'READBACK ' : 'BUSY ') + radio.seconds + 's' : 'FREE')) : '';
    const options = assistanceMode(this.world, this.enabled);
    this.aids.classList.toggle('on', this.enabled);
    this.aids.setAttribute('aria-pressed', String(this.enabled));
    this.aids.textContent = (this.world.ops?.realism === 'expert' ? 'Preview' : 'Hints & alerts') + (this.enabled ? ' on' : ' off');
    const tip = ac && !waiting && options.advice ? suggestion(ac, choices) : undefined;
    this.suggest.hidden = !tip || !!this.action || !!(tip.track && this.radar[0]?.value === tip.track);
    if (tip) {
      this.suggest.textContent = tip.label;
      this.suggest.onclick = () => {
        if (tip.key) this.choose(tip.key);
        else if (tip.track && this.radar.length) {
          this.radar[0].value = tip.track;
          this.refresh();
        } else if (tip.level) this.radar[1]?.focus();
      };
    }
    const note = element('build-note');
    note.textContent = radio?.readback ?? (busy && !radio?.pending ? 'Prepare now and transmit when free.' :
      options.explain && ac && !waiting ? explanation(this.action, 'input' in result ? result.commands : undefined) : '');
    const key = JSON.stringify([ac?.id, 'input' in result && result.input, this.enabled, f ? this.world.time : this.sweep()?.time]);
    if (key !== this.previewKey) {
      this.previewKey = key;
      this.view = ac && 'input' in result ? guidance(this.world, ac, this.action, result, this.enabled, this.sweep()) : {};
      this.display(this.view);
      element('build-warning').textContent = this.view.warning ? '⚠ ' + this.view.warning : '';
    }
    if (!note.textContent && this.view.path) note.textContent = this.view.estimate ?? 'Projected track to threshold';
    const message = 'text' in result ? result.text : result.error ?? '';
    if (this.output.textContent !== message) this.output.textContent = message;
    this.output.className = this.reviewed ? 'ready' : !waiting && (this.action || this.extra.value || this.radar.some(s => s.value)) ? 'invalid' : '';
    return !busy && 'input' in result ? result.input : undefined;
  }

  private localFields(ac: Aircraft) {
    if (['TAXI','ENTRY'].includes(this.action) && ac.local!.phase !== 'STOPPED') {
      this.via.placeholder = 'Standard route';
      this.via.autocomplete = 'off';
      this.via.spellcheck = false;
      this.via.title = 'Type taxiways in order or click them on the surface map';
      const label = document.createElement('label');
      label.append('Via ', this.via);
      this.controls.append(label);
    }
    const next = contactOption(ac, this.action);
    if (next) {
      this.contact.type = 'checkbox';
      const label = document.createElement('label');
      label.append(this.contact, [next.when, this.world.local!.instruction(ac, next.to).text].filter(Boolean).join(', '));
      this.controls.append(label);
    }
  }

  private radarFields(ac: Aircraft) {
    const field = (name: string) => {
      const select = document.createElement('select');
      select.setAttribute('aria-label', name);
      select.add(new Option(name, ''));
      this.controls.append(select);
      this.radar.push(select);
      return select;
    };
    const route = field('Track');
    for (const [name, code] of [['Fly heading','H'],['Turn left','L'],['Turn right','R']]) route.add(new Option(name, code));
    const group = (name: string, fixes: Iterable<string>, hold = false) => {
      const options = document.createElement('optgroup');
      options.label = name;
      for (const fix of fixes) {
        const label = hold ? 'Hold at ' + fix : 'Direct ' + fix;
        options.append(new Option(label, (hold ? 'HOLD ' : 'D ') + fix));
      }
      if (options.childElementCount) route.append(options);
    };
    const fixes = procedureFixes(this.world, ac);
    group('Procedure fixes', fixes);
    group('Published holds', this.world.airspace.holds.keys(), true);
    group('Other fixes', [...this.world.airspace.fixes.keys()].filter(f => !fixes.includes(f) &&
      this.world.airspace.fixInfo.get(f)?.type !== 'vrp').sort());
    this.heading.placeholder = '001–360';
    this.heading.setAttribute('aria-label', 'Magnetic heading');
    this.heading.inputMode = 'numeric';
    this.heading.maxLength = 3;
    this.heading.size = 7;
    this.controls.append(this.heading);
    const level = field('Level');
    for (let ft = 3000; ft <= this.world.airspace.transitionAltitude; ft += 1000)
      level.add(new Option(ft + ' ft', 'A' + ft));
    for (let fl = this.world.transitionLevel; fl <= (ac.kind === 'dep' ? 300 : 250); fl += 10)
      level.add(new Option('FL' + String(fl).padStart(3, '0'), 'FL' + fl));
    const speed = field('Speed');
    speed.add(new Option('Resume normal speed', 'S-'));
    for (let kt = 160; kt <= 300; kt += 10) speed.add(new Option(kt + ' kt', 'S' + kt));
    if (ac.kind === 'arr') {
      const approach = field('Approach');
      for (const id of this.world.arrivalRunways) approach.add(new Option('ILS runway ' + id, 'ILS' + id));
      if (ac.approach) approach.add(new Option('Go around', 'GA'));
    }
    const advanced = document.createElement('select');
    advanced.setAttribute('aria-label','Advanced templates');
    advanced.add(new Option('Advanced…',''));
    const fix = ac.lateral.kind==='route' ? ac.lateral.fixes[ac.lateral.index] : fixes[0];
    for (const text of ['Maintain 180 knots until 6 miles final','Reduce to minimum clean speed','Maintain maximum speed',
      'Cross '+fix+' at or above 5000 feet','Cross '+fix+' at or below FL100',"Descend at pilot’s discretion",
      'Approximately 25 track miles to touchdown','Expect ILS approach runway '+ac.expectedRunway,
      'Hold at '+this.world.airspace.holds.keys().next().value+' as published','Expect approach at 1435',
      'After passing 5000 feet, turn right heading 320','Cancel approach clearance, climb to 5000 feet',
      'Turn immediately left heading 180','Expedite climb through FL100','Expedite descent through FL120',
      'Proceed direct '+fix+' when passing 5000 feet']) advanced.add(new Option(text,text));
    advanced.onchange = () => {
      this.extra.value = advanced.value;
      advanced.selectedIndex=0;
      this.extra.focus();
      this.refresh();
    };
    this.extra.placeholder='Edit advanced instruction';
    this.extra.setAttribute('aria-label','Advanced instruction');
    this.controls.append(advanced,this.extra);
    const transfer = field('Transfer');
    transfer.add(ac.kind === 'arr' ? new Option('Contact Tower', 'TWR') : new Option('Contact Center', 'CTR'));
  }
}
