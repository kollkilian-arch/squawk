import { angleDiff, bearing, clamp, DEG, dirVec, dist, norm360, turnRadius, type Vec } from './geo';
import { flFromAlt, runwayFrame, type Airspace, type RunwayEnd } from './airspace';
import type { Wind } from './wind';
import type { Aircraft } from './types';

export interface Env {
  airspace: Airspace;
  wind: Wind;
  qnh: number;
}

export const VFR_TURN_RATE = 5.5; // approximately 24 degrees of bank at 90 kt
export const STANDARD_TURN_RATE = 3; // deg/s
const FT_PER_NM = 6076.12;
const RDH_FT = 50;

/** Glide path altitude at `along` NM from the threshold (published GP angle, ~50 ft threshold crossing height). */
export function gsAltitude(rwy: RunwayEnd, along: number): number {
  return rwy.elevation + RDH_FT + along * FT_PER_NM * Math.tan(rwy.ils.gp * DEG);
}

/** Distance from the threshold of 200 ft AGL on the glidepath: the last point for a landing clearance or a go-around decision. */
export function minimumsNm(rwy: RunwayEnd): number {
  return (200 - RDH_FT) / (FT_PER_NM * Math.tan(rwy.ils.gp * DEG));
}

export function trueAirspeed(ias: number, alt: number): number {
  return ias * (1 + (Math.max(0, alt) / 1000) * 0.02);
}

/** Heading to fly so that the ground track equals `track`, given wind (kt vector) and TAS. */
export function headingForTrack(track: number, tas: number, wind: Vec): number {
  const r = (track + 90) * DEG; // right-hand normal of the track
  const cross = wind.x * Math.sin(r) + wind.y * Math.cos(r);
  const wca = Math.asin(clamp(-cross / Math.max(tas, 1), -0.9, 0.9)) / DEG;
  return norm360(track + wca);
}

// Gameplay envelopes, in degrees/s, kt/s and ft/min. No RNG during integration.
export function performance(ac: Aircraft) {
  const heavy = ac.type.wtc === 'H' || ac.type.wtc === 'J';
  const factor = ac.type.icao === 'DH8D' ? 1.18 : heavy ? .86 : ac.type.wtc === 'L' ? 1.12 : 1;
  const crew = 1 - ((ac.crew?.delay ?? 1) - 1) * .02;
  const high = clamp((ac.alt - 10000) / 20000, 0, 1);
  const bank = ac.approach?.locEstablished ? 25 : heavy ? 30 : 35;
  const turn = Math.min(STANDARD_TURN_RATE, 9.81 * Math.tan(bank * DEG) / (Math.max(1,trueAirspeedOf(ac)) * .51444 * DEG));
  const accel = factor * crew * (1 - .25 * high);
  const decel = accel * (ac.approach?.locEstablished ? 1.25 : 1) * (ac.vs < -1500 ? .64 : 1);
  return { turn, accel, decel, climb: ac.type.climb * (1 - .42 * high), descent: ac.type.descent * (1 - .15 * high) };
}

export function energy(ac: Aircraft, r: RunwayEnd, available = dist(ac.pos, r.thr)) {
  const p = performance(ac);
  const gs = Math.max(1, ac.gs);
  const descent = Math.max(0, ac.alt - gsAltitude(r, 3)) / p.descent * gs / 60;
  const slow = Math.max(0, ac.ias - ac.type.app - 15) / p.decel * gs / 3600;
  const required = 3 + Math.max(descent, slow) + .35 * Math.min(descent, slow);
  const error = ac.alt - gsAltitude(r, available);
  const status = ac.approach?.gsCaptured && error < -250 ? 'LOW' : error > 400 ? 'HIGH' :
    (required > available + .5 && available > 3) || (available<=3 && ac.ias>ac.type.app+25) ? 'FAST' :
    error < -400 ? 'BELOW PATH' : 'ON PROFILE';
  return { descent, slow, required, available, error, status };
}

export function unstable(ac: Aircraft, r: RunwayEnd, along: number, realism?: string) {
  if (ac.vfr || !ac.approach?.locCaptured || along > (realism === 'expert' ? 2 : 1.5)) return false;
  return !ac.approach.locEstablished || ac.ias > ac.type.app + (realism === 'beginner' ? 35 : 25)
    || ac.vs < -1500 || Math.abs(ac.alt - gsAltitude(r, along)) > 250;
}

export function targetSpeed(ac: Aircraft, env: Env, along: number | null): number {
  const fl = flFromAlt(ac.alt, env.qnh);
  if (ac.lateral.kind === 'missed') return Math.min(200, ac.type.minLow + 30);
  let s = ac.assignedSpeed ?? (fl > 100 ? 280 : 250);
  if (ac.assignedSpeed === null && ac.speedLimit !== null) s = Math.min(s, ac.speedLimit);
  const appr = ac.approach;
  if (appr?.locEstablished && along !== null) {
    if (along < 4) return ac.type.app; // speed control ends at 4 NM final
    if (ac.assignedSpeed === null) {
      if (along < 8) s = Math.min(s, 170);
      else if (along < 12) s = Math.min(s, 200);
    }
  }
  if (fl < 100 && ac.assignedSpeed === null) s = Math.min(s, 250);
  if (ac.lateral.kind === 'hold') {
    const holdingLimit = env.airspace.holds.get(ac.lateral.fix)?.maxIas ?? (fl > 140 ? 240 : 230);
    s = Math.min(s, holdingLimit);
  }
  return s;
}

/** Advance one aircraft by dt seconds. Pure flight dynamics + autopilot modes; no ATC logic. */
export function updateAircraft(ac: Aircraft, dt: number, env: Env): void {
  const { airspace } = env;
  const windV = env.wind.vector(ac.alt);
  const tas = trueAirspeedOf(ac);
  const perf = performance(ac);
  const radius = turnRadius(ac.gs) * STANDARD_TURN_RATE / perf.turn;
  let tgtHdg = ac.hdg;
  let forced: 'L' | 'R' | undefined;
  const pending = ac.conditional;
  if (pending && (pending.up ? ac.alt >= pending.after : ac.alt <= pending.after)) {
    ac.lateral = { ...pending.lateral };
    ac.assignedHeadingMag = pending.mag;
    if (ac.approach?.locCaptured) ac.approach = null;
    ac.conditional = undefined;
    ac.sidSpeeds = false;
    ac.speedLimit = null;
  }
  const lat = ac.lateral;
  if (ac.crossing && !(lat.kind==='route' && lat.fixes.slice(lat.index).includes(ac.crossing.fix)
    || lat.kind==='direct' && lat.fix===ac.crossing.fix)) ac.crossing=undefined;

  const steerTo = (p: Vec) => headingForTrack(bearing(ac.pos, p), tas, windV);

  switch (lat.kind) {
    case 'heading':
      tgtHdg = lat.heading;
      forced = lat.turn;
      if (forced && Math.abs(angleDiff(ac.hdg, lat.heading)) < 2) lat.turn = undefined;
      break;
    case 'missed': {
      tgtHdg = headingForTrack(lat.heading, tas, windV);
      // The DME circle also intersects final. Only turn after passing the beacon outbound.
      if (lat.turnDme !== undefined) {
        const fix = airspace.fixes.get(lat.fix)!;
        const u = dirVec(lat.heading);
        const outbound = (ac.pos.x - fix.x) * u.x + (ac.pos.y - fix.y) * u.y > 0;
        if (!outbound || dist(ac.pos, fix) < lat.turnDme) break;
      } else if (ac.alt < lat.turnAlt) break;
      if (lat.outboundDme) {
        const { station, nm } = lat.outboundDme;
        const antenna = airspace.fixInfo.get(station)!;
        const course = dirVec(lat.heading);
        const outbound = (ac.pos.x - antenna.pos.x) * course.x + (ac.pos.y - antenna.pos.y) * course.y > 0;
        const range = Math.hypot(dist(ac.pos, antenna.pos), (ac.alt - antenna.elevation!) / FT_PER_NM);
        // The same slant range also occurs on the inbound side of the antenna.
        if (!outbound || range < nm) break;
      }
      ac.lateral = { kind: 'direct', fix: lat.fix, turn: lat.turn, thenHold: true, missedRunway: lat.missedRunway };
      tgtHdg = steerTo(airspace.fixes.get(lat.fix)!);
      forced = lat.turn;
      break;
    }
    case 'route': {
      const fix = airspace.fixes.get(lat.fixes[lat.index]);
      if (!fix) {
        ac.lateral = { kind: 'heading', heading: ac.hdg };
        break;
      }
      const next = airspace.fixes.get(lat.fixes[lat.index + 1] ?? '');
      let lead = 0.3;
      if (next) {
        const turn = Math.abs(angleDiff(bearing(ac.pos, fix), bearing(fix, next)));
        lead = Math.min(3, radius * Math.tan((turn * DEG) / 2)) + 0.2;
      }
      if (dist(ac.pos, fix) < lead) {
        lat.index++;
        if (lat.index >= lat.fixes.length) {
          ac.lateral = { kind: 'heading', heading: ac.hdg };
          break;
        }
      }
      tgtHdg = steerTo(airspace.fixes.get(lat.fixes[lat.index])!);
      break;
    }
    case 'direct': {
      const fix = airspace.fixes.get(lat.fix)!;
      if (dist(ac.pos, fix) < 0.4) {
        ac.lateral = lat.thenHold ? holdAt(airspace, lat.fix, 'outbound', ac.track) : { kind: 'heading', heading: ac.hdg };
        break;
      }
      tgtHdg = steerTo(fix);
      // A published turn direction (e.g. missed approach) applies until roughly on course.
      if (lat.turn && Math.abs(angleDiff(ac.hdg, tgtHdg)) > 20) forced = lat.turn;
      else lat.turn = undefined;
      break;
    }
    case 'hold': {
      const fix = airspace.fixes.get(lat.fix)!;
      if (lat.phase === 'toFix' || lat.phase === 'inbound') {
        const brg = steerTo(fix);
        tgtHdg = brg;
        if (lat.phase === 'inbound' && Math.abs(angleDiff(ac.hdg, brg)) > 25)
          forced = lat.entry === 'parallel' ? (lat.turn === 'R' ? 'L' : 'R') : lat.turn;
        if (dist(ac.pos, fix) < 0.4) {
          if (lat.inbound === null) lat.inbound = ac.track;
          const angle = angleDiff(lat.inbound, ac.track) * (lat.turn === 'R' ? 1 : -1);
          lat.entry = lat.phase==='inbound' ? 'direct' : angle > 110 ? 'teardrop' : angle < -70 ? 'parallel' : 'direct';
          lat.phase = 'outbound';
          lat.timer = 0;
        }
      } else {
        if (lat.inbound === null) lat.inbound = ac.track;
        const offset = lat.entry === 'teardrop' ? (lat.turn==='R' ? -30 : 30) : 0;
        tgtHdg = headingForTrack(norm360(lat.inbound + 180 + offset),tas,windV);
        if (!lat.entry || lat.entry==='direct') forced = lat.turn;
        if (Math.abs(angleDiff(ac.hdg, tgtHdg)) < 3) {
          forced = undefined;
          lat.timer += dt;
          const legTime = flFromAlt(ac.alt, env.qnh) > 140 ? 90 : 60;
          if (lat.timer >= legTime) lat.phase = 'inbound';
        }
      }
      break;
    }
    case 'loc': {
      const rwy = airspace.runways.get(lat.runway)!;
      const f = runwayFrame(rwy, ac.pos);
      const desiredTrack = norm360(rwy.course - clamp(f.xte * (ac.vfr ? 90 : 25), -35, 35)); // VFR pilots line up visually on a short final
      tgtHdg = headingForTrack(desiredTrack, tas, windV);
      if (ac.approach) {
        ac.approach.locEstablished = Math.abs(f.xte) < 0.3 && Math.abs(angleDiff(ac.track, rwy.course)) < 15;
      }
      break;
    }
  }

  // --- Localizer capture (approach armed, flying a heading / route / direct) ---
  const appr = ac.approach;
  let along: number | null = null;
  if (appr) {
    const rwy = airspace.runways.get(appr.runway)!;
    const f = runwayFrame(rwy, ac.pos);
    along = f.along;
    if (appr.locEstablished && ac.until && along <= ac.until) {
      ac.assignedSpeed = null;
      ac.until = undefined;
    }
    if (!appr.locCaptured && (lat.kind === 'heading' || lat.kind === 'route' || lat.kind === 'direct')) {
      const off = angleDiff(rwy.course, ac.track);
      if (f.along > 1 && f.along < 28 && Math.abs(off) < 90) {
        const xteRate = Math.sin(off * DEG); // + = moving right of course
        const converging = f.xte * xteRate < 0 || Math.abs(f.xte) < 0.15;
        const lead = radius * (1 - Math.cos(off * DEG)) + 0.1;
        if (converging && Math.abs(f.xte) <= lead) {
          appr.locCaptured = true;
          ac.lateral = { kind: 'loc', runway: appr.runway };
          ac.assignedHeadingMag = null;
        }
      }
    }
    // Glideslope capture: only from below or slightly above, after LOC capture.
    if (appr.locCaptured && !appr.gsCaptured && f.along > 0.5) {
      const g = gsAltitude(rwy, f.along);
      if (ac.alt >= g - 30 && ac.alt <= g + 250) appr.gsCaptured = true;
    }
  }

  // --- Turn ---
  let diff = angleDiff(ac.hdg, tgtHdg);
  if (forced === 'L' && diff > 0.5) diff -= 360;
  if (forced === 'R' && diff < -0.5) diff += 360;
  const maxTurn = (ac.vfr ? VFR_TURN_RATE : perf.turn) * dt;
  ac.hdg = norm360(ac.hdg + clamp(diff, -maxTurn, maxTurn));

  // --- Speed ---
  const tgtIas = targetSpeed(ac, env, along);
  const accel = (ac.vfr ? 1 : tgtIas < ac.ias ? perf.decel : perf.accel) * dt;
  ac.ias += clamp(tgtIas - ac.ias, -accel, accel);

  // --- Vertical ---
  const prevAlt = ac.alt;
  if (appr?.gsCaptured && along !== null) {
    const g = gsAltitude(airspace.runways.get(appr.runway)!, Math.max(0, along));
    // A VFR flight turning final high stays level until it meets the glide path rather than climbing onto it.
    ac.alt += clamp(g - ac.alt, (-2500 / 60) * dt, ac.vfr ? 0 : (1000 / 60) * dt);
  } else {
    const d = ac.clearedAlt - ac.alt;
    const rate = (d > 0 ? perf.climb : perf.descent) * (!ac.vfr && Math.abs(diff) > 5 && tgtIas < ac.ias ? .88 : 1) / 60; // ft/s
    const requested = ac.discretion && d<0 ? Math.min(rate, Math.max(10,ac.gs*5.3/60)) : rate;
    const step = requested * (ac.expedite ? 1.2 : 1) * dt;
    ac.alt += clamp(d,-step,step);
    if (ac.expedite && (prevAlt-ac.expedite)*(ac.alt-ac.expedite)<=0) ac.expedite=undefined;
    if (ac.alt===ac.clearedAlt) ac.discretion=undefined;
  }
  ac.vs = ((ac.alt - prevAlt) / dt) * 60;

  // --- Kinematics ---
  const air = dirVec(ac.hdg);
  const tasNow = trueAirspeedOf(ac);
  const gx = air.x * tasNow + windV.x;
  const gy = air.y * tasNow + windV.y;
  ac.pos = { x: ac.pos.x + (gx * dt) / 3600, y: ac.pos.y + (gy * dt) / 3600 };
  ac.gs = Math.hypot(gx, gy);
  ac.track = norm360(Math.atan2(gx, gy) / DEG);
}

/** Hold at a fix: published pattern if there is one, otherwise right-hand with the arrival track as inbound. */
export function holdAt(as: Airspace, fix: string, phase: 'toFix' | 'outbound', arrivalTrack: number | null = null): Aircraft['lateral'] {
  const h = as.holds.get(fix);
  return {
    kind: 'hold',
    fix,
    phase,
    inbound: h ? norm360(h.inbound + as.magVar) : arrivalTrack,
    turn: h?.turn ?? 'R',
    timer: 0,
  };
}

function trueAirspeedOf(ac: Aircraft): number {
  return trueAirspeed(ac.ias, ac.alt);
}
