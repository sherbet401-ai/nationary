// Checks that the site RENDERS the dataset, not just that the dataset is valid:
// every sampled cell shows the stored figure and year, a null cell shows an em
// dash, and a ranking's order matches the file. Serves app/ and drives headless
// Chrome over CDP. Node 22, standard library only.
//
//   node test/data-render.mjs
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const CHROME_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/opt/google/chrome/chrome',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
];
function chromePath() {
  for (const p of CHROME_PATHS) if (existsSync(p)) return p;
  throw new Error('no Chrome/Chromium at a known path');
}

import { setTimeout as delay } from 'node:timers/promises';

const PORT = Number(process.env.PORT || 8571);
const DBG = Number(process.env.DBG || 9571);
const BASE = 'http://127.0.0.1:' + PORT + '/';
const SAMPLE = ['JPN', 'NGA', 'USA', 'ABW', 'TUV', 'PSE', 'IND', 'DEU', 'BRA', 'ZAF', 'SGP', 'NOR'];

const data = JSON.parse(readFileSync('app/data/countries.json', 'utf8'));
const inds = JSON.parse(readFileSync('app/data/indicators.json', 'utf8'));
const byIso = new Map(data.countries.map((c) => [c.iso3, c]));
const labelToKey = new Map(Object.entries(inds).map(([k, v]) => [v.label, k]));

const server = spawn(process.execPath, ['test/serve.mjs', 'app', String(PORT)], { stdio: 'ignore' });
const chrome = spawn(chromePath(), [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--remote-debugging-port=' + DBG,
  '--user-data-dir=/tmp/data-render-' + process.pid,
  'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });
let chromeErr = '';
chrome.stderr.on('data', (d) => { chromeErr += d.toString(); });

async function waitJson(url, tries = 160) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (e) { /* not up */ }
    await delay(150);
  }
  throw new Error('timed out waiting for ' + url + ' :: ' + chromeErr.slice(0, 400));
}

const list = await waitJson('http://127.0.0.1:' + DBG + '/json/list');
const page = list.find((t) => t.type === 'page');
let seq = 0;
const pending = new Map();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
  }
};
const send = (method, params) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params: params || {} }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE });
for (let i = 0; i < 100; i++) {
  if (await evaluate('!!(window.NA && window.NA.app && (window.NA.app.state.loaded || window.NA.app.state.error))')) break;
  await delay(150);
}
await delay(600);

const numberOf = (s) => Number(String(s).replace(/[^0-9.\-]/g, ''));
const problems = [];
let compared = 0;
let nulls = 0;

for (const iso of SAMPLE) {
  if (!byIso.has(iso)) continue;
  await evaluate('location.hash = "#/country/' + iso + '"');
  await delay(650);
  const rows = await evaluate(`(() => [...document.querySelectorAll('#view .tablewrap tbody tr')]
    .filter(tr => tr.children.length === 5)
    .map(tr => ({
      label: tr.children[0].textContent.trim(),
      shown: tr.children[1].textContent.trim(),
      exact: tr.children[1].getAttribute('title'),
      year: tr.children[2].textContent.trim(),
      source: tr.children[4].getAttribute('title')
    })))()`);
  const c = byIso.get(iso);
  const seen = new Set();
  for (const r of rows) {
    const label = r.label.replace(/people.*|current US\$.*|km².*|years.*|%.*|births.*|t CO₂e.*|per person.*/, '').trim();
    const key = labelToKey.get(label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const cell = c.indicators[key];
    if (cell.value === null) {
      nulls++;
      if (r.shown !== '—') problems.push(iso + ' ' + key + ': null rendered as "' + r.shown + '"');
      continue;
    }
    compared++;
    const shown = numberOf(r.exact);
    if (!Number.isFinite(shown) || Math.abs(shown - Math.round(cell.value)) > 1) {
      problems.push(iso + ' ' + key + ': rendered "' + r.exact + '" vs data ' + cell.value);
    }
    if (r.year !== String(cell.year)) problems.push(iso + ' ' + key + ': year cell ' + r.year + ' vs data ' + cell.year);
    if (!r.source) problems.push(iso + ' ' + key + ': source cell has no source name');
  }
}

await evaluate('location.hash = "#/rankings?ind=population&sort=desc"');
await delay(800);
const top = await evaluate("[...document.querySelectorAll('tbody tr')].slice(0,6).map(tr => tr.children[1].textContent.trim())");
const expected = data.countries
  .filter((c) => c.indicators.population.value != null)
  .sort((a, b) => b.indicators.population.value - a.indicators.population.value)
  .slice(0, 6)
  .map((c) => c.name);
if (JSON.stringify(top) !== JSON.stringify(expected)) {
  problems.push('rankings order ' + JSON.stringify(top) + ' vs file ' + JSON.stringify(expected));
}

chrome.kill('SIGKILL');
server.kill('SIGKILL');

console.log('data rendering');
console.log('  economies in file ...... ' + data.countries.length);
console.log('  cells compared ......... ' + compared);
console.log('  null cells shown as — .. ' + nulls);
console.log('  ranking order .......... ' + (problems.some((p) => p.startsWith('rankings')) ? 'MISMATCH' : 'matches the file'));
console.log('  problems ............... ' + problems.length);
for (const p of problems.slice(0, 12)) console.log('  FAIL ' + p);
console.log(problems.length ? 'RESULT: FAIL' : 'RESULT: PASS — the page shows the stored figure and year for every sampled cell');
process.exit(problems.length ? 1 : 0);
