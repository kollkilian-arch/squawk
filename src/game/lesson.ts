import { dist } from '../sim/geo';
import { commandPhrase } from '../sim/pilot';
import { radioText } from '../sim/typed';
import type { Aircraft } from '../sim/types';
import type { World } from '../sim/world';

export const lessonOptions = {
  station: 'ALL', config: '28', seed: 42, meanInterval: 0, depInterval: 300, vfrInterval: 900,
  wind: { dir: 280, speed: 5 }, qnh: 1013, startUtc: 14 * 3600, voice: 'off', tutorial: true,
} as const;

interface Step {
  station: string;
  title: string;
  explain: string;
  answers?: [string, string];
  correct?: number;
  retry?: string;
  key?: string;
  wait?: string;
  ready?: (ac: Aircraft) => boolean;
}

const steps: Step[] = [
  {
    station: 'Briefing', title: 'Who can use the runway?',
    explain: 'At Nuremberg one runway serves both directions. Ground manages taxiways, Tower controls the runway and Radar sequences flights in the air. A jet is ready to depart but another aircraft is still rolling after landing. What should Tower do?',
    answers: ['Clear the jet for takeoff', 'Keep the jet short of the runway'], correct: 1,
    retry: 'The landing aircraft still needs the runway. Keep the jet behind the holding point until the conflict is gone.',
  },
  {
    station: 'Briefing', title: 'Listen for the readback',
    explain: 'Address the aircraft by callsign, give a clearance, then check what the pilot repeats. You assign heading 270. The pilot reads back heading 290. What comes next?',
    answers: ['Correct the heading to 270', 'Accept the readback'], correct: 0,
    retry: 'A pilot can fly the heading they heard. Correct the mismatch before moving on.',
  },
  {
    station: 'SQUAWK', title: 'Find your first flight',
    explain: 'The map shows the aircraft. DLH is Lufthansa’s airline code. Its blue strip on the right shows the departure, destination and four-digit transponder code. Read the pilot’s request in Radio. Which flight is calling from stand 13?',
    answers: ['DLH1850', 'DLH1580'], correct: 1,
    retry: 'Check the order of the digits on the flight strip. A similar callsign could belong to another pilot.',
  },
  {
    station: 'Ground', title: 'Issue the route clearance', key: 'CLR',
    explain: 'Type the line below in the bar and press Enter. Commas and capital letters are optional. IFR means instrument flight rules. Give the destination, standard departure route (SID), runway, initial climb and squawk code. Ground also handles clearance delivery here. The jet stays parked.',
    wait: 'Check the readback in Radio. Wait for the pushback request.', ready: a => a.local?.phase === 'STAND',
  },
  {
    station: 'Ground', title: 'Push back from the stand', key: 'PUSH',
    explain: 'Check the lane behind the jet on Surface. It is clear. Approve the tug movement and specify the direction the nose should face. The crew still needs a taxi clearance.',
    wait: 'The tug is moving the aircraft. Watch for “ready to taxi” in Radio.', ready: a => a.local?.phase === 'READY',
  },
  {
    station: 'Ground', title: 'Give a route to the holding point', key: 'TAXI',
    explain: 'Give the limit first, then the taxiways in order. M3 is spoken “Mike Three”. The holding point protects runway 28. The pilot must stop there. Look for the route on Surface after the readback.',
    wait: 'Watch the jet taxi. It will stop at A, short of runway 28.', ready: a => a.local?.phase === 'HOLDING',
  },
  {
    station: 'Ground', title: 'Hand the jet to Tower', key: 'TWR',
    explain: 'The aircraft is holding short. Give the next station and its frequency. A handoff changes who talks to the pilot. It gives no permission to enter the runway.',
    wait: 'Wait for the pilot to change frequency and check in with Tower.', ready: a => a.local?.phase === 'SHORT',
  },
  {
    station: 'Tower', title: 'Line up and wait', key: 'LUAW',
    explain: 'Check the runway and final approach in Tower view. Both are clear. Bring the aircraft onto runway 28 and have it wait, aligned with the centreline.',
    wait: 'The pilot is lining up. Watch the runway change to occupied.', ready: a => a.local?.phase === 'LINED',
  },
  {
    station: 'Tower', title: 'Can the jet start its takeoff roll?',
    explain: 'The jet has read back “line up and wait” and is facing down the runway. What does that clearance allow?',
    answers: ['Enter and wait only', 'Start the takeoff roll'], correct: 0,
    retry: 'The word “wait” matters. A separate takeoff clearance is required.',
  },
  {
    station: 'Tower', title: 'Clear the jet for takeoff', key: 'TO',
    explain: 'Confirm that the lined-up jet is the only runway occupant and no arrival is on short final. Name the runway before issuing the takeoff clearance.',
    wait: 'Watch the takeoff roll and initial climb before transferring control.', ready: a => a.local?.phase === 'AIRBORNE' && a.alt > 1800,
  },
  {
    station: 'Tower', title: 'Transfer to Departure', key: 'DEP',
    explain: 'The jet is airborne on its SID. Muenchen Radar handles departures here. Transfer it while the initial climb clearance is still in effect.',
    wait: 'The pilot will check in with Radar and report the climb.', ready: a => !a.local,
  },
  {
    station: 'Radar', title: 'Continue the climb', key: 'FL120',
    explain: 'Radar updates every four simulated seconds. The arrow shows the climb. FL070 means flight level 70, or 7,000 ft on standard pressure. With no conflicting traffic, clear the aircraft to flight level 120.',
    wait: 'Watch the altitude climb on the radar label. Center accepts the flight beyond 15 NM in SQUAWK.',
    ready: a => a.clearedFL === 120 && a.alt > 10000 && dist(a.pos, { x: 0, y: 0 }) >= 16,
  },
  {
    station: 'Radar', title: 'Transfer to Center', key: 'CTR',
    explain: 'Center manages the next part of the flight. Check the callsign and pass the simulated sector frequency. Your departure is complete once the pilot changes frequency.',
    wait: 'Awaiting the frequency change. Next, a small aircraft will call Tower for landing.', ready: a => a.control === 'transferred',
  },
  {
    station: 'Tower', title: 'Bring in a visual arrival', key: 'JOIN',
    explain: 'This pilot flies by visual flight rules (VFR). OSCAR is a reporting point. Clear entry into the control zone and request a report on downwind, the leg parallel to the runway flown opposite the landing direction.',
    wait: 'Watch the aircraft fly via OSCAR to the right-hand circuit. Wait for the downwind report.', ready: a => a.local?.phase === 'DOWNWIND',
  },
  {
    station: 'Tower', title: 'Issue the landing clearance', key: 'LAND',
    explain: 'The pilot has reported downwind. Check the runway is vacant and no other traffic is approaching. The aircraft will turn across the runway direction on base, then line up on final.',
    wait: 'Watch base, final and touchdown. Keep the runway protected until the pilot reports vacated.', ready: a => a.local?.phase === 'VACATED',
  },
  {
    station: 'Tower', title: 'Return the flight to Ground', key: 'GRD',
    explain: 'The pilot has left the runway. Hand the aircraft to Ground for the remaining taxi to its assigned stand.',
    wait: 'Wait for the pilot to report the exit and request taxi.', ready: a => a.local?.phase === 'INBOUND' && !!a.local.stand,
  },
  {
    station: 'Ground', title: 'Guide the arrival to parking', key: 'TAXI',
    explain: 'Check the stand on the arrival strip and the route across the apron. Give the stand number and the taxiways, then watch the aircraft park.',
    wait: 'The aircraft is taxiing to its stand. Your shift ends when it parks.', ready: a => a.local?.phase === 'DONE',
  },
];

export class Lesson {
  index = 0;
  waiting = false;
  feedback = '';
  readonly total = steps.length;
  private since = 0;
  private flight: Aircraft;
  get step(): Step | undefined { return steps[this.index]; }
  get view() {
    return this.step?.station === 'Tower' ? 'tower' : this.step?.station === 'Radar' ? 'radar' : 'surface';
  }

  constructor(private w: World) {
    // Let the first departure call on the ordinary radio before freezing the exercise.
    for (let i = 0; i < 10; i++) w.step();
    w.spawnEnabled = false;
    this.flight = w.aircraft[0];
  }

  get example() {
    const key = this.step?.key;
    if (!key || this.waiting) return '';
    const ac = this.flight;
    const phrase = key === 'FL120' ? commandPhrase(ac, { k: 'fl', fl: 120 }, this.w)
      : key === 'CTR' ? commandPhrase(ac, { k: 'handoff', to: 'CTR' }, this.w)
      : this.w.local!.instruction(ac, key);
    return ac.callsign + ', ' + phrase.text.replace(/\bFL(\d+)/g, 'flight level $1');
  }

  answer(choice: number) {
    if (!this.step?.answers || this.waiting) return;
    if (choice !== this.step.correct) {
      this.feedback = this.step.retry!;
      return;
    }
    this.feedback = '';
    this.index++;
  }

  send(input: string) {
    const expected = this.example;
    if (!expected) return { ok: false, error: 'Follow the lesson above the text bar.' };
    const tokens = radioText(input).split(' ');
    const words = radioText(expected).split(' ');
    const i = words.findIndex((word, n) => tokens[n] !== word);
    if (i !== -1 || tokens.length !== words.length) {
      this.feedback = i === 0 ? 'Start with the exact callsign on the strip.'
        : i < 0 ? 'End the transmission after “' + words.at(-1) + '”.'
        : 'Check the part after “' + words[i - 1] + '”. Expected “' + words[i] + '”.';
      return { ok: false, error: 'Check transmission' };
    }
    const result = this.w.issue(input, null);
    if (result.ok) {
      this.feedback = '';
      this.waiting = true;
      this.since = this.w.time;
    }
    return result;
  }

  /** Called after each simulated second. Advance on real aircraft state and check-ins. */
  update() {
    if (!this.waiting) return;
    const ac = this.flight;
    if (this.w.time - this.since > 1200) {
      this.waiting = false;
      this.feedback = 'The flight did not reach its next checkpoint. Restart the lesson to try again.';
      return;
    }
    if (!this.step || ac.local?.pending) return;
    const newArrival = this.step.key === 'CTR' && !!ac.vfr;
    if (!newArrival && !this.step.ready?.(ac)) return;
    if (this.step.key === 'CTR' && !newArrival) {
      this.flight = this.w.vfr!.create('arr', 'OSCAR', 0, this.w.time, this.w.aircraft);
      this.w.local!.enter(this.flight);
      return;
    }
    if (!ac.onFrequency && ac.local?.phase !== 'DONE') return;
    this.index++;
    this.waiting = false;
  }
}
