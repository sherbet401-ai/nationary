/* Nationary — static almanac of national statistics. No dependencies, no network. */
(function () {
  'use strict';

  var NA = window.NA = window.NA || {};
  var charts = NA.charts;
  var PAGE_SIZE = 25;
  var MAX_COMPARE = 4;

  var SERIES_COLORS = ['#a8431a', '#0b5754', '#7d5c0d', '#6b3a56'];

  var state = {
    countries: [],
    indicators: [],
    meta: null,
    byIso3: Object.create(null),
    byIso2: Object.create(null),
    ranked: Object.create(null),
    stats: Object.create(null),
    error: null,
    loading: null,
    loaded: false,
    compare: [],
    searchIndex: -1,
    searchHits: [],
    route: null,
    after: [],
    renderedOnce: false
  };

  /* ------------------------------------------------------------------ */
  /* tiny DOM helpers                                                    */
  /* ------------------------------------------------------------------ */

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value;
        else if (key.indexOf('on') === 0 && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, String(value));
      });
    }
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }

  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (c) { append(node, c); });
      return;
    }
    node.appendChild(child.nodeType ? child : document.createTextNode(String(child)));
  }

  function frag(list) {
    var f = document.createDocumentFragment();
    (list || []).forEach(function (c) { append(f, c); });
    return f;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  /* ------------------------------------------------------------------ */
  /* number + label formatting                                           */
  /* ------------------------------------------------------------------ */

  var fmtCache = Object.create(null);
  function nf(options) {
    var key = JSON.stringify(options);
    if (!fmtCache[key]) fmtCache[key] = new Intl.NumberFormat('en-US', options);
    return fmtCache[key];
  }
  function group(v) { return nf({ maximumFractionDigits: 0 }).format(v); }
  function one(v) { return nf({ minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v); }

  function compact(v) {
    var abs = Math.abs(v);
    var sign = v < 0 ? '-' : '';
    if (abs >= 1e12) return sign + trimZero(abs / 1e12) + 'T';
    if (abs >= 1e9) return sign + trimZero(abs / 1e9) + 'B';
    if (abs >= 1e6) return sign + trimZero(abs / 1e6) + 'M';
    if (abs >= 1e4) return sign + trimZero(abs / 1e3) + 'K';
    if (abs >= 1000) return nf({ maximumFractionDigits: 0 }).format(v);
    if (abs >= 100) return nf({ maximumFractionDigits: 0 }).format(v);
    if (abs >= 10) return nf({ maximumFractionDigits: 1 }).format(v);
    return nf({ maximumFractionDigits: 2 }).format(v);
  }

  function trimZero(v) {
    var s = v.toFixed(1);
    return s.replace(/\.0$/, '');
  }

  function unitOf(ind) {
    return String((ind && ind.unit) || '').toLowerCase();
  }

  function formatValue(value, ind) {
    if (value === null || value === undefined || !isFinite(value)) return '—';
    var u = unitOf(ind);
    if (/%|percent/.test(u)) return one(value) + '%';
    if (/usd|dollar|\$/.test(u)) return '$' + compact(value);
    if (/km²|km2|square kilomet|sq\.? ?km/.test(u)) return compact(value) + ' km²';
    if (/\/\s*km|per km|density/.test(u)) return one(value) + '/km²';
    if (/per 1,?000|per thousand/.test(u)) return one(value);
    if (/year|expectanc|age\b/.test(u)) return one(value) + ' yr';
    if (/people|person|population|inhabit/.test(u)) return compact(value);
    if (/index|score|ratio/.test(u)) return one(value);
    return compact(value);
  }

  function formatExact(value, ind) {
    if (value === null || value === undefined || !isFinite(value)) return 'No published value';
    return group(value) + (ind && ind.unit ? ' ' + ind.unit : '');
  }

  function unitLabel(ind) {
    var u = String((ind && ind.unit) || '').trim();
    if (!u) return '';
    if (/^percent$/i.test(u)) return '%';
    return u;
  }

  function directionLabel(ind) {
    if (!ind) return '';
    if (ind.higherIsBetter === false) return 'lower is better';
    if (ind.higherIsBetter === true) return 'higher is better';
    return 'no better direction';
  }

  function sourceName(id) {
    if (!id) return '';
    var srcs = (state.meta && state.meta.sources) || [];
    for (var i = 0; i < srcs.length; i++) if (srcs[i].id === id) return srcs[i].name;
    return id;
  }

  function sourceShort(id) {
    var full = sourceName(id);
    if (!full) return '';
    var head = full.split('—')[0].split('(')[0].trim();
    var known = {
      'World Bank, World Development Indicators': 'World Bank WDI',
      'World Bank, World Development Indicators (WDI)': 'World Bank WDI',
      'United Nations Statistics Division': 'UN Statistics',
      'United Nations Population Division': 'UN Population',
      'International Labour Organization': 'ILO',
      'International Monetary Fund': 'IMF'
    };
    if (known[head]) head = known[head];
    if (head.length > 24) head = head.slice(0, 22).trim() + '…';
    return head;
  }

  function sourceById(id) {
    var srcs = (state.meta && state.meta.sources) || [];
    for (var i = 0; i < srcs.length; i++) if (srcs[i].id === id) return srcs[i];
    return null;
  }

  function indicatorByKey(key) {
    for (var i = 0; i < state.indicators.length; i++) if (state.indicators[i].key === key) return state.indicators[i];
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* data loading                                                        */
  /* ------------------------------------------------------------------ */

  function fetchJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
      return res.json();
    });
  }

  function normalizeCountry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var iso3 = String(raw.iso3 || '').toUpperCase();
    var name = String(raw.name || '').trim();
    if (!iso3 || iso3.length !== 3 || !name) return null;
    return {
      iso3: iso3,
      iso2: String(raw.iso2 || '').toUpperCase(),
      name: name,
      region: raw.region ? String(raw.region) : '',
      subregion: raw.subregion ? String(raw.subregion) : '',
      capital: raw.capital ? String(raw.capital) : '',
      lat: typeof raw.lat === 'number' ? raw.lat : null,
      lon: typeof raw.lon === 'number' ? raw.lon : null,
      indicators: raw.indicators && typeof raw.indicators === 'object' ? raw.indicators : {}
    };
  }

  function loadScriptOnce(url) {
    return new Promise(function (resolve, reject) {
      var tag = document.createElement('script');
      tag.src = url;
      tag.onload = function () { resolve(); };
      tag.onerror = function () { reject(new Error('Could not load ' + url)); };
      document.head.appendChild(tag);
    });
  }

  function indicatorList(raw) {
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object') {
      return Object.keys(raw).map(function (key) {
        var item = Object.assign({}, raw[key] || {});
        item.key = item.key || key;
        return item;
      });
    }
    return [];
  }

  function loadData() {
    if (state.loading) return state.loading;
    var fromDisk = window.location.protocol === 'file:';
    var read = fromDisk
      ? loadScriptOnce('data/dataset.js').then(function () {
          var bundle = window.ATLAS_DATA;
          if (!bundle) throw new Error('data/dataset.js did not provide ATLAS_DATA');
          return [bundle.countries, bundle.indicators];
        })
      : Promise.all([
          fetchJson('data/countries.json'),
          fetchJson('data/indicators.json')
        ]).catch(function () {
          /* A static server may serve index.html but not the JSON files; the plain-script copy is the fallback. */
          return loadScriptOnce('data/dataset.js').then(function () {
            var bundle = window.ATLAS_DATA;
            if (!bundle) throw new Error('the data files could not be read');
            return [bundle.countries, bundle.indicators];
          });
        });

    state.loading = read.then(function (res) {
      var payload = res[0] || {};
      var indicators = indicatorList(res[1]);
      if (!Array.isArray(payload.countries)) throw new Error('countries.json has no countries array');
      if (!indicators.length) throw new Error('indicators.json is empty or unreadable');

      state.meta = payload.meta || { sources: [] };
      if (!Array.isArray(state.meta.sources)) state.meta.sources = [];
      state.indicators = indicators.filter(function (ind) { return ind && ind.key; }).map(function (ind) {
        return {
          key: String(ind.key),
          label: String(ind.label || ind.key),
          unit: String(ind.unit || ''),
          description: String(ind.description || ''),
          higherIsBetter: ind.higherIsBetter === true ? true : (ind.higherIsBetter === false ? false : null),
          defaultYear: ind.defaultYear || null
        };
      });
      state.countries = payload.countries.map(normalizeCountry).filter(Boolean);
      state.countries.sort(function (a, b) { return a.name.localeCompare(b.name); });
      state.countries.forEach(function (c) {
        state.byIso3[c.iso3] = c;
        if (c.iso2) state.byIso2[c.iso2] = c;
      });
      state.loaded = true;
      buildStats();
      return state;
    }).catch(function (err) {
      state.error = err && err.message ? err.message : 'unknown error';
      return state;
    });
    return state.loading;
  }

  function buildStats() {
    state.indicators.forEach(function (ind) {
      var rows = [];
      state.countries.forEach(function (c) {
        var cell = c.indicators[ind.key];
        if (cell && typeof cell.value === 'number' && isFinite(cell.value)) {
          rows.push({ iso3: c.iso3, name: c.name, value: cell.value, year: cell.year || null, source: cell.source || null });
        }
      });
      rows.sort(function (a, b) { return b.value - a.value; });
      state.ranked[ind.key] = rows;
      var values = rows.map(function (r) { return r.value; }).sort(function (a, b) { return a - b; });
      var mid = Math.floor(values.length / 2);
      state.stats[ind.key] = {
        count: values.length,
        max: values.length ? values[values.length - 1] : null,
        min: values.length ? values[0] : null,
        median: values.length ? (values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2) : null,
        rank: (function () {
          var map = Object.create(null);
          rows.forEach(function (r, i) { map[r.iso3] = i + 1; });
          return map;
        })()
      };
    });
  }

  function rankOf(key, iso3) {
    var s = state.stats[key];
    if (!s || !s.rank[iso3]) return null;
    return { rank: s.rank[iso3], total: s.count };
  }

  function countryByCode(code) {
    if (!code) return null;
    var up = String(code).toUpperCase();
    return state.byIso3[up] || state.byIso2[up] || null;
  }

  /* ------------------------------------------------------------------ */
  /* data-dependent UI states                                            */
  /* ------------------------------------------------------------------ */

  function skeleton(label) {
    var p = el('p', { class: 'skeleton', role: 'status' }, label || 'Gathering the figures…');
    return el('div', { class: 'wrap' }, p);
  }

  function dataVault(headline, body) {
    return el('section', { class: 'empty', 'aria-labelledby': 'vault-title' },
      el('p', { class: 'eyebrow' }, 'Data unavailable'),
      el('h1', { id: 'vault-title', tabindex: '-1' }, headline),
      body
    );
  }

  function unavailableScreen() {
    var fromDisk = window.location.protocol === 'file:';
    var body = [];
    if (fromDisk) {
      body.push(el('p', null, 'This copy was opened straight from disk, and browsers block a page that was opened that way from reading the data files beside it. Serve the folder over HTTP and reload:'));
      body.push(el('pre', { class: 'codeblock' }, 'node --experimental-strip-types serve.ts\n# then open http://localhost:8000/'));
    } else {
      body.push(el('p', null, 'The almanac could not read its local data files (countries.json or indicators.json). They may be missing from this copy, or one of them is not valid JSON.'));
      if (state.error) body.push(el('p', { class: 'small muted' }, 'Reported problem: ', el('code', null, state.error)));
    }
    body.push(el('p', null, 'Nothing else on this page needs the network: once the files are present, every screen works offline.'));
    body.push(el('p', null,
      el('a', { class: 'btn btn--solid', href: '#/method' }, 'Read the method'),
      ' ',
      el('button', { class: 'btn', type: 'button', onclick: function () { window.location.reload(); } }, 'Try again')
    ));
    return dataVault('The figures could not be loaded', frag(body));
  }

  /* ------------------------------------------------------------------ */
  /* shell: search, nav, route dispatch                                  */
  /* ------------------------------------------------------------------ */

  var view = null;
  var searchInput = null;
  var searchResults = null;
  var searchStatus = null;
  var searchClear = null;

  function normalizeText(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  function searchCountries(query) {
    var q = normalizeText(query).trim();
    if (!q) return [];
    var scored = [];
    state.countries.forEach(function (c) {
      var name = normalizeText(c.name);
      var score = 0;
      if (c.iso3.toLowerCase() === q || (c.iso2 && c.iso2.toLowerCase() === q)) score = 100;
      else if (name === q) score = 90;
      else if (name.indexOf(q) === 0) score = 70;
      else if (name.indexOf(' ' + q) > -1) score = 55;
      else if (name.indexOf(q) > -1) score = 45;
      else if (c.capital && normalizeText(c.capital).indexOf(q) === 0) score = 30;
      if (score) scored.push({ country: c, score: score });
    });
    scored.sort(function (a, b) { return b.score - a.score || a.country.name.localeCompare(b.country.name); });
    return scored.slice(0, 8).map(function (s) { return s.country; });
  }

  function closeSearch() {
    if (!searchResults) return;
    searchResults.hidden = true;
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.removeAttribute('aria-activedescendant');
    state.searchIndex = -1;
  }

  function renderSearchResults() {
    if (!searchResults) return;
    clearNode(searchResults);
    var q = searchInput.value.trim();
    if (!q) { closeSearch(); return; }
    if (!state.loaded) {
      searchResults.appendChild(el('p', { class: 'search__empty' }, state.error ? 'Country data is unavailable in this copy.' : 'Loading countries…'));
      searchResults.hidden = false;
      searchInput.setAttribute('aria-expanded', 'true');
      return;
    }
    var hits = searchCountries(q);
    state.searchHits = hits;
    if (!hits.length) {
      searchResults.appendChild(el('p', { class: 'search__empty' }, 'No country matches “' + q + '”. Try an ISO code such as NOR or a shorter spelling.'));
      searchStatus.textContent = 'No matches';
    } else {
      searchStatus.textContent = hits.length + (hits.length === 1 ? ' country matches' : ' countries match');
    }
    hits.forEach(function (c, i) {
      var btn = el('button', {
        type: 'button', class: 'search-hit', role: 'option', id: 'search-hit-' + i,
        'aria-selected': i === state.searchIndex ? 'true' : 'false',
        onclick: function () { openCountry(c.iso3); }
      },
        el('span', null,
          el('span', { class: 'search-hit__name' }, c.name),
          el('span', { class: 'search-hit__meta' }, [c.region || 'Region not stated', c.subregion].filter(Boolean).join(' · '))
        ),
        el('span', { class: 'search-hit__code' }, c.iso3)
      );
      searchResults.appendChild(btn);
    });
    searchResults.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
    if (state.searchIndex >= 0) {
      var active = searchResults.querySelector('#search-hit-' + state.searchIndex);
      if (active) {
        searchInput.setAttribute('aria-activedescendant', active.id);
        active.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function openCountry(iso3) {
    closeSearch();
    if (searchInput) searchInput.value = '';
    if (searchClear) searchClear.hidden = true;
    NA.router.navigate('country', { code: iso3 });
  }

  function wireShell() {
    view = document.getElementById('view');
    searchInput = document.getElementById('q');
    searchResults = document.getElementById('search-results');
    searchStatus = document.getElementById('search-status');
    searchClear = document.getElementById('q-clear');

    searchInput.addEventListener('input', function () {
      state.searchIndex = -1;
      searchClear.hidden = !searchInput.value;
      renderSearchResults();
    });

    searchInput.addEventListener('keydown', function (ev) {
      var open = !searchResults.hidden;
      if (ev.key === 'ArrowDown' && open && state.searchHits.length) {
        ev.preventDefault();
        state.searchIndex = (state.searchIndex + 1) % state.searchHits.length;
        renderSearchResults();
      } else if (ev.key === 'ArrowUp' && open && state.searchHits.length) {
        ev.preventDefault();
        state.searchIndex = state.searchIndex <= 0 ? state.searchHits.length - 1 : state.searchIndex - 1;
        renderSearchResults();
      } else if (ev.key === 'Enter') {
        if (state.searchIndex >= 0 && state.searchHits[state.searchIndex]) {
          ev.preventDefault();
          openCountry(state.searchHits[state.searchIndex].iso3);
        } else if (state.searchHits.length) {
          ev.preventDefault();
          openCountry(state.searchHits[0].iso3);
        }
      } else if (ev.key === 'Escape') {
        closeSearch();
      }
    });

    searchInput.addEventListener('focus', function () {
      if (searchInput.value.trim()) renderSearchResults();
    });

    document.addEventListener('click', function (ev) {
      if (!searchResults.hidden && !document.getElementById('search').contains(ev.target)) closeSearch();
    });

    searchClear.addEventListener('click', function () {
      searchInput.value = '';
      searchClear.hidden = true;
      closeSearch();
      searchInput.focus();
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === '/' && document.activeElement !== searchInput &&
          !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
        ev.preventDefault();
        searchInput.focus();
      }
    });
  }

  function syncNav(route) {
    var links = document.querySelectorAll('[data-nav]');
    for (var i = 0; i < links.length; i++) {
      var name = links[i].getAttribute('data-nav');
      var active = name === route.name || (route.name === 'country' && name === 'rankings');
      if (active) links[i].setAttribute('aria-current', 'page');
      else links[i].removeAttribute('aria-current');
    }
  }

  function mount(node) {
    clearNode(view);
    append(view, node);
  }

  function afterMount(fn) {
    state.after.push(fn);
  }

  /* ------------------------------------------------------------------ */

  /* ------------------------------------------------------------------ */
  /* overview                                                            */
  /* ------------------------------------------------------------------ */

  var HOME_INDICATORS = ['population', 'gdp', 'gdpPerCapita', 'lifeExpectancy', 'landArea', 'density'];

  function latestDataYear() {
    var max = null;
    state.indicators.forEach(function (ind) {
      (state.ranked[ind.key] || []).forEach(function (row) {
        if (row.year && (!max || row.year > max)) max = row.year;
      });
    });
    return max;
  }

  function uniqueRegions() {
    var seen = Object.create(null);
    var out = [];
    state.countries.forEach(function (c) {
      var r = c.region || 'Not stated';
      if (!seen[r]) { seen[r] = true; out.push(r); }
    });
    out.sort(function (a, b) {
      if (a === 'Not stated') return 1;
      if (b === 'Not stated') return -1;
      return a.localeCompare(b);
    });
    return out;
  }

  function homeIndicatorList(limit) {
    var picked = [];
    HOME_INDICATORS.forEach(function (key) {
      var ind = indicatorByKey(key);
      if (ind && picked.indexOf(ind) === -1) picked.push(ind);
    });
    state.indicators.forEach(function (ind) {
      if (picked.length < limit && picked.indexOf(ind) === -1) picked.push(ind);
    });
    return picked.slice(0, limit);
  }

  function statCell(label, value, note) {
    return el('div', { class: 'statstrip__cell' },
      el('p', { class: 'statstrip__label' }, label),
      el('p', { class: 'statstrip__value' }, value, note ? el('small', null, note) : null)
    );
  }

  function leaderCard(ind) {
    var rows = (state.ranked[ind.key] || []).slice(0, 6);
    var max = rows.length ? rows[0].value : 1;
    var body = el('div', { class: 'leader' });
    rows.forEach(function (row, i) {
      body.appendChild(el('a', { class: 'leader__row', href: '#/country/' + row.iso3 },
        el('span', { class: 'leader__rank' }, String(i + 1)),
        el('span', { class: 'leader__name' }, row.name),
        el('span', { class: 'leader__value' }, formatValue(row.value, ind)),
        el('span', { class: 'leader__bar' }, el('span', { style: 'width:' + Math.max(4, (row.value / max) * 100).toFixed(1) + '%' }))
      ));
    });
    if (!rows.length) body.appendChild(el('p', { class: 'chart-empty' }, 'No published values for this indicator yet.'));
    var PHRASES = {
      population: 'Most populous',
      gdp: 'Largest economy',
      gdpPerCapita: 'Highest income per person',
      lifeExpectancy: 'Longest lives',
      landArea: 'Largest by land area',
      density: 'Most densely settled',
      fertility: 'Highest fertility',
      urbanShare: 'Most urban',
      unemployment: 'Highest unemployment',
      co2PerCapita: 'Highest emissions per person'
    };
    var title = PHRASES[ind.key] || ((ind.higherIsBetter === false ? 'Lowest ' : 'Highest ') + ind.label);
    return el('section', { class: 'card card__pad' },
      el('div', { class: 'card__head' },
        el('h3', null, title),
        el('a', { href: '#/rankings?ind=' + encodeURIComponent(ind.key) }, 'Full ranking')
      ),
      body,
      el('p', { class: 'tiny muted', style: 'margin:10px 0 0' },
        (rows.length ? 'Source: ' + sourceName(rows[0].source) + '. ' : '') +
        'Each figure is the latest year that place published; the year is printed on the country page and in the full ranking.')
    );
  }

  function regionShareCard() {
    if (!indicatorByKey('population')) return null;
    var totals = Object.create(null);
    var sum = 0;
    state.countries.forEach(function (c) {
      var cell = c.indicators.population;
      if (!cell || typeof cell.value !== 'number') return;
      var r = c.region || 'Not stated';
      totals[r] = (totals[r] || 0) + cell.value;
      sum += cell.value;
    });
    var rows = Object.keys(totals).map(function (r) { return { region: r, value: totals[r] }; })
      .sort(function (a, b) { return b.value - a.value; }).slice(0, 8);
    if (!rows.length || !sum) return null;
    var max = rows[0].value;
    var body = el('div', { class: 'regionbars' });
    rows.forEach(function (r) {
      body.appendChild(el('div', { class: 'regionbar' },
        el('span', { class: 'regionbar__name' }, r.region),
        el('span', { class: 'regionbar__track' }, el('span', { class: 'regionbar__fill', style: 'width:' + ((r.value / max) * 100).toFixed(1) + '%' })),
        el('span', { class: 'regionbar__val' }, compact(r.value) + ' · ' + one((r.value / sum) * 100) + '%')
      ));
    });
    return el('section', { class: 'card card__pad' },
      el('div', { class: 'card__head' }, el('h3', null, 'Where the people are')),
      body,
      el('p', { class: 'tiny muted', style: 'margin:10px 0 0' },
        'Reported population summed by region. Places with no published population are left out of both the sum and the share.')
    );
  }

  function indexCard() {
    var groups = Object.create(null);
    state.countries.forEach(function (c) {
      var letter = normalizeText(c.name).charAt(0).toUpperCase();
      if (!/^[A-Z]$/.test(letter)) letter = '#';
      (groups[letter] = groups[letter] || []).push(c);
    });
    var letters = Object.keys(groups).sort();
    var body = el('div', { class: 'atoz' });
    letters.forEach(function (letter) {
      body.appendChild(el('div', { class: 'atoz__row' },
        el('span', { class: 'atoz__letter', 'aria-hidden': 'true' }, letter),
        el('span', { class: 'atoz__links' }, groups[letter].map(function (c, i) {
          return [i ? el('span', { class: 'atoz__sep', 'aria-hidden': 'true' }, '·') : null,
            el('a', { href: '#/country/' + c.iso3 }, c.name)];
        }))
      ));
    });
    return el('details', { class: 'card card__pad atoz-wrap' },
      el('summary', null, 'A–Z index · all ' + state.countries.length + ' places'),
      body
    );
  }

  function overviewScreen() {
    var places = state.countries.length;
    var year = latestDataYear();
    var sources = (state.meta && state.meta.sources) || [];

    var strip = el('div', { class: 'statstrip' },
      statCell('Places', String(places), 'economies and territories'),
      statCell('Indicators', String(state.indicators.length), 'population, output, land, health'),
      statCell('Latest value', year ? String(year) : '—', 'newest year in the data'),
      statCell('Publishers', String(sources.length), 'each figure names its own')
    );

    var cards = el('div', { class: 'homegrid' });
    homeIndicatorList(3).forEach(function (ind) { cards.appendChild(leaderCard(ind)); });

    var hero = el('section', { class: 'hero' },
      el('div', { class: 'wrap' },
      el('div', { class: 'hero__grid' },
        el('div', null,
          el('p', { class: 'eyebrow' }, 'An offline almanac of national statistics'),
          el('h1', { tabindex: '-1' }, 'The world, in figures that ', el('em', null, 'name their source'), '.'),
          el('p', { class: 'lede' }, places + ' places, ' + state.indicators.length + ' indicators, one rule: every number carries the year it was measured and the institution that published it. Nothing here is modelled by us, and nothing is fetched when you open the page.'),
          el('p', null,
            el('a', { class: 'btn btn--accent', href: '#/rankings' }, 'Rank the world'),
            ' ',
            el('a', { class: 'btn', href: '#/compare' }, 'Compare countries')
          )
        ),
        el('section', { class: 'hero__aside', 'aria-label': 'How to read a figure' },
          el('p', { class: 'eyebrow' }, 'How to read a figure'),
          el('p', null, el('strong', null, 'Value. '), 'The published number, rounded for reading. The exact figure sits in the cell tooltip and in the data table under each chart.'),
          el('p', null, el('strong', null, 'Year. '), 'The year that number describes. Years differ between places and indicators, so Nationary prints the year beside every value instead of implying one global snapshot.'),
          el('p', null, el('strong', null, 'Source. '), 'The publisher and dataset the figure came from. The Method page lists every source with the date it was retrieved.')
        )
      )
      ),
      el('div', { class: 'wrap' }, strip)
    );

    var twoUp = el('div', { class: 'homegrid' },
      regionShareCard() || el('div'),
      el('section', { class: 'card card__pad' },
        el('div', { class: 'card__head' }, el('h3', null, 'Start anywhere')),
        el('p', { class: 'small muted' }, 'Search a country by name or ISO code in the bar above, or jump straight into a ranking:'),
        el('ul', { class: 'small', style: 'margin:0 0 12px;padding-left:1.1em' },
          state.indicators.slice(0, 4).map(function (ind) {
            return el('li', null, el('a', { href: '#/rankings?ind=' + encodeURIComponent(ind.key) }, ind.label));
          })
        ),
        el('p', { class: 'tiny muted', style: 'margin:0' }, 'Press / anywhere on the page to jump to search.')
      )
    );

    return frag([
      hero,
      el('div', { class: 'wrap' },
        el('section', { class: 'section' },
          el('div', { class: 'section__head' },
            el('div', null,
              el('h2', null, 'The extremes, this edition'),
              el('p', { class: 'muted small' }, 'The top of each ranking, as published. Tap a name for its full country page.')
            )
          ),
          cards
        ),
        el('section', { class: 'section' }, twoUp),
        el('section', { class: 'section' },
          el('div', { class: 'section__head' },
            el('div', null,
              el('h2', null, 'The whole index'),
              el('p', { class: 'muted small' }, 'Every place in the almanac, from Afghanistan to Zimbabwe.')
            )
          ),
          indexCard()
        ),
        el('section', { class: 'section' },
          el('div', { class: 'card card__pad' },
            el('h3', null, 'What Nationary will not do'),
            el('p', { class: 'small', style: 'margin-bottom:0' },
              'It will not invent a figure for a missing year, splice two publishers into one trend, or rank a place on a number that was never published. Where a value is missing the table says so with a dash, and the count of places actually ranked is printed above every table.')
          )
        )
      )
    ]);
  }

  /* ------------------------------------------------------------------ */
  /* rankings                                                            */
  /* ------------------------------------------------------------------ */

  function clampPage(page, pages) {
    var p = parseInt(page, 10);
    if (!isFinite(p) || p < 1) p = 1;
    if (pages > 0 && p > pages) p = pages;
    return p;
  }

  function selectField(id, label, options, value, onChange, flex) {
    var select = el('select', { id: id, onchange: onChange });
    options.forEach(function (opt) {
      var o = el('option', { value: opt.value }, opt.label);
      if (String(opt.value) === String(value)) o.selected = true;
      select.appendChild(o);
    });
    return el('div', { class: 'field', style: flex || null },
      el('label', { for: id }, label),
      select
    );
  }

  function rankingsScreen(route) {
    var query = route.query || {};
    var ind = indicatorByKey(query.ind) || state.indicators[0];
    var regions = uniqueRegions();
    var region = query.region && (query.region === 'all' || regions.indexOf(query.region) > -1) ? query.region : 'all';
    var defaultSort = ind.higherIsBetter === false ? 'asc' : 'desc';
    var sort = query.sort === 'asc' ? 'asc' : query.sort === 'desc' ? 'desc' : defaultSort;

    var rows = (state.ranked[ind.key] || []).filter(function (r) {
      if (region === 'all') return true;
      var c = state.byIso3[r.iso3];
      return c && (c.region || 'Not stated') === region;
    });
    rows = rows.slice().sort(function (a, b) { return sort === 'asc' ? a.value - b.value : b.value - a.value; });
    rows.forEach(function (r, i) { r.position = i + 1; });

    var pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    var page = clampPage(query.page, pages);
    var start = (page - 1) * PAGE_SIZE;
    var pageRows = rows.slice(start, start + PAGE_SIZE);
    var max = rows.length ? Math.max.apply(null, rows.map(function (r) { return r.value; })) : 1;

    function go(patch) {
      var next = { ind: ind.key, region: region, sort: sort, page: page };
      Object.keys(patch).forEach(function (k) { next[k] = patch[k]; });
      NA.router.navigate('rankings', {}, next);
    }

    var controls = el('div', { class: 'controls' },
      selectField('rk-ind', 'Indicator', state.indicators.map(function (i) {
        return { value: i.key, label: i.label + (i.unit ? ' · ' + i.unit : '') };
      }), ind.key, function (ev) { go({ ind: ev.target.value, page: 1 }); }),
      selectField('rk-region', 'Region', [{ value: 'all', label: 'Every region' }].concat(regions.map(function (r) {
        return { value: r, label: r };
      })), region, function (ev) { go({ region: ev.target.value, page: 1 }); }),
      selectField('rk-sort', 'Order', [
        { value: 'desc', label: 'Highest first' },
        { value: 'asc', label: 'Lowest first' }
      ], sort, function (ev) { go({ sort: ev.target.value, page: 1 }); }),
      selectField('rk-jump', 'Jump to a country', [{ value: '', label: 'A country…' }].concat(state.countries.map(function (c) {
        return { value: c.iso3, label: c.name };
      })), '', function (ev) { if (ev.target.value) openCountry(ev.target.value); }, 'flex:0 1 170px')
    );

    var caption = ind.label + (ind.unit ? ' · ' + ind.unit : '') +
      ' — ranked ' + (sort === 'asc' ? 'lowest first' : 'highest first') +
      ' among the ' + rows.length + ' places with a published value' +
      (region === 'all' ? '' : ' in ' + region) +
      '. Each value comes from the latest year that place published; years differ.';

    var head = el('tr', null,
      el('th', { scope: 'col', class: 'rankcell' }, 'Rank'),
      el('th', { scope: 'col' }, 'Place'),
      el('th', { scope: 'col', class: 'barcell' }, el('span', { class: 'visually-hidden' }, 'Relative size')),
      el('th', { scope: 'col', class: 'n' }, 'Value', el('span', { class: 'unit-hint' }, unitLabel(ind))),
      el('th', { scope: 'col', class: 'col-year' }, 'Year'),
      el('th', { scope: 'col', class: 'col-source' }, 'Source'),
      el('th', { scope: 'col', class: 'col-add' }, el('span', { class: 'visually-hidden' }, 'Compare'))
    );

    var tbody = el('tbody');
    pageRows.forEach(function (row) {
      var c = state.byIso3[row.iso3];
      var cell = c && c.indicators[ind.key];
      var inCompare = state.compare.indexOf(row.iso3) > -1;
      tbody.appendChild(el('tr', null,
        el('td', { class: 'rankcell' }, String(row.position)),
        el('th', { scope: 'row' },
          el('a', { class: 'countrylink', href: '#/country/' + row.iso3 },
            el('span', { class: 'flagdot', 'aria-hidden': 'true' }),
            row.name
          )
        ),
        el('td', { class: 'barcell' },
          el('span', { class: 'barcell__track' },
            el('span', { class: 'barcell__fill', style: 'width:' + Math.max(2, (row.value / max) * 100).toFixed(1) + '%;background:' + (inCompare ? '#a8431a' : '#0b5754') })
          )
        ),
        el('td', { class: 'n valuecell', title: formatExact(row.value, ind) }, formatValue(row.value, ind)),
        el('td', { class: 'col-year num' }, row.year ? String(row.year) : '—'),
        el('td', { class: 'col-source src', title: sourceName(cell && cell.source) }, sourceShort(cell && cell.source)),
        el('td', { class: 'col-add' },
          el('button', {
            type: 'button', class: 'btn btn--sm', 'aria-pressed': inCompare ? 'true' : 'false',
            'aria-label': (inCompare ? 'Remove ' : 'Add ') + row.name + (inCompare ? ' from' : ' to') + ' the comparison',
            onclick: function () { toggleCompare(row.iso3); }
          }, inCompare ? 'In compare' : '+ Compare')
        )
      ));
    });

    if (!pageRows.length) {
      tbody.appendChild(el('tr', null,
        el('td', { colspan: '7' },
          el('p', { class: 'small muted', style: 'margin:0' },
            'No place in this filter has a published ' + ind.label + ' value. Try another region or indicator.')
        )
      ));
    }

    var table = el('table', { class: 'data' },
      el('caption', null, caption),
      el('thead', null, head),
      tbody
    );

    var pager = el('div', { class: 'pager' },
      el('p', { class: 'pager__info', 'aria-live': 'polite' },
        rows.length ? 'Showing ' + (start + 1) + '–' + Math.min(start + PAGE_SIZE, rows.length) + ' of ' + rows.length : 'Nothing to page through'),
      el('div', { class: 'pager__buttons' },
        el('button', { type: 'button', class: 'btn btn--sm', disabled: page <= 1, onclick: function () { go({ page: 1 }); }, 'aria-label': 'First page' }, '«'),
        el('button', { type: 'button', class: 'btn btn--sm', disabled: page <= 1, onclick: function () { go({ page: page - 1 }); } }, 'Previous'),
        el('span', { class: 'pager__page' }, 'Page ' + page + ' of ' + pages),
        el('button', { type: 'button', class: 'btn btn--sm', disabled: page >= pages, onclick: function () { go({ page: page + 1 }); } }, 'Next'),
        el('button', { type: 'button', class: 'btn btn--sm', disabled: page >= pages, onclick: function () { go({ page: pages }); }, 'aria-label': 'Last page' }, '»')
      )
    );

    return el('div', { class: 'wrap' },
      el('section', { class: 'pagehead' },
        el('p', { class: 'eyebrow' }, 'Rankings'),
        el('div', { class: 'pagehead__row' },
          el('div', null,
            el('h1', { tabindex: '-1' }, ind.label, ' by place'),
            el('p', { class: 'lede' }, ind.description || 'Every place with a published value for this indicator, ordered as you choose.')
          ),
          el('p', { class: 'small muted', style: 'margin:0;max-width:32ch' },
            ind.label + ' · ' + directionLabel(ind) + (ind.defaultYear ? ' · reference year ' + ind.defaultYear : ''))
        )
      ),
      controls,
      rows.length ? el('div', { class: 'tablewrap' }, table) : el('div', { class: 'empty', style: 'margin-top:0' },
        el('h2', null, 'Nothing to rank here'),
        el('p', null, 'No place in this filter has a published value for ' + ind.label + '. Choose another region, another indicator, or open a single country page to see what it does publish.')
      ),
      pager
    );
  }

  /* ------------------------------------------------------------------ */
  /* compare                                                             */
  /* ------------------------------------------------------------------ */

  function toggleCompare(iso3) {
    var at = state.compare.indexOf(iso3);
    if (at > -1) state.compare.splice(at, 1);
    else if (state.compare.length < MAX_COMPARE) state.compare.push(iso3);
    var indKey = state.route && state.route.query ? state.route.query.ind || '' : '';
    NA.router.navigate('compare', {}, { c: state.compare.join(','), ind: indKey });
  }

  function compareScreen(route) {
    var q = route.query || {};
    var selected = [];
    String(q.c || '').split(',').forEach(function (code) {
      var c = countryByCode(code);
      if (c && selected.indexOf(c) === -1 && selected.length < MAX_COMPARE) selected.push(c);
    });
    state.compare = selected.map(function (c) { return c.iso3; });
    var ind = indicatorByKey(q.ind) || indicatorByKey('population') || state.indicators[0];

    function go(patch) {
      var next = { c: state.compare.join(','), ind: ind.key };
      Object.keys(patch).forEach(function (k) { next[k] = patch[k]; });
      NA.router.navigate('compare', {}, next);
    }

    var addSelect = el('select', { id: 'cmp-add', 'aria-label': 'Country to add' },
      el('option', { value: '' }, 'Choose a country…'),
      state.countries.map(function (c) { return el('option', { value: c.iso3 }, c.name + ' · ' + c.iso3); })
    );

    var chips = el('ul', { class: 'chips' });
    selected.forEach(function (c, i) {
      chips.appendChild(el('li', { class: 'chip', style: 'border-color:' + SERIES_COLORS[i] },
        el('span', { class: 'chip__dot', style: 'background:' + SERIES_COLORS[i] }),
        el('span', null, c.name),
        el('button', {
          type: 'button', 'aria-label': 'Remove ' + c.name + ' from the comparison',
          onclick: function () { go({ c: state.compare.filter(function (x) { return x !== c.iso3; }).join(',') }); }
        }, '×')
      ));
    });

    var controls = el('div', { class: 'controls' },
      el('div', { class: 'field', style: 'flex:2 1 240px' },
        el('label', { for: 'cmp-add' }, 'Add a country (up to ' + MAX_COMPARE + ')'),
        el('div', { class: 'picker' },
          addSelect,
          el('button', {
            type: 'button', class: 'btn btn--solid', disabled: selected.length >= MAX_COMPARE,
            onclick: function () {
              var v = addSelect.value;
              if (v && selected.length < MAX_COMPARE) {
                go({ c: selected.map(function (c) { return c.iso3; }).concat([v]).join(',') });
              }
            }
          }, 'Add')
        )
      ),
      selectField('cmp-ind', 'Indicator to chart', state.indicators.map(function (i) {
        return { value: i.key, label: i.label + (i.unit ? ' · ' + i.unit : '') };
      }), ind.key, function (ev) { go({ ind: ev.target.value }); }),
      el('div', { class: 'field', style: 'flex:0 0 auto' },
        el('label', null, 'Reset'),
        el('button', { type: 'button', class: 'btn', onclick: function () { NA.router.navigate('compare', {}, {}); } }, 'Clear all')
      ),
      el('p', { class: 'controls__note' }, 'Two to four countries. The bar chart compares one indicator at one moment; a line chart appears only when the publisher released a year series for the countries selected.')
    );

    var content;
    if (selected.length < 2) {
      content = el('div', { class: 'empty', style: 'margin-top:8px' },
        el('h2', null, selected.length ? 'One more country to go' : 'Pick two countries to compare'),
        el('p', null, 'Choose a country above, or start from one of these pairs:'),
        el('p', null,
          el('a', { class: 'btn btn--sm', href: '#/compare?c=USA,CHN&ind=population' }, 'United States and China'),
          ' ',
          el('a', { class: 'btn btn--sm', href: '#/compare?c=NOR,SGP&ind=gdpPerCapita' }, 'Norway and Singapore'),
          ' ',
          el('a', { class: 'btn btn--sm', href: '#/compare?c=BRA,IND,NGA&ind=population' }, 'Brazil, India and Nigeria')
        )
      );
    } else {
      var barRows = selected.map(function (c, i) {
        var cell = c.indicators[ind.key];
        return {
          label: c.name,
          value: cell && typeof cell.value === 'number' ? cell.value : null,
          color: SERIES_COLORS[i]
        };
      });
      var stat = state.stats[ind.key];
      if (stat && stat.median !== null) {
        barRows.push({ label: 'Median of ' + stat.count + ' places', value: stat.median, color: '#8d9a98' });
      }
      barRows = barRows.filter(function (r) { return r.value !== null; });

      var barHost = el('div', { class: 'chart' });
      var barCard = el('section', { class: 'card card__pad' },
        el('div', { class: 'card__head' },
          el('h2', null, ind.label + ' by country'),
          el('span', { class: 'tag' }, unitLabel(ind) || 'index')
        ),
        barHost,
        el('p', { class: 'chart__caption' },
          'Latest published year for each country. Bars are scaled to the largest value shown; the grey bar is the median across every place with a value, not an average of the countries selected.')
      );

      var series = selected.map(function (c, i) {
        var cell = c.indicators[ind.key];
        return { label: c.name, color: SERIES_COLORS[i], points: cell && Array.isArray(cell.series) ? cell.series : [] };
      }).filter(function (s) { return s.points.length > 1; });
      var lineHost = el('div', { class: 'chart' });
      var lineCard = el('section', { class: 'card card__pad' },
        el('div', { class: 'card__head' }, el('h2', null, ind.label + ' over time')),
        series.length ? lineHost : el('p', { class: 'chart-empty' },
          'This publisher releases a single latest value for ' + ind.label + ', with no year series, so there is no honest trend line to draw. Compare places at one point in time above, or choose an indicator whose source publishes a series.'),
        series.length ? el('p', { class: 'chart__caption' }, 'Only countries with a published series for this indicator appear. Gaps are gaps in the source, not zeros.') : null
      );

      var matrixHead = el('tr', null,
        el('th', { scope: 'col' }, 'Indicator'),
        selected.map(function (c) { return el('th', { scope: 'col', class: 'n' }, c.name, el('span', { class: 'unit-hint' }, c.iso3)); })
      );
      var matrixBody = el('tbody');
      state.indicators.forEach(function (i2) {
        matrixBody.appendChild(el('tr', null,
          el('th', { scope: 'row' }, i2.label, el('span', { class: 'unit-hint' }, unitLabel(i2) || '—')),
          selected.map(function (c) {
            var cell = c.indicators[i2.key];
            var v = cell && typeof cell.value === 'number' ? cell.value : null;
            return el('td', {
              class: 'n',
              title: v === null ? 'No published value' : formatExact(v, i2) + ' (' + (cell.year || 'year not stated') + ')'
            },
              v === null ? '—' : formatValue(v, i2),
              el('span', { class: 'unit-hint' }, v === null ? 'no data' : String(cell.year || '—'))
            );
          })
        ));
      });

      content = frag([
        el('div', { class: 'compare-grid' }, barCard, lineCard),
        el('section', { class: 'section', style: 'margin-top:22px' },
          el('div', { class: 'section__head' },
            el('div', null,
              el('h2', null, 'The same countries, indicator by indicator'),
              el('p', { class: 'muted small' }, 'Values as published; the second line in each cell is the year. A dash means the publisher has no value for that country and indicator.')
            )
          ),
          el('div', { class: 'tablewrap tablewrap--scroll' },
            el('table', { class: 'data' },
              el('caption', null, 'Selected countries compared across all ' + state.indicators.length + ' indicators.'),
              el('thead', null, matrixHead),
              matrixBody
            )
          )
        )
      ]);

      afterMount(function () {
        charts.bars(barHost, {
          rows: barRows,
          format: function (v) { return formatValue(v, ind); },
          max: Math.max.apply(null, barRows.map(function (r) { return r.value; }).concat([1])),
          ariaLabel: ind.label + ' for ' + selected.map(function (c) { return c.name; }).join(', ')
        });
        if (series.length) {
          charts.line(lineHost, {
            series: series,
            format: function (v) { return formatValue(v, ind); },
            ariaLabel: ind.label + ' over time for ' + series.map(function (s) { return s.label; }).join(', ')
          });
        }
      });
    }

    return el('div', { class: 'wrap' },
      el('section', { class: 'pagehead' },
        el('p', { class: 'eyebrow' }, 'Comparison'),
        el('div', { class: 'pagehead__row' },
          el('div', null,
            el('h1', { tabindex: '-1' }, 'Compare countries'),
            el('p', { class: 'lede' }, 'Put two to four places side by side. Every cell keeps its own year and source; nothing is averaged across borders.')
          ),
          el('p', { class: 'small muted', style: 'margin:0' }, (MAX_COMPARE - selected.length) + ' of ' + MAX_COMPARE + ' slots free')
        )
      ),
      controls,
      chips,
      el('div', { class: 'section', style: 'margin-top:18px' }, content)
    );
  }

  /* ------------------------------------------------------------------ */
  /* country                                                             */
  /* ------------------------------------------------------------------ */

  function coordLabel(c) {
    if (typeof c.lat !== 'number' || typeof c.lon !== 'number') return '';
    var ns = c.lat >= 0 ? 'N' : 'S';
    var ew = c.lon >= 0 ? 'E' : 'W';
    return Math.abs(c.lat).toFixed(2) + '° ' + ns + ', ' + Math.abs(c.lon).toFixed(2) + '° ' + ew;
  }

  function factCard(c, ind) {
    var cell = c.indicators[ind.key];
    var value = cell && typeof cell.value === 'number' ? cell.value : null;
    var rank = rankOf(ind.key, c.iso3);
    var src = cell ? sourceById(cell.source) : null;
    return el('div', { class: 'fact' },
      el('p', { class: 'fact__label' }, ind.label),
      el('p', { class: 'fact__value', title: formatExact(value, ind) }, value === null ? '—' : formatValue(value, ind)),
      el('p', { class: 'fact__src' },
        value === null ? 'No published value for this place.' : [
          sourceShort(cell.source) || (src ? src.name : ''),
          cell.year ? String(cell.year) : 'year not stated',
          rank ? 'rank ' + rank.rank + ' of ' + rank.total : null
        ].filter(Boolean).join(' · ')
      )
    );
  }

  function countryScreen(route) {
    var c = countryByCode(route.params.code);
    if (!c) {
      return el('div', { class: 'wrap' },
        el('section', { class: 'empty' },
          el('h1', { tabindex: '-1' }, 'No such place in the index'),
          el('p', null, 'Nationary has no entry for “' + String(route.params.code || '') + '”. It may be an ISO code this edition does not cover, or a misspelling.'),
          el('p', null,
            el('a', { class: 'btn btn--solid', href: '#/' }, 'Back to the overview'),
            ' ',
            el('button', { class: 'btn', type: 'button', onclick: function () { document.getElementById('q').focus(); } }, 'Search countries'))
        )
      );
    }

    var q = route.query || {};
    var keyInd = indicatorByKey(q.ind) || indicatorByKey('population') || state.indicators[0];
    var facts = el('div', { class: 'factgrid' });
    homeIndicatorList(6).slice(0, 4).forEach(function (ind) { facts.appendChild(factCard(c, ind)); });

    var peersInRegion = state.countries.filter(function (x) { return x.region === c.region && x.iso3 !== c.iso3; });
    var peerRows = peersInRegion.map(function (x) {
      var p = x.indicators.population;
      return { country: x, value: p && typeof p.value === 'number' ? p.value : -1 };
    }).sort(function (a, b) { return b.value - a.value; }).slice(0, 6);

    afterMount(function () {
      var host = document.getElementById('cty-peers');
      if (!host) return;
      var pool = state.countries.filter(function (x) { return x.region === c.region && x.iso3 !== c.iso3; });
      var scopeLabel = c.region;
      if (pool.length < 3) {
        pool = state.countries.filter(function (x) { return x.iso3 !== c.iso3; });
        scopeLabel = 'the world';
      }
      var ranked = pool.map(function (x) {
        var cell = x.indicators[keyInd.key];
        return { country: x, value: cell && typeof cell.value === 'number' ? cell.value : null };
      }).filter(function (r) { return r.value !== null; })
        .sort(function (a, b) { return b.value - a.value; });
      var own = c.indicators[keyInd.key];
      var ownValue = own && typeof own.value === 'number' ? own.value : null;
      var rows = ranked.slice(0, 8).map(function (r) {
        return { label: r.country.name, value: r.value, color: r.country.iso3 === c.iso3 ? '#a8431a' : '#0b5754' };
      });
      if (ownValue !== null && !rows.some(function (r) { return r.label === c.name; })) {
        rows.push({ label: c.name, value: ownValue, color: '#a8431a' });
      }
      charts.bars(host, {
        rows: rows,
        format: function (v) { return formatValue(v, keyInd); },
        max: rows.length ? Math.max.apply(null, rows.map(function (r) { return r.value; })) : 1,
        ariaLabel: keyInd.label + ' in ' + (scopeLabel || 'the world') + ', with ' + c.name + ' highlighted'
      });
      var cap = document.getElementById('cty-peers-caption');
      if (cap) {
        cap.textContent = 'The largest published ' + keyInd.label + ' values in ' + (scopeLabel || 'the world') +
          ', with ' + c.name + ' highlighted. Bars are scaled to the largest value shown.';
      }
    });

    var compareRow = el('div', { class: 'section', style: 'margin-top:22px' },
      el('div', { class: 'card card__pad' },
        el('div', { class: 'card__head' },
          el('h2', null, 'How ' + c.name + ' compares'),
          selectField('cty-ind', 'Indicator', state.indicators.map(function (i) {
            return { value: i.key, label: i.label };
          }), keyInd.key, function (ev) {
            NA.router.navigate('country', { code: c.iso3 }, { ind: ev.target.value });
          }, 'flex:0 0 auto;min-width:170px')
        ),
        el('div', { class: 'chart', id: 'cty-peers' }),
        el('p', { class: 'chart__caption', id: 'cty-peers-caption' },
          'The largest published values in this region, with ' + c.name + ' highlighted.')
      )
    );

    var peerTable = el('div', { class: 'tablewrap' },
      el('table', { class: 'data' },
        el('caption', null, 'Neighbours in ' + (c.region || 'the same region') + ', ordered by population.'),
        el('thead', null, el('tr', null,
          el('th', { scope: 'col' }, 'Place'),
          el('th', { scope: 'col', class: 'n' }, 'Population'),
          el('th', { scope: 'col', class: 'n' }, 'GDP per person')
        )),
        el('tbody', null, peerRows.map(function (row) {
          var p = row.country.indicators.population;
          var g = row.country.indicators.gdpPerCapita;
          return el('tr', null,
            el('th', { scope: 'row' }, el('a', { class: 'countrylink', href: '#/country/' + row.country.iso3 }, row.country.name)),
            el('td', { class: 'n' }, p && typeof p.value === 'number' ? formatValue(p.value, indicatorByKey('population')) : '—'),
            el('td', { class: 'n' }, g && typeof g.value === 'number' ? formatValue(g.value, indicatorByKey('gdpPerCapita')) : '—')
          );
        }))
      )
    );

    var statTable = el('div', { class: 'tablewrap' },
      el('table', { class: 'data' },
        el('caption', null, 'Every indicator Nationary holds for ' + c.name + '. Value, year and source appear on every row; a dash means the publisher has no value.'),
        el('thead', null, el('tr', null,
          el('th', { scope: 'col' }, 'Indicator'),
          el('th', { scope: 'col', class: 'n' }, 'Value'),
          el('th', { scope: 'col', class: 'col-year' }, 'Year'),
          el('th', { scope: 'col', class: 'col-year' }, 'Rank'),
          el('th', { scope: 'col', class: 'col-source' }, 'Source')
        )),
        el('tbody', null, state.indicators.map(function (ind) {
          var cell = c.indicators[ind.key];
          var v = cell && typeof cell.value === 'number' ? cell.value : null;
          var rank = rankOf(ind.key, c.iso3);
          return el('tr', null,
            el('th', { scope: 'row' },
              el('a', { href: '#/rankings?ind=' + encodeURIComponent(ind.key) }, ind.label),
              el('span', { class: 'unit-hint' }, [unitLabel(ind), ind.description].filter(Boolean).join(' · ').slice(0, 96))
            ),
            el('td', { class: 'n valuecell', title: formatExact(v, ind) }, v === null ? '—' : formatValue(v, ind)),
            el('td', { class: 'col-year num' }, cell && cell.year ? String(cell.year) : '—'),
            el('td', { class: 'col-year num' }, rank ? '#' + rank.rank : '—'),
            el('td', { class: 'col-source src', title: cell ? sourceName(cell.source) : '' }, cell ? sourceShort(cell.source) : '—')
          );
        }))
      )
    );

    var seriesKey = null;
    if (q.hist && indicatorByKey(q.hist)) {
      var wanted = c.indicators[q.hist];
      if (wanted && Array.isArray(wanted.series) && wanted.series.length > 1) seriesKey = q.hist;
    }
    if (!seriesKey) {
      state.indicators.forEach(function (ind) {
        var cell = c.indicators[ind.key];
        if (!seriesKey && cell && Array.isArray(cell.series) && cell.series.length > 1) seriesKey = ind.key;
      });
    }

    var historySection = null;
    if (seriesKey) {
      var histInd = indicatorByKey(seriesKey);
      var histCell = c.indicators[seriesKey];
      var pts = (histCell.series || []).filter(function (p) { return p && p.value !== null && isFinite(p.value); });
      historySection = el('section', { class: 'section' },
        el('div', { class: 'section__head' },
          el('div', null,
            el('h2', null, histInd.label + ' over time'),
            el('p', { class: 'muted small' }, 'The year series this publisher released for ' + c.name + '. A gap is a year with no published value, never a zero.')
          )
        ),
        el('div', { class: 'card card__pad' }, el('div', { class: 'chart', id: 'cty-history' }))
      );
      afterMount(function () {
        var host = document.getElementById('cty-history');
        if (!host) return;
        charts.line(host, {
          series: [{ label: c.name, color: '#a8431a', points: pts }],
          format: function (v) { return formatValue(v, histInd); },
          ariaLabel: histInd.label + ' in ' + c.name + ' over time',
          hideLegend: true
        });
      });
    }

    var header = el('div', { class: 'countryhead' },
      el('div', null,
        el('p', { class: 'eyebrow' }, c.region || 'Country'),
        el('h1', { tabindex: '-1' }, c.name),
        el('p', { class: 'lede' },
          'ISO ' + c.iso3 + (c.iso2 ? ' · ' + c.iso2 : '') +
          (c.capital ? ' · capital ' + c.capital : '') +
          (coordLabel(c) ? ' · ' + coordLabel(c) : '')),
        el('div', { class: 'countryhead__meta' },
          c.subregion ? el('span', { class: 'tag tag--teal' }, c.subregion) : null,
          el('span', { class: 'tag' }, c.iso3),
          el('a', {
            class: 'btn btn--sm',
            href: '#/compare?c=' + c.iso3 + (peerRows[0] ? ',' + peerRows[0].country.iso3 : '') + '&ind=' + encodeURIComponent(keyInd.key)
          }, 'Compare ' + c.name)
        )
      ),
      selectField('cty-switch', 'Switch country', state.countries.map(function (x) {
        return { value: x.iso3, label: x.name };
      }), c.iso3, function (ev) {
        if (ev.target.value) NA.router.navigate('country', { code: ev.target.value });
      }, 'min-width:200px;flex:0 0 auto')
    );

    return el('div', { class: 'wrap' },
      el('section', { class: 'pagehead' }, header),
      facts,
      historySection,
      compareRow,
      el('section', { class: 'section' },
        el('div', { class: 'section__head' },
          el('div', null,
            el('h2', null, 'Every figure, with its year and source'),
            el('p', { class: 'muted small' }, 'The numbers behind the cards above, plus the indicators that did not fit. Ranks are among all ' + state.countries.length + ' places in the index.')
          )
        ),
        statTable
      ),
      el('section', { class: 'section' },
        el('div', { class: 'section__head' },
          el('div', null,
            el('h2', null, 'Nearby, and not so nearby'),
            el('p', { class: 'muted small' }, 'Places that share ' + c.name + '’s region, ordered by population.')
          )
        ),
        peerTable
      )
    );
  }
  /* method                                                              */
  /* ------------------------------------------------------------------ */

  function methodScreen() {
    var sources = (state.meta && state.meta.sources) || [];
    var stamp = (state.meta && state.meta.generated) || 'not stated';
    var year = latestDataYear();

    var sourceCards = sources.map(function (s) {
      return el('div', { class: 'sourcecard' },
        el('div', { class: 'sourcecard__name' }, s.name || s.id),
        s.url ? el('a', { href: s.url, rel: 'noopener noreferrer', target: '_blank' }, s.url) : null,
        el('p', { class: 'tiny muted', style: 'margin:4px 0 0' },
          'Retrieved ' + (s.retrieved || 'date not stated') + ' · identifier ' + s.id)
      );
    });

    var indTable = el('div', { class: 'tablewrap tablewrap--scroll' },
      el('table', { class: 'data' },
        el('caption', null, 'Indicators in this edition. “Direction” says which end of the ranking is usually the better outcome; “neutral” means neither end is better, only different.'),
        el('thead', null, el('tr', null,
          el('th', { scope: 'col' }, 'Indicator'),
          el('th', { scope: 'col' }, 'Unit'),
          el('th', { scope: 'col' }, 'Direction'),
          el('th', { scope: 'col' }, 'Reference year'),
          el('th', { scope: 'col' }, 'What it measures')
        )),
        el('tbody', null, state.indicators.map(function (ind) {
          return el('tr', null,
            el('th', { scope: 'row' }, ind.label),
            el('td', { class: 'small' }, unitLabel(ind) || '—'),
            el('td', { class: 'small' }, directionLabel(ind)),
            el('td', { class: 'num' }, ind.defaultYear ? String(ind.defaultYear) : '—'),
            el('td', { class: 'small' }, ind.description || '—')
          );
        }))
      )
    );

    return el('div', { class: 'wrap prose' },
      el('section', { class: 'pagehead' },
        el('p', { class: 'eyebrow' }, 'Method'),
        el('h1', { tabindex: '-1' }, 'Where these numbers come from'),
        el('p', { class: 'lede' }, 'Nationary is a reader, not a model. It repeats published figures, keeps their year and their publisher attached, and prints a dash where the publisher has nothing.')
      ),
      el('h2', null, 'The rule'),
      el('p', null, 'Every cell in this site is a value that some institution published for a country and a year. Nationary does not interpolate, extrapolate, average across publishers or fill a missing year with a neighbouring one. If a figure is absent in the source, the table shows a dash; if a year is absent, it shows “—”; and every chart is drawn only from points that exist.'),
      el('p', null, 'That rule makes some screens look incomplete, and that is the honest result: a gap in the published record is information too.'),
      el('h2', null, 'Sources'),
      el('p', { class: 'small muted' }, 'This edition was assembled on ' + stamp + ' from the publishers below. Each source id appears on the indicator records inside the data file, and the country pages print the publisher name beside every figure.'),
      frag(sourceCards),
      el('h2', null, 'Indicators'),
      indTable,
      el('h2', null, 'Missing values, differing years and what a rank means'),
      el('ul', null,
        el('li', null, 'A dash is a missing published value, never a zero. Rankings skip those places and print how many places were actually ranked, so “12 of 214” is always visible in the table caption.'),
        el('li', null, 'A year is the reference year of that value for that place. Countries report on different schedules, so two cells side by side may describe different years. The year is never hidden: it is a column in every table and a line under every fact card.'),
        el('li', null, 'A rank is the position among the places with a published value for that indicator, in the order you chose. It is a position in this file, not a judgement, and it changes when the filter changes.'),
        el('li', null, 'Where an indicator is marked “lower is better”, the default order is ascending, so the ranking opens on the strongest performers rather than the largest numbers.')
      ),
      el('h2', null, 'What is not here'),
      el('ul', null,
        el('li', null, 'No projections, forecasts or modelled estimates of Nationary’s own.'),
        el('li', null, 'No composite scores, indices or “happiness” arithmetic invented for this site.'),
        el('li', null, 'No live feeds. The data file is dated ' + stamp + ' and this page reports that date rather than pretending to be current.'),
        el('li', null, 'No ranking of places with no published value, and no silent substitution of a regional total for a country.')
      ),
      el('h2', null, 'Regions, income groups and other groupings'),
      el('p', null, 'Region and subregion labels come with the source records. Where a place has no region, it is grouped as “Not stated” and can be filtered like any other group. Nationary does not infer a region from geography, and does not treat a group label as a claim about governance.'),
      el('h2', null, 'Privacy, offline use and the network'),
      el('p', null, 'The whole almanac is a folder of static files: HTML, one stylesheet, three scripts and the data. Opening it makes no requests to any other origin; there is no analytics, no font server, no CDN and no cookie. The only outbound links on the site are the citations on this page, and they open only when you tap them.'),
      el('h2', null, 'Reuse'),
      el('p', null, 'The code of this site is MIT licensed. The figures are not Nationary’s to license: they remain the published work of the institutions named above, and are reproduced here with attribution for reading and comparison. Check each publisher’s terms before redistributing them elsewhere.'),
      el('h2', null, 'Edition stamp'),
      el('dl', { class: 'edition' },
        el('dt', null, 'Data generated'), el('dd', null, stamp),
        el('dt', null, 'Places'), el('dd', null, String(state.countries.length)),
        el('dt', null, 'Indicators'), el('dd', null, String(state.indicators.length)),
        el('dt', null, 'Publishers'), el('dd', null, String(sources.length)),
        el('dt', null, 'Latest reference year'), el('dd', null, year ? String(year) : '—'),
        el('dt', null, 'Schema'), el('dd', null, String((state.meta && state.meta.schema) || 1))
      ),
      el('p', { class: 'tiny muted' }, 'Built as static files. If a figure here disagrees with its publisher, the publisher is right; correct the data file and rebuild.')
    );
  }

  /* ------------------------------------------------------------------ */
  /* dispatch and boot                                                   */
  /* ------------------------------------------------------------------ */

  function failureScreen(err) {
    return el('div', { class: 'wrap' },
      el('section', { class: 'empty' },
        el('h1', { tabindex: '-1' }, 'This screen could not be drawn'),
        el('p', null, 'The data loaded, but something in this view failed. Nothing was sent anywhere and no data was changed.'),
        el('p', { class: 'small muted' }, el('code', null, err && err.message ? err.message : String(err))),
        el('p', null, el('a', { class: 'btn btn--solid', href: '#/' }, 'Back to the overview'))
      )
    );
  }

  function updateStamp() {
    var node = document.getElementById('data-stamp');
    if (!node) return;
    if (!state.loaded) {
      node.textContent = state.error ? 'Data file unavailable in this copy.' : 'Loading data stamp…';
      return;
    }
    var year = latestDataYear();
    node.textContent = 'Edition ' + ((state.meta && state.meta.generated) || 'undated') +
      ' · ' + state.countries.length + ' places · ' + state.indicators.length + ' indicators' +
      (year ? ' · latest year ' + year : '');
  }

  function afterRender(route, sameView) {
    var pending = state.after;
    state.after = [];
    pending.forEach(function (fn) {
      try { fn(); } catch (err) { /* a chart that cannot draw must not break the screen */ }
    });

    var h1 = view.querySelector('h1');
    if (h1) {
      if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
      if (state.renderedOnce) {
        try { h1.focus({ preventScroll: true }); } catch (err) { h1.focus(); }
      }
    }
    if (!sameView) {
      window.scrollTo(0, 0);
    }

    document.documentElement.dataset.route = route.name;
    document.dispatchEvent(new CustomEvent('nationary:screen', {
      detail: { route: route.name, params: route.params, query: route.query, ready: true }
    }));
    var root = document.documentElement;
    if (state.loaded && !window.__CAPTURE_READY__) {
      window.requestAnimationFrame(function () { window.__CAPTURE_READY__ = true; });
    }
    /* In a screenshot frame (?capture=…), re-announce readiness after every render so a
       capture script that navigated by hash waits for the drawn screen, not the load event. */
    if (root.hasAttribute('data-capture')) {
      window.requestAnimationFrame(function () {
        root.setAttribute('data-capture-ready', '1');
        window.__MF_CAPTURE_READY__ = true;
        root.dispatchEvent(new CustomEvent('mf-capture-ready', {
          detail: { frame: root.getAttribute('data-capture'), route: route.name }
        }));
      });
    }
    state.renderedOnce = true;
    updateStamp();
  }

  function renderRoute(route, sameView) {
    state.route = route;
    state.after = [];
    if (NA.charts && NA.charts.reset) NA.charts.reset();
    syncNav(route);
    document.documentElement.dataset.route = route.name;

    if (!state.loaded && !state.error) {
      mount(skeleton());
      loadData().then(function () {
        renderRoute(NA.router.current(), true);
      });
      return;
    }

    var node;
    try {
      if (state.error) node = unavailableScreen();
      else if (route.name === 'overview') node = overviewScreen();
      else if (route.name === 'rankings') node = rankingsScreen(route);
      else if (route.name === 'compare') node = compareScreen(route);
      else if (route.name === 'country') node = countryScreen(route);
      else if (route.name === 'method') node = methodScreen();
      else node = el('div', { class: 'wrap' },
        el('section', { class: 'empty' },
          el('h1', { tabindex: '-1' }, 'That page is not in the almanac'),
          el('p', null, 'The address “#', String(route.path || ''), '” does not match a screen. Try one of these:'),
          el('ul', null,
            el('li', null, el('a', { href: '#/' }, 'Overview')),
            el('li', null, el('a', { href: '#/rankings' }, 'Rankings')),
            el('li', null, el('a', { href: '#/compare' }, 'Comparison')),
            el('li', null, el('a', { href: '#/method' }, 'Method and sources'))
          )
        )
      );
    } catch (err) {
      node = failureScreen(err);
    }
    mount(node);
    afterRender(route, sameView);
  }

  function whenReady(fn) {
    if (state.loaded || state.error) { fn(state); return; }
    loadData().then(function () { fn(state); });
  }

  function boot() {
    wireShell();
    NA.app = {
      state: state,
      openCountry: openCountry,
      whenReady: whenReady,
      search: searchCountries,
      rerender: function () { renderRoute(NA.router.current(), true); }
    };
    NA.router.start(renderRoute);
    // Warm the data only after the first paint, so the shell is on screen before the bytes move.
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(function () { loadData(); }, { timeout: 1200 });
    } else {
      setTimeout(function () { loadData(); }, 400);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

