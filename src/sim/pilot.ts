import { runwayFrame, altFromFL, flFromAlt, magToTrue, sidLabel, type Airspace, type Station } from './airspace';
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
  const say = (text: string) => ({ text, spoken: text.toLowerCase() });
  switch (cmd.k) {
    case 'limit': return say(cmd.clean ? 'reduce to minimum clean speed' : 'maintain maximum speed');
    case 'cross': return say('cross '+cmd.fix+' at or '+(cmd.above?'above ':'below ')+cmd.level);
    case 'discretion': return say("descend at pilot's discretion");
    case 'miles': return say('approximately '+cmd.nm+' track miles to touchdown');
    case 'eat': return say('expect approach at '+cmd.time);
    case 'expect': return say('expect ILS approach runway '+cmd.rwy);
    case 'cancel': return say('cancel approach clearance, climb to '+cmd.ft+' feet');
    case 'expedite': return say('expedite '+(cmd.up?'climb':'descent')+' through FL'+cmd.fl);
    case 'heading': {
      const h = String(cmd.hdg).padStart(3, '0');
      if (cmd.after || cmd.urgent) return say((cmd.after?'after passing '+cmd.after+' feet, ':'')+'turn '+(cmd.urgent?'immediately ':'')+(cmd.turn==='L'?'left':'right')+' heading '+h);
      const pre = cmd.turn === 'L' ? 'turn left ' : cmd.turn === 'R' ? 'turn right ' : 'fly ';
      return { text: `${pre}heading ${h}`, spoken: `${pre}heading ${spokenDigits(h)}` };
    }
    case 'altitude':
    case 'fl':
      return altitudePhrase(ac, cmd, ctx);
    case 'speed': {
      if (cmd.until) return say('maintain '+cmd.kt+' knots until '+cmd.until+' miles final');
      const verb = cmd.kt < ac.ias - 3 ? 'reduce speed' : cmd.kt > ac.ias + 3 ? 'increase speed' : 'maintain speed';
      return { text: `${verb} ${cmd.kt} kt`, spoken: `${verb} ${spokenDigits(cmd.kt)} knots` };
    }
    case 'speedResume':
      return { text: 'resume normal speed', spoken: 'resume normal speed' };
    case 'direct':
      if (cmd.after) return say('proceed direct '+cmd.fix+' when passing '+cmd.after+' feet');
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
function crossingAltitude(level: string, qnh: number) {
  return level.startsWith('FL') ? altFromFL(+level.slice(2),qnh) : parseInt(level,10);
}

export function preflightError(ac: Aircraft, cmd: Command, ctx: PilotContext, all: Command[] = []): string | null {
  if (cmd.k==='heading' && (cmd.hdg<1 || cmd.hdg>360)) return 'Invalid heading';
  const level = all.find(c=>c.k==='altitude' || c.k==='fl');
  if ((cmd.k==='altitude'||cmd.k==='fl') && cmd.direction) {
    if (cmd.k==='fl' ? cmd.fl<30 || cmd.fl>450 : cmd.ft<1000 || cmd.ft>20000) return 'Invalid level';
    const target = cmd.k==='fl'?altFromFL(cmd.fl,ctx.qnh):cmd.ft;
    const verb = target > ac.alt+50?'CLIMB':target < ac.alt-50?'DESCEND':'MAINTAIN';
    if (cmd.direction!==verb) return 'Check direction and level';
  }
  const target = level?.k==='fl' ? altFromFL(level.fl,ctx.qnh) : level?.ft ?? ac.clearedAlt;
  if ((cmd.k==='direct'||cmd.k==='heading') && cmd.after !== undefined &&
      (cmd.after < 1000 || (cmd.after-ac.alt)*(cmd.after-target)>0 || cmd.after===ac.alt)) return 'Passing level outside cleared profile';
  if (cmd.k==='speed' && cmd.until && ac.approach?.locEstablished &&
      runwayFrame(ctx.airspace.runways.get(ac.approach.runway)!,ac.pos).along<=cmd.until) return 'Already past speed limit point';
  if (cmd.k==='hold' && cmd.published && !ctx.airspace.holds.has(cmd.fix)) return 'No published hold here';
  const hold = cmd.k==='hold' ? cmd.fix : ac.lateral.kind==='hold' && level ? ac.lateral.fix : '';
  if (target < (ctx.airspace.holds.get(hold)?.minAlt ?? 0)) return 'Below minimum holding altitude';
  switch (cmd.k) {
    case 'cross': {
      const ft = crossingAltitude(cmd.level,ctx.qnh);
      if (ft<1000 || ft>45000 || ac.approach?.gsCaptured) return 'Invalid crossing level';
      const l = ac.lateral;
      if (!(l.kind==='direct' && l.fix===cmd.fix || l.kind==='route' && l.fixes.slice(l.index).includes(cmd.fix) ||
        all.some(c=>c.k==='direct' && c.fix===cmd.fix))) return 'Crossing fix must be on route';
      return null;
    }
    case 'cancel': return !ac.approach || cmd.ft<=ac.alt || cmd.ft>20000 ? 'Check approach and climb altitude' : null;
    case 'discretion': return target>=ac.alt ? 'Clear a lower level first' : null;
    case 'expedite': {
      const ft = altFromFL(cmd.fl,ctx.qnh);
      return (cmd.up ? ft>ac.alt && ft<=target : ft<ac.alt && ft>=target) ? null : 'Expedite through a level within clearance';
    }
    case 'miles': case 'eat': return ac.kind==='arr' ? null : 'Arrivals only';
    case 'speed': return cmd.until && ac.kind!=='arr' ? 'Arrivals only' : null;
    case 'direct':
    case 'hold':
      return ctx.airspace.fixes.has(cmd.fix) ? null : `Unknown fix ${cmd.fix}`;
    case 'expect':
    case 'ils':
      if (cmd.k==='expect' && ac.approach) return 'Cancel the current approach first';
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
  if (cmd.k==='cross') {
    const fix = ctx.airspace.fixes.get(cmd.fix);
    if (!fix) return 'unable, unknown fix';
    const delta = crossingAltitude(cmd.level,ctx.qnh)-ac.alt;
    const minutes = dist(ac.pos,fix) * 60 / Math.max(1,ac.gs);
    if (cmd.above ? delta>minutes*ac.type.climb : -delta>minutes*ac.type.descent)
      return 'unable crossing restriction, request vectors';
  }
  if (cmd.k === 'speed') {
    const high = flFromAlt(ac.alt, ctx.qnh) > 100;
    const min = ac.approach?.locEstablished ? ac.type.app + 10 : high ? ac.type.minHigh : ac.type.minLow;
    if (cmd.kt < min) return `unable speed ${cmd.kt} kt, minimum ${min}`;
    const holdingLimit = ac.lateral.kind === 'hold' && ctx.airspace.holds.get(ac.lateral.fix)?.maxIas;
    if (holdingLimit && cmd.kt > holdingLimit) return `unable speed ${cmd.kt} kt, holding maximum ${holdingLimit}`;
    if (cmd.kt > 340 || ac.type.icao==='DH8D' && cmd.kt>250) return `unable speed ${cmd.kt} kt`;
  }
  return null;
}

export function applyCommand(ac: Aircraft, cmd: Command, ctx: PilotContext): void {
  if (cmd.k==='heading'||cmd.k==='direct'||cmd.k==='hold'||cmd.k==='cancel') {
    ac.conditional = undefined;
    ac.crossing = undefined;
    if (cmd.k!=='hold') ac.eat = undefined;
  }
  if (cmd.k==='altitude' || cmd.k==='fl') {
    ac.expedite=undefined;
    ac.discretion=undefined;
    ac.crossing=undefined;
  }
  if ((cmd.k==='heading'||cmd.k==='direct') && cmd.after) {
    ac.conditional = { after:cmd.after, up:cmd.after>ac.alt, mag:cmd.k==='heading'?cmd.hdg:null,
      lateral:cmd.k==='heading'?{kind:'heading',heading:magToTrue(ctx.airspace,cmd.hdg),turn:cmd.turn}:{kind:'direct',fix:cmd.fix} };
    return;
  }
  switch (cmd.k) {
    case 'limit':
      applyCommand(ac,{k:'speed',kt:cmd.clean?(flFromAlt(ac.alt,ctx.qnh)>100?ac.type.minHigh:ac.type.minLow):
        Math.min(flFromAlt(ac.alt,ctx.qnh)>100?320:250,ac.type.icao==='DH8D'?245:320)},ctx);
      break;
    case 'cross': {
      const ft = crossingAltitude(cmd.level,ctx.qnh);
      if (cmd.above ? ac.clearedAlt<ft : ac.clearedAlt>ft)
        applyCommand(ac,cmd.level.startsWith('FL')?{k:'fl',fl:+cmd.level.slice(2)}:{k:'altitude',ft},ctx);
      ac.crossing = {fix:cmd.fix,above:cmd.above,level:cmd.level};
      break;
    }
    case 'cancel':
      breakApproach(ac);
      applyCommand(ac,{k:'altitude',ft:cmd.ft},ctx);
      break;
    case 'expect': ac.expectedRunway=cmd.rwy; break;
    case 'expedite': ac.expedite=altFromFL(cmd.fl,ctx.qnh); break;
    case 'discretion': ac.discretion=true; break;
    case 'eat': ac.eat=cmd.time; break;
    case 'miles': ac.miles=cmd.nm; break;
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
      ac.until = cmd.until;
      ac.assignedSpeed = cmd.kt;
      cancelSidSpeeds(ac);
      ac.speedLimit = null;
      break;
    case 'speedResume':
      ac.until = undefined;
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
      ac.approach = null;
      ac.lateral = holdAt(ctx.airspace, cmd.fix, 'toFix');
      ac.assignedHeadingMag = null;
      break;
    case 'ils':
      ac.expectedRunway = cmd.rwy;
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
  ac.conditional=undefined;
  ac.until=undefined;
  ac.expedite=undefined;
  ac.discretion=undefined;
  ac.crossing=undefined;
  const rwy = ac.approach ? ctx.airspace.runways.get(ac.approach.runway) : undefined;
  ac.lateral = rwy
    ? { kind: 'missed', missedRunway: rwy.id, heading: rwy.course, ...rwy.missed }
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
