// node scripts/import-eddm-surface.mjs [local OSM map.json response]
import { readFile, writeFile } from 'node:fs/promises';

const source = 'https://api.openstreetmap.org/api/0.6/map.json?bbox=11.743,48.333,11.829,48.375';
async function download() {
  const response = await fetch(source, { headers: { 'User-Agent': 'SQUAWK EDDM airport surface importer' } });
  if (!response.ok) throw new Error(`OSM returned ${response.status}`);
  return response.text();
}
const { elements } = JSON.parse(process.argv[2] ? await readFile(process.argv[2], 'utf8') : await download());
const byType = (type) => new Map(elements.filter((e) => e.type === type).map((e) => [e.id, e]));
const nodes = byType('node');
const ways = byType('way');
const features = elements.filter((e) => e.tags?.aeroway && !e.tags['disused:aeroway']).sort((a, b) => a.id - b.id);
const ofKind = (kind) => features.filter((e) => e.tags.aeroway === kind);
const points = [];
const index = new Map();
// Preserve shared OSM node identity. Nearby parallel or crossing lines need not connect.
function point(id) {
  if (!index.has(id)) {
    const { lat, lon } = nodes.get(id);
    index.set(id, points.length);
    points.push([lat, lon]);
  }
  return index.get(id);
}
function area(e) {
  const name = e.tags.short_name || e.tags.ref || e.tags.name || '';
  const rings = e.type === 'way' ? [e] : e.members.map((m) => ways.get(m.ref));
  return {
    name,
    rings: rings.map((w) => {
      if (w.nodes[0] !== w.nodes.at(-1)) throw new Error('Review unclosed ring in ' + e.id);
      return w.nodes.map(point);
    }),
  };
}
const taxiways = ofKind('taxiway').map((e) => ({ name: e.tags.ref || '', colour: e.tags.colour, nodes: e.nodes.map(point) }));
const network = new Set(taxiways.flatMap((w) => w.nodes));
const parking = ofKind('parking_position').map((e) => {
  const path = e.nodes.map(point);
  if (network.has(path.at(-1))) path.reverse();
  return { name: e.tags.ref || '', nodes: path };
});
const holding = ofKind('holding_position')
  .filter((e) => e.type === 'node' && network.has(point(e.id)))
  .map((e) => ({ name: e.tags.ref || '', node: point(e.id), runway: e.tags['holding_position:type'] === 'runway' }));
const runwayNodes = ofKind('runway').flatMap((e) => e.nodes.map(point));
const aprons = ofKind('apron').map(area);
const buildings = [...ofKind('terminal'), ...ofKind('hangar')].map(area);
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
  runwayNodes,
  aprons,
  buildings,
};
const json = JSON.stringify(surface).replaceAll('},{', '},\n{').replaceAll('],[', '],\n[');
await writeFile(new URL('../src/data/eddm/surface.json', import.meta.url), json + '\n');
console.log(`${points.length} points, ${taxiways.length} taxiways, ${parking.length} parking lines, ${aprons.length} aprons`);
