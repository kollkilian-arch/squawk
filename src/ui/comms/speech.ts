import { fullTowerClearance } from '../../sim/operations';
import { spellChars } from '../../sim/phraseology';
import { parseCommand } from '../../sim/commands';
import { frequency, isTakeoff, nextContact, localActions } from '../../sim/aerodrome';
import { handoffStation } from '../../sim/pilot';
import type { World } from '../../sim/world';
import type { Aircraft } from '../../sim/types';
import { scan } from './callsign';
import { segmentTaxiways, squash } from '../../sim/routing';

const codes = new Map([...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => [spellChars(c), c]));
for (const [word, c] of Object.entries({
  nine: '9',
  oh: '0',
  tree: '3',
  fife: '5',
  alfa: 'A',
  juliet: 'J',
  xray: 'X',
  wun: '1',
  ait: '8',
  fower: '4',
  whisky: 'W',
  foxtrott: 'F',
  juliett: 'J',
  niner: '9',
}))
  codes.set(word, c);
const small =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const tens = '- - twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/(\d{3})[.,](?=\d{1,3}\b)/g, '$1 decimal ')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\bi l s\b/g, 'ils')
    .replace(/\bq n h\b/g, 'qnh')
    .replace(/\bi f r\b/g, 'ifr')
    .replace(/\bx ray\b/g, 'xray')
    .replace(/\btake off\b/g, 'takeoff')
    // A restricted vocabulary hears the homophone the parser cannot place: "cleared four takeoff".
    .replace(/\bcleared four (?=(?:immediate )?(?:takeoff|departure)\b)/g, 'cleared for ')
    // Dictation slips with one obvious reading: "descent flat level", digits run together ("sevenzero").
    .replace(/\bdescent\b/g, 'descend')
    .replace(/\b(?:flat|fight|flight|light) (?:level|label|lever)\b/g, 'flight level')
    .replace(/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|niner){2,}\b/g, (run) =>
      run.replace(/(zero|one|two|three|four|five|six|seven|eight|niner|nine)(?=.)/g, '$1 '),
    )
    .replace(/\b(\d{1,2})([lr])\b/g, (_, n, side) => n + (side === 'l' ? ' left' : ' right'))
    .replace(
      /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?: (one|two|three|four|five|six|seven|eight|nine))?\b/g,
      (_, t, n) => String(tens.indexOf(t) * 10 + (n ? small.indexOf(n) : 0)),
    )
    .replace(/\b[a-z]+\b/g, (w) => codes.get(w) ?? (small.includes(w) ? String(small.indexOf(w)) : w))
    .replace(/\b(\d+) thousand(?: (\d) hundred)?\b/g, (_, n, h) => String(Number(n) * 1000 + Number(h ?? 0) * 100))
    .replace(/\b(\d+) hundred\b/g, (_, n) => String(Number(n) * 100))
    .replace(/(\d) (?=\d)/g, '$1');
}

const compact = (s: string) => s.toUpperCase().replace(/\s+/g, '');
// Single runways (EDDN 10/28) have no side.
const runway = (n: string, side?: string) => n.padStart(2, '0') + (side ? side[0].toUpperCase() : '');
const actions: Record<string, string> = {
  'issue clearance': 'CLR',
  'cleared as filed': 'CLR',
  'clearance approved': 'CLR',
  'ifr clearance': 'CLR',
  'pushback approved': 'PUSH',
  'push back approved': 'PUSH',
  'approve pushback': 'PUSH',
  'taxi to entry': 'ENTRY',
  'taxi to apron entry': 'ENTRY',
  taxi: 'TAXI',
  'continue taxi': 'TAXI',
  'resume taxi': 'TAXI',
  'taxi to stand': 'TAXI',
  'taxi to holding point': 'TAXI',
  'hold position': 'HOLD',
  'line up and wait': 'LUAW',
  'cleared for takeoff': 'TO',
  'cleared for immediate takeoff': 'ITO',
  'cleared for immediate departure': 'ITO',
  'immediate departure': 'ITO',
  'cleared to land': 'LAND',
  'orbit left': 'ORBITL',
  'orbit right': 'ORBITR',
  'report final': 'REPORT',
  'make short approach': 'SHORTAPP',
  'resume downwind': 'RESUME',
  'continue approach': 'CONTINUE',
  'cross control zone': 'CROSS',
  'extend downwind': 'EXTEND',
  'turn base': 'BASE',
  'turn base report final': 'BASE',
  'cleared for touch and go': 'TGO',
  'cleared touch and go': 'TGO',
  'frequency change approved': 'FCA',
  'squawk 7000 frequency change approved': 'FCA',
  'squawk vfr frequency change approved': 'FCA',
  'go around': 'GA',
  'resume own speed': 'SR',
  'resume normal speed': 'SR',
};
const stations: Record<string, string> = {
  ground: 'GRD',
  tower: 'TWR',
  apron: 'APR',
  departure: 'DEP',
  approach: 'APP',
  arrival: 'APP',
  center: 'CTR',
  centre: 'CTR',
};

function contact(text: string, ac: Aircraft, w: World | undefined, primary: string) {
  const m = text.match(
    /^(?:(?:munich|nuernberg|nuremberg) )?(ground|tower|apron|departure|approach|arrival|center|centre|radar)(?: (?:on |frequency )?(\d{3})(?: (?:decimal|point) )?(\d{1,3}))?$/,
  );
  if (!m) return;
  const to =
    m[1] === 'radar'
      ? ac.local
        ? ac.local.phase === 'AIRBORNE' || isTakeoff(primary)
          ? 'DEP'
          : ac.local.phase === 'MISSED' || primary === 'GA'
            ? 'APP'
            : undefined
        : ac.kind === 'dep'
          ? 'CTR'
          : undefined
      : stations[m[1]];
  if (!to) return;
  if (m[2]) {
    if (!w) return;
    const dest =
      to === 'CTR' || to === 'TWR'
        ? handoffStation(ac, to, w)
        : to === 'APP' || to === 'DEP' || to === 'GRD' || to === 'APR'
          ? frequency(ac, w, to)
          : undefined;
    if (!dest || dest.freq !== m[2] + '.' + m[3].padEnd(3, '0')) return;
  }
  return to;
}

/**
 * A spoken taxi clearance as the words the simulator plans a route from: "TO HOLDING POINT RUNWAY 26R VIA W2 D2".
 * Empty for a bare "taxi to the holding point" (standard routing), undefined if a word is not understood.
 */
export function taxiWords(s: string): string[] | undefined {
  let rest = s.replace(/^(?:continue |resume )?taxi\b ?/, '');
  let hold: string[] = [];
  const h = rest.match(/(?:^| )(?:and )?hold short(?: of)? (.+)$/);
  if (h) {
    rest = rest.slice(0, h.index);
    const rw = h[1].match(/^runway (\d{1,2})(?: (left|right|center))?$/);
    const names = rw ? [] : segmentTaxiways(h[1].split(' '));
    if (!rw && !names?.length) return;
    hold = ['HOLD', 'SHORT', 'OF', ...(rw ? ['RUNWAY', runway(rw[1], rw[2])] : names!)];
  }
  const parts = rest.split(/(?:^| )via(?= |$)/);
  if (parts.length > 2) return;
  const [head, tail] = parts;
  const via = tail === undefined ? undefined : segmentTaxiways(tail.split(' '));
  if (tail !== undefined && !via) return;
  let dest: string[] = [];
  const text = head.replace(/^to /, '').replace(/^the /, '').trim();
  let m: RegExpMatchArray | null;
  if (!text) dest = [];
  else if ((m = text.match(/^(?:apron )?entry(?: (.+))?$/))) dest = m[1] ? ['TO', 'ENTRY', squash(m[1])] : [];
  else if ((m = text.match(/^holding point(?: (?:runway (\d{1,2})(?: (left|right|center))?|(.+?)(?: runway (\d{1,2})(?: (left|right|center))?)?))?$/))) {
    const point = m[3] ? squash(m[3]) : '';
    const rwy = m[1] ? runway(m[1], m[2]) : m[4] ? runway(m[4], m[5]) : '';
    dest = point || rwy ? ['TO', 'HOLDING', 'POINT', ...(point ? [point] : []), ...(rwy ? ['RUNWAY', rwy] : [])] : [];
  } else if ((m = text.match(/^runway (\d{1,2})(?: (left|right|center))?$/))) dest = ['TO', 'RUNWAY', runway(m[1], m[2])];
  else if ((m = text.match(/^stand (.+)$/))) dest = ['TO', 'STAND', squash(m[1])];
  else if (tail === undefined) {
    // "taxi W2 D2": just the taxiways.
    const names = segmentTaxiways(text.split(' '));
    if (!names) return;
    return [...['VIA'], ...names, ...hold];
  } else return;
  return [...dest, ...(via?.length ? ['VIA', ...via] : []), ...hold];
}

/** Why the last spoken taxi clearance could not be planned (shown with the rejection). */
let taxiProblem = '';

function taxi(s: string, ac: Aircraft, w: World | undefined) {
  const f = ac.local;
  const words = taxiWords(s);
  if (!f || !w?.local || !words?.length) return;
  const plan = w.local.plan(ac, 'TAXI', words);
  if (typeof plan === 'string') {
    taxiProblem = plan;
    return;
  }
  const cmd = plan.after ? 'ENTRY' : 'TAXI';
  if (!localActions(ac).some(([key]) => key === cmd)) return;
  return [cmd, ...words].join(' ');
}

function localInstruction(s: string, ac: Aircraft, w?: World) {
  const f = ac.local;
  if (f && w && s.startsWith('taxi ') && taxiWords(s)?.length) return taxi(s, ac, w);
  if (f && w?.local) {
    for (const [key] of localActions(ac, w)) {
      if (!/^(JOIN|TO|ITO|CROSS|CANCEL|FOLLOW |BEHIND )/.test(key)) continue;
      const expected = normalize(w.local.instruction(ac, key).spoken);
      if (s === expected || (key === 'JOIN' && s === expected.replace(/ qnh \d+/, ''))) return key;
    }
  }
  const rw = s.match(/^runway (\d{1,2})(?: (left|right))? (.+)$/) ?? s.match(/^(.+) runway (\d{1,2})(?: (left|right))?$/);
  if (rw) {
    const first = s.startsWith('runway ');
    if (runway(rw[first ? 1 : 2], rw[first ? 2 : 3]) !== ac.expectedRunway) return;
    s = rw[first ? 3 : 1];
  }
  if (Object.hasOwn(actions, s)) return actions[s];
  if (!f) return;
  if (f.phase === 'REQUEST' && s.startsWith('cleared to ')) {
    const m = s.match(
      /^cleared to (.+?) departure runway (\d{1,2})(?: (left|right))? (?:initial )?climb (?:to )?(?:flight level |fl ?)(\d+) squawk (\d{4})$/,
    );
    if (
      m &&
      compact(m[1].replace(' via ', ' ')) === ac.dest + ac.sid &&
      runway(m[2], m[3]) === ac.expectedRunway &&
      Number(m[4]) === ac.clearedFL &&
      m[5] === ac.squawk
    )
      return 'CLR';
  }
  if (f.phase === 'VFRIN' && ac.vfr && !ac.vfr.exit && w?.local) {
    const expected = normalize(w.local.instruction(ac, 'JOIN').spoken);
    const entry = expected.split(' qnh ')[0];
    const downwind = expected.match(/join (?:right|left) downwind/)?.[0];
    if (s.replace('enter the control zone', 'enter control zone') === entry || s === downwind || s === 'join downwind') return 'JOIN';
  }
  if (f.phase === 'STAND' && w && s.startsWith('pushback approved ')) {
    const expected = normalize(w.local!.instruction(ac, 'PUSH').spoken);
    if (expected === s || expected.replace(/ (?:blue|orange) line$/, '') === s) return 'PUSH';
  }
}

// Match complete clauses from the front. "And" is optional between clauses,
// but remains part of "climb and maintain" and "line up and wait".
function radar(s: string, w?: World) {
  const out: string[] = [];
  while (s) {
    let m: RegExpMatchArray | null;
    if ((m = s.match(/^(?:turn |fly )?(?:(left|right) )?(?:to )?heading (\d{1,3})(?: degrees)?\b/))) {
      out.push((m[1] ? m[1][0].toUpperCase() : 'H') + m[2].padStart(3, '0'));
    } else if ((m = s.match(/^maintain (\d{3}) (?:knots|kt)\b/))) {
      out.push('S' + m[1]);
    } else if (
      (m = s.match(
        /^(?:climb |descend |maintain )?(?:and maintain |to )?(?:altitude )?(flight level |fl ?)?(\d{2,5})(?: feet| ft)?(?: qnh (\d{3,4}))?\b/,
      ))
    ) {
      if ((!m[1] && (m[2].length < 4 || /^\d+$/.test(m[0]))) || (m[3] && Number(m[3]) !== w?.qnh)) return;
      out.push((m[1] ? 'FL' : 'A') + m[2]);
    } else if ((m = s.match(/^(?:(?:reduce|increase|maintain) (?:speed )?|speed )(?:to )?(\d{3})(?: knots| kt)?\b/))) {
      out.push('S' + m[1]);
    } else if ((m = s.match(/^resume (?:own|normal) speed\b/))) {
      out.push('SR');
    } else if ((m = s.match(/^(?:cleared (?:for )?(?:the )?)?ils (?:approach )?(?:runway )?(\d{1,2})(?: (left|right))?(?: approach)?\b/))) {
      out.push('ILS' + runway(m[1], m[2]));
    } else if ((m = s.match(/^(?:proceed )?(direct|hold at) (?:to )?((?:[A-Z] ){1,5}[A-Z0-9]+|[a-zA-Z0-9]+)(?: as published)?\b/))) {
      out.push((m[1] === 'direct' ? 'D ' : 'HOLD ') + compact(m[2]));
    } else return;
    s = s.slice(m[0].length).trimStart();
    if (s === 'and' || s === 'then') return;
    s = s.replace(/^(?:and |then )/, '');
  }
  const cmd = out.join(' ');
  const p = parseCommand(cmd);
  if (
    p.error ||
    p.commands.filter((c) => ['speed', 'speedResume'].includes(c.k)).length > 1 ||
    p.commands.filter((c) => ['direct', 'heading', 'hold'].includes(c.k)).length > 1
  )
    return;
  return cmd;
}

// Courtesy words and controller identification that carry no instruction.
const STATION = 'ground|tower|apron|departure|approach|arrival|radar|center|centre';
const WIND =
  /\b(?:surface )?wind (?:calm|(?:variable|\d{3})(?: degrees)?(?: at)? \d{1,3}(?: gusting \d{1,3})? (?:knots|kt))\b/g;
const COURTESY =
  /\b(?:please|roger|wilco|thank you|thanks|goodbye|good bye|bye|good (?:day|morning|afternoon|evening)|hello|hi)\b/g;
const INSTRUCTION_START =
  'cleared|immediate|runway|line|hold|taxi|push|pushback|turn|climb|descend|maintain|fly|direct|heading|speed|reduce|increase|resume|proceed|go|ils|continue|enter|join|orbit|make|cross|cancel|number|behind|extend|squawk|frequency';

const tidy = (s: string) => s.replace(WIND, ' ').replace(COURTESY, ' ').replace(/\s+/g, ' ').trim();

function identification(s: string) {
  return s
    .replace(new RegExp(`^(?:munich|nuernberg|nuremberg)(?: (?:${STATION}))? ?`), '')
    .replace(new RegExp(`^(?:${STATION}) (?=(?:${INSTRUCTION_START})\\b)`), '')
    .replace(/^(?:heavy|super) /, '');
}

export interface Heard {
  /** Simulator command, when the transmission was understood. */
  cmd?: string;
  /** The transcript that was interpreted. */
  text: string;
  /** Why nothing was sent. */
  reason?: string;
}

function instruction(ac: Aircraft, rest: string, w?: World) {
  const radio = rest.match(/^(?:(.+?) (?:and |then )?)?contact (.+)$/);
  let body = radio ? (radio[1] ?? '') : rest;
  const condition = body.match(/ (?:and )?(when airborne|when vacated|after vacating|at the holding point|at entry [A-Za-z] ?\d)$/);
  if (condition) body = body.slice(0, -condition[0].length);
  let primary = '';
  if (body) {
    const command = localInstruction(body, ac, w) ?? (!ac.local ? radar(body, w) : undefined);
    if (!command) return;
    if (ac.local && w?.local && w.ops?.realism === 'expert' && fullTowerClearance(command)) {
      if (!localActions(ac).some(([key]) => key === command)) return;
      const expected = w.local.instruction(ac, command);
      if (radio || condition || body !== normalize(expected.spoken)) return;
      return ac.callsign + ' ' + expected.text;
    }
    primary = command;
  }
  if (!radio) return primary && !condition ? ac.callsign + ' ' + primary : undefined;
  const to = contact(radio[2], ac, w, primary);
  if (!to) return;
  if (primary && ac.local) {
    const follow = nextContact(ac, primary.split(' ')[0]);
    if (!follow || follow.to !== to) return;
    if (condition && compact(condition[1].replace('after vacating', 'when vacated')) !== compact(follow.when)) return;
  } else if (condition || (primary && !['TWR', 'CTR'].includes(to))) return;
  return [ac.callsign, primary, to].filter(Boolean).join(' ');
}

function interpret(text: string, traffic: Aircraft[], selected: string | null, w?: World): Heard {
  const words = tidy(normalize(text));
  const { found, ambiguous, airlineOnly } = scan(words.split(' ').filter(Boolean), traffic, normalize);
  if (ambiguous) return { text, reason: 'Callsign is ambiguous · ' + ambiguous.map((a) => a.callsign).join(' or ') };
  const ac = found?.ac ?? traffic.find((a) => a.id === selected);
  if (!ac) {
    return {
      text,
      reason: airlineOnly.length
        ? 'Flight number not recognised · active: ' + airlineOnly.map((a) => a.callsign).join(', ')
        : 'No flight addressed · say its callsign or select it first',
    };
  }
  taxiProblem = '';
  const cmd = instruction(ac, identification(found ? found.rest.join(' ') : words), w);
  if (cmd) return { text, cmd };
  if (taxiProblem) return { text, reason: taxiProblem };
  const wrong = !found && airlineOnly.length ? 'Flight number not recognised · active: ' + airlineOnly.map((a) => a.callsign).join(', ') : '';
  return { text, reason: wrong || 'Not understood for ' + ac.callsign + ' · check phraseology, runway and frequency' };
}

/**
 * While a taxi clearance is being spoken: which flight it is for and the route words heard so far.
 * `words` is undefined while the last taxiway is only partly recognised.
 */
export function spokenTaxi(text: string, traffic: Aircraft[], selected: string | null) {
  const words = tidy(normalize(text));
  const { found } = scan(words.split(' ').filter(Boolean), traffic, normalize);
  const ac = found?.ac ?? traffic.find((a) => a.id === selected);
  if (!ac?.local) return;
  const rest = identification(found ? found.rest.join(' ') : words).replace(/ (?:and )?(?:at entry|contact)\b.*$/, '');
  if (!/^(?:continue |resume )?taxi\b/.test(rest)) return;
  return { ac, words: taxiWords(rest) };
}

/**
 * Interpret one transmission, trying the recogniser's alternative transcripts in order.
 * The parse is all-or-nothing: nothing is sent unless the whole transmission is understood.
 */
export function hear(texts: string[], traffic: Aircraft[], selected: string | null, w?: World): Heard {
  const first = interpret(texts[0] ?? '', traffic, selected, w);
  if (first.cmd) return first;
  for (const text of texts.slice(1)) {
    const next = interpret(text, traffic, selected, w);
    if (next.cmd) return next;
  }
  return first;
}

/** Parse the entire transmission before sending any part to the simulator. */
export function spokenCommand(text: string, traffic: Aircraft[], selected: string | null, w?: World) {
  return hear([text], traffic, selected, w).cmd;
}

interface Recognizer {
  lang: string;
  maxAlternatives: number;
  continuous: boolean;
  interimResults: boolean;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
}
type Factory = new () => Recognizer;

/** Other readings of the same transmission: one segment swapped for its next-best hypothesis. */
function rankedAlternatives(finals: SpeechRecognitionResult[], best: string) {
  const heard = finals.map((r) => r[0].transcript.trim());
  const out = new Set<string>();
  finals.forEach((r, i) => {
    for (let k = 1; k < Math.min(r.length ?? 1, 5); k++) {
      const text = heard.map((t, j) => (j === i ? r[k].transcript.trim() : t)).join(' ').trim();
      if (text && text !== best) out.add(text);
    }
  });
  return [...out].slice(0, 12);
}

/** A push-to-talk recogniser: the browser's own (Web Speech) or the local Vosk one. */
export interface Listener {
  readonly active: boolean;
  start(status: (s: string) => void, complete: (text: string, alternatives: string[]) => void, interim?: (text: string) => void): void;
  cancel(): void;
  release(): void;
}

export class PushToTalk implements Listener {
  private cancelCurrent?: () => void;
  private releaseCurrent?: () => void;
  get active() {
    return !!this.cancelCurrent;
  }
  cancel() {
    this.cancelCurrent?.();
  }
  release() {
    this.releaseCurrent?.();
  }

  start(status: (s: string) => void, complete: (text: string, alternatives: string[]) => void, interim?: (text: string) => void) {
    if (this.active) return;
    const browser = window as Window & { SpeechRecognition?: Factory; webkitSpeechRecognition?: Factory };
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Speech) {
      status('Speech unavailable in this browser. Type a command.');
      return;
    }
    const mic = new Speech();
    let incomplete = false;
    let released = false,
      ended = false,
      final = '',
      alternatives: string[] = [],
      timer = 0;
    const reset = () => {
      window.clearTimeout(timer);
      this.cancelCurrent = this.releaseCurrent = undefined;
      mic.onresult = mic.onerror = mic.onend = () => {};
    };
    const finish = () => {
      if (!released || !ended) return;
      reset();
      if (incomplete) status('Incomplete transmission. Try again.');
      else if (final) complete(final, alternatives);
      else status('No speech recognized. Try again.');
    };
    this.cancelCurrent = () => {
      reset();
      mic.abort();
      status('');
    };
    this.releaseCurrent = () => {
      if (released) return;
      released = true;
      if (ended) {
        finish();
        return;
      }
      status('Transcribing…');
      timer = window.setTimeout(() => {
        this.cancel();
        status('Speech timed out. Try again.');
      }, 8000);
      mic.stop();
    };
    mic.lang = 'en-US';
    mic.maxAlternatives = 5;
    mic.continuous = true;
    mic.interimResults = true;
    mic.onresult = (e) => {
      const results = Array.from(e.results);
      incomplete = results.some((r) => !r.isFinal && r[0].transcript.trim());
      const finals = results.filter((r) => r.isFinal);
      final = finals
        .map((r) => r[0].transcript)
        .join(' ')
        .trim();
      alternatives = rankedAlternatives(finals, final);
      const heard = results.map((r) => r[0].transcript).join(' ');
      status(heard);
      interim?.(heard);
    };
    mic.onerror = (e) => {
      reset();
      status(e.error.includes('not-allowed') ? 'Microphone blocked. Allow microphone access.' : 'Speech unavailable · ' + e.error);
    };
    mic.onend = () => {
      ended = true;
      finish();
    };
    status('Listening… release Space to send');
    try {
      mic.start();
    } catch {
      reset();
      status('Could not start speech recognition.');
    }
  }
}
