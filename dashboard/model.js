// Token Radar's model: snapshot in, ranked board out. One file, run twice: by the page (window.RadarModel)
// and by main.ts (require), so the board.json the gate reads and the numbers on screen are the same code.
//
// implied = TVL x categoryMultiple x growthFactor x trackRecordFactor
//
//   categoryMultiple   market cap / TVL of the snapshot's own token-bearing protocols: the median of their
//                      log ratios (trimmed to the 5th..95th percentile), by category, shrunk toward the
//                      category's sector and the sector toward the whole market when comparables are few
//   growthFactor       1 + (change_7d - the market's median change_7d) / 100, held to 0.70 .. 1.60
//   trackRecordFactor  0.70 + 0.30 x min(days listed with no token recorded, 730) / 730
//   range              the estimate x the sector's quartile spread around its median, shrunk the same way
//
// The board: every protocol that records no token (no market cap, ticker or id) and is not a product of a
// traded token by the watchlist's own rules, at any TVL. The watchlist is always on it; the rest are early.
// farmPlan builds each plan from the sector (what the protocol is) and the chain (what it costs to act there).
//
// No protocol is named anywhere in this file: every row is scored by the same functions of its figures.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RadarModel = api;
})(this, function () {
  'use strict';

  /** The model's stated constants. The page prints them; nothing else tunes the board. */
  const MODEL = {
    version: 'radar-comps-2',
    trim_low: 0.05,
    trim_high: 0.95,
    shrink_k: 3,
    growth_floor: 0.7,
    growth_cap: 1.6,
    track_floor: 0.7,
    track_days: 730,
    user_share: 0.1,
    idle_apr: 0.05,
  };

  /** The house watchlist's own product rules, applied at every size: what is a product of a traded token. */
  const PRODUCT_CATEGORIES = ['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC'];
  const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
  const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
  const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/;

  /** Sectors: a category's family, by the words in its name. Comparables pool within a sector. */
  const SECTORS = [
    { key: 'lending', label: 'Lending & CDP', test: /lend|cdp|collateral/i, risk: 'liquidation if the collateral falls against the debt; the 25% borrow (40% mint on a CDP) leaves a wide margin' },
    { key: 'perps', label: 'Perps & markets', test: /deriv|perp|option|synthetic|prediction|interest rate/i, risk: 'trading losses and liquidation; the stop and the 2x cap bound a bad week to about 20% of margin' },
    { key: 'dex', label: 'DEX & liquidity', test: /dex|liquidity|amm|launchpad|otc|nft/i, risk: 'impermanent loss when the pair moves apart; a stable pair keeps it near zero' },
    { key: 'vault', label: 'Vaults & yield', test: /yield|curator|allocator|farm|basis|index/i, risk: 'the strategy behind the vault and its withdrawal queue; read both before depositing' },
    { key: 'staking', label: 'Staking & BTC', test: /stak|btc/i, risk: 'slashing and the unbonding wait, during which the price can move' },
    { key: 'bridge', label: 'Bridges & chains', test: /bridge|chain/i, risk: 'bridge contract risk while funds are in flight; never leave more than the plan in transit' },
    { key: 'stable', label: 'Stables & RWA', test: /stable|rwa|reserve|payment|card|cedefi|dual-token/i, risk: 'a depeg or a redemption gate; issuers of real-world assets can freeze addresses' },
  ];
  const OTHER_SECTOR = { key: 'other', label: 'Other', test: null, risk: 'smart-contract risk of a young product; size the position to what you can lose' };

  function sectorOf(category) {
    const c = category || '';
    for (const s of SECTORS) if (s.test.test(c)) return s;
    return OTHER_SECTOR;
  }

  /** Token status from the record: 'trades' (a market cap), 'recorded' (a ticker or id, no cap) or 'none'. */
  function tokenStatus(p) {
    if (p.mcap_usd !== null && p.mcap_usd > 0) return 'trades';
    if (p.gecko_id !== null || p.symbol !== null) return 'recorded';
    return 'none';
  }

  /** Why a protocol that records no token is still not a launch candidate, or null when it is one. */
  function setAsideReason(p) {
    if (PRODUCT_CATEGORIES.indexOf(p.category) >= 0) return 'category ' + p.category + ' is a product of a token that trades';
    if (VERSIONED.test(p.name)) return 'a versioned deployment of another protocol';
    if (PRODUCT_WORD.test(p.name)) return 'a wrapped or staked product';
    if (EXCHANGE_PREFIX.test(p.name)) return "an exchange's own product";
    if (!(p.tvl_usd > 0)) return 'no TVL to value';
    return null;
  }

  function quantile(sorted, q) {
    if (sorted.length === 0) return NaN;
    const at = (sorted.length - 1) * q;
    const lo = Math.floor(at);
    const hi = Math.ceil(at);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
  }
  const median = (xs) => quantile(xs.slice().sort((a, b) => a - b), 0.5);
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  /**
   * comparableMultiples: market cap / TVL from every protocol whose token trades. The log ratios are trimmed
   * to the 5th..95th percentile, then: market = median of all; sector = (n x its median + k x market) / (n + k);
   * category = (n x its median + k x sector) / (n + k). Few comparables lean on the wider pool.
   */
  function comparableMultiples(protocols) {
    const comps = protocols.filter((p) => tokenStatus(p) === 'trades' && p.tvl_usd > 0);
    const logs = comps.map((p) => Math.log(p.mcap_usd / p.tvl_usd)).sort((a, b) => a - b);
    const lo = quantile(logs, MODEL.trim_low);
    const hi = quantile(logs, MODEL.trim_high);
    const k = MODEL.shrink_k;
    const rows = comps.map((p) => ({
      slug: p.slug, name: p.name, category: p.category, sector: sectorOf(p.category).key,
      tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, ratio: p.mcap_usd / p.tvl_usd,
      log: clamp(Math.log(p.mcap_usd / p.tvl_usd), lo, hi),
    }));
    const marketLog = rows.length > 0 ? median(rows.map((r) => r.log)) : Math.log(0.2);
    const allLogs = rows.map((r) => r.log).sort((a, b) => a - b);
    const sectors = {};
    for (const s of SECTORS.concat([OTHER_SECTOR])) {
      const own = rows.filter((r) => r.sector === s.key).map((r) => r.log).sort((a, b) => a - b);
      const raw = own.length > 0 ? median(own) : marketLog;
      // The spread: how far the sector's quartiles sit from its median, shrunk toward the market's spread with
      // the same weight as the multiple, so a sector of 2 comparables does not claim a narrow range.
      const w = own.length / (own.length + k);
      const gap = (q) => (allLogs.length ? (own.length ? w * (quantile(own, q) - raw) : 0) + (1 - w) * (quantile(allLogs, q) - marketLog) : 0);
      sectors[s.key] = { key: s.key, label: s.label, n: own.length, log: w * raw + (1 - w) * marketLog, spread_low: Math.exp(gap(0.25)), spread_high: Math.exp(gap(0.75)) };
      sectors[s.key].multiple = Math.exp(sectors[s.key].log);
    }
    const categories = {};
    for (const p of protocols) {
      const c = p.category || 'Uncategorised';
      if (categories[c]) continue;
      const sector = sectors[sectorOf(p.category).key];
      const own = rows.filter((r) => (r.category || 'Uncategorised') === c).map((r) => r.log);
      const raw = own.length > 0 ? median(own) : sector.log;
      const log = (own.length * raw + k * sector.log) / (own.length + k);
      categories[c] = { category: c, sector: sector.key, n: own.length, own_multiple: own.length > 0 ? Math.exp(raw) : null, multiple: Math.exp(log) };
    }
    rows.sort((a, b) => b.mcap_usd - a.mcap_usd || byText(a.slug, b.slug));
    return { market: Math.exp(marketLog), trim: [Math.exp(lo), Math.exp(hi)], sectors, categories, comps: rows };
  }

  function ageDays(asOf, listedAt) {
    if (!listedAt) return null;
    const a = Date.parse(asOf + 'T00:00:00Z');
    const b = Date.parse(listedAt + 'T00:00:00Z');
    if (!isFinite(a) || !isFinite(b)) return null;
    return Math.max(0, Math.floor((a - b) / 86400000));
  }

  /** growthFactor: the week's TVL change against the market's own week, so a falling market is not a signal. */
  function growthFactor(change7d, marketChange) {
    const rel = change7d === null ? 0 : change7d - marketChange;
    return { rel, factor: clamp(1 + rel / 100, MODEL.growth_floor, MODEL.growth_cap) };
  }

  /** trackRecordFactor: TVL held for two years with no token is proven demand; two months is not yet. */
  function trackRecordFactor(days) {
    return MODEL.track_floor + (1 - MODEL.track_floor) * Math.min(days, MODEL.track_days) / MODEL.track_days;
  }

  /** stageOf: where a protocol sits in its run with no token, from the days it has been listed. */
  function stageOf(days) {
    if (days < 180) return 'Fresh';
    if (days < 730) return 'Prime';
    return 'Veteran';
  }

  // ------------------------------------------------------------------------------------------------ farm plans

  /** Chain costs: gas a transaction, the wallet it needs, and whether small positions pay there. */
  const NON_EVM = /^(Solana|Sui|Aptos|Stellar|Ripple|Algorand|Bitcoin|Stacks|Tron|TON|Near|Cardano|Provenance|Noble|Qubic|Aleo|Bittensor|Starknet|Babylon Genesis|Proton|ZIGChain|Osmosis|Cosmos|Injective|Hyperliquid L1|Polkadot|Bifrost Network)$/;
  function chainCost(chain) {
    if (chain === 'Ethereum') return { gas: 4, wallet: 'EVM', fund: 5, min: 1000, note: 'mainnet gas makes small positions poor value' };
    if (chain === 'Bitcoin') return { gas: 2, wallet: 'Bitcoin', fund: 3, min: 1000, note: 'each confirmation takes 10 to 60 minutes' };
    if (chain === 'Hyperliquid L1') return { gas: 0.05, wallet: 'EVM', fund: 1, min: 250, note: 'funded with USDC bridged from Arbitrum' };
    if (NON_EVM.test(chain)) return { gas: 0.02, wallet: chain, fund: 1, min: 250, note: 'needs a ' + chain + ' wallet, not an EVM one' };
    return { gas: 0.1, wallet: 'EVM', fund: 1, min: 250, note: 'an EVM chain with low gas' };
  }

  /**
   * pickFarmChain: the protocol's first listed chain, unless that is a costly mainnet; then the first cheap
   * chain it lists that takes the same kind of wallet, so the plan never switches ecosystems to save gas.
   */
  function pickFarmChain(chains) {
    if (!chains || chains.length === 0) return 'its main chain';
    const main = chainCost(chains[0]);
    if (main.gas <= 0.1) return chains[0];
    for (const c of chains) if (chainCost(c).gas <= 0.1 && chainCost(c).wallet === main.wallet) return c;
    return chains[0];
  }

  const money = (n) => (n >= 100 ? '$' + String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',') : n >= 1 ? '$' + n.toFixed(2).replace(/\.00$/, '') : '$' + n.toFixed(2));
  const span = (min, days) => (days > 0 ? days + ' day' + (days === 1 ? '' : 's') + (min > 0 ? ' (' + min + ' min hands-on)' : '') : min + ' min');

  /**
   * sectorPlaybook: the steps that differ by what the protocol is. Each step is one action with its cost in
   * dollars and its time; costs come from the chain's gas, the capital and the hold.
   */
  function sectorPlaybook(sector, x) {
    const g = x.cost.gas;
    const weeks = Math.ceil(x.hold / 7);
    const S = (doText, usd, costNote, min, days) => ({ do: doText, usd, cost: costNote, min, days: days || 0 });
    switch (sector) {
      case 'lending': return /cdp/i.test(x.category) ? [
        S('Deposit ' + money(x.capital) + ' of a collateral ' + x.name + ' accepts on ' + x.chain + ' (ETH or a major stablecoin) into a vault or trove.', g, money(g) + ' gas', 10),
        S('Mint its stablecoin at no more than 40% of the borrowing limit and hold it in its savings or stability module if it has one.', g + x.capital * 0.4 * 0.05 * x.hold / 365, money(g) + ' gas plus about ' + money(x.capital * 0.4 * 0.05 * x.hold / 365) + ' stability fee at 5% over the hold', 10),
        S('Each week check the collateral ratio and top it up or repay a slice if it falls toward the minimum.', g * weeks, money(g) + ' gas a week, ' + weeks + ' weeks', 5 * weeks, x.hold),
      ] : [
        S('Supply ' + money(x.capital) + ' of USDC to ' + x.name + ' on ' + x.chain + ' as collateral.', g, money(g) + ' gas', 10),
        S('Borrow a different asset worth 25% of the deposit and keep the health factor above 2, so the wallet shows both sides of the market.', g + x.capital * 0.25 * 0.06 * x.hold / 365, money(g) + ' gas plus about ' + money(x.capital * 0.25 * 0.06 * x.hold / 365) + ' interest at 6% over the hold', 10),
        S('Each week repay a slice and draw it again, and check the health factor.', 2 * g * weeks, money(2 * g) + ' gas a week, ' + weeks + ' weeks', 5 * weeks, x.hold),
      ];
      case 'perps': return /prediction/i.test(x.category) ? [
        S('Deposit ' + money(x.capital) + ' of USDC to ' + x.name + ' on ' + x.chain + '.', g, money(g) + ' gas', 10),
        S('Each week take 2 or 3 small positions of ' + money(x.capital / 10) + ' on markets that resolve within the hold, spread over different topics.', weeks * 3 * (x.capital / 10) * 0.02 + weeks * 3 * g, 'about 2% spread on each entry, ' + money(3 * (x.capital / 10) * 0.02) + ' a week, ' + weeks + ' weeks', 10 * weeks, x.hold),
        S('Redeem each resolved position and recycle it, so the wallet shows a full trade cycle, not one bet.', g * weeks, money(g) + ' gas a redemption', 5 * weeks, x.hold),
      ] : [
        S('Deposit ' + money(x.capital) + ' of USDC as margin on ' + x.name + ' (' + x.chain + ').', g, money(g) + ' gas', 10),
        S('Each week open and close one 2x position on a major market, about ' + money(x.capital * 2) + ' notional, with a stop 10% from entry.', x.capital * 2 * 0.0011 * weeks + 2 * g * weeks, 'about ' + money(x.capital * 2 * 0.0011) + ' in fees a round trip (0.055% a side), ' + weeks + ' weeks', 10 * weeks, x.hold),
        S('Keep the idle margin in ' + x.name + "'s liquidity or vault product if it lists one, so the balance counts between trades.", g, money(g) + ' gas; the vault carries the venue\'s trading risk', 10),
      ];
      case 'dex': return [
        S('Swap ' + money(100) + ' through ' + x.name + ' on ' + x.chain + ' once to see its routing and fees.', g + 0.3, money(g) + ' gas plus about $0.30 in pool fees', 5),
        S('Add ' + money(x.capital) + ' of liquidity to its deepest stable or ETH/USDC pool; on a concentrated pool keep the range at least 10% wide.', 2 * g, money(2 * g) + ' gas; price moves can cost up to a few % (impermanent loss)', 15),
        S('Each week make one ' + money(100) + ' swap through it and collect the fees earned.', weeks * (g + 0.3), money(g + 0.3) + ' a week, ' + weeks + ' weeks', 5 * weeks, x.hold),
      ];
      case 'vault': return [
        S('Read the vault page of ' + x.name + ' on ' + x.chain + ': the strategy, the curator fee and the withdrawal delay.', 0, 'free', 15),
        S('Deposit ' + money(x.capital) + ' of USDC into its largest stablecoin vault and keep the shares in this wallet.', g, money(g) + ' gas', 10),
        S('Add a small top-up every two weeks so the wallet shows repeat deposits, not one entry.', g * Math.ceil(weeks / 2), money(g) + ' gas each, ' + Math.ceil(weeks / 2) + ' times', 5 * Math.ceil(weeks / 2), x.hold),
      ];
      case 'staking': return [
        S('Check the unbonding period ' + x.name + ' states before staking: you cannot exit faster than it.', 0, 'free', 10),
        S('Stake ' + money(x.capital) + ' of the native asset or BTC through ' + x.name + ' on ' + x.chain + ' and keep the receipt token in this wallet.', g, money(g) + ' gas', 15),
        S('Leave it staked and restake rewards once a month if the protocol allows it.', g * Math.ceil(x.hold / 30), money(g) + ' gas a month', 5 * Math.ceil(x.hold / 30), x.hold),
      ];
      case 'bridge': return [
        S('Bridge ' + money(x.capital) + ' through ' + x.name + ' to ' + x.chain + (x.chains.length > 1 ? ', then once a month to another of its chains (' + x.chains.slice(0, 3).join(', ') + ')' : '') + '.', x.capital * 0.001 * 2 + 2 * g, 'about 0.1% a crossing plus gas, ' + money(x.capital * 0.002 + 2 * g) + ' a round trip', 20),
        S('Use the bridged funds in one lending or DEX app on the destination chain each month.', g * Math.ceil(x.hold / 30), money(g) + ' gas a month', 10 * Math.ceil(x.hold / 30), x.hold),
      ];
      case 'stable': return [
        S('Mint or buy ' + money(x.capital) + ' of ' + x.name + "'s stable or yield asset on " + x.chain + '; if it asks for an identity check, allow 1 to 3 days.', g + x.capital * 0.001, money(g) + ' gas plus about 0.1% mint or swap spread', 20),
        S('Hold it in the protocol\'s own savings, staking or vault module if it has one, so the balance is held, not passed through.', g, money(g) + ' gas', 10),
        S('Once a month use the asset in one other app on ' + x.chain + ' (a lending market or a pool).', g * Math.ceil(x.hold / 30), money(g) + ' gas a month', 10 * Math.ceil(x.hold / 30), x.hold),
      ];
      default: return [
        S('Deposit ' + money(x.capital) + ' into ' + x.name + "'s main product on " + x.chain + ' and keep the receipt in this wallet.', g, money(g) + ' gas', 15),
        S('Use its core feature once every two weeks so the wallet shows repeat activity.', g * Math.ceil(weeks / 2), money(g) + ' gas each time', 5 * Math.ceil(weeks / 2), x.hold),
      ];
    }
  }

  /** holdDays: a fresh protocol's programme tends to run longer than a veteran's, so the plan holds longer. */
  function holdDays(stage) {
    return stage === 'Fresh' ? 90 : stage === 'Prime' ? 60 : 45;
  }

  /**
   * farmPlan: fund, the sector's own steps, check, exit and log. Every step carries a dollar cost and a time;
   * the totals sum them, and idle capital is priced at a 5% stablecoin rate over the hold.
   */
  function farmPlan(p, sector, stage) {
    const chain = pickFarmChain(p.chains);
    const cost = chainCost(chain);
    const capital = cost.min;
    const hold = holdDays(stage);
    const x = { name: p.name, category: p.category || '', chain, chains: p.chains || [], cost, capital, hold };
    const g = cost.gas;
    const reserve = Math.max(2, Math.ceil(g * 12));
    const steps = [{
      do: 'Open a fresh ' + cost.wallet + ' wallet used only for this farm and fund it with ' + money(capital) + ' of USDC and ' + money(reserve) + ' for gas on ' + chain + ' (' + cost.note + ').',
      usd: cost.fund, cost: 'about ' + money(cost.fund) + ' to withdraw or bridge in', min: 20, days: 0,
    }].concat(sectorPlaybook(sector.key, x), [
      { do: 'Find the points or season page from ' + p.name + "'s own app, note its rules and snapshot dates, and never sign a claim reached from a reply or a DM.", usd: 0, cost: 'free', min: 10, days: 0 },
      { do: 'At the end of the hold, unwind every position and send the funds back out.', usd: 3 * g + cost.fund, cost: money(3 * g + cost.fund) + ' in gas and the withdrawal', min: 20, days: 0 },
      { do: 'Log the wallet, the dates and each transaction so the position can be repeated or proved later.', usd: 0, cost: 'free', min: 10, days: 0 },
    ]);
    const idle = capital * MODEL.idle_apr * hold / 365;
    const usd = steps.reduce((n, s) => n + s.usd, 0);
    const min = steps.reduce((n, s) => n + s.min, 0);
    return { chain, chain_note: cost.note, capital, hold, steps, total_usd: usd, idle_usd: idle, total_min: min, risk: sector.risk };
  }

  /** stepText: a step as board.json carries it, its cost and time spelled out, within 20 to 600 characters. */
  function stepText(s) {
    const t = s.do + ' Cost: ' + s.cost + '. Time: ' + span(s.min, s.days) + '.';
    return t.length > 600 ? t.slice(0, 597) + '...' : t;
  }

  // ---------------------------------------------------------------------------------------------- the radar

  /** valueOf: one protocol's implied value and every input that made it, for the detail view's working. */
  function valueOf(p, ctx) {
    const sector = sectorOf(p.category);
    const cat = ctx.multiples.categories[p.category || 'Uncategorised'];
    const listed = ageDays(ctx.as_of, p.listed_at);
    const days = listed === null ? ctx.median_age : listed;
    const growth = growthFactor(p.change_7d, ctx.market_change);
    const track = trackRecordFactor(days);
    const implied = Math.max(1, Math.round(p.tvl_usd * cat.multiple * growth.factor * track));
    // The range: the estimate moved by the sector's quartile spread, so a reader sees how wide the claim is.
    const sec = ctx.multiples.sectors[sector.key];
    const range = [Math.max(1, Math.round(implied * sec.spread_low)), Math.round(implied * sec.spread_high)];
    return { sector, cat, listed, days, growth, track, implied, range };
  }

  /** buildRadar: every pre-token candidate valued, ranked and planned; the watchlist is always on the board. */
  function buildRadar(snap) {
    const protocols = snap.protocols;
    const watch = new Set(snap.watchlist);
    const multiples = comparableMultiples(protocols);
    const changes = protocols.map((p) => p.change_7d).filter((c) => c !== null);
    const candidates = protocols.filter((p) => tokenStatus(p) === 'none' && (watch.has(p.slug) || setAsideReason(p) === null));
    const ages = candidates.map((p) => ageDays(snap.as_of, p.listed_at)).filter((a) => a !== null);
    const ctx = { as_of: snap.as_of, multiples, market_change: changes.length ? median(changes) : 0, median_age: ages.length ? Math.round(median(ages)) : 365 };
    const rows = candidates.map((p) => {
      const v = valueOf(p, ctx);
      const stage = stageOf(v.days);
      const plan = farmPlan(p, v.sector, stage);
      return {
        rank: 0, slug: p.slug, name: p.name, category: p.category, sector: v.sector.key, chains: p.chains,
        watchlist: watch.has(p.slug), below_floor: p.tvl_usd < snap.floor_usd,
        tvl_usd: p.tvl_usd, change_7d: p.change_7d, listed_at: p.listed_at, age_days: v.listed, age_used: v.days, stage,
        multiple: v.cat.multiple, multiple_n: v.cat.n, sector_n: multiples.sectors[v.sector.key].n,
        growth_rel: v.growth.rel, growth_factor: v.growth.factor, track_factor: v.track,
        implied_value_usd: v.implied, range_usd: v.range,
        drop_per_1k: v.implied * MODEL.user_share * 1000 / p.tvl_usd,
        plan,
      };
    });
    rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || byText(a.slug, b.slug));
    rows.forEach((r, i) => { r.rank = i + 1; });
    const setAside = protocols.filter((p) => tokenStatus(p) === 'none' && !watch.has(p.slug) && setAsideReason(p) !== null)
      .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: setAsideReason(p) }))
      .sort((a, b) => b.tvl_usd - a.tvl_usd || byText(a.slug, b.slug));
    const recorded = protocols.filter((p) => tokenStatus(p) === 'recorded').length;
    return {
      as_of: snap.as_of, source: snap.source, floor_usd: snap.floor_usd, model: MODEL,
      market_change: ctx.market_change, median_age: ctx.median_age, multiples, rows, set_aside: setAside,
      counts: { protocols: protocols.length, watchlist: snap.watchlist.length, covered: rows.filter((r) => r.watchlist).length, ranked: rows.length, early: rows.filter((r) => !r.watchlist).length, trades: multiples.comps.length, recorded, set_aside: setAside.length },
    };
  }

  return { MODEL, SECTORS, OTHER_SECTOR, sectorOf, tokenStatus, setAsideReason, comparableMultiples, growthFactor, trackRecordFactor, stageOf, chainCost, pickFarmChain, farmPlan, stepText, valueOf, buildRadar, money, span };
});
