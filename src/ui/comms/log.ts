import type { GameEvent, Transmission, World } from '../../sim/world';

const MAX_LINES = 250;

/** Radio + system message log. */
export class CommsLog {
  onSelect: (id: string) => void = () => {};

  constructor(
    private root: HTMLElement,
    private world: World,
  ) {
    root.addEventListener('click', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset.id;
      if (id && this.world.get(id)) this.onSelect(id);
    });
  }

  private add(cls: string, time: string, who: string, text: string, acId?: string) {
    const div = document.createElement('div');
    div.className = `msg ${cls}`;
    if (acId) div.dataset.id = acId;
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = time;
    const w = document.createElement('span');
    w.className = 'who';
    w.textContent = who;
    const m = document.createElement('span');
    m.textContent = text;
    div.append(t, w, m);
    this.root.append(div);
    while (this.root.childElementCount > MAX_LINES) this.root.firstElementChild?.remove();
    this.root.scrollTop = this.root.scrollHeight;
  }

  transmission(tx: Transmission) {
    const who = tx.from === 'ATC' ? 'APP' : tx.from === 'PILOT' ? tx.callsign ?? '' : 'SYS';
    this.add(tx.from.toLowerCase(), this.world.utcString().slice(0, 5), who, tx.text, tx.acId);
  }

  event(e: GameEvent) {
    const cls = e.kind === 'landed' ? 'good' : e.kind === 'stca' ? 'warn' : 'bad';
    this.add(`event ${cls}`, this.world.utcString().slice(0, 5), '●', e.text, e.acId);
  }

  error(text: string) {
    this.add('err', this.world.utcString().slice(0, 5), '!', text);
  }
}
