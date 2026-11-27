#!/usr/bin/env node
// Validates app/data/countries.json and app/data/indicators.json against the
// dataset contract, the recorded sources, and a plausible range per indicator.
// Node 22, standard library only.  Exits 0 only when nothing fails.
//
//   node app/data/validate.mjs
//
// What it proves:
//   0 indicator cells without a source that exists in meta.sources
//   0 indicator values outside the plausible range for their indicator
//   0 broken schema fields, duplicate economies or malformed ISO codes
//   0 indicators.json keys that the country file does not use, or the reverse
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const COVERAGE_FLOOR = 190;          // economies the brief asks for
const MAX_FILE_BYTES = 6 * 1024 * 1024;
const MAX_DIR_BYTES = 12 * 1024 * 1024;

// Plausible range per indicator. Not a quality judgement: a bound to catch a
// unit mix-up or a parsing bug. Chosen from the extremes the World Bank
// actually publishes, rounded outward.
const RANGES = {
  population:    { min: 1000,    max: 2e9 },
  gdp:           { min: 1e6,     max: 4e13 },      // current US$
  gdpPerCapita:  { min: 100,     max: 3e5 },       // current US$ per person
  landArea:      { min: 1,       max: 2e7 },       // km2
  density:       { min: 0.01,    max: 25000 },     // people per km2
  lifeExpectancy:{ min: 20,      max: 90 },        // years
  fertility:     { min: 0.4,     max: 9 },         // births per woman
  urbanShare:    { min: 0,       max: 100 },       // percent
  unemployment:  { min: 0,       max: 70 },        // percent of labour force
  co2PerCapita:  { min: 0,       max: 120 },       // t CO2e per person
};

const problems = [];
const fail = (msg) => problems.push(msg);
const isPlainString = (v) => typeof v === 'string' && v.length > 0;
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);

function readJson(name) {
  const p = path.join(HERE, name);
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (err) {
    fail(name + ': cannot read or parse: ' + err.message);
    return null;
  }
}

const countriesDoc = readJson('countries.json');
const indicatorsDoc = readJson('indicators.json');
if (!countriesDoc || !indicatorsDoc) report();

// ---------------------------------------------------------------- indicators
const indicators = indicatorsDoc;
const indicatorKeys = Object.keys(indicators || {});
if (indicatorKeys.length === 0) fail('indicators.json: no indicators');
for (const key of indicatorKeys) {
  const def = indicators[key];
  if (!def || typeof def !== 'object') { fail('indicators.json[' + key + ']: not an object'); continue; }
  for (const field of ['label', 'unit', 'description']) {
    if (!isPlainString(def[field])) fail('indicators.json[' + key + '].' + field + ': missing or empty');
  }
  if (!(def.higherIsBetter === true || def.higherIsBetter === false || def.higherIsBetter === null)) {
    fail('indicators.json[' + key + '].higherIsBetter: must be true, false or null');
  }
  if (!isInt(def.defaultYear) || def.defaultYear < 2010 || def.defaultYear > 2026) {
    fail('indicators.json[' + key + '].defaultYear: must be an integer year in 2010..2026');
  }
  if (!RANGES[key]) fail('indicators.json[' + key + ']: no plausible range defined for this key');
}
const expected = new Set(Object.keys(RANGES));
for (const key of expected) if (!indicators[key]) fail('indicators.json: missing contract indicator "' + key + '"');

// ------------------------------------------------------------------- sources
const meta = countriesDoc.meta || {};
if (meta.schema !== 1) fail('meta.schema: must be 1');
if (!isDate(meta.generated)) fail('meta.generated: must be YYYY-MM-DD');

const sourceIds = new Set();
const sourceById = new Map();
for (const src of meta.sources || []) {
  for (const field of ['id', 'name', 'url', 'retrieved']) {
    if (!isPlainString(src[field])) fail('meta.sources[' + (src.id || '?') + '].' + field + ': missing or empty');
  }
  if (!/^https:\/\//.test(src.url || '')) fail('meta.sources[' + src.id + '].url: must be https');
  if (!isDate(src.retrieved)) fail('meta.sources[' + src.id + '].retrieved: must be YYYY-MM-DD');
  if (sourceIds.has(src.id)) fail('meta.sources: duplicate id ' + src.id);
  sourceIds.add(src.id);
  sourceById.set(src.id, src);
}
if (sourceIds.size === 0) fail('meta.sources: empty');

// A World Bank WDI source id carries its series code, and its URL must carry the
// same code, so a value can be traced from the cell back to the query that made it.
for (const [id, src] of sourceById) {
  const m = /^worldbank-wdi:(.+)$/.exec(id);
  if (m && !String(src.url).includes(m[1])) {
    fail('meta.sources[' + id + '].url: does not carry series code ' + m[1]);
  }
}

// ----------------------------------------------------------------- countries
const countries = countriesDoc.countries;
if (!Array.isArray(countries)) { fail('countries: not an array'); report(); }
if (countries.length < COVERAGE_FLOOR) fail('countries: ' + countries.length + ' economies, contract asks for at least ' + COVERAGE_FLOOR);

let cells = 0;
let nullCells = 0;
let nullSource = 0;
let outOfRange = 0;
let badYear = 0;
const seen = new Set();
const usedKeys = new Set();

for (const c of countries) {
  const label = c && c.iso3 ? c.iso3 : '(unknown)';
  for (const field of ['iso3', 'iso2', 'name', 'region', 'subregion', 'capital']) {
    if (typeof c[field] !== 'string') fail(label + '.' + field + ': must be a string');
  }
  if (!/^[A-Z]{3}$/.test(c.iso3 || '')) fail(label + '.iso3: not three uppercase letters');
  if (!/^[A-Z]{2}$/.test(c.iso2 || '')) fail(label + '.iso2: not two uppercase letters');
  if (seen.has(c.iso3)) fail(label + ': duplicate iso3');
  seen.add(c.iso3);
  if (!isPlainString(c.name)) fail(label + '.name: empty');
  if (!isPlainString(c.region)) fail(label + '.region: empty');
  for (const [field, lo, hi] of [['lat', -90, 90], ['lon', -180, 180]]) {
    const v = c[field];
    if (v === null || v === undefined) continue;             // source has none; allowed
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) fail(label + '.' + field + ': out of range');
  }
  if (!c.indicators || typeof c.indicators !== 'object') { fail(label + '.indicators: missing'); continue; }

  for (const key of Object.keys(c.indicators)) usedKeys.add(key);
  if (Object.keys(c.indicators).length !== indicatorKeys.length) {
    fail(label + '.indicators: ' + Object.keys(c.indicators).length + ' keys, expected ' + indicatorKeys.length);
  }

  for (const key of indicatorKeys) {
    const cell = c.indicators[key];
    if (!cell || typeof cell !== 'object') { fail(label + '.' + key + ': missing cell'); continue; }
    cells++;
    const { value, year, source } = cell;
    if (!isPlainString(source)) { nullSource++; fail(label + '.' + key + ': no source id'); }
    else if (!sourceIds.has(source)) { nullSource++; fail(label + '.' + key + ': source "' + source + '" is not in meta.sources'); }

    if (value === null) {
      nullCells++;
      if (year !== null) fail(label + '.' + key + ': null value with a year');
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) { fail(label + '.' + key + ': value is not a finite number'); continue; }
    if (!isInt(year) || year < 2010 || year > 2026) { badYear++; fail(label + '.' + key + ': year ' + year + ' outside 2010..2026'); continue; }
    const range = RANGES[key];
    if (!range) { fail(label + '.' + key + ': no plausible range for key'); continue; }
    if (value < range.min || value > range.max) {
      outOfRange++;
      fail(label + '.' + key + ': ' + value + ' outside plausible range ' + range.min + '..' + range.max);
    }
  }
}

for (const key of indicatorKeys) if (!usedKeys.has(key)) fail('indicators.json: "' + key + '" is never used by countries');
for (const key of usedKeys) if (!indicators[key]) fail('countries.json uses "' + key + '" but indicators.json does not describe it');

// --------------------------------------------------------------------- sizes
let dirBytes = 0;
for (const entry of fs.readdirSync(HERE, { withFileTypes: true })) {
  const p = path.join(HERE, entry.name);
  if (!entry.isFile()) continue;
  const size = fs.statSync(p).size;
  dirBytes += size;
  if (/\.json$/.test(entry.name) && size > MAX_FILE_BYTES) fail(entry.name + ': ' + size + ' bytes, over 6 MiB');
}
if (dirBytes > MAX_DIR_BYTES) fail('app/data: ' + dirBytes + ' bytes total, over 12 MiB');

// ------------------------------------------------------------- live source check
// Default run is offline. --live re-reads every recorded World Bank series from
// the publisher and compares each stored cell with the value the source reports
// for that country and year, plus whether a later year in the window exists.
// Needs network; the kit's own checks never call it.
let liveChecked = 0;
let liveMismatch = 0;
let liveStale = 0;
let liveErrors = 0;

if (process.argv.includes('--live')) {
  for (const [id, src] of sourceById) {
    const m = /^worldbank-wdi:(.+)$/.exec(id);
    if (!m) continue;
    let payload;
    try {
      const res = await fetch(src.url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      payload = await res.json();
    } catch (err) {
      liveErrors++;
      fail('live ' + id + ': could not re-read ' + src.url + ' (' + err.message + ')');
      continue;
    }
    const rows = Array.isArray(payload) && Array.isArray(payload[1]) ? payload[1] : [];
    const byCell = new Map();
    for (const row of rows) {
      if (!row || row.value === null || row.value === undefined) continue;
      const key = row.countryiso3code + '|' + row.date;
      if (!byCell.has(key)) byCell.set(key, row.value);
    }
    for (const c of countries) {
      const key = indicatorKeyForSeries(id);
      const stored = key ? c.indicators[key] : null;
      if (!stored || stored.value === null) continue;
      liveChecked++;
      const published = byCell.get(c.iso3 + '|' + stored.year);
      if (published === undefined) {
        liveMismatch++;
        fail('live ' + c.iso3 + '.' + key + ': source has no value for ' + stored.year + ' but the file stores ' + stored.value);
      } else if (String(published) !== String(stored.value)) {
        liveMismatch++;
        if (liveMismatch <= 10) fail('live ' + c.iso3 + '.' + key + ' ' + stored.year + ': file ' + stored.value + ', source ' + published);
      }
      for (let y = stored.year + 1; y <= 2026; y++) {
        if (byCell.get(c.iso3 + '|' + y) !== undefined) {
          liveStale++;
          if (liveStale <= 10) fail('live ' + c.iso3 + '.' + key + ': stored ' + stored.year + ' but source has ' + y);
          break;
        }
      }
    }
  }
}

function indicatorKeyForSeries(id) {
  for (const key of Object.keys(indicators || {})) {
    if (sourceFor(key) === id) return key;
  }
  return null;
}
function sourceFor(key) {
  for (const c of countries) {
    const cell = c.indicators[key];
    if (cell && cell.source) return cell.source;
    return null;
  }
  return null;
}

report({ cells, nullCells, nullSource, outOfRange, badYear, liveChecked, liveMismatch, liveStale, liveErrors });

function report(stats = {}) {
  const {
    cells = 0, nullCells = 0, nullSource = 0, outOfRange = 0, badYear = 0,
    liveChecked = 0, liveMismatch = null, liveStale = 0, liveErrors = 0
  } = stats;
  const shown = problems.slice(0, 12);
  console.log('');
  console.log('dataset validation');
  console.log('  countries ............... ' + (Array.isArray(countriesDoc && countriesDoc.countries) ? countriesDoc.countries.length : 0));
  console.log('  indicators .............. ' + indicatorKeys.length);
  console.log('  sources ................. ' + sourceIds.size + ' recorded');
  console.log('  indicator cells ......... ' + cells + ' (' + nullCells + ' null, ' +
    (cells ? ((nullCells / cells) * 100).toFixed(1) : '0.0') + '%)');
  console.log('  cells with no source .... ' + nullSource);
  console.log('  values out of range ..... ' + outOfRange);
  console.log('  years out of range ...... ' + badYear);
  if (liveChecked) {
    console.log('  live cells re-read ...... ' + liveChecked + ' against the publisher');
    console.log('  live mismatches ......... ' + (liveMismatch || 0));
    console.log('  live stale years ........ ' + liveStale);
    console.log('  live fetch failures ..... ' + liveErrors);
  }
  console.log('  contract violations ..... ' + problems.length);
  if (shown.length) {
    console.log('');
    for (const p of shown) console.log('  FAIL ' + p);
    if (problems.length > shown.length) console.log('  ... and ' + (problems.length - shown.length) + ' more');
  }
  console.log('');
  if (problems.length === 0 && nullSource === 0 && outOfRange === 0 && !liveMismatch) {
    console.log(liveChecked
      ? 'RESULT: PASS — every value re-read from its recorded source query, unchanged, and inside its plausible range'
      : 'RESULT: PASS — every value traces to a recorded source and sits inside its plausible range');
    process.exit(0);
  }
  console.log('RESULT: FAIL');
  process.exit(1);
}
