# Data sources

Every number in `countries.json` comes from the World Bank's World Development
Indicators (WDI) API, read directly at build time. Nothing here is estimated,
interpolated, extrapolated or hand-edited. Where the source has no value for a
country, the file stores `"value": null, "year": null` and the site shows a
no-data state.

- Provider: World Bank, World Development Indicators (WDI), https://data.worldbank.org
- Dataset last updated at the source: **2026-11-11** (the `lastupdated` field of every API response we read)
- Retrieved: **2026-11-27**
- Country metadata (region, income group, capital city, coordinates): World Bank country API, retrieved 2026-11-27
- Licence: World Bank open data, Creative Commons Attribution 4.0 International (CC BY 4.0). The site credits the World Bank as the source of every figure and links to `data.worldbank.org`.

## How a value was chosen

For each economy and each series we requested the years 2010-2026 in one call,
then kept **the most recent year that has a non-null value for that economy**,
within that window. No value was carried forward from an earlier year into a
year the source leaves empty, and no value was filled in from another series or
from a model of our own. The stored `year` is the year the source actually
reports, and it differs between countries and indicators; the site displays it
next to every figure.

The window is bounded at 2010 so a country whose series stopped long ago cannot
present a 1990s number as if it were current. Ten countries in the set have no
value at all for at least one series; 52 of the 2,170 country-indicator cells
are null (2.4%).

Aggregate rows (World region, income group and lending-type totals such as
"World", "Euro area", "Arab World") are excluded: the country API marks them
with `region.id = "NA"`. That leaves **217 economies** with a World Bank region.

## Query URLs

Each indicator was read with one GET. `<SERIES>` is the series code in the
table below; the full URL is
`https://api.worldbank.org/v2/country/all/indicator/<SERIES>?format=json&per_page=20000&date=2010:2026`.

Country metadata: `https://api.worldbank.org/v2/country?format=json&per_page=400`

## Series

| key | World Bank series | label | unit | economies with data | modal latest year | retrieved |
| --- | --- | --- | --- | --- | --- | --- |
| population | SP.POP.TOTL | Population | people | 217 / 217 | 2025 | 2026-11-27 |
| gdp | NY.GDP.MKTP.CD | GDP | current US$ | 214 / 217 | 2025 | 2026-11-27 |
| gdpPerCapita | NY.GDP.PCAP.CD | GDP per capita | current US$ per person | 214 / 217 | 2025 | 2026-11-27 |
| landArea | AG.LND.TOTL.K2 | Land area | km² | 216 / 217 | 2024 | 2026-11-27 |
| density | EN.POP.DNST | Population density | people per km² | 216 / 217 | 2024 | 2026-11-27 |
| lifeExpectancy | SP.DYN.LE00.IN | Life expectancy at birth | years | 217 / 217 | 2024 | 2026-11-27 |
| fertility | SP.DYN.TFRT.IN | Fertility rate | births per woman | 217 / 217 | 2024 | 2026-11-27 |
| urbanShare | SP.URB.TOTL.IN.ZS | Urban population | % of total population | 217 / 217 | 2025 | 2026-11-27 |
| unemployment | SL.UEM.TOTL.ZS | Unemployment | % of labour force | 187 / 217 | 2025 | 2026-11-27 |
| co2PerCapita | EN.GHG.CO2.PC.CE.AR5 | CO₂ emissions per person | t CO₂e per person | 203 / 217 | 2024 | 2026-11-27 |

"Modal latest year" is the year most economies report for that series; it is
also the `defaultYear` in `indicators.json`, used by the site for labels such as
"latest available (mostly 2024)". It is not applied to any country: each country
keeps its own reported year.

## What each series is, and what it is not

- **Population** (SP.POP.TOTL): mid-year de facto population, World Bank staff
  estimates from censuses, vital registration and UN population data.
- **GDP** (NY.GDP.MKTP.CD): current US dollars at the year's official exchange
  rate, not at purchasing power parity. Cross-country comparisons of level are
  therefore sensitive to exchange-rate swings; year-on-year comparisons in
  dollars mix real growth with price and currency movement.
- **GDP per capita** (NY.GDP.PCAP.CD): GDP over mid-year population. An average
  per resident, not household income, and not adjusted for inequality or for
  commuting and profit flows across borders.
- **Land area** (AG.LND.TOTL.K2): excludes inland water. A country's territory
  including water is larger; this series is the one density divides by.
- **Population density** (EN.POP.DNST): population over land area, so it
  inherits the differences between national definitions of territory.
- **Life expectancy at birth** (SP.DYN.LE00.IN): UN World Population Prospects,
  period measure for the stated year, not a cohort projection. It is pulled down
  by infant and child mortality and by conflict or epidemic years.
- **Fertility rate** (SP.DYN.TFRT.IN): births per woman at current age-specific
  rates, UN World Population Prospects. A period measure, so a delayed
  childbearing pattern can lower it temporarily.
- **Urban population** (SP.URB.TOTL.IN.ZS): national urban definitions differ
  sharply, so small differences between neighbouring countries are not
  meaningful.
- **Unemployment** (SL.UEM.TOTL.ZS): ILO modelled estimate, harmonised for cross
  country comparison, which is why it can differ from a country's own published
  rate. Missing for 30 economies, mostly small states and economies in conflict;
  the site never shows them as zero.
- **CO₂ per person** (EN.GHG.CO2.PC.CE.AR5): fossil fuel combustion and industrial
  processes only, on IPCC AR5 accounting. It excludes land-use change and
  methane, so it is lower than a total greenhouse-gas footprint per person.

## Fields and gaps in the country metadata

- `subregion` is the World Bank admin region; it is empty for high-income
  economies, which the World Bank does not assign to one. The site treats an
  empty subregion as "not assigned" rather than inventing a grouping.
- `capital` is empty for six economies in the source metadata (CHI, GIB, HKG,
  ISR, MAC, PSE). `lat`/`lon` are null for six (CHI, CUW, GIB, MAF, PSE, SXM).
  These are left null; nothing was filled in from another source, so a map pin
  or a capital line simply does not appear for them.

## Verified against the publisher

`validate.mjs` is offline by default. With `--live` it re-reads every recorded
query from `api.worldbank.org` and compares each stored cell with the value the
source reports for that country and year. Run on **2026-11-27** against this
dataset:

| check | result |
| --- | --- |
| non-null cells re-read from the publisher | 2,118 |
| cells where the stored value differs from the source | 0 |
| cells superseded by a later year already in the window | 0 |
| queries that failed to answer | 0 |

The same run also served the country pages in headless Chrome at 1440x900 and
390x844: 106 sampled indicator cells across 12 economies displayed the exact
figure and year stored in `countries.json`, 217 economies loaded, and the
population ranking's top six matched the file's own ordering. A country whose
source value is null renders an em dash, never a zero.

## Reproducing and checking

```sh
node app/data/build.mjs --raw <dir>   # rebuild from cached API responses (offline, deterministic)
node app/data/build.mjs              # or fetch live from api.worldbank.org
DATASET_DATE=2026-11-27 node app/data/build.mjs --raw <dir>
node app/data/validate.mjs           # offline: schema, source traceability and range check
node app/data/validate.mjs --live    # also re-read every query and diff each cell against the source
```

`build.mjs` writes the two JSON files with sorted keys and sorted countries, so
two runs with the same inputs and the same `DATASET_DATE` produce byte-identical
output. It also writes `dataset.js`, the same two documents as one plain script
that sets `window.ATLAS_DATA = { countries: <countries.json>, indicators: <indicators.json> }`.
The site loads that with a `<script>` tag so `index.html` also works when it is
opened straight from disk, where the browser refuses to `fetch()` a local JSON
file. `dataset.js` carries no data the two JSON files do not; it is a second copy
for that one reason. `validate.mjs` exits non-zero if any of these fail: a required field
missing, an ISO code malformed, a duplicate country, a source id that is not in
`meta.sources`, a source URL that does not carry the series code it claims, a
value outside the plausible range for its indicator, a year outside 2010-2026,
or `indicators.json` drifting from the keys the country file uses.

## Spot check against a second publisher

On 2026-11-27 we compared the World Bank series for three economies with the
same years of UN World Population Prospects (2024 revision) republished by Our
World in Data, so the numbers below are not checked against World Bank output
alone:

| economy | year | population, World Bank | population, UN WPP | difference | life expectancy, World Bank | UN WPP | difference |
| --- | --- | --- | --- | --- | --- | --- | --- |
| India | 2023 | 1,438,069,596 | 1,438,069,597 | 0.00% | 72.00 | 72.00 | 0.00 yr |
| Japan | 2023 | 124,516,650 | 124,370,947 | +0.12% | 84.04 | 84.71 | -0.67 yr |
| Nigeria | 2023 | 227,882,945 | 227,882,949 | 0.00% | 54.46 | 54.46 | 0.00 yr |

India and Nigeria match to the last person because the World Bank adopts the UN
figure directly there. Japan's population is a World Bank staff estimate that
runs 0.12% above the UN figure, and its life expectancy 0.67 years below the UN's,
which is the expected size of the gap between a national-estimate series and the
UN's smoothed one. No value in this dataset was substituted with an UN figure:
the site reports what the World Bank publishes and names it.
