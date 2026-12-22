import { RadarForecast, type Projection } from './radar-tools';
import type { Vec } from '../sim/geo';
import type { Command } from '../sim/commands';
import { pastEntry } from '../sim/aerodrome';
import { RELEASE_CUTOFF_NM, runwayStatus } from '../sim/runway-status';
import { STCA_LOOKAHEAD_S } from '../sim/separation';
import type { Aircraft } from '../sim/types';
import type { World } from '../sim/world';
import type { Review } from './clearance';

export interface Guidance {
  path?: Vec[];
  draft?: { id: string; commands: Command[] };
  comparison?: { current: Projection; proposed: Projection };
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

function forecast(picture: RadarForecast, ac: Aircraft, commands: Command[], advice: boolean): Guidance {
  if (!picture.flights.has(ac.id)) return {};
  const proposed = picture.project(ac.id, commands, STCA_LOOKAHEAD_S, advice);
  const path = proposed.samples.filter((_, i, all) => i % 5 === 0 || i === all.length - 1).map(a => a.pos);
  const minutes = Math.floor((proposed.samples.length - 1) / 60);
  const end = proposed.samples[minutes * 60];
  const estimate = minutes ? 'At +' + minutes + ' min ≈ ' + Math.round(end.alt / 100) * 100 + ' ft · ' + Math.round(end.ias) + ' kt IAS' : undefined;
  const hit = proposed.conflicts[0];
  const warning = hit && 'Possible loss of separation with ' + hit.callsign + ' in ' + hit.start + ' s';
  return { path, warning, estimate, draft: { id: ac.id, commands },
    comparison: advice ? { current: picture.project(ac.id, [], STCA_LOOKAHEAD_S), proposed } : undefined };
}

export function guidance(w: World, ac: Aircraft, key: string, result: Review, enabled: boolean, picture?: RadarForecast): Guidance {
  if ('error' in result) return {};
  const { path, advice } = assistanceMode(w, enabled);
  if (!path) return {};
  const f = ac.local;
  if (!f || !w.local) return result.commands?.some(c => c.k !== 'handoff') ? forecast(picture ?? new RadarForecast(w), ac, result.commands, advice) : {};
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
  if (departure && f.phase !== 'LINED' && f.phase !== 'ENTERING') view.hold = w.local.holdingPoint(ac);
  if (advice && runwayUse) {
    const status = runwayStatus(r, opposite, w.aircraft.filter(b => b !== ac));
    const occupant = status.traffic.find(b => {
      if (key === 'BEHIND ' + b.callsign + ' LUAW') return false;
      return key !== 'LUAW' || !pastEntry(r, ac, b);
    });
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
  if (commands?.some(c => (c.k==='heading'||c.k==='direct') && c.after)) return 'The pilot continues the current route until passing the specified level.';
  if (commands?.some(c => c.k==='cross')) return 'Check the restriction against the route and remaining climb or descent distance.';
  if (commands?.some(c => c.k==='expedite')) return 'Expedite increases the vertical rate through the specified level. The cleared level stays in force.';
  if (commands?.some(c => c.k==='hold' || c.k==='eat')) return 'Check the holding minimum and stack spacing. Release with a heading or direct clearance.';
  if (commands?.some(c => c.k==='expect')) return 'This gives the crew a runway to prepare for. Issue the ILS clearance separately.';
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
