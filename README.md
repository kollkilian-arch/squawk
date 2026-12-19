# SQUAWK

A browser air traffic control game focused on realism. You work **Munich Approach (EDDM)**, arrivals and departures, under ICAO/EU procedures, built on data digitised from the German AIP:

- Center hands you arrivals approaching the four clearance limits: **ROKIL** (NW), **LANDU** (NE), **NAPSA** (SE) and **BETOS** (SW).
- Each arrival is on its STAR (e.g. ROKIL 1B) and flies the RNAV transition behind it onto the downwind.
- You descend and vector it onto the ILS for 26L/26R (or 08L/08R) and keep it separated: 3 NM / 1000 ft, plus RECAT-EU wake minima on final.
- You hand it to the Tower frequency for its runway.
- Departures come from Tower airborne and fly their **AIP SID** (e.g. GIVMI 6S, ALG 2S) climbing to FL70. You climb them through the arrival flows and hand them to Center (`CTR`).

```bash
npm install
npm run dev      # fetches the current METAR, then http://localhost:5173
npm test         # simulation, AIP data, parser and separation tests
npm run build    # static build in dist/
```

Press **F1** in the game for the command reference. Example command: `DLH4AB R170 A50 S180`, then `4AB R230 ILS26R`, then `4AB TWR` once the aircraft is established on the localizer. For a departure: `EWG1655 F150 D EVIVA`, then `EWG1655 CTR` once it is at least 15 NM out.

The landing page (`index.html`) shows the live Munich weather and sets up the session: arrival and departure rates (either can be off), runway direction (from the wind, or forced 26/08), live or random weather, and an optional seed. **Start** opens the game (`play.html`) with those settings in the URL.

## Playing with the mouse

- **Click** an aircraft or its strip to select it. Its SID or STAR transition is drawn bright, with the fix names.
- **Right-click** an aircraft or strip for the quick-action menu: accept, level, heading, speed, direct to, hold, cleared ILS, contact Tower or Center, go around.
- **Shift-drag** a ruler. Started on an aircraft, it shows the wind-corrected heading to fly to the end point (a fix, an aircraft or anywhere) and the time to go, and the aircraft's menu then offers "Heading … (ruler)". Rulers stay on the map and follow the aircraft. Shift-click one to remove it; Shift-right-click removes all.
- **Hover a heading or direct-to** in a menu to see the predicted path, from the same flight model as the simulation (turn rate, wind, speed), with a dot every minute.
- **Click a line of the selected label** (level, speed, heading/route) to open just that list. **Alt-click** a label to move it around the target.
- **Pop out** the flight strips or the radio log into their own window (for a second monitor), or open **RADAR 2**, a second scope on the finals. Each window has its own command line. Close a pop-out to dock it again.
- Scope toggles: SID, STAR, AIRSP (CTR and TMA), MVA, range RINGS, speed vector length.

## Live weather

The game starts with the current EDDM METAR: wind, QNH, visibility, cloud and the runway direction follow it (`src/sim/metar.ts`).

aviationweather.gov does not allow browser requests from other sites, so the METAR is fetched at build time instead: `scripts/fetch-metar.mjs` writes `public/weather/metar.json`, which is served from the game's own domain. The deploy workflow runs on a schedule (minute 27 and 57 of every hour) to keep it current. If the file is missing or older than three hours, the game falls back to random weather and says so.

## Pilot voices

By default the pilots speak with **Kokoro-82M**, an open neural text-to-speech model (Apache-2.0) run in the browser by [kokoro-js](https://github.com/hexgrad/kokoro) in a web worker (`src/ui/comms/kokoro.worker.ts`). Pilots speak at 1.3–1.45× the model's default pace. Each call goes through a light VHF radio effect: 250–3600 Hz band, a small presence lift, gentle compression (no clipping), per-phrase loudness levelling and a soft squelch at both ends.

- **GPU:** with WebGPU it runs the full-precision model (about 330 MB), two to four times faster than real time. The fp16 model (160 MB) is as fast but measurably buzzier, so it is not used. Each phrase is still checked for invalid samples and retried at a slightly different speed.
- **CPU:** otherwise the 8-bit model (about 90 MB), which sounds like the full model but runs a little slower than real time, so calls start 2–3 s late and can pause between phrases. It uses four threads (more measured slower). It needs cross-origin isolation for multi-threading, hence the `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy: credentialless` headers in `firebase.json` and `vite.config.ts`.
- Calls are synthesised phrase by phrase, so the first phrase plays while the rest is generated. Calls that would start more than 8 s late are dropped.
- The model is downloaded once from Hugging Face and the ONNX runtime from jsDelivr, then both come from the browser cache. Until the model is ready, and if it fails, the browser's own voices take over, preferring neural or online ones (Edge: Microsoft Natural, Chrome: Google, Safari: Premium/Enhanced).
- The landing page offers neural, browser or no voices (`voice=` in the game URL). Touch devices and data saver default to browser voices.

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
