import './landing.css';
import { positions, type Position } from './sim/controllers';
import { DEFAULTS, RATES, VFR_RATES, defaultVoice, settingsQuery, type Settings } from './game/settings';
import { loadLiveWeather, refreshMetar, runwayConfigFor, type LiveWeather } from './game/weather';
import { ceiling, lowVisibility } from './sim/metar';
import { World } from './sim/world';
import { hasApron } from './sim/aerodrome';
import { AIRPORTS, CONFIGS, ICAO, RUNWAY_NAMES, type Icao } from './data/airport';
import { RadarScope } from './ui/radar/scope';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------- setup form

const airport = $<HTMLSelectElement>('opt-apt');
for (const [id, name] of Object.entries(AIRPORTS)) airport.add(new Option(`${id} ${name}`, id, false, id === ICAO));
// The airport's data is chosen at module load, so switching it reloads the page.
airport.addEventListener('change', () => (location.search = airport.value === 'EDDM' ? '' : `?apt=${airport.value}`));
const rwySelect = $<HTMLSelectElement>('opt-rwy');
CONFIGS.forEach((c, i) => rwySelect.add(new Option(`${RUNWAY_NAMES[c]} (${i ? 'easterly' : 'westerly'})`, c)));
const airportName = AIRPORTS[ICAO as Icao];
$('wx-title').textContent = `${airportName} METAR`;
$('wx-raw').textContent = `Loading the latest ${airportName} METAR`;
$('hero-name').textContent = airportName;
$('icao').textContent = ICAO;
function updateClock() {
  $('clock').textContent = new Date().toISOString().slice(11, 19) + ' UTC';
}
updateClock();
setInterval(updateClock, 1000);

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

const weatherMode = $<HTMLSelectElement>('opt-wx');
const realism = $<HTMLSelectElement>('opt-realism');
const events = $<HTMLSelectElement>('opt-events');
realism.addEventListener('change', () => {
  if (realism.value === 'steady') $<HTMLSelectElement>('opt-evolve').value = 'steady';
  updateOperations();
});
function updateOperations() {
  const living = realism.value !== 'steady';
  $('events-row').hidden = !living || realism.value === 'beginner';
  $('start-time').hidden = !living || weatherMode.value === 'live';
  $('living-note').textContent = living
    ? realism.value === 'beginner' ? 'Guided clearances, accurate readbacks and no emergencies.'
      : realism.value === 'expert' ? 'Full Tower clearances and more frequent readback errors.'
      : 'Traffic peaks, pilot requests and occasional readback errors.'
    : 'Even traffic with no random disruptions.';
}
weatherMode.addEventListener('change', updateOperations);
updateOperations();

const station = $<HTMLSelectElement>('opt-station');
const arrivals = $<HTMLSelectElement>('opt-arr');
const departures = $<HTMLSelectElement>('opt-dep');
const names: Record<Position, string> = {
  DEL: 'DEL Delivery', APR: 'APR Apron', GRD: 'GRD Ground', TWR: 'TWR Tower',
  APP: 'APP Approach', DEP: 'DEP Departure', 'APP/DEP': 'Approach / Departure',
  'APR/GRD/TWR': 'Apron / Ground / Tower',
};
const modes = document.querySelectorAll<HTMLInputElement>('input[name="mode"]');
const coop = () => document.querySelector<HTMLInputElement>('input[name="mode"]:checked')?.value === 'coop';
if (import.meta.env.DEV) $('coop-mode').hidden = false;
else fetch('/crew/status.json').then(r => r.ok ? r.json() : null).then(data => {
  if (data?.available) $('coop-mode').hidden = false;
}).catch(() => { /* Co-op stays hidden. */ });

const code = $<HTMLInputElement>('room-code');
$('join-room').onclick = () => {
  const room = code.value.trim().toUpperCase();
  if (!/^[MN][A-HJ-NP-Z2-9]{7}$/.test(room)) {
    $('join-error').hidden = false;
    $('join-error').textContent = 'Enter the eight characters from the host’s room panel.';
    code.focus();
    return;
  }
  const params = new URLSearchParams({ apt: room[0] === 'N' ? 'EDDN' : 'EDDM',
    voice: $<HTMLSelectElement>('opt-voice').value, stt: sttSelect.value });
  location.href = 'play?' + params + '#room=' + room;
};
code.onkeydown = e => {
  if (e.key === 'Enter') { e.preventDefault(); $('join-room').click(); }
};
function updateMode() {
  const mode = Array.from(modes).find(input => input.checked)!.value;
  const previous = station.value.replace(/^AI-/, '') || 'APP/DEP';
  station.replaceChildren();
  $('crew-join').hidden = !coop();
  $('start-session').firstChild!.textContent = coop() ? 'Create private room ' : 'Start session ';
  $('position').hidden = mode === 'continuous';
  if (mode === 'continuous') {
    station.add(new Option('All stations', 'ALL'));
    $('mode-note').textContent = 'Run every station from the gate to the airspace boundary.';
  } else if (mode === 'coop') {
    $('mode-note').textContent = '2–4 controllers · Join with a code or host using the settings below. AI covers open positions.';
    for (const id of positions) if (!id.includes('/') && (hasApron || id !== 'APR'))
      station.add(new Option(names[id], 'AI-' + id, false, id === 'TWR'));
  } else if (mode === 'staffed') {
    $('mode-note').textContent = 'Choose your position. AI controllers work the other stations.';
    for (const id of positions) if (hasApron || id !== 'APR') station.add(new Option(names[id], 'AI-' + id, false, previous === id));
  } else {
    $('mode-note').textContent = 'Focus on one position. Your work ends at handoff.';
    for (const id of ['DEL', 'APR', 'GRD', 'TWR', 'APP/DEP'] as const)
      if (hasApron || id !== 'APR') station.add(new Option(names[id], id === 'APP/DEP' ? '' : id, false, previous === id));
  }
  updateTraffic();
}
for (const input of modes) input.addEventListener('change', updateMode);

const trafficOptions = document.querySelectorAll<HTMLInputElement>('input[name="traffic"]');
const customTraffic = $('traffic-mix');
function showTrafficRates() {
  const rates = [arrivals, departures, vfrSelect]
    .filter(select => !select.disabled && select.value !== '0')
    .map(select => {
      const hourly = Math.round(3600 / Number(select.value));
      return hourly + ' ' + (select === arrivals ? 'arrivals' : select === departures ? 'departures' : 'VFR flights');
    });
  $('traffic-note').textContent = rates.length
    ? 'About ' + new Intl.ListFormat('en', { style: 'short' }).format(rates) + ' per hour.'
    : 'Choose at least one type of traffic.';
}
for (const select of [arrivals, departures, vfrSelect]) select.addEventListener('change', showTrafficRates);

let previousArrivals = arrivals.value;
for (const option of trafficOptions) option.addEventListener('change', () => {
  customTraffic.hidden = option.value !== 'custom';
  if (!customTraffic.hidden) return;
  // Each airport lists its own intervals in Light, Medium, Busy order.
  const index = Number(option.value);
  previousArrivals = String(RATES.arr[index].value);
  if (!arrivals.disabled) arrivals.value = previousArrivals;
  departures.value = String(RATES.dep[index].value);
  if (DEFAULTS.vfr) vfrSelect.value = String(VFR_RATES[index].value);
  showTrafficRates();
});

function updateTraffic() {
  const delivery = station.value === 'DEL';
  if (delivery && !arrivals.disabled) {
    previousArrivals = arrivals.value;
    arrivals.value = '0';
  } else if (!delivery && arrivals.disabled) {
    arrivals.value = previousArrivals;
  }
  const supportsVfr = coop() || ['ALL', 'TWR', 'AI-TWR', 'AI-APR/GRD/TWR'].includes(station.value);
  vfrSelect.disabled = !DEFAULTS.vfr || !supportsVfr;
  $('vfr-rate').hidden = !DEFAULTS.vfr || !supportsVfr;
  const needsDep = delivery || ['AI-DEL', 'AI-DEP'].includes(station.value);
  const needsArr = station.value === 'AI-APP';
  if (needsArr && arrivals.value === '0') arrivals.value = String(DEFAULTS.arr);
  arrivals.options[0].disabled = needsArr;
  arrivals.disabled = delivery;
  if (needsDep && departures.value === '0') departures.value = String(DEFAULTS.dep);
  departures.options[0].disabled = needsDep;
  showTrafficRates();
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
    dep: Number(departures.value),
    vfr: DEFAULTS.vfr && !vfrSelect.disabled ? Number(vfrSelect.value) : 0,
    living: realism.value !== 'steady',
    realism: realism.value === 'steady' ? 'standard' : realism.value as Settings['realism'],
    emergencies: events.value as Settings['emergencies'],
    startMinute: $('start-time').hidden ? undefined : Number($<HTMLSelectElement>('opt-start').value),
    rwy: $<HTMLSelectElement>('opt-rwy').value as Settings['rwy'],
    weatherMode: $<HTMLSelectElement>('opt-evolve').value as Settings['weatherMode'],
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
  location.href = `play?${settingsQuery(s)}${coop() ? "&coop=create" : ""}`;
});

// ---------------------------------------------------------------- live weather

function showWeather(lw: LiveWeather | null) {
  const box = $<HTMLDetailsElement>('wx');
  if (!lw || lw.ageMin > 60) box.open = true;
  const dl = $('wx-decoded');
  dl.replaceChildren();
  if (!lw) {
    $('wx-raw').textContent = 'No current METAR available. The session will use generated weather.';
    $('wx-age').textContent = 'Unavailable';
    return;
  }
  const m = lw.metar;
  $('wx-raw').textContent = m.raw;
  $('wx-age').textContent = `${lw.source} · ${Math.round(lw.ageMin)} min ago`;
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

// ---------------------------------------------------------------- demo radar

function startDemo(lw: LiveWeather | null) {
  const canvas = $<HTMLCanvasElement>('demo');
  const config = lw ? runwayConfigFor(lw.metar) : CONFIGS[0];
  const world = new World({ seed: 42, config, meanInterval: 320, depInterval: 460, metar: lw?.metar ?? null });
  // Warm up so the picture is busy from the first frame; everything is left on its published procedure.
  for (let i = 0; i < 700; i++) world.step(1);
  const scope = new RadarScope(canvas, world, { interactive: false });
  scope.sweep();
  new ResizeObserver(() => {
    // Keep the airport in the open space to the left of the setup form.
    const { width, height } = canvas.getBoundingClientRect();
    const range = ICAO === 'EDDN' ? 45 : 64;
    const nmPerPixel = range / Math.min(width, height);
    const center = width > 940
      ? { x: 0.18 * width * nmPerPixel, y: 0 }
      : { x: 0, y: (height * 0.30 - height / 2) * nmPerPixel };
    scope.setView(center, range);
    scope.draw(performance.now());
  }).observe(canvas);

  // The background only needs repainting when the simulated picture changes.
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let timer: number | undefined;
  function updatePlayback() {
    clearInterval(timer);
    if (reduced.matches || document.hidden) return;
    timer = window.setInterval(() => {
      world.step(1);
      scope.sweep();
      scope.draw(performance.now());
    }, 1000 / 3);
  }
  reduced.addEventListener('change', updatePlayback);
  document.addEventListener('visibilitychange', updatePlayback);
  updatePlayback();
}

const refresh = $<HTMLButtonElement>('wx-refresh');
refresh.onclick = async () => {
  refresh.disabled = true;
  const start = $<HTMLButtonElement>('start-session');
  start.disabled = true;
  $('wx-status').textContent = 'Checking observations…';
  const weather = await refreshMetar();
  start.disabled = false;
  if (weather) showWeather(weather);
  $('wx-status').textContent = weather ? 'Latest available report shown.' : 'Refresh failed. Weather selection unchanged.';
  window.setTimeout(() => { refresh.disabled = false; }, 60000);
};

loadLiveWeather().then((lw) => {
  refresh.disabled = false;
  showWeather(lw);
  startDemo(lw);
});
