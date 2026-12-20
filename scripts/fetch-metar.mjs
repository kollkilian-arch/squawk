// Fetches the current METARs for the game's airports and writes public/weather/metar.json (EDDM) and metar-EDDN.json.
// Runs in CI before every build/deploy (and every 30 minutes on a schedule), and locally via `npm run metar`.
// The browser cannot query the weather service directly (no CORS), so the game reads this same-origin copy.
import { mkdir, writeFile } from 'node:fs/promises';

for (const [STATION, file] of [['EDDM', 'metar.json'], ['EDDN', 'metar-EDDN.json']]) {
  const URL = `https://aviationweather.gov/api/data/metar?ids=${STATION}&format=json`;
  const OUT = new globalThis.URL('../public/weather/' + file, import.meta.url);
  try {
    const res = await fetch(URL, { headers: { 'User-Agent': 'squawk-atc-game (metar fetch)' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const m = Array.isArray(data) ? data[0] : null;
    if (!m?.rawOb) throw new Error('no METAR in response');
    const out = {
      station: STATION,
      raw: m.rawOb.replace(/^(METAR|SPECI)\s+/, ''),
      observed: m.reportTime ?? null,
      fetched: new Date().toISOString(),
      source: 'aviationweather.gov (NOAA/NWS)',
    };
    await mkdir(new globalThis.URL('.', OUT), { recursive: true });
    await writeFile(OUT, JSON.stringify(out, null, 2) + '\n');
    console.log(`METAR ${out.raw}`);
  } catch (err) {
    // Never fail the build: the game falls back to generated weather without the file.
    console.warn(`METAR ${STATION} fetch failed (${err.message}); the game will use generated weather.`);
  }
}
