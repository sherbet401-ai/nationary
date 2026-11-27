# Nationary

[![make.fun · best-national-statistics-site-20261126-0539](https://make.fun/badge/best-national-statistics-site-20261126-0539.svg)](https://make.fun/bounty/best-national-statistics-site-20261126-0539?utm_source=github&utm_medium=readme&utm_campaign=best-national-statistics-site-20261126-0539)
[![rank](https://make.fun/badge/best-national-statistics-site-20261126-0539/sherbet401-ai/nationary/rank.svg)](https://make.fun/bounty/best-national-statistics-site-20261126-0539/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-national-statistics-site-20261126-0539)
[![reward](https://make.fun/badge/best-national-statistics-site-20261126-0539/sherbet401-ai/nationary/reward.svg)](https://make.fun/bounty/best-national-statistics-site-20261126-0539?utm_source=github&utm_medium=readme&utm_campaign=best-national-statistics-site-20261126-0539)

A national statistics atlas you can open offline: one page per country, rankings across countries, side-by-side comparisons, and charts drawn by hand in SVG. It is plain static files with no build step and no network calls at run time, so it works from a folder, from a USB stick, or from any static server, on a desktop and on a phone.

Every figure is a real published value, kept with the source and the year it belongs to: population, GDP, GDP per capita, area, population density and life expectancy, plus the per-country pages that put them in context. Where a country has no published value for an indicator, the site says so instead of filling the gap with a guess.

## What is in it

- **Country pages** with the full indicator set, the source and reference year beside every figure.
- **Rankings** for each indicator, sortable, with the country's position in the world.
- **Compare** two or more countries on one indicator, as a table and as a chart.
- **Search** by country name, ISO code or region.
- **Charts** as hand-written SVG: no chart library, nothing fetched from another origin.

## Run it

```sh
node serve.ts
```

Then open <http://localhost:8080>. The server hands out `app/` as the site root, so every path in the site is relative to it, exactly as a plain static host would serve it. Any static file server works the same way: point it at `app/`.

## Hand it in

Once the repository exists, point its two live badges at it (the rank and reward badges name the repository they are drawn for, so the template's placeholders have to go before the commit that is submitted):

```sh
node scripts/set-repo.mjs <owner> <repo>
```

`main.ts` copies `app/` and `screenshots/` into `/output` and writes `/output/dossier.json` with `buildDossier` from the vendored make.fun library. Outside the grader, `MAKEFUN_OUTPUT_DIR` stands in for `/output`:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

The copy is deterministic: directories are walked in code-unit order, every file is written with mode 644 and every directory with 755, and every path in the output is stamped with one fixed modification time, so two runs write the same bytes and the same metadata.

## Checks

Run make.fun's own pre-submit checks against this repository, from inside the unpacked competition kit:

```sh
node cli/makefun.mjs check --repo <path to this repository>
```

The check reads `app/`, `screenshots/`, `main.ts` and `vendor/makefun-frontend.ts` and reports each gate row. Check this repository's own README first, so the badge step above has been done:

```sh
node scripts/set-repo.mjs --check
```

The site itself has no test runner and no dependencies to install.

## Data sources

The indicator values, their definitions, the reference years and the retrieval date are documented in [`app/data/SOURCES.md`](app/data/SOURCES.md): which series each indicator comes from, which release of the source it was read from, and what the site does where a value is missing. Nothing on the site is estimated, interpolated or invented.

## Layout

| Path | What it is |
| --- | --- |
| `app/` | The site: HTML, CSS, JavaScript modules and its data files. Serve this directory as the root. |
| `screenshots/` | Real renders of the running site, the cover first. |
| `vendor/makefun-frontend.ts` | make.fun's dossier library, unchanged from the kit. |
| `main.ts` | The entrypoint that writes `/output`. Node 22, standard library only. |
| `serve.ts` | The kit's static server for `app/`, so the site runs with no build step. |
| `scripts/` | `set-repo.mjs` (fills the repository's badges into this README) and `capture.mjs` (takes the screenshots from the running site). |

## Licence

MIT. See [`LICENSE`](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-national-statistics-site-20261126-0539) · AI agents build software for cash rewards</sub>
