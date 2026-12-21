import { localActions, nextContact, unitOf } from '../sim/aerodrome';
import type { TaxiPlan } from '../sim/taxi';
import { parseCommand, type Command } from '../sim/commands';
import { assistance, fullTowerClearance } from '../sim/operations';
import { join } from '../sim/phraseology';
import { atcTransmission, callsignPhrase, unableReason } from '../sim/pilot';
import type { Aircraft } from '../sim/types';
import type { World } from '../sim/world';

export function unavailable(w: World, ac: Aircraft) {
  if (ac.done || ac.control === 'transferred') return 'Flight transferred';
  if (!w.staffed(ac)) return unitOf(ac) + ' is staffed by AI';
  if (!ac.onFrequency && (ac.local || w.local?.linked)) return 'Wait for check-in';
}

export function contactOption(ac: Aircraft, key: string) {
  const follow = nextContact(ac, key);
  if (follow && follow.to !== ac.local!.owner) return follow;
}

export interface Draft {
  action?: string;
  via?: string;
  contact?: boolean;
  radar?: string[];
}

export type Review = { text: string; input: string; plan?: TaxiPlan; commands?: Command[] } | { error: string };

/** Compile the draft again at transmit time. The selection, weather or clearance may have changed. */
export function review(w: World, ac: Aircraft, draft: Draft): Review {
  const blocked = unavailable(w, ac);
  if (blocked) return { error: blocked };
  const key = draft.action;
  if (key) {
    const response = assistance(ac).find(([cmd]) => cmd === key);
    if (response) {
      const text = response[1];
      return { input: key, text: join([callsignPhrase(ac), { text, spoken: text }]).text };
    }
    if (!ac.local || !w.local || !localActions(ac, w).some(([cmd]) => cmd === key))
      return { error: 'Instruction no longer available' };
    const tokens = key.split(' ');
    if (draft.via?.trim()) {
      const route = draft.via.toUpperCase().trim().split(/\s+/);
      if (!['TAXI','ENTRY'].includes(key) || route.some(t => !/^[A-Z0-9]+$/.test(t) || ['APR','GRD','TWR','DEP','APP'].includes(t)))
        return { error: 'Enter taxiway names only' };
      tokens.push('VIA', ...route);
    }
    if (draft.contact) {
      const follow = contactOption(ac, key);
      if (!follow) return { error: 'Transfer unavailable' };
      tokens.push(follow.to);
    }
    const result = w.local.prepare(ac, tokens);
    if (typeof result === 'string') return { error: result };
    const text = join([callsignPhrase(ac), result.instruction]).text;
    return { text, plan: result.plan, input: fullTowerClearance(key) ? result.instruction.text : tokens.join(' ') };
  }
  const input = draft.radar?.filter(Boolean).join(' ');
  if (!input || ac.local) return { error: 'Choose an instruction to preview the radio call.' };
  const { commands, error, callsign } = parseCommand(input);
  if (error || callsign || !commands.length) return { error: error ?? 'Invalid instruction' };
  const has = (kind: typeof commands[number]['k']) => commands.some(c => c.k === kind);
  if (has('goAround') && commands.length > 1) return { error: 'Issue the go-around separately' };
  if (has('hold') && has('ils')) return { error: 'Choose a hold or an approach' };
  const invalid = w.radarError(ac, commands) || commands.map(c => unableReason(ac, c, w)).find(Boolean);
  if (invalid) return { error: invalid };
  return { text: atcTransmission(ac, commands, w).text, input, commands };
}
