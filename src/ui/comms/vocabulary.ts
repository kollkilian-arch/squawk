import { localActions } from '../../sim/aerodrome';
import { spellChars } from '../../sim/phraseology';
import { TAXIWAY_NAMES } from '../../sim/routing';
import type { World } from '../../sim/world';

/**
 * The words the local recogniser may hear: everything the transmission parser in speech.ts understands,
 * plus what the current traffic and aerodrome make valid (airlines, taxiways, fixes, the game's own instructions).
 * Restricting the recogniser to these few hundred words is what keeps "two" from becoming "too"
 * and "Hansaline" from becoming "Hans a line".
 */

/**
 * Phraseology accepted by the parser. Every word must be in the Vosk model's vocabulary, or the model drops it.
 * Words that sound like a digit are left out unless the traffic needs them: "blue" (line) is heard for "two",
 * so it only comes in with a pushback onto a blue line. "Centre" is left out for "center", the spelling taxiways use.
 */
const BASE = `
  zero one two three four five six seven eight nine niner tree fife decimal point
  twenty thirty forty fifty sixty seventy eighty ninety hundred thousand
  alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo
  sierra tango uniform victor whiskey x ray yankee zulu
  munich ground tower apron departure approach arrival center radar contact on frequency
  issue clearance cleared as filed approved approve i f r q n h l s
  pushback push back facing north east south west line
  taxi taxiway to the entry stand holding point via hold short of position continue resume runway left right
  line up and wait for immediate takeoff take off land go around
  initial climb descend maintain flight level altitude feet squawk
  turn fly heading degrees knots speed reduce increase own normal then direct proceed at as published approach
  when airborne vacated after vacating
  please roger wilco thank you thanks goodbye good bye day morning afternoon evening hello hi
  surface wind calm variable gusting heavy super
  orbit make cancel cross number follow behind landing extend base final circuit hand leave touch enter control zone join downwind report change v
`;

/** Telephony designators the recogniser only knows as separate words; callsign.ts matches these spellings. */
const TELEPHONY: Record<string, string> = {
  hansaline: 'hansa line',
  airfrans: 'air france',
  speedbird: 'speed bird',
  eurowings: 'euro wings',
  // The model only knows the English word; "Dolomiti" would be dropped.
  dolomiti: 'dolomite',
  cityair: 'city air',
  tuijet: 'tui jet',
};

/** The game's spelling of a word where the model spells it differently (same pronunciation). */
const MODEL_SPELLING: Record<string, string> = { juliett: 'juliet' };

/** A phrase as the words of the model's vocabulary. */
export const modelWords = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z']+/)
    .filter(Boolean)
    .map((w) => MODEL_SPELLING[w] ?? w);
const words = modelWords;

/** A taxiway, stand or entry name as it is read out: "B12 WEST" → "bravo one two west". */
const spokenName = (name: string) => name.replace(/\b[A-Z]\d*\b|\d+/g, (m) => spellChars(m));

export function telephonyWords(tele: string) {
  const key = tele.toLowerCase().replace(/[^a-z]/g, '');
  return TELEPHONY[key] ?? tele.toLowerCase();
}

/** The recogniser's vocabulary for the next transmission, sorted, with "[unk]" for anything else. */
export function vocabulary(w: World): string[] {
  const out = new Set(words(BASE));
  const add = (s: string) => words(s).forEach((x) => out.add(x));
  for (const ac of w.aircraft) {
    add(telephonyWords(ac.tele));
    if (!ac.local || !w.local) continue;
    // The game's own wording for every instruction this flight can be given now.
    for (const [key] of localActions(ac, w)) {
      try {
        add(w.local.instruction(ac, key).spoken);
      } catch {
        // Some instructions need state (a runway, a stand) the flight does not have yet.
      }
    }
  }
  if (w.local) TAXIWAY_NAMES.forEach((n) => add(spokenName(n)));
  for (const name of w.airspace.fixes.keys()) if (/^[A-Z]{5}$/.test(name)) add(name);
  for (const name of w.airspace.sids.keys()) add(name.replace(/\d.*$/, ''));
  return [...out].sort().concat('[unk]');
}
