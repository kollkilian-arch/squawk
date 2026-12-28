import type { GameEvent, Transmission, World } from '../sim/world';
import type { Position } from '../sim/controllers';

export const desks = {
  DEL: 'Delivery', APR: 'Apron', GRD: 'Ground', TWR: 'Tower', APP: 'Approach', DEP: 'Departure',
} satisfies Partial<Record<Position, string>>;
export type Desk = keyof typeof desks;

export function snapshot(w: World, tx: Transmission[], events: GameEvent[]) {
  const { time, aircraft, score, config, qnh, atis, conditions, weather, flow, tower } = w;
  return {
    time, aircraft, score, config, qnh, atis, conditions, tx, events, wind: w.wind.at(0),
    weather: {
      bulletin: weather.bulletin, spoken: weather.spoken, remoteOutlook: weather.outlook,
      pending: weather.pending, clearSince: weather.clearSince,
    },
    radio: aircraft.map(a => [a.id, w.radioStatus(a)] as const),
    flow: { revision: flow.revision, requests: [...flow.requests] },
    tower: { revision: tower.revision, tickets: [...tower.tickets] },
    inspections: [...(w.ops?.inspections ?? [])], traffic: [...(w.ops?.traffic ?? [])],
  };
}

export type Snapshot = ReturnType<typeof snapshot>;

function replace<K, V>(map: Map<K, V>, rows: [K, V][]) {
  map.clear();
  for (const [k, v] of rows) map.set(k, v);
}

/** Client worlds are read models. Pilot callbacks, AI, scoring and movement only run in the host's room. */
export function applySnapshot(w: World, state: Snapshot) {
  const { time, aircraft, score, config, qnh, atis, conditions, flow, tower } = state;
  Object.assign(w, { time, aircraft, score, config, qnh, atis, conditions });
  w.traffic.config = config;
  if (w.vfr) w.vfr.runway = w.departureRunways[0];
  Object.assign(w.weather, { pending: undefined, clearSince: undefined }, state.weather);
  w.wind.surfaceDir = state.wind.dir;
  w.wind.surfaceSpeed = state.wind.speed;
  const radio = new Map(state.radio);
  w.radioStatus = ac => radio.get(ac.id) ?? { seconds: 0, freq: '', pending: false, readback: undefined };
  // Arrival and departure planning annotations stay local to each controller.
  if (w.flow.remoteRevision !== flow.revision) {
    w.flow.remoteRevision = flow.revision;
    w.flow.revision++;
  }
  replace(w.flow.requests, flow.requests);
  for (const id of w.flow.plans.keys()) if (!w.get(id)) w.flow.plans.delete(id);
  w.flow.order = w.flow.order.filter(id => w.get(id));
  w.tower.revision = tower.revision;
  replace(w.tower.tickets, tower.tickets);
  if (w.ops) {
    replace(w.ops.inspections, state.inspections);
    replace(w.ops.traffic, state.traffic);
  }
  w.receive(state.tx, state.events);
}
