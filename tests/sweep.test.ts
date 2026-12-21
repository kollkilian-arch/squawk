import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RadarPicture, RadarScope } from '../src/ui/radar/scope';
import { makeAircraft, makeWorld } from './helpers';

vi.mock('../src/ui/radar/surface', () => ({}));

function canvas() {
  const defaultView = { ResizeObserver: class { observe() {} } };
  return {
    ownerDocument: { defaultView },
    getContext: () => ({}),
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement;
}

describe('scope sweeps', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { createElement: canvas });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([{}, { station: 'ALL' }, { position: 'APP' }, { position: 'DEP' }, { position: 'APP/DEP' }] as const)(
    'holds radar positions between four-second sweeps in %j',
    (options) => {
      const w = makeWorld(options);
      w.time = 17; // Position warm-up can end at any second.
      const ac = makeAircraft();
      w.addAircraft(ac);
      const radar = new RadarPicture();
      const scope = new RadarScope(canvas(), w, { interactive: false, radar });
      scope.setMode('radar');
      const start = ac.pos.x;
      for (let t = 1; t <= 8; t++) {
        w.time++;
        ac.pos.x++;
        scope.sweep();
        const plot = radar.plots.get(ac.id)!;
        scope['progress'] = 0.25;
        expect(scope['displayPosition'](plot).x).toBe(start + 4 * Math.floor(t / 4));
        expect(radar.history.get(ac.id)).toHaveLength(Math.floor(t / 4));
      }
    },
  );

  it('keeps ruler attachments on targets under overlapping labels and shares forecasts across independent displays', () => {
    const w = makeWorld();
    const a = makeAircraft({ pos: { x: 0, y: 0 } });
    const b = makeAircraft({ pos: { x: 6, y: 0 } });
    w.addAircraft(a);
    w.addAircraft(b);
    const radar = new RadarPicture();
    const main = new RadarScope(canvas(), w, { interactive: false, radar });
    const second = new RadarScope(canvas(), w, { interactive: false, radar });
    main.sweep();
    second.sweep();
    second.applyOptions(main.opts);
    second.setOption('compact', true);
    second.setOption('historyDots', 2);
    expect(main.opts.compact).toBe(false);
    expect(main.opts.historyDots).toBe(6);
    const pixel = main['toScreen'](b.pos);
    main['labelRects'] = [{ id: a.id, x: pixel.x - 3, y: pixel.y - 3, w: 70, h: 40 }];
    const end = main['anchorAt'](pixel, true);
    expect(end).toEqual({ ac: b.id });
    const ruler = { a: { ac: a.id }, b: end };
    const lines = main.rulerText(ruler)!;
    expect(lines[1]).toContain('CPA');
    expect(lines[2]).toContain('VERT');
    const picture = main.forecast;
    b.pos.x += 3;
    w.time += 3;
    second.sweep();
    expect(second.forecast).toBe(picture);
    expect(second.rulerText(ruler)).toEqual(lines);
    w.time++;
    second.sweep();
    expect(second.forecast).not.toBe(picture);
    expect(main.forecast).toBe(second.forecast);
    expect(main.rulerText(ruler)![0]).toContain('9.0 NM');
  });

  it('updates both local views every second without resampling radar on view changes or pop-out', () => {
    const w = makeWorld({ station: 'ALL' });
    const ac = makeAircraft();
    w.addAircraft(ac);
    const radar = new RadarPicture();
    const options = { interactive: false, radar };
    const mini = new RadarScope(canvas(), w, { ...options, mini: true });
    const main = new RadarScope(canvas(), w, options);
    const start = ac.pos.x;
    for (const view of ['surface', 'tower'] as const) {
      main.setMode(view);
      for (let i = 0; i < 2; i++) {
        w.time++;
        ac.pos.x++;
        main.sweep();
        mini.sweep();
        expect(main['plots'].get(ac.id)?.pos.x).toBe(ac.pos.x);
        expect(main['history'].get(ac.id)).toHaveLength(i + 1);
      }
      main.setMode('radar');
      const popup = new RadarScope(canvas(), w, options);
      popup.setMode('radar');
      for (const scope of [main, mini, popup]) {
        expect(scope['plots'].get(ac.id)?.pos.x).toBe(w.time === 4 ? ac.pos.x : start);
        expect(scope['history'].get(ac.id)).toHaveLength(w.time === 4 ? 1 : 0);
      }
    }
  });
});
