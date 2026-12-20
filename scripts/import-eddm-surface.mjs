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

// ---------------------------------------------------------------- overlay
// Airport changes OSM does not have yet, digitised from the AIP (see surface-overlay.json for the source).
const overlay = JSON.parse(await readFile(new URL('../src/data/eddm/surface-overlay.json', import.meta.url), 'utf8'));
{
  const k = Math.cos((48.356 * Math.PI) / 180);
  const xy = ([lat, lon]) => [lon * k * 111320, lat * 111320];
  const label = (w) => (w.colour ? `${w.name} ${w.colour}` : w.name);
  const distance = (a, b) => Math.hypot(xy(a)[0] - xy(b)[0], xy(a)[1] - xy(b)[1]);
  const ids = {};
  for (const [id, n] of Object.entries(overlay.nodes)) {
    if (n.snap) {
      const near = points.findIndex((p) => distance(p, n.at) < 2.5);
      if (near < 0) throw new Error(`Overlay node ${id}: no mapped point within 2.5 m`);
      ids[id] = near;
    } else if (n.on) {
      // Insert into the nearest segment of the named way (or reuse its node right there).
      let best;
      for (const w of taxiways.filter((w) => label(w) === n.on))
        for (let i = 1; i < w.nodes.length; i++) {
          const [a, b, p] = [xy(points[w.nodes[i - 1]]), xy(points[w.nodes[i]]), xy(n.at)];
          const d = [b[0] - a[0], b[1] - a[1]];
          const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2 || 1)));
          const off = Math.hypot(a[0] + t * d[0] - p[0], a[1] + t * d[1] - p[1]);
          if (!best || off < best.off) best = { w, i, t, off };
        }
      if (!best || best.off > 3) throw new Error(`Overlay node ${id}: not on ${n.on}`);
      const { w, i } = best;
      const end = [w.nodes[i - 1], w.nodes[i]].find((e) => distance(points[e], n.at) < 1);
      if (end !== undefined) ids[id] = end;
      else {
        ids[id] = points.push(n.at) - 1;
        w.nodes.splice(i, 0, ids[id]);
      }
    } else ids[id] = points.push(n.at) - 1;
  }
  for (const { way, at, drop } of overlay.trim) {
    const w = taxiways.find((w) => label(w) === way && w.nodes.includes(ids[at]));
    if (!w) throw new Error(`Overlay trim: ${at} is not on ${way}`);
    const cut = w.nodes.indexOf(ids[at]);
    const firstDropped = distance(points[w.nodes[0]], drop) < distance(points[w.nodes.at(-1)], drop);
    w.nodes = firstDropped ? w.nodes.slice(cut) : w.nodes.slice(0, cut + 1);
  }
  const gone = new Set(overlay.removeParking);
  parking.splice(0, parking.length, ...parking.filter((p) => !gone.has(p.name)));
  const resolve = (list) => list.map((id) => ids[id] ?? fail(id));
  const fail = (id) => {
    throw new Error(`Overlay: unknown node ${id}`);
  };
  taxiways.push(...overlay.taxiways.map((t) => ({ name: t.name, ...(t.colour ? { colour: t.colour } : {}), nodes: resolve(t.nodes) })));
  parking.push(...overlay.parking.map((p) => ({ name: p.name, nodes: resolve(p.nodes) })));
  buildings.push(...overlay.buildings.map((b) => ({ name: b.name, rings: b.rings.map(resolve) })));
}

const surface = {
  source,
  attribution: '© OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright',
  overlay: overlay.source,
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
