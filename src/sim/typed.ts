import { localActions } from './aerodrome';
import { commandPhrase } from './pilot';
import type { World } from './world';

/** Allow punctuation and spacing differences, but keep every digit of a clearance. */
export function radioText(text: string) {
  return text.toUpperCase().replace(/TAKE-OFF/g, 'TAKEOFF').replace(/FLIGHT LEVEL\s+(?=\d)/g, 'FL')
    .replace(/[,]/g, ' ').replace(/\.$/, '').trim().replace(/\s+/g, ' ');
}

/** Match a full transmission against what the simulator can actually issue.
 * Never infer a different runway, taxi route, frequency or flight from a partial match. */
export function typedClearance(w: World, input: string, selected: string | null) {
  const text = radioText(input);
  const first = text.split(' ')[0];
  const addressed = w.aircraft.find(a => a.callsign === first);
  const ac = addressed ?? w.get(selected);
  if (!ac) return input;
  const body = addressed ? text.slice(first.length + 1) : text;
  const prefix = addressed ? first + ' ' : '';
  if (!body.includes(' ')) return input;
  if (ac.local && w.local) {
    if (ac.vfr && body === 'TURN BASE') return prefix + 'BASE';
    for (const [key] of localActions(ac)) {
      if (radioText(w.local.instruction(ac, key).text) === body) return prefix + key;
    }
  } else {
    const level = /^(CLIMB|DESCEND|MAINTAIN) FL(\d{2,3})$/.exec(body);
    if (level) {
      const fl = Number(level[2]);
      if (commandPhrase(ac, { k: 'fl', fl }, w).text.startsWith(level[1].toLowerCase())) return prefix + 'FL' + fl;
    }
    const to = ac.kind === 'dep' ? 'CTR' : 'TWR';
    if (body.startsWith('CONTACT ') && body === radioText(commandPhrase(ac, { k: 'handoff', to }, w).text)) return prefix + to;
  }
  return input;
}
