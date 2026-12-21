import { landingTraffic, localActions, nextContact } from './aerodrome';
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
    if (body.startsWith('BEHIND ') && ac.local.phase === 'SHORT') {
      const lead = landingTraffic(w, ac);
      if (lead) {
        const description = body.replace(/^BEHIND THE LANDING /, 'BEHIND LANDING ').replace(' ON SHORT FINAL ', ' ');
        const type = lead.type.icao;
        const names = [type];
        if (/^A[23]/.test(type)) names.push('AIRBUS ' + type);
        if (names.some(name => description === 'BEHIND LANDING ' + name + ' LINE UP RUNWAY ' + ac.expectedRunway + ' AND WAIT BEHIND'))
          return prefix + 'BEHIND ' + lead.callsign + ' LUAW';
      }
    }
    if (ac.vfr && body === 'CROSS CTR') return prefix + 'CROSS';
    if (ac.vfr && body === 'TURN BASE') return prefix + 'BASE';
    for (const [key] of localActions(ac, w)) {
      const primary = radioText(w.local.instruction(ac, key).text);
      if (primary === body) return prefix + key;
      const follow = nextContact(ac, key);
      if (follow && body.startsWith(primary + ' ')) {
        const combined = w.local.prepare(ac, [key, follow.to]);
        if (typeof combined !== 'string' && radioText(combined.instruction.text) === body)
          return prefix + key + ' ' + follow.to;
      }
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
