import { describe, expect, it } from 'vitest';
import { makeAircraft, makeWorld } from './helpers';

describe('radio queue', () => {
  it('lets pilots on different frequencies call in the same second', () => {
    const w = makeWorld({ station: 'ALL', spawn: false });
    expect(w.local?.linked).toBe(true);
    const arr = makeAircraft({ id: 'a', callsign: 'DLH1', kind: 'arr' });
    const dep = makeAircraft({ id: 'b', callsign: 'DLH2', kind: 'dep', sid: [...w.airspace.sids.keys()][0] });
    w.addAircraft(arr);
    w.addAircraft(dep);
    const heard: string[] = [];
    w.onTransmission((t) => t.from === 'PILOT' && heard.push(t.callsign!));
    w.queuePilot(arr, { text: 'one', spoken: 'one' });
    w.queuePilot(arr, { text: 'two', spoken: 'two' });
    w.queuePilot(dep, { text: 'three', spoken: 'three' });
    w.step();
    // DLH1's second call waits for its own frequency; DLH2 is on another one.
    expect(heard).toEqual(['DLH1', 'DLH2']);
  });
});
