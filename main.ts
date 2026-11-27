// Hands this repository's site in: app/ and screenshots/ are copied into the output directory and
// dossier.json is written there by buildDossier from vendor/makefun-frontend.ts, exactly as the kit's
// starter does. Node 22, standard library only.
//
// The copy is deterministic, so two runs over the same repository write the same bytes and the same
// metadata: directories are walked in code-unit order, every written file gets mode 644 and every
// directory 755, and every path created here is stamped with one fixed mtime (1980-01-01T00:00:00Z)
// after the copy, so no run clock or run id reaches the output. app/ and screenshots/ are rebuilt from
// nothing on each run, so a stale file can never survive into the output. dossier.json is the
// library's own canonical JSON, written verbatim (the gate rebuilds it and compares the bytes).
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   MAKEFUN_OUTPUT_DIR=out node main.ts

import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-frontend.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/** One timestamp for everything written here: no run clock, no run-dependent id reaches the output. */
const FIXED_TIME = new Date(315532800000); // 1980-01-01T00:00:00Z, an absolute instant, not a local one
const FILE_MODE = 0o644;
const DIR_MODE = 0o755;

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The paths this run created, so the fixed mode and time can be stamped on each one. */
const written: { path: string; dir: boolean }[] = [];

function makeDir(path: string): void {
  mkdirSync(path, { recursive: false, mode: DIR_MODE });
  written.push({ path, dir: true });
}

/**
 * Copies one directory tree, entries in code-unit order, following no link: app/ is plain files and
 * directories, so anything else is refused here rather than at the gate. Dotfiles at the top of
 * screenshots/ are skipped: buildDossier reads no hidden file, and a .DS_Store is not the entry's.
 */
function copyTree(from: string, to: string, top = true): void {
  const source = lstatSync(from);
  if (!source.isDirectory()) throw new Error(`${from}: not a directory`);
  makeDir(to);
  const names = readdirSync(from).sort(byCodeUnit);
  for (const name of names) {
    if (top && name.startsWith('.')) continue;
    const sourcePath = join(from, name);
    const targetPath = join(to, name);
    const stat = lstatSync(sourcePath);
    if (stat.isDirectory()) {
      copyTree(sourcePath, targetPath, false);
    } else if (stat.isFile()) {
      writeFileSync(targetPath, readFileSync(sourcePath), { mode: FILE_MODE });
      written.push({ path: targetPath, dir: false });
    } else {
      throw new Error(`${sourcePath}: not a plain file or directory`);
    }
  }
}

const appDir = join(here, 'app');
if (!existsSync(join(appDir, 'index.html'))) throw new Error(`${appDir}/index.html: no such file`);

mkdirSync(out, { recursive: true });
for (const name of ['app', 'screenshots']) rmSync(join(out, name), { recursive: true, force: true });
rmSync(join(out, 'dossier.json'), { force: true });

copyTree(appDir, join(out, 'app'));
copyTree(join(here, 'screenshots'), join(out, 'screenshots'));

const dossier = buildDossier(out, {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  app_max_files: 993,
  app_max_bytes: 16777216,
});

// The gate also refuses a dossier over 1.5 MiB (dossier_matches). buildDossier's own limit is 4 MiB, so
// this is the one cap it does not apply: say so here, where the cause (screenshots, mostly) can be fixed.
if (dossier.length > 1572864) {
  throw new Error(
    `dossier.json is ${dossier.length} bytes, over the gate's 1572864: screenshots/ is ${readdirSync(join(out, 'screenshots')).length} files whose bytes count about 4/3 in base64. Shrink them (keep their total under about 1 MiB) and run again.`,
  );
}
writeFileSync(join(out, 'dossier.json'), dossier, { mode: FILE_MODE });
written.push({ path: join(out, 'dossier.json'), dir: false });

// Children are written last and would bump a directory's mtime, so the fixed stamp goes on afterwards:
// the mode this run asks for, whatever the umask or the parent's set-group bit did, and one fixed time.
for (const entry of written.slice().reverse()) {
  chmodSync(entry.path, entry.dir ? DIR_MODE : FILE_MODE);
  utimesSync(entry.path, FIXED_TIME, FIXED_TIME);
}

// The output root may belong to the platform rather than this run, so its stamp is best effort.
try {
  chmodSync(out, DIR_MODE);
  utimesSync(out, FIXED_TIME, FIXED_TIME);
} catch {
  /* the root's own metadata is not part of what the entry hands in */
}
