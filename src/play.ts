import { Session } from './game/session';
import { readSettings } from './game/settings';
import { lessonOptions } from './game/lesson';
import { CONFIGS, ICAO } from './data/airport';
import { loadLiveWeather, runwayConfigFor } from './game/weather';

const settings = readSettings(location.search);
const tutorial = ICAO === 'EDDN' && new URLSearchParams(location.search).get('tutorial') === '1';
const weather = !tutorial && settings.wx === 'live' ? await loadLiveWeather() : null;
const config = settings.rwy !== 'auto' ? settings.rwy : weather ? runwayConfigFor(weather.metar) : CONFIGS[0];
const seed = settings.seed ?? Math.floor(Math.random() * 1e9);

const now = new Date();
const session = new Session(tutorial ? lessonOptions : {
  seed,
  weatherMode: settings.weatherMode,
  living: settings.living,
  realism: settings.realism,
  emergencies: settings.emergencies,
  station: settings.station,
  position: settings.position,
  meanInterval: settings.arr,
  depInterval: settings.dep,
  vfrInterval: settings.vfr,
  config,
  metarAgeMin: weather?.ageMin,
  metar: weather?.metar ?? null,
  // With live weather the session clock starts at the real UTC time.
  startUtc: weather
    ? now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 + now.getUTCSeconds()
    : (settings.startMinute ?? 840) * 60,
  wantedLive: settings.wx === 'live',
  voice: settings.voice,
  stt: settings.stt,
});
(window as unknown as { atc: Session }).atc = session; // handy for debugging in the console
document.getElementById('boot')!.hidden = true;
document.getElementById('cmd')!.focus();
