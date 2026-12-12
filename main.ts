// Token Radar, token-radar-01 (Node 22, standard library only, no network, no clock, no randomness).
//
// Reads the sealed snapshot, runs dashboard/model.js (the same file the page runs, so the board and the
// screen are one computation), and writes into the output directory:
//   board.json    the ranked pre-token board: slug, name, rank, implied_value_usd, farm_steps and the working
//   data.js       the snapshot's figures for the page, which recomputes the radar from them in the browser
//   dashboard/    the page, copied;  screenshots/  its three captures, copied
//   dossier.json  written last with buildDossier from vendor/makefun-board.ts
//
// Input: --input <file|dir>, else $MAKEFUN_INPUT_DIR, else /input.  Output: --output <dir>, else
// $MAKEFUN_OUTPUT_DIR, else /output.  Locally:  MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = dirname(fileURLToPath(import.meta.url));
const model = createRequire(import.meta.url)('./dashboard/model.js');

function option(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq?.slice(name.length + 3);
}

function fail(message: string): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(1);
}

const inputArg = option('input') ?? process.env.MAKEFUN_INPUT_DIR ?? '/input';
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
const out = option('output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile}`);

/** The ten fields of each protocol, checked and normalised: the model never sees a malformed row. */
interface Protocol {
  slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number; change_7d: number | null;
  mcap_usd: number | null; listed_at: string | null; gecko_id: string | null; symbol: string | null;
}

function readSnapshot(path: string) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) fail('snapshot.json lacks protocols or watchlist');
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v !== '-' ? v : null);
  const protocols: Protocol[] = [];
  const seen = new Set<string>();
  for (const p of raw.protocols) {
    if (p === null || typeof p !== 'object' || typeof p.slug !== 'string' || seen.has(p.slug)) continue;
    seen.add(p.slug);
    protocols.push({
      slug: p.slug, name: str(p.name) ?? p.slug, category: str(p.category),
      chains: Array.isArray(p.chains) ? p.chains.filter((c: unknown): c is string => typeof c === 'string') : [],
      tvl_usd: Math.max(0, num(p.tvl_usd) ?? 0), change_7d: num(p.change_7d), mcap_usd: num(p.mcap_usd),
      listed_at: typeof p.listed_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.listed_at) ? p.listed_at : null,
      gecko_id: str(p.gecko_id), symbol: str(p.symbol),
    });
  }
  protocols.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const asOf = typeof raw.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.as_of) ? raw.as_of : fail('snapshot.json has no as_of date');
  return {
    as_of: asOf, source: String(raw.source ?? ''), floor_usd: num(raw.floor_usd) ?? 50_000_000, protocols,
    watchlist: (raw.watchlist as unknown[]).filter((s): s is string => typeof s === 'string' && seen.has(s)),
  };
}

const snapshot = readSnapshot(inputFile);
const radar = model.buildRadar(snapshot);

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
const board = radar.rows.map((r: any) => ({
  rank: r.rank, slug: r.slug, name: r.name, implied_value_usd: r.implied_value_usd,
  token_status: 'records no token', on_watchlist: r.watchlist, category: r.category, sector: r.sector, chains: r.chains,
  tvl_usd: r.tvl_usd, change_7d: r.change_7d, listed_at: r.listed_at, stage: r.stage,
  model: { version: radar.model.version, multiple: r4(r.multiple), comparables_in_category: r.multiple_n, growth_vs_market_pct: r4(r.growth_rel), growth_factor: r4(r.growth_factor), days_with_no_token: r.age_used, track_record_factor: r4(r.track_factor) },
  implied_range_usd: r.range_usd,
  farm_plan: { chain: r.plan.chain, main_risk: r.plan.risk, capital_usd: r.plan.capital, hold_days: r.plan.hold, cost_usd: Math.round(r.plan.total_usd * 100) / 100, idle_capital_cost_usd: Math.round(r.plan.idle_usd * 100) / 100, hands_on_minutes: r.plan.total_min },
  farm_steps: r.plan.steps.map(model.stepText),
}));

/** gateIssue: the gate's board rows checked here first, so a bad board never leaves the program. */
function gateIssue(): string | null {
  if (board.length < 100 || board.length > 4000) return `${board.length} rows`;
  const slugs = new Set(board.map((r: any) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length) return `watchlist slugs missing: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i];
    if (r.rank !== i + 1) return `rank ${r.rank} at ${i}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 1e14) return `${r.slug} implied ${r.implied_value_usd}`;
    if (i > 0 && r.implied_value_usd > board[i - 1].implied_value_usd) return `${r.slug} rises in value`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} step of ${s.trim().length} chars`;
  }
  if (board[0].implied_value_usd === board[board.length - 1].implied_value_usd) return 'every implied value is the same';
  return null;
}
const issue = gateIssue();
if (issue !== null) fail(`the board would fail the gate: ${issue}`);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ as_of: snapshot.as_of, model: radar.model.version, rows: board }, null, 1)}\n`);
writeFileSync(join(out, 'data.js'), `window.RADAR_INPUT=${JSON.stringify(snapshot)};\n`);

function copyDir(from: string, to: string): string[] {
  mkdirSync(to, { recursive: true });
  const names = existsSync(from) ? readdirSync(from).filter((n) => !n.startsWith('.') && statSync(join(from, n)).isFile()).sort() : [];
  for (const n of names) copyFileSync(join(from, n), join(to, n));
  return names;
}
copyDir(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyDir(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} images, 3 are needed`);

writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

const c = radar.counts;
process.stdout.write(`token radar: ${c.ranked} pre-token protocols ranked (${c.covered}/${c.watchlist} watchlist, ${c.early} below or beside it), ${c.trades} token-bearing comparables, ${c.set_aside} set aside; wrote ${out}\n`);
