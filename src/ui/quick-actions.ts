import { flFromAlt, procLabel, trueToMag } from '../sim/airspace';
import type { PlanClearance } from '../sim/predict';
import type { Aircraft } from '../sim/types';
import type { World } from '../sim/world';
import type { MenuItem } from './menu';
import type { LabelField } from './radar/scope';

/** Sends an instruction (without the callsign) to the aircraft, as if typed on the command line. */
export type Issue = (ac: Aircraft, cmd: string) => void;

/** Shows the predicted path of a clearance on the radar while its menu item is hovered. */
export type Preview = (ac: Aircraft, clr: PlanClearance) => void;

const pad3 = (n: number) => String(n).padStart(3, '0');

/** Title line of the menu: callsign, type and what it is flying. */
export function menuTitle(world: World, ac: Aircraft): string {
  const proc = procLabel(world.airspace, ac);
  return `${ac.callsign}  ${ac.type.icao}/${ac.type.wtc}  ${proc}`.trim();
}

/** Altitudes up to the transition altitude, then flight levels from the transition level. */
export function levelItems(world: World, ac: Aircraft, issue: Issue): MenuItem[] {
  const ta = world.airspace.transitionAltitude;
  const tl = world.transitionLevel;
  const cleared = ac.clearedIsFL ? `F${ac.clearedFL}` : `A${Math.round(ac.clearedAlt / 100)}`;
  const items: MenuItem[] = [];
  const top = ac.kind === 'dep' ? 300 : 250;
  for (let fl = top; fl >= tl; fl -= 10) {
    const code = `F${fl}`;
    items.push({ label: `FL${pad3(fl)}`, hint: levelVerb(world, ac, fl * 100, true), current: code === cleared, action: () => issue(ac, code) });
  }
  for (let ft = ta; ft >= 3000; ft -= 1000) {
    const code = `A${ft / 100}`;
    items.push({ label: `${ft} ft`, hint: levelVerb(world, ac, ft, false), current: code === cleared, action: () => issue(ac, code) });
  }
  return items;
}

function levelVerb(world: World, ac: Aircraft, value: number, isFL: boolean): string {
  const now = isFL ? flFromAlt(ac.alt, world.qnh) * 100 : ac.alt;
  return value > now + 150 ? 'climb' : value < now - 150 ? 'descend' : 'maintain';
}

/** Headings in 10° steps around the current one; the side of the list sets the turn direction. */
export function headingItems(world: World, ac: Aircraft, issue: Issue, preview?: Preview): MenuItem[] {
  const now = Math.round(trueToMag(world.airspace, ac.hdg) / 10) * 10;
  const items: MenuItem[] = [];
  for (let d = 90; d >= -90; d -= 10) {
    const h = ((now + d + 360) % 360) || 360;
    if (d === 0) {
      items.push({ label: `${pad3(h)}`, hint: 'present', current: true, action: () => issue(ac, `H${pad3(h)}`), preview: preview && (() => preview(ac, { kind: 'heading', mag: h })) });
      continue;
    }
    const turn = d > 0 ? 'R' : 'L';
    items.push({
      label: `${pad3(h)}`,
      hint: d > 0 ? 'right' : 'left',
      action: () => issue(ac, `${turn}${pad3(h)}`),
      preview: preview && (() => preview(ac, { kind: 'heading', mag: h, turn })),
    });
  }
  return items;
}

export function speedItems(ac: Aircraft, issue: Issue): MenuItem[] {
  const items: MenuItem[] = [{ label: 'Resume normal speed', hint: 'S-', action: () => issue(ac, 'S-') }, { label: '', separator: true }];
  const cur = ac.assignedSpeed;
  for (let kt = 300; kt >= 160; kt -= 10) {
    items.push({ label: `${kt} kt`, current: cur === kt, disabled: kt < ac.type.minLow, action: () => issue(ac, `S${kt}`) });
  }
  return items;
}

/** Fixes still ahead on the procedure, then the useful others (clearance limit, FAFs, exit point). */
export function procedureFixes(world: World, ac: Aircraft) {
  const as = world.airspace;
  const names: string[] = [];
  const add = (n: string | undefined) => {
    if (n && as.fixes.has(n) && !names.includes(n)) names.push(n);
  };
  const lat = ac.lateral;
  if (lat.kind === 'route') lat.fixes.slice(lat.index).forEach(add);
  if (ac.kind === 'dep' && ac.sid) as.sids.get(ac.sid)?.legs.forEach((l) => add(l.fix));
  else {
    as.transitions.get(ac.star)?.fixes.forEach(add);
    for (const id of world.arrivalRunways) add(as.runways.get(id)?.faf.fix);
  }
  return names;
}

export function directItems(world: World, ac: Aircraft, issue: Issue, preview?: Preview): MenuItem[] {
  const lat = ac.lateral;
  return procedureFixes(world, ac).map((n) => ({
    label: n,
    current: lat.kind === 'direct' && lat.fix === n,
    action: () => issue(ac, `D ${n}`),
    preview: preview && (() => preview(ac, { kind: 'direct', fix: n })),
  }));
}

/** Everything the controller can do with this flight. */
export function aircraftMenu(
  world: World,
  ac: Aircraft,
  issue: Issue,
  extra: { rotateLabel?: () => void; preview?: Preview; rulerHeading?: number | null } = {},
): MenuItem[] {
  const items: MenuItem[] = [];
  const preview = extra.preview;
  const dep = ac.kind === 'dep';
  if (ac.control === 'incoming') items.push({ label: 'Accept', hint: 'assume', action: () => world.assume(ac.id) }, { label: '', separator: true });
  if (ac.control !== 'transferred') {
    const rh = extra.rulerHeading;
    if (rh != null) {
      items.push(
        { label: `Heading ${pad3(rh)}`, hint: 'ruler', action: () => issue(ac, `H${pad3(rh)}`), preview: preview && (() => preview(ac, { kind: 'heading', mag: rh })) },
        { label: '', separator: true },
      );
    }
    items.push(
      { label: 'Level', submenu: () => levelItems(world, ac, issue) },
      { label: 'Heading', submenu: () => headingItems(world, ac, issue, preview) },
      { label: 'Speed', submenu: () => speedItems(ac, issue) },
      { label: 'Direct to', submenu: () => directItems(world, ac, issue, preview) },
    );
    if (!dep) {
      const as = world.airspace;
      const holds = [as.transitions.get(ac.star)?.entry, ...world.arrivalRunways.map((r) => as.runways.get(r)?.missed.fix)].filter(
        (f, i, a): f is string => !!f && a.indexOf(f) === i,
      );
      items.push({ label: 'Hold', submenu: () => holds.map((f) => ({ label: `${f}`, hint: 'as published', action: () => issue(ac, `HOLD ${f}`) })) });
      items.push({ label: '', separator: true });
      for (const rwy of world.arrivalRunways) {
        const on = ac.approach?.runway === rwy;
        items.push({ label: `Cleared ILS ${rwy}`, hint: on ? 'cleared' : rwy === ac.expectedRunway ? 'expected' : '', current: on, action: () => issue(ac, `ILS${rwy}`) });
      }
      items.push({ label: 'Contact Tower', hint: 'TWR', disabled: !ac.approach || (world.local?.linked && !ac.approach.locEstablished), action: () => issue(ac, 'TWR') });
      if (ac.approach) items.push({ label: 'Go around', hint: 'GA', action: () => issue(ac, 'GA') });
    } else {
      items.push({ label: '', separator: true }, { label: 'Contact Center', hint: 'CTR', action: () => issue(ac, 'CTR') });
    }
  }
  if (extra.rotateLabel) items.push({ label: '', separator: true }, { label: 'Move label', hint: 'Alt-click', action: extra.rotateLabel });
  return items;
}

/** Menu for one label field (left-click on the level, speed or clearance line). */
export function fieldMenu(world: World, ac: Aircraft, field: LabelField, issue: Issue, preview?: Preview): MenuItem[] | null {
  if (ac.control === 'transferred') return null;
  if (field === 'level') return levelItems(world, ac, issue);
  if (field === 'speed') return speedItems(ac, issue);
  if (field === 'lateral') return ac.lateral.kind === 'heading' ? headingItems(world, ac, issue, preview) : directItems(world, ac, issue, preview);
  return null;
}
