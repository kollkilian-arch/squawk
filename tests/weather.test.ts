import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadLiveWeather } from '../src/game/weather';
import { ceiling, configForWind, lowVisibility, parseMetar } from '../src/sim/metar';
import { readSettings, settingsQuery, DEFAULTS } from '../src/game/settings';
import { makeWorld } from './helpers';

describe('METAR decoding', () => {
  it('decodes a typical Munich METAR', () => {
    const m = parseMetar('EDDM 191220Z AUTO 06005KT 6000 SCT001 01/00 Q0998 NOSIG');
    expect(m.station).toBe('EDDM');
    expect(m.time).toEqual({ day: 19, hour: 12, minute: 20 });
    expect(m.auto).toBe(true);
    expect(m.wind).toEqual({ dir: 60, speed: 5, gust: null, variable: null });
    expect(m.visibility).toBe(6000);
    expect(m.clouds).toEqual([{ cover: 'SCT', base: 100, type: null }]);
    expect(m.temp).toBe(1);
    expect(m.dewpoint).toBe(0);
    expect(m.qnh).toBe(998);
    expect(m.trend).toBe('NOSIG');
    expect(ceiling(m)).toBeNull();
  });

  it('handles gusts, variable wind, CAVOK, minus temperatures and weather', () => {
    const m = parseMetar('METAR EDDM 010850Z 25018G32KT 220V290 CAVOK M03/M08 Q1031 BECMG 27012KT');
    expect(m.wind).toEqual({ dir: 250, speed: 18, gust: 32, variable: [220, 290] });
    expect(m.cavok).toBe(true);
    expect(m.temp).toBe(-3);
    expect(m.dewpoint).toBe(-8);
    expect(m.trend).toBe('BECMG 27012KT');
    const f = parseMetar('EDDM 020650Z VRB02KT 0300 R26L/0550N FG VV001 M01/M01 Q1022');
    expect(f.wind?.dir).toBeNull();
    expect(f.visibility).toBe(300);
    expect(f.weather).toContain('FG');
    expect(ceiling(f)).toBe(100);
    expect(lowVisibility(f)).toBe(true);
    const ts = parseMetar('EDDM 151550Z 30015G28KT 4000 +TSRA BKN025CB 22/18 Q1009');
    expect(ts.weather).toContain('+TSRA');
    expect(ts.clouds[0]).toEqual({ cover: 'BKN', base: 2500, type: 'CB' });
    expect(ceiling(ts)).toBe(2500);
  });

  it('picks the runway direction from the wind', () => {
    const c26 = 263.4;
    expect(configForWind({ dir: 60, speed: 5, gust: null, variable: null }, c26)).toBe('08');
    expect(configForWind({ dir: 260, speed: 12, gust: null, variable: null }, c26)).toBe('26');
    // light wind or a small tailwind stays on 26
    expect(configForWind({ dir: 90, speed: 3, gust: null, variable: null }, c26)).toBe('26');
    expect(configForWind({ dir: 350, speed: 10, gust: null, variable: null }, c26)).toBe('26');
    expect(configForWind({ dir: null, speed: 6, gust: null, variable: null }, c26)).toBe('26');
    expect(configForWind(null, c26)).toBe('26');
  });

  it('drives the simulation wind, QNH and clock', () => {
    const w = makeWorld({ metar: parseMetar('EDDM 191220Z 06005KT 6000 SCT001 01/00 Q0998 NOSIG'), config: '08' });
    expect(w.qnh).toBe(998);
    expect(w.wind.at(0)).toEqual({ dir: 60, speed: 5 });
    expect(w.utcString().slice(0, 5)).toBe('12:25');
    expect(w.transitionLevel).toBe(70);
  });
});

describe('session settings in the URL', () => {
  it('round-trips and falls back to defaults', () => {
    const s = { arr: 75, dep: 0, vfr: 0, rwy: '08' as const, wx: 'random' as const, seed: 42, voice: 'browser' as const, stt: 'local' as const };
    expect(readSettings(`?${settingsQuery(s)}`)).toEqual(s);
    expect(readSettings('')).toEqual({ ...DEFAULTS, voice: 'browser' });
    expect(readSettings('?voice=off').voice).toBe('off');
    expect(readSettings('?stt=cloud').stt).toBe('browser');
    expect(readSettings('?rwy=33&wx=foo&seed=abc&arr=-5').rwy).toBe('auto');
    expect(readSettings('?arr=-5').arr).toBe(0);
  });
});

describe('live weather age', () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([[10, true], [600, true], [800, false]])('report %i min old is used: %s', async (age, used) => {
    const observed = new Date(Date.now() - age * 60000).toISOString();
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ raw: 'EDDM 191220Z 06005KT 6000 SCT001 01/00 Q0998', observed })));
    expect((await loadLiveWeather()) !== null).toBe(used);
  });
});
