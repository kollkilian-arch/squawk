import { describe, expect, it } from 'vitest';
import { segmentTaxiways, squash } from '../src/sim/routing';
import { spokenTaxi, taxiWords } from '../src/ui/comms/speech';
import { makeAircraft } from './helpers';

describe('taxiway names', () => {
  it('splits run-together names into mapped taxiways', () => {
    expect(squash('w 2')).toBe('W2');
    expect(segmentTaxiways(['W', '2', 'D', '2', 'center', '2', 'D', '1'])).toEqual(['W2', 'D2', 'CENTER 2', 'D1']);
    expect(segmentTaxiways(['W2D2CENTER2D1'])).toEqual(['W2', 'D2', 'CENTER 2', 'D1']);
    expect(segmentTaxiways(['N', '4', 'N', 'A', '13'])).toEqual(['N4', 'N', 'A13']);
    expect(segmentTaxiways(['M', 'orange', 'line', 'W', '1'])).toEqual(['M ORANGE', 'W1']);
    expect(segmentTaxiways(['Z', '9'])).toBeUndefined();
  });
});

describe('spoken taxi clearances', () => {
  it('turns speech into the words a route is planned from', () => {
    expect(taxiWords('taxi to holding point runway 26 right via W 2 D 2 center 2 D 1')).toEqual([
      'TO', 'HOLDING', 'POINT', 'RUNWAY', '26R', 'VIA', 'W2', 'D2', 'CENTER 2', 'D1',
    ]);
    expect(taxiWords('taxi to entry N 4 via W 2 D 1')).toEqual(['TO', 'ENTRY', 'N4', 'VIA', 'W2', 'D1']);
    expect(taxiWords('taxi via W 2 and hold short of D 2')).toEqual(['VIA', 'W2', 'HOLD', 'SHORT', 'OF', 'D2']);
    expect(taxiWords('taxi to stand 2 1 2 A via S 5')).toEqual(['TO', 'STAND', '212A', 'VIA', 'S5']);
    expect(taxiWords('taxi to holding point')).toEqual([]);
    expect(taxiWords('taxi via Z 9')).toBeUndefined();
    expect(taxiWords('taxi via W 2 via D 1')).toBeUndefined();
  });

  it('reports the flight and the taxiways heard so far while the clearance is still being spoken', () => {
    const ac = makeAircraft({ callsign: 'DLH123', tele: 'Lufthansa', flightId: '123', kind: 'dep' });
    ac.local = { phase: 'READY', stand: '214', route: [], intersection: 'A13' };
    expect(spokenTaxi('Lufthansa one two three taxi via whiskey two delta one', [ac], null)).toMatchObject({ ac, words: ['VIA', 'W2', 'D1'] });
    expect(spokenTaxi('taxi via whiskey two delta', [ac], ac.id)?.words).toBeUndefined();
    expect(spokenTaxi('cleared to land', [ac], ac.id)).toBeUndefined();
  });
});
