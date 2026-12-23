import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { collect } from '../scripts/fetch-metar.mjs';

const raw = 'EDDM 312350Z 26010KT CAVOK Q1012';
const prior = { raw, observed: '2026-12-31T23:50:00Z', station: 'EDDM' };
beforeEach(() => vi.useFakeTimers().setSystemTime(new Date('2027-01-01T00:05:00Z')));
afterEach(() => vi.useRealTimers());

it('selects by station and actual observation time, including over New Year', async () => {
  const get = vi.fn();
  const best = await collect('EDDM', [
    { icaoId: 'EDDN', rawOb: raw.replace('EDDM', 'EDDN') },
    { icaoId: 'EDDM', rawOb: raw.replace('2350', '2320') },
    { icaoId: 'EDDM', rawOb: 'METAR ' + raw, reportTime: '2027-01-01T00:00:00Z' },
  ], null, get);
  expect(best.observed).toBe('2026-12-31T23:50:00.000Z');
  expect(get).not.toHaveBeenCalled();
});

it('recovers a missing station from the NOAA text feed', async () => {
  const get = vi.fn().mockResolvedValue('2026/12/31 23:50\r\n' + raw);
  const best = await collect('EDDM', [{ icaoId: 'EDDN' }], null, get);
  expect(best.raw).toBe(raw);
  expect(get).toHaveBeenCalledOnce();
});

it('retains a newer local observation and recovers the deployed copy on a clean runner', async () => {
  const get = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(prior);
  expect((await collect('EDDM', null, null, get)).raw).toBe(raw);
  const batch = [{ icaoId: 'EDDM', rawOb: raw.replace('2350', '2320') }];
  expect((await collect('EDDM', batch, prior, get)).raw).toBe(raw);
  expect(await collect('EDDN', null, prior, async () => null)).toBeNull();
});
