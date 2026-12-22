import type { Aircraft } from '../../sim/types';

/**
 * Find the aircraft a spoken transmission is addressed to.
 *
 * Speech recognisers rarely return a telephony designator the way the pilot says it
 * ("Airfrans" → "air France", "Hansaline" → "Hans a line", "Aegean" → "a gene") and often
 * mishear digits ("four" → "for"). The airline word is therefore matched phonetically, while
 * the flight number must still match exactly, so a wrong number never selects another flight.
 */

/** Heard words that stand for one character of a flight number (only used inside the number). */
const ID_WORDS: Record<string, string> = {
  to: '2',
  too: '2',
  for: '4',
  fore: '4',
  won: '1',
  ate: '8',
  free: '3',
  fiver: '5',
  left: 'L',
  right: 'R',
  bee: 'B',
  be: 'B',
  see: 'C',
  sea: 'C',
  dee: 'D',
  jay: 'J',
  kay: 'K',
  are: 'R',
  you: 'U',
  why: 'Y',
  tea: 'T',
  pea: 'P',
  eye: 'I',
  whisky: 'W',
  michael: 'M',
};

/** Typical recogniser output for designators that are not ordinary English words. */
const ALIASES: Record<string, string[]> = {
  lufthansa: ['luft hansa', 'lufthanza', 'loft hansa', 'lufthansas'],
  hansaline: ['hansa line', 'hanza line', 'hans a line', 'hansa lyne', 'hansel line', 'hans line'],
  eurowings: ['euro wings', 'euro wing', 'eurowing', 'europe wings'],
  speedbird: ['speed bird', 'speed birds', 'speedbirds'],
  easy: ['easyjet', 'easy jet', 'ezy', 'easy jets', 'ez'],
  airfrans: ['air france', 'air frans', 'airfrance', 'air franz', 'france', 'unk france'],
  klm: ['k l m', 'kay el em'],
  swiss: ['swiss air', 'swissair'],
  finnair: ['fin air', 'finn air', 'finair'],
  aegean: ['a gene', 'ageing', 'a jean', 'egean', 'a jan', 'ee jee an'],
  qatari: ['qatar', 'cutter e', 'qatar airways'],
  emirates: ['emirate', 'emirates airline'],
  scandinavian: ['scandinavia', 'scandinavian airlines'],
  dolomiti: ['dolomite', 'dolomites', 'dolo mighty'],
  discover: ['discovery', 'discovered'],
  cityair: ['city air', 'city airs', 'cityair'],
  tuijet: ['tui jet', 'tooey jet', 'tui jets', 'tuijet'],
};

const MIN_SCORE = 0.72;

const squash = (s: string) => s.toUpperCase().replace(/\s+/g, '');

function levenshtein(a: string, b: string) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/** Collapse spellings that sound alike, so "Lufthanza" and "Lufthansa" share a key. */
function phonetic(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/ck|q/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/[zx]/g, 's')
    .replace(/y/g, 'i')
    .replace(/w/g, 'v')
    .replace(/(.)\1+/g, '$1')
    .replace(/(?<!^)h/g, '');
}

/** First letter plus consonants: robust against vowels recognisers swap or drop. */
const skeleton = (key: string) => key[0] + key.slice(1).replace(/[aeiou]/g, '');

const closeness = (a: string, b: string) => 1 - levenshtein(a, b) / Math.max(a.length, b.length);

export function similarity(heard: string, target: string) {
  const a = phonetic(heard),
    b = phonetic(target);
  if (!a || !b) return 0;
  let score = closeness(a, b);
  const sa = skeleton(a),
    sb = skeleton(b);
  if (a[0] === b[0] && sa.length >= 3 && sb.length >= 3) score = Math.max(score, 0.95 * closeness(sa, sb));
  // The recogniser appended a word to the designator: "easy jet" for "Easy".
  if (b.length >= 4 && a.startsWith(b)) score = Math.max(score, 0.85);
  return score;
}

/** Characters this token adds to a flight number, if it can continue `so far` towards `id`. */
function idChars(token: string, soFar: string, id: string) {
  const options = [token.toUpperCase()];
  const word = ID_WORDS[token.toLowerCase()];
  if (word) options.push(word);
  return options.find((o) => /^[A-Z0-9]+$/.test(o) && id.startsWith(soFar + o));
}

/** Consume tokens from `from` that spell exactly `id`; return the index after them. */
function parseId(tokens: string[], from: number, id: string) {
  let acc = '',
    i = from;
  while (acc.length < id.length && i < tokens.length) {
    const next = idChars(tokens[i], acc, id);
    if (next === undefined) return;
    acc += next;
    i++;
  }
  return acc === id ? i : undefined;
}

interface Attempt {
  score: number;
  end: number;
}

function attempt(tokens: string[], from: number, ac: Aircraft, norm: (s: string) => string) {
  let best: Attempt | undefined,
    teleSeen = false;
  for (let n = 1; n <= 12 && from + n <= tokens.length; n++)
    if (squash(tokens.slice(from, from + n).join('')) === ac.callsign) {
      best = { score: 1, end: from + n };
      break;
    }
  const tele = norm(ac.tele);
  const targets = [tele, ...(ALIASES[tele] ?? [])];
  for (let n = 1; n <= 4 && from + n <= tokens.length; n++) {
    const words = tokens.slice(from, from + n);
    if (!words.every((w) => /^[a-z]+$/i.test(w))) break;
    const heard = words.join('');
    const score = Math.max(...targets.map((t) => similarity(heard, t)));
    if (score < MIN_SCORE) continue;
    teleSeen = true;
    const end = parseId(tokens, from + n, ac.flightId);
    if (end !== undefined && (!best || score > best.score || (score === best.score && end > best.end)))
      best = { score, end };
  }
  return { best, teleSeen };
}

export interface Found {
  ac: Aircraft;
  /** Words that remain once the callsign is removed. */
  rest: string[];
}

export interface Scan {
  found?: Found;
  /** Several flights fit equally well. */
  ambiguous?: Aircraft[];
  /** The airline was recognised, but no flight number of that airline was. */
  airlineOnly: Aircraft[];
}

/**
 * Look for a callsign at the start of `tokens`, otherwise at the very end
 * ("… cleared to land, Lufthansa one two three").
 */
export function scan(tokens: string[], traffic: Aircraft[], norm: (s: string) => string): Scan {
  const airlineOnly: Aircraft[] = [];
  const pick = (hits: { ac: Aircraft; best: Attempt; from: number }[]): Scan | undefined => {
    if (!hits.length) return;
    const top = Math.max(...hits.map((h) => h.best.score));
    let close = hits.filter((h) => h.best.score >= top - 0.05);
    const longest = Math.max(...close.map((h) => h.best.end));
    close = close.filter((h) => h.best.end === longest);
    if (close.length > 1) return { ambiguous: close.map((h) => h.ac), airlineOnly };
    const [h] = close;
    return {
      found: { ac: h.ac, rest: [...tokens.slice(0, h.from), ...tokens.slice(h.best.end)] },
      airlineOnly,
    };
  };

  const lead = [];
  for (const ac of traffic) {
    const { best, teleSeen } = attempt(tokens, 0, ac, norm);
    if (best) lead.push({ ac, best, from: 0 });
    else if (teleSeen) airlineOnly.push(ac);
  }
  const atStart = pick(lead);
  if (atStart) return atStart;

  const tail = [];
  for (const ac of traffic)
    for (let from = Math.max(1, tokens.length - 12); from < tokens.length; from++) {
      const { best } = attempt(tokens, from, ac, norm);
      if (best && best.end === tokens.length) {
        tail.push({ ac, best, from });
        break;
      }
    }
  return pick(tail) ?? { airlineOnly };
}
