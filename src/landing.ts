import './landing.css';
import { positions, type Position } from './sim/controllers';
import { DEFAULTS, RATES, VFR_RATES, defaultVoice, settingsQuery, type Settings } from './game/settings';
import { loadLiveWeather, runwayConfigFor, type LiveWeather } from './game/weather';
import { ceiling, lowVisibility } from './sim/metar';
import { World } from './sim/world';
import { hasApron } from './sim/aerodrome';
import { AIRPORTS, CONFIGS, ICAO, RUNWAY_NAMES, type Icao } from './data/airport';
import { RadarScope } from './ui/radar/scope';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------- setup form

const airport = $<HTMLSelectElement>('opt-apt');
for (const [id, name] of Object.entries(AIRPORTS)) airport.add(new Option(`${id} · ${name}`, id, false, id === ICAO));
// The airport's data is chosen at module load, so switching it reloads the page.
airport.addEventListener('change', () => (location.search = airport.value === 'EDDM' ? '' : `?apt=${airport.value}`));
const rwySelect = $<HTMLSelectElement>('opt-rwy');
CONFIGS.forEach((c, i) => rwySelect.add(new Option(`${RUNWAY_NAMES[c]} (${i ? 'easterly' : 'westerly'})`, c)));
const airportName = AIRPORTS[ICAO as Icao];
$('wx-title').textContent = `${airportName} METAR`;
$('wx-raw').textContent = `Loading the latest ${airportName} METAR`;
$('hero-name').textContent = `${airportName} Airport.`;

for (const key of ['arr', 'dep'] as const) {
  const sel = $<HTMLSelectElement>(`opt-${key}`);
  for (const r of RATES[key]) sel.add(new Option(r.label, String(r.value), false, r.value === DEFAULTS[key]));
}
const vfrSelect = $<HTMLSelectElement>('opt-vfr');
for (const r of VFR_RATES) vfrSelect.add(new Option(r.label, String(r.value), false, r.value === DEFAULTS.vfr));
$('vfr-rate').hidden = !DEFAULTS.vfr;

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

const operations = $<HTMLSelectElement>('opt-living');
const weatherMode = $<HTMLSelectElement>('opt-wx');
const realism = $<HTMLSelectElement>('opt-realism');
const events = $<HTMLSelectElement>('opt-events');
realism.addEventListener('change', updateOperations);
function updateOperations() {
  const living = operations.value === '1';
  $('realism-row').hidden = !living;
  $('events-row').hidden = !living || realism.value === 'beginner';
  $('start-time').hidden = !living || weatherMode.value === 'live';
  $('living-note').textContent = living
    ? realism.value === 'beginner' ? 'Guided clearances, accurate readbacks and no emergencies.'
      : realism.value === 'expert' ? 'Use full Tower clearances and check readbacks carefully. Default emergencies average 30 minutes apart.'
      : 'Traffic peaks, pilot requests, occasional readback mistakes and rare priority calls.'
    : 'Steady traffic with standard runway timing and crew readiness.';
}
operations.addEventListener('change', updateOperations);
weatherMode.addEventListener('change', updateOperations);
updateOperations();

const station = $<HTMLSelectElement>('opt-station');
const arrivals = $<HTMLSelectElement>('opt-arr');
const departures = $<HTMLSelectElement>('opt-dep');
const names: Record<Position, string> = {
  DEL: 'DEL · Delivery', APR: 'APR · Apron', GRD: 'GRD · Ground', TWR: 'TWR · Tower',
  APP: 'APP · Approach', DEP: 'DEP · Departure', 'APP/DEP': 'Approach / Departure',
  'APR/GRD/TWR': 'Apron / Ground / Tower',
};
const modes = document.querySelectorAll<HTMLInputElement>('input[name="mode"]');
function updateMode() {
  const mode = Array.from(modes).find(input => input.checked)!.value;
  const previous = station.value.replace(/^AI-/, '') || 'APP/DEP';
  station.replaceChildren();
  $('position').hidden = mode === 'continuous';
  if (mode === 'continuous') {
    station.add(new Option('All stations', 'ALL'));
    $('mode-note').textContent = 'Work all stations. Follow each flight across frequencies, from stand to Center or approach to gate.';
  } else if (mode === 'staffed') {
    $('mode-note').textContent = 'Choose one or more stations. AI controllers handle the rest and pass flights to you.';
    for (const id of positions) if (hasApron || id !== 'APR') station.add(new Option(names[id], 'AI-' + id, false, previous === id));
  } else {
    $('mode-note').textContent = 'Practise one position in isolation. Flights leave your workload after handoff.';
    for (const id of ['DEL', 'APR', 'GRD', 'TWR', 'APP/DEP'] as const)
      if (hasApron || id !== 'APR') station.add(new Option(names[id], id === 'APP/DEP' ? '' : id, false, previous === id));
  }
  updateTraffic();
}
for (const input of modes) input.addEventListener('change', updateMode);

let previousArrivals = arrivals.value;
function updateTraffic() {
  const delivery = station.value === 'DEL';
  if (delivery && !arrivals.disabled) {
    previousArrivals = arrivals.value;
    arrivals.value = '0';
  } else if (!delivery && arrivals.disabled) {
    arrivals.value = previousArrivals;
  }
  const supportsVfr = ['ALL', 'TWR', 'AI-TWR', 'AI-APR/GRD/TWR'].includes(station.value);
  vfrSelect.disabled = !supportsVfr;
  $('vfr-rate').hidden = !DEFAULTS.vfr || !supportsVfr;
  const needsDep = delivery || ['AI-DEL', 'AI-DEP'].includes(station.value);
  const needsArr = station.value === 'AI-APP';
  if (needsArr && arrivals.value === '0') arrivals.value = String(DEFAULTS.arr);
  arrivals.options[0].disabled = needsArr;
  arrivals.disabled = delivery;
  if (needsDep && departures.value === '0') departures.value = String(DEFAULTS.dep);
  departures.options[0].disabled = needsDep;
}
station.addEventListener('change', updateTraffic);
updateMode();

$<HTMLFormElement>('setup').addEventListener('submit', (e) => {
  e.preventDefault();
  const seed = $<HTMLInputElement>('opt-seed').value.trim();
  const s: Settings = {
    ...(station.value.startsWith('AI-')
      ? { position: station.value.slice(3) as Settings['position'] }
      : { station: (station.value || undefined) as Settings['station'] }),
    arr: arrivals.disabled ? 0 : Number(arrivals.value),
    dep: Number($<HTMLSelectElement>('opt-dep').value),
    vfr: DEFAULTS.vfr && !vfrSelect.disabled ? Number(vfrSelect.value) : 0,
    living: operations.value === '1',
    realism: realism.value as Settings['realism'],
    emergencies: events.value as Settings['emergencies'],
    startMinute: $('start-time').hidden ? undefined : Number($<HTMLSelectElement>('opt-start').value),
    rwy: $<HTMLSelectElement>('opt-rwy').value as Settings['rwy'],
    wx: $<HTMLSelectElement>('opt-wx').value as Settings['wx'],
    voice: $<HTMLSelectElement>('opt-voice').value as Settings['voice'],
    stt: $<HTMLSelectElement>('opt-stt').value as Settings['stt'],
    seed: /^\d+$/.test(seed) ? Number(seed) : null,
  };
  if (s.arr === 0 && s.dep === 0 && s.vfr === 0) {
    arrivals.setCustomValidity('Choose some arrivals or departures to start.');
    arrivals.reportValidity();
    arrivals.setCustomValidity('');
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
    weatherMode.value = 'random';
    updateOperations();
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
  row('Runways', `${RUNWAY_NAMES[cfg]} in use${lowVisibility(m) ? ', low visibility' : ''}`);
}

// ---------------------------------------------------------------- demo radar behind the hero

function startDemo(lw: LiveWeather | null) {
  const canvas = $<HTMLCanvasElement>('demo');
  const config = lw ? runwayConfigFor(lw.metar) : CONFIGS[0];
  const world = new World({ seed: 42, config, meanInterval: 320, depInterval: 460, metar: lw?.metar ?? null });
  // Warm up so the picture is busy from the first frame; everything is left on its published procedure.
  for (let i = 0; i < 700; i++) world.step(1);
  const scope = new RadarScope(canvas, world, { interactive: false });
  scope.setView({ x: 0, y: 0 }, 38);
  scope.sweep();
  let simT = 0;
  let last = performance.now();
  let animation = 0;
  const frame = (now: number) => {
    simT += Math.min(0.25, (now - last) / 1000) * 3; // 3x real time
    last = now;
    while (simT >= 1) {
      world.step(1);
      simT -= 1;
      scope.sweep();
    }
    scope.draw(now);
    animation = requestAnimationFrame(frame);
  };
  new IntersectionObserver(([entry]) => {
    cancelAnimationFrame(animation);
    if (!entry.isIntersecting) return;
    last = performance.now();
    if (reduceMotion) scope.draw(last);
    else animation = requestAnimationFrame(frame);
  }).observe(canvas);
}

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
loadLiveWeather().then((lw) => {
  showWeather(lw);
  startDemo(lw);
});
