import { Session } from './game/session';
import { readSettings } from './game/settings';
import { CONFIGS } from './data/airport';
import { loadLiveWeather, runwayConfigFor } from './game/weather';

const settings = readSettings(location.search);
const weather = settings.wx === 'live' ? await loadLiveWeather() : null;
const config = settings.rwy !== 'auto' ? settings.rwy : weather ? runwayConfigFor(weather.metar) : CONFIGS[0];
const seed = settings.seed ?? Math.floor(Math.random() * 1e9);

const now = new Date();
const session = new Session({
  seed,
  living: settings.living,
  station: settings.station,
  position: settings.position,
  meanInterval: settings.arr,
  depInterval: settings.dep,
  vfrInterval: settings.vfr,
  config,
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
