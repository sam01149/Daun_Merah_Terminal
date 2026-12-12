#!/usr/bin/env node
'use strict';
/*
 * PLAN AJ — replay lokal Momentum AATAS vs Entry_Trade.
 *
 * Baca-saja. Tidak menyentuh Redis, tidak memanggil AI, tidak menulis log
 * produksi, tidak membuka jeda, tidak mengirim order. Semua input berasal dari
 * cache lokal: candle bid H1 dari HistData M1 (`.cache/quiet-anchor/h1`) dan rilis makro
 * bernomor waktu (`.cache/macro-foundation-v2/normalized.json`).
 *
 * Aturan dibekukan di CONFIG di bawah. Lihat laporan untuk batas metode.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { ema, atr, resampleCandles } = require('../api/_prime_execution');
const { structure, sessionAllowed } = require('../api/_aatas_operational_entry');
const { stableHash } = require('../api/_aatas_evidence');

const ROOT = path.resolve(__dirname, '..');
const H1_DIR = path.join(ROOT, '.cache', 'quiet-anchor', 'h1');
const MACRO_FILE = path.join(ROOT, '.cache', 'macro-foundation-v2', 'normalized.json');
const LEDGER_FILE = path.join(ROOT, '.cache', 'redis-recovery', '2026-12-05T07-15-50-689Z', 'reconciled.json');
const ALL_PAIRS = [
  'AUDCAD', 'AUDCHF', 'AUDJPY', 'AUDNZD', 'AUDUSD',
  'CADCHF', 'CADJPY', 'CHFJPY',
  'EURAUD', 'EURCAD', 'EURCHF', 'EURGBP', 'EURJPY', 'EURNZD', 'EURUSD',
  'GBPAUD', 'GBPCAD', 'GBPCHF', 'GBPJPY', 'GBPNZD', 'GBPUSD',
  'NZDCAD', 'NZDCHF', 'NZDJPY', 'NZDUSD',
  'USDCAD', 'USDCHF', 'USDJPY',
];
const PILOT_PAIRS = ['AUDNZD', 'CHFJPY', 'EURGBP', 'EURUSD'];
const expanded = process.env.AJ_UNIVERSE === 'all';
const PAIRS = expanded ? ALL_PAIRS : PILOT_PAIRS;
const OUT_DIR = path.join(ROOT, '.cache', 'aatas-entry-trade-momentum', process.env.AJ_TAG || (expanded ? 'v2-expanded' : 'v2-pilot'));
const CANDLE_CACHE_DIR = path.join(ROOT, '.cache', 'aatas-entry-trade-momentum', 'candles');
// Spread retail tipikal dalam satuan harga. BUKAN hasil ukur tick; laporan
// menyatakan ini estimasi dan menguji sensitivitas 2x.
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

const CONFIG = Object.freeze({
  version: 2,
  universe: expanded ? '28_fx_pairs' : '4_fx_pilot_pairs',
  macro_vintage: ['observed', 'release_latency'].includes(process.env.AJ_VINTAGE) ? process.env.AJ_VINTAGE : 'historical_proxy',
  macro_latency_source: 'calendar_actual_latency_log:v1 (median terukur)',
  strategy_a: 'aatas_momentum_proxy',
  strategy_b: 'entry_trade_momentum_same_exit',
  strategy_c: 'entry_trade_momentum_1atr_2atr',
  period_start: process.env.AJ_START || '2025-01-01',
  data_end: null, // diisi dari candle terakhir
  load_from: process.env.AJ_LOAD_FROM || '2024-01-01', // warm-up EMA200 D1 (~200 hari bursa)
  macro_from: process.env.AJ_MACRO_FROM || '2024-06-01',
  cutoffs: ['08:00 Europe/London', '08:00 America/New_York'],
  macro_pillar_weights: { growth: 0.6, inflation: 0.4 },
  macro_min_history: 8,
  macro_z_clip: 2,
  macro_fresh_days: 150,
  macro_diff_threshold: Number(process.env.AJ_DIFF || 0.20),
  // Perbaikan yang diuji terpisah, semuanya mati secara default.
  macro_skip_previous: process.env.AJ_SKIP_PREVIOUS === '1',
  event_blackout_hours: Number(process.env.AJ_EVENT_HOURS || 0),
  confirm_close: process.env.AJ_CONFIRM === '1',
  level_swing_window_h1: 60,
  level_max_distance_atr: 3,
  stop_buffer_atr: 0.25,
  target_r: 2,
  // Lengan D: stop 3 ATR dan target 6 ATR (varian yang lolos holdout 2024 pada
  // backtest urutan mata uang). Entry dan seleksi sama dengan lengan C.
  arm_d_stop_atr: Number(process.env.AJ_D_STOP ?? 3),
  arm_d_target_atr: Number(process.env.AJ_D_TARGET ?? 6),
  // Batas body adalah aturan framework. Override env hanya untuk uji
  // sensitivitas yang dilaporkan terpisah, bukan perubahan kebijakan.
  body_min_atr: Number(process.env.AJ_BODY_MIN ?? 0.5),
  body_max_atr: Number(process.env.AJ_BODY_MAX ?? 1),
  horizon_days: 7.5,
  min_rr: 2,
  max_pairs_per_currency: 2,
  spread_multiplier: 1,
  stop_basis: 'trigger_wick_plus_0.25ATR6_target_structural_at_least_2R',
});

// ── util ─────────────────────────────────────────────────────────────────────
const MS_H = 3600000;
const HOUR_SECONDS = 3600;
const KNOWN_VINTAGE_KINDS = new Set(['observed', 'historical_snapshot']);
const num = value => (value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);

// Latensi nyata antara jadwal rilis kalender dan saat angka benar-benar masuk
// sistem. Dipakai mode `release_latency` supaya cutoff tidak memakai rilis yang
// pada kenyataannya belum terkirim. Nol bila arsip tidak tersedia.
function loadLatencyMs(file = LEDGER_FILE) {
  if (!fs.existsSync(file)) return { samples: 0, median_ms: 0 };
  let payload;
  try { payload = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { samples: 0, median_ms: 0 }; }
  const records = payload.records || payload;
  const raw = records['calendar_actual_latency_log:v1'];
  if (raw == null) return { samples: 0, median_ms: 0 };
  const value = typeof raw === 'object' && raw.type ? raw.value : raw;
  let log = value;
  if (typeof log === 'string') { try { log = JSON.parse(log); } catch { log = null; } }
  if (!Array.isArray(log)) return { samples: 0, median_ms: 0 };
  const latencies = log
    .map(entry => {
      if (typeof entry === 'string') { try { return JSON.parse(entry); } catch { return null; } }
      return entry;
    })
    .map(entry => Number(entry?.latency_ms))
    .filter(value => Number.isFinite(value) && value >= 0)
    .sort((a, b) => a - b);
  if (!latencies.length) return { samples: 0, median_ms: 0 };
  return { samples: latencies.length, median_ms: latencies[Math.floor((latencies.length - 1) / 2)] };
}

// Bootstrap deterministik untuk rata-rata R bersih per posisi tertutup.
function bootstrapMeanCI(values, iterations = 2000, seed = 0x5eed) {
  const list = values.filter(Number.isFinite);
  if (list.length < 2) return null;
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const means = [];
  for (let i = 0; i < iterations; i += 1) {
    let total = 0;
    for (let j = 0; j < list.length; j += 1) total += list[Math.floor(next() * list.length)];
    means.push(total / list.length);
  }
  means.sort((a, b) => a - b);
  return {
    n: list.length,
    mean: list.reduce((s, n) => s + n, 0) / list.length,
    ci95: [means[Math.floor(0.025 * (means.length - 1))], means[Math.floor(0.975 * (means.length - 1))]],
  };
}

function readH1(pair) {
  const fromMs = Date.parse(`${CONFIG.load_from}T00:00:00Z`);
  const cacheFile = path.join(CANDLE_CACHE_DIR, `${pair}.json.gz`);
  let bars = null;
  if (process.env.AJ_CANDLE_CACHE !== 'off' && fs.existsSync(cacheFile)) {
    try { bars = JSON.parse(zlib.gunzipSync(fs.readFileSync(cacheFile)).toString('utf8')); } catch { bars = null; }
  }
  if (!Array.isArray(bars)) {
    const files = fs.readdirSync(H1_DIR).filter(name => name.startsWith(`${pair}-`) && name.endsWith('.csv.gz'));
    const byT = new Map();
    for (const name of files) {
      const text = zlib.gunzipSync(fs.readFileSync(path.join(H1_DIR, name))).toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (!line) continue;
        const [iso, o, h, l, c] = line.split(',');
        const t = Math.floor(Date.parse(iso) / 1000);
        if (!Number.isFinite(t)) continue;
        if (t * 1000 < Date.parse('2013-01-01T00:00:00Z')) continue;
        const candle = { t, o: Number(o), h: Number(h), l: Number(l), c: Number(c) };
        if (![candle.o, candle.h, candle.l, candle.c].every(Number.isFinite)) continue;
        byT.set(t, candle);
      }
    }
    bars = [...byT.values()].sort((a, b) => a.t - b.t);
    fs.mkdirSync(CANDLE_CACHE_DIR, { recursive: true });
    fs.writeFileSync(cacheFile, zlib.gzipSync(JSON.stringify(bars)));
  }
  return fromMs <= Date.parse('2013-01-01T00:00:00Z') ? bars : bars.filter(bar => bar.t * 1000 >= fromMs);
}

function lastIndexAtOrBefore(candles, nowMs, seconds) {
  let low = 0, high = candles.length - 1, found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((candles[mid].t + seconds) * 1000 <= nowMs) { found = mid; low = mid + 1; } else high = mid - 1;
  }
  return found;
}

function closedBefore(candles, nowMs) {
  const i = lastIndexAtOrBefore(candles, nowMs, 3600);
  return i < 0 ? [] : candles.slice(0, i + 1);
}

function sixHourBuckets(h1) {
  const out = [];
  const groups = new Map();
  for (const c of h1) {
    const bucket = Math.floor(c.t / 21600) * 21600;
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(c);
  }
  for (const [t, group] of groups) {
    if (group.length !== 6) continue;
    let ok = true;
    for (let i = 0; i < 6; i += 1) if (group[i].t !== t + i * 3600) ok = false;
    if (!ok) continue;
    out.push({
      t,
      o: group[0].o,
      h: Math.max(...group.map(c => c.h)),
      l: Math.min(...group.map(c => c.l)),
      c: group[5].c,
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

function atrAsOf(h6, endSec) {
  let low = 0, high = h6.length - 1, idx = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (h6[mid].t + 21600 <= endSec) { idx = mid; low = mid + 1; } else high = mid - 1;
  }
  if (idx < 14) return null;
  // 300 bucket terakhir cukup: ATR Wilder meluruh ~(13/14)^n, selisih di bawah
  // presisi float. Menyaring seluruh riwayat membuat replay kuadratik.
  const rows = h6.slice(Math.max(0, idx + 1 - 300), idx + 1);
  if (rows.length < 15) return null;
  const value = atr(rows, 14);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function isWeekday(ms) {
  const day = new Date(ms).getUTCDay();
  return day !== 0 && day !== 6;
}

function cutoffTimes(allH1, fromIso, toIso) {
  const zones = ['Europe/London', 'America/New_York'].map(zone => ({
    zone, formatter: new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }),
  }));
  const start = Date.parse(`${fromIso}T00:00:00Z`);
  const end = Date.parse(`${toIso}T00:00:00Z`);
  const times = [];
  for (let ms = start; ms <= end; ms += MS_H) {
    if (!isWeekday(ms)) continue;
    for (const { zone, formatter } of zones) {
      if (Number(formatter.format(ms)) !== 8) continue;
      // Cutoff 08:00 lokal; zane dipakai untuk jejak, bukan aturan fill.
      times.push({ t: ms, zone });
    }
  }
  const unique = [...new Map(times.map(x => [x.t, x])).values()].sort((a, b) => a.t - b.t);
  // Butuh minimal 1 candle H1 tertutup sebelum cutoff dan ATR 6H (90 bar).
  return unique.filter(x => lastIndexAtOrBefore(allH1, x.t, 3600) >= 100);
}

// ── makro ────────────────────────────────────────────────────────────────────
function loadMacro() {
  const rows = JSON.parse(fs.readFileSync(MACRO_FILE, 'utf8'));
  const byCurrency = new Map();
  for (const row of rows) {
    if (!row || !row.currency || !row.series) continue;
    if (!Number.isFinite(Number(row.time_ms))) continue;
    if (row.actual == null) continue;
    const list = byCurrency.get(row.currency) || [];
    list.push({
      currency: row.currency,
      series: row.series,
      pillar: row.pillar,
      inverse: Boolean(row.inverse),
      time_ms: Number(row.time_ms),
      observed_at: Date.parse(row.observed_at),
      vintage_kind: row.vintage_kind,
      actual: Number(row.actual),
      forecast: num(row.forecast),
      previous: num(row.previous),
    });
    byCurrency.set(row.currency, list);
  }
  for (const list of byCurrency.values()) list.sort((a, b) => a.time_ms - b.time_ms || a.series.localeCompare(b.series));
  return byCurrency;
}

function zscore(history, value) {
  if (history.length < CONFIG.macro_min_history || !Number.isFinite(value)) return null;
  const mean = history.reduce((s, n) => s + n, 0) / history.length;
  const variance = history.reduce((s, n) => s + (n - mean) ** 2, 0) / history.length;
  const sd = Math.sqrt(variance);
  if (!(sd > 1e-9)) return null;
  return Math.max(-CONFIG.macro_z_clip, Math.min(CONFIG.macro_z_clip, (value - mean) / sd));
}

function macroAvailableAt(row, nowMs, vintage, latencyMs) {
  if (vintage === 'observed') {
    return KNOWN_VINTAGE_KINDS.has(row.vintage_kind) && Number.isFinite(row.observed_at) && row.observed_at <= nowMs;
  }
  if (vintage === 'release_latency') return row.time_ms + latencyMs <= nowMs;
  return row.time_ms <= nowMs;
}

function macroScoreAt(byCurrency, nowMs, vintage = CONFIG.macro_vintage, latencyMs = 0) {
  const scores = {};
  const detail = {};
  for (const [currency, list] of byCurrency) {
    const known = list.filter(row => macroAvailableAt(row, nowMs, vintage, latencyMs));
    const latest = new Map();
    for (const r of known) latest.set(r.series, r);
    const byPillar = { growth: [], inflation: [] };
    let usable = 0, stale = 0, fewHistory = 0;
    for (const [series, row] of latest) {
      if (nowMs - row.time_ms > CONFIG.macro_fresh_days * 86400000) { stale += 1; continue; }
      const past = known.filter(r => r.series === series && r.time_ms < row.time_ms);
      if (past.length < CONFIG.macro_min_history) { fewHistory += 1; continue; }
      const sParts = [];
      if (row.forecast != null) {
        const z = zscore(past.filter(r => r.forecast != null).map(r => r.actual - r.forecast).filter(Number.isFinite), row.actual - row.forecast);
        if (z != null) sParts.push(z);
      }
      if (!CONFIG.macro_skip_previous && row.previous != null) {
        const z = zscore(past.filter(r => r.previous != null).map(r => r.actual - r.previous).filter(Number.isFinite), row.actual - row.previous);
        if (z != null) sParts.push(z);
      }
      if (!sParts.length) continue;
      let value = sParts.reduce((s, n) => s + n, 0) / sParts.length;
      if (row.inverse) value = -value;
      const pillar = row.pillar === 'inflation' ? 'inflation' : 'growth';
      byPillar[pillar].push(value);
      usable += 1;
    }
    const mean = arr => (arr.length ? arr.reduce((s, n) => s + n, 0) / arr.length : null);
    const g = mean(byPillar.growth), i = mean(byPillar.inflation);
    let score = null;
    if (g != null && i != null) score = CONFIG.macro_pillar_weights.growth * g + CONFIG.macro_pillar_weights.inflation * i;
    else if (g != null || i != null) score = g ?? i;
    scores[currency] = score;
    detail[currency] = { usable, stale, few_history: fewHistory, series_seen: latest.size, growth: g, inflation: i };
  }
  return { scores, detail };
}

// ── level dan pemicu ─────────────────────────────────────────────────────────
function swingLevels(h1, windowBars) {
  const rows = h1.slice(-windowBars);
  const highs = [], lows = [];
  for (let i = 2; i < rows.length - 2; i += 1) {
    const w = rows.slice(i - 2, i + 3);
    if (w.every((b, j) => j === 2 || rows[i].h > b.h)) highs.push({ t: rows[i].t, price: rows[i].h });
    if (w.every((b, j) => j === 2 || rows[i].l < b.l)) lows.push({ t: rows[i].t, price: rows[i].l });
  }
  return { highs, lows };
}

// Level pembanding: support/resistance struktural H1 (fractal 2/2). Stop di
// belakang level, target di level struktural berlawanan. Ini menggantikan level
// pilihan AI produksi dengan aturan deterministik yang sama untuk kedua lengan.
function pickLevel(h1, bias, nowClose, a) {
  const { highs, lows } = swingLevels(h1, CONFIG.level_swing_window_h1);
  const supports = lows.filter(l => l.price < nowClose);
  const resistances = highs.filter(hh => hh.price > nowClose);
  if (!supports.length || !resistances.length) return { error: bias === 'bullish' ? (supports.length ? 'no_target_above' : 'no_support_below') : (resistances.length ? 'no_target_below' : 'no_resistance_above') };
  const level = bias === 'bullish' ? supports[supports.length - 1] : resistances[resistances.length - 1];
  // Target = struktur terjauh searah di window (measured move), bukan resistance
  // terdekat; plan AATAS tersimpan memang menaruh rr median 2,75.
  const target = bias === 'bullish'
    ? resistances.reduce((m, r) => (r.price > m.price ? r : m), resistances[0])
    : supports.reduce((m, s) => (s.price < m.price ? s : m), supports[0]);
  if (Math.abs(nowClose - level.price) > CONFIG.level_max_distance_atr * a) return { error: 'level_too_far' };
  const zone = { low: level.price - 0.1 * a, high: level.price + 0.1 * a };
  // Target struktural berlawanan dipakai apa adanya; stop ditentukan dari wick
  // pemicu saat trigger (lihat scanTrigger). Gate ruang 2R diperiksa di fill.
  return { level: level.price, level_t: level.t, target_t: target.t, zone, structural_target: target.price, planned_entry: level.price };
}

function buildPlan({ pair, cutoff, bias, candles, h6, h4, d1, selection }) {
  const nowMs = cutoff.t;
  const iH1 = lastIndexAtOrBefore(candles, nowMs, 3600);
  const h1Closed = iH1 < 0 ? [] : candles.slice(Math.max(0, iH1 + 1 - 200), iH1 + 1);
  const plan = {
    pair, cutoff_t: Math.floor(cutoff.t / 1000), session: cutoff.zone, bias, macro_score_diff: selection.diff,
    macro_selected: selection.selected, reasons: [], environment: null, atr6_at_cutoff: null,
  };
  if (!bias) {
    plan.environment = selection.diff == null ? 'unknown' : 'neutral';
    plan.reasons.push(selection.diff == null ? 'macro_evidence_unavailable' : 'macro_direction_neutral');
    return plan;
  }
  if (!h1Closed.length) { plan.reasons.push('no_candles'); return plan; }
  if (nowMs - (h1Closed.at(-1).t + 3600) * 1000 > 3 * MS_H) { plan.reasons.push('h1_stale'); return plan; }
  const a = atrAsOf(h6, h1Closed.at(-1).t + 3600);
  if (!a) { plan.reasons.push('atr6h_missing'); plan.environment = 'unknown'; return plan; }
  plan.atr6_at_cutoff = a;

  const i4 = lastIndexAtOrBefore(h4, nowMs, 14400);
  const i1 = lastIndexAtOrBefore(d1, nowMs, 86400);
  // Jendela terbatas: semua pemakai hanya membaca ekor (EMA maks 600 bar,
  // struktur 300, level 60). Menyalin seluruh prefiks membuat replay kuadratik.
  const h4Closed = i4 < 0 ? [] : h4.slice(Math.max(0, i4 + 1 - 400), i4 + 1);
  const d1Closed = i1 < 0 ? [] : d1.slice(Math.max(0, i1 + 1 - 600), i1 + 1);
  plan.coverage = { h1: iH1 + 1, h4: i4 + 1, d1: i1 + 1 };
  if (i4 + 1 < 100 || i1 + 1 < 200) { plan.reasons.push('warmup_missing'); plan.environment = 'unknown'; return plan; }
  if (nowMs - (h4Closed.at(-1).t + 14400) * 1000 > 24 * MS_H) { plan.reasons.push('h4_stale'); plan.environment = 'unknown'; return plan; }
  if (nowMs - (d1Closed.at(-1).t + 86400) * 1000 > 4 * 86400000) { plan.reasons.push('d1_stale'); plan.environment = 'unknown'; return plan; }

  // Struktur hanya membaca dua swing terakhir; 300 bar H4 (~7 minggu) cukup
  // dan menjaga biaya per rencana konstan.
  const swingStructure = structure(h4Closed.slice(-300), bias);
  if (swingStructure === 'opposing') {
    plan.environment = 'opposing';
    plan.reasons.push('h4_swings_and_bos_oppose_bias');
    return plan;
  }
  // EMA cukup memakai warm-up terbatas (>= 3x periode), bukan seluruh riwayat,
  // supaya biaya replay tetap linear saat candle diperpanjang.
  const h4Closes = h4Closed.slice(-400).map(c => c.c);
  const d1Closes = d1Closed.slice(-600).map(c => c.c);
  const fast = ema(h4Closes, 21);
  const slow = ema(h4Closes, 100);
  const daily = ema(d1Closes, 200);
  const direction = d1Closed.at(-1).c > daily && fast > slow ? 'bullish'
    : d1Closed.at(-1).c < daily && fast < slow ? 'bearish' : null;
  plan.ema_gap_atr = fast != null && slow != null ? Math.abs(fast - slow) / a : null;
  if (!direction || !(Math.abs(fast - slow) > a)) {
    plan.environment = direction ? 'trend_gap_below_1atr' : 'transition';
    plan.reasons.push(direction ? 'ema_gap_not_above_1atr' : 'daily_h4_direction_unclear');
    return plan;
  }
  plan.environment = direction === bias ? 'trend' : 'opposing';
  if (direction !== bias) plan.reasons.push('environment_opposes_bias');

  const level = pickLevel(h1Closed, bias, h1Closed.at(-1).c, a);
  if (level.error) { plan.reasons.push(level.error); return plan; }
  Object.assign(plan, {
    zone: level.zone, planned_entry: level.planned_entry, structural_target: level.structural_target,
    level_t: level.level_t, target_t: level.target_t,
  });
  return plan;
}

const TRIGGER_STATS = { touched: 0, session: 0, rejected: 0, body: 0, next: 0, wick: 0, rr: 0, fired: 0, body_ratios: [] };
const sessionByHour = new Map();

function replaySessionAllowed(time) {
  if (!sessionByHour.has(time)) sessionByHour.set(time, sessionAllowed(time));
  return sessionByHour.get(time);
}

function hasReleaseNear(times, centreMs, windowMs) {
  let low = 0, high = times.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (Math.abs(times[mid] - centreMs) <= windowMs) return true;
    if (times[mid] < centreMs) low = mid + 1; else high = mid - 1;
  }
  return false;
}

function scanTrigger(plan, candles, h6, exitMode, stats = null) {
  const sign = plan.bias === 'bullish' ? 1 : -1;
  const start = plan.cutoff_t;
  const horizon = plan.cutoff_t + CONFIG.horizon_days * 86400;
  const fromIdx = lastIndexAtOrBefore(candles, start * 1000, 3600) + 1;
  const toIdx = lastIndexAtOrBefore(candles, horizon * 1000, 3600);
  if (toIdx < fromIdx) return { status: 'no_candles', reason: 'missing_coverage' };
  if (candles[fromIdx].t - start >= HOUR_SECONDS) return { status: 'aborted', reason: 'initial_gap_candle_coverage' };
  let previous = null;
  for (let index = fromIdx; index <= toIdx; index += 1) {
    const bar = candles[index];
    const barEnd = bar.t + 3600;
    const gap = previous ? bar.t - previous.t : 0;
    if (gap > HOUR_SECONDS && gap < 48 * HOUR_SECONDS) return { status: 'aborted', reason: 'intraday_candle_gap' };
    previous = bar;
    const touch = bar.l <= plan.zone.high && bar.h >= plan.zone.low;
    if (!touch) continue;
    if (stats) stats.touched += 1;
    if (!replaySessionAllowed(bar.t) || !replaySessionAllowed(barEnd)) continue;
    if (stats) stats.session += 1;
    if (CONFIG.event_blackout_hours > 0 && Array.isArray(plan.release_times) && plan.release_times.length) {
      if (hasReleaseNear(plan.release_times, bar.t * 1000, CONFIG.event_blackout_hours * 3600e3)) {
        if (stats) stats.event_blocked = (stats.event_blocked || 0) + 1;
        continue;
      }
    }
    const a = atrAsOf(h6, barEnd);
    if (!a) return { status: 'aborted', reason: 'atr6h_missing_at_trigger' };
    const body = Math.abs(bar.c - bar.o);
    const rejected = sign === 1
      ? bar.o > plan.zone.high && bar.c > plan.zone.high && bar.c > bar.o
      : bar.o < plan.zone.low && bar.c < plan.zone.low && bar.c < bar.o;
    if (!rejected) continue;
    if (stats) {
      stats.rejected += 1;
      stats.body_ratios.push(Math.round((body / a) * 100) / 100);
    }
    if (body < CONFIG.body_min_atr * a - 1e-12 || body > CONFIG.body_max_atr * a + 1e-12) continue;
    if (stats) stats.body += 1;
    let fillBar = candles[index + 1];
    if (fillBar?.t !== barEnd) continue;
    if (CONFIG.confirm_close) {
      const confirm = candles[index + 2];
      if (confirm?.t !== barEnd + HOUR_SECONDS) continue;
      const beyond = sign === 1
        ? confirm.c > plan.zone.high && confirm.c > bar.c
        : confirm.c < plan.zone.low && confirm.c < bar.c;
      if (!beyond) continue;
      fillBar = candles[index + 3];
      if (fillBar?.t !== barEnd + 2 * HOUR_SECONDS) continue;
    }
    if (stats) stats.next += 1;
    const fill = fillBar.o;
    const wick = sign === 1 ? bar.l : bar.h;
    const stopAtr = exitMode === 'atr_wide' ? CONFIG.arm_d_stop_atr : 1;
    const targetAtr = exitMode === 'atr_wide' ? CONFIG.arm_d_target_atr : CONFIG.target_r;
    const sl = exitMode === 'structural' ? wick - sign * CONFIG.stop_buffer_atr * a : fill - sign * stopAtr * a;
    const tp = exitMode === 'structural' ? plan.structural_target : fill + sign * targetAtr * a;
    const risk = sign * (fill - sl);
    const reward = sign * (tp - fill);
    if (!(risk > 0) || !(sign * (wick - sl) > 0)) continue;
    if (stats) stats.wick += 1;
    if (exitMode === 'atr' && sign * (plan.structural_target - tp) < -1e-12) continue;
    if (!(reward > 0) || reward / risk < CONFIG.min_rr - 1e-9) continue;
    if (stats) {
      stats.rr += 1;
      stats.fired += 1;
    }
    return {
      status: 'trigger', bar_t: bar.t, filled_t: fillBar.t, fill, atr6: a,
      trigger_low: bar.l, trigger_high: bar.h,
      sl, tp, rr: reward / risk,
    };
  }
  return { status: 'no_trigger', reason: 'no_qualified_trigger_in_horizon' };
}

function simulateOutcome(bias, fill, sl, tp, candles, filledT) {
  const sign = bias === 'bullish' ? 1 : -1;
  const risk = Math.abs(fill - sl);
  for (const bar of candles) {
    if (bar.t < filledT) continue;
    const hitSl = sign === 1 ? bar.l <= sl : bar.h >= sl;
    const hitTp = sign === 1 ? bar.h >= tp : bar.l <= tp;
    if (hitSl && hitTp) return { status: 'ambiguous', closed_t: bar.t, risk };
    if (hitSl) return { status: 'sl', closed_t: bar.t, risk, gross_r: -1 };
    if (hitTp) return { status: 'tp', closed_t: bar.t, risk, gross_r: Math.abs(tp - fill) / risk };
  }
  return { status: 'open', closed_t: null, risk };
}

// ── portofolio ───────────────────────────────────────────────────────────────
function allocate(triggers) {
  const sorted = [...triggers].sort((a, b) => a.filled_t - b.filled_t || a.pair.localeCompare(b.pair));
  const open = [];
  const kept = [];
  for (const t of sorted) {
    const legs = [t.pair.slice(0, 3), t.pair.slice(3, 6)];
    const now = t.filled_t;
    for (let i = open.length - 1; i >= 0; i -= 1) {
      const pos = open[i];
      // closed_t identifies the bar, whose intrabar outcome is known at close.
      if (pos.closed_t != null && pos.closed_t + HOUR_SECONDS <= now) open.splice(i, 1);
    }
    const blocked = legs.some(leg => open.filter(p => p.legs.includes(leg)).length >= CONFIG.max_pairs_per_currency);
    if (blocked) { t.blocked_by_exposure = true; continue; }
    open.push({ legs, closed_t: t.closed_t });
    kept.push(t);
  }
  return kept;
}

// ── agregasi ─────────────────────────────────────────────────────────────────
function summarize(arm) {
  const triggered = arm.plans.filter(p => p.trigger?.status === 'trigger');
  const kept = arm.trades;
  const closed = kept.filter(t => t.status === 'tp' || t.status === 'sl');
  const withCost = closed.map(t => ({ ...t, net_r: t.gross_r - t.cost_r, net_r_double: t.gross_r - 2 * t.cost_r }));
  const sum = list => list.reduce((s, t) => s + t.net_r, 0);
  const wins = withCost.filter(t => t.net_r > 0), losses = withCost.filter(t => t.net_r <= 0);
  const grossWin = wins.reduce((s, t) => s + t.net_r, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.net_r, 0));
  let running = 0, peak = 0, dd = 0;
  for (const t of [...withCost].sort((a, b) => a.closed_t - b.closed_t)) {
    running += t.net_r; peak = Math.max(peak, running); dd = Math.min(dd, running - peak);
  }
  const best = withCost.reduce((m, t) => Math.max(m, t.net_r), 0);
  const reasons = {};
  for (const p of arm.plans) for (const r of p.reasons) reasons[r] = (reasons[r] || 0) + 1;
  return {
    decisions: arm.plans.length,
    eligible: arm.plans.filter(p => p.environment === 'trend' && (!arm.requiresMacroSelection || p.macro_selected)).length,
    environment: arm.plans.reduce((acc, p) => { acc[p.environment || 'none'] = (acc[p.environment || 'none'] || 0) + 1; return acc; }, {}),
    reason_tally: reasons,
    triggers: triggered.length,
    filled: kept.length,
    blocked_by_exposure: triggered.filter(p => p.trigger.blocked_by_exposure).length,
    no_trigger: arm.plans.filter(p => p.trigger?.status === 'no_trigger').length,
    aborted: arm.plans.filter(p => p.trigger?.status === 'aborted').length,
    closed: closed.length,
    tp: closed.filter(t => t.status === 'tp').length,
    sl: closed.filter(t => t.status === 'sl').length,
    ambiguous: kept.filter(t => t.status === 'ambiguous').length,
    still_open: kept.filter(t => t.status === 'open').length,
    win_rate: closed.length ? closed.filter(t => t.status === 'tp').length / closed.length : null,
    mean_net_r_per_closed: withCost.length ? sum(withCost) / withCost.length : null,
    mean_net_r_per_eligible: arm.plans.filter(p => p.environment === 'trend' && (!arm.requiresMacroSelection || p.macro_selected)).length
      ? sum(withCost) / arm.plans.filter(p => p.environment === 'trend' && (!arm.requiresMacroSelection || p.macro_selected)).length : null,
    total_net_r: withCost.length ? sum(withCost) : null,
    total_net_r_double_cost: withCost.length ? withCost.reduce((s, t) => s + t.net_r_double, 0) : null,
    profit_factor: grossLoss > 0 ? grossWin / grossLoss : null,
    max_drawdown_r_closed_order: withCost.length ? dd : null,
    top_winner_share_of_gross_win: grossWin > 0 ? best / grossWin : null,
    mean_cost_r: withCost.length ? withCost.reduce((s, t) => s + t.cost_r, 0) / withCost.length : null,
    net_r_ci95: bootstrapMeanCI(withCost.map(t => t.net_r)),
  };
}

// ── main ─────────────────────────────────────────────────────────────────────
function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const started = Date.now();
  const macroByCurrency = loadMacro();
  const releaseByCurrency = new Map([...macroByCurrency].map(([currency, list]) => [currency, list.map(row => row.time_ms).sort((a, b) => a - b)]));
  const releaseByPair = new Map(PAIRS.map(pair => [pair, (releaseByCurrency.get(pair.slice(0, 3)) || []).concat(releaseByCurrency.get(pair.slice(3, 6)) || []).sort((a, b) => a - b)]));
  const latency = loadLatencyMs();
  const macroVintage = CONFIG.macro_vintage;
  const latencyMs = macroVintage === 'release_latency' ? latency.median_ms : 0;
  const resolutionLog = [];
  const data = new Map();
  const coverage = [];
  for (const pair of PAIRS) {
    const h1 = readH1(pair);
    const h4 = resampleCandles(h1, 4);
    const d1 = resampleCandles(h1, 24);
    const h6 = sixHourBuckets(h1);
    data.set(pair, { h1, h4, d1, h6 });
    const gaps = h1.slice(1).filter((c, i) => c.t - h1[i].t > 2 * 3600 && c.t - h1[i].t < 48 * 3600).length;
    coverage.push({
      pair, h1: h1.length, h4: h4.length, d1: d1.length, h6: h6.length,
      from: new Date(h1[0].t * 1000).toISOString().slice(0, 10),
      to: new Date(h1.at(-1).t * 1000).toISOString().slice(0, 10),
      intraday_gaps_over_2h: gaps,
      macro_legs: [pair.slice(0, 3), pair.slice(3, 6)].map(c => (macroByCurrency.get(c) || []).length),
    });
  }
  const anyH1 = [...data.values()][0].h1;
  const dataEnd = new Date(Math.min(...[...data.values()].map(v => v.h1.at(-1).t)) * 1000).toISOString().slice(0, 10);
  const cutoffs = cutoffTimes(anyH1, CONFIG.period_start, dataEnd);

  const plans = [];
  const selectionLog = [];
  for (const cutoff of cutoffs) {
    const { scores, detail } = macroScoreAt(macroByCurrency, cutoff.t, macroVintage, latencyMs);
    selectionLog.push({ t: cutoff.t, iso: new Date(cutoff.t).toISOString(), zone: cutoff.zone, scores });
    // Audit sumber: rilis apa adanya vs rilis setelah latensi terukur.
    resolutionLog.push({
      t: cutoff.t,
      release: macroScoreAt(macroByCurrency, cutoff.t, 'historical_proxy', 0).scores,
      delayed: macroScoreAt(macroByCurrency, cutoff.t, 'release_latency', latency.median_ms).scores,
    });
    for (const pair of PAIRS) {
      const base = pair.slice(0, 3), quote = pair.slice(3, 6);
      const sBase = scores[base], sQuote = scores[quote];
      let diff = null, bias = null, selected = false;
      if (sBase != null && sQuote != null) {
        diff = sBase - sQuote;
        if (diff !== 0) {
          bias = diff > 0 ? 'bullish' : 'bearish';
          selected = Math.abs(diff) >= CONFIG.macro_diff_threshold;
        }
      }
      const { h1, h4, d1, h6 } = data.get(pair);
      const plan = buildPlan({ pair, cutoff, bias, candles: h1, h4, d1, h6, selection: { diff, selected } });
      plan.release_times = releaseByPair.get(pair);
      plan.macro_detail = { base, quote, score_base: sBase, score_quote: sQuote, coverage: { base: detail[base], quote: detail[quote] } };
      if (plan.environment === 'trend' && plan.zone) {
        plan.triggers = { structural: scanTrigger(plan, h1, h6, 'structural', TRIGGER_STATS) };
        if (selected) {
          plan.triggers.atr = scanTrigger(plan, h1, h6, 'atr');
          plan.triggers.atr_wide = scanTrigger(plan, h1, h6, 'atr_wide');
        }
      }
      plans.push(plan);
    }
  }

  const buildArm = ({ id, requiresMacroSelection, exitMode }) => {
    const armPlans = plans.map(plan => ({ ...plan, trigger: plan.triggers?.[exitMode] }));
    const eligiblePool = armPlans.filter(p => p.environment === 'trend')
      .filter(p => !requiresMacroSelection || p.macro_selected)
      .filter(p => p.trigger && p.trigger.status === 'trigger')
      .sort((a, b) => a.cutoff_t - b.cutoff_t);
    // Satu pemicu = satu kesempatan. Dua cutoff yang memicu bar H1 yang sama
    // bukan dua trade; pakai cutoff paling awal.
    const seenTrigger = new Set();
    const pool = eligiblePool.filter(plan => {
      const key = `${plan.pair}|${plan.trigger.bar_t}|${plan.bias}`;
      if (seenTrigger.has(key)) return false;
      seenTrigger.add(key);
      return true;
    });
    const trades = [];
    for (const plan of pool) {
      const t = plan.trigger;
      const { sl, tp } = t;
      const outcome = simulateOutcome(plan.bias, t.fill, sl, tp, data.get(plan.pair).h1, t.filled_t);
      const spread = SPREAD[plan.pair];
      const cost_r = spread == null || !(outcome.risk > 0) ? null : spread / outcome.risk;
      trades.push({
        pair: plan.pair, bias: plan.bias, cutoff_t: plan.cutoff_t, filled_t: t.filled_t, closed_t: outcome.closed_t,
        fill: t.fill, sl, tp, rr: Math.abs(tp - t.fill) / Math.abs(t.fill - sl), stop_mode: exitMode,
        status: outcome.status, gross_r: outcome.gross_r ?? null, risk: outcome.risk, cost_r,
        atr6_at_trigger: t.atr6,
      });
    }
    const kept = allocate(trades.map(t => ({ ...t })));
    const keptIds = new Set(kept.map(t => `${t.pair}|${t.filled_t}|${t.cutoff_t}`));
    const blocked = trades.filter(t => !keptIds.has(`${t.pair}|${t.filled_t}|${t.cutoff_t}`));
    const arm = {
      id, requiresMacroSelection,
      plans: armPlans,
      trades: kept,
      blocked_by_exposure: blocked.length,
    };
    const summary = summarize(arm);
    summary.deduped_opportunities = eligiblePool.length - pool.length;
    summary.trigger_reasons = armPlans.reduce((acc, p) => {
      if (!p.trigger) return acc;
      const key = p.trigger.status === 'trigger' ? 'trigger' : (p.trigger.reason || p.trigger.status);
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});
    summary.blocked_by_exposure = blocked.length;
    summary.trades = kept.length + blocked.length;
    return { summary, trades: [...kept.map(t => ({ ...t, allocated: true })), ...blocked.map(t => ({ ...t, allocated: false }))] };
  };

  const armA = buildArm({ id: CONFIG.strategy_a, requiresMacroSelection: false, exitMode: 'structural' });
  const armB = buildArm({ id: 'B_entry_trade_selection', requiresMacroSelection: true, exitMode: 'structural' });
  const armC = buildArm({ id: 'C_entry_trade_1atr_2atr', requiresMacroSelection: true, exitMode: 'atr' });
  const armD = buildArm({ id: 'D_entry_trade_3atr_6atr', requiresMacroSelection: true, exitMode: 'atr_wide' });

  const overlap = {
    a_plus_b_minus: armA.summary.eligible - armB.summary.eligible,
    same_decisions: true,
  };
  const biasKey = (scores, pair) => {
    const base = scores[pair.slice(0, 3)], quote = scores[pair.slice(3, 6)];
    if (base == null || quote == null || base - quote === 0) return null;
    const diff = base - quote;
    return `${diff > 0 ? 'bullish' : 'bearish'}|${Math.abs(diff) >= CONFIG.macro_diff_threshold ? 'selected' : 'neutral'}`;
  };
  const macroResolution = {
    active_vintage: macroVintage,
    latency_ms: latency.median_ms,
    latency_minutes: Math.round(latency.median_ms / 6000) / 10,
    latency_samples: latency.samples,
    cutoffs_compared: resolutionLog.length,
    cutoffs_with_bias_or_selection_flip: resolutionLog.filter(row => PAIRS.some(pair => biasKey(row.release, pair) !== biasKey(row.delayed, pair))).length,
  };
  const report = {
    generated_at: new Date().toISOString(),
    runtime_seconds: Math.round((Date.now() - started) / 100) / 10,
    config: CONFIG,
    config_hash: stableHash(CONFIG, 16),
    limitations: [
      'Arms use a proxy for stored AATAS decisions and levels.',
      'High-impact calendar and bank policy inputs are absent.',
      'Historical proxy mode does not prove macro vintages available at decision time.',
      'Spreads are estimates. Unknown outcomes are excluded from realized R.',
    ],
    data: {
      candles: {
        source: '.cache/quiet-anchor/h1 (HistData M1 bid aggregated to H1)',
        pairs: data.size,
        from: new Date(Math.max(...[...data.values()].map(v => v.h1[0].t)) * 1000).toISOString().slice(0, 10),
        to: dataEnd,
      },
      macro: { source: '.cache/macro-foundation-v2/normalized.json', rows: [...macroByCurrency.values()].reduce((s, l) => s + l.length, 0), currencies: [...macroByCurrency.keys()].sort(), pillars: ['growth', 'inflation'] },
      cutoffs: cutoffs.length,
      first_cutoff: new Date(cutoffs[0].t).toISOString(),
      last_cutoff: new Date(cutoffs.at(-1).t).toISOString(),
    },
    coverage,
    selection_summary: {
      cutoffs: selectionLog.length,
      cutoffs_with_any_pair_selected: selectionLog.filter(s => PAIRS.some(p => {
        const b = s.scores[p.slice(0, 3)], q = s.scores[p.slice(3, 6)];
        return b != null && q != null && Math.abs(b - q) >= CONFIG.macro_diff_threshold;
      })).length,
    },
    arms: { A: armA.summary, B: armB.summary, C: armC.summary, D: armD.summary },
    macro_resolution: macroResolution,
    trigger_funnel: { ...TRIGGER_STATS, body_ratios: undefined },
    body_ratio_quantiles: (() => {
      const ratios = [...TRIGGER_STATS.body_ratios].sort((a, b) => a - b);
      const q = p => (ratios.length ? ratios[Math.floor(p * (ratios.length - 1))] : null);
      return { n: ratios.length, q10: q(0.1), q25: q(0.25), median: q(0.5), q75: q(0.75), q90: q(0.9), max: ratios.at(-1) ?? null };
    })(),
    overlap,
    pair_breakdown: Object.fromEntries(PAIRS.map(pair => [pair, {
      A: armA.trades.filter(t => t.pair === pair && t.allocated && (t.status === 'tp' || t.status === 'sl')).length,
      B: armB.trades.filter(t => t.pair === pair && t.allocated && (t.status === 'tp' || t.status === 'sl')).length,
      C: armC.trades.filter(t => t.pair === pair && t.allocated && (t.status === 'tp' || t.status === 'sl')).length,
      D: armD.trades.filter(t => t.pair === pair && t.allocated && (t.status === 'tp' || t.status === 'sl')).length,
    }])),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'trades_A.json'), JSON.stringify(armA.trades, null, 1));
  fs.writeFileSync(path.join(OUT_DIR, 'trades_B.json'), JSON.stringify(armB.trades, null, 1));
  fs.writeFileSync(path.join(OUT_DIR, 'trades_C.json'), JSON.stringify(armC.trades, null, 1));
  fs.writeFileSync(path.join(OUT_DIR, 'trades_D.json'), JSON.stringify(armD.trades, null, 1));
  // release_times dipakai saat scan trigger, tidak perlu ikut tersimpan.
  fs.writeFileSync(path.join(OUT_DIR, 'plans.json.gz'), zlib.gzipSync(JSON.stringify(plans.map(({ release_times, ...rest }) => rest))));
  fs.writeFileSync(path.join(OUT_DIR, 'selection.json.gz'), zlib.gzipSync(JSON.stringify(selectionLog)));
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify({
    generated_at: report.generated_at, config_hash: report.config_hash, runtime_seconds: report.runtime_seconds,
    reproduce: 'node scripts/aatas_entry_trade_momentum_replay.cjs',
    inputs: { h1_dir: '.cache/quiet-anchor/h1', macro: '.cache/macro-foundation-v2/normalized.json' },
    notes: ['Read-only.', 'No AI calls.', 'No production writes.', 'Spread values are estimates.'],
  }, null, 2));
  const ratios = [...TRIGGER_STATS.body_ratios].sort((a, b) => a - b);
  const q = p => (ratios.length ? ratios[Math.floor(p * (ratios.length - 1))] : null);
  const bodyRatio = { n: ratios.length, q10: q(0.1), q25: q(0.25), median: q(0.5), q75: q(0.75), q90: q(0.9), max: ratios.at(-1) ?? null };
  console.log(JSON.stringify({ runtime_seconds: report.runtime_seconds, cutoffs: cutoffs.length, data_end: dataEnd, arms: report.arms, trigger_stats: { ...TRIGGER_STATS, body_ratios: undefined }, body_ratio_quantiles: bodyRatio }, null, 2));
}

if (require.main === module) main();
module.exports = { allocate, scanTrigger, macroScoreAt, macroAvailableAt, loadLatencyMs, bootstrapMeanCI, hasReleaseNear };
