/* Nationary charts: hand-written SVG, no chart library. */
(function (global) {
  'use strict';

  var NA = global.NA = global.NA || {};
  var NS = 'http://www.w3.org/2000/svg';
  var live = [];
  var resizeTimer = null;

  function svgEl(name, attrs) {
    var node = document.createElementNS(NS, name);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] === null || attrs[k] === undefined) return;
        node.setAttribute(k, String(attrs[k]));
      });
    }
    return node;
  }

  function text(str, attrs) {
    var node = svgEl('text', attrs);
    node.textContent = str;
    return node;
  }

  function clear(host) {
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
  }

  function empty(host, message) {
    clear(host);
    var p = document.createElement('p');
    p.className = 'chart-empty';
    p.textContent = message || 'No data available for this selection.';
    host.appendChild(p);
  }

  function hostWidth(host) {
    var w = host.clientWidth || (host.parentNode && host.parentNode.clientWidth) || 640;
    return Math.max(260, Math.min(880, Math.round(w)));
  }

  function truncate(str, maxChars) {
    var s = String(str);
    if (s.length <= maxChars) return s;
    return s.slice(0, Math.max(1, maxChars - 1)) + '…';
  }

  function register(host, draw) {
    live.push({ host: host, draw: draw });
    draw();
    if (!resizeTimer && !global.__NA_CHARTS_RESIZE__) {
      global.__NA_CHARTS_RESIZE__ = true;
      global.addEventListener('resize', function () {
        if (resizeTimer) global.clearTimeout(resizeTimer);
        resizeTimer = global.setTimeout(function () {
          resizeTimer = null;
          live = live.filter(function (c) { return c.host && c.host.isConnected; });
          live.forEach(function (c) {
            if (!c.host.isConnected) return;
            var w = hostWidth(c.host);
            if (c.lastWidth === w) return;
            c.draw();
          });
        }, 180);
      });
    }
  }

  function reset() { live = []; }

  function measure(host, entry) {
    var draw = function () {
      entry.lastWidth = hostWidth(host);
      entry.render();
    };
    entry.lastWidth = hostWidth(host);
    entry.render();
    live.push({ host: host, draw: draw, lastWidth: entry.lastWidth });
  }

  /* ---------------- horizontal bars ---------------- */

  function bars(host, opts) {
    if (!host) return;
    var o = opts || {};
    var rows = (o.rows || []).filter(function (r) { return r && r.value !== null && r.value !== undefined && isFinite(r.value); });
    if (!rows.length) { empty(host, o.emptyMessage); return; }
    var format = o.format || function (v) { return String(v); };

    var render = function () {
      clear(host);
      var width = hostWidth(host);
      var rowH = rows.length > 9 ? 27 : 32;
      var labelW = Math.min(168, Math.max(78, Math.round(width * (o.labelShare || 0.3))));
      var valueW = Math.max(56, Math.min(96, Math.round(width * 0.16)));
      var barW = Math.max(40, width - labelW - valueW - 18);
      var height = rows.length * rowH + 6;
      var max = o.max;
      if (!max || !isFinite(max) || max <= 0) {
        max = rows.reduce(function (m, r) { return Math.max(m, r.value); }, 0) || 1;
      }
      var svg = svgEl('svg', {
        viewBox: '0 0 ' + width + ' ' + height,
        width: width,
        height: height,
        role: 'img',
        'aria-label': o.ariaLabel || 'Bar chart'
      });
      svg.appendChild(svgEl('title', {})).textContent = o.ariaLabel || 'Bar chart';
      var colors = o.colors || ['#0b5754'];
      rows.forEach(function (r, i) {
        var y = i * rowH + 4;
        var labelChars = Math.max(6, Math.floor(labelW / 6.3));
        svg.appendChild(text(truncate(r.label, labelChars), {
          x: 0, y: y + rowH / 2 + 4, class: 'chart-label'
        }));
        svg.appendChild(svgEl('rect', {
          x: labelW, y: y + rowH / 2 - 6, width: barW, height: 12, rx: 2, fill: '#ece5d6'
        }));
        var frac = Math.max(0.004, Math.min(1, r.value / max));
        var fill = svgEl('rect', {
          x: labelW, y: y + rowH / 2 - 6, width: Math.max(2, barW * frac), height: 12, rx: 2,
          fill: r.color || colors[i % colors.length], class: 'chart-bar'
        });
        if (r.highlight) fill.setAttribute('fill-opacity', '1');
        else if (o.dimOthers) fill.setAttribute('fill-opacity', '0.45');
        svg.appendChild(fill);
        svg.appendChild(text(format(r.value), {
          x: width - 2, y: y + rowH / 2 + 4, 'text-anchor': 'end', class: 'chart-value'
        }));
      });
      host.appendChild(svg);
      if (o.caption) {
        var cap = document.createElement('p');
        cap.className = 'chart__caption';
        cap.textContent = o.caption;
        host.appendChild(cap);
      }
    };
    measure(host, { render: render });
  }

  /* ---------------- line chart ---------------- */

  function niceTicks(min, max, count) {
    if (!isFinite(min) || !isFinite(max)) return [];
    if (min === max) { min = Math.min(0, min); max = max + 1; }
    var span = max - min;
    var step = Math.pow(10, Math.floor(Math.log(span / count) / Math.LN10));
    var err = span / count / step;
    if (err >= 7.5) step *= 10;
    else if (err >= 3.5) step *= 5;
    else if (err >= 1.5) step *= 2;
    var ticks = [];
    var start = Math.ceil(min / step) * step;
    for (var v = start; v <= max + step * 0.5; v += step) ticks.push(+v.toFixed(10));
    return ticks;
  }

  function line(host, opts) {
    if (!host) return;
    var o = opts || {};
    var series = (o.series || []).map(function (s) {
      return {
        label: s.label,
        color: s.color || '#0b5754',
        points: (s.points || []).filter(function (p) { return p && p.year !== null && p.value !== null && p.value !== undefined && isFinite(p.value); })
          .slice().sort(function (a, b) { return a.year - b.year; })
      };
    }).filter(function (s) { return s.points.length > 0; });
    if (!series.length) { empty(host, o.emptyMessage || 'No year series is published for this indicator.'); return; }
    var format = o.format || function (v) { return String(v); };

    var render = function () {
      clear(host);
      var width = hostWidth(host);
      var phone = width < 520;
      var m = { top: 12, right: phone ? 10 : 18, bottom: 26, left: phone ? 42 : 56 };
      var height = o.height || (phone ? 190 : 240);
      var innerW = width - m.left - m.right;
      var innerH = height - m.top - m.bottom;

      var years = [];
      series.forEach(function (s) { s.points.forEach(function (p) { years.push(p.year); }); });
      var xMin = Math.min.apply(null, years), xMax = Math.max.apply(null, years);
      if (xMin === xMax) { xMin -= 1; xMax += 1; }
      var vals = [];
      series.forEach(function (s) { s.points.forEach(function (p) { vals.push(p.value); }); });
      var yMax = Math.max.apply(null, vals);
      var yMin = Math.min.apply(null, vals);
      if (o.yZero) yMin = Math.min(0, yMin);
      else yMin = yMin - (yMax - yMin) * 0.12;
      if (yMax === yMin) yMax = yMin + 1;
      var ticks = niceTicks(yMin, yMax, phone ? 3 : 4);
      var dMax = Math.max.apply(null, ticks.concat([yMax]));
      var dMin = Math.min.apply(null, ticks.concat([yMin]));

      var x = function (year) { return m.left + ((year - xMin) / (xMax - xMin)) * innerW; };
      var y = function (value) { return m.top + innerH - ((value - dMin) / (dMax - dMin)) * innerH; };

      var svg = svgEl('svg', {
        viewBox: '0 0 ' + width + ' ' + height,
        width: width, height: height,
        role: 'img',
        'aria-label': o.ariaLabel || 'Line chart'
      });
      svg.appendChild(svgEl('title', {})).textContent = o.ariaLabel || 'Line chart';

      var g = svgEl('g', { class: 'chart-axis' });
      var grid = svgEl('g', { class: 'chart-grid' });
      ticks.forEach(function (t) {
        if (t < dMin - 1e-9 || t > dMax + 1e-9) return;
        var yy = y(t);
        grid.appendChild(svgEl('line', { x1: m.left, x2: width - m.right, y1: yy, y2: yy }));
        g.appendChild(text(format(t), { x: m.left - 7, y: yy + 3.5, 'text-anchor': 'end' }));
      });
      svg.appendChild(grid);

      var uniqueYears = years.filter(function (v, i, a) { return a.indexOf(v) === i; }).sort(function (a, b) { return a - b; });
      var maxLabels = phone ? 3 : 6;
      var step = Math.max(1, Math.ceil(uniqueYears.length / maxLabels));
      uniqueYears.forEach(function (yr, i) {
        if (i % step !== 0 && i !== uniqueYears.length - 1) return;
        g.appendChild(text(String(yr), { x: x(yr), y: height - 8, 'text-anchor': 'middle' }));
      });
      svg.appendChild(g);

      series.forEach(function (s) {
        var path = '';
        var pen = false;
        s.points.forEach(function (p) {
          var px = x(p.year), py = y(p.value);
          if (!pen) { path += 'M' + px.toFixed(1) + ' ' + py.toFixed(1); pen = true; }
          else path += 'L' + px.toFixed(1) + ' ' + py.toFixed(1);
        });
        if (s.points.length > 1) {
          svg.appendChild(svgEl('path', { d: path, class: 'chart-line', stroke: s.color }));
        }
        var showDots = s.points.length <= (phone ? 10 : 16);
        if (showDots) {
          s.points.forEach(function (p) {
            svg.appendChild(svgEl('circle', {
              cx: x(p.year), cy: y(p.value), r: 2.6, fill: s.color, class: 'chart-dot'
            }));
          });
        }
      });
      host.appendChild(svg);

      if (!o.hideLegend && series.length > 1) {
        var ul = document.createElement('ul');
        ul.className = 'legend';
        series.forEach(function (s) {
          var li = document.createElement('li');
          var sw = document.createElement('span');
          sw.className = 'legend__swatch';
          sw.style.background = s.color;
          li.appendChild(sw);
          var name = document.createElement('span');
          name.textContent = s.label;
          li.appendChild(name);
          ul.appendChild(li);
        });
        host.appendChild(ul);
      }

      if (o.withTable !== false && uniqueYears.length <= 42) {
        var det = document.createElement('details');
        det.className = 'datatable';
        var sum = document.createElement('summary');
        sum.textContent = 'Data table for this chart';
        det.appendChild(sum);
        var wrap = document.createElement('div');
        wrap.className = 'tablewrap tablewrap--scroll';
        var table = document.createElement('table');
        table.className = 'data';
        var cap = document.createElement('caption');
        cap.textContent = (o.ariaLabel || 'Chart data') + ' — the same numbers as the chart.';
        table.appendChild(cap);
        var thead = document.createElement('thead');
        var hr = document.createElement('tr');
        var th0 = document.createElement('th');
        th0.scope = 'col';
        th0.textContent = 'Year';
        hr.appendChild(th0);
        series.forEach(function (s) {
          var th = document.createElement('th');
          th.scope = 'col';
          th.className = 'n';
          th.textContent = s.label;
          hr.appendChild(th);
        });
        thead.appendChild(hr);
        table.appendChild(thead);
        var tbody = document.createElement('tbody');
        uniqueYears.forEach(function (yr) {
          var tr = document.createElement('tr');
          var th = document.createElement('th');
          th.scope = 'row';
          th.className = 'num';
          th.textContent = String(yr);
          tr.appendChild(th);
          series.forEach(function (s) {
            var td = document.createElement('td');
            td.className = 'n';
            var hit = null;
            s.points.forEach(function (p) { if (p.year === yr) hit = p; });
            td.textContent = hit ? format(hit.value) : '—';
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        wrap.appendChild(table);
        det.appendChild(wrap);
        host.appendChild(det);
      }
    };
    measure(host, { render: render });
  }

  /* ---------------- sparkline ---------------- */

  function sparkline(host, opts) {
    if (!host) return;
    var o = opts || {};
    var pts = (o.points || []).filter(function (p) { return p && isFinite(p.value); }).sort(function (a, b) { return a.year - b.year; });
    if (pts.length < 2) { host.textContent = ''; return; }
    var w = 96, h = 26, pad = 2;
    var xs = function (i) { return pad + (i / (pts.length - 1)) * (w - pad * 2); };
    var vals = pts.map(function (p) { return p.value; });
    var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
    if (max === min) { max = min + 1; }
    var ys = function (v) { return h - pad - ((v - min) / (max - min)) * (h - pad * 2); };
    var d = pts.map(function (p, i) { return (i ? 'L' : 'M') + xs(i).toFixed(1) + ' ' + ys(p.value).toFixed(1); }).join('');
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + w + ' ' + h, width: w, height: h, role: 'img',
      'aria-label': o.ariaLabel || 'Trend sparkline',
      preserveAspectRatio: 'none'
    });
    svg.appendChild(svgEl('title', {})).textContent = o.ariaLabel || 'Trend sparkline';
    svg.appendChild(svgEl('path', {
      d: d, fill: 'none', stroke: o.color || '#0b5754', 'stroke-width': 1.8,
      'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round', 'stroke-linecap': 'round'
    }));
    var last = pts[pts.length - 1];
    svg.appendChild(svgEl('circle', {
      cx: xs(pts.length - 1), cy: ys(last.value), r: 2.2, fill: o.color || '#0b5754'
    }));
    clear(host);
    host.appendChild(svg);
  }

  NA.charts = {
    bars: bars,
    line: line,
    sparkline: sparkline,
    clear: clear,
    reset: reset,
    empty: empty,
    svgEl: svgEl
  };
})(typeof window !== 'undefined' ? window : this);
