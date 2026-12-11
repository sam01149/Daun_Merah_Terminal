#!/usr/bin/env node
'use strict';
/*
 * Uji lokal: skor kekuatan/kelemahan 8 mata uang -> urutan 28 pair -> arah pair.
 *
 * Pertanyaan: bila arah ditentukan TANPA melihat pair (hanya skor mata uang),
 * apakah arah AATAS setuju, dan apakah urutan terkuat-vs-terlemah memilih pair
 * yang sama dengan AATAS?
 *
 * Baca-saja. Tidak memanggil AI, tidak menulis Redis, tidak menyentuh produksi.
 * Sumber: `.cache/macro-foundation-v2/normalized.json` (rilis makro bertanggal)
 * dan `.cache/redis-recovery/.../reconciled.json` (ledger keputusan AATAS).
 * Output: `.cache/aatas-entry-trade-momentum/currency-rank/report.json`.
 *
 * Skor memakai aturan yang sama dengan `scripts/aatas_entry_trade_momentum_replay.cjs`:
 * z-score actual-vs-forecast dan actual-vs-previous per seri, lalu rata-rata
 * pilar growth 0,6 dan inflation 0,4. Ini adaptasi lokal, bukan formula kursus.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MACRO_FILE = path.join(ROOT, '.cache', 'macro-foundation-v2', 'normalized.json');
const LEDGER_FILE = path.join(ROOT, '.cache', 'redis-recovery', '2026-12-05T07-15-50-689Z', 'reconciled.json');
const OUT_DIR = path.join(ROOT, '.cache', 'aatas-entry-trade-momentum', 'currency-rank');

const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD'];
const WEIGHTS = Object.freeze({ growth: 0.6, inflation: 0.4 });
const MIN_HISTORY = 8;
const Z_CLIP = 2;
const FRESH_DAYS = 150;
const KNOWN_VINTAGE_KINDS = new Set(['observed', 'historical_snapshot']);

const num = value => (value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);

function zscore(history, value) {
  if (history.length < MIN_HISTORY || !Number.isFinite(value)) return null;
  const mean = history.reduce((s, n) => s + n, 0) / history.length;
  const variance = history.reduce((s, n) => s + (n - mean) ** 2, 0) / history.length;
  const sd = Math.sqrt(variance);
  if (!(sd > 1e-9)) return null;
  return Math.max(-Z_CLIP, Math.min(Z_CLIP, (value - mean) / sd));
}

function loadMacro(file = MACRO_FILE) {
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  const byCurrency = new Map();
  for (const row of rows) {
    if (!row || !row.currency || !row.series) continue;
    if (!Number.isFinite(Number(row.time_ms)) || row.actual == null) continue;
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

// Arah tanpa nama pair: skor tiap mata uang dihitung dari rilisnya sendiri saja.
function scoreAt(byCurrency, nowMs, vintage = 'historical_proxy') {
  const scores = {}, detail = {};
  for (const currency of CURRENCIES) {
    const list = byCurrency.get(currency) || [];
    const known = list.filter(row => row.time_ms <= nowMs && (
      vintage === 'historical_proxy' ||
      (KNOWN_VINTAGE_KINDS.has(row.vintage_kind) && Number.isFinite(row.observed_at) && row.observed_at <= nowMs)
    ));
    const latest = new Map();
    for (const row of known) latest.set(row.series, row);
    const byPillar = { growth: [], inflation: [] };
    let usable = 0, stale = 0, fewHistory = 0;
    for (const [series, row] of latest) {
      if (nowMs - row.time_ms > FRESH_DAYS * 86400000) { stale += 1; continue; }
      const past = known.filter(r => r.series === series && r.time_ms < row.time_ms);
      if (past.length < MIN_HISTORY) { fewHistory += 1; continue; }
      const parts = [];
      if (row.forecast != null) {
        const z = zscore(past.filter(r => r.forecast != null).map(r => r.actual - r.forecast).filter(Number.isFinite), row.actual - row.forecast);
        if (z != null) parts.push(z);
      }
      if (row.previous != null) {
        const z = zscore(past.filter(r => r.previous != null).map(r => r.actual - r.previous).filter(Number.isFinite), row.actual - row.previous);
        if (z != null) parts.push(z);
      }
      if (!parts.length) continue;
      let value = parts.reduce((s, n) => s + n, 0) / parts.length;
      if (row.inverse) value = -value;
      byPillar[row.pillar === 'inflation' ? 'inflation' : 'growth'].push(value);
      usable += 1;
    }
    const mean = arr => (arr.length ? arr.reduce((s, n) => s + n, 0) / arr.length : null);
    const growth = mean(byPillar.growth), inflation = mean(byPillar.inflation);
    let score = null;
    if (growth != null && inflation != null) score = WEIGHTS.growth * growth + WEIGHTS.inflation * inflation;
    else if (growth != null || inflation != null) score = growth ?? inflation;
    scores[currency] = score;
    detail[currency] = { growth, inflation, usable, stale, few_history: fewHistory, series_seen: latest.size };
  }
  return { scores, detail };
}

// Dua kolom yang diminta: kekuatan dan kelemahan tiap mata uang, dengan angka.
function describe(currency, detail) {
  const d = detail[currency] || {};
  const label = (value, up, down) => (value == null ? null : value >= 0.25 ? up : value <= -0.25 ? down : null);
  const strengths = [];
  const weaknesses = [];
  const growth = label(d.growth, 'pertumbuhan di atas kebiasaan', 'pertumbuhan di bawah kebiasaan');
  const inflation = label(d.inflation, 'inflasi naik di atas kebiasaan', 'inflasi turun di bawah kebiasaan');
  if (growth) (d.growth > 0 ? strengths : weaknesses).push(growth);
  if (inflation) (d.inflation > 0 ? strengths : weaknesses).push(inflation);
  return {
    currency,
    growth_z: d.growth ?? null,
    inflation_z: d.inflation ?? null,
    usable_series: d.usable ?? 0,
    strengths,
    weaknesses,
    evidence_note: (d.usable ?? 0) < 4 ? 'series_usable_sedikit' : null,
  };
}

function rankCurrencies(scores, detail) {
  return CURRENCIES
    .filter(currency => scores[currency] != null)
    .map(currency => ({ ...describe(currency, detail), score: scores[currency] }))
    .sort((a, b) => b.score - a.score || a.currency.localeCompare(b.currency))
    .map((row, index) => ({ rank: index + 1, ...row }));
}

function pairOrder(ranking) {
  const score = new Map(ranking.map(row => [row.currency, row.score]));
  const out = [];
  for (let i = 0; i < ranking.length; i += 1) {
    for (let j = i + 1; j < ranking.length; j += 1) {
      // Base selalu sisi yang lebih kuat, jadi arah 28 kombinasi seragam bullish.
      const base = ranking[i].currency, quote = ranking[j].currency;
      out.push({
        pair: base + quote,
        label: `${base}/${quote}`,
        base, quote,
        diff: score.get(base) - score.get(quote),
        direction: 'bullish',
        base_rank: ranking[i].rank,
        quote_rank: ranking[j].rank,
      });
    }
  }
  return out.sort((a, b) => b.diff - a.diff || a.pair.localeCompare(b.pair))
    .map((row, index) => ({ order: index + 1, ...row }));
}

// Hanya pasangan terkuat x terlemah yang bermakna: 8 pair dari 28.
function topBottom(pairs, ranking) {
  const strong = ranking.slice(0, 2).map(row => row.currency);
  const weak = ranking.slice(-2).map(row => row.currency);
  return pairs.filter(row => strong.includes(row.base) && weak.includes(row.quote)).map(row => row.pair);
}

// Uji "hanya pair dengan selisih terbesar": tidak mengubah keputusan, hanya
// menunjukkan berapa banyak keputusan AATAS yang lolos urutan 8 teratas.
function filterStats(rows) {
  const usable = rows.filter(row => row.gap_order != null);
  const top = usable.filter(row => row.gap_order <= 8);
  const closed = usable.filter(row => ['tp', 'sl'].includes(row.aatas_status));
  const topClosed = closed.filter(row => row.gap_order <= 8);
  return {
    usable: usable.length,
    in_top8: top.length,
    top8_share: usable.length ? top.length / usable.length : null,
    top8_closed: topClosed.length,
    top8_raw_r: topClosed.reduce((s, row) => s + (row.aatas_status === 'tp' ? (row.aatas_rr ?? 0) : -1), 0),
    rest_closed: closed.length - topClosed.length,
    rest_raw_r: closed.filter(row => row.gap_order > 8).reduce((s, row) => s + (row.aatas_status === 'tp' ? (row.aatas_rr ?? 0) : -1), 0),
  };
}

function labelToPair(label) {
  const [base, quote] = String(label || '').split('/');
  if (!CURRENCIES.includes(base) || !CURRENCIES.includes(quote)) return null;
  return base + quote;
}

function pairDirection(pair, scores) {
  const [base, quote] = [pair.slice(0, 3), pair.slice(3)];
  if (scores[base] == null || scores[quote] == null) return null;
  const diff = scores[base] - scores[quote];
  return diff > 0 ? 'bullish' : diff < 0 ? 'bearish' : 'neutral';
}

function readLedger(file = LEDGER_FILE) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const record = raw.records?.['setup_log_auto:v1'];
  if (!record) return [];
  return JSON.parse(record.value);
}

function main() {
  const byCurrency = loadMacro();
  const decisions = readLedger().filter(row => labelToPair(row.label));
  const reports = [];
  for (const vintage of ['observed', 'historical_proxy']) {
    const currencySnapshots = [];
    const rows = [];
    for (const decision of decisions) {
      const { scores, detail } = scoreAt(byCurrency, decision.ts, vintage);
      const ranking = rankCurrencies(scores, detail);
      const ordering = pairOrder(ranking);
      const pair = labelToPair(decision.label);
      const expected = pairDirection(pair, scores);
      const gapOrder = ordering.find(item => item.pair === pair)?.order ?? null;
      const net = decision.net_r_estimate;
      rows.push({
        id: decision.id, ts: decision.ts, label: decision.label,
        aatas_bias: decision.bias ?? null, aatas_status: decision.status ?? null,
        aatas_net_r: net == null ? null : Number(net),
        aatas_rr: Number.isFinite(Number(decision.rr)) ? Number(decision.rr) : null,
        rank_direction: expected,
        gap_order: gapOrder,
        agree: expected == null || decision.bias == null ? null : expected === decision.bias,
      });
      currencySnapshots.push({
        ts: decision.ts, ranking: ranking.map(row => ({ rank: row.rank, currency: row.currency, score: row.score,
          growth_z: row.growth_z, inflation_z: row.inflation_z, strengths: row.strengths, weaknesses: row.weaknesses,
          usable_series: row.usable_series, evidence_note: row.evidence_note })),
        pairs: ordering.map(row => ({ order: row.order, pair: row.pair, diff: row.diff, direction: row.direction })),
      });
    }
    const scored = rows.filter(row => row.agree != null);
    const agree = scored.filter(row => row.agree).length;
    const byBias = {};
    const confusion = { rank_bullish_aatas_bullish: 0, rank_bullish_aatas_bearish: 0, rank_bearish_aatas_bullish: 0, rank_bearish_aatas_bearish: 0 };
    for (const row of scored) {
      const key = `${row.label} ${row.aatas_bias}`;
      byBias[key] = byBias[key] || { total: 0, agree: 0 };
      byBias[key].total += 1;
      if (row.agree) byBias[key].agree += 1;
      const k = `rank_${row.rank_direction}_aatas_${row.aatas_bias}`;
      if (k in confusion) confusion[k] += 1;
    }
    // Hasil mentah (bukan net) per kesesuaian arah. Hanya tp/sl yang dihitung.
    const outcome = {};
    for (const row of rows) {
      if (!['tp', 'sl'].includes(row.aatas_status) || row.agree == null) continue;
      const key = row.agree ? 'agree' : 'disagree';
      outcome[key] = outcome[key] || { closed: 0, wins: 0, raw_r: 0 };
      outcome[key].closed += 1;
      outcome[key].raw_r += row.aatas_status === 'tp' ? (row.aatas_rr ?? 0) : -1;
      if (row.aatas_status === 'tp') outcome[key].wins += 1;
    }
    const byLabel = {};
    for (const row of scored) {
      byLabel[row.label] = byLabel[row.label] || { scored: 0, agree: 0, bullish: 0, bearish: 0 };
      byLabel[row.label].scored += 1;
      if (row.agree) byLabel[row.label].agree += 1;
      if (row.aatas_bias === 'bullish') byLabel[row.label].bullish += 1;
      if (row.aatas_bias === 'bearish') byLabel[row.label].bearish += 1;
    }
    const snapshot = [...currencySnapshots].reverse().find(item => item.ranking.length) || null;
    reports.push({
      macro_vintage: vintage,
      decisions: rows.length,
      scored: scored.length,
      agree,
      agreement_rate: scored.length ? agree / scored.length : null,
      confusion,
      gap_order_filter: filterStats(rows),
      outcome_by_agreement: outcome,
      by_pair_and_bias: byBias,
      by_label: byLabel,
      latest_snapshot: snapshot,
      rows,
    });
  }
  const report = {
    generated_at: new Date().toISOString(),
    source: { macro: path.relative(ROOT, MACRO_FILE), ledger: path.relative(ROOT, LEDGER_FILE) },
    method: {
      score: 'z_actual_minus_forecast_and_previous_divided_by_history_then_mean',
      weights: WEIGHTS,
      min_history: MIN_HISTORY,
      z_clip: Z_CLIP,
      freshness_days: FRESH_DAYS,
      direction: 'base lebih kuat dari quote -> bullish; skor pair-blind',
      universe: '8 mata uang, 28 pair berurutan menurut selisih skor',
    },
    limits: [
      'Skor hanya memakai rilis makro; tidak memuat bank sentral, posisi, atau harga.',
      'Mode observed punya satu vintage pada 6 November, jadi urutan sama untuk semua keputusan sesudahnya.',
      'Mode historical_proxy memakai rilis menurut tanggal, bukan vintage revisi; ini perkiraan.',
      'Arsip 6 November - 5 Desember hanya 19 keputusan dan 1 hasil tertutup, jadi tidak ada uji laba.',
    ],
    reports,
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  for (const item of reports) {
    console.log(`== ${item.macro_vintage}: ${item.decisions} keputusan, ${item.scored} bisa dibandingkan, setuju ${item.agree}`);
    const snapshot = item.latest_snapshot;
    if (snapshot) {
      console.log('   urutan mata uang: ' + snapshot.ranking.map(row => `${row.rank}.${row.currency} ${row.score.toFixed(2)}`).join('  '));
      console.log('   delapan pair teratas: ' + snapshot.pairs.slice(0, 8).map(row => `${row.pair} ${row.diff.toFixed(2)}`).join('  '));
    }
    for (const row of item.rows.slice(-6)) {
      console.log(`   ${new Date(row.ts).toISOString().slice(0, 16)} ${row.label} AATAS=${row.aatas_bias} urutan=${row.rank_direction} cocok=${row.agree}`);
    }
  }
  console.log(`laporan: ${path.relative(ROOT, path.join(OUT_DIR, 'report.json'))}`);
}

module.exports = { CURRENCIES, WEIGHTS, zscore, scoreAt, describe, rankCurrencies, pairOrder, topBottom, labelToPair, pairDirection, loadMacro };

if (require.main === module) main();
