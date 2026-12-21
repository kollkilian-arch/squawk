# Third-party notices

## openscope (waypoint coordinates)

Coded coordinates for the EDDM DM4xx RNAV waypoints in `src/data/eddm/airport.json` were taken from
[openscope](https://github.com/openscope/openscope) (`assets/airports/eddm.json`) and verified against AIP Germany.

The MIT License (MIT)

Copyright (c) 2014 Jon Ross

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## AIP Germany

Aeronautical data (runways, procedures, frequencies) was digitised from AIP Germany published by DFS Deutsche
Flugsicherung GmbH (BasicIFR, effective 26 NOV 2026). Simplified for a game; not for navigation.

DMN and DMS antenna positions and elevations came from the [DFS AIXM navaid snapshot](https://aip.dfs.de/datasets/),
effective 26 NOV 2026. DFS Deutsche Flugsicherung GmbH is credited as the rights holder under
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/).
The simulator projects coordinates onto its local map and computes DME slant range.

## OpenStreetMap (Munich airport surface)

The database in [surface.json](src/data/eddm/surface.json) contains information from
[OpenStreetMap](https://www.openstreetmap.org/copyright) © OpenStreetMap contributors,
available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
The adapted database is provided under the same license. The [importer](scripts/import-eddm-surface.mjs)
extracts airport features, indexes shared geographic coordinates and orients parking lines.
The data is a community mapping snapshot, for simulation only. The Terminal 1 north wing (stands and taxi lines,
[surface-overlay.json](src/data/eddm/surface-overlay.json)) was added from AIP Germany AD 2 EDDM 2-9 (DFS), see above.

## OpenStreetMap (Nuremberg airport surface)

[src/data/eddn/surface.json](src/data/eddn/surface.json) contains information from
[OpenStreetMap](https://www.openstreetmap.org/copyright) © OpenStreetMap contributors, available under the
[Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/), and is provided under the same license.
It was extracted by [import-eddn-surface.mjs](scripts/import-eddn-surface.mjs). Community mapping snapshot, for simulation only.

## Vosk (local speech recognition)

Local speech recognition uses [vosk-browser](https://github.com/ccoreilly/vosk-browser) and the
[vosk-model-small-en-us-0.15](https://alphacephei.com/vosk/models) model by Alpha Cephei, both under the
[Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). The [fetch script](scripts/fetch-vosk-model.mjs)
repackages the unmodified model files into the archive layout vosk-browser loads; they are served from this site.
