# Update 5 implementation checklist

**Status — Playable at EDDM and EDDN.** The playable scope is complete. Further procedure verification and operating modes are tracked in the [operations roadmap](operations-roadmap.md#procedure-fidelity-follow-ups).

- [x] Review World, the radio queue, Tower Ops, AI controllers, radar sweeps, the builder and airport data.
- [x] 5.1 Add bank and altitude limits, aircraft and crew performance variation, energy estimates and approach stability checks.
- [x] 5.2 Share sampled profile, MVA, intercept and heading drafts with Probe.
- [x] 5.3 Compare planned runway order, wake targets and reserved gaps with predicted order.
- [x] 5.4 Add DMAN ground ETAs, release windows, SID limits and runway restrictions for Tower.
- [x] 5.5 Add stack levels, wind correction, entry sectors, elapsed holding time, advisory EAT and fuel calls.
- [x] 5.6 Tighten Munich parallel protection, flag course deviations and check missed traffic before releasing departures.
- [x] 5.7 Coordinate neighboring positions with timed decisions, a release counteroffer and cancellation.
- [x] 5.8 Extend parser, pilot behavior, readbacks and the Clearance Builder.
- [x] 5.9 Add display options, presets, Radar 2 and synchronized panel pop-outs.
- [x] 5.10 Check assistance and safety scoring without adding throughput incentives.
- [x] 5.11 Run deterministic regressions, eight one-hour simulations and two browser layouts.
- [x] 5.12 Update the README, F1, the lesson, roadmap, printable commands and player guide.
- [x] Add a Munich no-transgression zone, monitor both finals, and coordinate simultaneous missed approaches and departure releases.
- [x] Replace the Munich departure-end proxy with corroborated DME gates and current DFS antenna data.
- [x] Profile long-session browser memory and frame times.

## Procedure sources

The DFS cycle opened during this work was effective 26 November 2026. Existing chart-derived runway, ILS, FAF, SID, transition, hold-fix, inbound-course and turn-direction data remain the basis of the simulation. The chart index and page references were checked. The 230 kt speed recorded in the existing Nuremberg arrival data is now applied in the corresponding holds. [DFS Munich AD 2](https://aip.dfs.de/BasicIFR/2026NOV26/chapter/85ef09e99147f322bf86df34850b31af.html) · [DFS Nuremberg AD 2](https://aip.dfs.de/BasicIFR/2026NOV26/chapter/86499bd6cce8ab56edd24c6af3ef5561.html).

The written phrases are supported simulator inputs. They follow common European conventions where practical, including the speed cancellation wording. The parser accepts numeral values and selected natural-language forms with an editable template for each new action. [EASA SERA Easy Access Rules](https://www.easa.europa.eu/en/document-library/easy-access-rules/easy-access-rules-standardised-european-rules-air-sera).

## Simulation approximations

- Aircraft performance extends the repository's hand-built table with generic type and wake-category adjustments. TAS uses a simple altitude correction. The forecast assumes current wind and clearances, with modeled radio delay, and uses the same bank-limited point-mass integration as the simulation. Crew variation uses the existing seeded crew factor. The energy profile estimates airspeed change, descent and track miles using current state and a 3 NM reference.
- Pilot discretion changes descent rate within an assigned level. Expedite increases rate by 20 percent through the specified level. Immediate turn wording uses ordinary radio and bank limits. Crossing restrictions use level selection and an approximate reachability check. Localizer and glidepath capture use simplified tolerances. The stability gate uses 1.5 NM in Beginner and Standard and 2 NM in Expert.
- Holding uses the coded published course, turn direction and minimum altitude where available. Entry paths and wind compensation are simplified, with nominal 60- or 90-second outbound legs and generic 230/240 kt caps. DODAS, LETKU, PIVIR and UPALA use the 230 kt cap from the repository's AD 2 EDDN 3-1-3/3-1-6 data at all levels. Chart-specific leg lengths and additional speed limits remain open. Fuel calls use a fixed cumulative time budget. Diversion requests are advisory. EAT is entered by the player and has no automatic effect on traffic.
- Munich's independent arrivals use centerline and track checks. Display → NTZ draws a 610 m strip between the modeled final tracks out to the 28 NM capture limit. The width follows the European monitoring guidance. The extent and alert thresholds are gameplay values. A crossing alerts the adjacent stream when it is within 5 NM and 1,000 ft. AI can issue a go-around on that stream. The simulation does not assign obstacle-assessed breakout vectors. [EASA PANS-ATM transposition, 6.7.3.2.1](https://www.easa.europa.eu/en/downloads/46775/en#page=191) · [EASA SERA parallel approach phraseology](https://www.easa.europa.eu/en/document-library/easy-access-rules/online-publications/easy-access-rules-standardised-european?erules-id=ERULES-1963177438-10299).
- Munich misses follow the existing outward routes toward MIQ or OTT. The turn requires both the coded altitude and the outbound DME range at the antenna listed below. Paired misses cancel outstanding releases and hold both departure streams while both aircraft remain in the initial missed segments. Normal departure checks resume as the pair diverges. [DFS Munich instrument approach chart index](https://aip.dfs.de/BasicIFR/2026NOV26/chapter/85ef09e99147f322bf86df34850b31af.html) · [ILS 08L chart showing the outbound DME gate](https://flightcharts.thermo-technik-berlin.de/_Deutschland/EDDM/EDDM.pdf#page=46).
- AMAN keeps target and runway plans separate from flight state. Provisional ETA uses direct distance and current groundspeed. DMAN uses known ground paths and existing runway entry and roll estimates where available. Its queues are planning estimates. AI Tower still applies runway occupancy, recent-release spacing and SID/airborne checks at execution. Release approval prioritizes an eligible flight. Delay and refusal expire so AI can resume.
- Coordination covers short flow reservations and a low-transfer agreement. It uses timed game messages and station roles rather than full interfacility protocols. Flight instructions and Tower clearances remain separate. Departure restrictions and arrival metering interact with AI. Releases give no override of current safety checks.
- Radar 2 and the individual planning windows share the same sweep. F1, the command sheet and the builder support text entry. Speech recognition coverage is unchanged.
- Existing separation, wake and go-around scoring remains. Throughput, holding time and track-mile efficiency carry no new point rewards.

## Munich DME and local monitoring review

DFS lists 26 November 2026 as the effective cycle on the date of this review, with the next dataset effective 24 December. The Munich directory identified the four regular ILS/LOC sheets. Their full chart artwork could not be retrieved from the DFS site. The gate values below are corroborated by archived chart copies and 2026 NOTAM references to the October DFS sheets. The expired NOTAM route substitutions are outside the modeled baseline. [DFS current datasets](https://aip.dfs.de/datasets/) · [DFS Munich chart directory](https://aip.dfs.de/BasicIFR/2026NOV26/chapter/85ef09e99147f322bf86df34850b31af.html) · [DMN outage reference A5587/26](https://notac.aero/notams/c4c9c491-3686-469e-a88d-4609bd2910c1/) · [DMS outage reference A5919/26](https://notac.aero/notams/66968839-5b5d-4e24-b40f-f1df44958cc8/).

| ILS/LOC | DFS sheet | Outbound gate | Turn after both the gate and 1,900 ft |
| --- | --- | --- | --- |
| [08L](https://portalpasha.ru/charts/filecharts/Germany/EDDM.pdf#page=97) | AD 2 EDDM 4-2-1 | DMN 1.0 NM east | Left to MIQ, climb to 5,000 ft |
| [08R](https://portalpasha.ru/charts/filecharts/Germany/EDDM.pdf#page=99) | AD 2 EDDM 4-2-2 | DMS 1.0 NM east | Right to OTT, climb to 5,000 ft |
| [26L](https://portalpasha.ru/charts/filecharts/Germany/EDDM.pdf#page=101) | AD 2 EDDM 4-2-3 | DMS 1.0 NM west | Left to OTT, climb to 5,000 ft |
| [26R](https://portalpasha.ru/charts/filecharts/Germany/EDDM.pdf#page=103) | AD 2 EDDM 4-2-4 | DMN 1.0 NM west | Right to MIQ, climb to 5,000 ft |

The DFS AIXM navaid snapshot provides DMN at 48.366879166° N, 11.794011888° E, 1,480.4334 ft MSL and DMS at 48.340690222° N, 11.778168556° E, 1,505.0315 ft MSL. The simulator uses those positions and elevations for slant range and checks that the aircraft is on the outbound side before turning. Nuremberg keeps its existing NUB distance model. [DFS snapshot](https://aip.dfs.de/datasets/scripts/getItem.php?amdt=9999&content=ED_Navaids_2026-11-26_2026-11-26_snapshot.xml).

The 26 November AD 2.22 text confirms independent and segregated operation in both directions. It gives a conditional 2.5 NM longitudinal spacing provision inside 10 NM, with a wake qualification. Its same-runway provision also specifies good braking, suitable occupancy and prompt runway vacation. This is a spacing provision and does not specify the NTZ endpoints or monitor alert thresholds. Since the simulator does not model all of those spacing conditions, it retains its current radar and wake minima. The exact local NTZ geometry and the referenced NfL 2025-1-3628 details were not available in the material inspected. The 610 m strip width remains an EASA-based model and the extent remains a gameplay value. No additional chart-specific holding leg values were verified. [AD 2.22 transcription with DFS attribution](https://aip.aero/de/ifr/?EDDM=) · [EASA parallel approach monitoring](https://www.easa.europa.eu/en/downloads/46775/en#page=191).

## Verification

The final playable build passed all 377 tests across 40 files. The production build passed. Chromium confirmed that Probe shows the outbound DME gate and DMAN shows the paired missed-approach hold in both Munich runway directions.

Eight extra hour-long seeds cover Munich 08 and 26 and Nuremberg 10 and 28. Each configuration runs with one-second steps grouped at 1× and 4×. The matrix includes Living Airport, AI neighbors, mixed IFR/VFR at EDDN, heavy traffic and training emergencies at 4×. Each run takes 900 radar samples. Independent IFR safety checks recorded zero losses in these seeds. All eight runs processed arrivals and departures. Peak live traffic ranged from 13 to 39. The existing two- and three-hour regressions also ran. These are seeded samples of the simulator. The browser profile below measures one heavy-traffic run per airport.

Chromium checks covered EDDM at 1366×768 and EDDN at 1920×1080. Opened all radar panels, dragged a vector and arrival rows, transmitted written text, checked the F2 readback preview, suspended and reopened a runway, saved a preset, opened F1, paused and resumed at 4×, and checked shared sweep timestamps in Radar 2. Panel-only pop-outs were also verified at both airports by applying and cancelling a runway suspension while paused. No browser console errors were observed in those checks.


### Munich parallel operations and browser profile

The deterministic 08 and 26 cases exercise NTZ boundaries, a projected or sampled warning, established and unestablished streams, asymmetric runway geometry, paired missed climbs in crosswind, and Tower clearance after a temporary release hold. A separate case exercises AI go-around instructions for the threatened arrival. Chromium checks at 1366×768 on 08 and 1920×1080 on 26 confirmed the Probe NTZ warning and paired-miss DMAN message without console errors.

Headless Chromium ran seed 82 with Living Airport, Expert realism, voices off, and heavy traffic. The harness batched one-second simulation steps and refreshed the Arrivals panel every four simulated seconds. At each checkpoint it paused, forced garbage collection, then sampled 150 animation intervals during normal 4× playback. Values are retained JS heap in MiB and the 95th-percentile animation interval in milliseconds. Heap includes live aircraft and forecast caches. The runs measure this browser and workload only.

| Airport | 5 min heap | 30 min heap | 60 min heap | 120 min heap | Worst sampled p95 | Live tracks at 120 min |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| EDDM | 7.57 | 9.47 | 10.28 | 10.68 | 9.25 ms | 62 |
| EDDN | 7.06 | 7.16 | 7.64 | 7.66 | 8.54 ms | 40 |
