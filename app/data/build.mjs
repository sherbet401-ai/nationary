#!/usr/bin/env node
// Rebuilds countries.json and indicators.json from World Bank World Development
// Indicators. Node 22, standard library only.
//
//   node app/data/build.mjs                 # fetch live from api.worldbank.org
//   node app/data/build.mjs --raw .raw      # reuse cached responses in .raw/
//   DATASET_DATE=2026-11-27 node app/data/build.mjs   # pin the retrieval date
//
// Cached mode expects the exact response bodies of the URLs listed in SOURCES.md,
// stored as  country.json, ind_<SERIES>.json  in the --raw directory.
// Output is deterministic: same inputs and same DATASET_DATE give byte-identical files.
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const RAW_DIR = (() => {
  const i = process.argv.indexOf('--raw');
  return i === -1 ? null : path.resolve(process.argv[i + 1]);
})();
const RETRIEVED = process.env.DATASET_DATE || new Date().toISOString().slice(0, 10);
const YEARS = '2010:2026';
const API = 'https://api.worldbank.org/v2';

const SPEC = [
  { key: 'population', code: 'SP.POP.TOTL', label: 'Population', unit: 'people',
    description: 'Total population, de facto, at mid-year. World Bank staff estimates built from national censuses, vital registration and UN population data.',
    higherIsBetter: null },
  { key: 'gdp', code: 'NY.GDP.MKTP.CD', label: 'GDP', unit: 'current US$',
    description: 'Gross domestic product at market prices, converted to US dollars at the year\u2019s official exchange rate. Not adjusted for price differences between countries.',
    higherIsBetter: null },
  { key: 'gdpPerCapita', code: 'NY.GDP.PCAP.CD', label: 'GDP per capita', unit: 'current US$ per person',
    description: 'GDP divided by mid-year population, in current US dollars. Average output per person, not household income.',
    higherIsBetter: true },
  { key: 'landArea', code: 'AG.LND.TOTL.K2', label: 'Land area', unit: 'km\u00b2',
    description: 'Land surface excluding inland water bodies, from FAO and national mapping sources.',
    higherIsBetter: null },
  { key: 'density', code: 'EN.POP.DNST', label: 'Population density', unit: 'people per km\u00b2',
    description: 'Mid-year population divided by land area in square kilometres.',
    higherIsBetter: null },
  { key: 'lifeExpectancy', code: 'SP.DYN.LE00.IN', label: 'Life expectancy at birth', unit: 'years',
    description: 'Years a newborn would live if today\u2019s age-specific death rates stayed constant. Based on UN World Population Prospects.',
    higherIsBetter: true },
  { key: 'fertility', code: 'SP.DYN.TFRT.IN', label: 'Fertility rate', unit: 'births per woman',
    description: 'Children a woman would bear over her lifetime at current age-specific fertility rates. Based on UN World Population Prospects.',
    higherIsBetter: null },
  { key: 'urbanShare', code: 'SP.URB.TOTL.IN.ZS', label: 'Urban population', unit: '% of total population',
    description: 'Share of the population living in areas classified as urban under national definitions, which differ between countries.',
    higherIsBetter: null },
  { key: 'unemployment', code: 'SL.UEM.TOTL.ZS', label: 'Unemployment', unit: '% of labour force',
    description: 'Share of the labour force without work, available for and seeking it. ILO modelled estimate: comparable across countries, but not a national headline figure.',
    higherIsBetter: false },
  { key: 'co2PerCapita', code: 'EN.GHG.CO2.PC.CE.AR5', label: 'CO\u2082 emissions per person', unit: 't CO\u2082e per person',
    description: 'Carbon dioxide from fossil fuel combustion and industrial processes, divided by population, on IPCC AR5 accounting.',
    higherIsBetter: false },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function load(name, url) {
  const cached = RAW_DIR ? path.join(RAW_DIR, name) : null;
  if (cached) return JSON.parse(fs.readFileSync(cached, 'utf8'));
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'national-statistics-dataset/1.0' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const body = await res.json();
      await sleep(400);
      return body;
    } catch (err) {
      if (attempt >= 3) throw new Error(url + ': ' + err.message);
      await sleep(1500 * (attempt + 1));
    }
  }
}

function latestValues(rows) {
  const best = new Map();
  for (const row of rows || []) {
    if (row.value === null || row.value === undefined) continue;
    const year = Number(row.date);
    if (!Number.isFinite(year)) continue;
    const seen = best.get(row.countryiso3code);
    if (!seen || year > seen.year) best.set(row.countryiso3code, { value: row.value, year });
  }
  return best;
}

const countryUrl = API + '/country?format=json&per_page=400';
const metaRows = (await load('country.json', countryUrl))[1] || [];
const economies = metaRows
  .filter((r) => r.region && r.region.id && r.region.id !== 'NA' && /^[A-Z]{3}$/.test(r.id))
  .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

const series = {};
for (const spec of SPEC) {
  const url = API + '/country/all/indicator/' + spec.code + '?format=json&per_page=20000&date=' + YEARS;
  series[spec.key] = latestValues((await load('ind_' + spec.code + '.json', url))[1]);
}

const sources = SPEC.map((s) => ({
  id: 'worldbank-wdi:' + s.code,
  name: 'World Bank, World Development Indicators \u2014 ' + s.label + ' (' + s.code + ')',
  url: API + '/country/all/indicator/' + s.code + '?format=json&per_page=20000&date=' + YEARS,
  retrieved: RETRIEVED,
}));
sources.push({
  id: 'worldbank-country',
  name: 'World Bank country metadata API (region, income level, capital city, coordinates)',
  url: countryUrl,
  retrieved: RETRIEVED,
});

const countries = economies.map((row) => {
  const indicators = {};
  for (const spec of SPEC) {
    const hit = series[spec.key].get(row.id);
    indicators[spec.key] = {
      value: hit ? hit.value : null,
      year: hit ? hit.year : null,
      source: 'worldbank-wdi:' + spec.code,
    };
  }
  return {
    iso3: row.id,
    iso2: row.iso2Code,
    name: row.name.trim(),
    region: (row.region.value || '').trim(),
    subregion: row.adminregion && row.adminregion.value ? row.adminregion.value.trim() : '',
    capital: row.capitalCity || '',
    lat: row.latitude === '' ? null : Number(row.latitude),
    lon: row.longitude === '' ? null : Number(row.longitude),
    indicators,
  };
});

const countriesDoc = { meta: { generated: RETRIEVED, schema: 1, sources }, countries };
fs.writeFileSync(path.join(HERE, 'countries.json'), JSON.stringify(countriesDoc) + '\n');

const indicators = {};
for (const spec of SPEC) {
  const years = new Map();
  let covered = 0;
  for (const row of economies) {
    const hit = series[spec.key].get(row.id);
    if (!hit) continue;
    covered++;
    years.set(hit.year, (years.get(hit.year) || 0) + 1);
  }
  let defaultYear = null;
  let top = -1;
  for (const [year, count] of [...years.entries()].sort((a, b) => a[0] - b[0])) {
    if (count > top) { top = count; defaultYear = year; }
  }
  indicators[spec.key] = {
    label: spec.label,
    unit: spec.unit,
    description: spec.description,
    higherIsBetter: spec.higherIsBetter,
    defaultYear,
  };
  console.log(spec.key.padEnd(14), 'series', spec.code, 'countries', covered + '/' + economies.length, 'defaultYear', defaultYear);
}
fs.writeFileSync(path.join(HERE, 'indicators.json'), JSON.stringify(indicators, null, 2) + '\n');

// A copy of both files as one plain script, so index.html works when it is
// opened straight from disk (file:// blocks fetch of the JSON files).
const bundle = 'window.ATLAS_DATA = ' + JSON.stringify({ countries: countriesDoc, indicators }) + ';\n';
fs.writeFileSync(path.join(HERE, 'dataset.js'), bundle.replace(/<\//g, '<\\/'));

console.log('countries', countries.length);
console.log('wrote', path.join(HERE, 'countries.json'), fs.statSync(path.join(HERE, 'countries.json')).size, 'bytes');
