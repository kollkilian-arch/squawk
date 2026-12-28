import type { Snapshot } from './state';

type Message = { type: string; state?: Snapshot; [key: string]: unknown };
interface Entry { n: number; to: string; m: Message; at?: number }
export interface Frame { log: Entry[]; latest?: Message }

/** Firestore may skip versions of a document. Each frame therefore repeats what was sent in the last 20 seconds. */
export class Outbox {
  dirty = false;
  private n = 0;
  private log: Entry[] = [];
  private latest?: Message;

  push(to: string, m: Message) {
    this.dirty = true;
    if (m.state) {
      const { tx, events } = m.state;
      this.latest = { ...m, state: { ...m.state, tx: [], events: [] } };
      if (!tx.length && !events.length) return;
      m = { type: 'traffic', tx, events };
    }
    this.log.push({ n: ++this.n, to, m });
  }

  frame(now: number): Frame {
    this.dirty = false;
    this.log = this.log.filter(e => e.at === undefined || now - e.at < 20000);
    for (const e of this.log) e.at ??= now;
    return { log: this.log, latest: this.latest };
  }
}

/** Turns frames back into the messages the room sent to one member, each delivered once. */
export function frameReader(id: string, receive: (m: any) => void) {
  let seen = 0, seated = false;
  return ({ log, latest }: Frame) => {
    const tx: unknown[] = [], events: unknown[] = [];
    for (const { n, to, m } of log) {
      if (to !== id || n <= seen) continue;
      seen = n;
      if (m.type === 'traffic') {
        tx.push(...m.tx as unknown[]);
        events.push(...m.events as unknown[]);
      } else {
        if (m.type === 'welcome') seated = true;
        receive(m);
      }
    }
    if (seated && latest) receive({ ...latest, state: { ...latest.state, tx, events } });
  };
}
