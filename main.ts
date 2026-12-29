// NEON HOUSE entry point (Node 22, standard library only).
//
// The game itself is the static site in game/ — index.html, styles.css and
// main.js, no build step, no network. Running this file stages that folder
// plus screenshots/ into the output directory and writes dossier.json next
// to them using the vendored make.fun library, which is what the judge
// reads. Locally:  MAKEFUN_OUTPUT_DIR=out node main.ts
// To play it instead:  node serve.ts   then open http://localhost:8080

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Caps mirror the scorer's limits: at most 4 screenshots of 256 KiB each,
// a bounded game/ tree, and a ceiling on the dossier text itself.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) {
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });
}

try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  console.log('NEON HOUSE staged in ' + out + ' with dossier.json');
} catch (err) {
  if (!(err instanceof DossierError)) throw err;
  console.error('No dossier written — the entry breaks a cap: ' + err.message);
  console.error('Check screenshots/ (max 4 images, 256 KiB each) and the size of game/.');
  process.exitCode = 1;
}
