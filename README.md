# SQUAWK

[Read the player guide (PDF)](public/squawk-guide.pdf) for a first session, station walkthroughs and a printable [command sheet](public/commands.pdf). Advanced airport briefs cover [Munich parallel operations](public/eddm.pdf) and [Nuremberg mixed traffic](public/eddn.pdf). Rebuild all four PDFs with `python3 scripts/player-guide.py` using ReportLab.

A browser air traffic control game focused on realism. Work all stations at **Munich (EDDM)** or **Nuremberg (EDDN)** in one continuous session or practise a single position. Radar procedures are digitised from the German AIP.

## Update 7 · Private co-op alpha

Choose **Co-op**. Pick an airport, your position, traffic and weather, then select **Create private room**. The room starts paused. Open **CREW** to copy the invite link or share the eight-character code privately. Guests can follow the link or enter the code under **Co-op → Join room**. Choose a free position. The host presses **Resume** when everyone is ready.

- Two to four people can work one position each. The host can also run alone while waiting. Choose Delivery, Apron (Munich), Ground, Tower, Approach or Departure. AI handles the remaining positions. Traffic starts at the beginning of the shift, so Tower may have to wait for the first arrival or departure.
- The host (★) controls pause, speed and runway changes. All controllers share the same flights, clock, ATIS, weather and score. Each sees their own strips and radio calls. Map preferences, strip order and planning annotations are local.
- Use ordinary handoff commands. The receiving controller gets the strip after readback and waits for check-in. Use **CREW** for text chat and incoming coordination requests. A highlighted CREW button signals an unread message or a pending decision. Microphone input still issues commands to simulated pilots. There is no player voice chat.
- Anyone with the code can join an available position and read the last 50 messages. Leaving returns the desk to AI. To rejoin, open the invite again and choose a free position. Seats are not reserved.
- The simulation runs in the host's browser. **The room ends when the host closes or reloads the page.** The host's computer must stay awake. The game tab may be in the background.

**First exercise.** Choose Nuremberg, Delivery and Ground. Have Delivery issue `CLR GRD` on a departure after check-in. Check the readback on Delivery, then watch the same callsign appear on Ground. Wait for the crew to finish preparation before approving pushback.

### How rooms work

Rooms use Cloud Firestore and anonymous sign-in on Firebase's free Spark plan. The host writes the compressed state to `rooms/{code}` at most once per second while guests are connected. Each guest writes commands and a 30-second heartbeat to `rooms/{code}/members/{id}`. [firestore.rules](firestore.rules) lets only the host publish and read commands. Rooms cannot be listed. Closing the page deletes its documents. After a crash the room stays until that host creates another one or someone opens the old invite.

The free quota of 20,000 writes and 50,000 reads a day allows roughly 4–5 hours of running co-op a day, shared by all rooms. After that co-op stops until the daily reset. Solo play is unaffected.

To try it locally, install Java 21 or newer and run `npm run coop`. This starts Vite with the Firebase emulators. Open two tabs. `npm run test:coop` checks the access rules. Development builds never contact the real project.

To enable it on the live site:

1. In the Firebase console create a Firestore database in an EU region (production mode) and enable **Authentication → Anonymous**.
2. Run `npx firebase deploy --only firestore:rules`.
3. Set `available` to `true` in [public/crew/status.json](public/crew/status.json) and deploy. Until then the Co-op option stays hidden.

## Update 6 · Weather, runway changes and ATIS

Open **More settings → Weather changes**. Live METAR or generated weather supplies the starting conditions. All subsequent changes are simulated. The runway selector sets the initial direction.

- **Dynamic** is the default for new sessions. Wind and pressure evolve toward seeded ten-minute forecasts. Visibility, rain and clouds can change at each forecast boundary.
- **Front** turns the wind toward the opposite runway heading and brings rain at minute 10, low visibility at minute 20 and improvement at minute 30. Dynamic weather continues afterward. Try Nuremberg Tower with light traffic, generated weather and runway 28.
- **Steady** keeps weather fixed. The tutorial and older links without an `evolve` parameter use steady weather. Share `evolve=dynamic` or `evolve=front` with a seed and generated weather to repeat a scenario.

Click **ATIS** in the status bar for the latest bulletin, forecast and current wind component. **Play ATIS** uses browser speech where available. Pilot calls take priority. Pause first to hear the full report. The live wind can differ from the last bulletin. New information letters appear in the radio log and subsequent pilot information reports. Changes in QNH, sky conditions, runway plans, inspections, wind direction of 30° or speed of 5 kt trigger a new bulletin. Evolving weather also refreshes it after five minutes.

At 5 kt of tailwind the simulator suggests a change. Select **Plan change** in ATIS to stop new traffic at the airport. Keep working the listed aircraft under their existing clearances. After 90 uninterrupted seconds clear of outstanding movements and inspections, new arrivals, departures and VFR traffic use the opposite direction. Munich switches both parallels together. **Cancel change** restores the old flow before the switch. A held arrival or departure awaiting clearance can delay the switch indefinitely.

Visibility below 1,500 m or a ceiling below 300 ft activates the game's low-visibility mode. It suspends new VFR traffic and prompts AI Approach to plan wider gaps. Existing traffic continues. In Living Airport, wet conditions affect runway performance and low visibility slows runway entry and exit. The weather model covers the airport as a whole. It does not simulate individual storm cells, snow removal or de-icing.

**Clearance Builder 2.0** — Select a flight and press **F2** or **BUILD** in free play. Choose a clearance, optionally include a frequency change, and review the full radio wording before clicking **Transmit**. Leave Via blank for standard taxi routing or click taxiways on Surface. Radar supports combined vectors, levels, speeds, approaches and transfers. Switching flights or closing the panel discards the draft. Traffic separation and runway occupancy remain your responsibility.

You can draft while the selected frequency is busy. The builder waits for a free channel and any pending readback before enabling **Transmit**. Nothing sends automatically. Compare the pilot’s actual response with the instruction in the radio log. Typed commands and quick actions retain their existing timing.

- On radar, the dashed track projects the combined clearance up to two minutes ahead. Dots mark minutes. The estimate uses the current wind, flight model and expected radio delay.
- On Surface and Tower, yellow marks the proposed route and clearance limit. Cyan marks the runway. A ring marks the departure holding point.
- Beginner includes explanations, draft suggestions and advisory warnings. In Standard or steady practice, turn on **Hints & alerts** for suggestions and warnings. Expert offers an optional **Preview** without advice.
- Alerts cover predicted IFR separation losses, current runway occupancy, pending runway clearances and close arrivals. Predictions assume other aircraft continue their current instructions. Check terrain, wake, VFR traffic and taxi conflicts yourself.

### Professional radar tools

Open **Radar** and use the lower-left controls. All windows share one four-second traffic picture. Surface and Tower retain their one-second updates.

- **Closest approach** — Shift-drag between two aircraft to attach a ruler. CPA projects the minimum horizontal distance over five minutes, time to that point and vertical spacing there. OPENING means the aircraft are moving apart. AT LIMIT marks the end of the prediction window. Shift-click the line to remove it.
- **Arrivals** — Select a row to centre a flight. Runways have separate IFR sequences. ETA is time to threshold. A tilde marks a provisional direct-distance estimate when the approach model cannot project a threshold crossing within ten minutes. GAP is the interval behind the preceding aircraft. NM / MIN compares predicted distance at the leader’s crossing with the game’s wake minimum in NM. A dash means no estimate is available.
- **Probe** — Select an IFR flight and compare the current path (lavender) with the draft (green) over 2, 3 or 5 minutes. Draft in the builder or type commands without pressing Enter. A builder preview takes precedence. Amber segments show potential losses of IFR separation and rings identify the other aircraft. The probe is advisory and does not check wake, terrain or VFR conflicts.
- **Display** — Choose Arrival, Departure, Holding, Combined or Final, adjust label density, history, vector length and map layers, then save the preset locally. Each scope keeps its own active settings. In linked play use the Radar 2 view button to switch the second window to radar.

Try two jets established on the same ILS at EDDM or EDDN. Open Probe on the second jet, draft a lower speed and compare the two threshold gaps. The recorded radio traffic and aircraft remain unchanged until you transmit.

## Update 5 · Approach and Departure

Choose **APP/DEP** with AI neighbors, or work one position. Open **Radar**. Click a lower-left button again to collapse its panel. Use **Radar 2** for a second scope or **Pop out** on a panel to open it on its own. Both share plans and the four-second sweep. Tower and Surface still refresh every second. Pause with Ctrl+Space to study a conflict.

1. In **Arrivals** (AMAN), drag a row above another on the same runway. The list is your plan. The number beside the callsign is the predicted order. Amber highlights a mismatch. A runway arrow moves a planned row only. ETA, gap and RECAT minimum still describe the predicted stream. Use + or − to adjust a follower’s target, or reserve an 18 NM **DEP gap**. PRI marks emergency traffic. Achieve the plan with clearances.
2. Select a flight. **Alt-drag** across the scope to draft a magnetic turn from its sampled position. This replaces the text draft. **Probe** compares the current path with the proposed path. A builder draft takes precedence. Enter sends text, Transmit sends a builder clearance. A projected LOC capture appears on the track. Green in the profile is predicted altitude, grey is assigned altitude and gold is the glidepath with a 3 NM reference. A tilde indicates estimated distance when the horizon ends before intercept. MVA warnings use the game's approximate sectors.
3. In **DMAN**, drag to plan the ground queue. Estimated liftoff times include readiness, taxi, runway entry, roll and spacing. Watch for the same SID, conflicting arrivals and runway closures. As DEP, approve priority for 90 seconds, delay 60 seconds, refuse for traffic for two minutes, suspend a runway or SID, request longer spacing, or retain the initial level for five minutes. AI Tower still checks the runway, wake and climb path. A planning row alone issues no release. Isolated airborne practice has no ground queue.
4. Use **Coord** to answer, counter a release, decline or cancel. Requests to AI take six simulated seconds. Pending requests lapse after 30 seconds. On expiry normal AI checks resume. Early climb, descent and crossing agreements temporarily meter the opposing feed. A low transfer agreement waives the low-handoff deduction while active. Runway agreement updates the expected runway. Issue the actual flight instructions separately. Tower can still use **Tower Ops**.
5. In **Holds**, select a flight to preview five minutes. Keep levels separated, check the minimum, use a level clearance to step down and a heading or direct clearance to exit. EAT is advisory. Established holding time accumulates across holds. A simulated one-hour reserve triggers a diversion request at 35 minutes, minimum fuel at 45 and MAYDAY at 55. No automatic diversion or fuel exhaustion is simulated.
6. **Display** saves Holding and Combined presets alongside the original three. Enable final marks, holding patterns, predicted ten-second speed trends and vertical rates in hundreds of ft/min, or wake spacing. Each scope keeps its own settings.

### Munich parallel finals

Enable **Display → NTZ** or load **Final** to see the no-transgression zone between approach streams. **PARALLEL DEV** marks inward deviation. **NTZ** marks penetration. **NTZ TRAFFIC** marks the threatened adjacent flight. Check Probe for the warning and use the normal radio clearance controls. Both departure streams temporarily hold during simultaneous misses. Check **DMAN** or **Coord** for the release status. Munich missed approaches wait for both 1,900 ft and 1.0 DME outbound from DMN (08L/26R) or DMS (08R/26L). Probe lists the gate during the initial climb. Local monitoring limits and breakout vectors remain approximations or outside the model.

### Written radar commands

Select a flight or prefix its callsign. Use **F2 → Advanced** for editable examples. Replace sample fixes and levels with appropriate ones for the flight. Existing shorthand still works. Combine compatible instructions, for example `Descend to 5000 feet, turn left heading 240, maintain 180 knots until 6 miles final`. Give the level before any modifier and transfer last.

| Example | Effect |
| --- | --- |
| `Maintain 180 knots until 6 miles final` | Resume the normal schedule when established inside 6 NM. The modeled range is 4–19 NM. |
| `Resume normal speed` | Withdraw assigned speed. |
| `Reduce to minimum clean speed` / `Maintain maximum speed` | Assign a modeled speed for the current altitude and type. |
| `Cross ROKIL at or above 5000 feet` / `Cross ROKIL at or below FL100` | Use a fix ahead on route. Adjust the cleared level if necessary. |
| `Descend at pilot's discretion` | Use a gentler descent toward a previously cleared lower level. |
| `Approximately 25 track miles to touchdown` | Pass distance information. |
| `Expect ILS approach runway 26 right` | Prepare for the runway. Issue `ILS26R` to arm. |
| `Hold at ROKIL as published` / `Expect approach at 1435` | Use a coded hold and advise a UTC time. |
| `After passing 5000 feet, turn right heading 320` | Trigger a turn on crossing a level. |
| `Cancel approach clearance, climb to 5000 feet` | Leave the approach on present heading and climb. Use GA for the missed approach. |
| `Turn immediately left heading 180` | Direct turn wording with normal radio and bank limits. |
| `Expedite climb through FL100` / `Expedite descent through FL120` | Increase rate through a level within clearance. |
| `Proceed direct AKINI when passing 5000 feet` | Delay the direct until crossing the level. |

**Difficulty and limitations.** Beginner explains drafts and allows more final speed margin. Standard offers optional builder hints. Expert suppresses AMAN advice and checks stabilization earlier. Safety scores remain primary. No points reward shortened holds or compressed spacing. Check the [implementation notes](docs/update-5.md) for modeled performance, airport sources and verification limits.

## Advanced Tower operations

Select **Tower** with AI crew at EDDN or EDDM and choose Standard realism. Open **TOWER OPS** in the lower left of Tower or Surface. At Munich, use the runway buttons to follow either stream. Selecting a flight switches to its runway.

- **Sequence** shows time to threshold. A tilde marks a provisional estimate. Extended circuits and orbits have no fixed slot. Select a row to work that aircraft. Use the existing **Extend downwind** and **Turn base** actions to fit a touch-and-go or landing into the stream.
- **Timing** shows estimated entry and roll ranges, time to clear after touchdown, and remaining time to vacate on rollout. The departure margin subtracts estimated time to become airborne from the next threshold ETA. A negative margin indicates overlap. Check pilot readiness, runway occupancy, wake and following traffic yourself.
- **Intersection requests** show remaining and required runway metres using simplified game performance. Approve or decline within 45 simulated seconds. Approval changes the planned holding point. Ground still has to issue taxi clearance. Declining or waiting keeps the original routing.
- **APP +spacing** asks AI Approach to aim for 18 NM between new arrivals for five minutes. Already established traffic continues. **DEP release** asks AI Departure to check the displayed IFR departure. Allow five seconds for a reply. An approval lasts 90 seconds and still requires a separate takeoff clearance. Select the × to cancel. A go-around or closure cancels coordination for that runway. Both options require AI neighbors and a player working Tower.
- **Recovery** keeps rejected departures on the runway until removed, then finishes the inspection. A landing pilot who misses a turnoff looks for the next usable exit. If all remaining exits are blocked, free the exit or wait for runway recovery. Random rejections and missed exits follow the emergency setting and are disabled in Beginner. Controller-ordered go-arounds carry no automatic score deduction.

The [operations roadmap](docs/operations-roadmap.md) lists the scenarios and test coverage.

**Nuremberg (EDDN)** is a smaller starter airport: one runway (10/28), no apron unit (Ground works the stands) and lighter traffic. The IFR mix includes privately registered Citation and Phenom jets using business stands 40–44. Choose it under Airport on the landing page, or open `?apt=EDDN`.

At Tower (or All positions) Nuremberg also has **VFR traffic** (landing page: Traffic → Custom → VFR traffic, None to Busy). It comes in three kinds:
- Arrivals call at a reporting point (NOVEMBER, OSCAR, FOXTROT or SIERRA) and orbit until you `JOIN` them. Follow their route from the triangle on the Tower display. Pilots state their intentions on check-in and downwind. After landing they taxi to GA stands 81–86.
- Departures taxi out and line up at B (28) or E (10). After takeoff they leave via their reporting point, and you release them with `FCA` (squawk 7000, frequency change approved).
- Circuit traffic flies one or two touch-and-goes (`TGO`) before a full-stop `LAND`.

To sequence VFR traffic, issue `extend downwind` (`EXTEND`) on downwind, then `turn base, report final` (`BASE`) when there is space. The pilot orbits outside the circuit if the extension reaches 4.5 NM. `LAND` or `TGO` also releases an extension. With no extension, pilots turn base normally. Give landing or touch-and-go clearance before 1 NM final to prevent a go-around. The Tower display shows the control zone, visual routes, range rings and one-mile marks on final.

For an IFR go-around at EDDN, use `GA APP` to include the handoff or send `APP` after the go-around. The simulated missed approach follows the runway track to 8 NM outbound from NUB on runway 10 or 9 NM on runway 28, then turns right toward NUB at 5,000 ft. Without further instructions the aircraft holds there. Tower shows missed-approach altitude in feet above mean sea level and ground speed in knots.

VFR flights stay below 3000 ft and are not separated from IFR (class D). Watch the runway yourself.

- Center hands you arrivals approaching the four clearance limits: **ROKIL** (NW), **LANDU** (NE), **NAPSA** (SE) and **BETOS** (SW).
- Each arrival is on its STAR (e.g. ROKIL 1B) and flies the RNAV transition behind it onto the downwind.
- You descend and vector it onto the ILS for 26L/26R (or 08L/08R) and keep it separated: 3 NM / 1000 ft, plus RECAT-EU wake minima on final.
- You hand it to the Tower frequency for its runway.
- After takeoff, departures fly their **AIP SID** (e.g. GIVMI 6S, ALG 2S) climbing to FL70. You climb them through the arrival flows and hand them to Center (`CTR`).

```bash
npm install
npm run dev      # fetches the current METAR, then http://localhost:5173
npm test         # simulation, AIP data, parser and separation tests
npm run build    # static build in dist/
```

Press **F1** in the game for the command reference. Example command: `DLH4AB R170 A50 S180`, then `4AB R230 ILS26R`, then `4AB TWR` once the aircraft is established on the localizer. For a departure: `EWG1655 F150 D EVIVA`, then `EWG1655 CTR` once it is at least 15 NM out.

The landing page (`index.html`) shows the live Munich weather and sets up the session: arrival and departure rates (either can be off), runway direction (from the wind, or forced 26/08), live or random weather, and an optional seed. **Start session** opens the game (`play.html`) with those settings in the URL.

## First shift

Choose **First shift** on the landing page or open `play.html?apt=EDDN&tutorial=1`. Match a pilot’s call to the flight strip, guide a jet from its stand to Center and bring a visual arrival via OSCAR to parking. The lesson highlights where to look for each decision and explains the result before you continue. Type the clearance or choose **Load draft** to edit it in the command bar. Press Enter to transmit. The clock stops at each decision and movement runs at 12×. **Next decision** skips the wait. The lesson disables push-to-talk and random disruptions.

Full local instructions also work in free play. Use the callsign and the exact clearance for the aircraft, including the route, runway and frequency where applicable. For instance, `DLH1580, runway 28, cleared for takeoff` works when that flight is ready at runway 28. Radar accepts a level instruction such as `DLH1580, climb flight level 120` and the assigned handoff frequency. The game accepts case and punctuation differences. It uses a limited vocabulary and simulated sector boundaries and frequencies. See the [EASA rules on clearances and readbacks](https://www.easa.europa.eu/en/document-library/easy-access-rules/online-publications/easy-access-rules-standardised-european?erules-id=ERULES-1963177438-9888) for background.

## Living Airport

New sessions default to Standard realism with Medium traffic. Light, Medium and Busy set all available traffic flows together. Choose Custom to set each flow separately. More settings contains weather, runway direction, emergencies, audio and seed. Choose **Steady practice** for the original traffic and crew behaviour. Shared links enable Living Airport with `living=1`. Older links keep steady traffic. Choose generated weather to select a start time, or use live weather for the current UTC time.

- The simulated timetable alternates arrival and departure peaks each hour, with extra morning departures, more evening arrivals and lighter overnight traffic. Rates are daytime averages. **Next 15 min** forecasts airport-wide entries before spacing and capacity checks. These are synthetic schedules using the game's airline and route mix.
- At EDDN the VFR forecast counts inbound, outbound and circuit flights separately from IFR entries. Its seeded schedule favours daytime flying. AI Approach can shorten transitions after the entry at FL80 on either runway direction.
- Crews may request direct routing to their SID exit or a lower level. Use normal clearances when appropriate. A pilot can mishear a standalone heading by 20 degrees once per flight. The aircraft flies the readback. Repeat the correct heading to fix it.
- **PREP** on a strip counts down to the pushback request. Preparation starts at clearance readback and continues during handoff. Routine preparation takes 25–65 simulated seconds for light aircraft, 45–115 for medium aircraft and 75–165 for heavies and super heavies.
- **TUG** gives the tug 5–15 seconds to start moving. Engines start during the push. **START** counts down the remaining startup time or 12–27 seconds for disconnect and checks, whichever is longer. VFR singles start at their stand without a tug. Once the crew reads back initial taxi clearance, **TAXI** counts down 3–9 seconds to movement. **CALLING** means the crew is waiting for radio time. Steady practice and the tutorial skip these timers.
- Delays at stands last one to four simulated minutes. Final checks at Tower take one or two minutes. **DLY** shows seconds remaining. Both player and AI wait for the ready call, which may queue behind other transmissions.
- Takeoff acceleration and landing exit speeds vary. Radar-only sessions use a variable occupancy timer.

### Update 2 · Living Airspace & Intelligent Pilots

Choose Beginner, Standard or Expert under **Realism** for Living Airport. The first-shift lesson and steady practice keep their own traffic settings.

| Preset | Crew and controller behaviour | Default emergency interval |
| --- | --- | --- |
| Beginner | Command examples, consistent response time, accurate readbacks, ordinary VFR flights | Off |
| Standard | Variable responses, occasional heading errors and runway queries, EDDN transits | About 90 simulated minutes |
| Expert | More requests and readback challenges, more transits, full written Tower clearances for runway use and zone entry | About 30 simulated minutes |

Select **Training** for a target interval of five simulated minutes. Incidents wait for a suitable IFR arrival on a player frequency. Only one can be active. `living=1&realism=expert&emergencies=training` stores these choices in a link. The other emergency settings are `auto`, `off`, `rare` and `regular`.

- **Tower sequencing.** Clear a full-stop arrival, then select a stopped departure at the same runway. Within 5 NM or during rollout, `BEHIND DLH123 LUAW` or `behind landing DLH123, line up runway 28 and wait behind` identifies that arrival. The departure lines up once the arrival rolls past its entry point and other traffic permits. Takeoff waits for runway vacation. A visual flight on downwind using `NUMBER TWO, FOLLOW DLH123` still waits for the arrival to vacate. A go-around cancels the condition. `CANCEL` withdraws it. Give takeoff or landing clearance separately.
- **Circuits.** Try `orbit left`, `orbit right`, `resume downwind`, `make short approach`, `report final` and `continue approach`. Pilots may request a short approach or offer an immediate departure. A runway query leaves the aircraft awaiting a corrected clearance. In Expert, right-click a flight to prepare a full clearance and press Enter to transmit.
- **EDDN transits.** With VFR enabled at Tower, fixed-wing aircraft and EC35 police and rescue helicopters request a crossing between two reporting points on the same side of the field. Use `CROSS CTR` or the displayed full clearance. Release with `FCA` at the exit. These overflights use neither a runway nor a stand.
- **Traffic display.** A dashed vector projects a selected airborne target 30 seconds ahead. Tower flags nearby traffic when a VFR encounter is forecast within 45 seconds. These are game advisories based on current motion. They do not incur an IFR separation penalty.
- **Emergencies.** Medical, fuel, engine, bird-strike and hydraulic calls appear on the strip, scope and alert bar. Use `PRIORITY` to acknowledge priority and `SERVICES` to dispatch support. Sequence the flight and issue normal clearances. After a bird strike or hydraulic failure the affected runway closes for inspection for two minutes with services, four without. The simulation models controller workload and runway availability, not aircraft systems or real emergency procedures.

Run `npm test -- tests/living-stress.test.ts tests/munich-stress.test.ts` for ten simulated hours with independent IFR separation checks. The EDDN runs cover three hours per runway direction with crosswinds and mixed traffic. The Munich runs cover two hours per direction on parallel runways. The command and emergency tests are in `tests/airspace-update.test.ts`.


## Continuous operations

Select **Continuous** on the start page or open `play.html?station=ALL`. You work every position. Select a strip to follow the aircraft between Surface, Tower and Radar. Its station and frequency appear at the top. Each handoff keeps the same aircraft, flight plan and squawk. After the readback, allow five simulated seconds for retuning plus any radio queue before giving the next instruction.

- **Nuremberg** — In Continuous mode Ground issues the IFR clearance and then takes the pushback request on the same frequency. Use the full taxi route to the holding point. There is no separate Apron handoff.
- **Munich departures** — Issue `CLR` at Delivery, then `APR`. Approve `PUSH`, wait for ready to taxi, then issue `ENTRY`. Transfer to `GRD` near the apron boundary and issue `TAXI`. At the holding point use `TWR`, optionally `LUAW`, then `TO`. After liftoff use `DEP`, climb the flight on its SID and hand it to `CTR`.
- **Arrivals** — Vector from the STAR to the ILS. Issue `TWR` once established on the localizer, then `LAND` before 1 NM. After rollout and runway vacation use `GRD`, then `ENTRY`. Transfer to `APR` near the boundary and issue `TAXI` to park at the assigned stand. For a missed approach, transfer back to `APP`.
- **Apron boundary** — The next station becomes available within 0.16 NM of the entry. Issue `TAXI` after check-in while still rolling for uninterrupted movement. Otherwise the pilot holds at the entry. Apron frequencies are selected by stand area, with one Apron handoff per flight. If no compatible bay is free, the arrival waits clear of the runway until one becomes available.

## Work selected stations with AI controllers

Choose **With AI** on the start page or use `play.html?position=TWR`. Available positions are `DEL`, `APR`, `GRD`, `TWR`, `APP`, `DEP`, `APP/DEP` and `APR/GRD/TWR`. The simulation runs ahead to the first flight for your position, up to 30 simulated minutes. Work the same clearances and transfers as in continuous mode. Only your frequencies play on the radio. Other traffic remains on the map, and the strip bay retains recent handoffs.

**Apron / Ground / Tower** puts all three stations on your strip bay and radio. AI handles Delivery, Approach and Departure. Open `play.html?position=APR/GRD/TWR` to go straight to this mode. Transfer aircraft between your stations and wait for each pilot to check in. Selecting a flight switches between the surface and Tower views. Open Radar 2 to keep both visible.

Rule-based controllers handle upstream and downstream flights through the same command and readback system as the player. After the arrival entry fix, AI Approach can clear an aircraft direct to a later downwind fix and issue a wind-corrected heading to join the flow. It checks projected traffic and merge spacing first, retaining the published transition when the shortcut is blocked. It can turn base earlier when final spacing permits. Before turning base, Approach checks each runway’s departure queue. With one, two or three or more departures waiting, it aims for 12, 15 or 18 NM of spacing respectively, measured along the remaining flight paths. It stops extending downwind for departures at 20 NM. Tower still checks the runway, wake spacing and climb path before releasing traffic. AI Departure can clear a flight direct to its SID exit after the initial turn and climb through 8,500 ft if the route saves at least 1 NM and passes the traffic check. AI colleagues also manage runway releases, pushbacks and taxi queues. A missed approach can return to Approach for another attempt. The simulation uses approximate timing, spacing and conflict predictions. At high traffic rates, aircraft may have to wait at their stands or queue for the runway. Radar separation penalties apply to conflicts involving your position.

## Push to talk

Select an aircraft or include its callsign. Leave the command line empty, hold **Space**, speak one or more compatible instructions in English for the same aircraft and release to transmit. **Esc** cancels. Allow microphone access if prompted. Typed commands still accept spaces, and **Ctrl+Space** toggles pause. The VOICE button controls pilot playback independently.

| Say | Instruction |
| --- | --- |
| “Lufthansa one two three, cleared as filed” | `DLH123 CLR` |
| “Contact Munich apron” | `APR` |
| “Pushback approved” | `PUSH` |
| “Taxi to entry” or “Continue taxi” | `ENTRY` or `TAXI` |
| “Runway two six right, cleared for takeoff” | `TO` after a runway check |
| “Runway two six right, cleared for immediate takeoff” | `ITO` or `IMMEDIATE` |
| “Turn left heading two seven zero” | `L270` |
| “Climb flight level one five zero” | `FL150` |
| “Cleared ILS approach runway zero eight left” | `ILS08L` |
| “Contact tower” or “Cleared to land” | `TWR` or `LAND` |

### Multi-instruction transmissions

Give the callsign once and put any frequency change last. Use airline names or ICAO letters, individual digits and the phonetic alphabet. For example, “Speedbird four alpha bravo” addresses BAW4AB. The command line shows a suggested transmission when you select a local flight. The following examples require the matching runway, route, sector and phase.

- “Lufthansa one two three, turn left heading two three zero, descend altitude five thousand feet, reduce speed to one eight zero knots, cleared ILS approach runway two six right.”
- “Taxi to entry November four via Whiskey two, Delta one. At entry November four, contact Munich Ground one two one decimal niner eight zero.”
- “Taxi to holding point Alpha one five runway two six right via November, Alpha one five, hold short of runway two six right.”
- “Runway two six right, cleared for takeoff. When airborne contact Munich Radar one two three decimal niner zero five.”

The simulator accepts a subset of [European radiotelephony phraseology](https://www.easa.europa.eu/sites/default/files/dfu/Easy_Access_Rules_for_Standardised_European_Rules_of_the_Air__SERA_.pdf#page=159). Spoken taxiways must match the planned clearance segment in order. Alternate taxi paths cannot be assigned by voice. A wrong runway side, stand, frequency or unrecognized clause rejects the transmission. The simulator uses a fictional Center frequency.

Compatible local pairs also work as typed commands. Use `CLR APR`, `ENTRY GRD`, `TAXI TWR`, `TO DEP` outbound and `LAND GRD`, `ENTRY APR` inbound. The pilot reads back both instructions and changes frequency at the clearance limit, after liftoff or after vacating as appropriate. For an immediate transfer near an apron entry, issue the contact instruction separately.

Speech uses the [browser SpeechRecognition API](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) on localhost or HTTPS. Browser support varies and the browser may send audio to its recognition service. Callsigns are matched by sound, so "Air France fifteen hundred" reaches Airfrans 1500 and "for alpha bravo" is read as 4AB, but the flight number must match exactly and a different number is never guessed. The recognizer's alternative transcripts are tried in order, and filler such as "Munich Tower", wind, "please" or "good day" is ignored. Only recognized phrases are sent, with the same validation as typed commands; a rejected transmission says why. Check the radio log for the interpreted command or rejection. Keyboard and menu controls work without a microphone.

## Single-position practice

Choose **Practice** and select a position on the start page or use `?station=DEL`, `?station=APR`, `?station=GRD` or `?station=TWR` on the play URL. Omitting the station opens APP/DEP practice. Right-click a strip for available commands, or select a flight and type one instruction at a time. Wait for the pilot’s readback.

| Position | Departures | Arrivals |
| --- | --- | --- |
| Delivery | `CLR` issues the filed destination, SID, runway, initial level and squawk. Transfer with `GRD`. | Departures only |
| Apron | `PUSH`, then `ENTRY`, then transfer to `GRD`. | `TAXI` from the entry to the stand. |
| Ground | `PUSH`, then `TAXI` when ready, then `TWR` at the holding point. | `TAXI` to the assigned stand. Use `HOLD` and `TAXI` to stop and resume either flow. |
| Tower | Optional `LUAW` to line up, `TO` for takeoff or `ITO` for immediate departure (also while still lining up), then `DEP` once airborne. | `LAND` before 1 NM final, then `GRD` after vacating. Use `GA` for a go-around and `APP` to transfer it. |

Surface and Tower use an ASDE-X-inspired airport map. Green aircraft show controlled ground traffic and cyan arrows show controlled airborne traffic. Larger symbols indicate heavy or super aircraft. Calling aircraft stay yellow and alerts take priority. Local flight labels include aircraft type and ground speed in knots. Drag a label to reposition it or Alt-click to rotate it around the aircraft.

Surface and Tower refresh every simulated second. The DEP/ARR radar, including the minimap and radar pop-outs, updates every four simulated seconds in every mode.

The lower-left runway panel updates every local sweep, even when the runway is off screen. Amber **OCCUPIED** covers a departure past the holding point through liftoff, or an arrival from touchdown until vacated. A flashing red runway and red callsigns indicate **INCURSION** for an unauthorized aircraft on the pavement, or **CONFLICT** for multiple occupants or an arrival within 2 NM on final to an occupied runway. The warnings are advisory. Standalone Ground practice only simulates the taxi portion of each flight. Use a staffed position or continuous mode to see Tower traffic on the Ground display.

**Immediate departure** is available from the Tower menu wherever takeoff clearance is available. The pilot expedites runway entry and rolls straight into takeoff. If already lined up, the pilot begins the roll on readback as with `TO`. Use `ITO DEP` to include the airborne frequency change. The runway checks and countdown are unchanged.

The runway panel in Tower view and in **APR/GRD/TWR** Surface view tracks the nearest arrival established on each localizer, including flights still with Approach. **ETA** is the estimated time to the threshold. **DEP TO 6 NM** counts down to the AI Tower departure cutoff, turning amber at 30 seconds and showing **CLOSED** inside 6 NM. Times are in simulated minutes and seconds at current closing speed. **NO FINAL** means no arrival is established yet. Check occupancy, wake and departure spacing separately. In isolated Tower practice arrivals start at the cutoff.

Ground includes apron operations. Select a flight to highlight its planned taxi route and zoom in to read stand numbers. Ground reserves shared nodes during movement, including pending clearances. Tower reserves each runway independently from clearance until the departing aircraft lifts off or the arrival vacates. Local positions use these occupancy checks in place of radar separation alerts. Transfers end the flight in that session. Delivery and Ground frequencies follow [VATSIM Germany’s position list](https://vatsim-germany.org/controllers/restricted).

### Munich surface data

The offline [airport map](src/data/eddm/surface.json) is derived from [OpenStreetMap](https://www.openstreetmap.org/copyright) and uses the same geographic projection as the AIP runways. It includes apron polygons, terminal and hangar outlines, 612 taxiway ways and 241 parking lead-ins. All 205 numbered positions connect to the taxiway network; the unnamed lead-ins are shown for context. Alternate positions in the same numbered bay share one reservation.

The new north wing of Terminal 1 (stands 99–101B and 103–108 with their A/B positions, taxiways C2 and C3) is not in OpenStreetMap yet. [digitise-t1-north.mjs](scripts/digitise-t1-north.mjs) digitises it from AIP Germany AD 2 EDDM 2-9 (Aircraft Parking/Docking Chart, effective 26 NOV 2026) into an [overlay](src/data/eddm/surface-overlay.json) that the importer applies on top of the OSM data. The chart is tied to the map at 16 points where stand lead-ins meet W1 and E1 (within 1.4 m). The overlay removes the old stands where the pier now stands and ends E1 at C3. Once OSM has the wing, drop the overlay.

### Taxi procedures and parking

In standalone Ground practice only, Ground combines apron and ground control. Use `ENTRY` for a clearance as far as the apron boundary, followed by `TAXI` to continue. A single `TAXI` clears the full route. The strip shows the apron entry and runway intersection. Select the flight to see its route and zoom in for the orange and blue guidance lines.

Routing follows the [VATSIM Germany apron](https://knowledgebase.vatsim-germany.org/books/sops-fir-munchen/page/apron) and [ground](https://knowledgebase.vatsim-germany.org/books/sops-fir-munchen/page/ground) procedures. On 08 operations, passenger departures use N1/N3 or S5/S7 and arrivals use N2/N4 or S6/S8. On 26 operations those flows reverse. Aircraft over the N2 wingspan limit use N1. M and T are preferred in the runway direction, N and S in the opposite direction. Turnoffs follow the [Munich HIRO arrival briefing](https://portalpasha.ru/charts/filecharts/Germany/EDDM.pdf#page=8). Each aircraft category uses one planned departure intersection and one exit per runway.

[Station data](src/data/eddm/operations.json) groups aircraft by wingspan and assigns airline and equipment preferences. Terminal choices draw on [Munich Airport’s airline directory](https://www.munich-airport.com/_b/0000000000000027589260bb6718b5d0/flugplan.pdf), [Terminal 1 handling agents](https://www.munich-airport.com/abfertigungsagenten-20018329) and [2026 terminal information](https://www.munich-airport.com/_b/0000000000000044083042bb6acf43f9/2026-mediadata-advertising-munich-airport2.pdf#page=7). Turkish Airlines, for example, uses Terminal 1 despite its alliance membership. Regional flights at Terminal 2 prefer remote stands. Stand pools are simulation estimates informed by the [Munich pilot briefing](https://flightcharts.w4f.eu/Charts/EDDM/Pilot_Briefing_EDDM_EN.pdf#page=5), [IFATC gate classes](https://ifatc.org/gates?code=EDDM) and [A380 parking guidance](https://www.nextsimflight.com/airport-overview/EDDM). The simulator uses 113X, 247, 250, 317 and 318 for A380s. The map lacks an unsuffixed 224 position.

Assignments exclude unavailable bays, estimated adjacent wing conflicts and stands without a compatible mapped route. A flight is skipped if its eligible stands are all occupied. The simulator does not have the airport operator’s live allocation system, closures, individual airframe clearances or performance calculations. Wingspan classes, taxi costs, pushback distances and wing clearances are approximations for gameplay.

Run `node scripts/import-eddm-surface.mjs` to refresh from the OSM map API, or pass a saved map JSON file as the first argument. Review changes in connectivity and run `npm test` before using a new snapshot. See [third-party notices](THIRD_PARTY_NOTICES.md) for attribution and licensing.

## Playing with the mouse

- **Click** an aircraft or its strip to select it. Its SID or STAR transition is drawn bright, with the fix names.
- **Taxi routes:** you build them. Type or say `taxi via W2 D1`, `taxi to holding point A13 via N4 N`, `taxi via D2 hold short of D1`, or click taxiways on the map with a flight selected. The route is planned from the named taxiways (joined by the shortest way where there are gaps), drawn on the map as you go, and refused if it cannot be flown (unknown taxiway, no connection for that aircraft, entry or runway not permitted). A bare `TAXI` is the standard route.
- **Consequences, not refusals:** clearances are not checked against traffic. An arrival goes around if the runway is occupied at 1 NM, a pilot says *unable* rather than line up on or take off through another aircraft, and aircraft that meet on a runway collide. The AI controllers check their own clearances.
- **Views** (combined modes): `1` Surface, `2` Tower, `3` Radar with an empty command line. A mini map of the radar sits in the corner of Surface and Tower. Selecting a flight only switches view when it is not visible in the current one.
- **Right-click** an aircraft or strip for the quick-action menu: accept, level, heading, speed, direct to, hold, cleared ILS, contact Tower or Center, go around.
- **Shift-drag** a ruler. Started on an aircraft, it shows the wind-corrected heading to fly to the end point (a fix, an aircraft or anywhere) and the time to go, and the aircraft's menu then offers "Heading … (ruler)". Rulers stay on the map and follow the aircraft. Shift-click one to remove it; Shift-right-click removes all.
- **Hover a heading or direct-to** in a menu to see the predicted path, from the same flight model as the simulation (turn rate, wind, speed), with a dot every minute.
- **Click a line of the selected label** (level, speed, heading/route) to open just that list. **Alt-click** a label to move it around the target.
- **Pop out** the flight strips or the radio log into their own window (for a second monitor), or open **RADAR 2**, a second scope on the finals. Each window has its own command line. Close a pop-out to dock it again.
- Scope toggles: SID, STAR, AIRSP (CTR and TMA), MVA, range RINGS, speed vector length.

## Live weather

The airport METAR sets initial wind, pressure, visibility and cloud. **From the wind** also sets the initial runway direction. Open the METAR on the start page to see the source and age. The panel opens automatically if the report is missing or over an hour old.

**Refresh via MET Norway** requests observations for the selected airport directly from [MET Norway](https://api.met.no/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), decoded for simulation). Only this button contacts MET Norway. The newest valid report is stored per airport in this tab and reused when starting with **Live METAR**. Reports older than 12 hours are discarded. If no usable report is available at startup the game announces generated weather.

Run `npm run metar` with Node 24 to refresh the two files in `public/weather/`. The deploy workflow requests a refresh at minutes 27 and 57, but scheduled runs can be delayed. The script queries NOAA Aviation Weather for both airports and checks the NOAA station text feed for missing or older reports. It compares observation times with local copies and can recover the deployed files on a fresh CI runner. Browser requests for the hosted files time out after two seconds, with one retry for transient failures when no tab copy is available.


## Pilot voices

By default the pilots speak with **Kokoro-82M**, an open neural text-to-speech model (Apache-2.0) run in the browser by [kokoro-js](https://github.com/hexgrad/kokoro) in a web worker (`src/ui/comms/kokoro.worker.ts`). Pilots speak at 1.3–1.45× the model's default pace. Each call goes through a light VHF radio effect: 250–3600 Hz band, a small presence lift, gentle compression (no clipping), per-phrase loudness levelling and a soft squelch at both ends.

- **GPU:** with WebGPU it runs the full-precision model (about 330 MB), two to four times faster than real time. The fp16 model (160 MB) is as fast but measurably buzzier, so it is not used. Each phrase is still checked for invalid samples and retried at a slightly different speed.
- **CPU:** otherwise the 8-bit model (about 90 MB), which sounds like the full model but runs a little slower than real time, so calls start 2–3 s late and can pause between phrases. It uses four threads (more measured slower). It needs cross-origin isolation for multi-threading, hence the `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy: credentialless` headers in `firebase.json` and `vite.config.ts`.
- Calls are synthesised phrase by phrase, so the first phrase plays while the rest is generated. Calls that would start more than 8 s late are dropped.
- The model is downloaded once from Hugging Face and the ONNX runtime from jsDelivr, then both come from the browser cache. Until the model is ready, and if it fails, the browser's own voices take over, preferring neural or online ones (Edge: Microsoft Natural, Chrome: Google, Safari: Premium/Enhanced).
- The landing page offers neural, browser or no voices (`voice=` in the game URL). Touch devices and data saver default to browser voices.

## Hosting (Firebase)

The browser client is a static site, deployed to Firebase Hosting from `dist/` (`firebase.json`; the build runs automatically before each deploy).

```bash
npx firebase login                      # once, opens the browser
npx firebase use --add                  # once, pick your Firebase project (writes .firebaserc)
npm run deploy                          # build + deploy to https://<project-id>.web.app
npm run deploy:preview                  # temporary preview URL, expires after 7 days
```

GitHub Actions deploys automatically: every push to `main` is tested, built and released to https://squawk-dbe95.web.app (`.github/workflows/firebase-deploy.yml`), and every pull request gets a 7-day preview URL posted as a comment (`firebase-preview.yml`). Both need the repository secret `FIREBASE_SERVICE_ACCOUNT_SQUAWK_DBE95` (a Firebase service-account key).

## What's modelled

- **Radar:** 4-second sweep, history trails, speed vectors, EU-style labels, range/bearing line, STCA (short-term conflict alert), MSAW (minimum safe altitude warning), and the map of the CTR, TMA sectors, STARs, transitions, SIDs, holds, navaids and FAFs.
- **Flight model:** standard-rate turns, wind and crab angle, per-type climb/descent and speed envelopes, the 250 kt limit below FL100, LOC/GS capture, and the published missed approaches.
- **Radio:** one shared frequency, pilot reaction delay, ICAO readbacks via speech synthesis, initial calls, "say again" and "unable". Pilot voices are described below.
- **Electronic strips:** Pending, Controlled (drag to set the landing sequence) and Transferred. Arrivals are buff, departures blue.
- **Departures:**
  - Exit-dependent runways: N/NE exits from 26R/08L, everything else from 26L/08R, per the AIP notes.
  - SID speed limits apply until vectored or given a speed.
  - Simultaneous parallel departures are independent.
  - Scoring rewards a handoff above FL100 and penalises one left level at FL70 or one that leaves without a handoff.

## EDDM data sources

Procedures come from **AIP Germany (DFS BasicIFR), effective 26 NOV 2026**:

| Data | AIP page |
|---|---|
| Runway thresholds, true bearings, threshold elevations | AD 2.12 (AD 2 EDDM 1-9) |
| RNAV transitions (ROKIL/LANDU/NAPSA/BETOS × 08/26), leg tracks and distances, holds at the clearance limits, frequencies | AD 2 EDDM 3-1-5 … 3-1-8 |
| STAR designators and crossing restrictions per runway direction (RWY 26: ROKIL 1B/BETOS 1B at FL130, 280 kt, LANDU 2B/NAPSA 1B at FL100, 250 kt; RWY 08 the other way round, with ROKIL 1A, BETOS 1A, LANDU 2A, NAPSA 4A) | AD 2 EDDM 3-1-2, 3-1-4 |
| CTR München (class D, GND to 3500 ft) | AD 2.17, ENR 2.1-48 |
| TMA München sectors A to E (class C, lower limits 3500 ft, 4500 ft and FL65, upper FL100); arcs drawn as 4° chords | ENR 2.1-30 … 2.1-32 |
| ILS idents/courses, FAFs (GUDEG, NELBI, MAGAT, BEGEN at 5000 ft), missed approaches to MIQ/OTT | AD 2 EDDM 4-2-1 … 4-2-4 |
| SIDs for all four runways: designators, GPS/FMS RNAV overlay sequences, MAX IAS limits, initial climb FL70, Munich Radar 123.905 (N) / 127.955 (S), runway use notes | AD 2 EDDM 5-7-1 … 5-7-48 |

DM waypoint coordinates are the coded values from [openscope](https://github.com/openscope/openscope) (MIT). Each was verified against the current AIP transition legs to within 0.25 NM, and the independent AIP routes close within 0.25 NM.

The SID waypoints (DM0xx and the exit points) are also openscope coded values. They were checked against the true tracks and distances on the AIP RNAV overlay charts, for example 5-7-30 and 5-7-44, to within 0.2 NM. Ten designators were renumbered to the current AIRAC (e.g. TULSI 7S, BIBAG 4N, VAVOR 4N).

The following are left out:
- the conventional DME-based MIQ SIDs (assigned only to non-RNAV aircraft)
- the W variants
- the non-jet P/T SIDs

Not modelled: the outer TMA sectors F and G (FL85 and above) and restricted or danger areas (none affect the Munich approach sectors).

The **MVA sectors are game approximations**, not AIP data. So are:
- the Center hand-off frequency
- the destination → SID exit table in `traffic.json`

This is simplified game data, **not for navigation**.

## Architecture

- `src/sim/`: a pure, deterministic simulation with a seeded RNG and a 1 s fixed step. It has no DOM access.
  - `aircraft.ts`: flight model.
  - `world.ts`: radio channel, ATC logic and scoring.
  - `separation.ts`: separation checks, STCA, MSAW.
  - `airspace.ts`: AIP data model.
  - `commands.ts` / `pilot.ts` / `phraseology.ts`: command language, readbacks and phraseology.
- `src/game/`: session wiring (windows, menus, toggles), settings and live weather loading.
- `src/ui/`: radar scope (Canvas 2D), strip bay, comms log, context menus, pilot voices.
- `src/landing.ts` and `src/play.ts`: entry points of the two pages.
- `src/data/`: airport, aircraft performance and traffic-mix JSON.

## EDDN data sources

From **AIP Germany (DFS BasicIFR), effective 26 NOV 2026**: AD 2.12 thresholds and bearings, AD 2.18 frequencies, the RNAV transitions DODAS/LETKU/PIVIR/UPALA 1T (RWY 10) and 1V (RWY 28) with their holds, ILS INUE/INUW with FAFs VENUB (4200 ft) and OSNUB (4000 ft), missed approach direct NUB 5000 ft, and the RNAV SIDs BOLSI/ERETO/RODIS/SUKAD/SULUS 1C/1G to FL70. Waypoints come from the AIP coordinate tables; 60 published leg distances match to within 0.15 NM.

Approximations: one 4000 ft MVA sector, STAR crossing levels, horizontal distance in place of slant-range DME on missed approaches and the Center frequency are estimates; the CTR, conventional and LOC procedures are left out. The surface comes from OpenStreetMap (`node scripts/import-eddn-surface.mjs`). GA stands 81–86 are used by VFR traffic only.

VFR data from **DFS BasicVFR, effective 10 DEC 2026** (Visual Operation Chart EDDN): the reporting points NOVEMBER, OSCAR, FOXTROT and SIERRA, their routes to the field, the 3000 ft CTR ceiling and the GA intersections B/C (28) and E/D (10). The route points and the CTR outline were read off the chart (about ±0.2 NM), and the CTR is drawn for display only. Circuits use 2000 ft and are flown on the side of the route the flight joins from (circuit traffic flies north). Traffic information and special VFR are not modelled.
