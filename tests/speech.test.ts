import { it, expect, vi } from 'vitest';
import { spokenCommand, hear, PushToTalk } from '../src/ui/comms/speech';
import { spokenCallsign } from '../src/sim/phraseology';
import traffic from '../src/data/traffic.json';
import { makeAircraft } from './helpers';

const a = makeAircraft({ callsign: 'DLH123', tele: 'Lufthansa', flightId: '123' });
const b = makeAircraft({ callsign: 'BAW4AB', tele: 'Speedbird', flightId: '4AB' });
it.each([
  ['Lufthansa one two three, contact Munich Ground', 'DLH123 GRD'],
  ['Speedbird four alpha bravo, cleared for takeoff', 'BAW4AB TO'],
  ['Runway two six right, cleared four immediate take off', 'DLH123 ITO'],
  ['Lufthansa one two three, immediate departure', 'DLH123 ITO'],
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

const ga = makeAircraft({ callsign: 'DEABC', tele: 'Delta', flightId: 'EABC', expectedRunway: '28' });
it.each([
  ['Delta Echo Alpha Bravo Charlie, runway two eight, cleared touch and go', 'DEABC TGO'],
  ['Delta Echo Alpha Bravo Charlie, runway two eight, cleared to land', 'DEABC LAND'],
  ['Delta Echo Alpha Bravo Charlie, squawk seven thousand, frequency change approved', 'DEABC FCA'],
])('translates %s for a single runway and a GA registration', (text, cmd) => expect(spokenCommand(text, [a, ga], a.id)).toBe(cmd));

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

const fleet = [
  makeAircraft({ callsign: 'DLH4AB', tele: 'Lufthansa', flightId: '4AB' }),
  makeAircraft({ callsign: 'CLH23', tele: 'Hansaline', flightId: '23' }),
  makeAircraft({ callsign: 'AFR1500', tele: 'Airfrans', flightId: '1500' }),
  makeAircraft({ callsign: 'AEE2', tele: 'Aegean', flightId: '2' }),
  makeAircraft({ callsign: 'EZY9KL', tele: 'Easy', flightId: '9KL' }),
  makeAircraft({ callsign: 'KLM312', tele: 'KLM', flightId: '312' }),
  makeAircraft({ callsign: 'BAW4AB', tele: 'Speedbird', flightId: '4AB' }),
  makeAircraft({ callsign: 'QTR17', tele: 'Qatari', flightId: '17' }),
];
const call = (text: string, selected: string | null = null) => spokenCommand(text, fleet, selected);

it.each([
  ['Luft Hansa for alpha bravo cleared for takeoff', 'DLH4AB TO'],
  ['Lufthansa 4 AB, cleared for takeoff', 'DLH4AB TO'],
  ['Lufthansa four A B cleared for takeoff', 'DLH4AB TO'],
  ['Hans a line two three descend to 5000 feet', 'CLH23 A5000'],
  ['Hansa line 23, turn left heading 270', 'CLH23 L270'],
  ['Hanza line twenty three cleared to land', 'CLH23 LAND'],
  ['Air France 1500 contact tower', 'AFR1500 TWR'],
  ['Air France fifteen hundred, go around', 'AFR1500 GA'],
  ['Air France one five zero zero resume own speed', 'AFR1500 SR'],
  ['A gene to, descend to 4000 feet', 'AEE2 A4000'],
  ['Aegean two cleared ILS runway 26 right', 'AEE2 ILS26R'],
  ['easyjet nine kilo lima go around', 'EZY9KL GA'],
  ['Easy jet 9 KL go around', 'EZY9KL GA'],
  ['KLM three one two direct ROKIL', 'KLM312 D ROKIL'],
  ['K L M 312 direct ROKIL', 'KLM312 D ROKIL'],
  ['Speed bird for alpha bravo, speed 180 knots', 'BAW4AB S180'],
  ['Qatar one seven contact departure', 'QTR17 DEP'],
  ['Qatari won seven contact departure', 'QTR17 DEP'],
  ['DLH 4 AB, hold position', 'DLH4AB HOLD'],
  ['Delta Lima Hotel four alpha bravo hold position', 'DLH4AB HOLD'],
  ['CLH 23 hold position', 'CLH23 HOLD'],
  ['hold position, Hansaline two three', 'CLH23 HOLD'],
  ['Lufthansa four alpha bravo, Munich Tower, wind 260 degrees at 8 knots, cleared for takeoff', 'DLH4AB TO'],
  ['Lufthansa four alpha bravo, Munich Tower, cleared to land runway 26 right, good day', 'DLH4AB LAND'],
  ['Please Lufthansa four alpha bravo contact Munich Ground good day', 'DLH4AB GRD'],
])('hears %s', (text, cmd) => expect(call(text)).toBe(cmd));

it('uses the selected flight only when no callsign was spoken', () => {
  expect(call('go around', fleet[1].id)).toBe('CLH23 GA');
  expect(call('Lufthansa four alpha bravo go around', fleet[1].id)).toBe('DLH4AB GA');
  expect(call('go around')).toBeUndefined();
});

it('never guesses a flight number', () => {
  expect(call('Lufthansa four alpha charlie go around')).toBeUndefined();
  expect(call('Lufthansa four alpha charlie go around', fleet[0].id)).toBeUndefined();
  expect(call('Hansaline two four go around', fleet[1].id)).toBeUndefined();
  expect(call('Air France fifteen go around')).toBeUndefined();
  expect(call('Lufthansa four alpha bravo Speedbird four alpha bravo go around')).toBeUndefined();
});

it('says why a transmission was not sent', () => {
  expect(hear(['Hansaline two five go around'], fleet, null).reason).toMatch(/Flight number not recognised · active: CLH23/);
  expect(hear(['go around'], fleet, null).reason).toMatch(/No flight addressed/);
  expect(hear(['Lufthansa four alpha bravo make coffee'], fleet, null).reason).toMatch(/Not understood for DLH4AB/);
});

it('falls back to the recogniser alternatives', () => {
  expect(hear(['Banana pilot 23 go around', 'Hansaline 23 go around'], fleet, null)).toMatchObject({ cmd: 'CLH23 GA', text: 'Hansaline 23 go around' });
  expect(hear(['Lufthansa 4 AB go around', 'Lufthansa 4 AB cleared to land'], fleet, null).cmd).toBe('DLH4AB GA');
  expect(hear(['nonsense', 'more nonsense'], fleet, null).text).toBe('nonsense');
});

it('understands every airline in the traffic data when spoken the way the pilot says it', () => {
  const airlines = [...new Map(traffic.airlines.map((l) => [l.icao, l])).values()];
  const flights = airlines.flatMap((l) =>
    ['4AB', '312', '2'].map((id) => makeAircraft({ callsign: l.icao + id, tele: l.tele, flightId: id })),
  );
  expect(flights.length).toBeGreaterThan(30);
  for (const ac of flights) {
    expect(spokenCommand(spokenCallsign(ac.tele, ac.flightId) + ' go around', flights, null)).toBe(ac.callsign + ' GA');
    expect(spokenCommand(ac.tele + ' ' + ac.flightId + ', go around', flights, null)).toBe(ac.callsign + ' GA');
    expect(spokenCommand(ac.callsign + ' go around', flights, null)).toBe(ac.callsign + ' GA');
  }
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
    expect(sent).toHaveBeenCalledWith('contact ground', []);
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
    expect(sent).toHaveBeenLastCalledWith('heading 270 descend 5000 feet', []);
    ptt.start(vi.fn(), sent);
    result!({
      results: [
        {
          isFinal: true,
          length: 3,
          0: { transcript: 'Luft Hansa for alpha bravo' },
          1: { transcript: 'Lufthansa 4 AB' },
          2: { transcript: 'Lufthansa 4 AB' },
        },
        { isFinal: true, length: 1, 0: { transcript: 'go around' } },
      ],
    });
    ptt.release();
    end!();
    expect(sent).toHaveBeenLastCalledWith('Luft Hansa for alpha bravo go around', ['Lufthansa 4 AB go around']);
  } finally {
    vi.unstubAllGlobals();
  }
});
