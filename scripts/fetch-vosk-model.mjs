// Downloads the small English Vosk model and repackages it the way vosk-browser loads it:
// a gzipped tar with the model files under model/. The result is served from our own host
// (alphacephei.com sends no CORS headers, and players' browsers should not contact it anyway).
// Skips the download when the archive already exists. Licence: Apache 2.0 (see THIRD_PARTY_NOTICES.md).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NAME = 'vosk-model-small-en-us-0.15';
const URL = `https://alphacephei.com/vosk/models/${NAME}.zip`;
const OUT_DIR = 'public/models';
const OUT = join(OUT_DIR, `${NAME}.tar.gz`);

if (existsSync(OUT)) {
  console.log(`vosk model: ${OUT} present`);
  process.exit(0);
}

const work = mkdtempSync(join(tmpdir(), 'vosk-'));
try {
  console.log(`vosk model: downloading ${URL}`);
  const res = await fetch(URL);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${URL}`);
  const zip = join(work, 'model.zip');
  writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  execFileSync('unzip', ['-q', zip, '-d', work]);
  renameSync(join(work, NAME), join(work, 'model'));
  mkdirSync(OUT_DIR, { recursive: true });
  // COPYFILE_DISABLE keeps macOS tar from adding ._ resource-fork files.
  execFileSync('tar', ['-czf', join(process.cwd(), OUT), '-C', work, 'model'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  console.log(`vosk model: wrote ${OUT}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
