// Token Radar's page. It reads window.RADAR_INPUT (the snapshot's figures, written by main.ts), runs
// RadarModel.buildRadar on them in the browser, and renders three views from the URL hash:
//   board       the ranked pre-token board with sector, chain and list filters, sortable columns
//   #p=<slug>   one protocol's detail: the implied value worked step by step, comparables, the farm plan
//   #tab=live   the token-bearing comparables the multiples come from; #tab=aside, what was set aside
// The numbers come from model.js, the same file main.ts runs for board.json: buildRadar, comparableMultiples,
// growthFactor, trackRecordFactor, valueOf, farmPlan and sectorPlaybook. This file only lays them out.
(function () {
  'use strict';
  const M = window.RadarModel;
  const app = document.getElementById('app');
  if (!M || !window.RADAR_INPUT) { app.textContent = 'No data: run main.ts to write data.js beside this folder.'; return; }
  const R = M.buildRadar(window.RADAR_INPUT);
  const SECTOR = {};
  M.SECTORS.concat([M.OTHER_SECTOR]).forEach((s) => { SECTOR[s.key] = s; });

  // ------------------------------------------------------------------------------------------- formatting
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    const a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n.toFixed(n < 10 ? 2 : 0);
  }
  const fmtPct = (n) => (n === null || !isFinite(n) ? 'n/a' : (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(1) + '%');
  const fmtX = (n) => n.toFixed(n < 0.1 ? 3 : 2) + '×';
  const fmtDays = (d) => (d === null ? 'unknown' : d >= 365 ? (d / 365).toFixed(1) + ' yr' : d + ' d');
  const fmtMin = (m) => (m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60 ? (m % 60) + ' min' : '') : m + ' min').trim();

  /** h: one element, its attributes, then its children (text, nodes or arrays of them). */
  function h(tag, attrs) {
    const node = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (let i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }
  function append(node, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach((x) => append(node, x));
    else node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }

  // ------------------------------------------------------------------------------------------- the state
  const DEFAULTS = { tab: 'board', q: '', sector: 'all', chain: 'all', list: 'all', sort: 'rank', dir: 1, p: '' };
  let S = Object.assign({}, DEFAULTS);

  /** readHash / writeHash: every view and filter lives in the URL, so each one can be linked and captured. */
  function readHash() {
    const q = new URLSearchParams(location.hash.replace(/^#/, ''));
    S = Object.assign({}, DEFAULTS);
    for (const k in DEFAULTS) if (q.has(k)) S[k] = k === 'dir' ? Number(q.get(k)) || 1 : q.get(k);
  }
  function writeHash(patch) {
    Object.assign(S, patch);
    const q = new URLSearchParams();
    for (const k in DEFAULTS) if (S[k] !== DEFAULTS[k]) q.set(k, S[k]);
    const next = q.toString();
    if (('#' + next) !== location.hash) history.replaceState(null, '', next ? '#' + next : location.pathname);
    render();
  }

  /** filterRows: search, sector, chain and list filters, applied together. */
  function filterRows() {
    const q = S.q.trim().toLowerCase();
    return R.rows.filter((r) => {
      if (S.sector !== 'all' && r.sector !== S.sector) return false;
      if (S.chain !== 'all' && r.chains.indexOf(S.chain) < 0) return false;
      if (S.list === 'watch' && !r.watchlist) return false;
      if (S.list === 'early' && r.watchlist) return false;
      if (S.list === 'fresh' && r.stage !== 'Fresh') return false;
      return !q || (r.name + ' ' + r.slug + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) >= 0;
    });
  }

  const SORTS = {
    rank: (r) => r.rank, implied: (r) => r.rank, name: (r) => r.name.toLowerCase(), tvl: (r) => -r.tvl_usd, growth: (r) => -r.growth_rel,
    age: (r) => r.age_used, multiple: (r) => -r.multiple, per1k: (r) => -r.drop_per_1k, cost: (r) => r.plan.total_usd,
  };
  /** sortRows: by the chosen column; ties fall back to rank, so the order is always the same. */
  function sortRows(rows) {
    const key = SORTS[S.sort] || SORTS.rank;
    return rows.slice().sort((a, b) => {
      const x = key(a), y = key(b);
      return (x < y ? -1 : x > y ? 1 : 0) * S.dir || a.rank - b.rank;
    });
  }

  // ------------------------------------------------------------------------------------------- shared parts
  function topBar() {
    const tab = (key, label, n) => h('button', { class: 'tab', 'aria-current': S.tab === key && !S.p ? 'page' : null, onclick: () => writeHash({ tab: key, p: '' }) }, label, h('span', { class: 'tab-n', text: n }));
    return h('header', { class: 'top' },
      h('div', { class: 'brand' }, h('span', { class: 'mark', 'aria-hidden': 'true' }), h('b', { text: 'Token Radar' }), h('span', { class: 'muted', text: 'pre-token protocols, ranked by implied value' })),
      h('nav', { class: 'tabs' }, tab('board', 'Board', R.counts.ranked), tab('live', 'Token live', R.counts.trades), tab('aside', 'Set aside', R.counts.set_aside)),
      h('div', { class: 'meta' }, 'Snapshot ' + R.as_of + ' · DefiLlama · model ' + R.model.version));
  }

  function kpis() {
    const total = R.rows.reduce((n, r) => n + r.implied_value_usd, 0);
    const k = (label, value, note) => h('div', { class: 'kpi' }, h('span', { class: 'kpi-label', text: label }), h('b', { text: value }), h('span', { class: 'kpi-note', text: note }));
    return h('section', { class: 'kpis' },
      k('Watchlist covered', R.counts.covered + ' / ' + R.counts.watchlist, 'every protocol ≥ ' + fmtUsd(R.floor_usd) + ' that records no token'),
      k('Ranked below the floor', String(R.counts.early), 'the early ones: same rules, any size'),
      k('Comparables that trade', String(R.counts.trades), 'market cap / TVL, median ' + fmtX(R.multiples.market)),
      k("Market's week", fmtPct(R.market_change), 'median 7-day TVL change; growth is scored against it'),
      k('Implied value on the board', fmtUsd(total), 'sum over ' + R.counts.ranked + ' protocols, the model’s claim'));
  }

  function sectorTag(key) { return h('span', { class: 'tag s-' + key, text: SECTOR[key].label }); }

  // ------------------------------------------------------------------------------------------- the board
  function controls(shown) {
    const counts = {};
    R.rows.forEach((r) => { counts[r.sector] = (counts[r.sector] || 0) + 1; });
    const chip = (key, label, n) => h('button', { class: 'chip' + (key !== 'all' ? ' s-' + key : ''), 'aria-pressed': S.sector === key ? 'true' : 'false', onclick: () => writeHash({ sector: S.sector === key ? 'all' : key }) }, label, h('span', { text: n }));
    const chainCount = {};
    R.rows.forEach((r) => r.chains.forEach((c) => { chainCount[c] = (chainCount[c] || 0) + 1; }));
    const chains = Object.keys(chainCount).sort((a, b) => chainCount[b] - chainCount[a] || (a < b ? -1 : 1));
    const search = h('input', { type: 'search', placeholder: 'Search name, category or chain', value: S.q, 'aria-label': 'Search', oninput: (e) => { S.q = e.target.value; writeHash({}); focusSearch(); } });
    const select = (value, label, opts, on) => h('label', { class: 'field' }, h('span', { text: label }),
      h('select', { onchange: (e) => on(e.target.value) }, opts.map((o) => h('option', { value: o[0], selected: o[0] === value, text: o[1] }))));
    const filtered = S.q || S.sector !== 'all' || S.chain !== 'all' || S.list !== 'all';
    return h('section', { class: 'controls' },
      h('div', { class: 'row' }, search,
        select(S.chain, 'Chain', [['all', 'All chains']].concat(chains.map((c) => [c, c + ' (' + chainCount[c] + ')'])), (v) => writeHash({ chain: v })),
        select(S.list, 'List', [['all', 'Watchlist and early'], ['watch', 'Watchlist only'], ['early', 'Below the floor only'], ['fresh', 'Fresh: under 180 days']], (v) => writeHash({ list: v }))),
      h('div', { class: 'row chips' }, chip('all', 'All sectors', R.rows.length),
        M.SECTORS.concat([M.OTHER_SECTOR]).filter((s) => counts[s.key]).map((s) => chip(s.key, s.label, counts[s.key]))),
      filtered ? h('div', { class: 'filter-note' }, h('b', { text: shown + ' of ' + R.rows.length + ' shown' }), ' · ' + describeFilter(),
        h('button', { class: 'link', text: 'Clear filters', onclick: () => writeHash({ q: '', sector: 'all', chain: 'all', list: 'all' }) })) : null);
  }
  function describeFilter() {
    const parts = [];
    if (S.sector !== 'all') parts.push(SECTOR[S.sector].label);
    if (S.chain !== 'all') parts.push('on ' + S.chain);
    if (S.list === 'watch') parts.push('watchlist only');
    if (S.list === 'early') parts.push('below the $' + R.floor_usd / 1e6 + 'M floor');
    if (S.list === 'fresh') parts.push('listed under 180 days');
    if (S.q) parts.push('matching “' + S.q + '”');
    return parts.join(' · ');
  }
  function focusSearch() { const el = app.querySelector('input[type=search]'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }

  function boardTable(rows) {
    const max = R.rows[0].implied_value_usd;
    const th = (key, label, cls) => h('th', { class: cls, 'aria-sort': S.sort === key ? (S.dir > 0 ? 'ascending' : 'descending') : null },
      h('button', { onclick: () => writeHash(S.sort === key ? { dir: -S.dir } : { sort: key, dir: 1 }) }, label, S.sort === key ? (S.dir > 0 ? ' ↓' : ' ↑') : ''));
    const body = rows.map((r) => h('tr', { tabindex: '0', onclick: () => writeHash({ p: r.slug }), onkeydown: (e) => { if (e.key === 'Enter') writeHash({ p: r.slug }); } },
      h('td', { class: 'num rank', text: r.rank }),
      h('td', { class: 'proto' }, h('span', { class: 'dot s-' + r.sector, title: SECTOR[r.sector].label }), h('b', { text: r.name }), r.watchlist ? h('span', { class: 'badge wl', text: 'watchlist' }) : h('span', { class: 'badge early', text: 'early' }),
        h('span', { class: 'sub', text: (r.category || 'Uncategorised') + ' · ' + (r.chains.slice(0, 3).join(', ') || 'no chain') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') })),
      h('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
      h('td', { class: 'num ' + (r.change_7d === null ? 'sub' : r.growth_rel >= 0 ? 'pos' : 'neg'), title: '7-day change ' + fmtPct(r.change_7d) + ' against the market\'s ' + fmtPct(R.market_change), text: r.change_7d === null ? 'n/a' : fmtPct(r.growth_rel) }),
      h('td', { class: 'num' }, fmtDays(r.age_used), h('span', { class: 'stage st-' + r.stage.toLowerCase(), text: r.stage })),
      h('td', { class: 'num', text: fmtX(r.multiple) }),
      h('td', { class: 'implied' }, h('span', { class: 'bar' }, h('i', { style: 'width:' + Math.max(2, Math.sqrt(r.implied_value_usd / max) * 100).toFixed(1) + '%' })), h('b', { class: 'num', text: fmtUsd(r.implied_value_usd) })),
      h('td', { class: 'num', text: fmtUsd(r.drop_per_1k) }),
      h('td', { class: 'num plan' }, fmtUsd(r.plan.total_usd), h('span', { class: 'sub', text: r.plan.hold + ' days' }))));
    return h('div', { class: 'panel table-wrap' }, h('table', { class: 'board' },
      h('thead', null, h('tr', null, th('rank', '#', 'num'), th('name', 'Protocol · sector colour'), th('tvl', 'TVL', 'num'), th('growth', '7d vs mkt', 'num'),
        th('age', 'Listed for', 'num'), th('multiple', 'Multiple', 'num'), th('implied', 'Implied value'), th('per1k', 'Per $1k*', 'num'), th('cost', 'Plan cost', 'num'))),
      h('tbody', null, body.length ? body : h('tr', null, h('td', { colspan: '9', class: 'empty', text: 'No protocol matches these filters.' })))),
      h('p', { class: 'foot' }, '* Per $1k: what $1,000 of deposits would earn if ' + R.model.user_share * 100 + '% of a token at its implied value went to depositors pro rata to TVL. An illustration of the model, not a forecast. Select a row for its working and farm plan.'));
  }

  function modelCard() {
    const m = R.model;
    const sectors = M.SECTORS.concat([M.OTHER_SECTOR]).map((s) => R.multiples.sectors[s.key]);
    const top = Math.max.apply(null, sectors.map((s) => s.multiple));
    return h('aside', { class: 'panel model' },
      h('h2', { text: 'How implied value is computed' }),
      h('div', { class: 'formula' }, 'implied = TVL × multiple × growth × track record'),
      h('dl', null,
        h('dt', { text: 'multiple' }), h('dd', { text: 'median market cap / TVL of the ' + R.counts.trades + ' protocols in the snapshot whose token trades, by category, shrunk toward its sector (k = ' + m.shrink_k + ') when comparables are few' }),
        h('dt', { text: 'growth' }), h('dd', { text: '1 + (7-day TVL change − market median ' + fmtPct(R.market_change) + ') / 100, held to ' + m.growth_floor + '–' + m.growth_cap }),
        h('dt', { text: 'track record' }), h('dd', { text: m.track_floor + ' + ' + (1 - m.track_floor).toFixed(1) + ' × min(days listed with no token, ' + m.track_days + ') / ' + m.track_days + '; unknown dates use the median, ' + R.median_age + ' d' })),
      h('h3', { text: 'Sector multiples from the snapshot' }),
      h('ul', { class: 'mults' }, sectors.map((s) => h('li', null, h('span', { class: 'dot s-' + s.key }), h('span', { text: s.label }),
        h('span', { class: 'mbar' }, h('i', { class: 's-' + s.key, style: 'width:' + (s.multiple / top * 100).toFixed(0) + '%' })), h('b', { class: 'num', text: fmtX(s.multiple) }), h('span', { class: 'sub', text: 'n=' + s.n })))),
      h('p', { class: 'sub', text: 'No protocol is named in the model. A protocol "records no token" when DefiLlama carries no ticker, id or market cap for it; that is a record, not proof.' }));
  }

  function boardView() {
    const rows = sortRows(filterRows());
    return [kpis(), controls(rows.length), h('div', { class: 'grid' }, boardTable(rows), modelCard())];
  }

  // ------------------------------------------------------------------------------------------- detail view
  /** valueWorking: the implied value as a chain of the model's own steps, each with its inputs. */
  function valueWorking(r) {
    const cat = R.multiples.categories[r.category || 'Uncategorised'];
    const sec = R.multiples.sectors[r.sector];
    const step = (label, value, note) => h('div', { class: 'wstep' }, h('span', { class: 'wlabel', text: label }), h('b', { class: 'num', text: value }), h('span', { class: 'sub', text: note }));
    return h('section', { class: 'panel working' },
      h('h2', { text: 'Implied value, worked' }),
      step('TVL', fmtUsd(r.tvl_usd), 'DefiLlama, ' + R.as_of + (r.below_floor ? ' · below the ' + fmtUsd(R.floor_usd) + ' floor' : '')),
      step('× multiple', fmtX(r.multiple), cat.n ? r.category + ': ' + cat.n + ' comparable' + (cat.n > 1 ? 's' : '') + ' at a median ' + fmtX(cat.own_multiple) + ', shrunk toward ' + sec.label + ' ' + fmtX(sec.multiple) : 'no ' + r.category + ' token trades in the snapshot: ' + sec.label + ' sector, ' + fmtX(sec.multiple) + ' from ' + sec.n + ' comparables'),
      step('× growth', r.growth_factor.toFixed(3), '7-day TVL ' + fmtPct(r.change_7d) + ' against the market\'s ' + fmtPct(R.market_change) + ' = ' + fmtPct(r.growth_rel) + (r.growth_factor === R.model.growth_cap || r.growth_factor === R.model.growth_floor ? ' (held at the bound)' : '')),
      step('× track record', r.track_factor.toFixed(3), r.age_days === null ? 'no listing date: the board median of ' + R.median_age + ' days is used' : 'listed ' + r.listed_at + ', ' + r.age_days + ' days with no token recorded (' + r.stage + ')'),
      h('div', { class: 'wresult' }, h('span', { text: '= implied value' }), h('b', { class: 'num', text: fmtUsd(r.implied_value_usd) }), h('span', { class: 'sub', text: 'rank ' + r.rank + ' of ' + R.counts.ranked + ' · the model’s claim, not a price' })),
      rangeBar(r, sec),
      sensitivity(r, cat, sec),
      comparables(r));
  }

  /** rangeBar: the implied value against the range the sector's quartile multiples give with the same factors. */
  function rangeBar(r, sec) {
    const lo = r.range_usd[0], hi = r.range_usd[1];
    const top = Math.max(hi, r.implied_value_usd) * 1.08;
    const at = (v) => (v / top * 100).toFixed(1) + '%';
    return h('div', { class: 'range' },
      h('div', { class: 'range-track' }, h('i', { class: 'range-band', style: 'left:' + at(lo) + ';width:' + ((hi - lo) / top * 100).toFixed(1) + '%' }), h('i', { class: 'range-pin', style: 'left:' + at(r.implied_value_usd) })),
      h('div', { class: 'range-labels' }, h('span', { text: fmtUsd(lo) + ' at ' + fmtX(r.multiple * sec.spread_low) }), h('span', { text: 'quartile spread of ' + sec.label + ' comparables' }), h('span', { text: fmtUsd(hi) + ' at ' + fmtX(r.multiple * sec.spread_high) })));
  }

  /** sensitivity: the implied value with one input changed at a time, each from the same model functions. */
  function sensitivity(r, cat, sec) {
    const base = r.tvl_usd * r.multiple * r.growth_factor * r.track_factor;
    const lines = [
      ['Growth in line with the market', base / r.growth_factor],
      ['Two full years listed, no token recorded',base / r.track_factor * M.trackRecordFactor(R.model.track_days)],
      [cat.n ? 'Category median alone, no shrinkage' : null, cat.n ? base / r.multiple * cat.own_multiple : 0],
      ['Sector multiple, ' + fmtX(sec.multiple), base / r.multiple * sec.multiple],
      ['Whole-market multiple, ' + fmtX(R.multiples.market), base / r.multiple * R.multiples.market],
    ].filter((l) => l[0]);
    return h('div', { class: 'sens' }, h('h3', { text: 'What moves this number' }), h('table', null, h('tbody', null, lines.map((l) => {
      const d = l[1] / base - 1;
      return h('tr', null, h('td', { text: l[0] }), h('td', { class: 'num', text: fmtUsd(l[1]) }), h('td', { class: 'num ' + (d >= 0 ? 'pos' : 'neg'), text: Math.abs(d) < 0.0005 ? '±0%' : fmtPct(d * 100) }));
    }))));
  }

  /** comparables: the token-bearing protocols nearest this one, the same category first, then its sector. */
  function comparables(r) {
    const same = R.multiples.comps.filter((c) => c.category === r.category);
    const near = same.concat(R.multiples.comps.filter((c) => c.category !== r.category && c.sector === r.sector))
      .slice().sort((a, b) => (a.category === r.category ? 0 : 1) - (b.category === r.category ? 0 : 1) || Math.abs(Math.log(a.tvl_usd / r.tvl_usd)) - Math.abs(Math.log(b.tvl_usd / r.tvl_usd))).slice(0, 5);
    return h('div', { class: 'comps' }, h('h3', { text: 'Nearest comparables whose token trades' }),
      near.length ? h('table', null, h('tbody', null, near.map((c) => h('tr', null, h('td', { text: c.name }), h('td', { class: 'sub', text: c.category }),
        h('td', { class: 'num', text: fmtUsd(c.tvl_usd) + ' TVL' }), h('td', { class: 'num', text: fmtUsd(c.mcap_usd) + ' cap' }), h('td', { class: 'num', text: fmtX(c.ratio) + (Math.abs(Math.log(c.ratio) - c.log) > 1e-9 ? ' → ' + fmtX(Math.exp(c.log)) : '') })))))
        : h('p', { class: 'sub', text: 'None in this sector: the market multiple carries it.' }));
  }

  /** farmPlanView: the plan's steps with their cost and time, and what the whole plan costs. */
  function farmPlanView(r) {
    const p = r.plan;
    const illustrative = r.drop_per_1k * p.capital / 1000;
    return h('section', { class: 'panel plan-view' },
      h('h2', { text: 'Farm plan · ' + SECTOR[r.sector].label }),
      h('div', { class: 'plan-sum' },
        h('div', null, h('span', { text: 'Capital' }), h('b', { text: fmtUsd(p.capital) })),
        h('div', null, h('span', { text: 'Cost' }), h('b', { text: fmtUsd(p.total_usd) })),
        h('div', null, h('span', { text: 'Idle capital' }), h('b', { text: fmtUsd(p.idle_usd) })),
        h('div', null, h('span', { text: 'Hands-on' }), h('b', { text: fmtMin(p.total_min) })),
        h('div', null, h('span', { text: 'Calendar' }), h('b', { text: p.hold + ' days' }))),
      h('p', { class: 'sub', text: 'On ' + p.chain + ': ' + p.chain_note + '. Hold set by stage: ' + r.stage + ' protocols get ' + p.hold + ' days. Idle capital is the ' + R.model.idle_apr * 100 + '% a year the funds could earn elsewhere.' }),
      h('ol', { class: 'steps' }, p.steps.map((s) => h('li', null, h('p', { text: s.do }), h('div', { class: 'step-meta' },
        h('span', { class: 'cost', text: s.cost }), h('span', { class: 'time', text: M.span(s.min, s.days) }))))),
      h('p', { class: 'risk' }, h('b', { text: 'Main risk · ' }), p.risk + '.'),
      h('p', { class: 'illus' }, 'Illustration: if ' + R.model.user_share * 100 + '% of a token at ' + fmtUsd(r.implied_value_usd) + ' went to depositors pro rata, ' + fmtUsd(p.capital) + ' would earn about ', h('b', { text: fmtUsd(illustrative) }), ' against ' + fmtUsd(p.total_usd + p.idle_usd) + ' of cost and idle capital. ' + r.name + ' records no token; nothing here says one will launch.'));
  }

  function detailView(r) {
    const order = sortRows(filterRows());
    const at = order.findIndex((x) => x.slug === r.slug);
    const nav = (x, label) => h('button', { class: 'btn', disabled: !x, onclick: () => x && writeHash({ p: x.slug }) }, label);
    return [h('div', { class: 'detail-head' },
      h('button', { class: 'btn', onclick: () => writeHash({ p: '' }) }, '← Board'),
      h('div', { class: 'dh-title' }, h('span', { class: 'rank-big', text: '#' + r.rank }), h('h1', { text: r.name }),
        r.watchlist ? h('span', { class: 'badge wl', text: 'watchlist' }) : h('span', { class: 'badge early', text: 'early' }), sectorTag(r.sector),
        h('span', { class: 'sub', text: (r.category || 'Uncategorised') + ' · ' + r.chains.join(', ') + ' · records no token' })),
      h('div', { class: 'dh-nav' }, nav(order[at - 1], '‹ Prev'), nav(order[at + 1], 'Next ›'))),
    h('div', { class: 'detail-grid' }, valueWorking(r), farmPlanView(r))];
  }

  // ------------------------------------------------------------------------------------------- other tabs
  function liveView() {
    const rows = R.multiples.comps;
    return [h('p', { class: 'lede', text: 'These ' + rows.length + ' protocols already have a token that trades. They are kept off the board and used only as comparables: their market cap / TVL sets each sector\'s multiple. Ratios outside ' + fmtX(R.multiples.trim[0]) + '–' + fmtX(R.multiples.trim[1]) + ' are trimmed to that range.' }),
      h('div', { class: 'panel table-wrap' }, h('table', { class: 'board' },
        h('thead', null, h('tr', null, ['Protocol', 'Category', 'Sector', 'TVL', 'Market cap', 'Cap / TVL'].map((t, i) => h('th', { class: i > 2 ? 'num' : null, text: t })))),
        h('tbody', null, rows.map((c) => h('tr', { class: 'static' }, h('td', null, h('b', { text: c.name })), h('td', { class: 'sub', text: c.category }), h('td', null, sectorTag(c.sector)),
          h('td', { class: 'num', text: fmtUsd(c.tvl_usd) }), h('td', { class: 'num', text: fmtUsd(c.mcap_usd) }), h('td', { class: 'num', text: fmtX(c.ratio) }))))))];
  }
  function asideView() {
    return [h('p', { class: 'lede', text: R.set_aside.length + ' protocols record no token but are left off the board by the watchlist\'s own product rules, applied at every size: exchanges, bridges, liquid staking and restaking products, versioned deployments, and names marked wrapped or staked. ' + R.counts.recorded + ' more record a token with no market cap and are neither ranked nor used as comparables.' }),
      h('div', { class: 'panel table-wrap' }, h('table', { class: 'board' },
        h('thead', null, h('tr', null, h('th', { text: 'Protocol' }), h('th', { text: 'Category' }), h('th', { class: 'num', text: 'TVL' }), h('th', { text: 'Why it is set aside' }))),
        h('tbody', null, R.set_aside.map((a) => h('tr', { class: 'static' }, h('td', null, h('b', { text: a.name })), h('td', { class: 'sub', text: a.category }), h('td', { class: 'num', text: fmtUsd(a.tvl_usd) }), h('td', { class: 'sub', text: a.reason }))))))];
  }

  // ------------------------------------------------------------------------------------------- render
  function render() {
    const row = S.p ? R.rows.find((r) => r.slug === S.p) : null;
    const body = row ? detailView(row) : S.tab === 'live' ? liveView() : S.tab === 'aside' ? asideView() : boardView();
    app.textContent = '';
    append(app, h('div', { class: 'shell' }, topBar(), body));
    document.title = row ? row.name + ' · Token Radar' : 'Token Radar';
    if (row) window.scrollTo(0, 0);
  }

  readHash();
  render();
  window.addEventListener('hashchange', () => { readHash(); render(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.p) writeHash({ p: '' }); });
})();
