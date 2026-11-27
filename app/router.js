/* Nationary router: hash based, no dependencies. */
(function (global) {
  'use strict';

  var NA = global.NA = global.NA || {};

  var routes = [
    { name: 'overview', re: /^\/(?:overview)?\/?$/ },
    { name: 'rankings', re: /^\/rankings\/?$/ },
    { name: 'compare', re: /^\/compare\/?$/ },
    { name: 'country', re: /^\/country\/([A-Za-z]{2,3})\/?$/, keys: ['code'] },
    { name: 'method', re: /^\/method\/?$/ }
  ];

  function parseHash(hash) {
    var raw = String(hash || '').replace(/^#/, '');
    if (!raw || raw === '/') raw = '/overview';
    if (raw.charAt(0) !== '/') raw = '/' + raw;
    var qAt = raw.indexOf('?');
    var path = qAt >= 0 ? raw.slice(0, qAt) : raw;
    var queryStr = qAt >= 0 ? raw.slice(qAt + 1) : '';
    var query = {};
    if (queryStr) {
      queryStr.split('&').forEach(function (pair) {
        if (!pair) return;
        var eq = pair.indexOf('=');
        var k = eq >= 0 ? pair.slice(0, eq) : pair;
        var v = eq >= 0 ? pair.slice(eq + 1) : '';
        try { k = decodeURIComponent(k); v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { /* keep raw */ }
        if (k) query[k] = v;
      });
    }
    for (var i = 0; i < routes.length; i++) {
      var m = routes[i].re.exec(path);
      if (!m) continue;
      var params = {};
      if (routes[i].keys) {
        for (var j = 0; j < routes[i].keys.length; j++) params[routes[i].keys[j]] = m[j + 1];
      }
      return { name: routes[i].name, params: params, query: query, path: path };
    }
    return { name: 'notfound', params: {}, query: query, path: path };
  }

  function buildPath(name, params, query) {
    var path = '/';
    if (name === 'rankings') path = '/rankings';
    else if (name === 'compare') path = '/compare';
    else if (name === 'method') path = '/method';
    else if (name === 'country') path = '/country/' + String((params && params.code) || '');
    var qs = [];
    if (query) {
      Object.keys(query).forEach(function (k) {
        var v = query[k];
        if (v === undefined || v === null || v === '') return;
        qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
      });
    }
    return '#/' + path.replace(/^\//, '') + (qs.length ? '?' + qs.join('&') : '');
  }

  var handler = null;
  var lastRoute = null;
  var started = false;

  function dispatch() {
    var route = parseHash(global.location.hash);
    var sameView = lastRoute && lastRoute.name === route.name &&
      JSON.stringify(lastRoute.params) === JSON.stringify(route.params) &&
      (route.name !== 'overview');
    lastRoute = route;
    if (typeof handler === 'function') handler(route, sameView);
    if (global.NA && global.NA.app && typeof global.NA.app.syncNav === 'function') {
      global.NA.app.syncNav(route);
    }
  }

  NA.router = {
    parse: parseHash,
    build: buildPath,
    navigate: function (name, params, query) {
      var target = buildPath(name, params, query);
      if (global.location.hash === target) dispatch();
      else global.location.hash = target;
    },
    go: function (path) {
      if (global.location.hash === path) dispatch();
      else global.location.hash = path;
    },
    current: function () { return parseHash(global.location.hash); },
    start: function (fn) {
      handler = fn;
      if (started) { dispatch(); return; }
      started = true;
      global.addEventListener('hashchange', dispatch);
      dispatch();
    }
  };
})(typeof window !== 'undefined' ? window : this);
