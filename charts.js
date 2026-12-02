/*!
 * Uplift Lab charts: tiny dependency-free SVG charts.
 *   UpliftCharts.line(el, spec)     categorical line chart (duration curves)
 *   UpliftCharts.forest(el, spec)   effect sizes with confidence intervals
 *   UpliftCharts.density(el, spec)  overlapping probability curves (Bayesian posteriors)
 *   UpliftCharts.exportPNG(svg, filename) / exportSVG(svg, filename)
 * Colours are read from the CSS variables in styles.css and written into the SVG as plain
 * attribute values, so an exported PNG/SVG looks exactly like the chart on screen.
 */
(function (root) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';

  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name);
    v = v ? v.trim() : '';
    return v || fallback;
  }

  function theme() {
    return {
      ink: cssVar('--ink', '#2D2F33'),
      navy: cssVar('--navy', '#183060'),
      navyDeep: cssVar('--navy-deep', '#10194F'),
      orange: cssVar('--orange', '#F36F21'),
      muted: cssVar('--muted', '#5B6472'),
      grid: cssVar('--chart-grid', '#E5E7EB'),
      surface: cssVar('--surface', '#FFFFFF'),
      good: cssVar('--good', '#15803D'),
      bad: cssVar('--bad', '#B42318'),
      neutral: cssVar('--neutral', '#6B7280'),
      font: cssVar('--font', 'Inter, "Helvetica Neue", Arial, sans-serif'),
      series: [cssVar('--chart-1', '#183060'), cssVar('--chart-2', '#F36F21'), cssVar('--chart-3', '#3F6FC4'), cssVar('--chart-4', '#2F9E8F'), cssVar('--chart-5', '#8A6FD1')],
    };
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function trunc(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, Math.max(1, n - 1)) + '\u2026' : s;
  }

  function num(n, d) {
    return Number(n).toFixed(d == null ? 0 : d);
  }

  function text(x, y, str, o) {
    o = o || {};
    var transform = o.rotate ? ' transform="rotate(' + o.rotate + ' ' + x + ' ' + y + ')"' : '';
    return (
      '<text x="' + x + '" y="' + y + '" fill="' + o.fill + '" font-size="' + (o.size || 12) + '" font-weight="' + (o.weight || 400) +
      '" text-anchor="' + (o.anchor || 'start') + '"' + (o.baseline ? ' dominant-baseline="' + o.baseline + '"' : '') + transform + '>' + esc(str) + '</text>'
    );
  }

  function niceNum(range, round) {
    var exp = Math.floor(Math.log(range) / Math.LN10);
    var f = range / Math.pow(10, exp);
    var nf;
    if (round) nf = f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10;
    else nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
    return nf * Math.pow(10, exp);
  }

  function niceScale(min, max, count) {
    count = count || 5;
    if (min === max) max = min + 1;
    var range = niceNum(max - min, false);
    var step = niceNum(range / (count - 1), true);
    var lo = Math.floor(min / step + 1e-9) * step;
    var hi = Math.ceil(max / step - 1e-9) * step;
    var ticks = [];
    for (var v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(10)));
    return { lo: lo, hi: hi, step: step, ticks: ticks };
  }

  function decimalsFor(step) {
    if (step >= 1) return 0;
    return Math.min(4, Math.ceil(-Math.log(step) / Math.LN10 - 1e-9));
  }

  function width(el) {
    return Math.max(300, Math.floor(el.clientWidth || 600));
  }

  function svgOpen(w, h, c, title, desc) {
    return (
      '<svg xmlns="' + NS + '" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '" role="img" aria-label="' + esc(title + '. ' + (desc || '')) +
      '" font-family="' + esc(c.font) + '"><title>' + esc(title) + '</title><desc>' + esc(desc || '') + '</desc>' +
      '<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="' + c.surface + '"/>'
    );
  }

  function mount(el, svg) {
    el.classList.add('chart');
    el.innerHTML = svg + '<div class="chart-tip" role="tooltip" hidden></div>';
    bindTips(el);
    return el.querySelector('svg');
  }

  function bindTips(el) {
    if (el._tipsBound) return;
    el._tipsBound = true;
    function show(target) {
      var tip = el.querySelector('.chart-tip');
      if (!tip) return;
      var box = el.getBoundingClientRect();
      var t = target.getBoundingClientRect();
      tip.textContent = target.getAttribute('data-tip');
      tip.hidden = false;
      var half = tip.offsetWidth / 2;
      var left = Math.min(Math.max(t.left - box.left + t.width / 2, half + 4), box.width - half - 4);
      tip.style.left = left + 'px';
      tip.style.top = t.top - box.top - 8 + 'px';
    }
    function hide() {
      var tip = el.querySelector('.chart-tip');
      if (tip) tip.hidden = true;
    }
    el.addEventListener('mouseover', function (e) {
      var t = e.target.closest ? e.target.closest('[data-tip]') : null;
      if (t) show(t);
    });
    el.addEventListener('mouseout', function (e) {
      if (e.target.closest && e.target.closest('[data-tip]')) hide();
    });
    el.addEventListener('focusin', function (e) {
      var t = e.target.closest ? e.target.closest('[data-tip]') : null;
      if (t) show(t);
    });
    el.addEventListener('focusout', hide);
  }

  /* ---------------------------------------------------------------- */
  /* Line chart (categorical x)                                         */
  /* ---------------------------------------------------------------- */

  /**
   * spec: { title, desc, categories: [label], values: [number], currentIndex?, xLabel, yLabel,
   *         format?: fn(value) -> string, tip?: fn(i) -> string, color? }
   */
  function line(el, spec) {
    var c = theme();
    var w = width(el);
    var h = w < 480 ? 270 : 310;
    var m = { l: 56, r: 18, t: 22, b: 56 };
    var pw = w - m.l - m.r;
    var ph = h - m.t - m.b;
    var n = spec.categories.length;
    var maxV = Math.max.apply(null, spec.values.concat([1]));
    var y = niceScale(0, maxV * 1.08, 5);
    var fmt = spec.format || function (v) { return String(v); };
    var color = spec.color || c.series[0];

    function px(i) { return m.l + ((i + 0.5) * pw) / n; }
    function py(v) { return m.t + ph - ((v - y.lo) / (y.hi - y.lo)) * ph; }

    var s = svgOpen(w, h, c, spec.title, spec.desc);
    var dec = decimalsFor(y.step);
    y.ticks.forEach(function (t) {
      s += '<line x1="' + m.l + '" x2="' + (w - m.r) + '" y1="' + py(t) + '" y2="' + py(t) + '" stroke="' + c.grid + '" stroke-width="1"/>';
      s += text(m.l - 8, py(t), num(t, dec), { anchor: 'end', fill: c.muted, size: 12, baseline: 'middle' });
    });
    s += '<line x1="' + m.l + '" x2="' + (w - m.r) + '" y1="' + py(y.lo) + '" y2="' + py(y.lo) + '" stroke="' + c.muted + '" stroke-width="1"/>';

    var pts = spec.values.map(function (v, i) { return px(i) + ',' + py(v); }).join(' ');
    s += '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>';

    var showValues = n <= 9 && pw / n > 40;
    spec.values.forEach(function (v, i) {
      var isCur = spec.currentIndex === i;
      var tip = spec.tip ? spec.tip(i) : spec.categories[i] + ': ' + fmt(v);
      s += '<circle cx="' + px(i) + '" cy="' + py(v) + '" r="' + (isCur ? 8 : 5.5) + '" fill="' + (isCur ? c.orange : color) + '" stroke="' + c.surface + '" stroke-width="2" tabindex="0" role="img" aria-label="' + esc(tip) + '" data-tip="' + esc(tip) + '" style="outline:none"/>';
      if (showValues) s += text(px(i), py(v) - (isCur ? 14 : 11), fmt(v), { anchor: 'middle', fill: isCur ? c.orange : c.ink, size: 12, weight: isCur ? 700 : 500 });
      s += text(px(i), h - m.b + 20, spec.categories[i], { anchor: 'middle', fill: isCur ? c.ink : c.muted, size: 12, weight: isCur ? 700 : 400 });
    });

    s += text(m.l + pw / 2, h - 10, spec.xLabel || '', { anchor: 'middle', fill: c.muted, size: 12.5 });
    s += text(14, m.t + ph / 2, spec.yLabel || '', { anchor: 'middle', fill: c.muted, size: 12.5, rotate: -90 });
    s += '</svg>';
    return mount(el, s);
  }

  /* ---------------------------------------------------------------- */
  /* Forest plot (effect sizes with confidence intervals)               */
  /* ---------------------------------------------------------------- */

  /**
   * spec: { title, desc, rows: [{ label, est, lo, hi, tone: 'good'|'bad'|'neutral' }],
   *         axisLabel, decimals, unit?, signed? }
   */
  function forest(el, spec) {
    var c = theme();
    var w = width(el);
    var rowH = 48;
    var dec = spec.decimals == null ? 2 : spec.decimals;
    var unit = spec.unit || '';
    var labelW = Math.min(170, Math.round(w * 0.3));
    var showValues = w >= 620;
    var valuesW = showValues ? 170 : 0;
    var m = { l: labelW + 10, r: 18 + valuesW, t: 30, b: 66 };
    var h = m.t + spec.rows.length * rowH + m.b;
    var pw = w - m.l - m.r;

    var lo = 0;
    var hi = 0;
    spec.rows.forEach(function (r) {
      lo = Math.min(lo, r.lo);
      hi = Math.max(hi, r.hi);
    });
    var pad = (hi - lo || 1) * 0.08;
    var sc = niceScale(lo - pad, hi + pad, 6);
    function px(v) { return m.l + ((v - sc.lo) / (sc.hi - sc.lo)) * pw; }
    function sign(v) { return (v < 0 ? '\u2212' : '+') + num(Math.abs(v), dec); }
    function toneColor(t) { return t === 'good' ? c.good : t === 'bad' ? c.bad : c.navy; }

    var s = svgOpen(w, h, c, spec.title, spec.desc);
    var tickDec = decimalsFor(sc.step);
    var plotBottom = m.t + spec.rows.length * rowH;
    sc.ticks.forEach(function (t) {
      s += '<line x1="' + px(t) + '" x2="' + px(t) + '" y1="' + (m.t - 6) + '" y2="' + plotBottom + '" stroke="' + c.grid + '" stroke-width="1"/>';
      s += text(px(t), plotBottom + 18, (t < 0 ? '\u2212' : '') + num(Math.abs(t), tickDec), { anchor: 'middle', fill: c.muted, size: 12 });
    });
    s += '<line x1="' + px(0) + '" x2="' + px(0) + '" y1="' + (m.t - 8) + '" y2="' + plotBottom + '" stroke="' + c.navyDeep + '" stroke-width="1.5" stroke-dasharray="5 4"/>';
    s += text(px(0), m.t - 14, 'No difference', { anchor: 'middle', fill: c.ink, size: 11.5, weight: 600 });

    spec.rows.forEach(function (r, i) {
      var cy = m.t + i * rowH + rowH / 2;
      var col = toneColor(r.tone);
      var tip = r.label + ': ' + sign(r.est) + unit + ' (' + sign(r.lo) + ' to ' + sign(r.hi) + unit + ')';
      s += text(m.l - 14, cy, trunc(r.label, Math.floor((labelW - 6) / 6.6)), { anchor: 'end', fill: c.ink, size: 13, weight: 600, baseline: 'middle' });
      s += '<g tabindex="0" role="img" aria-label="' + esc(tip) + '" data-tip="' + esc(tip) + '" style="outline:none">';
      s += '<rect x="' + (px(r.lo) - 6) + '" y="' + (cy - 16) + '" width="' + (px(r.hi) - px(r.lo) + 12) + '" height="32" fill="transparent"/>';
      s += '<line x1="' + px(r.lo) + '" x2="' + px(r.hi) + '" y1="' + cy + '" y2="' + cy + '" stroke="' + col + '" stroke-width="3.5" stroke-linecap="round"/>';
      s += '<line x1="' + px(r.lo) + '" x2="' + px(r.lo) + '" y1="' + (cy - 6) + '" y2="' + (cy + 6) + '" stroke="' + col + '" stroke-width="2.5"/>';
      s += '<line x1="' + px(r.hi) + '" x2="' + px(r.hi) + '" y1="' + (cy - 6) + '" y2="' + (cy + 6) + '" stroke="' + col + '" stroke-width="2.5"/>';
      s += '<circle cx="' + px(r.est) + '" cy="' + cy + '" r="7" fill="' + col + '" stroke="' + c.surface + '" stroke-width="2"/>';
      s += '</g>';
      if (showValues) {
        s += text(w - 14, cy - 6, sign(r.est) + unit, { anchor: 'end', fill: col, size: 13, weight: 700 });
        s += text(w - 14, cy + 11, '[' + sign(r.lo) + ', ' + sign(r.hi) + ']', { anchor: 'end', fill: c.muted, size: 11.5 });
      }
    });

    s += text(m.l, h - 12, '\u2190 worse than control', { fill: c.muted, size: 12 });
    s += text(m.l + pw, h - 12, 'better than control \u2192', { anchor: 'end', fill: c.muted, size: 12 });
    s += text(m.l + pw / 2, h - 30, spec.axisLabel || '', { anchor: 'middle', fill: c.muted, size: 12.5 });
    s += '</svg>';
    return mount(el, s);
  }

  /* ---------------------------------------------------------------- */
  /* Density chart (posterior distributions)                            */
  /* ---------------------------------------------------------------- */

  /**
   * spec: { title, desc, series: [{ name, color?, points: [[x, y], ...] }], xLabel, xFormat?: fn(x) }
   * x values are plain numbers (e.g. 0.052); xFormat controls the tick labels.
   */
  function density(el, spec) {
    var c = theme();
    var w = width(el);
    var h = w < 480 ? 280 : 320;
    var legendRows = 1;
    var m = { l: 24, r: 18, t: 18, b: 54 };

    // legend layout
    var lx = m.l;
    var ly = 0;
    var legend = [];
    spec.series.forEach(function (sr) {
      var wItem = Math.min(sr.name.length, 26) * 7 + 34;
      if (lx + wItem > w - m.r && lx > m.l) {
        lx = m.l;
        ly += 1;
      }
      legend.push({ x: lx, row: ly, name: sr.name });
      lx += wItem;
    });
    legendRows = ly + 1;
    m.t += legendRows * 22;

    var pw = w - m.l - m.r;
    var ph = h - m.t - m.b;
    var xMin = Infinity;
    var xMax = -Infinity;
    var yMax = 0;
    spec.series.forEach(function (sr) {
      sr.points.forEach(function (p) {
        xMin = Math.min(xMin, p[0]);
        xMax = Math.max(xMax, p[0]);
        yMax = Math.max(yMax, p[1]);
      });
    });
    var sx = niceScale(xMin, xMax, 10);
    // keep the visible window to the data (not the nice extremes) so curves fill the plot
    function px(x) { return m.l + ((x - xMin) / (xMax - xMin)) * pw; }
    function py(y) { return m.t + ph - (y / (yMax * 1.08)) * ph; }
    var xf = spec.xFormat || function (v) { return String(v); };

    var s = svgOpen(w, h, c, spec.title, spec.desc);
    legend.forEach(function (it, i) {
      var col = spec.series[i].color || c.series[i % c.series.length];
      s += '<rect x="' + it.x + '" y="' + (10 + it.row * 22) + '" width="14" height="14" rx="3" fill="' + col + '"/>';
      s += text(it.x + 20, 21 + it.row * 22, trunc(it.name, 26), { fill: c.ink, size: 12.5, weight: 600 });
    });

    sx.ticks.forEach(function (t) {
      if (t < xMin - 1e-12 || t > xMax + 1e-12) return;
      s += '<line x1="' + px(t) + '" x2="' + px(t) + '" y1="' + m.t + '" y2="' + (m.t + ph) + '" stroke="' + c.grid + '" stroke-width="1"/>';
      s += text(px(t), m.t + ph + 18, xf(t), { anchor: 'middle', fill: c.muted, size: 12 });
    });
    s += '<line x1="' + m.l + '" x2="' + (w - m.r) + '" y1="' + (m.t + ph) + '" y2="' + (m.t + ph) + '" stroke="' + c.muted + '" stroke-width="1"/>';

    spec.series.forEach(function (sr, i) {
      var col = sr.color || c.series[i % c.series.length];
      var d = sr.points.map(function (p, k) { return (k ? 'L' : 'M') + px(p[0]).toFixed(2) + ' ' + py(p[1]).toFixed(2); }).join(' ');
      var area = d + ' L' + px(sr.points[sr.points.length - 1][0]).toFixed(2) + ' ' + py(0).toFixed(2) + ' L' + px(sr.points[0][0]).toFixed(2) + ' ' + py(0).toFixed(2) + ' Z';
      s += '<path d="' + area + '" fill="' + col + '" fill-opacity="0.16"/>';
      s += '<path d="' + d + '" fill="none" stroke="' + col + '" stroke-width="2.5" stroke-linejoin="round"/>';
    });

    s += text(m.l + pw / 2, h - 12, spec.xLabel || '', { anchor: 'middle', fill: c.muted, size: 12.5 });
    s += '</svg>';
    return mount(el, s);
  }

  /* ---------------------------------------------------------------- */
  /* Export                                                             */
  /* ---------------------------------------------------------------- */

  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function serialize(svg) {
    var clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', NS);
    return new XMLSerializer().serializeToString(clone);
  }

  function exportSVG(svg, filename) {
    download(new Blob([serialize(svg)], { type: 'image/svg+xml;charset=utf-8' }), filename);
  }

  /** PNG at 2x resolution, white background (the SVG already paints its own background). */
  function exportPNG(svg, filename) {
    return new Promise(function (resolve, reject) {
      var vb = svg.viewBox.baseVal;
      var w = vb.width;
      var h = vb.height;
      var img = new Image();
      img.onload = function () {
        var canvas = document.createElement('canvas');
        canvas.width = w * 2;
        canvas.height = h * 2;
        var ctx = canvas.getContext('2d');
        ctx.scale(2, 2);
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob(function (blob) {
          if (!blob) return reject(new Error('PNG export failed'));
          download(blob, filename);
          resolve(blob);
        }, 'image/png');
      };
      img.onerror = function () { reject(new Error('Could not render the chart to PNG')); };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(serialize(svg));
    });
  }

  root.UpliftCharts = { line: line, forest: forest, density: density, exportPNG: exportPNG, exportSVG: exportSVG, theme: theme };
})(typeof self !== 'undefined' ? self : this);
