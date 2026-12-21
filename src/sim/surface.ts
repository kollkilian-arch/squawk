import { intersections, profile } from './parking';
import type { AircraftType } from './types';
import { airportData as airport, ICAO, surfaceData as data } from '../data/airport';
import { dirVec, dist, makeProjection, type Vec } from './geo';
import { runwayFrame, type RunwayEnd } from './airspace';

const project = makeProjection(airport.arp);
const points = data.points.map(([lat, lon]) => project({ lat, lon }));
const path = (ids: number[]) => ids.map((i) => points[i]);
const area = ({ name, rings }: { name: string; rings: number[][] }) => ({ name, rings: rings.map(path) });
export const surface = {
  aprons: data.aprons.map(area),
  buildings: data.buildings.map(area),
  taxiways: data.taxiways.map((t) => ({ name: t.name, colour: t.colour, path: path(t.nodes) })),
  parking: data.parking.map((s) => ({ name: s.name, path: path(s.nodes) })),
  holding: data.holding.map((h) => ({
    ...h,
    pos: points[h.node],
    name: h.runway ? (data.taxiways.find((t) => t.nodes.includes(h.node))?.name ?? h.name) : h.name,
  })),
};

const stopBars = new Set(data.holding.filter((h) => h.runway).map((h) => h.node));
const runway = new Set(data.runwayNodes);
interface Edge {
  to: number;
  length: number;
  name: string;
  limit: number;
  label: string;
}
function spanLimit(name: string, colour: string | undefined, p: Vec) {
  // shortcut: Nuremberg has no published wingspan limits per taxiway; add them here when its stands need them.
  if (ICAO !== 'EDDM') return 80;
  // D6 east of the satellite serves apron 5. E3 north of stand 313 has the lower limit.
  if (name === 'N2') return 52;
  if (name === 'K1') return 30.5;
  if (name === 'C4') return 36;
  if (name === 'D6' && p.x > 0.63) return 30;
  if (colour) return name === 'D3' ? 65 : 36;
  if (name === 'D6' || (name === 'E3' && p.y > 0)) return 65;
  return 80;
}
const graph: Edge[][] = points.map(() => []);
for (const { nodes, name, colour } of data.taxiways) {
  // The portion from stop bar to runway is exclusively for lineup/rollout.
  const bar = nodes.findIndex((n) => stopBars.has(n));
  const first = bar >= 0 && runway.has(nodes[0]) ? bar : 0;
  const last = bar >= 0 && runway.has(nodes.at(-1)!) ? bar : nodes.length - 1;
  for (let i = first + 1; i <= last; i++) {
    const a = nodes[i - 1],
      b = nodes[i];
    if (runway.has(a) || runway.has(b)) continue;
    const length = dist(points[a], points[b]);
    const label = colour ? name + ' ' + colour : name;
    const limit = spanLimit(name, colour, points[a]);
    graph[a].push({ to: b, length, name, limit, label });
    graph[b].push({ to: a, length, name, limit, label });
  }
}

const entries = new Map(data.holding.filter((h) => /^[NS]\d$/.test(h.name)).map((h) => [h.node, h.name]));

export const apronEntries = new Map([...entries].map(([id, name]) => [points[id], name]));

// Search outwards from the selected runway connector. For departures the
// aircraft travels in reverse search order, including on the parallel taxiways.
export function permittedEntries(r: RunwayEnd, span: number, departure: boolean, business: boolean) {
  const east = r.course < 180;
  const odd = departure === east;
  const north = r.id === '08L' || r.id === '26R';
  const allowed = new Set(north ? [odd || span > 52 ? 'N1' : 'N2', odd ? 'N3' : 'N4'] : odd ? ['S5', 'S7'] : ['S6', 'S8']);
  if (business && north) allowed.add(odd ? 'S6' : 'S5');
  return allowed;
}

export const taxiNetwork={points,graph,stopBars,entries,ids:new Map(points.map((p,id)=>[p,id])),
  intermediate:new Set(data.holding.filter(h=>!h.runway&&!h.name).map(h=>h.node))};

export function runwayAccess(r:RunwayEnd,name:string){
  const bar=data.holding.find(h=>h.runway && h.name===r.id+' '+name);
  if(!bar)return;
  const way=data.taxiways.find(t=>t.nodes.includes(bar.node)&&t.nodes.some(n=>runway.has(n)))!;
  const nodes=way.nodes.slice();
  if(!runway.has(nodes.at(-1)!))nodes.reverse();
  return {hold:points[bar.node],lineup:path(nodes.slice(nodes.indexOf(bar.node)+1))};
}

function routesTo(root: number, r: RunwayEnd, span: number, departure: boolean, business: boolean) {
  const east=r.course<180;
  const allowed=permittedEntries(r,span,departure,business);
  const connectorName = graph[root][0].name;
  const next: (Edge | undefined)[] = [];
  const distance = new Float64Array(points.length).fill(Infinity);
  distance[root] = 0;
  const queue = [root];
  const pending = new Set(queue);
  for (const id of queue) {
    pending.delete(id);
    for (const edge of graph[id]) {
      if (span > edge.limit || stopBars.has(edge.to)) continue;
      const gate = entries.get(edge.to);
      if (gate && !allowed.has(gate)) continue;
      // N/S run against runway flow, M/T with it. Permit short deviations
      // at connectors where the mapped geometry leaves no parallel alternative.
      const forward = (points[edge.to].x - points[id].x) * (departure ? -1 : 1) * (east ? 1 : -1);
      const against = edge.name === 'M' || edge.name === 'T' ? forward < 0 : (edge.name === 'N' || edge.name === 'S') && forward > 0;
      const crossing = /^[AB]\d/.test(edge.name) && edge.name !== connectorName;
      const cost = distance[id] + edge.length * (against ? 6 : crossing ? 3 : 1);
      if (cost >= distance[edge.to]) continue;
      distance[edge.to] = cost;
      next[edge.to] = { ...edge, to: id };
      if (!pending.has(edge.to)) queue.push(edge.to);
      pending.add(edge.to);
    }
  }
  return (start: number) => {
    const route: Vec[] = [];
    const via: string[] = [];
    let pushLength = 0,
      pushDistance = 0;
    for (let i = start; i !== root;) {
      const edge = next[i];
      if (!edge) return null;
      if (edge.label && via.at(-1) !== edge.label) via.push(edge.label);
      // Many parking ways stop at a short, unnamed stand spur. Push through
      // the spur to the apron lane rather than taxiing nose-first backwards.
      if (departure && !edge.name && graph[i].length <= 2 && pushLength === route.length && pushDistance + edge.length < 90 / 1852) {
        pushDistance += edge.length;
        pushLength++;
      }
      route.push(points[edge.to]);
      i = edge.to;
    }
    return { route, via, pushLength };
  };
}

function connectorPath(name: string) {
  const way = data.taxiways.find((t) => t.name === name && t.nodes.some((n) => runway.has(n)))!;
  // Some rapid-exit bars in OSM have no name or a stale ref. Match by topology.
  const node = way.nodes.find((n) => stopBars.has(n));
  if (node === undefined) throw new Error('Missing stop bar for ' + name);
  const nodes = way.nodes.slice();
  if (!runway.has(nodes[0])) nodes.reverse();
  return { node, fromRunway: path(nodes.slice(0, nodes.indexOf(node) + 1)) };
}

function connector(name: string, r: RunwayEnd, span: number, departure: boolean, business: boolean) {
  const { node, fromRunway } = connectorPath(name);
  return { name, pos: points[node], fromRunway, toHold: routesTo(node, r, span, departure, business) };
}

export interface Stand {
  name: string;
  pos: Vec;
  push: Vec[];
  departure: Vec[];
  arrival: Vec[];
  outbound: string[];
  inbound: string[];
}

function buildLayout(r: RunwayEnd, type: AircraftType, alternate?: string) {
  const [entryName, normal] = intersections(r.id, type);
  const exitName = alternate ?? normal;
  const { span, category } = profile(type);
  const small = category === 'light' || category === 'ga';
  const entry = connector(entryName, r, span, true, small),
    exit = connector(exitName, r, span, false, small);
  const stands: Stand[] = [];
  for (const { name, nodes } of data.parking) {
    if (!name) continue;
    const out = entry.toHold(nodes[0]),
      back = exit.toHold(nodes[0]);
    if (!out || !back) continue; // Display disconnected lead-ins, but never invent taxi links.
    const lead = path(nodes);
    stands.push({
      name,
      pos: lead.at(-1)!,
      push: [...lead.slice(0, -1).reverse(), ...out.route.slice(0, out.pushLength)],
      departure: out.route.slice(out.pushLength),
      arrival: [...back.route.slice(0, -1).reverse(), ...lead],
      outbound: out.via,
      inbound: back.via.reverse(),
    });
  }
  const u = dirVec(r.course);
  return {
    stands,
    hold: entry.pos,
    holdName: entry.name,
    exit: exit.pos,
    exitName: exit.name,
    lineup: entry.fromRunway.slice(0, -1).reverse(),
    rollout: exit.fromRunway,
    final: { x: r.thr.x - 6 * u.x, y: r.thr.y - 6 * u.y },
  };
}

const layouts = new Map<string, ReturnType<typeof buildLayout>>();
export function layout(r: RunwayEnd, type: AircraftType, alternate?: string) {
  const { span, category } = profile(type);
  const key = r.id + category + span + (alternate ?? '');
  if (!layouts.has(key)) layouts.set(key, buildLayout(r, type, alternate));
  return layouts.get(key)!;
}

/** Only use mapped runway connectors with a stop bar. Some exits have no directional bar name. */
export function connectors(r: RunwayEnd) {
  const names = new Set<string>();
  for (const way of data.taxiways) {
    if (!way.name || !way.nodes.some(n => stopBars.has(n))) continue;
    const node = way.nodes.find(n => runway.has(n));
    if (node === undefined) continue;
    const p = points[node];
    const u = dirVec(r.course);
    const cross = (p.x - r.thr.x) * u.y - (p.y - r.thr.y) * u.x;
    if (Math.abs(cross) < 0.04) names.add(way.name);
  }
  return [...names];
}

/** Filter the geometry before computing taxi routes to every stand. Exclude reverse rapid exits. */
export function laterExits(r: RunwayEnd, turn: Vec) {
  const along = (p: Vec) => runwayFrame(r, p).along;
  return connectors(r).map(name => {
    const { node, fromRunway } = connectorPath(name);
    return { name, exit: points[node], at: along(fromRunway[0]) };
  }).filter(c => c.at < along(turn) - 0.04 && along(c.exit) <= c.at + 0.025)
    .sort((a, b) => b.at - a.at);
}
