// node scripts/import-eddn-surface.mjs [local OSM map.json response]
// Same output shape as import-eddm-surface.mjs. EDDN needs no AIP overlay, but its OSM data
// carries several marking lines per stand and names holding points "Rollhalt <letter>".
import { readFile, writeFile } from 'node:fs/promises';

const source = 'https://api.openstreetmap.org/api/0.6/map.json?bbox=11.040,49.485,11.115,49.512';
async function download() {
  const response = await fetch(source, { headers: { 'User-Agent': 'SQUAWK EDDN airport surface importer' } });
  if (!response.ok) throw new Error(`OSM returned ${response.status}`);
  return response.text();
}
const { elements } = JSON.parse(process.argv[2] ? await readFile(process.argv[2], 'utf8') : await download());
const nodes = new Map(elements.filter((e) => e.type === 'node').map((e) => [e.id, e]));
const ways = new Map(elements.filter((e) => e.type === 'way').map((e) => [e.id, e]));
const features = elements.filter((e) => e.tags?.aeroway && !e.tags['disused:aeroway']).sort((a, b) => a.id - b.id);
const ofKind = (kind) => features.filter((e) => e.tags.aeroway === kind);
const points = [];
const index = new Map();
function point(id) {
  if (!index.has(id)) {
    const { lat, lon } = nodes.get(id);
    index.set(id, points.length);
    points.push([lat, lon]);
  }
  return index.get(id);
}
function area(e) {
  const rings = e.type === 'way' ? [e] : e.members.filter((m) => m.type === 'way').map((m) => ways.get(m.ref));
  return { name: e.tags.short_name || e.tags.ref || e.tags.name || '', rings: rings.filter((w) => w && w.nodes[0] === w.nodes.at(-1)).map((w) => w.nodes.map(point)) };
}

const runwayWays = ofKind('runway');
const onRunway = new Set(runwayWays.flatMap((e) => e.nodes));
const holds = ofKind('holding_position').filter((e) => e.type === 'node' && e.tags['holding_position:type'] === 'runway');
const letter = (h) => /Rollhalt (\w)/.exec(h.tags.ref ?? '')?.[1];
const taxiwayWays = ofKind('taxiway');
// A runway connector leg without a ref takes the letter of the holding point on it.
for (const w of taxiwayWays)
  if (!w.tags.ref && w.nodes.some((n) => onRunway.has(n))) {
    const h = holds.find((h) => w.nodes.includes(h.id));
    if (h) w.tags = { ...w.tags, ref: letter(h) };
  }
const taxiways = taxiwayWays.map((e) => ({ name: e.tags.ref || '', nodes: e.nodes.map(point) }));
const network = new Set(taxiwayWays.flatMap((e) => e.nodes));

const runwayIds = runwayWays[0].tags.ref.split('/');
const holding = holds.flatMap((h) => runwayIds.map((r) => ({ name: `${r} ${letter(h)}`, node: point(h.id), runway: true })));

// One lead-in per stand: the longest line that starts on the taxi network. The stand's own position
// node is where the aircraft stops: lines are cut at the vertex nearest to it and continued to it,
// since many terminal lead-ins end at the taxilane edge.
const standNode = new Map(ofKind('parking_position').filter((e) => e.type === 'node' && e.tags.ref).map((e) => [e.tags.ref, e]));
const metres = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180)) * 111320;
const byRef = new Map();
for (const e of ofKind('parking_position').filter((e) => e.type === 'way' && (e.tags.ref || e.tags.name))) {
  const ids = e.nodes.slice();
  if (!network.has(ids[0])) ids.reverse();
  const ref = e.tags.ref || e.tags.name;
  if (network.has(ids[0]) && ids.length > (byRef.get(ref)?.length ?? 1)) byRef.set(ref, ids);
}
for (const [ref, ids] of byRef) {
  // OSM tags the position node of stand 06 as P6.
  const stop = standNode.get(ref) ?? standNode.get({ '06': 'P6' }[ref]);
  if (!stop) {
    if (network.has(ids.at(-1))) byRef.delete(ref); // a drive-through line without a stand position
    continue;
  }
  let best = 1;
  ids.forEach((id, i) => {
    if (i > 0 && metres(nodes.get(id), stop) < metres(nodes.get(ids[best]), stop)) best = i;
  });
  byRef.set(ref, [...ids.slice(0, best + 1), ...(metres(nodes.get(ids[best]), stop) > 3 ? [stop.id] : [])]);
}
const parking = [...byRef].sort(([a], [b]) => a.localeCompare(b)).map(([name, ids]) => ({ name, nodes: ids.map(point) }));

const surface = {
  source,
  attribution: '© OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright',
  latestFeatureEdit: features
    .map((e) => e.timestamp)
    .sort()
    .at(-1),
  points,
  taxiways,
  parking,
  holding,
  runwayNodes: runwayWays.flatMap((e) => e.nodes.map(point)),
  aprons: ofKind('apron').map(area),
  buildings: [...ofKind('terminal'), ...ofKind('hangar')].filter((e) => e.type !== 'node').map(area).filter((b) => b.rings.length),
};
const json = JSON.stringify(surface).replaceAll('},{', '},\n{').replaceAll('],[', '],\n[');
await writeFile(new URL('../src/data/eddn/surface.json', import.meta.url), json + '\n');
console.log(`${points.length} points, ${taxiways.length} taxiways, ${parking.length} stands, ${holding.length} holds`);
