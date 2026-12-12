#!/usr/bin/env node
'use strict';
/*
 * Uji lokal: apakah urutan "mata uang terkuat melawan terlemah" menghasilkan
 * uang bila dijalankan sebagai aturan entry sendiri?
 *
 * Baca-saja. Tidak memanggil AI, tidak menulis Redis, tidak menyentuh produksi.
 * Sumber: candle bid H1 dari HistData M1 (`.cache/quiet-anchor/h1`) dan rilis makro
 * bertanggal (`.cache/macro-foundation-v2/normalized.json`).
 *
 * Aturan DIBEKUKAN di CONFIG sebelum melihat hasil:
 *  - satu cutoff per hari kerja, 08:00 Europe/London;
 *  - skor tiap mata uang dari rilis makronya saja (tanpa nama pair, tanpa harga);
 *  - arah selalu long sisi yang skornya lebih tinggi;
 *  - stop 1 ATR(14) H6, target 2 ATR dari harga fill;
 *  - fill di open H1 pertama pada atau sesudah cutoff;
 *  - satu posisi per mata uang; sinyal lain dilewati sampai posisi selesai;
 *  - posisi tutup pada SL/TP; bila keduanya kena di candle yang sama dihitung SL;
 *  - batas tahan 240 candle H1 (sekitar 10 hari pasar), lalu dihitung terealisasi
 *    pada harga close terakhir yang tersedia dan ditandai `timeout`.
 * Output: `.cache/aatas-entry-trade-momentum/currency-backtest/report.json`.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { atr } = require('../api/_prime_execution');
const rank = require('./aatas_currency_rank_replay.cjs');

const ROOT = path.resolve(__dirname, '..');
const H1_DIR = path.join(ROOT, '.cache', 'quiet-anchor', 'h1');
const ZONE = process.env.CS_ZONE === 'ny' ? 'America/New_York' : 'Europe/London';
const START = process.env.CS_START || '2025-01-01';
const END = process.env.CS_END || null;
const LOAD_FROM = process.env.CS_LOAD_FROM || (START <= '2024-01-01' ? '2023-01-01' : '2024-06-01');
const TAG = process.env.CS_TAG || (START === '2025-01-01' ? '' : `-${START.slice(0, 4)}`);
const SCORE_MODE = process.env.CS_SCORE_MODE || 'full';
const macroFile = process.env.CS_MACRO_FILE;
if (macroFile && !process.env.CS_TAG) throw Error('Set CS_TAG for an alternative macro archive');
if (!['full', 'previous_only'].includes(SCORE_MODE)) throw Error('CS_SCORE_MODE must be full or previous_only');
const OUT_DIR = path.join(ROOT, '.cache', 'aatas-entry-trade-momentum', `currency-backtest${TAG}${process.env.CS_ZONE === 'ny' ? '-ny' : ''}${SCORE_MODE === 'full' ? '' : '-previous-only'}`);
const PAIRS = [
  'AUDCAD', 'AUDCHF', 'AUDJPY', 'AUDNZD', 'AUDUSD',
  'CADCHF', 'CADJPY', 'CHFJPY',
  'EURAUD', 'EURCAD', 'EURCHF', 'EURGBP', 'EURJPY', 'EURNZD', 'EURUSD',
  'GBPAUD', 'GBPCAD', 'GBPCHF', 'GBPJPY', 'GBPNZD', 'GBPUSD',
  'NZDCAD', 'NZDCHF', 'NZDJPY', 'NZDUSD',
  'USDCAD', 'USDCHF', 'USDJPY',
];
const SPREAD = {
  AUDCAD: 0.00030, AUDCHF: 0.00030, AUDJPY: 0.021, AUDNZD: 0.00030, AUDUSD: 0.00014,
  CADCHF: 0.00030, CADJPY: 0.021, CHFJPY: 0.030,
  EURAUD: 0.00030, EURCAD: 0.00030, EURCHF: 0.00026, EURGBP: 0.00020, EURJPY: 0.018,
  EURNZD: 0.00035, EURUSD: 0.00012,
  GBPAUD: 0.00045, GBPCAD: 0.00045, GBPCHF: 0.00040, GBPJPY: 0.030, GBPNZD: 0.00050,
  GBPUSD: 0.00016,
  NZDCAD: 0.00032, NZDCHF: 0.00032, NZDJPY: 0.022, NZDUSD: 0.00018,
  USDCAD: 0.00018, USDCHF: 0.00016, USDJPY: 0.014,
};

// Select executable instruments after ranking all eight currencies.
const allowedPairs = process.env.CS_ALLOWED_PAIRS
  ? new Set(process.env.CS_ALLOWED_PAIRS.split(',').map(s => s.trim().toUpperCase()))
  : new Set(PAIRS);
for (const pair of allowedPairs) {
  if (!PAIRS.includes(pair)) throw Error('Unsupported CS_ALLOWED_PAIRS symbol: ' + pair);
}
if (process.env.CS_ALLOWED_PAIRS && !process.env.CS_TAG) throw Error('Set CS_TAG for a restricted instrument run');

const CONFIG = Object.freeze({
  version: 1,
  period_start: START,
  score_mode: SCORE_MODE,
  ...(macroFile ? { macro_file: path.relative(ROOT, path.resolve(macroFile)) } : {}),
  executable_pairs: [...allowedPairs],
  period_end: END,
  load_from: LOAD_FROM,
  cutoff_zone: ZONE,
  cutoff_hour: 8,
  atr_period: 14,
  stop_atr: 1,
  target_atr: 2,
  max_bars: 240,
  fill_max_delay_hours: 4,
  variants: [
    { id: 'top1_bottom1', strong: 1, weak: 1, min_gap: null, primary: true },
    { id: 'top2_bottom2', strong: 2, weak: 2, min_gap: null, primary: false },
    { id: 'top1_bottom1_gap030', strong: 1, weak: 1, min_gap: 0.30, primary: false },
    // Dua varian eksplorasi setelah melihat bahwa arah benar lebih sering pada
    // horizon 20 hari. Bukan klaim lulus; dipakai untuk memisahkan efek stop.
    { id: 'wide_2atr_4atr', strong: 1, weak: 1, min_gap: null, primary: false, exploratory: true, stop_atr: 2, target_atr: 4, max_bars: 480 },
    { id: 'time_exit_20d', strong: 1, weak: 1, min_gap: null, primary: false, exploratory: true, stop_atr: 1, target_atr: 2, max_bars: 480 },
    // Sensitivitas jarak stop dengan rasio 1:2 tetap. Bukan pemilihan varian.
    ...[1, 1.5, 2.5, 3].map(multiplier => ({ id: `grid_stop${multiplier}_target${2 * multiplier}`, strong: 1, weak: 1, min_gap: null, primary: false, exploratory: true, stop_atr: multiplier, target_atr: 2 * multiplier, max_bars: 480 })),
  ],
});

const HOUR = 3600;

function readH1(pair, loadFrom = CONFIG.load_from) {
  const files = fs.readdirSync(H1_DIR).filter(name => name.startsWith(`${pair}-`) && name.endsWith('.csv.gz'));
  const byT = new Map();
  for (const name of files) {
    const text = zlib.gunzipSync(fs.readFileSync(path.join(H1_DIR, name))).toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      const [iso, o, h, l, c] = line.split(',');
      const t = Math.floor(Date.parse(iso) / 1000);
      if (!Number.isFinite(t)) continue;
      if (new Date(t * 1000).toISOString().slice(0, 10) < loadFrom) continue;
      const candle = { t, o: Number(o), h: Number(h), l: Number(l), c: Number(c) };
      if (![candle.o, candle.h, candle.l, candle.c].every(Number.isFinite)) continue;
      byT.set(t, candle);
    }
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

function sixHour(h1) {
  const groups = new Map();
  for (const c of h1) {
    const bucket = Math.floor(c.t / 21600) * 21600;
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(c);
  }
  const out = [];
  for (const [t, group] of groups) {
    if (group.length !== 6) continue;
    let ok = true;
    for (let i = 0; i < 6; i += 1) if (group[i].t !== t + i * HOUR) ok = false;
    if (!ok) continue;
    out.push({ t, o: group[0].o, h: Math.max(...group.map(c => c.h)), l: Math.min(...group.map(c => c.l)), c: group[5].c });
  }
  return out.sort((a, b) => a.t - b.t);
}

// ATR(14) H6 memakai bucket yang SUDAH tutup pada cutoff.
function atrAt(h6, cutoffSec) {
  const closed = h6.filter(c => c.t + 21600 <= cutoffSec);
  if (closed.length < CONFIG.atr_period + 1) return null;
  const value = atr(closed, CONFIG.atr_period);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function indexAtOrAfter(candles, ms) {
  let low = 0, high = candles.length - 1, found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (candles[mid].t * 1000 >= ms) { found = mid; high = mid - 1; } else low = mid + 1;
  }
  return found;
}

function cutoffTimes(candles, fromIso, zone = CONFIG.cutoff_zone, toIso = CONFIG.period_end) {
  const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' });
  const dayFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short' });
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = toIso ? Date.parse(`${toIso}T23:59:59Z`) : Infinity;
  const seen = new Set();
  const out = [];
  for (const candle of candles) {
    const ms = candle.t * 1000;
    if (ms < from || ms > to) continue;
    if (Number(formatter.format(ms)) !== CONFIG.cutoff_hour) continue;
    const day = dayFormatter.format(ms);
    if (day === 'Sat' || day === 'Sun') continue;
    const key = new Date(ms).toISOString().slice(0, 13);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ms);
  }
  return out.sort((a, b) => a - b);
}

function pairCurrencies(pair) {
  return [pair.slice(0, 3), pair.slice(3)];
}

function candidatesFor(variant, ordering) {
  const strong = ordering.slice(0, variant.strong * variant.weak).map(row => row.base).filter((v, i, a) => a.indexOf(v) === i);
  const pairs = ordering.filter(row => strong.includes(row.base) && row.quote);
  const picked = [];
  for (const base of strong) {
    const inner = pairs.filter(row => row.base === base).slice(0, variant.weak);
    picked.push(...inner);
  }
  const unique = [...new Map(picked.map(row => [row.pair, row])).values()].sort((a, b) => b.diff - a.diff);
  return variant.min_gap == null ? unique : unique.filter(row => row.diff >= variant.min_gap);
}

function simulate({ candles, entryIndex, sign, atr: atrValue, spread, stopAtr = CONFIG.stop_atr, targetAtr = CONFIG.target_atr, maxBars = CONFIG.max_bars }) {
  const fillCandle = candles[entryIndex];
  const fill = fillCandle.o;
  const risk = stopAtr * atrValue;
  const sl = fill - sign * risk;
  const tp = fill + sign * targetAtr * atrValue;
  const targetR = targetAtr / stopAtr;
  let slewBar = null;
  let ambiguous = 0;
  for (let i = entryIndex; i < candles.length && i < entryIndex + maxBars; i += 1) {
    const bar = candles[i];
    const hitSl = sign === 1 ? bar.l <= sl : bar.h >= sl;
    const hitTp = sign === 1 ? bar.h >= tp : bar.l <= tp;
    if (hitSl || hitTp) {
      const openedPastTarget = sign * (bar.o - tp) >= 0;
      const openedPastStop = sign * (bar.o - sl) <= 0;
      if (hitSl && hitTp && !openedPastStop && !openedPastTarget) ambiguous = 1;
      const outcome = hitSl && !openedPastTarget ? 'sl' : 'tp';
      // A stop crossed at the open fills at the first available price.
      const stopReturn = Math.min(-1, sign * (bar.o - fill) / risk);
      const gross = outcome === 'tp' ? targetR : stopReturn;
      return { fill, sl, tp, entry_t: fillCandle.t, exit_t: bar.t, outcome: ambiguous ? 'sl' : outcome, ambiguous, bars: i - entryIndex + 1,
        gross_r: gross, net_r: gross - spread / risk, stress_r: gross - (2 * spread) / risk, timeout: false };
    }
  }
  const last = candles[Math.min(candles.length - 1, entryIndex + maxBars - 1)];
  if (!last) return null;
  const gross = sign * (last.c - fill) / risk;
  return { fill, sl, tp, entry_t: fillCandle.t, exit_t: last.t, outcome: 'timeout', ambiguous: 0, bars: Math.min(maxBars, candles.length - entryIndex),
    gross_r: gross, net_r: gross - spread / risk, stress_r: gross - (2 * spread) / risk, timeout: true,
    archive_end: candles.length - entryIndex < maxBars };
}

// Arah saja, tanpa stop/target/biaya: apakah pair yang skornya lebih tinggi
// benar-benar bergerak lebih menguntungkan pada horizon tertentu?
function forwardReturn(candles, cutoffMs, hours) {
  const i = indexAtOrAfter(candles, cutoffMs);
  if (i < 0) return null;
  const targetMs = cutoffMs + hours * 3600000;
  let j = i;
  while (j + 1 < candles.length && candles[j + 1].t * 1000 <= targetMs) j += 1;
  if (j === i) return null;
  if (targetMs - candles[j].t * 1000 > 24 * 3600000) return null;
  return { entry: candles[i].o, exit: candles[j].c, bars: j - i + 1 };
}

// MFE/MAE dalam ATR dari harga fill, tanpa stop. Dipakai untuk menilai jarak
// stop yang benar-benar dibutuhkan, bukan menebak multiplier.
function excursion(candles, cutoffMs, hours, sign, atrValue) {
  const i = indexAtOrAfter(candles, cutoffMs);
  if (i < 0 || !(atrValue > 0)) return null;
  const entry = candles[i].o;
  const targetMs = cutoffMs + hours * 3600000;
  let mfe = 0, mae = 0, bars = 0;
  for (let j = i; j < candles.length && candles[j].t * 1000 <= targetMs; j += 1) {
    const bar = candles[j];
    const favorable = sign === 1 ? bar.h - entry : entry - bar.l;
    const adverse = sign === 1 ? entry - bar.l : bar.h - entry;
    mfe = Math.max(mfe, favorable);
    mae = Math.max(mae, adverse);
    bars += 1;
  }
  if (!bars) return null;
  return { mfe: mfe / atrValue, mae: mae / atrValue, bars };
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

function excursionSummary(rows) {
  const usable = rows.filter(row => Number.isFinite(row.mfe) && Number.isFinite(row.mae));
  const winners = usable.filter(row => row.mfe >= 2);
  const maeOf = list => list.map(row => row.mae);
  return {
    n: usable.length,
    winners: winners.length,
    winner_share: usable.length ? winners.length / usable.length : null,
    mae_winners: { p50: percentile(maeOf(winners), 0.5), p75: percentile(maeOf(winners), 0.75), p80: percentile(maeOf(winners), 0.8), p90: percentile(maeOf(winners), 0.9), p95: percentile(maeOf(winners), 0.95) },
    mae_all: { p50: percentile(maeOf(usable), 0.5), p75: percentile(maeOf(usable), 0.75), p80: percentile(maeOf(usable), 0.8), p90: percentile(maeOf(usable), 0.9), p95: percentile(maeOf(usable), 0.95) },
    mfe_all: { p50: percentile(usable.map(row => row.mfe), 0.5), p75: percentile(usable.map(row => row.mfe), 0.75), p90: percentile(usable.map(row => row.mfe), 0.9) },
  };
}

function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const mx = xs.slice(0, n).reduce((s, v) => s + v, 0) / n;
  const my = ys.slice(0, n).reduce((s, v) => s + v, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = xs[i] - mx, b = ys[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  if (!(dx > 0) || !(dy > 0)) return null;
  return num / Math.sqrt(dx * dy);
}

function directionSummary(rows, horizons) {
  const out = {};
  for (const hours of horizons) {
    const key = `r${hours}`;
    const usable = rows.filter(row => Number.isFinite(row[key]));
    const top = usable.filter(row => row.order === 1);
    const topPositive = top.filter(row => row[key] > 0).length;
    const byDay = new Map();
    for (const row of usable) {
      if (!byDay.has(row.cutoff_ms)) byDay.set(row.cutoff_ms, []);
      byDay.get(row.cutoff_ms).push(row);
    }
    const correlations = [];
    const topFive = [], bottomFive = [];
    for (const day of byDay.values()) {
      if (day.length < 10) continue;
      const r = pearson(day.map(row => row.gap), day.map(row => row[key]));
      if (r != null) correlations.push(r);
      const sorted = [...day].sort((a, b) => b.gap - a.gap);
      for (const row of sorted.slice(0, 5)) topFive.push(row[key]);
      for (const row of sorted.slice(-5)) bottomFive.push(row[key]);
    }
    const mean = arr => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null);
    out[hours] = {
      pairs: usable.length,
      top1_n: top.length,
      top1_positive: topPositive,
      top1_positive_share: top.length ? topPositive / top.length : null,
      top1_mean_r: mean(top.map(row => row[key])),
      gap_return_correlation_mean: mean(correlations),
      gap_return_correlation_positive_share: correlations.length ? correlations.filter(v => v > 0).length / correlations.length : null,
      days: correlations.length,
      top5_mean_r: mean(topFive),
      bottom5_mean_r: mean(bottomFive),
    };
  }
  return out;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weekKey(ms) {
  const day = new Date(ms);
  const thursday = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()));
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((thursday - yearStart) / 86400000) + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

// Cluster bootstrap per minggu: posisi dalam minggu yang sama tidak independen.
function bootstrapMean(trades, { reps = 10000, seed = 20261211 } = {}) {
  const weeks = new Map();
  for (const trade of trades) {
    const key = weekKey(trade.exit_t * 1000);
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key).push(trade.net_r);
  }
  const groups = [...weeks.values()];
  if (!groups.length) return { lower: null, upper: null, reps: 0 };
  const random = mulberry32(seed);
  const means = [];
  for (let i = 0; i < reps; i += 1) {
    let sum = 0, count = 0;
    for (let j = 0; j < groups.length; j += 1) {
      const group = groups[Math.floor(random() * groups.length)];
      for (const value of group) { sum += value; count += 1; }
    }
    if (count) means.push(sum / count);
  }
  means.sort((a, b) => a - b);
  return { lower: means[Math.floor(means.length * 0.025)] ?? null, upper: means[Math.floor(means.length * 0.975)] ?? null, reps: means.length, weeks: groups.length };
}

function summarize(trades) {
  const closed = trades.filter(t => !t.timeout);
  const net = trades.reduce((s, t) => s + t.net_r, 0);
  const wins = trades.filter(t => t.net_r > 0).length;
  const mean = trades.length ? net / trades.length : null;
  const sorted = [...trades].sort((a, b) => b.net_r - a.net_r);
  const withoutBest = sorted.slice(1).reduce((s, t) => s + t.net_r, 0);
  const byYear = {};
  for (const t of trades) {
    const year = new Date(t.entry_t * 1000).getUTCFullYear();
    byYear[year] = byYear[year] || { trades: 0, net_r: 0 };
    byYear[year].trades += 1;
    byYear[year].net_r += t.net_r;
  }
  return {
    trades: trades.length,
    closed: closed.length,
    wins,
    win_rate: trades.length ? wins / trades.length : null,
    net_r: net,
    gross_r: trades.reduce((s, t) => s + t.gross_r, 0),
    spread_cost_r: trades.reduce((s, t) => s + (t.gross_r - t.net_r), 0),
    net_r_stress_2x: trades.reduce((s, t) => s + t.stress_r, 0),
    mean_r: mean,
    median_r: trades.length ? [...trades.map(t => t.net_r)].sort((a, b) => a - b)[Math.floor(trades.length / 2)] : null,
    ci95_mean: bootstrapMean(trades),
    ci95_mean_stress_2x: bootstrapMean(trades.map(t => ({ ...t, net_r: t.stress_r }))),
    net_r_without_best: withoutBest,
    ambiguous_same_bar: trades.filter(t => t.ambiguous).length,
    timeout: trades.filter(t => t.timeout).length,
    archive_end: trades.filter(t => t.archive_end).length,
    net_r_excluding_archive_end: trades.reduce((sum, t) => sum + (t.archive_end ? 0 : t.net_r), 0),
    by_year: byYear,
  };
}

function main() {
  const byCurrency = rank.loadMacro(macroFile);
  if (SCORE_MODE === 'previous_only') {
    for (const rows of byCurrency.values()) {
      for (const row of rows) row.forecast = null;
    }
  }
  const data = new Map();
  let lastMs = 0;
  for (const pair of PAIRS) {
    const candles = readH1(pair);
    if (!candles.length) continue;
    data.set(pair, { candles, h6: sixHour(candles) });
    lastMs = Math.max(lastMs, candles.at(-1).t * 1000);
  }
  const reference = data.get('EURUSD') || [...data.values()][0];
  const cutoffs = cutoffTimes(reference.candles, CONFIG.period_start);
  const results = new Map(CONFIG.variants.map(variant => [variant.id, { ...variant, trades: [], skipped_exposure: 0, no_atr: 0, no_fill: 0, no_rank: 0, signal_days: 0, no_fill_reason: {} }]));
  const scoreCache = new Map();
  const directionRows = [];

  for (const cutoffMs of cutoffs) {
    const dayKey = `${Math.floor(cutoffMs / 86400000)}`;
    let cached = scoreCache.get(dayKey);
    if (!cached) {
      const { scores, detail } = rank.scoreAt(byCurrency, cutoffMs, 'historical_proxy');
      const ranking = rank.rankCurrencies(scores, detail);
      cached = { scores, ranking, ordering: rank.pairOrder(ranking) };
      scoreCache.set(dayKey, cached);
    }
    if (cached.ranking.length < 8) {
      for (const state of results.values()) state.no_rank += 1;
      continue;
    }
    for (const row of cached.ordering) {
      const pairData = data.get(row.pair) || data.get(row.quote + row.base);
      if (!pairData) continue;
      const sign = data.has(row.pair) ? 1 : -1;
      const risk = atrAt(pairData.h6, Math.floor(cutoffMs / 1000));
      if (!risk) continue;
      const entry = {};
      for (const hours of [24, 120, 480]) {
        const forward = forwardReturn(pairData.candles, cutoffMs, hours);
        entry[`r${hours}`] = forward ? (sign * (forward.exit - forward.entry)) / risk : null;
      }
      const exc = excursion(pairData.candles, cutoffMs, 480, sign, risk);
      directionRows.push({ cutoff_ms: cutoffMs, pair: row.pair, order: row.order, gap: row.diff, ...entry,
        mfe: exc ? exc.mfe : null, mae: exc ? exc.mae : null });
    }
    for (const state of results.values()) {
      const variant = state;
      const busy = new Map();
      for (const trade of variant.trades) {
        for (const currency of pairCurrencies(trade.pair)) busy.set(currency, Math.max(busy.get(currency) || 0, trade.exit_t * 1000));
      }
      const candidates = candidatesFor(variant, cached.ordering);
      let openedToday = 0;
      for (const candidate of candidates) {
        const [base, quote] = pairCurrencies(candidate.pair);
        // exit_t labels the start of the H1 bar. Its outcome is only known at close.
        if ((busy.get(base) ?? -Infinity) + HOUR * 1000 > cutoffMs || (busy.get(quote) ?? -Infinity) + HOUR * 1000 > cutoffMs) { variant.skipped_exposure += 1; continue; }
        // Sisi terkuat bisa menjadi quote (mis. JPY kuat vs CHF). Bila pair
        // terbalik yang tersedia, jual pair itu: instrumen dan ATR sama, arah
        // berlawanan. Tidak ada pembalikan harga timbal balik yang dihitung.
        let symbol = candidate.pair, sign = 1;
        if (!data.has(symbol)) {
          const reversed = candidate.quote + candidate.base;
          if (!data.has(reversed)) { variant.no_fill += 1; variant.no_fill_reason.no_pair_data = (variant.no_fill_reason.no_pair_data || 0) + 1; continue; }
          symbol = reversed;
          sign = -1;
        }
        if (!allowedPairs.has(symbol)) {
          variant.no_fill += 1;
          variant.no_fill_reason.instrument_unavailable = (variant.no_fill_reason.instrument_unavailable || 0) + 1;
          continue;
        }
        const pairData = data.get(symbol);
        const cutoffSec = Math.floor(cutoffMs / 1000);
        const risk = atrAt(pairData.h6, cutoffSec);
        if (!risk) { variant.no_atr += 1; continue; }
        const entryIndex = indexAtOrAfter(pairData.candles, cutoffMs);
        if (entryIndex < 0) { variant.no_fill += 1; variant.no_fill_reason.no_candle_after_cutoff = (variant.no_fill_reason.no_candle_after_cutoff || 0) + 1; continue; }
        const fillCandle = pairData.candles[entryIndex];
        if (fillCandle.t * 1000 - cutoffMs > CONFIG.fill_max_delay_hours * 3600000) { variant.no_fill += 1; variant.no_fill_reason.fill_delay = (variant.no_fill_reason.fill_delay || 0) + 1; continue; }
        const spread = SPREAD[symbol];
        if (spread == null) { variant.no_fill += 1; variant.no_fill_reason.no_spread = (variant.no_fill_reason.no_spread || 0) + 1; continue; }
        const trade = simulate({ candles: pairData.candles, entryIndex, sign, atr: risk, spread,
          stopAtr: variant.stop_atr ?? CONFIG.stop_atr, targetAtr: variant.target_atr ?? CONFIG.target_atr, maxBars: variant.max_bars ?? CONFIG.max_bars });
        if (!trade) { variant.no_fill += 1; variant.no_fill_reason.simulate_failed = (variant.no_fill_reason.simulate_failed || 0) + 1; continue; }
        variant.trades.push({ pair: symbol, direction: sign === 1 ? 'buy' : 'sell', ranked_pair: candidate.pair, cutoff_ms: cutoffMs, base, quote, gap: candidate.diff, risk, spread, ...trade });
        busy.set(base, trade.exit_t * 1000);
        busy.set(quote, trade.exit_t * 1000);
        openedToday += 1;
        if (variant.strong === 1) break;
      }
      if (openedToday) variant.signal_days += 1;
    }
  }

  const report = {
    generated_at: new Date().toISOString(),
    config: CONFIG,
    data: {
      pairs: data.size,
      period_start: CONFIG.period_start,
      period_end: CONFIG.period_end,
      data_end: new Date(lastMs).toISOString().slice(0, 10),
      cutoffs: cutoffs.length,
      macro_mode: 'historical_proxy',
      candle_source: 'HistData M1 bid aggregated to H1',
      spread_basis: 'estimasi retail, bukan hasil ukur tick',
    },
    limits: [
      'Skor makro memakai tanggal rilis, bukan vintage revisi.',
      'Stop dan target 1:2 ATR adalah aturan tetap, bukan target struktural.',
      'Urutan candle di dalam satu H1 tidak diketahui; SL dan TP di bar yang sama dihitung SL.',
      'Biaya hanya spread taksiran; swap dan komisi tidak dihitung.',
      'Satu posisi per mata uang; sinyal lain dilewati dan dihitung terpisah.',
    ],
    direction_check: directionSummary(directionRows, [24, 120, 480]),
    excursion_check: excursionSummary(directionRows.filter(row => row.order === 1)),
    variants: [...results.values()].map(state => ({
      id: state.id, strong: state.strong, weak: state.weak, min_gap: state.min_gap, primary: state.primary,
      exploratory: !!state.exploratory, stop_atr: state.stop_atr ?? CONFIG.stop_atr, target_atr: state.target_atr ?? CONFIG.target_atr, max_bars: state.max_bars ?? CONFIG.max_bars,
      signal_days: state.signal_days, skipped_exposure: state.skipped_exposure, no_atr: state.no_atr, no_fill: state.no_fill, no_rank: state.no_rank,
      no_fill_reason: state.no_fill_reason,
      summary: summarize(state.trades),
      by_pair: [...state.trades.reduce((map, trade) => map.set(trade.pair, (map.get(trade.pair) || 0) + trade.net_r), new Map())]
        .sort((a, b) => b[1] - a[1]).slice(0, 10).map(([pair, net_r]) => ({ pair, net_r })),
    })),
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'trades_3atr_6atr.json'), JSON.stringify(results.get('grid_stop3_target6').trades));
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  {
    const e = report.excursion_check;
    const fmt = value => (value == null ? 'n/a' : value.toFixed(2));
    console.log(`MFE/MAE 20 hari (top1): ${e.n} sinyal, ${e.winners} mencapai 2 ATR (${e.winner_share == null ? 'n/a' : (e.winner_share * 100).toFixed(1)}%)`);
    console.log(`   MAE pemenang p50 ${fmt(e.mae_winners.p50)} p75 ${fmt(e.mae_winners.p75)} p80 ${fmt(e.mae_winners.p80)} p90 ${fmt(e.mae_winners.p90)} p95 ${fmt(e.mae_winners.p95)} ATR`);
    console.log(`   MAE semua p50 ${fmt(e.mae_all.p50)} p75 ${fmt(e.mae_all.p75)} p80 ${fmt(e.mae_all.p80)} p90 ${fmt(e.mae_all.p90)} p95 ${fmt(e.mae_all.p95)} ATR`);
  }
  for (const [hours, item] of Object.entries(report.direction_check)) {
    const pct = value => (value == null ? 'n/a' : `${(value * 100).toFixed(1)}%`);
    console.log(`arah ${hours} jam: top1 positif ${pct(item.top1_positive_share)} dari ${item.top1_n}, rata-rata ${item.top1_mean_r == null ? 'n/a' : item.top1_mean_r.toFixed(3)}R, korelasi selisih-vs-return ${item.gap_return_correlation_mean == null ? 'n/a' : item.gap_return_correlation_mean.toFixed(3)} (${pct(item.gap_return_correlation_positive_share)} hari positif)`);
    console.log(`   5 teratas ${item.top5_mean_r == null ? 'n/a' : item.top5_mean_r.toFixed(3)}R, 5 terbawah ${item.bottom5_mean_r == null ? 'n/a' : item.bottom5_mean_r.toFixed(3)}R`);
  }
  for (const variant of report.variants) {
    const s = variant.summary;
    const ci = s.ci95_mean;
    const ciText = ci.lower == null ? 'n/a' : `[${ci.lower.toFixed(3)}; ${ci.upper.toFixed(3)}]`;
    console.log(`${variant.id}${variant.primary ? ' (utama)' : ''}: ${s.trades} posisi, ${s.closed} tertutup, menang ${s.wins}, net ${s.net_r.toFixed(2)}R, rata-rata ${s.mean_r == null ? 'n/a' : s.mean_r.toFixed(3)}R, CI95 ${ciText}`);
    console.log(`   biaya 2x ${s.net_r_stress_2x.toFixed(2)}R, tanpa pemenang terbesar ${s.net_r_without_best.toFixed(2)}R, timeout ${s.timeout}, SL+TP satu bar ${s.ambiguous_same_bar}`);
  }
  console.log(`laporan: ${path.relative(ROOT, path.join(OUT_DIR, 'report.json'))}`);
}

module.exports = { CONFIG, PAIRS, SPREAD, sixHour, atrAt, cutoffTimes, candidatesFor, simulate, summarize, bootstrapMean, weekKey, pairCurrencies, mulberry32, indexAtOrAfter, forwardReturn, pearson, directionSummary, excursion, excursionSummary, percentile };

if (require.main === module) main();
