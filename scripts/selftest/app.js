(function(){
  var view = document.getElementById('view');
  var clock = document.getElementById('clock');

  function el(html){ var d=document.createElement('div'); d.innerHTML=html.trim(); return d.firstChild; }

  function sparkline(seed){
    var pts=[], y=50;
    for(var i=0;i<24;i++){ y += (Math.sin(i/3)+ (seed%7)/7 -0.5)*6; pts.push([i*22, 90-y]); }
    var d = pts.map(function(p,i){return (i?'L':'M')+p[0]+' '+p[1].toFixed(1)}).join(' ');
    return '<svg viewBox="0 0 506 90" width="100%" height="90" role="img" aria-label="Trend"><path d="'+d+'" fill="none" stroke="#0f6f5c" stroke-width="2.5"/></svg>';
  }

  var rows = [
    ['Japan', 124.5, 4.21, 377975, 329],
    ['Germany', 84.5, 4.53, 357588, 236],
    ['Brazil', 216.4, 2.17, 8515767, 25],
    ['Nigeria', 223.8, 0.36, 923768, 242],
    ['United States', 334.9, 27.36, 9833517, 34],
    ['India', 1428.6, 3.57, 3287263, 435]
  ];

  function overview(){
    return '<h1>World indicators, one page</h1><p class="sub">Self-test fixture for scripts/capture.mjs. Route: overview.</p>'+
      '<div class="grid">'+
      '<div class="card"><div class="k">Countries</div><div class="v">217</div><div class="d">+3 this release</div></div>'+
      '<div class="card"><div class="k">World population</div><div class="v">8.06B</div><div class="d">2024 estimate</div></div>'+
      '<div class="card"><div class="k">World GDP</div><div class="v">$105.4T</div><div class="d">current US$</div></div>'+
      '<div class="card"><div class="k">Median life expectancy</div><div class="v">73.4</div><div class="d">years, 2023</div></div>'+
      '</div>'+
      '<div class="panel"><h2>Population trend</h2>'+sparkline(3)+'</div>'+
      '<div class="panel"><h2>Largest by population</h2>'+
      '<table><thead><tr><th>Country</th><th>Population (M)</th><th>GDP (T US$)</th><th>Area (km2)</th><th>Density</th></tr></thead><tbody>'+
      rows.map(function(r){return '<tr><td>'+r[0]+'</td><td>'+r[1]+'</td><td>'+r[2]+'</td><td>'+r[3]+'</td><td>'+r[4]+'</td></tr>'}).join('')+
      '</tbody></table></div>';
  }

  function rankings(){
    var sorted = rows.slice().sort(function(a,b){return b[1]-a[1]});
    var max = sorted[0][1];
    return '<h1>Rankings</h1><p class="sub">Population, 2024. Route: rankings.</p>'+
      '<div class="panel">'+sorted.map(function(r,i){
        return '<div class="row"><span class="num">'+(i+1)+'</span><span class="name">'+r[0]+'</span><span class="track"><span class="bar" style="display:block;width:'+Math.round(r[1]/max*100)+'%"></span></span><span class="num">'+r[1]+'M</span></div>';
      }).join('')+'</div>';
  }

  function country(iso){
    return '<h1>United States</h1><p class="sub">ISO3 '+iso+' - detail view. All figures are fixture values.</p>'+
      '<div class="grid">'+
      '<div class="card"><div class="k">Population</div><div class="v">334.9M</div><div class="d">2024</div></div>'+
      '<div class="card"><div class="k">GDP</div><div class="v">$27.36T</div><div class="d">2023</div></div>'+
      '<div class="card"><div class="k">GDP per capita</div><div class="v">$81,695</div><div class="d">2023</div></div>'+
      '<div class="card"><div class="k">Life expectancy</div><div class="v">79.3</div><div class="d">2022</div></div>'+
      '</div><div class="panel"><h2>GDP per capita, 2000-2023</h2>'+sparkline(11)+'</div>'+
      '<div class="panel"><h2>Indicators</h2><table><tbody>'+
      '<tr><td>Area</td><td>9,833,517 km2</td></tr><tr><td>Population density</td><td>34 per km2</td></tr>'+
      '<tr><td>Urban population</td><td>83.3%</td></tr><tr><td>Fertility rate</td><td>1.66</td></tr></tbody></table></div>';
  }

  function render(){
    var hash = location.hash || '#/overview';
    var path = hash.split('?')[0];
    var parts = path.replace(/^#\//,'').split('/');
    var route = parts[0] || 'overview';
    var html;
    if(route==='rankings') html = rankings();
    else if(route==='country') html = country(parts[1]||'USA');
    else { route='overview'; html = overview(); }
    view.innerHTML = html;
    document.documentElement.dataset.route = route;
    document.dispatchEvent(new CustomEvent('nationary:screen',{detail:{route:route,ready:true}}));
    window.__CAPTURE_READY__ = true;
  }

  function tick(){ clock.textContent = new Date().toISOString().replace('T',' ').slice(0,19)+'Z'; }
  setInterval(tick, 250); tick();
  window.addEventListener('hashchange', render);
  render();
})();
