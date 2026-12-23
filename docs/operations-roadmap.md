# SQUAWK operations roadmap

Both airports support Professional Radar Tools and Advanced Tower Operations.

## 1. Professional radar tools (implemented)

The builder, rulers, conflict probe and arrival sequence share a sampled traffic picture. See the [player instructions](../README.md#professional-radar-tools).

| Order | Player action | Acceptance check |
| --- | --- | --- |
| 1 | Attach the existing ruler to two aircraft to see closest point of approach, time to closest approach and vertical spacing. | A known crossing pair shows the expected closest distance and time. Diverging tracks show that they are opening. |
| 2 | Compare the current clearance with a draft turn or descent. Highlight the predicted conflict interval and the other aircraft. | Changing the draft updates the comparison without changing live alerts, score, radio queues or aircraft. |
| 3 | Open a per-runway arrival sequence with estimated threshold times, gaps and wake spacing. Select a row to locate a target. | A runway reassignment or go-around removes the old sequence entry. Munich parallel finals remain independent. |
| 4 | Save display presets for Arrival, Departure and final approach, including label density, history and vector length. | Main and pop-out scopes can use different presets while sharing one four-second radar picture. |

**First playable scenario** — At EDDM, compare two inbound streams, test a speed reduction and watch the predicted gap change before transmitting. Repeat with a single approach stream at EDDN.

**Release checks** — Cover crossing, parallel, overtaking and turning pairs with deterministic tests. Measure rendering time at 1× and 4× under heavy traffic. Keep projections visually distinct from observations. Verify both displays stay synchronized through pause, resume and handoff.

## 2. Advanced Tower operations (implemented)

The Tower panel combines the radar arrival forecast with local IFR and VFR traffic. See the [player instructions](../README.md#advanced-tower-operations).

| Order | Player decision | Simulation work |
| --- | --- | --- |
| 1 | Decide whether to use the next departure gap. | Estimate runway entry, takeoff roll and vacation as time ranges. Vary them by aircraft, crew, exit geometry and conditions. Recalculate after a missed exit. |
| 2 | Accept or decline an intersection request. | Check available runway length against the game’s aircraft performance model. Keep the assigned holding point, route, strip, preview and readback synchronized. |
| 3 | Sequence VFR circuits around IFR arrivals and departures. | Show circuit intentions, runway occupancy and expected final order. Test extensions, touch-and-goes, late vacation and missed approaches together. |
| 4 | Request more spacing from AI Approach or a departure release from a neighboring controller. | Add coordination cards with acknowledgement, expiry and cancellation. Reconcile requests after a runway closure or go-around. |
| 5 | Recover from a rejected takeoff, runway inspection or blocked exit. | Reuse existing closure logic. Coordinate affected arrivals, departures and ground traffic before reopening. |

**First playable scenario** — At EDDN, a landing jet misses its exit while a departure waits at an intersection and a VFR aircraft is downwind. The player can hold the departure, extend downwind and coordinate more arrival spacing.

**Release checks** — Preserve one-second Surface and Tower updates. Verify reciprocal runway protection, independent Munich runways, valid taxi routes, AI recovery and readback timing. Review scoring so an appropriate safety decision earns no automatic penalty. Run seeded, hour-long sessions at both airports before release.

## 5. Advanced Approach and Departure (playable)

The [radar workflow](../README.md#update-5--approach-and-departure) shares sweep snapshots, plans and coordination across Radar 2. See [verification and modeling limits](update-5.md). Future disruptions can use the existing closure checks and time-limited flow restrictions. Update 6 adds weather and runway changes. Diversions and shift reporting remain separate work.


### Procedure fidelity follow-ups

These items are deferred beyond the playable Update 5 scope.

- [ ] Verify chart-specific holding leg lengths and additional speed limits before encoding them.
- [ ] Check the four Munich outbound DME gates directly against the current DFS chart sheets. The playable version uses corroborated gate values and current DFS antenna data.
- [ ] Verify Munich’s local NTZ boundaries, monitoring limits, and runway-specific breakout instructions against the applicable publications before changing the model.
- [ ] Add dependent parallel approaches as a separate operating mode once its procedures and separation rules are verified.

## 6. Weather, runway changes and ATIS (implemented)

The [player instructions](../README.md#update-6--weather-runway-changes-and-atis) cover the three weather modes and runway change procedure. The weather stream is separate from traffic generation. The original observation stays available for reference. Forecast values and the 90-second runway transition are game approximations.

Regression tests in `tests/conditions.test.ts` and `tests/eddn.test.ts` cover seeded evolution, flight-level targets, ATIS rollover, the spoken bulletin, cancellation, inspection delays, new STAR and SID assignments, VFR runway selection and low-visibility recovery.
