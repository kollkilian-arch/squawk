import { it, expect, vi } from 'vitest';
import { spokenCommand, PushToTalk } from '../src/ui/comms/speech';
import { makeAircraft } from './helpers';

const a = makeAircraft({ callsign: 'DLH123', tele: 'Lufthansa', flightId: '123' });
const b = makeAircraft({ callsign: 'BAW4AB', tele: 'Speedbird', flightId: '4AB' });
it.each([
  ['Lufthansa one two three, contact Munich Ground', 'DLH123 GRD'],
  ['Speedbird four alpha bravo, cleared for takeoff', 'BAW4AB TO'],
  ['Runway two six right, cleared to land', 'DLH123 LAND'],
  ['turn left heading zero niner zero', 'DLH123 L090'],
  ['descend to five thousand feet', 'DLH123 A5000'],
  ['climb flight level one five zero', 'DLH123 FL150'],
  ['cleared ILS approach runway zero eight left', 'DLH123 ILS08L'],
  ['pushback approved', 'DLH123 PUSH'],
  ['taxi to apron entry', 'DLH123 ENTRY'],
  ['contact departure', 'DLH123 DEP'],
  ['hold position', 'DLH123 HOLD'],
  ['go around', 'DLH123 GA'],
  ['speed 180 knots', 'DLH123 S180'],
  ['resume own speed', 'DLH123 SR'],
  ['direct ROKIL', 'DLH123 D ROKIL'],
  ['contact apron', 'DLH123 APR'],
  ['Lufthansa 123, cleared as filed', 'DLH123 CLR'],
])('translates %s', (text, cmd) => expect(spokenCommand(text, [a, b], a.id)).toBe(cmd));

it('rejects unknown callsigns, runway mismatches and partial instructions', () => {
  for (const text of [
    'Lufthansa 124 cleared to land',
    'runway two six left cleared to land',
    'heading 270 and cleared to land',
    'cleared to',
    'cancel takeoff',
  ])
    expect(spokenCommand(text, [a], a.id)).toBeUndefined();
  expect(spokenCommand('contact tower', [a], null)).toBeUndefined();
});

it('transmits once on release and discards cancelled and interim results', () => {
  const stop = vi.fn(),
    abort = vi.fn(),
    sent = vi.fn();
  let result: (e: unknown) => void, end: () => void;
  class Mic {
    onresult = (e: unknown) => {
      void e;
    };
    onend = () => {};
    start() {
      result = this.onresult;
      end = this.onend;
    }
    stop = stop;
    abort = abort;
  }
  vi.stubGlobal('window', { SpeechRecognition: Mic, setTimeout, clearTimeout });
  try {
    const ptt = new PushToTalk();
    ptt.start(vi.fn(), sent);
    result!({ results: [{ isFinal: true, 0: { transcript: 'contact ground' } }] });
    expect(sent).not.toHaveBeenCalled();
    ptt.release();
    ptt.release();
    expect(stop).toHaveBeenCalledTimes(1);
    end!();
    expect(sent).toHaveBeenCalledWith('contact ground');
    ptt.start(vi.fn(), sent);
    result!({ results: [{ isFinal: false, 0: { transcript: 'go around' } }] });
    ptt.release();
    end!();
    ptt.start(vi.fn(), sent);
    ptt.cancel();
    expect(abort).toHaveBeenCalledOnce();
    expect(sent).toHaveBeenCalledOnce();
    ptt.start(vi.fn(), sent);
    result!({
      results: [
        { isFinal: true, 0: { transcript: 'heading 270' } },
        { isFinal: false, 0: { transcript: 'descend' } },
      ],
    });
    ptt.release();
    end!();
    expect(sent).toHaveBeenCalledOnce();
    ptt.start(vi.fn(), sent);
    result!({
      results: [
        { isFinal: true, 0: { transcript: 'heading 270' } },
        { isFinal: true, 0: { transcript: 'descend 5000 feet' } },
      ],
    });
    ptt.release();
    end!();
    expect(sent).toHaveBeenLastCalledWith('heading 270 descend 5000 feet');
  } finally {
    vi.unstubAllGlobals();
  }
});
