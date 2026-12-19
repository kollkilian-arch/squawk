# SQUAWK

A browser air traffic control game focused on realism. You work **Munich Arrival (EDDM)** under ICAO/EU procedures, built on data digitised from the German AIP:

- Center hands you arrivals approaching the four clearance limits: **ROKIL** (NW), **LANDU** (NE), **NAPSA** (SE) and **BETOS** (SW).
- Each arrival flies its RNAV transition (e.g. ROKIL26) onto the downwind.
- You descend and vector it onto the ILS for 26L/26R (or 08L/08R) and keep it separated: 3 NM / 1000 ft, plus RECAT-EU wake minima on final.
- You hand it to the Tower frequency for its runway.

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # simulation, AIP data, parser and separation tests
npm run build    # static build in dist/
```

Press **F1** in the game for the command reference. Example command: `DLH4AB R170 A50 S180`, then `4AB R230 ILS26R`, then `4AB TWR` once the aircraft is established on the localizer.

## What's modelled

- **Radar:** 4-second sweep, history trails, speed vectors, EU-style labels, range/bearing line, STCA (short-term conflict alert), MSAW (minimum safe altitude warning), and the map of transitions, holds, navaids and FAFs.
- **Flight model:** standard-rate turns, wind and crab angle, per-type climb/descent and speed envelopes, the 250 kt limit below FL100, LOC/GS capture, and the published missed approaches.
- **Radio:** one shared frequency, pilot reaction delay, ICAO readbacks via speech synthesis, initial calls, "say again" and "unable".
- **Electronic strips:** Pending, Controlled (drag to set the landing sequence) and Transferred.

## EDDM data sources

Procedures come from **AIP Germany (DFS BasicIFR), effective 26 NOV 2026**:

| Data | AIP page |
|---|---|
| Runway thresholds, true bearings, threshold elevations | AD 2.12 (AD 2 EDDM 1-9) |
| RNAV transitions (ROKIL/LANDU/NAPSA/BETOS × 08/26), leg tracks and distances, holds at the clearance limits, frequencies | AD 2 EDDM 3-1-5 … 3-1-8 |
| STAR crossing restrictions (ROKIL/BETOS ≤ FL130 · 280 kt; LANDU/NAPSA ≤ FL100 · 250 kt) | AD 2 EDDM 3-1-4 |
| ILS idents/courses, FAFs (GUDEG, NELBI, MAGAT, BEGEN at 5000 ft), missed approaches to MIQ/OTT | AD 2 EDDM 4-2-1 … 4-2-4 |

DM waypoint coordinates are the coded values from [openscope](https://github.com/openscope/openscope) (MIT). Each was verified against the current AIP transition legs to within 0.25 NM, and the independent AIP routes close within 0.25 NM.

The **TMA boundary and MVA sectors are game approximations**, not AIP data. This is simplified game data, **not for navigation**.

## Architecture

- `src/sim/`: a pure, deterministic simulation with a seeded RNG and a 1 s fixed step. It has no DOM access.
  - `aircraft.ts`: flight model.
  - `world.ts`: radio channel, ATC logic and scoring.
  - `separation.ts`: separation checks, STCA, MSAW.
  - `airspace.ts`: AIP data model.
  - `commands.ts` / `pilot.ts` / `phraseology.ts`: command language, readbacks and phraseology.
- `src/ui/`: radar scope (Canvas 2D), strip bay, comms log, pilot voices.
- `src/data/`: airport, aircraft performance and traffic-mix JSON.
