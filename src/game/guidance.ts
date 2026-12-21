import { airborne } from '../sim/aerodrome';
import { updateAircraft } from '../sim/aircraft';
import { runwayFrame } from '../sim/airspace';
import { dist, type Vec } from '../sim/geo';
import type { Command } from '../sim/commands';
import { applyCommand } from '../sim/pilot';
import { RELEASE_CUTOFF_NM, runwayStatus } from '../sim/runway-status';
import { radarConflict, STCA_LOOKAHEAD_S } from '../sim/separation';
import type { Aircraft } from '../sim/types';
import type { World } from '../sim/world';
import type { Review } from './clearance';

export interface Guidance {
  path?: Vec[];
  estimate?: string;
  taxi?: { path: Vec[]; label: string; bad: boolean };
  runway?: [Vec, Vec];
  hold?: Vec;
  warning?: string;
}

export function assistanceMode(w: World, enabled: boolean) {
  const mode = w.ops?.realism ?? 'standard';
  return {
    path: mode !== 'expert' || enabled,
    advice: mode === 'beginner' || (mode === 'standard' && enabled),
    explain: mode === 'beginner',
  };
}

function landed(w: World, ac: Aircraft) {
  const approach = ac.approach;
  return approach?.gsCaptured && runwayFrame(w.airspace.runways.get(approach.runway)!, ac.pos).along <= 0;
}

/** Forecast copies only. Other flights continue their present clearances. */
function forecast(w: World, ac: Aircraft, commands: Command[], advice: boolean): Guidance {
  const path = [ac.pos];
  const sim = structuredClone(ac);
  const traffic = advice ? w.aircraft.filter(b => b !== ac && !b.done && !b.vfr && airborne(b) &&
    dist(ac.pos, b.pos) < 40).map(b => structuredClone(b)) : [];
  let warning: string | undefined;
  let estimate: string | undefined;
  const delay = w.draftDelay(ac, commands);
  for (let t = 1; t <= STCA_LOOKAHEAD_S; t++) {
    if (t === delay) for (const cmd of commands) applyCommand(sim, cmd, w);
    updateAircraft(sim, 1, w);
    const touchdown = landed(w, sim);
    if (t % 5 === 0 || touchdown) path.push(sim.pos);
    if (touchdown) break;
    if (t % 60 === 0) estimate = 'At +' + t / 60 + ' min ≈ ' + Math.round(sim.alt / 100) * 100 + ' ft · ' + Math.round(sim.ias) + ' kt IAS';
    if (warning) continue;
    for (const b of traffic) {
      if (b.done) continue;
      updateAircraft(b, 1, w);
      if (landed(w, b)) b.done = 'landed';
      else if (radarConflict(sim, b, w.airspace)) {
        warning = 'Possible loss of separation with ' + b.callsign + ' in ' + t + ' s';
        break;
      }
    }
  }
  return { path, warning, estimate };
}

export function guidance(w: World, ac: Aircraft, key: string, result: Review, enabled: boolean): Guidance {
  if ('error' in result) return {};
  const { path, advice } = assistanceMode(w, enabled);
  if (!path) return {};
  const f = ac.local;
  if (!f || !w.local) return result.commands?.some(c => c.k !== 'handoff') ? forecast(w, ac, result.commands, advice) : {};
  const r = w.airspace.runways.get(ac.expectedRunway)!;
  const opposite = w.airspace.runways.get(r.opposite)!;
  const view: Guidance = {};
  const departure = ['TO', 'ITO', 'LUAW'].includes(key) || key.startsWith('BEHIND ');
  const runwayUse = departure || ['LAND','TGO'].includes(key);
  if (runwayUse || ['CLR','ENTRY','TAXI','GA','JOIN'].includes(key)) view.runway = [r.thr, opposite.thr];
  if (['PUSH','ENTRY','TAXI'].includes(key)) {
    const plan = result.plan;
    const route = w.local.previewRoute(ac, key, plan);
    const label = plan?.hold || plan?.destination || (key === 'PUSH' ? 'PUSHBACK' : key === 'ENTRY' ? 'ENTRY ' + f.entry :
      ac.kind === 'dep' ? 'HOLD ' + f.intersection + ' · RWY ' + r.id : 'STAND ' + f.stand);
    view.taxi = { path: route, label, bad: false };
    if (key === 'TAXI' && ac.kind === 'dep') view.hold = route.at(-1);
  }
  if (departure && f.phase !== 'LINED') view.hold = w.local.holdingPoint(ac);
  if (advice && runwayUse) {
    const status = runwayStatus(r, opposite, w.aircraft.filter(b => b !== ac));
    const occupant = status.traffic[0];
    const pending = w.aircraft.find(b => b !== ac && !b.done && b.local &&
      [r.id, opposite.id].includes(b.expectedRunway) && ['TO','ITO','LUAW','LAND','TGO'].includes(b.local.pending ?? ''));
    const next = status.nextArrival;
    if (occupant) view.warning = 'RWY ' + r.id + ' occupied by ' + occupant.callsign;
    else if (pending) view.warning = 'Runway clearance pending for ' + pending.callsign;
    else if (departure && next && next.distanceNm <= RELEASE_CUTOFF_NM)
      view.warning = next.callsign + ' on final · ' + next.distanceNm.toFixed(1) + ' NM to RWY ' + r.id;
  }
  return view;
}

export function suggestion(ac: Aircraft, choices: [string, string][]) {
  const request = ac.crew?.request;
  if (!ac.local) {
    if (request?.startsWith('DCT ')) return { label: 'Requested direct ' + request.slice(4), track: 'D ' + request.slice(4) };
    if (request === 'LOWER') return { label: 'Requested lower · choose level', level: true };
    return;
  }
  const key = request === 'IMMEDIATE' ? 'ITO' : request === 'SHORT APP' ? 'SHORTAPP' :
    request === 'CHECK RWY' ? (ac.local.phase === 'VFRIN' ? 'JOIN' : 'LUAW') :
    ac.vfr && ['DOWNWIND', 'FINAL'].includes(ac.local.phase) ? (ac.vfr.circuits ? 'TGO' : 'LAND') : undefined;
  const match = choices.find(([k]) => k === key) ?? choices.find(([k]) =>
    ['CLR','PUSH','ENTRY','TAXI','JOIN','CROSS','APR','GRD','DEP','APP','TWR','FCA','REPORT','CONTINUE'].includes(k));
  if (match) return { label: (key === match[0] && request !== 'CHECK RWY' ? 'Requested · ' : 'Draft · ') +
    match[1].replace(' (standard route)', ''), key: match[0] };
}

export function explanation(key: string, commands?: Command[]) {
  if (commands?.some(c => c.k === 'ils')) return 'An ILS clearance arms the approach. Check the intercept angle and altitude before sending.';
  if (commands?.some(c => c.k === 'direct')) return 'Direct sends the aircraft straight to a fix. Check the route for crossing traffic.';
  if (commands?.some(c => c.k === 'heading')) return 'Heading is magnetic. Wind can push the ground track away from the assigned heading.';
  if (commands?.some(c => c.k === 'speed')) return 'Speed is indicated airspeed in knots. The radar label shows speed over the ground.';
  if (commands?.some(c => c.k === 'handoff')) return 'Check the receiving station and frequency, then listen for both in the readback.';
  switch (key) {
    case 'CLR': return 'The departure route, initial level and squawk identify the flight. Pushback needs separate approval.';
    case 'PUSH': return 'Facing gives the nose direction after pushback. Wait for the ready-to-taxi call.';
    case 'ENTRY': return 'The clearance ends at the apron boundary. The next controller clears further taxi.';
    case 'TAXI': return 'Via names the taxiways in order. A holding point keeps the aircraft clear of the runway.';
    case 'LUAW': return 'Line up and wait allows runway entry. Takeoff needs a separate clearance.';
    case 'ITO': case 'TO': return 'Check the runway and final approach before releasing this departure.';
    case 'LAND': case 'TGO': return 'Check the runway and spacing. A touch and go includes another departure.';
    case 'EXTEND': return 'The pilot continues downwind until released to turn base.';
    case 'GA': return 'Go around cancels the landing. Watch the climb and coordinate the next approach.';
    case '': return 'Choose a track, level or speed. A flight level uses standard pressure. Give a transfer last.';
    default: return 'Check the callsign, instruction and pilot readback. A contact instruction changes frequency.';
  }
}
