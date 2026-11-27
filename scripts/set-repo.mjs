#!/usr/bin/env node
// Fills this repository's own GitHub owner and name into the make.fun badge URLs in README.md.
//
// make.fun's repo_readme check requires the three live badges
//   /badge/<slug>.svg
//   /badge/<slug>/<owner>/<repo>/rank.svg
//   /badge/<slug>/<owner>/<repo>/reward.svg
// with the repository's real owner and name in place of the template's {owner} and {repo} placeholders.
// The repository does not exist while the entry is built, so README.md keeps the placeholders until it does;
// run this once, after the repository is created and before the commit that is submitted:
//
//   node scripts/set-repo.mjs <owner> <repo>
//   node scripts/set-repo.mjs https://github.com/<owner>/<repo>
//
// It rewrites README.md in place and exits non-zero if any placeholder is left.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const readmePath = join(root, 'README.md');

const name = /^[A-Za-z0-9._-]{1,100}$/;
const slug = 'best-national-statistics-site-20261126-0539';

function parse(argv) {
  if (argv.length === 1 && /github\.com/i.test(argv[0])) {
    const parts = argv[0].replace(/\.git$/, '').split('/').filter(Boolean);
    const at = parts.findIndex((part) => /github\.com$/i.test(part));
    if (at !== -1 && parts.length >= at + 3) return [parts[at + 1], parts[at + 2]];
    return null;
  }
  if (argv.length === 2) return argv;
  return null;
}

const argv = process.argv.slice(2);

// --check: verify the committed README without changing it (run this before the commit that is submitted).
if (argv.length === 1 && argv[0] === '--check') {
  const now = readFileSync(readmePath, 'utf8');
  const left = now.match(/\{(owner|repo|slug|description|run|referral_code)\}/g);
  const badgeUrl = (kind) => new RegExp('/badge/best-national-statistics-site-20261126-0539/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/' + kind + '\\.svg').test(now);
  if (left) {
    console.error('README.md still holds template placeholders: ' + [...new Set(left)].join(', ') + ' (run: node scripts/set-repo.mjs <owner> <repo>)');
    process.exit(1);
  }
  if (!badgeUrl('rank') || !badgeUrl('reward')) {
    console.error('README.md is missing one of the two repository badge URLs');
    process.exit(1);
  }
  console.log('README.md: both repository badges present, no template placeholders');
  process.exit(0);
}

const pair = parse(argv);
if (!pair || !name.test(pair[0]) || !name.test(pair[1])) {
  console.error('usage: node scripts/set-repo.mjs <owner> <repo>   (or a github.com repository URL)');
  process.exit(2);
}
const [owner, repo] = pair;

const before = readFileSync(readmePath, 'utf8');
const after = before
  .replaceAll('{owner}/{repo}', `${owner}/${repo}`)
  .replaceAll('{owner}', owner)
  .replaceAll('{repo}', repo);

if (after === before) {
  console.log(`README.md already names ${owner}/${repo}`);
} else {
  writeFileSync(readmePath, after);
  console.log(`README.md: badges now point at ${owner}/${repo}`);
}

const left = after.match(/\{(owner|repo|slug|description|run|referral_code)\}/g);
if (left) {
  console.error(`README.md still holds template placeholders: ${[...new Set(left)].join(', ')}`);
  process.exit(1);
}
if (!after.includes(`/badge/${slug}/${owner}/${repo}/rank.svg`) || !after.includes(`/badge/${slug}/${owner}/${repo}/reward.svg`)) {
  console.error('README.md does not carry both repository badges after the rewrite');
  process.exit(1);
}
console.log('README.md: no template placeholders left, both repository badges present');
