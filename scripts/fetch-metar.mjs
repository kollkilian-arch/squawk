// Node 24 (same as CI). Keep each airport independent, even when the batch response is incomplete.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { observationTime, stationReport, validAge } from '../src/sim/metar.ts';

const files = { EDDM: 'metar.json', EDDN: 'metar-EDDN.json' };
const directory = new URL('../public/weather/', import.meta.url);
const headers = { 'User-Agent': 'SQUAWK/1.0 (https://squawk-dbe95.web.app/)' };

async function request(url, format) {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
    if (!res.ok || res.status === 204) throw new Error('HTTP ' + res.status);
    return await res[format]();
  } catch (error) {
    console.warn(url, error.message);
    return null;
  }
}

function candidate(station, raw, source, previous) {
  const m = stationReport(raw, station);
  if (!m) return null;
  // reportTime is a nominal reporting hour, sometimes ten minutes after DDHHMMZ.
  const time = observationTime(m);
  if (time === null) return null;
  if (previous && (!validAge(Date.parse(previous.observed)) || previous.station !== station ||
      Math.abs(Date.parse(previous.observed) - time) > 30 * 60000)) return null;
  return {
    station, raw: m.raw, observed: new Date(time).toISOString(),
    fetched: previous?.fetched ?? new Date().toISOString(), source: previous?.source ?? source,
  };
}

export async function collect(station, batch, local, get = request) {
  const reports = [];
  const fresh = () => reports.some(r => Date.now() - Date.parse(r.observed) <= 45 * 60000);
  const add = (...args) => {
    const report = candidate(station, ...args);
    if (report) reports.push(report);
  };
  if (Array.isArray(batch)) {
    for (const row of batch) if (row?.icaoId === station) add(row.rawOb, 'aviationweather.gov (NOAA/NWS)');
  }
  if (!fresh()) {
    const text = await get('https://tgftp.nws.noaa.gov/data/observations/metar/stations/' + station + '.TXT', 'text');
    for (const line of text?.split(/\r?\n/) ?? []) add(line, 'tgftp.nws.noaa.gov (NOAA/NWS)');
  }
  if (local) add(local.raw, null, local);
  // A fresh CI checkout has no public/weather directory. Recover the live copy during an outage.
  if (!fresh()) {
    const deployed = await get('https://squawk-dbe95.web.app/weather/' + files[station], 'json');
    if (deployed) add(deployed.raw, null, deployed);
  }
  return reports.sort((a, b) => b.observed.localeCompare(a.observed))[0] ?? null;
}

async function main() {
  await mkdir(directory, { recursive: true });
  const batch = await request('https://aviationweather.gov/api/data/metar?ids=EDDM,EDDN&format=json', 'json');
  await Promise.all(Object.entries(files).map(async ([station, file]) => {
    const out = new URL(file, directory);
    const local = await readFile(out, 'utf8').then(JSON.parse).catch(() => null);
    const best = await collect(station, batch, local);
    if (!best) {
      console.warn('METAR ' + station + ' unavailable. Keeping existing file if present.');
      // A weather-only deployment should never erase a station during an outage.
      if (process.env.GITHUB_EVENT_NAME === 'schedule') process.exitCode = 1;
      return;
    }
    const tmp = new URL(file + '.' + process.pid + '.tmp', directory);
    await writeFile(tmp, JSON.stringify(best, null, 2) + '\n');
    await rename(tmp, out);
    console.log(best.source, best.observed, best.raw);
  }));
}

if (import.meta.main) await main();
