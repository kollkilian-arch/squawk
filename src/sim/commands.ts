/** Controller command language → typed commands. Pure; no knowledge of the world. */
export type Command =
  | { k: 'limit'; clean: boolean }
  | { k: 'cross'; fix: string; above: boolean; level: string }
  | { k: 'discretion' }
  | { k: 'miles'; nm: number }
  | { k: 'eat'; time: string }
  | { k: 'expect'; rwy: string }
  | { k: 'cancel'; ft: number }
  | { k: 'expedite'; up: boolean; fl: number }
  | { k: 'heading'; after?: number; urgent?: boolean; hdg: number; turn?: 'L' | 'R' } // magnetic
  | { k: 'altitude'; direction?: string; ft: number }
  | { k: 'fl'; direction?: string; fl: number }
  | { k: 'speed'; until?: number; kt: number }
  | { k: 'speedResume' }
  | { k: 'direct'; after?: number; fix: string }
  | { k: 'ils'; rwy: string }
  | { k: 'hold'; published?: boolean; fix: string }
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

/** Consume a complete written instruction, leaving subsequent instructions intact. */
function written(s: string): [Command, number] | undefined {
  const match = (pattern: RegExp, build: (m: RegExpExecArray) => Command): [Command, number] | undefined => {
    const m = pattern.exec(s);
    if (m) return [build(m),m[0].split(' ').length];
  };
  return match(/^(CLIMB|DESCEND|MAINTAIN)(?: TO)? FL(\d{2,3})\b/,m=>({k:'fl',fl:+m[2],direction:m[1]}))
    ?? match(/^(CLIMB|DESCEND|MAINTAIN)(?: TO)?(?: ALTITUDE)? (\d{4,5}) (?:FEET|FT)\b/,m=>({k:'altitude',ft:+m[2],direction:m[1]}))
    ?? match(/^MAINTAIN (?:SPEED )?(\d{3}) (?:KNOTS|KT) UNTIL ([4-9]|1\d) MILES? FINAL\b/,m=>({k:'speed',kt:+m[1],until:+m[2]}))
    ?? match(/^(?:REDUCE SPEED|INCREASE SPEED|MAINTAIN)(?: SPEED)?(?: TO)? (\d{3}) (?:KNOTS|KT)\b/,m=>({k:'speed',kt:+m[1]}))
    ?? match(/^RESUME NORMAL SPEED\b/,()=>({k:'speedResume'}))
    ?? match(/^(?:REDUCE TO|MAINTAIN) (MINIMUM CLEAN|MAXIMUM) SPEED\b/,m=>({k:'limit',clean:m[1]==='MINIMUM CLEAN'}))
    ?? match(/^CROSS ([A-Z][A-Z0-9]{1,5}) AT OR (ABOVE|BELOW) (FL\d{2,3}|\d{4,5} (?:FEET|FT))\b/,m=>({k:'cross',fix:m[1],above:m[2]==='ABOVE',level:m[3]}))
    ?? match(/^DESCEND AT PILOT['’]?S DISCRETION\b/,()=>({k:'discretion'}))
    ?? match(/^APPROXIMATELY (\d{1,2}) TRACK MILES TO TOUCHDOWN\b/,m=>({k:'miles',nm:+m[1]}))
    ?? match(/^(EXPECT|CLEARED) ILS APPROACH RUNWAY (\d{2}[LR]?)\b/,m=>({k:m[1]==='EXPECT'?'expect':'ils',rwy:m[2]}))
    ?? match(/^HOLD AT ([A-Z][A-Z0-9]{1,5}) AS PUBLISHED\b/,m=>({k:'hold',fix:m[1],published:true}))
    ?? match(/^EXPECT APPROACH AT ((?:[01]\d|2[0-3])[0-5]\d)\b/,m=>({k:'eat',time:m[1]}))
    ?? match(/^AFTER PASSING (\d{4,5}) (?:FEET|FT) TURN (LEFT|RIGHT) HEADING (\d{3})\b/,m=>({k:'heading',after:+m[1],turn:m[2]==='LEFT'?'L':'R',hdg:+m[3]}))
    ?? match(/^TURN (IMMEDIATELY )?(LEFT|RIGHT) HEADING (\d{3})\b/,m=>({k:'heading',turn:m[2]==='LEFT'?'L':'R',hdg:+m[3],urgent:!!m[1]}))
    ?? match(/^FLY HEADING (\d{3})\b/,m=>({k:'heading',hdg:+m[1]}))
    ?? match(/^CANCEL APPROACH CLEARANCE CLIMB TO (\d{4,5}) (?:FEET|FT)\b/,m=>({k:'cancel',ft:+m[1]}))
    ?? match(/^EXPEDITE (CLIMB|DESCENT) THROUGH FL(\d{2,3})\b/,m=>({k:'expedite',up:m[1]==='CLIMB',fl:+m[2]}))
    ?? match(/^PROCEED DIRECT ([A-Z][A-Z0-9]{1,5})(?: WHEN PASSING (\d{4,5}) (?:FEET|FT))?\b/,m=>({k:'direct',fix:m[1],after:m[2]?+m[2]:undefined}));
}

export function parseCommand(input: string): ParseResult {
  const toks = input.toUpperCase().replace(/,/g,' ').replace(/\.$/,'').replace(/FLIGHT LEVEL (\d+)/g,'FL$1')
    .replace(/RUNWAY (\d{2}) (LEFT|RIGHT)\b/g,(_,r,s)=>'RUNWAY '+r+s[0]).trim().split(/\s+/).filter(Boolean);
  let i = 0;
  let callsign: string | null = null;
  const commands: Command[] = [];
  if (toks.length && CALLSIGN_RE.test(toks[0]) && typeof parseToken(toks[0], () => undefined) === 'string') {
    callsign = toks[0];
    i = 1;
  }
  const next = () => toks[i++];
  while (i < toks.length) {
    const phrase = written(toks.slice(i).join(' '));
    if (phrase) {
      commands.push(phrase[0]);
      i += phrase[1];
      continue;
    }
    const r = parseToken(toks[i++], next);
    if (typeof r === 'string') return { callsign, commands, error: r };
    commands.push(r);
  }
  const kinds = commands.map((c) => (['fl','cancel','cross'].includes(c.k) ? 'altitude' : ['limit','speedResume'].includes(c.k) ? 'speed' : c.k));
  if (new Set(kinds).size !== kinds.length) return { callsign, commands, error: 'Duplicate instruction type' };
  return { callsign, commands, error: null };
}
