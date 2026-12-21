import { dist } from '../sim/geo';
import { commandPhrase } from '../sim/pilot';
import { radioText } from '../sim/typed';
import type { Aircraft } from '../sim/types';
import type { World } from '../sim/world';

export const lessonOptions = {
  station: 'ALL', config: '28', seed: 42, meanInterval: 0, depInterval: 300, vfrInterval: 900,
  wind: { dir: 280, speed: 5 }, qnh: 1013, startUtc: 14 * 3600, voice: 'off', tutorial: true,
} as const;

interface Guidance {
  station: 'Ground' | 'Tower' | 'Radar';
  focus: 'Radio' | 'Flight strips' | 'Map' | 'Weather';
  title: string;
  explain: string;
  look: string;
}

type Step = Guidance & ({
  answers: [string, string];
  correct: number;
  retry: string;
  why: string;
  key?: never;
  wait?: never;
  ready?: never;
} | {
  answers?: never;
  key: string;
  wait: string;
  ready: (ac: Aircraft) => boolean;
});

const steps: Step[] = [
  {
    station: 'Ground', focus: 'Radio', title: 'Which pilot is calling you?',
    explain: 'You’re the controller at Nuremberg. You’ll help a jet depart, then guide a small plane to parking. The pilots fly. You decide who can move and when.',
    look: 'Read the first message in Radio. The callsign identifies the flight. Match it to the bold letters and numbers on the blue flight strip.',
    answers: ['DLH1850', 'DLH1580'], correct: 1,
    retry: 'Both start with DLH, the airline code for Lufthansa. Check the four digits in order.',
    why: 'DLH1580 is calling from stand 13, its parking spot. Say the callsign first so only that crew acts on your instructions.',
  },
  {
    station: 'Ground', focus: 'Flight strips', title: 'What can you approve while the jet is parked?',
    explain: 'A clearance is permission to do something specific. The pilot asked for an IFR clearance, the plan for flying by instruments. Ground handles that request here.',
    look: 'The blue strip is a departure record. TO EDDF is the destination, Frankfurt. DEP 28 is the runway for leaving Nuremberg.',
    answers: ['Approve the route to Frankfurt', 'Let the jet enter the runway'], correct: 0,
    retry: 'The crew is still parked. Look at the destination after “TO” on the strip. Which permission did they request?',
    why: 'The route tells the crew what to fly after takeoff. Moving away from the stand needs separate permission.',
  },
  {
    station: 'Ground', focus: 'Flight strips', title: 'Give the crew its flight plan', key: 'CLR',
    explain: 'SUKAD 1G is the published route out of runway 28. Flight level 70 sets the first climb limit, about 7,000 feet. Squawk 2463 tells the crew which identification code to set so radar can match the jet to its flight.',
    look: 'Find EDDF, SUKAD 1G and 2463 on the strip. Start with the callsign. Commas and capital letters are optional.',
    wait: 'The pilot repeats your clearance. This is a readback. Compare the route, runway, climb limit and code in Radio while the jet stays parked.',
    ready: a => a.local?.phase === 'STAND',
  },
  {
    station: 'Ground', focus: 'Radio', title: 'What if the pilot repeats the wrong number?',
    explain: 'A readback lets you catch a misunderstanding before the pilot acts. Imagine hearing “climb flight level 90” after you assigned 70.',
    look: 'Compare the two numbers. The higher level could put this jet into another flight’s path.',
    answers: ['Move on to pushback', 'Repeat 70 and check the reply'], correct: 1,
    retry: 'A pilot can fly the number they heard. What would make sure both of you agree on the limit?',
    why: 'Correct the mismatch and check the repeated level. In this flight the actual readback matched, so you can answer the pushback request.',
  },
  {
    station: 'Ground', focus: 'Map', title: 'Make room to leave the stand', key: 'PUSH',
    explain: 'The jet is parked nose-in. A small vehicle called a tug pushes it backwards and turns it so the pilot can drive forward. Ground decides when the lane behind the jet is clear.',
    look: 'Find DLH1580 on Surface. The lane is free. “Facing east” describes where the nose should point when the tug finishes.',
    wait: 'Watch the jet move away from stand 13. Once the tug is clear and the crew is ready to move under engine power, they’ll call “ready to taxi”.',
    ready: a => a.local?.phase === 'READY',
  },
  {
    station: 'Ground', focus: 'Map', title: 'Where should the jet stop?',
    explain: 'Taxiing means moving on wheels under the aircraft’s own power. Taxiways are the roads between the parking area and the runway. Ground can guide the jet as far as the holding point.',
    look: 'Find runway 28 on Surface. The holding point at A is a stop line just outside the runway. Tower controls entry beyond that line.',
    answers: ['On the runway centreline', 'At A, before the runway'], correct: 1,
    retry: 'A landing plane could still need the runway. Which stop keeps the jet out of its path?',
    why: 'Stopping at A leaves the runway available. “Holding short” means waiting on the taxiway side of that line.',
  },
  {
    station: 'Ground', focus: 'Map', title: 'Route the jet to the stop line', key: 'TAXI',
    explain: 'Give the stopping point first so the crew knows its limit. After “via”, list the taxiways in travel order. M3 is the first one and A is the last.',
    look: 'Load the draft to preview the route on Surface. Check that the line ends before the runway, then send it.',
    wait: 'Follow the jet along the taxiways. It will stop at A and report “holding short”. You can watch the trip or jump to the next decision.',
    ready: a => a.local?.phase === 'HOLDING',
  },
  {
    station: 'Ground', focus: 'Flight strips', title: 'Change who the pilot talks to', key: 'TWR',
    explain: 'Ground has brought the jet to the runway. Tower controls takeoffs and landings. Tell the crew to tune to Tower’s radio channel, called a frequency. This change is a handoff.',
    look: 'Find NEXT TWR 118.305 on the strip. You’ll play Tower next. The jet must stay at A until Tower gives permission to move.',
    wait: 'The pilot repeats the frequency and switches channels. Look for the next call marked [TWR] in Radio.',
    ready: a => a.local?.phase === 'SHORT',
  },
  {
    station: 'Tower', focus: 'Map', title: 'Is there room on the runway?',
    explain: 'Nuremberg has one runway. Before you let the jet enter, check both the runway and final, the straight path a landing plane flies toward it.',
    look: 'Read the runway panel at the lower left. VACANT means nobody is on the runway. NO FINAL means no arriving plane is lined up to land. What if a plane were still rolling after landing?',
    answers: ['Keep the jet waiting at A', 'Send the jet onto the runway'], correct: 0,
    retry: 'A plane on the ground still needs space to slow down and turn off. Keep the two paths separate.',
    why: 'Touchdown is only the start of the landing roll. Wait until the arrival has left the runway. In this exercise the runway and final are clear.',
  },
  {
    station: 'Tower', focus: 'Map', title: 'Position the jet for departure', key: 'LUAW',
    explain: '“Line up and wait” lets the pilot enter runway 28, turn to face along it and stop. This gives you a chance to check the runway again before takeoff.',
    look: 'Check the lower-left runway panel for VACANT and NO FINAL before sending. Watch the status change as the jet enters.',
    wait: 'Watch the jet turn onto runway 28. The runway now belongs to this movement. Look for the word “wait” in the readback.',
    ready: a => a.local?.phase === 'LINED',
  },
  {
    station: 'Tower', focus: 'Radio', title: 'Can the jet start accelerating?',
    explain: 'The jet is facing down the runway. The pilot is ready. Think about exactly what your last clearance allowed.',
    look: 'Read the last pilot message in Radio. Which action is the crew allowed to take now?',
    answers: ['Begin takeoff', 'Wait for takeoff clearance'], correct: 1,
    retry: '“Line up” sets the position. “Wait” tells the crew what to do once they get there.',
    why: 'The pilot can be ready and still need permission. Only a takeoff clearance releases the jet to accelerate.',
  },
  {
    station: 'Tower', focus: 'Map', title: 'Release the jet for takeoff', key: 'TO',
    explain: 'The runway now shows occupied because your own jet is lined up. Confirm it is the only aircraft there and nobody is approaching to land.',
    look: 'Match DLH1580 and runway 28 on Tower. Naming the runway lets the crew catch a mix-up before accelerating.',
    wait: 'Watch the jet accelerate and lift off. Once it is climbing, the next controller will manage its path away from the airport.',
    ready: a => a.local?.phase === 'AIRBORNE' && a.alt > 1800,
  },
  {
    station: 'Tower', focus: 'Flight strips', title: 'Hand the airborne jet to Departure', key: 'DEP',
    explain: 'Tower protects the runway. Departure uses radar to keep climbing flights clear of other aircraft. At Nuremberg the pilot calls this station Muenchen Radar.',
    look: 'Read NEXT DEP on the strip. Changing frequency leaves the first climb limit in place.',
    wait: 'Watch for [DEP] in Radio. The pilot will report the height being passed and the level they intend to reach.',
    ready: a => !a.local,
  },
  {
    station: 'Radar', focus: 'Flight strips', title: 'How high may the pilot climb?',
    explain: 'A flight level is a height in hundreds of feet using a shared pressure setting. FL070 means 7,000 feet. RFL290 is the level the crew requested for the cruise.',
    look: 'The strip shows both levels. The pilot reported “climbing FL070”. Which level must the jet stop at without another clearance?',
    answers: ['FL070, the assigned level', 'FL290, the requested level'], correct: 0,
    retry: 'A request tells you what the pilot wants. Check the level you approved before pushback.',
    why: 'The crew must level off at FL070 until you approve a higher level. Climbing in stages lets you keep crossing flights apart.',
  },
  {
    station: 'Radar', focus: 'Map', title: 'Allow the climb to continue', key: 'FL120',
    explain: 'The jet will soon reach its limit. There is no crossing traffic above it in this lesson, so you can raise that limit to flight level 120, or 12,000 feet.',
    look: 'Find DLH1580 on Radar. The arrow shows the climb. In free play, Probe lets you compare a draft climb with the current path. After you send, compare the changing height with the new limit on the strip.',
    wait: 'Radar refreshes every four simulated seconds. The jet climbs and moves away. In SQWK, Center accepts it once it is at least 15 nautical miles from the airport.',
    ready: a => a.clearedFL === 120 && a.alt > 10000 && dist(a.pos, { x: 0, y: 0 }) >= 16,
  },
  {
    station: 'Radar', focus: 'Flight strips', title: 'Pass the flight to Center', key: 'CTR',
    explain: 'Center looks after longer journeys between airports. The jet is now far enough away for Center to take responsibility for the rest of the climb.',
    look: 'Match NEXT CTR on the strip to the frequency below. The pilot calls this controller Langen Radar.',
    wait: 'Your departure is complete when the crew switches channel. Next you’ll return to Tower for a small plane arriving from the northeast.',
    ready: a => a.control === 'transferred',
  },
  {
    station: 'Tower', focus: 'Radio', title: 'What does the arriving pilot want to do?',
    explain: 'Your jet has left. A small plane is approaching OSCAR, a named place pilots use to report their position. This pilot flies by visual flight rules (VFR), using landmarks to navigate.',
    look: 'Find the new callsign in Radio and look for “full stop”. Will the pilot park after landing or take off again immediately?',
    answers: ['Touch down and take off again', 'Land and taxi to parking'], correct: 1,
    retry: 'A landing followed immediately by takeoff is called a touch and go. Check the last few words of the pilot’s request.',
    why: 'A full stop means the pilot plans to stay. First, give a route into the control zone, the airspace around the airport. You’ll decide when to allow landing after the next position report.',
  },
  {
    station: 'Tower', focus: 'Weather', title: 'Bring the plane alongside the runway', key: 'JOIN',
    explain: 'Guide the pilot via OSCAR to downwind, the leg parallel to the runway in the opposite direction to landing. “Right” means the pilot will turn right toward the runway. Ask for a report there.',
    look: 'Check QNH 1013 in the top bar. This pressure setting helps the pilot’s instrument show altitude above sea level. Use the new callsign from Radio.',
    wait: 'Follow the plane from OSCAR onto downwind. It is flying past the runway to leave room to turn back toward it. Wait for the pilot’s report.',
    ready: a => a.local?.phase === 'DOWNWIND',
  },
  {
    station: 'Tower', focus: 'Map', title: 'Clear the plane to land', key: 'LAND',
    explain: 'The pilot has reported downwind. The next turn leads across the runway direction on a leg called base. One more right turn puts the plane on final, facing the runway.',
    look: 'Check that runway 28 is vacant and there is no competing arrival. Once you clear this plane to land, keep the runway free for it.',
    wait: 'Watch the two right turns, touchdown and slowing down. Wait for “runway vacated” before treating the runway as clear.',
    ready: a => a.local?.phase === 'VACATED',
  },
  {
    station: 'Tower', focus: 'Radio', title: 'Has the plane left the runway?',
    explain: 'The pilot has landed. You still need to know whether the runway is available for another flight.',
    look: 'Read the latest pilot message. Which words tell you the whole aircraft has moved off the runway?',
    answers: ['Runway vacated via C', 'Cleared to land'], correct: 0,
    retry: 'One message gives permission. The other reports where the plane actually is. Look for the name of the exit.',
    why: '“Vacated via C” confirms the plane is on the taxiway. Tower can release the runway and Ground can take over.',
  },
  {
    station: 'Tower', focus: 'Flight strips', title: 'Return the pilot to Ground', key: 'GRD',
    explain: 'The aircraft is clear of runway 28. Ground will give directions from exit C to the parking area.',
    look: 'Find NEXT GRD on the arrival strip. After the handoff the pilot will tell Ground which stand they need.',
    wait: 'Wait for the call marked [GRD]. Look for the exit letter and the parking stand number.',
    ready: a => a.local?.phase === 'INBOUND' && !!a.local.stand,
  },
  {
    station: 'Ground', focus: 'Radio', title: 'Guide the plane to parking', key: 'TAXI',
    explain: 'This taxi route starts at the runway exit and ends at the assigned stand. As before, name the stopping point first and the taxiways in order after “via”.',
    look: 'Match the stand number to the request in Radio. Preview the route on Surface and check that it leads away from the runway.',
    wait: 'Follow the plane to its stand. Once it parks, both flights are complete.',
    ready: a => a.local?.phase === 'DONE',
  },
];

export class Lesson {
  index = 0;
  waiting = false;
  answered = false;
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
    if (!this.step?.answers || this.answered) return;
    if (choice !== this.step.correct) {
      this.feedback = this.step.retry!;
      return;
    }
    this.answered = true;
    this.feedback = this.step.why;
  }

  continueAfterAnswer() {
    if (!this.answered) return;
    this.answered = false;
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
      const previous = words[i - 1];
      this.feedback = i === 0 ? 'Start with ' + words[0] + ', the callsign on the active strip. A different callsign addresses another pilot.'
        : i < 0 ? 'End the transmission after “' + words.at(-1) + '”.'
        : previous === 'RUNWAY' ? 'Check the runway in the top bar. Use ' + words[i] + ' so the crew knows which direction to use.'
        : previous === 'SQUAWK' ? 'Match the four-digit code on the flight strip so radar can identify this aircraft.'
        : words[i].startsWith('FL') ? 'Check the climb limit. ' + words[i] + ' means ' + Number(words[i].slice(2)) * 100 + ' feet on standard pressure.'
        : /^\d{3}\.\d{3}$/.test(words[i]) ? 'Check NEXT on the strip. The pilot needs ' + words[i] + ' to reach the next controller.'
        : 'Check the part after “' + previous + '”. Expected “' + words[i] + '”.';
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
