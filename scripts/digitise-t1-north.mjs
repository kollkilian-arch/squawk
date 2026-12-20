// node scripts/digitise-t1-north.mjs
//
// The new north wing of Terminal 1 (stands 103-108 on the pier, 99-101B, taxiways C2 and C3), digitised
// from AIP Germany AD 2 EDDM 2-9, Aircraft Parking/Docking Chart - ICAO, effective 26 NOV 2026 (DFS BasicIFR).
// OpenStreetMap has the pier building but not yet its stands and taxi lines. Writes src/data/eddm/surface-overlay.json, which
// import-eddm-surface.mjs applies on top of the OSM data.
//
// Positions are read in pixels of the chart image (3800 x 1170 as served by BasicIFR) and converted with an
// affine transform fitted to 16 points the chart and OSM share: where stand lead-in lines 172-188 meet W1 and
// 110-118 meet E1. Residuals are under 1.4 m; scale 1.52 m per pixel, chart rotated 6.5 degrees from true north.

import { writeFile } from 'node:fs/promises';

// Chart pixel [x, y] -> OSM [lat, lon] of the same point.
const W1 = 1809.1,
  E1 = 1991.7;
const control = [
  [[W1, 338.2], [48.3570252, 11.7772136]], // 172
  [[W1, 369.7], [48.3565952, 11.777286]], // 173
  [[W1, 400.9], [48.3561712, 11.7773586]], // 174
  [[W1, 436.5], [48.3556946, 11.7774411]], // 175
  [[W1, 483.5], [48.3550396, 11.7775532]], // 181
  [[W1, 613.8], [48.3532764, 11.777859]], // 185
  [[W1, 649.4], [48.3527941, 11.7779418]], // 186
  [[W1, 685.2], [48.3523097, 11.7780243]], // 187
  [[W1, 716.2], [48.351877, 11.7781017]], // 188
  [[E1, 608.7], [48.3536244, 11.7815809]], // 110
  [[E1, 645.4], [48.3531394, 11.7816638]], // 111A
  [[E1, 680.3], [48.3526555, 11.7817465]], // 112
  [[E1, 787.2], [48.3511902, 11.7819988]], // 115A
  [[E1, 819.1], [48.3507665, 11.7820721]], // 116
  [[E1, 841.6], [48.3504488, 11.782127]], // 117A
  [[E1, 886.2], [48.3498474, 11.7822311]], // 118
];

const k = Math.cos((48.356 * Math.PI) / 180);
const metres = ([lat, lon]) => [lon * k * 111320, lat * 111320];
const degrees = ([x, y]) => [+(y / 111320).toFixed(7), +(x / 111320 / k).toFixed(7)];

/** Least-squares affine fit of one output coordinate. */
function fit(axis) {
  const M = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const v = [0, 0, 0];
  for (const [[x, y], ll] of control) {
    const r = [x, y, 1],
      t = metres(ll)[axis];
    for (let i = 0; i < 3; i++) {
      v[i] += r[i] * t;
      for (let j = 0; j < 3; j++) M[i][j] += r[i] * r[j];
    }
  }
  for (let i = 0; i < 3; i++)
    for (let j = i + 1; j < 3; j++) {
      const f = M[j][i] / M[i][i];
      for (let l = i; l < 3; l++) M[j][l] -= f * M[i][l];
      v[j] -= f * v[i];
    }
  const out = [0, 0, 0];
  for (let i = 2; i >= 0; i--) {
    let s = v[i];
    for (let j = i + 1; j < 3; j++) s -= M[i][j] * out[j];
    out[i] = s / M[i][i];
  }
  return out;
}
const ax = fit(0),
  ay = fit(1);
const toMetres = ([x, y]) => [ax[0] * x + ax[1] * y + ax[2], ay[0] * x + ay[1] * y + ay[2]];
const at = (p) => degrees(toMetres(p));

const worst = Math.max(...control.map(([p, ll]) => Math.hypot(...toMetres(p).map((v, i) => v - metres(ll)[i]))));
if (worst > 2) throw new Error(`Chart fit is off by ${worst.toFixed(1)} m`);

// ---------------------------------------------------------------- chart geometry (pixels)

const C1y = 288.3, // C1 centre line
  C2y = 353.8,
  C3y = 613.9,
  W1blue = 1796.2,
  W1orange = 1826.7,
  E1blue = 1979.1,
  E1orange = 2009.4;

/**
 * Named nodes. `on` inserts the node into the OSM taxiway of that name (and colour), `snap` reuses the OSM
 * point there; plain nodes are new.
 */
const nodes = {
  // Junctions with the existing network.
  c1West: { px: [1850.8, 288.6], snap: true }, // east end of the mapped stub of C1
  w1C2: { px: [W1, C2y], on: 'W1' },
  w1C3: { px: [W1, C3y], on: 'W1' },
  e1C3: { px: [E1, 634.0], on: 'E1' },
  e1Stand110: { px: [1991.8, 609.0], snap: true }, // E1 node on the lead-in line of stand 110
  w1BlueC2: { px: [W1blue, 337.7], on: 'W1 blue' },
  w1BlueC3: { px: [W1blue, 630.3], on: 'W1 blue' },
  w1OrangeC2: { px: [W1orange, 370.3], on: 'W1 orange' },
  w1OrangeC3: { px: [W1orange, 597.3], on: 'W1 orange' },
  e1BlueC3: { px: [E1blue, 648.9], on: 'E1 blue' },
  e1OrangeC3: { px: [E1orange, 615.0], on: 'E1 orange' },

  // C1 and C2 with the turning loop at their east end.
  c1End: { px: [1961.0, C1y] },
  loop99: { px: [1984.2, 299.8] },
  loopEast: { px: [1991.7, 323.5] },
  loop103: { px: [1990.5, 332.0] },
  loop101: { px: [1985.7, 342.2] },
  loop103B: { px: [1978.7, 346.0] },
  c2End: { px: [1961.0, C2y] },
  via99: { px: [2003.0, 287.4] },
  via101A: { px: [2004.5, 350.2] },
  via101B: { px: [2018.0, 359.8] },

  // C3 and its bend into E1, where stand 110 and the 108 group lead off.
  c3Bend: { px: [1959.2, C3y] },
  c3Curve: { px: [1972.0, 616.5] },
  c3Lead: { px: [1981.4, 623.5] },
  via108B: { px: [2006.5, 604.0] },

  // Coloured lines.
  c2BlueEast: { px: [1958.0, 337.7] },
  loopBlue1: { px: [1975.0, 333.0] },
  loopBlue2: { px: [1979.7, 323.0] },
  loopBlue3: { px: [1975.0, 305.0] },
  c2OrangeEast: { px: [1990.0, 370.3] },
  loopOrange1: { px: [2005.0, 362.0] },
  loopOrange2: { px: [2009.7, 345.0] },
  loopOrange3: { px: [2009.7, 310.0] },
  loopOrange4: { px: [2000.0, 292.0] },
  c3OrangeEast: { px: [1980.0, 597.3] },
  c3OrangeCurve: { px: [2000.0, 600.0] },
  c3BlueEast: { px: [1965.0, 630.3] },
};

// Stands on the pier: lead-in from the taxiway (x on C2 / C3) to the stop position.
const pier = [
  // name, x, stop y, taxiway
  ['105B', 1863.8, 447.6, 'C2'],
  ['105', 1876.0, 451.0, 'C2'],
  ['105A', 1890.3, 438.7, 'C2'],
  ['104B', 1921.0, 438.7, 'C2'],
  ['104', 1933.3, 448.1, 'C2'],
  ['104A', 1947.9, 438.7, 'C2'],
  ['106A', 1865.5, 530.3, 'C3'],
  ['106', 1879.7, 522.7, 'C3'],
  ['106B', 1891.9, 520.8, 'C3'],
  ['107A', 1922.7, 530.3, 'C3'],
  ['107', 1936.9, 522.7, 'C3'],
  ['107B', 1949.2, 520.8, 'C3'],
];
const parking = [];
for (const [name, x, stopY, way] of pier) {
  nodes['lead' + name] = { px: [x, way === 'C2' ? C2y : C3y] };
  nodes['stop' + name] = { px: [x, stopY] };
  parking.push({ name, nodes: ['lead' + name, 'stop' + name] });
}
const stop = (name, px) => {
  nodes['stop' + name] = { px };
  return 'stop' + name;
};
parking.push(
  { name: '103B', nodes: ['loop103B', stop('103B', [1978.7, 443.0])] },
  { name: '103', nodes: ['loop103', stop('103', [1991.0, 448.1])] },
  { name: '103A', nodes: ['via101A', stop('103A', [2004.8, 434.9])] },
  { name: '108A', nodes: ['c3Lead', stop('108A', [1980.0, 530.3])] },
  { name: '108', nodes: ['e1Stand110', stop('108', [1994.2, 522.7])] },
  { name: '108B', nodes: ['e1Stand110', 'via108B', stop('108B', [2006.5, 520.8])] },
  { name: '99', nodes: ['loop99', 'via99', stop('99', [2082.4, 287.4])] },
  { name: '100', nodes: ['loopEast', stop('100', [2082.4, 323.2])] },
  { name: '101A', nodes: ['via101A', stop('101A', [2080.0, 350.2])] },
  { name: '101B', nodes: ['loop101', 'via101B', stop('101B', [2080.0, 359.8])] },
);

// Lead-in nodes along C2 and C3, west to east.
const along = (way) =>
  pier
    .filter(([, , , w]) => w === way)
    .sort((a, b) => a[1] - b[1])
    .map(([name]) => 'lead' + name);

const taxiways = [
  { name: 'C1', nodes: ['c1West', 'c1End', 'loop99', 'loopEast'] },
  { name: 'C2', nodes: ['loopEast', 'loop103', 'loop101', 'loop103B', 'c2End', ...along('C2').reverse(), 'w1C2'] },
  { name: 'C3', nodes: ['w1C3', ...along('C3'), 'c3Bend', 'c3Curve', 'c3Lead', 'e1C3'] },
  // Short lead-ins shared by two stands.
  { name: '', nodes: ['loop101', 'via101A'] },
  { name: '', nodes: ['c3Lead', 'e1Stand110'] },
  { name: 'C2', colour: 'blue', nodes: ['w1BlueC2', 'c2BlueEast', 'loopBlue1', 'loopBlue2', 'loopBlue3', 'c1End'] },
  {
    name: 'C2',
    colour: 'orange',
    nodes: ['w1OrangeC2', 'c2OrangeEast', 'loopOrange1', 'loopOrange2', 'loopOrange3', 'loopOrange4', 'c1End'],
  },
  { name: 'C3', colour: 'orange', nodes: ['w1OrangeC3', 'c3OrangeEast', 'c3OrangeCurve', 'e1OrangeC3'] },
  { name: 'C3', colour: 'blue', nodes: ['w1BlueC3', 'c3BlueEast', 'e1BlueC3'] },
];

const overlay = {
  source: 'AIP Germany AD 2 EDDM 2-9, Aircraft Parking/Docking Chart - ICAO, effective 26 NOV 2026 (DFS)',
  note: 'Terminal 1 north wing, not yet in OpenStreetMap. Generated by scripts/digitise-t1-north.mjs.',
  fitResidualMetres: +worst.toFixed(2),
  // Stands that no longer exist: the old terminal-face and remote stands where the pier now stands.
  removeParking: ['101', '102', '103', '104', '105', '108', '109A', '109B', '131', '132', '151', '152'],
  nodes: Object.fromEntries(
    Object.entries(nodes).map(([id, n]) => [id, { at: at(n.px), ...(n.on ? { on: n.on } : {}), ...(n.snap ? { snap: true } : {}) }]),
  ),
  // E1 and its colour lines now end at C3: drop the part beyond the junction, towards the pier.
  trim: [
    { way: 'E1', at: 'e1C3', drop: at([E1, 560]) },
    { way: 'E1 blue', at: 'e1BlueC3', drop: at([E1blue, 560]) },
    { way: 'E1 orange', at: 'e1OrangeC3', drop: at([E1orange, 560]) },
  ],
  taxiways,
  parking,
  // The pier building itself is already in OSM (part of Terminal 1).
  buildings: [],
};

await writeFile(new URL('../src/data/eddm/surface-overlay.json', import.meta.url), JSON.stringify(overlay, null, 1) + '\n');
console.log(`overlay: ${Object.keys(nodes).length} nodes, ${parking.length} stands, fit residual ${worst.toFixed(2)} m`);
