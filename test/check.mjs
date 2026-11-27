import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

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


const PORT = Number(process.env.PORT || 8123);
const DBG = Number(process.env.DBG || 9333);
const BASE = 'http://127.0.0.1:' + PORT + '/';
const OUT = resolve('test/out');
const PROFILE = process.env.PROFILE || resolve('test/out/chrome-profile');

const server = spawn(process.execPath, ['test/serve.mjs', 'app', String(PORT)], { stdio: 'ignore' });
const chrome = spawn(chromePath(), [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--hide-scrollbars', '--force-device-scale-factor=1',
  '--remote-debugging-port=' + DBG,
  '--user-data-dir=' + PROFILE,
  'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });

let chromeErr = '';
chrome.stderr.on('data', (d) => { chromeErr += d.toString(); });

async function waitHttp(url, tries = 140) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch (e) { /* not up yet */ }
    await delay(150);
  }
  throw new Error('timed out waiting for ' + url + ' :: ' + chromeErr);
}

let seq = 0;
const pending = new Map();
let ws;
const consoleErrors = [];

function send(method, params) {
  return new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}

async function connect() {
  const list = await waitHttp('http://127.0.0.1:' + DBG + '/json/list');
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.rej(new Error('cdp: ' + JSON.stringify(msg.error)));
      else p.res(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const t = msg.params.exceptionDetails;
      consoleErrors.push('exception: ' + (t.exception && t.exception.description ? t.exception.description.split('\n')[0] : t.text));
    } else if (msg.method === 'Log.entryAdded') {
      const e = msg.params.entry;
      if (e.level === 'error') consoleErrors.push('log: ' + e.text + (e.url ? ' @ ' + e.url : ''));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push('console: ' + msg.params.args.map((a) => a.value || a.description || '').join(' '));
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
}

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('eval failed: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  return r.result.value;
}

async function settle(timeout) {
  const t0 = Date.now();
  const limit = timeout || 9000;
  while (Date.now() - t0 < limit) {
    const ready = await evaluate('document.readyState === "complete" && !!(window.NA && window.NA.app && (window.NA.app.state.loaded || window.NA.app.state.error))').catch(() => false);
    if (ready) { await delay(400); return; }
    await delay(120);
  }
  throw new Error('page did not settle');
}

async function goto(hash) {
  const expected = (hash.replace(/^#\/?/, '').split(/[?/]/)[0]) || 'overview';
  await evaluate('location.hash = ' + JSON.stringify(hash));
  // Wait until the router has rendered THIS route into #view. Without this the
  // checks below can run against the previous route (or an empty #view) and
  // report false failures on a site that is fine.
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    const ok = await evaluate(
      '(() => { const v = document.getElementById("view"); return document.documentElement.dataset.route === ' +
      JSON.stringify(expected) + ' && !!v && v.children.length > 0; })()'
    ).catch(() => false);
    if (ok) { await delay(250); return; }
    await delay(100);
  }
  await settle();
}

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(OUT + '/' + name + '.png', Buffer.from(r.data, 'base64'));
}

function check(label, ok, detail) {
  return { label, ok: !!ok, detail: detail === undefined ? '' : String(detail) };
}

const COMMON = [
  { label: 'no horizontal page scroll', js: '() => ({ ok: document.documentElement.scrollWidth <= window.innerWidth + 1, detail: document.documentElement.scrollWidth + " vs " + window.innerWidth })' },
  { label: 'route name applied', js: '() => ({ ok: !!document.documentElement.dataset.route, detail: document.documentElement.dataset.route })' },
  { label: 'every chart host has an svg or an empty note', js: '() => ({ ok: [...document.querySelectorAll(".chart")].every(h => h.querySelector("svg, .chart-empty")), detail: [...document.querySelectorAll(".chart")].length + " chart hosts" })' }
];

const report = { scenarios: [] };

async function scenario(cfg) {
  await send('Emulation.setDeviceMetricsOverride', {
    width: cfg.width, height: cfg.height, deviceScaleFactor: 1, mobile: !!cfg.mobile
  });
  await send('Page.navigate', { url: BASE });
  await delay(900);
  await settle();
  await goto(cfg.hash);
  const errsBefore = consoleErrors.length;
  const results = [];
  for (const c of cfg.checks) {
    try {
      const r = await evaluate('(' + c.js + ')()');
      results.push(check(c.label, r && r.ok, r && r.detail));
    } catch (err) {
      results.push(check(c.label, false, 'threw: ' + err.message));
    }
  }
  await delay(250);
  if (cfg.shot) await shot(cfg.shot);
  report.scenarios.push({
    name: cfg.name,
    viewport: cfg.width + 'x' + cfg.height,
    checks: results,
    newConsoleErrors: consoleErrors.slice(errsBefore)
  });
}

async function run() {
  await mkdir(OUT, { recursive: true });
  await connect();

  await scenario({ name: 'desktop-overview', width: 1440, height: 900, hash: '#/', shot: 'desktop-overview', checks: COMMON.concat([
    { label: 'h1 states the promise', js: '() => { const h = document.querySelector("h1"); return { ok: !!h && /name their source/i.test(h.textContent), detail: h ? h.textContent.trim() : "none" }; }' },
    { label: 'stat strip shows the place count', js: '() => { const v = document.querySelectorAll(".statstrip__value")[0]; const n = v && v.firstChild ? parseInt(v.firstChild.nodeValue, 10) : NaN; return { ok: n > 100, detail: n + " places" }; }' },
    { label: 'extreme cards are populated', js: '() => { const rows = document.querySelectorAll(".leader__row"); return { ok: rows.length >= 12, detail: rows.length + " rows" }; }' },
    { label: 'A-Z index links every place', js: '() => { const n = document.querySelectorAll(".atoz__links a").length; return { ok: n > 150, detail: n + " links" }; }' },
    { label: 'footer stamp is filled', js: '() => { const t = document.getElementById("data-stamp").textContent; return { ok: /places/.test(t) && !/Loading/.test(t), detail: t.slice(0, 90) }; }' }
  ]) });

  await scenario({ name: 'desktop-rankings', width: 1440, height: 900, hash: '#/rankings?ind=gdpPerCapita&region=Europe&sort=desc', shot: 'desktop-rankings', checks: COMMON.concat([
    { label: 'page holds 25 rows', js: '() => { const n = document.querySelectorAll("tbody tr").length; return { ok: n === 25, detail: n + " rows" }; }' },
    { label: 'each row carries its year and source', js: '() => { const rows = [...document.querySelectorAll("tbody tr")]; const bad = rows.filter(r => !/\\d{4}/.test(r.children[4].textContent) || !r.children[5].textContent.trim()); return { ok: bad.length === 0, detail: bad.length + " rows missing year/source" }; }' },
    { label: 'bar widths reflect the values', js: '() => { const w = [...document.querySelectorAll(".barcell__fill")].map(e => e.style.width); return { ok: new Set(w).size > 5, detail: new Set(w).size + " distinct widths" }; }' },
    { label: 'next page advances, then clamps at the last', js: 'async () => { const first = document.querySelector("tbody tr").textContent; const next = [...document.querySelectorAll(".pager__buttons button")].find(b => b.textContent === "Next"); next.click(); await new Promise(r => setTimeout(r, 450)); const pageText = document.querySelector(".pager__page").textContent; const second = document.querySelector("tbody tr").textContent; const last = [...document.querySelectorAll(".pager__buttons button")].find(b => /Last/.test(b.getAttribute("aria-label") || "")); last.click(); await new Promise(r => setTimeout(r, 450)); const lastText = document.querySelector(".pager__page").textContent; return { ok: first !== second && /Page 2 of/.test(pageText) && pageText !== lastText, detail: pageText + " -> " + lastText }; }' },
    { label: 'region filter narrows to that region', js: 'async () => { const sel = document.getElementById("rk-region"); const opts = [...sel.options].map(o => o.value).filter(v => v && v !== "all"); sel.value = opts[0]; sel.dispatchEvent(new Event("change")); await new Promise(r => setTimeout(r, 450)); const cap = document.querySelector("caption").textContent; return { ok: opts.length > 3 && cap.indexOf("in " + opts[0]) > -1, detail: opts[0] + " :: " + cap.slice(0, 110) }; }' },
    { label: 'switching indicator rewrites the route', js: 'async () => { const sel = document.getElementById("rk-ind"); sel.value = "population"; sel.dispatchEvent(new Event("change")); await new Promise(r => setTimeout(r, 350)); return { ok: location.hash.indexOf("ind=population") > -1, detail: location.hash }; }' }
  ]) });

  await scenario({ name: 'desktop-compare', width: 1440, height: 900, hash: '#/compare?c=USA,CHN,IND&ind=gdp', shot: 'desktop-compare', checks: COMMON.concat([
    { label: 'bar chart is drawn', js: '() => ({ ok: !!document.querySelector("#view .chart svg"), detail: document.querySelectorAll("#view .chart svg").length + " svgs" })' },
    { label: 'three country chips', js: '() => ({ ok: document.querySelectorAll(".chip").length === 3, detail: document.querySelectorAll(".chip").length + " chips" })' },
    { label: 'matrix covers every indicator', js: '() => { const rows = document.querySelectorAll(".tablewrap--scroll tbody tr").length; const inds = window.NA.app.state.indicators.length; return { ok: rows === inds, detail: rows + "/" + inds }; }' },
    { label: 'matrix cells carry a year line', js: '() => { const cells = [...document.querySelectorAll(".tablewrap--scroll tbody td.n")]; return { ok: cells.length > 0 && cells.every(c => c.querySelector(".unit-hint")), detail: cells.length + " cells" }; }' },
    { label: 'no series is stated honestly', js: '() => { const t = document.querySelector("#view").textContent; return { ok: /no honest trend line/.test(t) || /over time/.test(t), detail: /no honest trend line/.test(t) ? "empty note" : "series drawn" }; }' }
  ]) });

  await scenario({ name: 'desktop-country', width: 1440, height: 900, hash: '#/country/JPN', shot: 'desktop-country', checks: COMMON.concat([
    { label: 'fact cards name source, year and rank', js: '() => { const facts = [...document.querySelectorAll(".fact")]; const bad = facts.filter(f => !/\\d{4}/.test(f.querySelector(".fact__src").textContent) || !/rank \\d+/.test(f.querySelector(".fact__src").textContent)); return { ok: facts.length >= 4 && bad.length === 0, detail: facts.length + " facts, " + bad.length + " without source/year/rank" }; }' },
    { label: 'peer comparison chart is drawn', js: '() => ({ ok: !!document.querySelector("#cty-peers svg"), detail: "chart" })' },
    { label: 'stat table lists every indicator', js: '() => { const rows = document.querySelectorAll("#view section .tablewrap tbody tr").length; return { ok: rows >= window.NA.app.state.indicators.length, detail: rows + " rows" }; }' },
    { label: 'country switcher navigates', js: '() => { const s = document.getElementById("cty-switch"); s.value = "NOR"; s.dispatchEvent(new Event("change")); return { ok: location.hash === "#/country/NOR", detail: location.hash }; }' }
  ]) });

  await scenario({ name: 'desktop-method', width: 1440, height: 900, hash: '#/method', shot: 'desktop-method', checks: COMMON.concat([
    { label: 'sources carry retrieval dates', js: '() => { const cards = [...document.querySelectorAll(".sourcecard")]; return { ok: cards.length > 0 && cards.every(c => /Retrieved \\d{4}-\\d{2}-\\d{2}/.test(c.textContent)), detail: cards.length + " sources" }; }' },
    { label: 'indicator table lists every unit and direction', js: '() => { const rows = document.querySelectorAll(".tablewrap tbody tr").length; return { ok: rows >= window.NA.app.state.indicators.length, detail: rows + " rows" }; }' },
    { label: 'edition stamp is filled', js: '() => { const d = document.querySelector(".edition"); return { ok: !!d && /\\d{4}/.test(d.textContent), detail: d ? d.textContent.slice(0, 80) : "none" }; }' }
  ]) });

  await scenario({ name: 'phone-overview', width: 390, height: 844, mobile: true, hash: '#/', shot: 'phone-overview', checks: COMMON });
  await scenario({ name: 'phone-rankings', width: 390, height: 844, mobile: true, hash: '#/rankings?ind=population', shot: 'phone-rankings', checks: COMMON.concat([
    { label: 'year and source columns collapse', js: '() => { const y = document.querySelector(".col-year"); return { ok: getComputedStyle(y).display === "none", detail: getComputedStyle(y).display }; }' },
    { label: 'value column fits inside the viewport', js: '() => { const v = document.querySelector(".valuecell"); if (!v) return { ok: false, detail: "no value cell" }; const r = v.getBoundingClientRect(); return { ok: r.width > 30 && r.right <= window.innerWidth + 1, detail: Math.round(r.right) + "px right edge" }; }' },
    { label: 'table is not clipped by its wrapper', js: '() => { const w = document.querySelector(".tablewrap"); const t = document.querySelector("table.data"); return { ok: t.scrollWidth <= w.clientWidth + 1, detail: t.scrollWidth + " in " + w.clientWidth }; }' }
  ]) });
  await scenario({ name: 'phone-country', width: 390, height: 844, mobile: true, hash: '#/country/NGA', shot: 'phone-country', checks: COMMON });
  await scenario({ name: 'phone-compare', width: 360, height: 780, mobile: true, hash: '#/compare?c=BRA,IND&ind=population', shot: 'phone-compare', checks: COMMON.concat([
    { label: 'matrix scrolls inside its own box', js: '() => { const w = document.querySelector(".tablewrap--scroll"); return { ok: !!w, detail: w ? w.scrollWidth + " in " + w.clientWidth : "none" }; }' }
  ]) });

  // Search interaction on desktop.
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: BASE });
  await delay(900);
  await settle();
  const typed = await evaluate('(() => { const q = document.getElementById("q"); q.focus(); q.value = "norw"; q.dispatchEvent(new Event("input")); const hits = [...document.querySelectorAll(".search-hit")]; const names = hits.map(h => h.querySelector(".search-hit__name").textContent); const open = !document.getElementById("search-results").hidden; return { open, count: hits.length, names, selected: document.activeElement === q }; })()');
  const clicked = await evaluate('(() => { const h = document.querySelector(".search-hit"); if (h) h.click(); const hidden = document.getElementById("search-results").hidden; return { hash: location.hash, hidden }; })()');
  await evaluate('document.getElementById("q").value = "zzzz"; document.getElementById("q").dispatchEvent(new Event("input"));');
  const emptyMsg = await evaluate('(document.querySelector(".search__empty") || {}).textContent || ""');
  report.search = [
    check('search opens a listbox of matches', typed.open && typed.count > 0, typed.names.join(', ')),
    check('first match opens the country page', clicked.hash === '#/country/NOR', clicked.hash),
    check('results close after navigation', clicked.hidden, ''),
    check('no-match state explains itself', /No country matches/.test(emptyMsg), emptyMsg.slice(0, 80))
  ];
  await shot('desktop-search');


  // Capture-frame smoke test: w4's capture.js drives frames by query param + hash.
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: BASE + '?capture=rankings#/rankings?ind=population' });
  await delay(1800);
  const cap = await evaluate('({ ready: document.documentElement.getAttribute("data-capture-ready"), frame: document.documentElement.getAttribute("data-capture"), rows: document.querySelectorAll("tbody tr").length, svg: document.querySelectorAll("svg").length, route: document.documentElement.dataset.route })');
  report.captureFrame = [
    check('capture frame marks itself ready', cap.ready === '1', String(cap.ready)),
    check('capture frame carries its frame name', cap.frame === 'rankings', String(cap.frame)),
    check('capture frame has the ranked rows drawn', cap.rows === 25, cap.rows + ' rows'),
    check('capture frame route rendered', cap.route === 'rankings', String(cap.route))
  ];

  report.consoleErrors = consoleErrors;
  return report;
}

let result;
try {
  result = await run();
} catch (err) {
  result = { fatal: err.message, consoleErrors: consoleErrors };
} finally {
  try { if (ws) ws.close(); } catch (e) { /* ignore */ }
  chrome.kill('SIGKILL');
  server.kill('SIGKILL');
}
console.log(JSON.stringify(result, null, 2));
