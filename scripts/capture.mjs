#!/usr/bin/env node
/**
 * scripts/capture.mjs - takes the entry's screenshots from the site's own code.
 *
 * Node 22, standard library only. No npm install, no external screenshot
 * service, no image library: it serves app/ over loopback HTTP, drives the
 * Chrome already on the machine through the DevTools protocol, and re-encodes
 * every frame itself so the PNGs carry no timestamps, no text chunks and no
 * encoder variance.
 *
 *   node scripts/capture.mjs                  # capture the four frames into screenshots/
 *   node scripts/capture.mjs --repeat 2       # capture twice and prove byte-identical output
 *   node scripts/capture.mjs --self-test      # capture scripts/selftest/ instead of app/
 *   node scripts/capture.mjs --out out/shots  # write somewhere else
 *
 * Frames (see FRAMES below):
 *   01-cover.png    overview 1280x800   (cover: first by filename)
 *   02-rankings.png rankings 1280x800
 *   03-country.png  country detail 1280x800
 *   04-phone.png    overview 390x844    (the phone frame)
 *
 * Hard limits, asserted on the written files:
 *   3 or 4 files, each at most 262144 bytes (the gate's cap) and at most
 *   245760 bytes by default so the four together stay well under the 1.5 MiB
 *   dossier.json ceiling that base64-inflates them; 900 KiB in total; long side
 *   at most 1280 px; short side at least 360 px; exactly one at phone width
 *   (<= 480 px).
 */

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

let MAX_BYTES = 245760;
const GATE_MAX_BYTES = 262144;
let TOTAL_BUDGET = 921600;
const MAX_LONG = 1280;
const MIN_SHORT = 360;
const PHONE_MAX_WIDTH = 480;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FRAMES = [
  { file: '01-cover.png', frame: 'cover', route: '#/overview', width: 1280, height: 800, mobile: false },
  { file: '02-rankings.png', frame: 'rankings', route: '#/rankings?ind=population&sort=desc', width: 1280, height: 800, mobile: false },
  { file: '03-country.png', frame: 'country', route: '#/country/USA', width: 1280, height: 800, mobile: false },
  { file: '04-phone.png', frame: 'phone', route: '#/overview', width: 390, height: 844, mobile: true }
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8'
};


// Used only when app/capture.js is missing from the copy being captured.
const FALLBACK_CAPTURE_JS = [
  '(function(){',
  'if(window.__MF_CAPTURE__)return;',
  'var p=new URLSearchParams(location.search),frame=p.get("capture");if(!frame)return;',
  'var F=Date.UTC(2026,10,27,0,0,0),N=Date;',
  'function D(){if(!arguments.length)return new N(F);var a=[].slice.call(arguments);return new (Function.prototype.bind.apply(N,[null].concat(a)))();}',
  'D.now=function(){return F};D.parse=N.parse;D.UTC=N.UTC;D.prototype=N.prototype;window.Date=D;',
  'var s=0x9e3779b9;Math.random=function(){s^=s<<13;s>>>=0;s^=s>>>17;s^=s<<5;s>>>=0;return s/4294967296;};',
  'function boot(){var r=document.documentElement;if(!r||r.getAttribute("data-capture"))return;',
  'r.setAttribute("data-capture",frame);r.setAttribute("data-capture-viewport",window.innerWidth<=480?"phone":"desktop");',
  'window.__MF_CAPTURE__={frame:frame,viewport:window.innerWidth<=480?"phone":"desktop",fixedTime:F};',
  'var st=document.createElement("style");st.textContent="*,*::before,*::after{animation:none!important;transition:none!important}html{scroll-behavior:auto!important;caret-color:transparent!important}::-webkit-scrollbar{width:0!important;height:0!important}";',
  '(document.head||r).appendChild(st);',
  'function ready(){window.scrollTo(0,0);r.setAttribute("data-capture-ready","1");window.__MF_CAPTURE_READY__=true;}',
  'function settle(){var f=document.fonts&&document.fonts.ready?document.fonts.ready:Promise.resolve();',
  'Promise.all([f]).then(function(){requestAnimationFrame(function(){requestAnimationFrame(function(){setTimeout(ready,150)})})})}',
  'if(document.readyState==="complete")settle();else window.addEventListener("load",settle,{once:true});}',
  'if(document.documentElement)boot();else document.addEventListener("DOMContentLoaded",boot,{once:true});',
  '})();'
].join('\n');

const DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/* ------------------------------------------------------------------ args -- */

function parseArgs(argv) {
  const out = {
    app: 'app',
    out: 'screenshots',
    chrome: '',
    repeat: 1,
    selfTest: false,
    keepTemp: false,
    allowUnstable: false,
    json: false,
    quiet: false,
    stabilityTries: 8,
    readyTimeoutMs: 25000
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--app') out.app = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--chrome') out.chrome = argv[++i];
    else if (a === '--repeat') out.repeat = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--self-test') out.selfTest = true;
    else if (a === '--keep-temp') out.keepTemp = true;
    else if (a === '--allow-unstable') out.allowUnstable = true;
    else if (a === '--json') out.json = true;
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--stability-tries') out.stabilityTries = Math.max(2, Number(argv[++i]) || 8);
    else if (a === '--max-bytes') out.maxBytes = Math.max(1024, Number(argv[++i]) || 0);
    else if (a === '--max-total') out.maxTotal = Math.max(4096, Number(argv[++i]) || 0);
    else if (a === '--help' || a === '-h') {
      console.log('node scripts/capture.mjs [--app dir] [--out dir] [--repeat n] [--self-test] [--chrome path] [--max-bytes n] [--max-total n] [--json] [--quiet]');
      process.exit(0);
    } else {
      throw new Error('unknown argument: ' + a);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.maxBytes) MAX_BYTES = args.maxBytes;
if (args.maxTotal) TOTAL_BUDGET = args.maxTotal;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const say = (...m) => { if (!args.quiet) console.log(...m); };

/* --------------------------------------------------------- static server -- */

function startServer(rootDir) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const abs = path.resolve(rootDir, '.' + rel);
      if (!abs.startsWith(rootDir + path.sep) && abs !== rootDir) {
        res.writeHead(403).end('forbidden');
        return;
      }
      const info = await stat(abs).catch(() => null);
      if (!info || !info.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      const body = await readFile(abs);
      res.writeHead(200, {
        'content-type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
        'content-length': body.length,
        'cache-control': 'no-store'
      });
      res.end(body);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain' }).end('server error');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/* ------------------------------------------------------------- devtools -- */

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) for (const fn of list) { try { fn(msg.params); } catch {} }
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message + ' (' + JSON.stringify(msg.error.data || '') + ')'));
        else resolve(msg.result);
      }
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const { reject } of this.pending.values()) reject(new Error('devtools socket closed'));
      this.pending.clear();
    });
  }

  static async attach(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('could not open devtools socket ' + wsUrl)), { once: true });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error('devtools socket closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('devtools call timed out: ' + method));
        }
      }, 30000).unref?.();
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  close() { try { this.ws.close(); } catch {} }
}

const CHROME_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/opt/google/chrome/chrome',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
];

// The browser is found at a fixed, known path (or given with --chrome <path>),
// never by running a name looked up on PATH.
function chromeBinary(preferred) {
  const candidates = [preferred, ...CHROME_PATHS].filter(Boolean);
  for (const c of candidates) {
    if (c.includes('/') && existsSync(c)) return c;
  }
  throw new Error('no Chrome/Chromium at a known path; pass --chrome <path>');
}

async function launchChrome(binary, profileDir) {
  const flags = [
    '--headless=new',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-extensions',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-color-profile=srgb',
    '--force-device-scale-factor=1',
    '--font-render-hinting=none',
    '--disable-lcd-text',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=Translate,BackForwardCache,CalculateNativeWinOcclusion',
    '--window-size=1280,800',
    'about:blank'
  ];
  const child = spawn(binary, flags, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  child.on('exit', (code) => { child.exitCode_ = code; });

  const portFile = path.join(profileDir, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    if (existsSync(portFile)) {
      const text = await readFile(portFile, 'utf8').catch(() => '');
      const port = Number(text.split('\n')[0]);
      if (port > 0) {
        const res = await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' }).catch(() => null);
        if (res && res.ok) {
          const target = await res.json();
          return { child, target, port };
        }
      }
    }
    if (child.exitCode_ !== undefined) break;
    await sleep(100);
  }
  child.kill('SIGKILL');
  throw new Error('Chrome did not start:\n' + stderr.slice(-2000));
}

/* ------------------------------------------------------------ png codec -- */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KEEP_CHUNKS = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);

function readChunks(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('not a PNG');
  const chunks = [];
  let pos = 8;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    if (pos + 12 + len > buf.length) throw new Error('truncated PNG chunk ' + type);
    chunks.push({ type, data: buf.subarray(pos + 8, pos + 8 + len) });
    pos += 12 + len;
    if (type === 'IEND') break;
  }
  return chunks;
}

function readIhdr(buf) {
  const chunk = readChunks(buf).find((c) => c.type === 'IHDR');
  if (!chunk) throw new Error('PNG without IHDR');
  return {
    width: chunk.data.readUInt32BE(0),
    height: chunk.data.readUInt32BE(4),
    bitDepth: chunk.data[8],
    colorType: chunk.data[9],
    interlace: chunk.data[12]
  };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(stride * height);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[pos + x];
      const a = x >= bpp ? out[rowStart + x - bpp] : 0;
      const b = y > 0 ? out[prevStart + x] : 0;
      const c = (x >= bpp && y > 0) ? out[prevStart + x - bpp] : 0;
      let v;
      switch (filter) {
        case 0: v = value; break;
        case 1: v = value + a; break;
        case 2: v = value + b; break;
        case 3: v = value + ((a + b) >> 1); break;
        case 4: v = value + paeth(a, b, c); break;
        default: throw new Error('bad PNG filter ' + filter);
      }
      out[rowStart + x] = v & 0xff;
    }
    pos += stride;
  }
  return out;
}

function decodePng(buf) {
  const chunks = readChunks(buf);
  const ihdrChunk = chunks.find((c) => c.type === 'IHDR');
  if (!ihdrChunk) throw new Error('PNG without IHDR');
  const width = ihdrChunk.data.readUInt32BE(0);
  const height = ihdrChunk.data.readUInt32BE(4);
  const bitDepth = ihdrChunk.data[8];
  const colorType = ihdrChunk.data[9];
  const interlace = ihdrChunk.data[12];
  if (bitDepth !== 8) throw new Error('unsupported PNG bit depth ' + bitDepth);
  if (interlace !== 0) throw new Error('interlaced PNG is not supported');

  const plteChunk = chunks.find((c) => c.type === 'PLTE');
  const trnsChunk = chunks.find((c) => c.type === 'tRNS');
  const plte = plteChunk ? plteChunk.data : null;
  const trns = trnsChunk ? trnsChunk.data : null;
  const idat = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => Buffer.from(c.data)));
  const raw = zlib.inflateSync(idat);

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error('unsupported PNG color type ' + colorType);
  const pixels = unfilter(raw, width, height, channels);
  const rgba = Buffer.alloc(width * height * 4);

  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    let r, g, b, a = 255;
    if (colorType === 0) { r = g = b = pixels[p]; }
    else if (colorType === 2) { r = pixels[p]; g = pixels[p + 1]; b = pixels[p + 2]; }
    else if (colorType === 4) { r = g = b = pixels[p]; a = pixels[p + 1]; }
    else if (colorType === 6) { r = pixels[p]; g = pixels[p + 1]; b = pixels[p + 2]; a = pixels[p + 3]; }
    else {
      const idx = pixels[p];
      if (!plte) throw new Error('indexed PNG without PLTE');
      r = plte[idx * 3]; g = plte[idx * 3 + 1]; b = plte[idx * 3 + 2];
      if (trns && idx < trns.length) a = trns[idx];
    }
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a;
  }
  return { width, height, rgba };
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function filterRows(pixels, width, height, bpp, pickBest) {
  const stride = width * bpp;
  const out = Buffer.alloc((stride + 1) * height);
  const candidate = Buffer.alloc(stride);
  const best = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const prev = (y - 1) * stride;
    let bestFilter = 0;
    let bestCost = Infinity;
    for (let f = 0; f < (pickBest ? 5 : 1); f++) {
      let cost = 0;
      for (let x = 0; x < stride; x++) {
        const value = pixels[row + x];
        const a = x >= bpp ? pixels[row + x - bpp] : 0;
        const b = y > 0 ? pixels[prev + x] : 0;
        const c = (x >= bpp && y > 0) ? pixels[prev + x - bpp] : 0;
        let v;
        switch (f) {
          case 0: v = value; break;
          case 1: v = value - a; break;
          case 2: v = value - b; break;
          case 3: v = value - ((a + b) >> 1); break;
          default: v = value - paeth(a, b, c); break;
        }
        v &= 0xff;
        candidate[x] = v;
        cost += v < 128 ? v : 256 - v;
        if (cost > bestCost) break;
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestFilter = f;
        candidate.copy(best);
      }
    }
    out[y * (stride + 1)] = bestFilter;
    best.copy(out, y * (stride + 1) + 1);
  }
  return out;
}

function encodeTruecolor({ width, height, rgba }) {
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
  const bpp = opaque ? 3 : 4;
  const pixels = Buffer.alloc(width * height * bpp);
  for (let i = 0, o = 0; i < width * height; i++, o += bpp) {
    pixels[o] = rgba[i * 4];
    pixels[o + 1] = rgba[i * 4 + 1];
    pixels[o + 2] = rgba[i * 4 + 2];
    if (!opaque) pixels[o + 3] = rgba[i * 4 + 3];
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = opaque ? 2 : 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const body = zlib.deflateSync(filterRows(pixels, width, height, bpp, true), { level: 9, memLevel: 9 });
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', body), chunk('IEND', Buffer.alloc(0))]);
}

function encodeIndexed({ width, height, indices, palette }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 3; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const plte = Buffer.alloc(palette.length * 3);
  let hasAlpha = false;
  const trns = Buffer.alloc(palette.length);
  for (let i = 0; i < palette.length; i++) {
    plte[i * 3] = palette[i][0];
    plte[i * 3 + 1] = palette[i][1];
    plte[i * 3 + 2] = palette[i][2];
    trns[i] = palette[i][3];
    if (palette[i][3] !== 255) hasAlpha = true;
  }
  const body = zlib.deflateSync(filterRows(indices, width, height, 1, false), { level: 9, memLevel: 9 });
  const chunks = [chunk('IHDR', ihdr), chunk('PLTE', plte)];
  if (hasAlpha) chunks.push(chunk('tRNS', trns));
  chunks.push(chunk('IDAT', body), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat([PNG_SIG].concat(chunks));
}

function exactPalette({ width, height, rgba }) {
  const palette = [];
  const map = new Map();
  const indices = Buffer.alloc(width * height);
  for (let i = 0; i < width * height; i++) {
    const key = ((rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3]) >>> 0;
    let idx = map.get(key);
    if (idx === undefined) {
      if (palette.length >= 256) return null;
      idx = palette.length;
      map.set(key, idx);
      palette.push([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], rgba[i * 4 + 3]]);
    }
    indices[i] = idx;
  }
  return { indices, palette };
}

function cubePalette({ width, height, rgba }) {
  const LEVELS = [0, 51, 102, 153, 204, 255];
  const palette = [];
  const index = new Map();
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        index.set(r * 36 + g * 6 + b, palette.length);
        palette.push([LEVELS[r], LEVELS[g], LEVELS[b], 255]);
      }
    }
  }
  const indices = Buffer.alloc(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = Math.round(rgba[i * 4] / 51);
    const g = Math.round(rgba[i * 4 + 1] / 51);
    const b = Math.round(rgba[i * 4 + 2] / 51);
    indices[i] = index.get(r * 36 + g * 6 + b);
  }
  return { indices, palette };
}

function resizeArea({ width, height, rgba }, nw, nh) {
  const out = Buffer.alloc(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor((y * height) / nh);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / nh));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor((x * width) / nw);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / nw));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const p = (sy * width + sx) * 4;
          r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2]; a += rgba[p + 3]; n++;
        }
      }
      const o = (y * nw + x) * 4;
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n); out[o + 3] = Math.round(a / n);
    }
  }
  return { width: nw, height: nh, rgba: out };
}

function encodeLossless(image) {
  // Lossless first: the site's own palette when it fits, else straight RGB.
  // Quantizing is only a fallback, so a frame that already fits keeps every
  // antialiased edge exactly as Chrome painted it.
  const attempts = [];
  const exact = exactPalette(image);
  if (exact) attempts.push({ mode: 'indexed-exact', buf: encodeIndexed({ width: image.width, height: image.height, ...exact }) });
  attempts.push({ mode: 'truecolor', buf: encodeTruecolor(image) });
  attempts.sort((a, b) => a.buf.length - b.buf.length);
  return attempts[0];
}

function encodeQuantized(image) {
  const cube = cubePalette(image);
  return { mode: 'indexed-216', buf: encodeIndexed({ width: image.width, height: image.height, ...cube }) };
}

function encodeBest(image) {
  const lossless = encodeLossless(image);
  if (lossless.buf.length <= MAX_BYTES) return lossless;
  const quantized = encodeQuantized(image);
  if (quantized.buf.length <= MAX_BYTES) return quantized;
  return lossless.buf.length <= quantized.buf.length ? lossless : quantized;
}

function normalizeShot(raw, frame) {
  let image = decodePng(raw);

  const long = Math.max(image.width, image.height);
  if (long > MAX_LONG) {
    const scale = MAX_LONG / long;
    image = resizeArea(image, Math.round(image.width * scale), Math.round(image.height * scale));
  }
  if (Math.min(image.width, image.height) < MIN_SHORT) {
    throw new Error(frame + ': captured frame is ' + image.width + 'x' + image.height + ', short side under ' + MIN_SHORT);
  }

  let best = encodeBest(image);
  if (best.buf.length <= MAX_BYTES) return { ...best, width: image.width, height: image.height };

  for (;;) {
    const nw = Math.floor(image.width * 0.85);
    const nh = Math.floor(image.height * 0.85);
    if (Math.min(nw, nh) < MIN_SHORT) break;
    image = resizeArea(image, nw, nh);
    best = encodeBest(image);
    if (best.buf.length <= MAX_BYTES) return { ...best, width: image.width, height: image.height };
  }
  throw new Error(frame + ': could not bring the frame under ' + MAX_BYTES + ' bytes without breaking the size limits (smallest attempt ' + best.buf.length + ' bytes at ' + image.width + 'x' + image.height + ')');
}

/* -------------------------------------------------------------- capture -- */

const EXPECTED_ROUTE = { cover: 'overview', rankings: 'rankings', country: 'country', phone: 'overview' };

async function evaluate(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) throw new Error('page error: ' + (res.exceptionDetails.text || 'evaluate failed'));
  return res.result ? res.result.value : undefined;
}

async function waitForReady(cdp, label) {
  const started = Date.now();
  let last = null;
  let warned = false;
  while (Date.now() - started < args.readyTimeoutMs) {
    last = await evaluate(cdp, "(() => { var h = document.documentElement; return { rs: document.readyState, captureReady: h.getAttribute('data-capture-ready') === '1', appReady: window.__MF_CAPTURE_READY__ === true || window.__CAPTURE_READY__ === true, route: h.dataset ? (h.dataset.route || '') : '', nodes: document.body ? document.body.querySelectorAll('*').length : 0, href: location.href }; })()").catch(() => null);
    if (last && last.rs === 'complete' && last.nodes > 0) {
      if (last.captureReady || last.appReady) return last;
      if (!warned && Date.now() - started > 6000) {
        warned = true;
        console.warn('warn: ' + label + ' never set a readiness marker (capture.js / __CAPTURE_READY__); continuing on DOM stability');
      }
      if (warned) return last;
    }
    await sleep(100);
  }
  throw new Error(label + ' did not finish loading within ' + args.readyTimeoutMs + ' ms: ' + JSON.stringify(last));
}

function trackNetwork(cdp) {
  const state = { inflight: 0, quietSince: Date.now() };
  cdp.on('Network.requestWillBeSent', () => { state.inflight++; state.quietSince = 0; });
  const done = () => { state.inflight = Math.max(0, state.inflight - 1); if (state.inflight === 0) state.quietSince = Date.now(); };
  cdp.on('Network.loadingFinished', done);
  cdp.on('Network.loadingFailed', done);
  state.reset = () => { state.inflight = 0; state.quietSince = 0; };
  return state;
}

async function waitForQuiet(cdp, net, quietMs) {
  const started = Date.now();
  while (Date.now() - started < 8000) {
    if (net.inflight === 0) {
      if (!net.quietSince) net.quietSince = Date.now();
      if (Date.now() - net.quietSince >= quietMs) return true;
    }
    await sleep(60);
  }
  return false;
}

async function settle(cdp) {
  await evaluate(cdp, "new Promise((resolve) => { var done = () => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))); if (document.fonts && document.fonts.ready) { document.fonts.ready.then(done, done); } else { done(); } })").catch(() => {});
  await sleep(150);
}

async function screenshot(cdp) {
  const res = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  return Buffer.from(res.data, 'base64');
}

async function captureFrame(cdp, baseUrl, frame, net) {
  const expected = EXPECTED_ROUTE[frame.frame] || '';
  const url = baseUrl + '/index.html?capture=' + encodeURIComponent(frame.frame) + frame.route;

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: frame.width,
    height: frame.height,
    deviceScaleFactor: 1,
    mobile: !!frame.mobile,
    screenWidth: frame.width,
    screenHeight: frame.height
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: !!frame.mobile, maxTouchPoints: frame.mobile ? 5 : 1 });
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: frame.mobile ? PHONE_UA : DESKTOP_UA, platform: frame.mobile ? 'iPhone' : 'Linux x86_64' });
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Storage.clearDataForOrigin', { origin: baseUrl, storageTypes: 'all' }).catch(() => {});

  const probe = "(() => { var h = document.querySelector('h1'); var body = document.body ? document.body.innerText : ''; return { route: document.documentElement.dataset.route || '', heading: h ? h.textContent.replace(/\\s+/g, ' ').trim().slice(0, 90) : '', broken: /could not read its local data|failed to load|is not valid JSON/i.test(body), captureJs: typeof window.__MF_CAPTURE__ === 'object', overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()";

  let dom = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (net) net.reset();
    // A retry changes the query string, so Chrome performs a real document
    // load instead of a same-document hash change (which would never run a
    // newly added pre-document script).
    const target = attempt === 0 ? url : url.replace('?capture=', '?retry=' + attempt + '&capture=');
    await cdp.send('Page.navigate', { url: target });
    const state = await waitForReady(cdp, frame.file);
    if (net) await waitForQuiet(cdp, net, 400);
    if (expected && state.route && state.route !== expected) {
      console.warn('warn: ' + frame.file + ' expected route "' + expected + '" but the app reported "' + state.route + '" (check FRAMES routes against the app' + "'" + 's router)');
    }
    await settle(cdp);

    dom = await evaluate(cdp, probe).catch((err) => { throw new Error(frame.file + ': could not inspect the rendered page: ' + err.message); });
    if (process.env.CAPTURE_DEBUG) console.error('dom probe ' + frame.file + ': ' + JSON.stringify(dom));
    if (dom.captureJs) break;
    if (attempt === 0) {
      console.warn('warn: ' + frame.file + ': the page did not run capture.js; reloading with the built-in freeze harness');
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: FALLBACK_CAPTURE_JS });
    }
  }
  if (!dom.captureJs) throw new Error(frame.file + ': capture.js did not run on the page, so the frame is not frozen for a repeatable capture');
  if (dom.broken) throw new Error(frame.file + ': the page shows a data-loading error, not a real view');
  if (dom.overflow > 1) throw new Error(frame.file + ': the page scrolls sideways by ' + dom.overflow + ' px at ' + frame.width + ' px wide');

  let previous = null;
  let shot = null;
  for (let attempt = 0; attempt < args.stabilityTries; attempt++) {
    const candidate = await screenshot(cdp);
    if (previous && candidate.equals(previous)) { shot = candidate; break; }
    previous = candidate;
    await sleep(200);
  }
  if (!shot) {
    if (!args.allowUnstable) {
      throw new Error(frame.file + ' never produced two identical frames in a row; something on the page changes between paints (pass --allow-unstable to accept the last one)');
    }
    console.warn('warn: ' + frame.file + ' was not stable; using the last frame');
    shot = previous;
  }
  return { shot, dom };
}

/* ------------------------------------------------------------ assertions -- */

function imageStats(image) {
  // Cheap shape test: how many coarse colours, and how much of the frame is
  // not the single most common (background) colour. A blank or error frame
  // fails both. Samples every 4th pixel, which is plenty for a guard.
  const counts = new Map();
  let total = 0;
  for (let i = 0; i < image.width * image.height; i += 4) {
    const key = ((image.rgba[i * 4] >> 3) << 10) | ((image.rgba[i * 4 + 1] >> 3) << 5) | (image.rgba[i * 4 + 2] >> 3);
    counts.set(key, (counts.get(key) || 0) + 1);
    total++;
  }
  let bg = 0;
  for (const n of counts.values()) if (n > bg) bg = n;
  return { colors: counts.size, inkPct: total ? 100 * (1 - bg / total) : 0 };
}

async function assertOutputs(dir) {
  const names = (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.png')).sort();
  const results = [];
  const problems = [];

  if (names.length < 3 || names.length > 4) problems.push('expected 3 or 4 screenshots, found ' + names.length);
  if (names[0] !== '01-cover.png') problems.push('first screenshot by filename must be 01-cover.png, found ' + names[0]);

  for (const name of names) {
    const file = path.join(dir, name);
    const buf = await readFile(file);
    const info = await stat(file);
    let ihdr = null;
    let chunks = [];
    try { ihdr = readIhdr(buf); chunks = readChunks(buf).map((c) => c.type); } catch (err) { problems.push(name + ': ' + err.message); }

    if (buf.length > MAX_BYTES) problems.push(name + ': ' + buf.length + ' bytes, over the ' + MAX_BYTES + '-byte working budget (gate cap ' + GATE_MAX_BYTES + ')');
    if (ihdr) {
      if (Math.max(ihdr.width, ihdr.height) > MAX_LONG) problems.push(name + ': long side ' + Math.max(ihdr.width, ihdr.height) + ' over ' + MAX_LONG);
      if (Math.min(ihdr.width, ihdr.height) < MIN_SHORT) problems.push(name + ': short side ' + Math.min(ihdr.width, ihdr.height) + ' under ' + MIN_SHORT);
    }
    const extra = chunks.filter((c) => !KEEP_CHUNKS.has(c));
    if (extra.length) problems.push(name + ': unexpected metadata chunks ' + extra.join(','));

    let stats = { colors: 0, inkPct: 0 };
    try { stats = imageStats(decodePng(buf)); } catch (err) { problems.push(name + ': could not decode its own output: ' + err.message); }
    if (stats.colors < 16) problems.push(name + ': only ' + stats.colors + ' distinct colours, the frame looks blank');
    if (stats.inkPct < 1) problems.push(name + ': only ' + stats.inkPct.toFixed(2) + '% of pixels differ from the background, the frame looks empty');

    results.push({
      file: name,
      width: ihdr ? ihdr.width : 0,
      height: ihdr ? ihdr.height : 0,
      bytes: info.size,
      sha256: sha256(buf),
      phone: ihdr ? ihdr.width <= PHONE_MAX_WIDTH : false,
      colors: stats.colors,
      inkPct: stats.inkPct,
      chunks: chunks.join(' ')
    });
  }

  const phoneFrames = results.filter((r) => r.phone);
  if (phoneFrames.length !== 1) problems.push('expected exactly one phone-width frame (width <= ' + PHONE_MAX_WIDTH + '), found ' + phoneFrames.length);

  const total = results.reduce((sum, r) => sum + r.bytes, 0);
  if (total > TOTAL_BUDGET) problems.push('the set is ' + total + ' bytes; the four together must stay under ' + TOTAL_BUDGET + ' so dossier.json survives base64');

  return { results, problems };
}

/* ------------------------------------------------------------------ main -- */

async function buildAppDir() {
  const source = path.resolve(ROOT, args.app);
  const indexPath = path.join(source, 'index.html');
  const capturePath = path.join(source, 'capture.js');
  if (!existsSync(capturePath)) console.warn('warn: no capture.js in ' + source + '; the built-in freeze harness will be used');
  if (!args.selfTest) {
    if (!existsSync(indexPath)) throw new Error('no index.html in ' + source);
    const html = await readFile(indexPath, 'utf8');
    if (!/capture\.js/.test(html)) console.warn('warn: app/index.html does not load capture.js; the frames will fall back to DOM stability only');
    return source;
  }

  const dir = await mkdtemp(path.join(tmpdir(), 'mf-selftest-'));
  const selftest = path.resolve(ROOT, 'scripts/selftest');
  for (const name of await readdir(selftest)) {
    await copyFile(path.join(selftest, name), path.join(dir, name));
  }
  await mkdir(path.join(dir, 'assets'), { recursive: true }).catch(() => {});
  await copyFile(path.join(source, 'capture.js'), path.join(dir, 'capture.js'));
  return dir;
}

async function runOnce(appDir, outDir) {
  await mkdir(outDir, { recursive: true });
  const probe = await startServer(appDir);
  const baseUrl = 'http://127.0.0.1:' + probe.port;
  const binary = chromeBinary(args.chrome);
  const profileDir = await mkdtemp(path.join(tmpdir(), 'mf-chrome-'));
  const chrome = await launchChrome(binary, profileDir);
  let cdp = null;

  try {
    cdp = await CDP.attach(chrome.target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Runtime.enable');

    // The capture affordance belongs to the site (app/capture.js). Install it
    // before any document script runs, so the clock is frozen before the app
    // reads it, whether or not index.html also carries a <script> tag for it.
    let captureSource;
    try {
      captureSource = await readFile(path.join(appDir, 'capture.js'), 'utf8');
    } catch {
      console.warn('warn: app/capture.js is missing; using the built-in freeze harness for this run');
      captureSource = FALLBACK_CAPTURE_JS;
    }
    // Wrapped so an older capture.js that touches the DOM on its first line
    // still runs after the document exists, instead of throwing at load.
    const injected = '(function(){var src=function(){try{' + captureSource + '}catch(e){if(window.console)console.warn("capture.js failed",e);}};' +
      'if(document.documentElement){src();}else{document.addEventListener("DOMContentLoaded",src,{once:true});}})();';
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: injected });

    // One locale, one timezone, one colour scheme for every run, so a date
    // label or a theme media query cannot differ between machines.
    await cdp.send('Emulation.setLocaleOverride', { locale: 'en-US' }).catch(() => {});
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' }).catch(() => {});
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-color-scheme', value: 'light' },
        { name: 'prefers-reduced-motion', value: 'reduce' }
      ]
    }).catch(() => {});

    const net = trackNetwork(cdp);
    const written = [];
    for (const frame of FRAMES) {
      say('capturing ' + frame.file + ' (' + frame.route + ' at ' + frame.width + 'x' + frame.height + ')');
      const { shot: raw, dom } = await captureFrame(cdp, baseUrl, frame, net);
      if (dom.heading) say('  heading: "' + dom.heading + '"');
      const normalized = normalizeShot(raw, frame.file);
      const file = path.join(outDir, frame.file);
      await writeFile(file, normalized.buf);
      written.push({ file: frame.file, bytes: normalized.buf.length, width: normalized.width, height: normalized.height, mode: normalized.mode, route: dom.route, heading: dom.heading });
      say('  wrote ' + frame.file + ' ' + normalized.width + 'x' + normalized.height + ' ' + normalized.buf.length + ' bytes (' + normalized.mode + ')');
    }
    return written;
  } finally {
    if (cdp) cdp.close();
    chrome.child.kill('SIGKILL');
    await sleep(150);
    probe.server.close();
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const appDir = await buildAppDir();
  const outDir = path.resolve(ROOT, args.out);
  const digests = [];
  let lastWritten = [];

  for (let run = 1; run <= args.repeat; run++) {
    const target = run === 1 ? outDir : await mkdtemp(path.join(tmpdir(), 'mf-repeat-'));
    say('run ' + run + '/' + args.repeat + ' -> ' + (run === 1 ? path.relative(ROOT, outDir) : target));
    lastWritten = await runOnce(appDir, target);
    const names = (await readdir(target)).filter((n) => n.endsWith('.png')).sort();
    const hashes = {};
    for (const name of names) hashes[name] = sha256(await readFile(path.join(target, name)));
    digests.push({ run, dir: target, hashes });
    if (run > 1) {
      const first = digests[0].hashes;
      for (const name of names) {
        if (first[name] !== hashes[name]) {
          throw new Error('determinism check failed: ' + name + ' differs between run 1 and run ' + run + ' (' + first[name] + ' vs ' + hashes[name] + ')');
        }
      }
      say('run ' + run + ' is byte-identical to run 1');
    }
    if (run > 1 && !args.keepTemp) await rm(target, { recursive: true, force: true }).catch(() => {});
  }

  const { results, problems } = await assertOutputs(outDir);

  if (args.json) {
    console.log(JSON.stringify({ ok: problems.length === 0, repeat: args.repeat, files: results, problems }, null, 2));
  } else {
    console.log('');
    console.log('file             size              bytes    colours  ink%   phone  sha256');
    for (const r of results) {
      console.log(
        r.file.padEnd(16) +
        (r.width + 'x' + r.height).padEnd(18) +
        String(r.bytes).padEnd(9) +
        String(r.colors).padEnd(9) +
        r.inkPct.toFixed(1).padEnd(7) +
        (r.phone ? 'yes' : 'no').padEnd(7) +
        r.sha256.slice(0, 16)
      );
    }
  }

  if (problems.length) {
    console.error('\nFAILED:');
    for (const p of problems) console.error('  - ' + p);
    process.exitCode = 1;
    return;
  }
  const totalBytes = results.reduce((sum, r) => sum + r.bytes, 0);
  say('\ntotal ' + totalBytes + ' bytes across ' + results.length + ' files');
  say('all screenshots pass: <= ' + MAX_BYTES + ' bytes each, <= ' + TOTAL_BUDGET + ' together, long side <= ' + MAX_LONG + ', short side >= ' + MIN_SHORT + ', exactly one phone frame' + (args.repeat > 1 ? ', byte-identical across ' + args.repeat + ' runs' : ''));
}

main().catch((err) => {
  console.error('capture failed: ' + err.message);
  process.exitCode = 1;
});
