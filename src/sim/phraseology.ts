/** ICAO radiotelephony: written (log) and spoken (TTS) forms. */

const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
const ALPHABET: Record<string, string> = {
  A: 'alpha', B: 'bravo', C: 'charlie', D: 'delta', E: 'echo', F: 'foxtrot', G: 'golf', H: 'hotel',
  I: 'india', J: 'juliett', K: 'kilo', L: 'lima', M: 'mike', N: 'november', O: 'oscar', P: 'papa',
  Q: 'quebec', R: 'romeo', S: 'sierra', T: 'tango', U: 'uniform', V: 'victor', W: 'whiskey',
  X: 'x-ray', Y: 'yankee', Z: 'zulu',
};

export interface Phrase {
  text: string;
  spoken: string;
}

export function spellChars(s: string): string {
  return [...s.toUpperCase()]
    .map((c) => (c >= '0' && c <= '9' ? DIGITS[Number(c)] : ALPHABET[c] ?? c))
    .join(' ');
}

export function spokenDigits(n: number | string, pad = 0): string {
  return spellChars(String(n).padStart(pad, '0'));
}

export function spokenCallsign(tele: string, flightId: string): string {
  return `${tele} ${spellChars(flightId)}`;
}

/** 5000 → "five thousand", 4500 → "four thousand five hundred", 12000 → "one two thousand". */
export function spokenAltitude(ft: number): string {
  const th = Math.floor(ft / 1000);
  const hu = Math.round((ft % 1000) / 100);
  const parts: string[] = [];
  if (th > 0) parts.push(`${th >= 10 ? spokenDigits(th) : DIGITS[th]} thousand`);
  if (hu > 0) parts.push(`${DIGITS[hu]} hundred`);
  return parts.join(' ') + ' feet';
}

export function spokenFL(fl: number): string {
  if (fl % 100 === 0) return `flight level ${DIGITS[fl / 100]} hundred`;
  return `flight level ${spokenDigits(fl)}`;
}

export function spokenRunway(rwy: string): string {
  const num = rwy.slice(0, 2);
  const side = rwy.slice(2);
  const sideWord = side === 'L' ? ' left' : side === 'R' ? ' right' : side === 'C' ? ' center' : '';
  return `${spokenDigits(num)}${sideWord}`;
}

export function spokenFrequency(f: string): string {
  const [a, b] = f.split('.');
  return `${spokenDigits(a)} decimal ${spokenDigits(b)}`;
}

export function spokenFix(fix: string): string {
  return /\d/.test(fix) ? spellChars(fix) : fix.charAt(0) + fix.slice(1).toLowerCase();
}

export function join(parts: Phrase[], sep = ', '): Phrase {
  return { text: parts.map((p) => p.text).join(sep), spoken: parts.map((p) => p.spoken).join(sep) };
}
