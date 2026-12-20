/** Controller command language → typed commands. Pure; no knowledge of the world. */
export type Command =
  | { k: 'heading'; hdg: number; turn?: 'L' | 'R' } // magnetic
  | { k: 'altitude'; ft: number }
  | { k: 'fl'; fl: number }
  | { k: 'speed'; kt: number }
  | { k: 'speedResume' }
  | { k: 'direct'; fix: string }
  | { k: 'ils'; rwy: string }
  | { k: 'hold'; fix: string }
  | { k: 'handoff'; to: 'TWR' | 'CTR' }
  | { k: 'goAround' };

export interface ParseResult {
  callsign: string | null;
  commands: Command[];
  error: string | null;
}

// German GA registrations (D-EABC) are written without the hyphen.
export const CALLSIGN_RE = /^([A-Z]{3}[0-9][A-Z0-9]{0,3}|[0-9][A-Z0-9]{0,3}|D[A-Z]{4})$/;
const FIX_RE = /^[A-Z][A-Z0-9]{1,5}$/;

function parseToken(tok: string, next: () => string | undefined): Command | string {
  let m: RegExpMatchArray | null;
  if ((m = tok.match(/^([HLR])(\d{3})$/))) {
    const hdg = Number(m[2]);
    if (hdg < 1 || hdg > 360) return `Invalid heading ${m[2]} (001–360)`;
    return m[1] === 'H' ? { k: 'heading', hdg } : { k: 'heading', hdg, turn: m[1] as 'L' | 'R' };
  }
  if ((m = tok.match(/^A(\d{2,5})$/))) {
    const n = Number(m[1]);
    const ft = n >= 1000 ? n : n * 100;
    if (ft < 1000 || ft > 20000) return `Invalid altitude ${tok}`;
    return { k: 'altitude', ft };
  }
  if ((m = tok.match(/^FL?(\d{2,3})$/))) {
    const fl = Number(m[1]);
    if (fl < 30 || fl > 450) return `Invalid flight level ${tok}`;
    return { k: 'fl', fl };
  }
  if ((m = tok.match(/^S(\d{3})$/))) {
    return { k: 'speed', kt: Number(m[1]) };
  }
  if (tok === 'S-' || tok === 'SR') return { k: 'speedResume' };
  if (tok === 'D' || tok === 'DCT') {
    const fix = next();
    if (!fix || !FIX_RE.test(fix)) return `${tok} needs a fix name, e.g. "D ROKIL"`;
    return { k: 'direct', fix };
  }
  if (tok === 'HOLD') {
    const fix = next();
    if (!fix || !FIX_RE.test(fix)) return 'HOLD needs a fix name, e.g. "HOLD ROKIL"';
    return { k: 'hold', fix };
  }
  if ((m = tok.match(/^(?:ILS|C)(\d{2}[LRC]?)$/))) return { k: 'ils', rwy: m[1] };
  if (tok === 'TWR' || tok === 'CTR') return { k: 'handoff', to: tok };
  if (tok === 'GA') return { k: 'goAround' };
  return `Unknown command "${tok}"`;
}

export function parseCommand(input: string): ParseResult {
  const toks = input.trim().toUpperCase().split(/\s+/).filter(Boolean);
  let i = 0;
  let callsign: string | null = null;
  const commands: Command[] = [];
  if (toks.length && CALLSIGN_RE.test(toks[0]) && typeof parseToken(toks[0], () => undefined) === 'string') {
    callsign = toks[0];
    i = 1;
  }
  const next = () => toks[i++];
  while (i < toks.length) {
    const r = parseToken(toks[i++], next);
    if (typeof r === 'string') return { callsign, commands, error: r };
    commands.push(r);
  }
  const kinds = commands.map((c) => (c.k === 'fl' ? 'altitude' : c.k));
  if (new Set(kinds).size !== kinds.length) return { callsign, commands, error: 'Duplicate instruction type' };
  return { callsign, commands, error: null };
}
