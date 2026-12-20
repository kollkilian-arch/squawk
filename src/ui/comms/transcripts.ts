/**
 * The last voice transmissions with what the recogniser heard and what the parser made of it,
 * kept in this browser only (localStorage), so failures can be studied: did the recogniser mishear,
 * or did the parser reject a correct transcript? Download from the footer or with speechLog.download().
 */

export interface TranscriptEntry {
  /** ISO time of the transmission. */
  at: string;
  engine: 'browser' | 'local';
  /** Best transcript, then the recogniser's alternatives. */
  heard: string[];
  /** The transcript the parser understood, if not the first. */
  used?: string;
  /** Simulator command sent, if any. */
  cmd?: string;
  /** Why nothing was sent, or why the simulator refused the command. */
  reason?: string;
  /** Flight selected when the transmission started. */
  selected?: string;
  /** Callsigns and telephony of the traffic at the time. */
  traffic: string[];
  /** Size of the local recogniser's vocabulary. */
  words?: number;
}

const KEY = 'squawk.transcripts';
const MAX = 200;

export class TranscriptLog {
  constructor(private readonly store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = safeStorage()) {}

  entries(): TranscriptEntry[] {
    try {
      const v = JSON.parse(this.store?.getItem(KEY) ?? '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  add(entry: TranscriptEntry) {
    const all = [...this.entries(), entry].slice(-MAX);
    try {
      this.store?.setItem(KEY, JSON.stringify(all));
    } catch {
      // Storage full or disabled: the log is a diagnostic aid, never worth an error.
    }
  }

  clear() {
    this.store?.removeItem(KEY);
  }

  /** Saves the log as a JSON file. */
  download() {
    const blob = new Blob([JSON.stringify(this.entries(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `squawk-transcripts-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}

function safeStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
