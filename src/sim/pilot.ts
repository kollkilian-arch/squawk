import { altFromFL, flFromAlt, magToTrue, sidLabel, type Airspace, type Station } from './airspace';
import type { Command } from './commands';
import {
  join,
  spokenAltitude,
  spokenCallsign,
  spokenDigits,
  spokenFix,
  spokenFL,
  spokenFrequency,
  spokenRunway,
  spellChars,
  type Phrase,
} from './phraseology';
import { holdAt } from './aircraft';
import { dist } from './geo';
import type { Aircraft } from './types';

export interface PilotContext {
  airspace: Airspace;
  qnh: number;
  time: number;
  arrivalRunways: string[];
}

export function callsignPhrase(ac: Aircraft): Phrase {
  return { text: ac.callsign, spoken: spokenCallsign(ac.tele, ac.flightId) };
}

function altitudePhrase(ac: Aircraft, cmd: Command & ({ k: 'altitude' } | { k: 'fl' }), ctx: PilotContext): Phrase {
  const target = cmd.k === 'fl' ? altFromFL(cmd.fl, ctx.qnh) : cmd.ft;
  const verb = target > ac.alt + 50 ? 'climb' : target < ac.alt - 50 ? 'descend' : 'maintain';
  if (cmd.k === 'fl') {
    return { text: `${verb} FL${String(cmd.fl).padStart(3, '0')}`, spoken: `${verb} ${spokenFL(cmd.fl)}` };
  }
  return {
    text: `${verb} altitude ${cmd.ft} ft QNH ${ctx.qnh}`,
    spoken: `${verb} altitude ${spokenAltitude(cmd.ft)}, QNH ${spokenDigits(ctx.qnh)}`,
  };
}

/** The instruction as the controller says it (also reused for the readback). */
export function commandPhrase(ac: Aircraft, cmd: Command, ctx: PilotContext): Phrase {
  switch (cmd.k) {
    case 'heading': {
      const h = String(cmd.hdg).padStart(3, '0');
      const pre = cmd.turn === 'L' ? 'turn left ' : cmd.turn === 'R' ? 'turn right ' : 'fly ';
      return { text: `${pre}heading ${h}`, spoken: `${pre}heading ${spokenDigits(h)}` };
    }
    case 'altitude':
    case 'fl':
      return altitudePhrase(ac, cmd, ctx);
    case 'speed': {
      const verb = cmd.kt < ac.ias - 3 ? 'reduce speed' : cmd.kt > ac.ias + 3 ? 'increase speed' : 'maintain speed';
      return { text: `${verb} ${cmd.kt} kt`, spoken: `${verb} ${spokenDigits(cmd.kt)} knots` };
    }
    case 'speedResume':
      return { text: 'resume normal speed', spoken: 'resume normal speed' };
    case 'direct':
      return { text: `proceed direct ${cmd.fix}`, spoken: `proceed direct ${spokenFix(cmd.fix)}` };
    case 'hold': {
      const h = ctx.airspace.holds.get(cmd.fix);
      const how = h ? 'as published' : 'right hand pattern';
      return { text: `hold at ${cmd.fix} ${how}`, spoken: `hold at ${spokenFix(cmd.fix)} ${how}` };
    }
    case 'ils':
      return { text: `cleared ILS approach runway ${cmd.rwy}`, spoken: `cleared I L S approach runway ${spokenRunway(cmd.rwy)}` };
    case 'handoff': {
      const st = handoffStation(ac, cmd.to, ctx);
      return { text: `contact ${st.callsign} ${st.freq}`, spoken: `contact ${st.callsign} ${spokenFrequency(st.freq)}` };
    }
    case 'goAround':
      return { text: 'go around', spoken: 'go around' };
  }
}

/** The pilot's readback of one instruction (mostly identical to the instruction). */
export function readbackPhrase(ac: Aircraft, cmd: Command, ctx: PilotContext): Phrase {
  if (cmd.k === 'handoff') {
    const st = handoffStation(ac, cmd.to, ctx);
    const unit = st.callsign.split(' ').slice(1).join(' ') || st.callsign;
    return { text: `${unit} ${st.freq}, goodbye`, spoken: `${unit} ${spokenFrequency(st.freq)}, goodbye` };
  }
  return commandPhrase(ac, cmd, ctx);
}

export function atcTransmission(ac: Aircraft, cmds: Command[], ctx: PilotContext): Phrase {
  return join([callsignPhrase(ac), ...cmds.map((c) => commandPhrase(ac, c, ctx))]);
}

/** Center only accepts departures this far out (clear of the terminal traffic). */
export const CTR_MIN_NM = 15;

/** The player's own position as the pilot calls it: Arrival for arrivals, the SID's Radar sector for departures. */
export function playerStation(ac: Aircraft, ctx: PilotContext): Station {
  if (ac.kind === 'dep' && ac.sid) {
    const sid = ctx.airspace.sids.get(ac.sid);
    if (sid) return ctx.airspace.stations.departure[sid.sector];
  }
  return ctx.airspace.stations.approach;
}

/** Errors the controller would notice before transmitting (unknown fix, runway not in use…). */
export function preflightError(ac: Aircraft, cmd: Command, ctx: PilotContext, all: Command[] = []): string | null {
  switch (cmd.k) {
    case 'direct':
    case 'hold':
      return ctx.airspace.fixes.has(cmd.fix) ? null : `Unknown fix ${cmd.fix}`;
    case 'ils':
      if (ac.kind === 'dep') return `${ac.callsign} is a departure`;
      if (!ctx.airspace.runways.has(cmd.rwy)) return `Unknown runway ${cmd.rwy}`;
      return ctx.arrivalRunways.includes(cmd.rwy) ? null : `Runway ${cmd.rwy} is not in use for arrivals`;
    case 'handoff':
      if (cmd.to === 'CTR') {
        if (ac.kind !== 'dep') return 'Center only takes departures: hand arrivals to Tower (TWR)';
        const d = dist(ac.pos, { x: 0, y: 0 });
        return d < CTR_MIN_NM ? `Center will not accept yet: ${d.toFixed(0)} NM from the airport (min ${CTR_MIN_NM})` : null;
      }
      if (ac.kind === 'dep') return 'Departures are handed to Center (CTR), not Tower';
      return ac.approach || all.some((c) => c.k === 'ils') ? null : 'Tower will not accept: aircraft is not cleared for an approach';
    case 'goAround':
      return ac.approach ? null : 'Aircraft is not on an approach';
    default:
      return null;
  }
}

/** Pilot-side check: returns a reason to say "unable", or null. */
export function unableReason(ac: Aircraft, cmd: Command, ctx: PilotContext): string | null {
  if (cmd.k === 'speed') {
    const high = flFromAlt(ac.alt, ctx.qnh) > 100;
    const min = ac.approach?.locEstablished ? ac.type.app + 10 : high ? ac.type.minHigh : ac.type.minLow;
    if (cmd.kt < min) return `unable speed ${cmd.kt} kt, minimum ${min}`;
    if (cmd.kt > 340) return `unable speed ${cmd.kt} kt`;
  }
  return null;
}

export function applyCommand(ac: Aircraft, cmd: Command, ctx: PilotContext): void {
  switch (cmd.k) {
    case 'heading':
      if (ac.approach?.locCaptured) ac.approach = null; // vectored off the localizer
      cancelSidSpeeds(ac); // published SID speed limits end when vectored off the SID
      ac.lateral = { kind: 'heading', heading: magToTrue(ctx.airspace, cmd.hdg), turn: cmd.turn };
      ac.assignedHeadingMag = cmd.hdg;
      break;
    case 'altitude':
      if (ac.approach?.gsCaptured) breakApproach(ac);
      ac.clearedAlt = cmd.ft;
      ac.clearedIsFL = false;
      ac.clearedFL = null;
      break;
    case 'fl':
      if (ac.approach?.gsCaptured) breakApproach(ac);
      ac.clearedAlt = altFromFL(cmd.fl, ctx.qnh);
      ac.clearedIsFL = true;
      ac.clearedFL = cmd.fl;
      break;
    case 'speed':
      ac.assignedSpeed = cmd.kt;
      cancelSidSpeeds(ac);
      ac.speedLimit = null;
      break;
    case 'speedResume':
      ac.assignedSpeed = null;
      cancelSidSpeeds(ac);
      ac.speedLimit = null;
      break;
    case 'direct':
      if (ac.approach?.locCaptured) ac.approach = null;
      ac.lateral = { kind: 'direct', fix: cmd.fix };
      ac.assignedHeadingMag = null;
      break;
    case 'hold':
      if (ac.approach?.locCaptured) ac.approach = null;
      ac.lateral = holdAt(ctx.airspace, cmd.fix, 'toFix');
      ac.assignedHeadingMag = null;
      break;
    case 'ils':
      ac.approach = { runway: cmd.rwy, locCaptured: false, locEstablished: false, gsCaptured: false };
      break;
    case 'handoff':
      ac.control = 'transferred';
      ac.onFrequency = false;
      ac.transferredAt = ctx.time;
      break;
    case 'goAround':
      if (ac.approach) startMissedApproach(ac, ctx); // already going around: nothing to do
      break;
  }
}

function cancelSidSpeeds(ac: Aircraft) {
  if (!ac.sidSpeeds) return;
  ac.sidSpeeds = false;
  ac.speedLimit = null;
}

/** SID speed limit in force: MAX IAS of the next restricted leg still ahead on the SID (null = none). */
export function sidSpeedLimit(ac: Aircraft, ctx: PilotContext): number | null {
  const sid = ac.sid ? ctx.airspace.sids.get(ac.sid) : undefined;
  if (!sid) return null;
  const lat = ac.lateral;
  let from: number;
  if (lat.kind === 'route') from = lat.index;
  else if (lat.kind === 'direct') from = sid.legs.findIndex((l) => l.fix === lat.fix);
  else return null;
  if (from < 0) return null;
  for (let i = from; i < sid.legs.length; i++) if (sid.legs[i].maxIas) return sid.legs[i].maxIas!;
  return null;
}

function breakApproach(ac: Aircraft) {
  ac.approach = null;
  ac.lateral = { kind: 'heading', heading: ac.hdg };
}

/** Published missed approach: straight ahead to the turn point, turn direct to the MAHF climbing, then hold there. */
export function startMissedApproach(ac: Aircraft, ctx: PilotContext): void {
  const rwy = ac.approach ? ctx.airspace.runways.get(ac.approach.runway) : undefined;
  ac.lateral = rwy
    ? { kind: 'missed', heading: rwy.course, ...rwy.missed }
    : { kind: 'heading', heading: ac.hdg };
  ac.approach = null;
  // Keep the clean-up speed through the turn and hold until ATC assigns a speed.
  ac.speedLimit = Math.max(200, ac.type.minLow);
  ac.clearedAlt = rwy?.missed.alt ?? 5000;
  ac.clearedIsFL = false;
  ac.clearedFL = null;
  ac.assignedSpeed = null;
  ac.assignedHeadingMag = null;
}

export function initialCall(ac: Aircraft, ctx: PilotContext, atis: string): Phrase {
  const cs = playerStation(ac, ctx).callsign;
  const station = { text: cs, spoken: cs };
  const altNow = levelPhrase(ac.alt, ctx);
  const parts: Phrase[] = [station, callsignPhrase(ac)];
  if (ac.kind === 'dep' && ac.sid) {
    const sid = sidLabel(ac.sid);
    const cl = ac.clearedFL !== null ? levelPhraseFL(ac.clearedFL) : levelPhrase(ac.clearedAlt, ctx);
    parts.push({ text: sid, spoken: spokenSid(sid) });
    parts.push({ text: `passing ${altNow.text} climbing ${cl.text}`, spoken: `passing ${altNow.spoken}, climbing ${cl.spoken}` });
    return join(parts);
  }
  if (Math.abs(ac.clearedAlt - ac.alt) > 200) {
    const cl = ac.clearedIsFL && ac.clearedFL !== null ? levelPhraseFL(ac.clearedFL) : levelPhrase(ac.clearedAlt, ctx);
    const verb = ac.clearedAlt < ac.alt ? 'descending' : 'climbing';
    parts.push({ text: `${altNow.text} ${verb} ${cl.text}`, spoken: `${altNow.spoken} ${verb} ${cl.spoken}` });
  } else {
    parts.push(altNow);
  }
  parts.push({ text: `information ${atis}`, spoken: `information ${spellChars(atis)}` });
  return join(parts);
}

/** "GIVMI 6S" → "GIVMI six sierra". */
export function spokenSid(label: string): string {
  const [fix, code] = label.split(' ');
  if (!code) return spokenFix(fix);
  return `${spokenFix(fix)} ${spokenDigits(code.slice(0, -1))} ${spellChars(code.slice(-1))}`;
}

function levelPhraseFL(fl: number): Phrase {
  return { text: `FL${String(fl).padStart(3, '0')}`, spoken: spokenFL(fl) };
}

function levelPhrase(alt: number, ctx: PilotContext): Phrase {
  if (alt > ctx.airspace.transitionAltitude + 500) return levelPhraseFL(Math.round(flFromAlt(alt, ctx.qnh) / 10) * 10);
  const a = Math.round(alt / 100) * 100;
  return { text: `${a} ft`, spoken: spokenAltitude(a) };
}

export function goAroundCall(ac: Aircraft, reason: string, ctx: PilotContext): Phrase {
  const cs = ctx.airspace.stations.approach.callsign;
  const alt = ac.clearedAlt;
  const fix = ac.lateral.kind === 'missed' ? ` via ${ac.lateral.fix}` : '';
  return join([
    { text: cs, spoken: cs },
    callsignPhrase(ac),
    { text: `going around (${reason}), climbing ${alt} ft${fix}`, spoken: `going around, climbing ${spokenAltitude(alt)}` },
  ]);
}

/** Who the aircraft is handed to: the Tower of its runway (N/S frequencies differ) or Center. */
export function handoffStation(ac: Aircraft, to: 'TWR' | 'CTR', ctx: PilotContext) {
  if (to === 'CTR') return ctx.airspace.stations.center;
  const rwy = ctx.airspace.runways.get(ac.approach?.runway ?? ac.expectedRunway);
  return rwy?.tower ?? { callsign: `${ctx.airspace.name} Tower`, freq: '118.705' };
}
