# SQUAWK

A browser air traffic control game focused on realism. You work **Munich Approach (EDDM)**, arrivals and departures, under ICAO/EU procedures, built on data digitised from the German AIP:

- Center hands you arrivals approaching the four clearance limits: **ROKIL** (NW), **LANDU** (NE), **NAPSA** (SE) and **BETOS** (SW).
- Each arrival flies its RNAV transition (e.g. ROKIL26) onto the downwind.
- You descend and vector it onto the ILS for 26L/26R (or 08L/08R) and keep it separated: 3 NM / 1000 ft, plus RECAT-EU wake minima on final.
- You hand it to the Tower frequency for its runway.
- Departures come from Tower airborne and fly their **AIP SID** (e.g. GIVMI 6S, ALG 2S) climbing to FL70. You climb them through the arrival flows and hand them to Center (`CTR`).

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # simulation, AIP data, parser and separation tests
npm run build    # static build in dist/
```

Press **F1** in the game for the command reference. Example command: `DLH4AB R170 A50 S180`, then `4AB R230 ILS26R`, then `4AB TWR` once the aircraft is established on the localizer. For a departure: `EWG1655 F150 D EVIVA`, then `EWG1655 CTR` once it is at least 15 NM out.

The start screen sets arrival and departure rates separately. Departures can be switched off for an arrivals-only session.

## Hosting (Firebase)

The game is a static site, deployed to Firebase Hosting from `dist/` (`firebase.json`; the build runs automatically before each deploy).

```bash
npx firebase login                      # once, opens the browser
npx firebase use --add                  # once, pick your Firebase project (writes .firebaserc)
npm run deploy                          # build + deploy to https://<project-id>.web.app
npm run deploy:preview                  # temporary preview URL, expires after 7 days
```

GitHub Actions deploys automatically: every push to `main` is tested, built and released to https://squawk-dbe95.web.app (`.github/workflows/firebase-deploy.yml`), and every pull request gets a 7-day preview URL posted as a comment (`firebase-preview.yml`). Both need the repository secret `FIREBASE_SERVICE_ACCOUNT_SQUAWK_DBE95` (a Firebase service-account key).

## What's modelled

- **Radar:** 4-second sweep, history trails, speed vectors, EU-style labels, range/bearing line, STCA (short-term conflict alert), MSAW (minimum safe altitude warning), and the map of transitions, holds, navaids and FAFs.
- **Flight model:** standard-rate turns, wind and crab angle, per-type climb/descent and speed envelopes, the 250 kt limit below FL100, LOC/GS capture, and the published missed approaches.
- **Radio:** one shared frequency, pilot reaction delay, ICAO readbacks via speech synthesis, initial calls, "say again" and "unable".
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
| STAR crossing restrictions (ROKIL/BETOS ≤ FL130 · 280 kt; LANDU/NAPSA ≤ FL100 · 250 kt) | AD 2 EDDM 3-1-4 |
| ILS idents/courses, FAFs (GUDEG, NELBI, MAGAT, BEGEN at 5000 ft), missed approaches to MIQ/OTT | AD 2 EDDM 4-2-1 … 4-2-4 |
| SIDs for all four runways: designators, GPS/FMS RNAV overlay sequences, MAX IAS limits, initial climb FL70, Munich Radar 123.905 (N) / 127.955 (S), runway use notes | AD 2 EDDM 5-7-1 … 5-7-48 |

DM waypoint coordinates are the coded values from [openscope](https://github.com/openscope/openscope) (MIT). Each was verified against the current AIP transition legs to within 0.25 NM, and the independent AIP routes close within 0.25 NM.

The SID waypoints (DM0xx and the exit points) are also openscope coded values. They were checked against the true tracks and distances on the AIP RNAV overlay charts, for example 5-7-30 and 5-7-44, to within 0.2 NM. Ten designators were renumbered to the current AIRAC (e.g. TULSI 7S, BIBAG 4N, VAVOR 4N).

The following are left out:
- the conventional DME-based MIQ SIDs (assigned only to non-RNAV aircraft)
- the W variants
- the non-jet P/T SIDs

The **TMA boundary and MVA sectors are game approximations**, not AIP data. So are:
- the Center hand-off frequency
- the destination → SID exit table in `traffic.json` This is simplified game data, **not for navigation**.

## Architecture

- `src/sim/`: a pure, deterministic simulation with a seeded RNG and a 1 s fixed step. It has no DOM access.
  - `aircraft.ts`: flight model.
  - `world.ts`: radio channel, ATC logic and scoring.
  - `separation.ts`: separation checks, STCA, MSAW.
  - `airspace.ts`: AIP data model.
  - `commands.ts` / `pilot.ts` / `phraseology.ts`: command language, readbacks and phraseology.
- `src/ui/`: radar scope (Canvas 2D), strip bay, comms log, pilot voices.
- `src/data/`: airport, aircraft performance and traffic-mix JSON.
