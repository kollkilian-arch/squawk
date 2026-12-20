import './landing.css';
import { DEFAULTS, RATES, defaultVoice, settingsQuery, type Settings } from './game/settings';
import { loadLiveWeather, runwayConfigFor, type LiveWeather } from './game/weather';
import { ceiling, lowVisibility } from './sim/metar';
import { World } from './sim/world';
import { RadarScope } from './ui/radar/scope';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------- setup form

for (const key of ['arr', 'dep'] as const) {
  const sel = $<HTMLSelectElement>(`opt-${key}`);
  for (const r of RATES[key]) sel.add(new Option(r.label, String(r.value), false, r.value === DEFAULTS[key]));
}

$<HTMLSelectElement>('opt-voice').value = defaultVoice();
// Neural voices contact third parties; say so as soon as they are chosen.
const voiceSelect = $<HTMLSelectElement>('opt-voice');
const showVoiceNote = () => ($('voice-note').hidden = voiceSelect.value !== 'neural');
voiceSelect.addEventListener('change', showVoiceNote);
showVoiceNote();
const sttSelect = $<HTMLSelectElement>('opt-stt');
const showSttNote = () => {
  $('stt-note-browser').hidden = sttSelect.value !== 'browser';
  $('stt-note-local').hidden = sttSelect.value !== 'local';
};
sttSelect.addEventListener('change', showSttNote);
showSttNote();

const station = $<HTMLSelectElement>('opt-station');
const arrivals = $<HTMLSelectElement>('opt-arr');
const departures = $<HTMLSelectElement>('opt-dep');
function updateTraffic() {
  const delivery = station.value === 'DEL';
  const needsDep = delivery || ['AI-DEL', 'AI-DEP'].includes(station.value);
  const needsArr = station.value === 'AI-APP';
  if (needsArr && arrivals.value === '0') arrivals.value = String(DEFAULTS.arr);
  arrivals.options[0].disabled = needsArr;
  arrivals.disabled = delivery;
  if (needsDep && departures.value === '0') departures.value = String(DEFAULTS.dep);
  departures.options[0].disabled = needsDep;
}
station.addEventListener('change', updateTraffic);
updateTraffic();

$<HTMLFormElement>('setup').addEventListener('submit', (e) => {
  e.preventDefault();
  const seed = $<HTMLInputElement>('opt-seed').value.trim();
  const s: Settings = {
    ...(station.value.startsWith('AI-')
      ? { position: station.value.slice(3) as Settings['position'] }
      : { station: (station.value || undefined) as Settings['station'] }),
    arr: arrivals.disabled ? 0 : Number(arrivals.value),
    dep: Number($<HTMLSelectElement>('opt-dep').value),
    rwy: $<HTMLSelectElement>('opt-rwy').value as Settings['rwy'],
    wx: $<HTMLSelectElement>('opt-wx').value as Settings['wx'],
    voice: $<HTMLSelectElement>('opt-voice').value as Settings['voice'],
    stt: $<HTMLSelectElement>('opt-stt').value as Settings['stt'],
    seed: /^\d+$/.test(seed) ? Number(seed) : null,
  };
  if (s.arr === 0 && s.dep === 0) {
    $<HTMLSelectElement>('opt-arr').value = String(DEFAULTS.arr);
    $<HTMLSelectElement>('opt-arr').focus();
    return;
  }
  location.href = `play?${settingsQuery(s)}`;
});

// ---------------------------------------------------------------- live weather

function showWeather(lw: LiveWeather | null) {
  const box = $('wx');
  const dl = $('wx-decoded');
  dl.replaceChildren();
  if (!lw) {
    box.classList.add('off');
    $('wx-raw').textContent = 'No current METAR available. The session will use generated weather.';
    $('wx-age').textContent = '';
    $<HTMLSelectElement>('opt-wx').value = 'random';
    return;
  }
  const m = lw.metar;
  $('wx-raw').textContent = m.raw;
  $('wx-age').textContent = lw.ageMin !== null ? `${Math.max(0, Math.round(lw.ageMin))} min ago` : '';
  const row = (k: string, v: string) => {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  };
  const w = m.wind;
  if (w) {
    const dir = w.dir === null ? 'variable' : `${String(w.dir).padStart(3, '0')}°`;
    row('Wind', w.speed === 0 ? 'calm' : `${dir} at ${w.speed} kt${w.gust ? `, gusts ${w.gust} kt` : ''}`);
  }
  if (m.visibility !== null) row('Visibility', m.cavok ? 'CAVOK' : m.visibility >= 9999 ? '10 km or more' : `${m.visibility} m`);
  const cover = { FEW: 'few', SCT: 'scattered', BKN: 'broken', OVC: 'overcast', VV: 'sky obscured' } as const;
  const layers = m.clouds.map((c) => `${cover[c.cover]} ${c.base} ft${c.type ? ` ${c.type}` : ''}`);
  row('Cloud', m.cavok ? 'none below 5000 ft' : layers.length ? layers.join(', ') : 'no significant cloud');
  const c = ceiling(m);
  if (c !== null) row('Ceiling', `${c} ft`);
  if (m.qnh !== null) row('QNH', `${m.qnh} hPa`);
  const cfg = runwayConfigFor(m);
  row('Runways', `${cfg === '26' ? '26L and 26R' : '08L and 08R'} in use${lowVisibility(m) ? ', low visibility' : ''}`);
}

// ---------------------------------------------------------------- demo radar behind the hero

function startDemo(lw: LiveWeather | null) {
  const canvas = $<HTMLCanvasElement>('demo');
  const config = lw ? runwayConfigFor(lw.metar) : '26';
  const world = new World({ seed: Math.floor(Math.random() * 1e9), config, meanInterval: 80, depInterval: 80, metar: lw?.metar ?? null });
  // Warm up so the picture is busy from the first frame; everything is left on its published procedure.
  for (let i = 0; i < 1200; i++) world.step(1);
  const scope = new RadarScope(canvas, world, { interactive: false });
  scope.sweep();
  let simT = 0;
  let last = performance.now();
  const frame = (now: number) => {
    simT += Math.min(0.25, (now - last) / 1000) * 3; // 3x real time
    last = now;
    while (simT >= 1) {
      world.step(1);
      simT -= 1;
      if (world.time % 4 === 0) scope.sweep();
    }
    scope.draw(now);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
loadLiveWeather().then((lw) => {
  showWeather(lw);
  if (!reduceMotion) startDemo(lw);
});
