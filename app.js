/*!
 * Uplift Lab application logic.
 * Depends on stats.js (UpliftStats) and charts.js (UpliftCharts), loaded before this file.
 */
(function () {
  'use strict';

  const S = window.UpliftStats;
  const C = window.UpliftCharts;

  /* ================================================================ */
  /* Small helpers                                                      */
  /* ================================================================ */

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const nf = (n, d) => Number(n).toLocaleString(undefined, { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  const pct = (n, d) => nf(n, d == null ? 2 : d) + '%';
  const MINUS = '\u2212';

  function signed(n, d, suffix) {
    d = d == null ? 2 : d;
    const r = Number(Number(n).toFixed(d));
    if (r === 0) return nf(0, d) + (suffix || '');
    return (r < 0 ? MINUS : '+') + nf(Math.abs(r), d) + (suffix || '');
  }

  function money(n, cur, d, withSign) {
    d = d || 0;
    const r = Number(Number(n).toFixed(d));
    const sign = r < 0 ? MINUS : withSign && r > 0 ? '+' : '';
    return sign + cur + nf(Math.abs(r), d);
  }

  const formatP = (p) => (p < 0.0001 ? '<0.0001' : p.toFixed(4));
  const tailName = (t) => (t === 'one_tailed' ? 'one-tailed' : 'two-tailed');

  function toast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  function announce(message) {
    const el = $('#sr-status');
    if (el) el.textContent = message;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    }
  }

  function downloadText(text, filename, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  const csvRows = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\n');

  /* ================================================================ */
  /* State                                                              */
  /* ================================================================ */

  const TABS = ['plan', 'conv', 'mean'];
  const HASH = { plan: 'duration', conv: 'significance', mean: 'revenue' };

  const KINDS = {
    conv: {
      container: '#conv-groups',
      countLabel: '#conv-count-label',
      add: '#conv-add',
      remove: '#conv-remove',
      fields: [
        { key: 'visitors', label: 'Visitors', min: 1, step: 1, mode: 'numeric', placeholder: 'e.g. 14820' },
        { key: 'conversions', label: 'Conversions', min: 0, step: 1, mode: 'numeric', placeholder: 'e.g. 742' },
      ],
    },
    mean: {
      container: '#mean-groups',
      countLabel: '#mean-count-label',
      add: '#mean-add',
      remove: '#mean-remove',
      fields: [
        { key: 'n', label: 'Visitors (sample size)', min: 2, step: 1, mode: 'numeric', placeholder: 'e.g. 5000' },
        { key: 'mean', label: 'Average value', step: 'any', placeholder: 'e.g. 12.40' },
        { key: 'sd', label: 'Standard deviation', min: 0, step: 'any', placeholder: 'e.g. 38.5' },
      ],
    },
  };

  const EXAMPLES = {
    conv: [
      { name: '', visitors: '14820', conversions: '742', share: '' },
      { name: 'Short form', visitors: '14905', conversions: '835', share: '' },
      { name: 'Trust badges', visitors: '14760', conversions: '771', share: '' },
    ],
    mean: [
      { name: '', n: '5000', mean: '12.40', sd: '38.5' },
      { name: 'Bundle offer', n: '4800', mean: '14.10', sd: '40.1' },
      { name: 'Free shipping bar', n: '4900', mean: '12.10', sd: '37.6' },
    ],
  };

  const cloneGroups = (arr) => arr.map((g) => Object.assign({}, g));
  const blankGroup = (kind) => {
    const g = { name: '' };
    KINDS[kind].fields.forEach((f) => { g[f.key] = ''; });
    if (kind === 'conv') g.share = '';
    return g;
  };

  const state = {
    tab: 'plan',
    ran: { plan: false, conv: false, mean: false },
    example: { conv: true, mean: true },
    conv: { split: 'even', groups: cloneGroups(EXAMPLES.conv) },
    mean: { groups: cloneGroups(EXAMPLES.mean) },
    last: { plan: null, conv: null, mean: null },
  };

  const defaultLabel = (i) => (i === 0 ? 'Control (A)' : 'Variant ' + String.fromCharCode(65 + i));
  const groupLabel = (i, g) => {
    const name = String((g && g.name) || '').trim();
    return name ? defaultLabel(i) + ': ' + name : defaultLabel(i);
  };

  /* ================================================================ */
  /* Charts registry (so charts redraw on resize and when a tab shows)  */
  /* ================================================================ */

  const drawers = new Map();

  function registerChart(id, draw) {
    const fn = () => {
      const el = document.getElementById(id);
      if (el) draw(el);
    };
    drawers.set(id, fn);
    fn();
  }

  function redrawCharts() {
    drawers.forEach((fn, id) => {
      if (document.getElementById(id)) fn();
      else drawers.delete(id);
    });
  }

  function chartCard(id, title, note) {
    return `
      <section class="card chart-card">
        <div class="chart-head">
          <h3 class="card-title">${esc(title)}</h3>
          <div class="chart-actions">
            <button type="button" class="btn btn-small btn-secondary" data-action="chart-png" data-chart="${id}" aria-label="Download ${esc(title)} as PNG">PNG</button>
            <button type="button" class="btn btn-small btn-ghost" data-action="chart-svg" data-chart="${id}" aria-label="Download ${esc(title)} as SVG">SVG</button>
          </div>
        </div>
        ${note ? `<p class="hint hint-lead">${note}</p>` : ''}
        <div id="${id}" class="chart-host"></div>
      </section>`;
  }

  /* ================================================================ */
  /* Shared UI pieces                                                   */
  /* ================================================================ */

  const ICONS = {
    win: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    lose: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    none: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 12h12"/></svg>',
  };

  function showErrors(sel, errors, title) {
    const el = $(sel);
    if (!errors.length) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    el.innerHTML = `<p class="error-title">${esc(title || 'Please fix the following:')}</p><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;
  }

  function emptyState(message) {
    return `<div class="card empty-state"><p>${esc(message)}</p></div>`;
  }

  function verdictBand(kind, v) {
    const kpis = v.kpis.map((k) => `<div><dt>${esc(k[0])}</dt><dd>${esc(k[1])}</dd></div>`).join('');
    return `
      <section class="band verdict verdict-${v.type}" aria-labelledby="verdict-title-${kind}">
        <div class="verdict-head">
          <span class="verdict-icon" aria-hidden="true">${ICONS[v.type]}</span>
          <div class="verdict-main">
            <h2 class="verdict-title" id="verdict-title-${kind}">${esc(v.title)}</h2>
            <p class="verdict-sub">${esc(v.sub)}</p>
          </div>
        </div>
        <dl class="band-stats">${kpis}</dl>
      </section>`;
  }

  const noticeList = (list) => list.map((n) => `<p class="notice notice-${n.tone}" role="note">${n.html}</p>`).join('');

  const exampleNotice = () =>
    '<p class="notice notice-info" role="note"><strong>Example data.</strong> These numbers are placeholders. Replace them with your own, or press Clear all.</p>';

  function badge(row) {
    if (row.isWinner) return '<span class="badge badge-win">Winner</span>';
    if (row.isLoser) return '<span class="badge badge-lose">Worse</span>';
    return '<span class="badge badge-none">Not significant</span>';
  }

  const statusText = (row) => (row.isWinner ? 'significant winner' : row.isLoser ? 'significantly worse' : 'not significant');

  function actionsCard(kind) {
    return `
      <section class="card actions-card">
        <h3 class="card-title">Share this readout</h3>
        <div class="actions-row">
          <button type="button" class="btn btn-primary" data-action="${kind}-copy">Copy summary</button>
          <button type="button" class="btn btn-secondary" data-action="${kind}-csv">Download CSV</button>
          <button type="button" class="btn btn-secondary" data-action="print">Print or save as PDF</button>
          <button type="button" class="btn btn-secondary" data-action="link">Copy share link</button>
        </div>
      </section>`;
  }

  function checklistCard() {
    return `
      <details class="card disclosure disclosure-card no-print">
        <summary>Before you call it: readout checklist</summary>
        <div class="disclosure-body">
          <ul class="checklist">
            <li>The test ran for whole weeks (7, 14, 21 days) and reached the planned sample size.</li>
            <li>No sample ratio mismatch, and no release, campaign or outage changed traffic mid-test.</li>
            <li>Guardrail metrics (revenue per visitor, order value, lead quality, bounce) were not harmed.</li>
            <li>The lower end of the confidence interval is still worth shipping.</li>
            <li>The result is consistent across device and key segments. Slicing until something is significant creates false winners.</li>
            <li>You read the result once, at the planned end, instead of stopping the first time it looked significant.</li>
          </ul>
        </div>
      </details>`;
  }

  const PEEKING_NOTE =
    '<p class="notice notice-info" role="note">Read results once, at the planned sample size or duration. Checking repeatedly and stopping at the first significant result pushes the false-positive rate well above the confidence level you chose.</p>';

  /* ================================================================ */
  /* Group editors (conversion and mean tabs)                           */
  /* ================================================================ */

  function renderGroups(kind) {
    const cfg = KINDS[kind];
    const st = state[kind];
    const box = $(cfg.container);
    let fields = cfg.fields.slice();
    if (kind === 'conv' && st.split === 'custom') {
      fields = fields.concat([{ key: 'share', label: 'Intended traffic share', min: 0, step: 'any', placeholder: 'e.g. 50' }]);
    }

    box.innerHTML = st.groups
      .map((g, i) => {
        const id = `${kind}-${i}`;
        const inputs = fields
          .map(
            (f) => `
            <div class="field">
              <label for="${id}-${f.key}">${esc(f.label)}</label>
              <input id="${id}-${f.key}" type="number" data-kind="${kind}" data-index="${i}" data-field="${f.key}"
                ${f.min != null ? `min="${f.min}"` : ''} step="${f.step}" inputmode="${f.mode || 'decimal'}"
                value="${esc(g[f.key] == null ? '' : g[f.key])}" placeholder="${esc(f.placeholder || '')}" />
            </div>`
          )
          .join('');
        return `
          <fieldset class="group-card">
            <legend class="group-title">${esc(defaultLabel(i))}</legend>
            <div class="field">
              <label for="${id}-name">Name (optional)</label>
              <input id="${id}-name" type="text" maxlength="40" data-kind="${kind}" data-index="${i}" data-field="name"
                value="${esc(g.name || '')}" placeholder="${i === 0 ? 'e.g. Current page' : 'e.g. Short form'}" />
            </div>
            <div class="field-grid">${inputs}</div>
            ${kind === 'conv' ? '<p class="group-preview" data-preview></p>' : ''}
          </fieldset>`;
      })
      .join('');

    if (kind === 'conv') st.groups.forEach((_, i) => updatePreview(i));

    const n = st.groups.length;
    $(cfg.countLabel).textContent = `${n} groups: control + ${n - 1} ${n - 1 === 1 ? 'variant' : 'variants'}`;
    $(cfg.add).disabled = n >= 5;
    $(cfg.remove).disabled = n <= 2;
    updateBonferroniUI(kind);
  }

  function updatePreview(i) {
    const card = $$('#conv-groups .group-card')[i];
    if (!card) return;
    const g = state.conv.groups[i];
    const v = S.parseWholeNumber(g.visitors);
    const c = S.parseWholeNumber(g.conversions);
    const out = $('[data-preview]', card);
    out.textContent = v >= 1 && c >= 0 && c <= v ? `Conversion rate: ${pct((c / v) * 100, 2)}` : '';
  }

  function updateBonferroniUI(kind) {
    const prefix = kind === 'conv' ? 'conv' : 'mean';
    const wrap = $(`#${prefix}-bonf-wrap`);
    const comparisons = state[kind].groups.length - 1;
    wrap.hidden = comparisons < 2;
    if (comparisons < 2) {
      $(kind === 'conv' ? '#input-bonferroni' : '#mean-bonferroni').checked = false;
      return;
    }
    const level = Number($(kind === 'conv' ? '#input-significance-confidence' : '#mean-confidence').value);
    $(`#${prefix}-bonf-hint`).textContent =
      `You are comparing ${comparisons} variants against the control. Without a correction, the chance of at least one false positive is about ` +
      `${nf(S.familyWiseErrorRate(level, comparisons) * 100, 1)}% instead of ${100 - level}%.`;
  }

  function updateTestTypeHints() {
    $('#testtype-hint').textContent =
      $('#testtype').value === 'one_tailed'
        ? 'Best for optimization experiments aiming for improvements.'
        : 'Use two-tailed if any difference (good or bad) matters.';
    const oneTailed = 'Use one-tailed if you only care about improvements. A variant that is worse than control can never be flagged as significant.';
    const twoTailed = 'Use two-tailed to detect any significant difference, positive or negative.';
    $('#conv-testtype-hint').textContent = $('#conv-testtype').value === 'one_tailed' ? oneTailed : twoTailed;
    $('#mean-testtype-hint').textContent = $('#mean-testtype').value === 'one_tailed' ? oneTailed : twoTailed;
  }

  function addGroup(kind) {
    if (state[kind].groups.length >= 5) return;
    state[kind].groups.push(blankGroup(kind));
    state.example[kind] = false;
    renderGroups(kind);
  }

  function removeGroup(kind) {
    if (state[kind].groups.length <= 2) return;
    state[kind].groups.pop();
    renderGroups(kind);
  }

  function biz(kind) {
    return kind === 'conv'
      ? { visitors: '#biz-visitors', value: '#biz-value', months: '#biz-months', currency: '#biz-currency' }
      : { visitors: '#mean-biz-visitors', value: null, months: '#mean-biz-months', currency: '#mean-biz-currency' };
  }

  function loadExample(kind) {
    state[kind].groups = cloneGroups(EXAMPLES[kind]);
    if (kind === 'conv') {
      state.conv.split = 'even';
      $('#conv-split').value = 'even';
    }
    const b = biz(kind);
    $(b.visitors).value = '60000';
    if (b.value) $(b.value).value = '85';
    $(b.months).value = '12';
    $(b.currency).value = '$';
    state.example[kind] = true;
    renderGroups(kind);
    run(kind);
  }

  function clearAll(kind) {
    state[kind].groups = [blankGroup(kind), blankGroup(kind)];
    if (kind === 'conv') {
      state.conv.split = 'even';
      $('#conv-split').value = 'even';
    }
    const b = biz(kind);
    $(b.visitors).value = '';
    if (b.value) $(b.value).value = '';
    $(b.months).value = '12';
    state.example[kind] = false;
    renderGroups(kind);
    $(`#${kind}-results`).innerHTML = emptyState('Enter your numbers and press Analyze Results.');
    showErrors(`#${kind}-errors`, []);
    state.last[kind] = null;
  }

  /* ================================================================ */
  /* 1. PLAN                                                            */
  /* ================================================================ */

  function readPlan() {
    return {
      numVariants: parseInt($('#input-variants-count').value, 10),
      conversionRate: S.parseDecimal($('#input-cvr').value),
      expectedUplift: S.parseDecimal($('#input-expected-uplift').value),
      dailyVisitors: S.parseDecimal($('#input-daily-visitors').value),
      confidenceLevel: Number($('#input-confidence').value),
      power: Number($('#input-stat-power').value),
      testType: $('#testtype').value,
    };
  }

  function planText(p, r) {
    const abs = (p.conversionRate * p.expectedUplift) / 100;
    const target = p.conversionRate * (1 + p.expectedUplift / 100);
    return [
      'A/B test plan (Uplift Lab)',
      '',
      `Baseline conversion rate: ${pct(p.conversionRate)}`,
      `Minimum detectable effect: ${p.expectedUplift}% relative (${signed(abs, 2, ' pp')}, ${pct(p.conversionRate)} to ${pct(target)})`,
      `Variants including control: ${p.numVariants}`,
      `Daily visitors: ${nf(p.dailyVisitors)}`,
      `Test type: ${tailName(p.testType)}, ${p.confidenceLevel}% confidence, ${p.power}% power`,
      `Required sample: ${nf(r.samplesNeeded)} visitors in total (${nf(r.samplesPerVariant)} per variant)`,
      `Run time: ${r.duration} ${r.duration === 1 ? 'day' : 'days'}. Plan for ${r.fullWeeks} full ${r.fullWeeks === 1 ? 'week' : 'weeks'} (${r.fullWeeks * 7} days) so every day of the week is covered evenly.`,
    ].join('\n');
  }

  function runPlan() {
    const p = readPlan();
    const errors = S.validateDurationInputs(p);
    showErrors('#plan-errors', errors, 'Please fix the following before calculating:');
    const out = $('#plan-results');
    if (errors.length) {
      out.innerHTML = emptyState('Fix the highlighted inputs to see your test duration.');
      state.last.plan = null;
      return;
    }

    const r = S.calculateTestDuration(p);
    state.last.plan = { p, r };
    const abs = (p.conversionRate * p.expectedUplift) / 100;
    const target = p.conversionRate * (1 + p.expectedUplift / 100);

    out.innerHTML = `
      <section class="band hero" aria-labelledby="plan-hero-label">
        <p class="band-label" id="plan-hero-label">Recommended test duration</p>
        <p class="kpi"><span class="kpi-num">${nf(r.duration)}</span><span class="kpi-unit">${r.duration === 1 ? 'day' : 'days'}</span></p>
        <p class="band-sub">About ${(r.duration / 7).toFixed(1)} weeks. Plan for <strong>${r.fullWeeks} full ${r.fullWeeks === 1 ? 'week' : 'weeks'} (${r.fullWeeks * 7} days)</strong> so every day of the week is covered evenly.</p>
        <dl class="band-stats">
          <div><dt>Total sample</dt><dd>${nf(r.samplesNeeded)} visitors</dd></div>
          <div><dt>Per variant</dt><dd>${nf(r.samplesPerVariant)} visitors</dd></div>
          <div><dt>Lift to detect</dt><dd>${signed(abs, 2, ' pp')} (${pct(p.conversionRate)} to ${pct(target)})</dd></div>
        </dl>
      </section>

      <section class="card">
        <div class="card-split">
          <h3 class="card-title">Test plan</h3>
          <button type="button" class="btn btn-small btn-secondary" data-action="plan-copy">Copy test plan</button>
        </div>
        <details class="disclosure">
          <summary>View statistical parameters</summary>
          <div class="disclosure-body">
            <table class="kv">
              <tbody>
                <tr><th scope="row">Test type</th><td>${p.testType === 'one_tailed' ? 'One-tailed' : 'Two-tailed'}</td></tr>
                <tr><th scope="row">Confidence level</th><td>${p.confidenceLevel}%</td></tr>
                <tr><th scope="row">Statistical power</th><td>${p.power}%</td></tr>
                <tr><th scope="row">Z-alpha</th><td>${r.zAlpha.toFixed(4)}</td></tr>
                <tr><th scope="row">Z-beta</th><td>${r.zBeta.toFixed(4)}</td></tr>
                <tr><th scope="row">Confidence constant</th><td>${r.confidenceConstant.toFixed(4)}</td></tr>
              </tbody>
            </table>
          </div>
        </details>
      </section>

      ${chartCard('chart-plan-uplift', 'Duration vs minimum detectable effect', 'Smaller effects need far longer tests. The orange point is your current setting.')}
      ${chartCard('chart-plan-confidence', 'Duration vs confidence level', 'Each step up in confidence adds days. The orange point is your current setting.')}
      ${chartCard('chart-plan-traffic', 'Duration vs daily traffic', 'What if you could send more (or less) traffic to the test? More traffic helps, with diminishing returns. The orange point is your current traffic.')}
    `;

    const uplift = r.chartData;
    registerChart('chart-plan-uplift', (el) =>
      C.line(el, {
        title: 'Test duration by minimum detectable effect',
        desc: `At a ${p.expectedUplift}% uplift the test needs ${r.duration} days.`,
        categories: uplift.map((d) => d.label),
        values: uplift.map((d) => d.days),
        currentIndex: uplift.findIndex((d) => d.isCurrent),
        xLabel: 'Minimum detectable effect (relative uplift)',
        yLabel: 'Days',
        format: (v) => nf(v),
        tip: (i) => `${uplift[i].label} uplift: ${nf(uplift[i].days)} days`,
      })
    );
    const byConf = S.durationByConfidence(p);
    registerChart('chart-plan-confidence', (el) =>
      C.line(el, {
        title: 'Test duration by confidence level',
        desc: `At ${p.confidenceLevel}% confidence the test needs ${r.duration} days.`,
        categories: byConf.map((d) => d.label),
        values: byConf.map((d) => d.days),
        currentIndex: byConf.findIndex((d) => d.isCurrent),
        xLabel: 'Confidence level',
        yLabel: 'Days',
        color: C.theme().series[2],
        format: (v) => nf(v),
        tip: (i) => `${byConf[i].label} confidence: ${nf(byConf[i].days)} days`,
      })
    );
    const byTraffic = S.durationByTraffic(p);
    registerChart('chart-plan-traffic', (el) =>
      C.line(el, {
        title: 'Test duration by daily traffic',
        desc: `At ${nf(p.dailyVisitors)} visitors a day the test needs ${r.duration} days.`,
        categories: byTraffic.map((d) => nf(d.dailyVisitors)),
        values: byTraffic.map((d) => d.days),
        currentIndex: byTraffic.findIndex((d) => d.isCurrent),
        xLabel: 'Daily visitors (all variants)',
        yLabel: 'Days',
        color: C.theme().series[3],
        format: (v) => nf(v),
        tip: (i) => `${nf(byTraffic[i].dailyVisitors)} visitors a day: ${nf(byTraffic[i].days)} days`,
      })
    );
    announce(`Recommended duration: ${r.duration} days.`);
  }

  function runMde() {
    const p = readPlan();
    const days = S.parseDecimal($('#input-planned-days').value);
    const errors = S.validateDurationInputs(Object.assign({}, p, { expectedUplift: 10 }));
    // The uplift field is not an input here, so only the other fields matter.
    const relevant = errors.filter((e) => !/uplift|exceed 100%/i.test(e));
    if (!isFinite(days) || days < 1) relevant.push('Planned run time must be at least 1 day.');
    showErrors('#mde-errors', relevant);
    const out = $('#mde-result');
    if (relevant.length) {
      out.innerHTML = '';
      return;
    }
    const m = S.mdeForDuration(Object.assign({}, p, { days }));
    out.innerHTML = m.feasible
      ? `<p class="mde-line">In <strong>${nf(days)} days</strong> you can reliably detect an uplift of about <strong class="accent">${nf(m.upliftPct, 1)}%</strong>.</p>
         <p class="hint">That is ${signed(m.absolutePP, 2, ' pp')}, from ${pct(p.conversionRate)} to ${pct(m.targetRatePct)}, using ${nf(m.totalSample)} visitors (${nf(m.perVariant)} per variant). Smaller effects would need a longer test.</p>`
      : `<p class="notice notice-warn">With this traffic and baseline, the detectable effect would push the rate past 100%. Run the test longer or increase traffic.</p>`;
  }

  /* ================================================================ */
  /* 2. CONVERSION SIGNIFICANCE                                         */
  /* ================================================================ */

  function readConv() {
    const st = state.conv;
    const groups = st.groups.map((g, i) => ({
      label: groupLabel(i, g),
      visitors: S.parseWholeNumber(g.visitors),
      conversions: S.parseWholeNumber(g.conversions),
    }));
    const errors = S.validateTestData(groups);
    let shares = null;
    if (st.split === 'custom') {
      shares = st.groups.map((g) => S.parseDecimal(g.share));
      if (shares.some((s) => !(s > 0))) errors.push('Enter a positive intended traffic share for every group, or switch back to an even split.');
    }
    return {
      groups,
      shares,
      errors,
      testType: $('#conv-testtype').value,
      level: Number($('#input-significance-confidence').value),
      bonferroni: $('#input-bonferroni').checked && groups.length > 2,
    };
  }

  function readBiz(kind) {
    const b = biz(kind);
    const visitors = S.parseDecimal($(b.visitors).value);
    const months = S.parseWholeNumber($(b.months).value);
    const value = b.value ? S.parseDecimal($(b.value).value) : NaN;
    const currency = ($(b.currency).value || '').trim() || '$';
    if (!(visitors > 0) || !(months >= 1)) return null;
    return { visitors, months, value: value > 0 ? value : null, currency };
  }

  function analyzeConv(input) {
    const { groups, shares, testType, level, bonferroni } = input;
    const control = groups[0];
    const variants = groups.slice(1);
    const comparisons = bonferroni ? variants.length : 1;
    const bayes = S.bayesianCompare(groups.map((g) => ({ visitors: g.visitors, conversions: g.conversions })));

    const rows = variants.map((g, i) => {
      const st = S.calculateSignificance({ convA: control.conversions, nA: control.visitors, convB: g.conversions, nB: g.visitors, testType, confidenceLevel: level, comparisons });
      const required = S.CONFIDENCE_LEVELS.map((l) => ({
        level: l,
        conversions: S.requiredConversions({ convA: control.conversions, nA: control.visitors, nB: g.visitors, confidenceLevel: l, testType, comparisons }),
        current: g.conversions,
      }));
      const target = required.find((r) => r.level === level);
      return {
        label: g.label,
        visitors: g.visitors,
        conversions: g.conversions,
        rate: st.variantRate,
        uplift: st.uplift,
        difference: st.difference,
        confidence: st.confidence,
        pValue: st.pValue,
        adjustedPValue: st.adjustedPValue,
        ci: st.ci,
        isWinner: st.isWinner,
        isLoser: st.isLoser,
        isSignificant: st.isSignificant,
        required,
        moreNeeded: target && target.conversions != null ? Math.max(0, target.conversions - g.conversions) : null,
        bayes: bayes[i + 1],
      };
    });

    const res = {
      settings: { testType, level, comparisons: variants.length, corrected: bonferroni },
      control: { label: control.label, visitors: control.visitors, conversions: control.conversions, rate: (control.conversions / control.visitors) * 100, bayes: bayes[0] },
      rows,
      srm: S.sampleRatioCheck(groups.map((g) => g.visitors), shares),
      customSplit: !!shares,
      notes: [],
    };

    // Data-quality notes
    const tiny = groups.filter((g) => g.conversions < 10 || g.visitors - g.conversions < 10);
    const small = groups.filter((g) => !tiny.includes(g) && g.conversions < 100);
    if (tiny.length) res.notes.push({ tone: 'warn', html: `<strong>Very little data.</strong> ${esc(tiny.map((g) => g.label).join(', '))} ${tiny.length === 1 ? 'has' : 'have'} fewer than 10 conversions or non-conversions. The normal approximation behind these p-values is unreliable here, so collect more data before deciding.` });
    if (small.length) res.notes.push({ tone: 'info', html: `<strong>Thin data.</strong> ${esc(small.map((g) => g.label).join(', '))} ${small.length === 1 ? 'has' : 'have'} fewer than 100 conversions. Expect the result to move as more data arrives.` });
    if (variants.length > 1 && !bonferroni) res.notes.push({ tone: 'info', html: `<strong>Multiple variants, no correction.</strong> With ${variants.length} variants at ${level}% confidence, the chance of at least one false positive is about ${nf(S.familyWiseErrorRate(level, variants.length) * 100, 1)}%. Turn on the Bonferroni correction for a stricter call.` });

    // Business impact
    const b = readBiz('conv');
    if (b) {
      res.biz = {
        input: b,
        rows: rows.map((r) => {
          const eff = { estimate: r.difference / 100, lower: r.ci.lower / 100, upper: r.ci.upper / 100 };
          const base = { visitorsPerMonth: b.visitors, months: b.months };
          return {
            label: r.label,
            conversions: S.projectImpact(Object.assign({}, base, eff, { multiplier: 1 })),
            value: b.value ? S.projectImpact(Object.assign({}, base, eff, { multiplier: b.value })) : null,
          };
        }),
      };
    }

    res.verdict = convVerdict(res);
    return res;
  }

  const upliftPhrase = (r) => `${r.uplift === null ? 'n/a' : signed(r.uplift, 1, '%')} relative uplift (${signed(r.difference, 2, ' pp')})`;

  function convVerdict(res) {
    const s = res.settings;
    const rows = res.rows;
    const winners = rows.filter((r) => r.isWinner);
    const losers = rows.filter((r) => r.isLoser);
    let focus, type, title, sub;
    if (winners.length) {
      focus = winners.reduce((a, b) => (b.rate > a.rate ? b : a));
      type = 'win';
      title = winners.length === 1 ? `${focus.label} is a statistically significant winner` : `${winners.length} variants beat the control; ${focus.label} leads`;
      sub = `${upliftPhrase(focus)} versus control at ${pct(focus.confidence, 1)} confidence (target ${s.level}%).`;
    } else if (losers.length) {
      focus = losers.reduce((a, b) => (b.rate < a.rate ? b : a));
      type = 'lose';
      title = `No winner: ${focus.label} is significantly worse than control`;
      sub = `${upliftPhrase(focus)} versus control, significant at the ${s.level}% level.`;
    } else {
      focus = rows.reduce((a, b) => (b.confidence > a.confidence ? b : a));
      type = 'none';
      title = 'No statistically significant difference yet';
      sub = rows.every((r) => r.difference <= 0)
        ? `No variant is ahead of the control yet (target ${s.level}% confidence).`
        : `The closest is ${focus.label} at ${pct(focus.confidence, 1)} confidence (target ${s.level}%).` +
          (focus.moreNeeded ? ` At its current visitor count it would need about ${nf(focus.moreNeeded)} more conversions to reach the target.` : '');
    }
    return {
      type,
      title,
      sub,
      focus,
      kpis: [
        ['Relative uplift', focus.uplift === null ? 'n/a' : signed(focus.uplift, 1, '%')],
        ['Confidence (1 \u2212 p)', pct(focus.confidence, 1)],
        ['Chance to beat control', pct(focus.bayes.probBeatControl * 100, 1)],
        ['Expected loss if shipped', lossFmt(focus.bayes.expectedLossPP)],
      ],
    };
  }

  function convTable(res) {
    const s = res.settings;
    const c = res.control;
    return `
      <section class="card">
        <h3 class="card-title">Results by group</h3>
        <div class="table-wrap" tabindex="0" role="region" aria-label="Results by group">
          <table class="data table-print-trim">
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col">Result</th>
                <th scope="col" class="num">Conv. rate</th>
                <th scope="col" class="num">Uplift</th>
                <th scope="col" class="num">Confidence (1 ${MINUS} p)</th>
                <th scope="col" class="num">${s.level}% CI (pp)</th>
                <th scope="col" class="num">Chance to beat control</th>
                <th scope="col" class="num">p-value${s.corrected ? ' (adj.)' : ''}</th>
                <th scope="col" class="num">Conversions</th>
              </tr>
            </thead>
            <tbody>
              <tr class="row-control">
                <th scope="row">${esc(c.label)}</th>
                <td class="dim">Baseline</td>
                <td class="num">${pct(c.rate)}</td>
                <td class="num dim">&mdash;</td><td class="num dim">&mdash;</td><td class="num dim">&mdash;</td><td class="num dim">&mdash;</td><td class="num dim">&mdash;</td>
                <td class="num">${nf(c.conversions)} <span class="dim">of ${nf(c.visitors)}</span></td>
              </tr>
              ${res.rows
                .map(
                  (r) => `
              <tr>
                <th scope="row">${esc(r.label)}</th>
                <td>${badge(r)}</td>
                <td class="num">${pct(r.rate)}</td>
                <td class="num">${r.uplift === null ? 'n/a' : signed(r.uplift, 2, '%')}</td>
                <td class="num">${pct(r.confidence)}</td>
                <td class="num">${signed(r.ci.lower)} to ${signed(r.ci.upper)}</td>
                <td class="num">${pct(r.bayes.probBeatControl * 100, 1)}</td>
                <td class="num">${formatP(r.adjustedPValue)}</td>
                <td class="num">${nf(r.conversions)} <span class="dim">of ${nf(r.visitors)}</span></td>
              </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
        <p class="hint">Confidence is (1 ${MINUS} p-value) &times; 100${s.corrected ? ' after Bonferroni correction' : ''}; it is not the probability that a variant is best (see the Bayesian view for that). The interval is two-sided and shows the absolute difference from control in percentage points, so a one-tailed result can still have an interval that touches 0.</p>
      </section>`;
  }

  const lossFmt = (x) => nf(x, x < 0.01 ? 3 : 2) + ' pp';

  function bayesCard(res) {
    const all = [res.control].concat(res.rows);
    const none = '<span class="dim">&mdash;</span>';
    return `
      <section class="card">
        <h3 class="card-title">Bayesian view</h3>
        <p class="hint hint-lead">A second opinion in plain probabilities. Uses a uniform prior, so the data does the talking. Intervals are 95% credible intervals.</p>
        <div class="table-wrap" tabindex="0" role="region" aria-label="Bayesian results by group">
          <table class="data">
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col" class="num">Chance to beat control</th>
                <th scope="col" class="num">Chance to be best</th>
                <th scope="col" class="num">Expected loss if shipped</th>
                <th scope="col" class="num">Typical uplift</th>
                <th scope="col" class="num">Likely true rate</th>
              </tr>
            </thead>
            <tbody>
              ${all
                .map((g, i) => {
                  const b = g.bayes;
                  return `
              <tr${i === 0 ? ' class="row-control"' : ''}>
                <th scope="row">${esc(g.label)}</th>
                <td class="num">${i === 0 ? none : pct(b.probBeatControl * 100, 1)}</td>
                <td class="num">${pct(b.probBest * 100, 1)}</td>
                <td class="num">${i === 0 ? none : lossFmt(b.expectedLossPP)}</td>
                <td class="num">${i === 0 ? none : `${signed(b.medianUpliftPct, 1, '%')}<span class="sub">${signed(b.upliftCI[0], 1, '%')} to ${signed(b.upliftCI[1], 1, '%')}</span>`}</td>
                <td class="num">${pct(b.rate)}<span class="sub">${pct(b.rateCI[0])} to ${pct(b.rateCI[1])}</span></td>
              </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
        <p class="hint">Expected loss is the conversion rate you would give up, on average, if you shipped the variant and it turned out to be worse than control. Small is good.</p>
      </section>`;
  }

  function bizCard(bz, kind, metricLabel) {
    const b = bz.input;
    const isConv = kind === 'conv';
    const cur = b.currency;
    const head = isConv
      ? `<th scope="col">Variant</th><th scope="col" class="num">Extra conversions (low)</th><th scope="col" class="num">Expected</th><th scope="col" class="num">Optimistic (high)</th>${b.value ? '<th scope="col" class="num">Value (low)</th><th scope="col" class="num">Value expected</th><th scope="col" class="num">Value (high)</th>' : ''}`
      : `<th scope="col">Variant</th><th scope="col" class="num">Low</th><th scope="col" class="num">Expected</th><th scope="col" class="num">High</th>`;
    const body = bz.rows
      .map((r) => {
        if (isConv) {
          const c = r.conversions;
          let cells = `<th scope="row">${esc(r.label)}</th><td class="num">${signed(c.low, 0)}</td><td class="num strong">${signed(c.expected, 0)}</td><td class="num">${signed(c.high, 0)}</td>`;
          if (r.value) cells += `<td class="num">${money(r.value.low, cur, 0, true)}</td><td class="num strong">${money(r.value.expected, cur, 0, true)}</td><td class="num">${money(r.value.high, cur, 0, true)}</td>`;
          return `<tr>${cells}</tr>`;
        }
        const v = r.value;
        return `<tr><th scope="row">${esc(r.label)}</th><td class="num">${money(v.low, cur, 0, true)}</td><td class="num strong">${money(v.expected, cur, 0, true)}</td><td class="num">${money(v.high, cur, 0, true)}</td></tr>`;
      })
      .join('');
    const what = isConv
      ? `${nf(b.visitors)} visitors a month${b.value ? ` at ${cur}${nf(b.value, 2)} per conversion` : ''}`
      : `${nf(b.visitors)} visitors a month, based on ${esc(metricLabel.toLowerCase())}`;
    return `
      <section class="card">
        <h3 class="card-title">Projected business impact</h3>
        <p class="hint hint-lead">Over ${b.months} ${b.months === 1 ? 'month' : 'months'}, for ${what}. Low and high use the ends of the confidence interval, so the range shows what is plausible, not just the best guess.</p>
        <div class="table-wrap" tabindex="0" role="region" aria-label="Projected business impact"><table class="data"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
        <p class="hint">Assumes the effect holds, traffic stays constant and nothing seasonal interferes. A negative low end means the data cannot rule out a loss.</p>
      </section>`;
  }

  function convInsights(res) {
    const s = res.settings;
    return `
      <section class="card">
        <h3 class="card-title">Insights</h3>
        <div class="insights">
          ${res.rows
            .map((r) => {
              const items = [];
              if (r.isWinner) items.push(`Statistically significant improvement with ${pct(r.confidence)} confidence (target ${s.level}%).`);
              else if (r.isLoser) items.push(`Statistically significant decline versus control with ${pct(r.confidence)} confidence (target ${s.level}%).`);
              else if (r.uplift !== null && r.uplift < 0) items.push(s.testType === 'one_tailed' ? 'Converting below the control. A one-tailed test can only confirm improvements; switch to two-tailed to test whether it is significantly worse.' : 'Converting below the control, but the difference is not statistically significant yet.');
              else items.push(`Not enough evidence for a statistically significant ${s.testType === 'one_tailed' ? 'improvement' : 'difference'} yet.`);
              if (!r.isSignificant && r.difference > 0 && r.moreNeeded != null) items.push(`At its current visitor count it would need about ${nf(r.moreNeeded)} more conversions to reach ${s.level}% confidence.`);
              if (!r.isSignificant && r.difference > 0) items.push('Consider extending the test or increasing traffic.');
              items.push(`Bayesian view: ${pct(r.bayes.probBeatControl * 100, 1)} chance to beat control, expected loss ${lossFmt(r.bayes.expectedLossPP)} if shipped.`);
              return `<div class="insight"><h4>${esc(r.label)}</h4><ul>${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>`;
            })
            .join('')}
        </div>
        <p class="hint">Based on a ${tailName(s.testType)} test at ${s.level}% target confidence${s.corrected ? `, Bonferroni-corrected for ${s.comparisons} comparisons` : ''}.</p>
      </section>`;
  }

  function requiredCard(res) {
    return `
      <section class="card no-print">
        <h3 class="card-title">Conversions needed</h3>
        <p class="hint hint-lead">The fewest conversions each variant needs, at its current visitor count, to be a significant improvement at each confidence level.</p>
        ${res.rows
          .map(
            (r) => `
          <details class="disclosure">
            <summary>${esc(r.label)}</summary>
            <div class="disclosure-body">
              <div class="table-wrap" tabindex="0" role="region" aria-label="Conversions needed for ${esc(r.label)}">
                <table class="data">
                  <thead><tr><th scope="col">Confidence level</th><th scope="col" class="num">Required conversions</th><th scope="col" class="num">Current conversions</th></tr></thead>
                  <tbody>${r.required.map((q) => `<tr><th scope="row">${q.level}%</th><td class="num">${q.conversions === null ? 'Not reachable' : nf(q.conversions)}</td><td class="num">${nf(q.current)}</td></tr>`).join('')}</tbody>
                </table>
              </div>
            </div>
          </details>`
          )
          .join('')}
      </section>`;
  }

  function srmNotice(res) {
    if (!res.srm || !res.srm.hasMismatch) return '';
    const p = res.srm.pValue < 0.0001 ? '< 0.0001' : '= ' + res.srm.pValue.toFixed(4);
    return `<p class="notice notice-warn" role="alert"><strong>Possible sample ratio mismatch</strong> (p ${p}). The visitor counts differ from the ${res.customSplit ? 'intended' : 'even'} split by more than chance explains. Check traffic allocation and tracking before trusting these results.${res.customSplit ? '' : ' This check assumes traffic was meant to be split evenly; use a custom split if it was not.'}</p>`;
  }

  function densitySeries(res) {
    const all = [res.control].concat(res.rows);
    const th = C.theme();
    const stats = all.map((g) => {
      const a = g.bayes.alpha;
      const b = g.bayes.beta;
      return { a, b, m: a / (a + b), sd: Math.sqrt((a * b) / ((a + b) * (a + b) * (a + b + 1))) };
    });
    const lo = Math.max(0, Math.min.apply(null, stats.map((s) => s.m - 4.5 * s.sd)));
    const hi = Math.min(1, Math.max.apply(null, stats.map((s) => s.m + 4.5 * s.sd)));
    const N = 180;
    const xs = Array.from({ length: N }, (_, i) => lo + ((hi - lo) * i) / (N - 1));
    return {
      range: (hi - lo) * 100,
      series: all.map((g, i) => ({
        name: g.label,
        color: i === 0 ? th.neutral : th.series[((i - 1) % 4) + 1],
        points: xs.map((x) => [x, S.betaPdf(x, stats[i].a, stats[i].b)]),
      })),
    };
  }

  function renderConv(res) {
    const s = res.settings;
    const out = $('#conv-results');
    out.innerHTML = [
      state.example.conv ? exampleNotice() : '',
      verdictBand('conv', res.verdict),
      srmNotice(res),
      noticeList(res.notes),
      convTable(res),
      chartCard('chart-conv-forest', 'Difference versus control', `Each bar is the ${s.level}% confidence interval for the change in conversion rate, in percentage points. Bars that stay to the right of the dashed line are improvements.`),
      chartCard('chart-conv-density', 'Where each true conversion rate probably sits', 'Bayesian posterior curves. The less two curves overlap, the more certain the difference.'),
      bayesCard(res),
      res.biz ? bizCard(res.biz, 'conv') : '',
      convInsights(res),
      requiredCard(res),
      PEEKING_NOTE,
      actionsCard('conv'),
      checklistCard(),
    ].join('');

    registerChart('chart-conv-forest', (el) =>
      C.forest(el, {
        title: 'Difference in conversion rate versus control',
        desc: res.rows.map((r) => `${r.label}: ${signed(r.difference)} pp, interval ${signed(r.ci.lower)} to ${signed(r.ci.upper)}`).join('. '),
        rows: res.rows.map((r) => ({ label: r.label, est: r.difference, lo: r.ci.lower, hi: r.ci.upper, tone: r.isWinner ? 'good' : r.isLoser ? 'bad' : 'neutral' })),
        axisLabel: `Difference in conversion rate, percentage points (${s.level}% CI)`,
        decimals: 2,
        unit: ' pp',
      })
    );
    const dens = densitySeries(res);
    const xDec = dens.range < 1.5 ? 2 : dens.range < 15 ? 1 : 0;
    registerChart('chart-conv-density', (el) =>
      C.density(el, {
        title: 'Posterior distributions of the true conversion rate',
        desc: [res.control].concat(res.rows).map((g) => `${g.label}: likely ${pct(g.bayes.rate)}`).join('. '),
        series: densitySeries(res).series,
        xLabel: 'True conversion rate',
        xFormat: (v) => nf(v * 100, xDec) + '%',
      })
    );
    announce(`${res.verdict.title}. ${res.verdict.sub}`);
  }

  function convSummary(res) {
    const s = res.settings;
    const c = res.control;
    const lines = ['A/B test readout (Uplift Lab)', ''];
    lines.push(`Test: ${tailName(s.testType)}, ${s.level}% target confidence${s.corrected ? `, Bonferroni-corrected for ${s.comparisons} comparisons` : ''}`);
    lines.push(`${c.label}: ${nf(c.visitors)} visitors, ${nf(c.conversions)} conversions (${pct(c.rate)})`);
    res.rows.forEach((r) => {
      lines.push(
        `${r.label}: ${nf(r.visitors)} visitors, ${nf(r.conversions)} conversions (${pct(r.rate)}); uplift ${r.uplift === null ? 'n/a' : signed(r.uplift, 2, '%')}; confidence ${pct(r.confidence)}; ${s.level}% CI ${signed(r.ci.lower)} to ${signed(r.ci.upper)} pp; chance to beat control ${pct(r.bayes.probBeatControl * 100, 1)}; ${statusText(r)}`
      );
    });
    lines.push('', `Verdict: ${res.verdict.title}. ${res.verdict.sub}`);
    if (res.srm && res.srm.hasMismatch) lines.push('Warning: possible sample ratio mismatch. Check traffic allocation before trusting these results.');
    res.notes.forEach((n) => lines.push('Note: ' + n.html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&')));
    if (res.biz) {
      const b = res.biz.input;
      lines.push('', `Projected impact over ${b.months} months at ${nf(b.visitors)} visitors a month:`);
      res.biz.rows.forEach((r) => {
        lines.push(`${r.label}: ${signed(r.conversions.expected, 0)} conversions (${signed(r.conversions.low, 0)} to ${signed(r.conversions.high, 0)})${r.value ? `, ${money(r.value.expected, b.currency, 0, true)} (${money(r.value.low, b.currency, 0, true)} to ${money(r.value.high, b.currency, 0, true)})` : ''}`);
      });
    }
    return lines.join('\n');
  }

  function convCsv(res) {
    const s = res.settings;
    const header = ['Group', 'Visitors', 'Conversions', 'Conversion rate %', 'Uplift %', 'p-value', 'Adjusted p-value', 'Confidence %', `CI lower (pp, ${s.level}%)`, `CI upper (pp, ${s.level}%)`, 'Chance to beat control %', 'Chance to be best %', 'Expected loss (pp)', 'Result'];
    const rows = [header, [res.control.label, res.control.visitors, res.control.conversions, res.control.rate.toFixed(4), '', '', '', '', '', '', '', (res.control.bayes.probBest * 100).toFixed(2), '', 'Baseline']];
    res.rows.forEach((r) => {
      rows.push([r.label, r.visitors, r.conversions, r.rate.toFixed(4), r.uplift === null ? '' : r.uplift.toFixed(4), r.pValue.toFixed(6), r.adjustedPValue.toFixed(6), r.confidence.toFixed(4), r.ci.lower.toFixed(4), r.ci.upper.toFixed(4), (r.bayes.probBeatControl * 100).toFixed(2), (r.bayes.probBest * 100).toFixed(2), r.bayes.expectedLossPP.toFixed(4), statusText(r)]);
    });
    return csvRows(rows);
  }

  function runConv() {
    const input = readConv();
    showErrors('#conv-errors', input.errors, 'Please fix the following before analyzing:');
    if (input.errors.length) {
      $('#conv-results').innerHTML = emptyState('Fix the highlighted inputs to see your results.');
      state.last.conv = null;
      return;
    }
    const res = analyzeConv(input);
    state.last.conv = res;
    renderConv(res);
  }

  /* ================================================================ */
  /* 3. MEAN METRICS                                                    */
  /* ================================================================ */

  function readMean() {
    const groups = state.mean.groups.map((g, i) => ({
      label: groupLabel(i, g),
      n: S.parseWholeNumber(g.n),
      mean: S.parseDecimal(g.mean),
      sd: S.parseDecimal(g.sd),
    }));
    return {
      groups,
      errors: S.validateMeanData(groups),
      metric: ($('#mean-metric').value || '').trim() || 'Average value',
      testType: $('#mean-testtype').value,
      level: Number($('#mean-confidence').value),
      bonferroni: $('#mean-bonferroni').checked && groups.length > 2,
    };
  }

  function analyzeMean(input) {
    const { groups, testType, level, bonferroni, metric } = input;
    const control = groups[0];
    const variants = groups.slice(1);
    const comparisons = bonferroni ? variants.length : 1;
    const rows = variants.map((g) => {
      const t = S.welchTest({ meanA: control.mean, sdA: control.sd, nA: control.n, meanB: g.mean, sdB: g.sd, nB: g.n, testType, confidenceLevel: level, comparisons });
      return { label: g.label, n: g.n, mean: g.mean, sd: g.sd, difference: t.difference, uplift: t.uplift, t: t.t, df: t.df, pValue: t.pValue, adjustedPValue: t.adjustedPValue, confidence: t.confidence, ci: t.ci, isWinner: t.isWinner, isLoser: t.isLoser, isSignificant: t.isSignificant };
    });
    const res = { metric, settings: { testType, level, comparisons: variants.length, corrected: bonferroni }, control: { label: control.label, n: control.n, mean: control.mean, sd: control.sd }, rows, notes: [] };

    const small = groups.filter((g) => g.n < 30);
    const modest = groups.filter((g) => g.n >= 30 && g.n < 1000);
    if (small.length) res.notes.push({ tone: 'warn', html: `<strong>Very small samples.</strong> ${esc(small.map((g) => g.label).join(', '))} ${small.length === 1 ? 'has' : 'have'} fewer than 30 observations. The t-test assumes roughly normal data, which skewed metrics like revenue rarely are at this size.` });
    else if (modest.length) res.notes.push({ tone: 'info', html: `<strong>Skewed metric?</strong> Revenue-style metrics have long tails. With fewer than about 1,000 visitors per group (${esc(modest.map((g) => g.label).join(', '))}), treat the result as indicative and consider a bootstrap.` });
    if (groups.some((g) => g.sd === 0)) res.notes.push({ tone: 'info', html: 'A standard deviation of 0 means every visitor had the same value. Check that you entered the standard deviation, not the average.' });
    if (variants.length > 1 && !bonferroni) res.notes.push({ tone: 'info', html: `<strong>Multiple variants, no correction.</strong> With ${variants.length} variants at ${level}% confidence, the chance of at least one false positive is about ${nf(S.familyWiseErrorRate(level, variants.length) * 100, 1)}%.` });

    const b = readBiz('mean');
    if (b) {
      res.biz = {
        input: b,
        rows: rows.map((r) => ({
          label: r.label,
          value: S.projectImpact({ visitorsPerMonth: b.visitors, months: b.months, estimate: r.difference, lower: r.ci.lower, upper: r.ci.upper, multiplier: 1 }),
        })),
      };
    }
    res.verdict = meanVerdict(res);
    return res;
  }

  function meanVerdict(res) {
    const s = res.settings;
    const rows = res.rows;
    const winners = rows.filter((r) => r.isWinner);
    const losers = rows.filter((r) => r.isLoser);
    const m = res.metric.toLowerCase();
    const phrase = (r) => `${r.uplift === null ? 'n/a' : signed(r.uplift, 1, '%')} relative (${signed(r.difference, 2)} in ${m})`;
    let focus, type, title, sub;
    if (winners.length) {
      focus = winners.reduce((a, b) => (b.difference > a.difference ? b : a));
      type = 'win';
      title = winners.length === 1 ? `${focus.label} significantly improves ${m}` : `${winners.length} variants beat the control; ${focus.label} leads`;
      sub = `${phrase(focus)} versus control at ${pct(focus.confidence, 1)} confidence (target ${s.level}%).`;
    } else if (losers.length) {
      focus = losers.reduce((a, b) => (b.difference < a.difference ? b : a));
      type = 'lose';
      title = `No winner: ${focus.label} significantly lowers ${m}`;
      sub = `${phrase(focus)} versus control, significant at the ${s.level}% level.`;
    } else {
      focus = rows.reduce((a, b) => (b.confidence > a.confidence ? b : a));
      type = 'none';
      title = 'No statistically significant difference yet';
      sub = rows.every((r) => r.difference <= 0) ? `No variant is ahead of the control yet (target ${s.level}% confidence).` : `The closest is ${focus.label} at ${pct(focus.confidence, 1)} confidence (target ${s.level}%).`;
    }
    return {
      type,
      title,
      sub,
      focus,
      kpis: [
        ['Relative uplift', focus.uplift === null ? 'n/a' : signed(focus.uplift, 1, '%')],
        [`Difference in ${m}`, signed(focus.difference, 2)],
        ['Confidence (1 \u2212 p)', pct(focus.confidence, 1)],
        ['p-value', formatP(focus.adjustedPValue)],
      ],
    };
  }

  function meanTable(res) {
    const s = res.settings;
    const c = res.control;
    return `
      <section class="card">
        <h3 class="card-title">Results by group</h3>
        <div class="table-wrap" tabindex="0" role="region" aria-label="Results by group">
          <table class="data">
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col">Result</th>
                <th scope="col" class="num">Average</th>
                <th scope="col" class="num">Difference</th>
                <th scope="col" class="num">Uplift</th>
                <th scope="col" class="num">Confidence (1 ${MINUS} p)</th>
                <th scope="col" class="num">${s.level}% CI</th>
                <th scope="col" class="num">p-value${s.corrected ? ' (adj.)' : ''}</th>
                <th scope="col" class="num">Std. dev.</th>
                <th scope="col" class="num">Visitors</th>
              </tr>
            </thead>
            <tbody>
              <tr class="row-control">
                <th scope="row">${esc(c.label)}</th>
                <td class="dim">Baseline</td>
                <td class="num">${nf(c.mean, 2)}</td>
                <td class="num dim">&mdash;</td><td class="num dim">&mdash;</td><td class="num dim">&mdash;</td><td class="num dim">&mdash;</td><td class="num dim">&mdash;</td>
                <td class="num">${nf(c.sd, 2)}</td>
                <td class="num">${nf(c.n)}</td>
              </tr>
              ${res.rows
                .map(
                  (r) => `
              <tr>
                <th scope="row">${esc(r.label)}</th>
                <td>${badge(r)}</td>
                <td class="num">${nf(r.mean, 2)}</td>
                <td class="num">${signed(r.difference, 2)}</td>
                <td class="num">${r.uplift === null ? 'n/a' : signed(r.uplift, 2, '%')}</td>
                <td class="num">${pct(r.confidence)}</td>
                <td class="num">${signed(r.ci.lower)} to ${signed(r.ci.upper)}</td>
                <td class="num">${formatP(r.adjustedPValue)}</td>
                <td class="num">${nf(r.sd, 2)}</td>
                <td class="num">${nf(r.n)}</td>
              </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
        <p class="hint">Welch's t-test (unequal variances). Confidence is (1 ${MINUS} p-value) &times; 100${s.corrected ? ' after Bonferroni correction' : ''}. The interval is two-sided and shows the difference in ${esc(res.metric.toLowerCase())}, so a one-tailed result can still have an interval that touches 0.</p>
      </section>`;
  }

  function renderMean(res) {
    const s = res.settings;
    $('#mean-results').innerHTML = [
      state.example.mean ? exampleNotice() : '',
      verdictBand('mean', res.verdict),
      noticeList(res.notes),
      meanTable(res),
      chartCard('chart-mean-forest', `Difference in ${res.metric.toLowerCase()} versus control`, `Each bar is the ${s.level}% confidence interval for the difference in the average. Bars that stay to the right of the dashed line are improvements.`),
      res.biz ? bizCard(res.biz, 'mean', res.metric) : '',
      PEEKING_NOTE,
      actionsCard('mean'),
      checklistCard(),
    ].join('');

    registerChart('chart-mean-forest', (el) =>
      C.forest(el, {
        title: `Difference in ${res.metric.toLowerCase()} versus control`,
        desc: res.rows.map((r) => `${r.label}: ${signed(r.difference)}, interval ${signed(r.ci.lower)} to ${signed(r.ci.upper)}`).join('. '),
        rows: res.rows.map((r) => ({ label: r.label, est: r.difference, lo: r.ci.lower, hi: r.ci.upper, tone: r.isWinner ? 'good' : r.isLoser ? 'bad' : 'neutral' })),
        axisLabel: `Difference in ${res.metric.toLowerCase()} (${s.level}% CI)`,
        decimals: 2,
        unit: '',
      })
    );
    announce(`${res.verdict.title}. ${res.verdict.sub}`);
  }

  function meanSummary(res) {
    const s = res.settings;
    const c = res.control;
    const lines = [`A/B test readout: ${res.metric} (Uplift Lab)`, ''];
    lines.push(`Test: Welch's t-test, ${tailName(s.testType)}, ${s.level}% target confidence${s.corrected ? `, Bonferroni-corrected for ${s.comparisons} comparisons` : ''}`);
    lines.push(`${c.label}: n=${nf(c.n)}, average ${nf(c.mean, 2)}, std. dev. ${nf(c.sd, 2)}`);
    res.rows.forEach((r) => {
      lines.push(`${r.label}: n=${nf(r.n)}, average ${nf(r.mean, 2)}, std. dev. ${nf(r.sd, 2)}; difference ${signed(r.difference, 2)}; uplift ${r.uplift === null ? 'n/a' : signed(r.uplift, 2, '%')}; p-value ${formatP(r.adjustedPValue)}; confidence ${pct(r.confidence)}; ${s.level}% CI ${signed(r.ci.lower)} to ${signed(r.ci.upper)}; ${statusText(r)}`);
    });
    lines.push('', `Verdict: ${res.verdict.title}. ${res.verdict.sub}`);
    res.notes.forEach((n) => lines.push('Note: ' + n.html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&')));
    if (res.biz) {
      const b = res.biz.input;
      lines.push('', `Projected impact over ${b.months} months at ${nf(b.visitors)} visitors a month:`);
      res.biz.rows.forEach((r) => lines.push(`${r.label}: ${money(r.value.expected, b.currency, 0, true)} (${money(r.value.low, b.currency, 0, true)} to ${money(r.value.high, b.currency, 0, true)})`));
    }
    return lines.join('\n');
  }

  function meanCsv(res) {
    const s = res.settings;
    const rows = [['Group', 'Sample size', 'Average', 'Std dev', 'Difference', 'Uplift %', 't', 'df', 'p-value', 'Adjusted p-value', 'Confidence %', `CI lower (${s.level}%)`, `CI upper (${s.level}%)`, 'Result']];
    rows.push([res.control.label, res.control.n, res.control.mean, res.control.sd, '', '', '', '', '', '', '', '', '', 'Baseline']);
    res.rows.forEach((r) => rows.push([r.label, r.n, r.mean, r.sd, r.difference.toFixed(6), r.uplift === null ? '' : r.uplift.toFixed(4), r.t.toFixed(4), r.df.toFixed(2), r.pValue.toFixed(6), r.adjustedPValue.toFixed(6), r.confidence.toFixed(4), r.ci.lower.toFixed(6), r.ci.upper.toFixed(6), statusText(r)]));
    return csvRows(rows);
  }

  function runMean() {
    const input = readMean();
    showErrors('#mean-errors', input.errors, 'Please fix the following before analyzing:');
    if (input.errors.length) {
      $('#mean-results').innerHTML = emptyState('Fix the highlighted inputs to see your results.');
      state.last.mean = null;
      return;
    }
    const res = analyzeMean(input);
    state.last.mean = res;
    renderMean(res);
  }

  /* ================================================================ */
  /* Run dispatcher, tabs                                               */
  /* ================================================================ */

  function scrollToResults(kind) {
    if (!window.matchMedia('(max-width: 959px)').matches) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const el = $('#' + kind + '-results');
    if (el) el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }

  function run(kind) {
    state.ran[kind] = true;
    if (kind === 'plan') runPlan();
    else if (kind === 'conv') runConv();
    else runMean();
  }

  function setTab(name, opts) {
    opts = opts || {};
    state.tab = name;
    TABS.forEach((t) => {
      const selected = t === name;
      const tab = $('#tab-' + t);
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $('#panel-' + t).hidden = !selected;
    });
    if (!opts.silent) {
      try { history.replaceState(null, '', '#' + HASH[name]); } catch (e) { /* file:// in some browsers */ }
    }
    if (!state.ran[name]) run(name);
    redrawCharts();
  }

  /* ================================================================ */
  /* Share link                                                         */
  /* ================================================================ */

  function toB64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromB64(b64) {
    let s = b64.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function collectState() {
    const cb = biz('conv');
    const mb = biz('mean');
    return {
      v: 1,
      tab: state.tab,
      plan: {
        daily: $('#input-daily-visitors').value,
        cvr: $('#input-cvr').value,
        uplift: $('#input-expected-uplift').value,
        variants: $('#input-variants-count').value,
        type: $('#testtype').value,
        conf: $('#input-confidence').value,
        power: $('#input-stat-power').value,
        days: $('#input-planned-days').value,
      },
      conv: {
        type: $('#conv-testtype').value,
        conf: $('#input-significance-confidence').value,
        split: state.conv.split,
        bonf: $('#input-bonferroni').checked,
        groups: state.conv.groups,
        biz: { visitors: $(cb.visitors).value, value: $(cb.value).value, months: $(cb.months).value, cur: $(cb.currency).value },
        example: state.example.conv,
      },
      mean: {
        metric: $('#mean-metric').value,
        type: $('#mean-testtype').value,
        conf: $('#mean-confidence').value,
        bonf: $('#mean-bonferroni').checked,
        groups: state.mean.groups,
        biz: { visitors: $(mb.visitors).value, months: $(mb.months).value, cur: $(mb.currency).value },
        example: state.example.mean,
      },
    };
  }

  function setValue(sel, v, maxLen) {
    const el = $(sel);
    if (el && v != null) el.value = String(v).slice(0, maxLen || 60);
  }

  function setSelect(sel, v) {
    const el = $(sel);
    if (el && $$('option', el).some((o) => o.value === String(v))) el.value = String(v);
  }

  function cleanGroups(kind, arr) {
    if (!Array.isArray(arr) || arr.length < 2) return [blankGroup(kind), blankGroup(kind)];
    const keys = ['name'].concat(KINDS[kind].fields.map((f) => f.key));
    if (kind === 'conv') keys.push('share');
    return arr.slice(0, 5).map((g) => {
      const out = {};
      keys.forEach((k) => { out[k] = String((g && g[k]) == null ? '' : g[k]).slice(0, 40); });
      return out;
    });
  }

  function applyState(s) {
    if (!s || s.v !== 1) return false;
    const p = s.plan || {};
    setValue('#input-daily-visitors', p.daily);
    setValue('#input-cvr', p.cvr);
    setValue('#input-expected-uplift', p.uplift);
    setValue('#input-variants-count', p.variants);
    setSelect('#testtype', p.type);
    setSelect('#input-confidence', p.conf);
    setSelect('#input-stat-power', p.power);
    setValue('#input-planned-days', p.days);

    const c = s.conv || {};
    setSelect('#conv-testtype', c.type);
    setSelect('#input-significance-confidence', c.conf);
    state.conv.split = c.split === 'custom' ? 'custom' : 'even';
    $('#conv-split').value = state.conv.split;
    state.conv.groups = cleanGroups('conv', c.groups);
    $('#input-bonferroni').checked = !!c.bonf;
    if (c.biz) {
      setValue('#biz-visitors', c.biz.visitors);
      setValue('#biz-value', c.biz.value);
      setValue('#biz-months', c.biz.months);
      setValue('#biz-currency', c.biz.cur, 4);
    }
    state.example.conv = !!c.example;

    const m = s.mean || {};
    setValue('#mean-metric', m.metric, 40);
    setSelect('#mean-testtype', m.type);
    setSelect('#mean-confidence', m.conf);
    state.mean.groups = cleanGroups('mean', m.groups);
    $('#mean-bonferroni').checked = !!m.bonf;
    if (m.biz) {
      setValue('#mean-biz-visitors', m.biz.visitors);
      setValue('#mean-biz-months', m.biz.months);
      setValue('#mean-biz-currency', m.biz.cur, 4);
    }
    state.example.mean = !!m.example;
    return TABS.includes(s.tab) ? s.tab : 'plan';
  }

  function shareLink() {
    const base = location.href.split('#')[0].split('?')[0];
    return `${base}?s=${toB64(JSON.stringify(collectState()))}#${HASH[state.tab]}`;
  }

  /* ================================================================ */
  /* Events                                                             */
  /* ================================================================ */

  function clampVariants() {
    const input = $('#input-variants-count');
    let n = parseInt(input.value, 10);
    if (Number.isNaN(n)) n = 2;
    input.value = Math.min(5, Math.max(2, n));
  }

  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;
    const kind = el.dataset.kind;
    switch (action) {
      case 'plan-calc': run('plan'); scrollToResults('plan'); break;
      case 'mde-calc': runMde(); break;
      case 'plan-inc': { const i = $('#input-variants-count'); i.value = Math.min(5, (parseInt(i.value, 10) || 2) + 1); break; }
      case 'plan-dec': { const i = $('#input-variants-count'); i.value = Math.max(2, (parseInt(i.value, 10) || 2) - 1); break; }
      case 'plan-copy': if (state.last.plan) toast((await copyText(planText(state.last.plan.p, state.last.plan.r))) ? 'Test plan copied' : 'Copy failed. Select and copy manually.'); break;
      case 'conv-analyze': run('conv'); scrollToResults('conv'); break;
      case 'mean-analyze': run('mean'); scrollToResults('mean'); break;
      case 'group-add': addGroup(kind); break;
      case 'group-remove': removeGroup(kind); break;
      case 'group-example': loadExample(kind); break;
      case 'group-clear': clearAll(kind); break;
      case 'conv-copy': if (state.last.conv) toast((await copyText(convSummary(state.last.conv))) ? 'Summary copied' : 'Copy failed. Select and copy manually.'); break;
      case 'mean-copy': if (state.last.mean) toast((await copyText(meanSummary(state.last.mean))) ? 'Summary copied' : 'Copy failed. Select and copy manually.'); break;
      case 'conv-csv': if (state.last.conv) downloadText(convCsv(state.last.conv), 'uplift-lab-conversion-results.csv', 'text/csv;charset=utf-8'); break;
      case 'mean-csv': if (state.last.mean) downloadText(meanCsv(state.last.mean), 'uplift-lab-mean-metric-results.csv', 'text/csv;charset=utf-8'); break;
      case 'print': window.print(); break;
      case 'link': toast((await copyText(shareLink())) ? 'Share link copied' : 'Copy failed. Copy the address bar instead.'); break;
      case 'chart-png':
      case 'chart-svg': {
        const svg = $('#' + el.dataset.chart + ' svg');
        if (!svg) break;
        const base = 'uplift-lab-' + el.dataset.chart.replace(/^chart-/, '');
        if (action === 'chart-svg') C.exportSVG(svg, base + '.svg');
        else C.exportPNG(svg, base + '.png').catch(() => toast('Could not export the chart. Try SVG instead.'));
        break;
      }
      default: break;
    }
  });

  // Tabs: click and arrow-key navigation
  $$('.tab').forEach((tab) => {
    tab.addEventListener('click', () => setTab(tab.dataset.tab));
    tab.addEventListener('keydown', (e) => {
      const idx = TABS.indexOf(tab.dataset.tab);
      let next = null;
      if (e.key === 'ArrowRight') next = TABS[(idx + 1) % TABS.length];
      else if (e.key === 'ArrowLeft') next = TABS[(idx + TABS.length - 1) % TABS.length];
      else if (e.key === 'Home') next = TABS[0];
      else if (e.key === 'End') next = TABS[TABS.length - 1];
      if (next) {
        e.preventDefault();
        setTab(next);
        $('#tab-' + next).focus();
      }
    });
  });

  // Typing in the dynamic group cards keeps state in sync without re-rendering
  document.addEventListener('input', (e) => {
    const t = e.target;
    const panel = t.closest && t.closest('.panel');
    if (panel && panel.id !== 'panel-plan') {
      const k = panel.id === 'panel-conv' ? 'conv' : 'mean';
      state.example[k] = false;
    }
    if (t.dataset && t.dataset.field && t.dataset.kind) {
      const i = Number(t.dataset.index);
      state[t.dataset.kind].groups[i][t.dataset.field] = t.value;
      if (t.dataset.kind === 'conv') updatePreview(i);
    }
  });

  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'input-variants-count') clampVariants();
    if (t.id === 'testtype' || t.id === 'conv-testtype' || t.id === 'mean-testtype') updateTestTypeHints();
    if (t.id === 'input-significance-confidence') updateBonferroniUI('conv');
    if (t.id === 'mean-confidence') updateBonferroniUI('mean');
    if (t.id === 'conv-split') {
      state.conv.split = t.value;
      if (t.value === 'custom') {
        const even = String(Math.round((10000 / state.conv.groups.length)) / 100);
        state.conv.groups.forEach((g) => { if (!String(g.share).trim()) g.share = even; });
      }
      renderGroups('conv');
    }
  });

  // Enter inside an input runs the panel's primary action
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const t = e.target;
    if (!(t.tagName === 'INPUT' && t.type !== 'checkbox')) return;
    const panel = t.closest('.panel');
    const btn = t.id === 'input-planned-days' ? $('[data-action="mde-calc"]') : panel && $('[data-primary]', panel);
    if (btn) {
      e.preventDefault();
      btn.click();
    }
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(redrawCharts, 150);
  });

  /* ================================================================ */
  /* Boot                                                               */
  /* ================================================================ */

  function boot() {
    let startTab = null;
    const hash = location.hash.replace('#', '');
    const fromHash = TABS.find((t) => HASH[t] === hash);

    const params = new URLSearchParams(location.search);
    const encoded = params.get('s');
    if (encoded) {
      try { startTab = applyState(JSON.parse(fromB64(encoded))) || null; } catch (e) { startTab = null; }
    }

    renderGroups('conv');
    renderGroups('mean');
    updateTestTypeHints();
    updateBonferroniUI('conv');
    updateBonferroniUI('mean');
    clampVariants();
    setTab(fromHash || startTab || 'plan', { silent: true });
  }

  boot();
})();
