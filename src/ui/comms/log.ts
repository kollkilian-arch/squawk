import type { GameEvent, Transmission, World } from '../../sim/world';

const MAX_LINES = 250;

/** Short tag in the sender column for game events. */
const EVENT_TAG: Record<GameEvent['kind'], string> = {
  parked: 'PARKED',
  handoff: 'HANDOFF',
  landed: 'LANDED',
  departed: 'HANDOFF',
  lowHandoff: 'LOW',
  goAround: 'GO ARND',
  collision: 'COLLISION',
  los: 'LOS',
  wake: 'WAKE',
  msaw: 'MSAW',
  stca: 'STCA',
  left: 'LEFT',
  lateContact: 'NO REPLY',
};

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
    const station = tx.unit ?? (this.world.get(tx.acId)?.kind === 'dep' ? 'DEP' : 'APP');
    const who = tx.from === 'ATC' ? station : tx.from === 'PILOT' ? (tx.callsign ?? '') : 'SYS';
    const prefix=this.world.local?.linked && tx.from==='PILOT'?'['+station+'] ':'';
    this.add(tx.from.toLowerCase(), this.world.utcString().slice(0, 5), who, prefix+tx.text, tx.acId);
  }

  event(e: GameEvent) {
    const cls = ['landed', 'departed', 'parked', 'handoff'].includes(e.kind) ? 'good' : e.kind === 'stca' || e.kind === 'lateContact' ? 'warn' : 'bad';
    this.add(`event ${cls}`, this.world.utcString().slice(0, 5), EVENT_TAG[e.kind], e.text, e.acId);
  }

  info(text: string) {
    this.add('info', this.world.utcString().slice(0, 5), 'SYS', text);
  }

  error(text: string) {
    this.add('err', this.world.utcString().slice(0, 5), 'SYS', text);
  }
}
