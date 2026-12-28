import { AIRPORTS, CONFIGS, ICAO } from '../data/airport';
import { altFromFL } from './airspace';
import { angleDiff, norm360 } from './geo';
import { ceiling, headwind, parseMetar } from './metar';
import { spellChars, spokenDigits, spokenRunway } from './phraseology';
import { Rng } from './rng';
import type { World } from './world';

export type WeatherMode = 'steady' | 'dynamic' | 'front';
const PERIOD = 600;
const skies = ['CAVOK', '8000 SCT020 BKN040', '4000 RA BKN010', '1200 -RA BR OVC002'];

export function skyReport(w: World) {
  const m = w.conditions;
  const base = ceiling(m);
  const visibility = m.visibility;
  return [
    visibility === 9999 ? '10 km or more' : visibility != null ? visibility + ' m' : 'Visibility unavailable',
    ...m.weather,
    base != null ? 'ceiling ' + base + ' ft' : m.cavok ? 'CAVOK' : m.clouds.map(c => c.cover + ' ' + c.base + ' ft').join(' '),
    m.temp != null && m.temp + ' °C',
  ].filter(Boolean).join(' · ');
}

export function windText(w: World) {
  const m = w.conditions.wind;
  const wind = w.wind.at(0);
  const dir = m?.dir === null ? 'VRB' : String(Math.round(wind.dir) % 360).padStart(3, '0');
  return dir + '/' + String(Math.round(wind.speed)).padStart(2, '0') + (m?.gust ? 'G' + m.gust : '') + 'KT';
}

function spokenReport(w: World) {
  const { visibility, wind, weather } = w.conditions;
  const base = ceiling(w.conditions);
  const surface = w.wind.at(0);
  const direction = wind?.dir === null ? 'variable' : spokenDigits(Math.round(surface.dir) % 360, 3) + ' degrees';
  return [
    AIRPORTS[ICAO] + ' information ' + spellChars(w.atis),
    spellChars(w.utcString().slice(0, 5).replace(':', '')) + ' Zulu',
    'I L S approaches runway ' + w.arrivalRunways.map(spokenRunway).join(' and '),
    'Departures runway ' + w.departureRunways.map(spokenRunway).join(' and '),
    'Wind ' + direction + ' ' + spokenDigits(Math.round(surface.speed)) + ' knots' +
      (wind?.gust ? ' gusting ' + spokenDigits(wind.gust) : ''),
    visibility != null && ('Visibility ' + (visibility === 9999 ? '10 kilometers or more' : visibility + ' meters')),
    weather.some(code => code.includes('RA')) && 'Rain',
    weather.some(code => code.includes('FG')) && 'Fog',
    base != null && 'Ceiling ' + base + ' feet',
    'Q N H ' + spokenDigits(w.qnh),
    'Transition level ' + spokenDigits(w.transitionLevel, 3),
    w.lvp && 'Low visibility procedures in operation',
  ].filter(Boolean).join('. ');
}

interface Target { dir: number; speed: number; pressure: number; sky: number }

/** Simulated forecasts use a private random stream, independent of traffic and player actions. */
export class AirportWeather {
  private rng: Rng;
  private from: Target;
  private to: Target;
  private segment = 0;
  private issued = 0;
  private closed = '';
  private lastWind: { dir: number; speed: number };
  bulletin = '';
  spoken = '';
  pending?: string;
  clearSince?: number;

  constructor(private w: World, public readonly mode: WeatherMode, seed: number) {
    this.rng = new Rng(seed ^ 0x6a2f);
    this.lastWind = w.wind.at(0);
    this.from = { ...this.lastWind, pressure: w.qnh, sky: w.lvp ? 3 : w.metar?.weather.length ? 2 : 0 };
    this.to = this.next();
    this.publish(true);
  }

  get opposite() {
    return CONFIGS[this.w.config === CONFIGS[0] ? 1 : 0];
  }

  get component() {
    const w = this.w, r = w.airspace.runways.get(w.arrivalRunways[0])!;
    return headwind(w.wind.surfaceDir, w.wind.surfaceSpeed, r.course);
  }

  get advisory() {
    if (this.w.conditions.wind?.dir === null || this.component > -5) return '';
    return Math.round(-this.component) + ' kt tailwind · consider RWY ' + this.opposite;
  }

  private next(): Target {
    const { dir, pressure, sky } = this.from;
    if (this.mode === 'front' && this.segment < 3) {
      const course = this.w.airspace.runways.get(this.w.arrivalRunways[0])!.course;
      const target = this.segment === 0 ? course + 180 : this.from.dir;
      return { dir: norm360(target), speed: [12, 8, 10][this.segment],
        pressure: pressure + [-2, -1, 2][this.segment], sky: [2, 3, 1][this.segment] };
    }
    return {
      dir: norm360(dir + this.rng.int(-55, 55)), speed: this.rng.int(4, 19),
      pressure: Math.max(980, Math.min(1040, pressure + this.rng.int(-2, 2))),
      sky: Math.max(0, Math.min(3, sky + this.rng.int(-1, 1))),
    };
  }

  remoteOutlook?: string;

  get outlook() {
    if (this.remoteOutlook) return this.remoteOutlook;
    if (this.mode === 'steady') return 'Steady weather';
    const minutes = Math.ceil(((this.segment + 1) * PERIOD - this.w.time) / 60);
    return 'In ' + minutes + ' min · ' + String(Math.round(this.to.dir) % 360).padStart(3, '0') +
      '° ' + this.to.speed + ' kt · QNH ' + this.to.pressure + ' · ' + skies[this.to.sky];
  }

  private evolve() {
    const w = this.w;
    const old = w.qnh;
    while (w.time >= (this.segment + 1) * PERIOD) {
      this.segment++;
      this.from = this.to;
      this.to = this.next();
    }
    const t = (w.time % PERIOD) / PERIOD;
    const a = this.from, b = this.to;
    w.wind.surfaceDir = norm360(a.dir + angleDiff(a.dir, b.dir) * t);
    w.wind.surfaceSpeed = a.speed + (b.speed - a.speed) * t;
    w.qnh = Math.round(a.pressure + (b.pressure - a.pressure) * t);
    if (w.qnh !== old) {
      for (const ac of w.aircraft) {
        if (ac.clearedIsFL && ac.clearedFL !== null) ac.clearedAlt = altFromFL(ac.clearedFL, w.qnh);
      }
    }
    // Keep the original observation intact. Sky conditions change at forecast boundaries.
    if (this.segment && w.conditions.raw !== skies[a.sky]) {
      w.conditions = { ...parseMetar(skies[a.sky]), temp: w.metar?.temp ?? null };
    }
    if (!this.segment && w.metar && w.conditions === w.metar) w.conditions = { ...w.metar, wind: null };
    const wind = w.wind.at(0);
    return old !== w.qnh || w.time - this.issued >= 300 ||
      Math.abs(angleDiff(this.lastWind.dir, wind.dir)) >= 30 || Math.abs(this.lastWind.speed - wind.speed) >= 5;
  }

  private closures() {
    const w = this.w;
    return w.ops?.inspections.size ? w.arrivalRunways.filter(id => w.tower.closed(id) > w.time).join(' / ') : '';
  }

  private publish(initial = false) {
    const w = this.w;
    if (!initial) w.atis = String.fromCharCode(65 + (w.atis.charCodeAt(0) - 64) % 26);
    this.issued = w.time;
    this.closed = this.closures();
    this.lastWind = w.wind.at(0);
    this.spoken = [
      spokenReport(w),
      this.closed && 'Closed for inspection, runway ' + this.closed.split(' / ').map(spokenRunway).join(' and '),
      this.pending && 'Expect change to runway ' + spokenRunway(this.pending),
      'Advise on initial contact you have information ' + spellChars(w.atis),
    ].filter(Boolean).join('. ');
    this.bulletin = [
      AIRPORTS[ICAO] + ' information ' + spellChars(w.atis).toUpperCase() + ' · ' + w.utcString().slice(0, 5) + 'Z',
      'ILS ' + w.arrivalRunways.join(' / ') + ' · Departures ' + w.departureRunways.join(' / '),
      'Wind ' + windText(w) + ' · QNH ' + w.qnh + ' · TL FL' + String(w.transitionLevel).padStart(3, '0'),
      skyReport(w),
      w.lvp && 'Low visibility · new VFR traffic suspended',
      this.closed && 'Closed for inspection · ' + this.closed,
      this.pending && 'Change to ' + this.pending + ' planned',
    ].filter(Boolean).join('\n');
    if (!initial) w.sys('ATIS ' + w.atis + ' · ' + windText(w) + ' · QNH ' + w.qnh + ' · RWY ' + w.config +
      (this.closed ? ' · CLOSED ' + this.closed : '') + (w.lvp ? ' · LOW VISIBILITY' : '') + (this.pending ? ' → ' + this.pending : ''));
  }

  toggleChange() {
    this.pending = this.pending ? undefined : this.opposite;
    this.clearSince = this.pending && !this.w.changeBlockers().length ? this.w.time : undefined;
    this.w.sys(this.pending ? 'Runway change planned · new traffic paused' : 'Runway change cancelled · traffic resumed');
    this.publish();
  }

  tick() {
    const w = this.w;
    const previous = w.conditions;
    let update = this.mode !== 'steady' && this.evolve();
    if (this.pending) {
      if (w.changeBlockers().length) this.clearSince = undefined;
      else this.clearSince ??= w.time;
      if (this.clearSince !== undefined && w.time - this.clearSince >= 90) {
        w.config = w.traffic.config = this.pending;
        if (w.vfr) w.vfr.runway = w.departureRunways[0];
        this.pending = this.clearSince = undefined;
        w.sys('Runway change complete · ' + w.config + ' active · traffic resumed');
        update = true;
      }
    }
    if (update || previous !== w.conditions || this.closed !== this.closures()) this.publish();
  }
}
