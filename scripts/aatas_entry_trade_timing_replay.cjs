#!/usr/bin/env node
'use strict';
/*
 * PLAN AJ §0 — uji timing dan keputusan Momentum, lokal dan baca-saja.
 *
 * Dua laporan terpisah:
 *  1. fixture  — mekanisme A (evaluator operasional AATAS) vs B (pemetaan
 *     keputusan Entry_Trade) pada input yang identik.
 *  2. historis — cakupan arsip AATAS untuk replika keputusan. Kasus yang
 *     buktinya tidak lengkap dilaporkan sebagai data belum lengkap.
 *
 * Tidak memanggil AI, tidak menulis Redis, tidak menyentuh produksi, broker,
 * atau order. Output di `.cache/aatas-entry-trade-momentum/timing/`.
 */
const fs = require('node:fs');
const path = require('node:path');
const op = require('../api/_aatas_operational_entry');
const { atr, ema } = require('../api/_prime_execution');
const { stableHash } = require('../api/_aatas_evidence');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, '.cache', 'aatas-entry-trade-momentum', 'timing');
const LEDGER_FILE = path.join(ROOT, '.cache', 'redis-recovery', '2026-12-05T07-15-50-689Z', 'reconciled.json');
const { CONTRACT } = op;
const H = 3600e3;
const PILOT = ['AUDNZD=X', 'CHFJPY=X', 'EURGBP=X', 'EURUSD=X'];

const ENTRY = 'ENTRY', WAIT = 'TUNGGU', RELEASE = 'RELAKAN', INCOMPLETE = 'DATA_BELUM_LENGKAP';

function zoneOf(value) {
  if (value && typeof value === 'object' && Number.isFinite(value.low) && Number.isFinite(value.high)) return { low: value.low, high: value.high };
  const nums = (String(value ?? '').match(/\d+(?:\.\d+)?/g) || []).map(Number);
  return nums.length ? { low: Math.min(...nums), high: Math.max(...nums) } : null;
}
const num = value => (value == null || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null);
const bar = (t, o, h, l, c) => ({ t: Math.floor(t / 1000), o, h, l, c });

// ── label lengan A ───────────────────────────────────────────────────────────
// Evaluator AATAS tidak punya label keputusan. Pemetaan ini bagian dari
// harness, bukan perilaku produksi yang berubah.
function labelA(st) {
  if (!st.operational_contract) return { decision: INCOMPLETE, reason: 'operational_contract_missing' };
  if (st.status === 'open' || ['tp', 'sl', 'ambiguous'].includes(st.status)) {
    return { decision: ENTRY, reason: st.status, at: (st.filled_t ?? st.closed_t) * 1000 };
  }
  if (st.status === 'canceled') return { decision: RELEASE, reason: st.canceled_reason || 'canceled' };
  if (st.status === 'expired' || st.status === 'stale') return { decision: RELEASE, reason: st.status };
  if (st.status === 'invalid') {
    const missing = ['operational_contract_missing'].includes(st.execution_contract_error);
    return { decision: missing ? INCOMPLETE : RELEASE, reason: st.execution_contract_error || 'invalid' };
  }
  const wait = st.operation_wait_reason;
  if (['calendar_unavailable', 'relevant_event_time_unknown', 'intraday_candle_gap', 'fill_history_missing'].includes(wait)) {
    return { decision: INCOMPLETE, reason: wait };
  }
  return { decision: WAIT, reason: wait || 'waiting', at: (st.operational_contract.decided_at || 0) + H };
}

// ── lengan B: pemetaan keputusan Entry_Trade ─────────────────────────────────
// Aturan ditulis ulang independen dari evaluator A. Syarat yang identik (sesi,
// candle H1 tertutup, body 0,5-1 ATR6, wick, RR, kalender, eksposur) harus
// menghasilkan waktu transisi yang sama; selisih apa pun dilaporkan.
function entryTradeDecision({ setup, candles = [], now, events = [], exposureBlocked = false }) {
  const c = setup.operational_contract;
  if (!c || setup.entry_execution !== CONTRACT) return { decision: INCOMPLETE, reason: 'operational_contract_missing' };
  if (!c.eligible) return { decision: RELEASE, reason: c.reason || 'operation_not_eligible' };
  const zone = zoneOf(c.zone);
  const sl = num(c.planned_sl), tp = num(c.planned_tp);
  const currentZone = zoneOf(setup.entry_zone);
  if (!zone || sl == null || tp == null) return { decision: INCOMPLETE, reason: 'levels_missing' };
  if (num(setup.sl) !== sl || num(setup.tp) !== tp || (currentZone && (currentZone.low !== zone.low || currentZone.high !== zone.high))) {
    return { decision: RELEASE, reason: 'levels_changed_without_new_contract' };
  }
  if (exposureBlocked) return { decision: RELEASE, reason: 'exposure_full' };
  if (!Array.isArray(events) || !events.length) return { decision: INCOMPLETE, reason: 'calendar_unavailable' };
  const sign = setup.bias === 'bullish' ? 1 : -1;
  const start = Math.max(num(setup.level_set_at) || 0, c.decided_at || 0, num(setup.entry_wait_until) || 0);
  const horizonMs = Math.max(2, num(setup.horizon_days) || 5) * 1.5 * 86400e3;
  const closed = candles.filter(x => x && (x.t + 3600) * 1000 <= now).sort((a, b) => a.t - b.t);
  if (!closed.length) return { decision: INCOMPLETE, reason: 'h1_missing' };
  const related = (events || []).filter(e => e?.impact === 'High' && String(setup.label).split('/').includes(e.currency));
  const eventAt = e => {
    const m = /^(\d{2}):(\d{2})/.exec(String(e?.time_wib || ''));
    return m && e.date ? Date.parse(`${e.date}T${m[1]}:${m[2]}:00+07:00`) : NaN;
  };
  for (let i = 0; i < closed.length; i += 1) {
    const b = closed[i];
    if (b.t * 1000 < start) continue;
    if (i && closed[i - 1].t + 3600 !== b.t) return { decision: INCOMPLETE, reason: 'intraday_candle_gap', at: b.t * 1000 };
    const end = (b.t + 3600) * 1000;
    const intervening = related.find(e => { const t = eventAt(e); return t > c.decided_at && t <= end; });
    if (intervening) return { decision: RELEASE, reason: 'event_requires_new_analysis', at: end };
    const upcoming = related.find(e => { const t = eventAt(e); return Number.isFinite(t) && t > end && t <= end + 6 * H; });
    if (upcoming) return { decision: WAIT, reason: 'pre_event_hold', at: eventAt(upcoming) + 6 * H };
    if (sign === 1 ? b.l <= sl : b.h >= sl) return { decision: RELEASE, reason: 'entry_invalidated_before_fill', at: end };
    const touch = b.l <= zone.high && b.h >= zone.low;
    if (!touch || !op.sessionAllowed(b.t) || !op.sessionAllowed(b.t + 3600)) continue;
    const buckets = op.sixHour(closed.filter(x => x.t <= b.t), end);
    const a = atr(buckets, 14);
    if (!(a > 0)) return { decision: INCOMPLETE, reason: 'atr6h_missing', at: end };
    const body = Math.abs(b.c - b.o);
    const rejected = sign === 1 ? b.o > zone.high && b.c > zone.high && b.c > b.o : b.o < zone.low && b.c < zone.low && b.c < b.o;
    if (!rejected) continue;
    if (body < a * 0.5 - 1e-12 || body > a + 1e-12) continue;
    const next = candles.find(x => x && x.t === b.t + 3600 && ['o', 'h', 'l', 'c'].every(k => x[k] != null) && x.t * 1000 <= now);
    if (!next) return { decision: WAIT, reason: 'next_h1_open_unavailable', at: end };
    const fill = Number(next.o);
    if (sign === 1 ? sl >= b.l : sl <= b.h) continue;
    const risk = sign * (fill - sl), reward = sign * (tp - fill);
    if (!(risk > 0 && reward > 0 && reward / risk >= 2 - 1e-9)) continue;
    return { decision: ENTRY, reason: 'closed_rejection_fill_next_open', at: next.t * 1000, fill, rr: reward / risk };
  }
  const lastEnd = (closed.at(-1).t + 3600) * 1000;
  if (now - start > horizonMs) return { decision: RELEASE, reason: 'expired', at: now };
  return { decision: WAIT, reason: 'no_qualified_trigger_yet', at: lastEnd + H };
}

// ── fixture ──────────────────────────────────────────────────────────────────
const T = Date.parse('2026-11-05T12:00:00Z');
const CAL = [{ date: '2026-11-09', time_wib: '22:00 WIB', impact: 'High', currency: 'USD', event: 'GDP' }];

function history(endMs, count = 120, level = 102) {
  return Array.from({ length: count }, (_, i) => bar(endMs - (count - i) * H, level, level + 1, level - 3, level));
}
function setup(overrides = {}) {
  const st = {
    id: 'fix', symbol: 'EURUSD=X', label: 'EUR/USD', bias: 'bullish', status: 'pending',
    ts: T, level_set_at: T, entry_execution: CONTRACT, entry_zone: '100-101', sl: '99.75', tp: '120',
    horizon_days: 3,
    operational_contract: {
      kind: CONTRACT, eligible: true, decided_at: T, zone: { low: 100, high: 101 },
      planned_sl: 99.75, planned_tp: 120, strategy: 'momentum', environment: { low: 80, high: 130 },
    },
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (key === 'contract') Object.assign(st.operational_contract, value);
    else st[key] = value;
  }
  return st;
}
function triggerCandle(close) {
  return bar(T, 102, Math.max(105, close + 0.2), 100.75, close);
}
function candlesWith(trigger, next = true) {
  const list = [...history(T), trigger];
  if (next) list.push(bar(T + H, trigger.c, trigger.c + 0.5, trigger.c - 0.5, trigger.c));
  return list;
}

function buildFixtures() {
  const close = (T + H);
  const cases = [];
  const add = (name, { st, candles, events = CAL, times, expectA, expectB }) => cases.push({ name, st, candles, events, times, expectA, expectB });

  add('entry_at_trigger_close_buy', {
    st: setup(), candles: candlesWith(triggerCandle(104.5)), times: [close - 60000, close, close + H],
    expectA: ENTRY, expectB: ENTRY,
  });
  add('entry_before_trigger_close', {
    st: setup(), candles: candlesWith(triggerCandle(104.5)), times: [close - 60000 - H],
    expectA: WAIT, expectB: WAIT,
  });
  add('touch_without_rejection', {
    st: setup(), candles: candlesWith(triggerCandle(100.9)), times: [close],
    expectA: WAIT, expectB: WAIT,
  });
  add('body_below_band_0.49_atr', {
    st: setup(), candles: candlesWith(triggerCandle(103.96)), times: [close],
    expectA: WAIT, expectB: WAIT,
  });
  add('body_at_band_edge_0.50_atr', {
    st: setup(), candles: candlesWith(triggerCandle(104.0)), times: [close],
    expectA: ENTRY, expectB: ENTRY,
  });
  add('body_at_band_edge_1.00_atr', {
    st: setup(), candles: candlesWith(triggerCandle(106.0)), times: [close],
    expectA: ENTRY, expectB: ENTRY,
  });
  add('body_above_band_1.01_atr', {
    st: setup(), candles: candlesWith(triggerCandle(106.04)), times: [close],
    expectA: WAIT, expectB: WAIT,
  });
  add('invalidation_before_fill', {
    st: setup(), candles: candlesWith(bar(T, 102, 105, 99.5, 104.5)), times: [close],
    expectA: RELEASE, expectB: RELEASE,
  });
  add('event_time_inside_trigger_candle', {
    st: setup(), events: [{ date: '2026-11-05', time_wib: '19:30 WIB', impact: 'High', currency: 'USD', event: 'CPI' }],
    candles: candlesWith(triggerCandle(104.5)), times: [close],
    expectA: RELEASE, expectB: RELEASE,
  });
  add('event_within_six_hours_after_close', {
    st: setup(), events: [{ date: '2026-11-05', time_wib: '21:00 WIB', impact: 'High', currency: 'USD', event: 'CPI' }],
    candles: candlesWith(triggerCandle(104.5)), times: [close],
    expectA: WAIT, expectB: WAIT,
  });
  add('next_open_not_in_feed', {
    st: setup(), candles: candlesWith(triggerCandle(104.5), false), times: [close, close + H],
    expectA: WAIT, expectB: WAIT,
  });
  add('levels_revised_after_contract', {
    st: setup({ entry_zone: '99-100' }), candles: candlesWith(triggerCandle(104.5)), times: [close],
    expectA: RELEASE, expectB: RELEASE,
  });
  add('calendar_empty', {
    st: setup(), events: [], candles: candlesWith(triggerCandle(104.5)), times: [close],
    expectA: INCOMPLETE, expectB: INCOMPLETE,
  });
  // Kedua lengan memakai bucket H6 lengkap terakhir, jadi bucket pemicu yang
  // parsial tidak menghentikan keputusan. Dicatat sebagai perilaku bersama.
  add('h6_bucket_partial', {
    st: setup(), candles: candlesWith(triggerCandle(104.5)).filter(x => x.t !== (T - 2 * H) / 1000), times: [close],
    expectA: ENTRY, expectB: ENTRY,
  });
  add('session_outside_london_new_york', {
    st: setup({ ts: Date.parse('2026-11-05T22:00:00Z'), level_set_at: Date.parse('2026-11-05T22:00:00Z'),
      contract: { decided_at: Date.parse('2026-11-05T22:00:00Z') } }),
    candles: [...history(Date.parse('2026-11-05T22:00:00Z')),
      bar(Date.parse('2026-11-05T22:00:00Z'), 102, 105, 100.75, 104.5),
      bar(Date.parse('2026-11-05T23:00:00Z'), 104.5, 105, 104, 104.5)],
    times: [Date.parse('2026-11-05T23:00:00Z')],
    expectA: WAIT, expectB: WAIT,
  });
  return cases;
}

function runCase(item) {
  const log = [];
  let st = structuredClone(item.st);
  for (const now of item.times) {
    // B menerima salinan sebelum evaluator A memutasi zona/level saat fill.
    const shared = structuredClone(item.st);
    op.evaluate(st, item.candles, now, item.events);
    const a = labelA(st);
    const b = entryTradeDecision({ setup: shared, candles: item.candles, now, events: item.events });
    log.push({ now: new Date(now).toISOString(), a: a.decision, a_reason: a.reason, b: b.decision, b_reason: b.reason });
  }
  const last = log.at(-1);
  return { name: item.name, log, a: last.a, b: last.b, expectA: item.expectA, expectB: item.expectB };
}

function runFixtures() {
  const cases = buildFixtures().map(runCase);
  const checks = [
    ['no_entry_before_trigger_close', cases.find(c => c.name === 'entry_before_trigger_close').a !== ENTRY],
    ['no_entry_after_invalidation', cases.find(c => c.name === 'invalidation_before_fill').a === RELEASE],
    ['no_entry_without_next_open', cases.find(c => c.name === 'next_open_not_in_feed').a !== ENTRY],
    ['no_entry_when_calendar_missing', cases.find(c => c.name === 'calendar_empty').a === INCOMPLETE],
  ];
  const summary = {
    cases: cases.length,
    a_expectation_pass: cases.filter(c => c.a === c.expectA).length,
    b_expectation_pass: cases.filter(c => c.b === c.expectB).length,
    label_differences: cases.filter(c => c.a !== c.b).map(c => ({ case: c.name, a: c.a, b: c.b })),
  };
  return { cases, summary, checks: checks.map(([name, pass]) => ({ name, pass: Boolean(pass) })) };
}

// ── arsip historis ───────────────────────────────────────────────────────────
function readRecord(records, key) {
  const raw = records?.[key];
  if (raw == null) return null;
  const value = typeof raw === 'object' && raw.type ? raw.value : raw;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}
function loadHistorical() {
  if (!fs.existsSync(LEDGER_FILE)) return { available: false, reason: 'ledger_file_missing' };
  const payload = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8'));
  const records = payload.records || payload;
  const log = readRecord(records, 'setup_log_auto:v1');
  if (!Array.isArray(log)) return { available: false, reason: 'ledger_unreadable' };
  const pilot = log.filter(r => PILOT.includes(r.symbol));
  const calendarFetch = ['calendar_next_v1', 'calendar_v1']
    .map(k => readRecord(records, k))
    .map(v => (v && (v.fetchedAt || v.fetched_at)) || null)
    .filter(Boolean)
    .map(x => Date.parse(x))
    .filter(Number.isFinite)
    .sort((a, b) => b - a)[0] || null;
  const cases = pilot.map(record => {
    const contract = record.operational_contract;
    const hasContract = Boolean(contract && record.entry_execution === CONTRACT && contract.zone);
    const start = Math.max(num(record.level_set_at) || 0, (contract && contract.decided_at) || 0);
    const candles = readRecord(records, `ohlcv:${record.symbol}:1h`);
    const list = Array.isArray(candles) ? candles : [];
    const first = list[0]?.t ? list[0].t * 1000 : null;
    const last = list.at(-1)?.t ? list.at(-1).t * 1000 : null;
    const candleCovered = Boolean(list.length && first <= start && last >= start + 2 * 86400e3);
    const calendarAsOf = Boolean(calendarFetch && calendarFetch <= start);
    const evaluable = hasContract && candleCovered && calendarAsOf;
    return {
      id: record.id, symbol: record.symbol, status: record.status, policy_v: record.policy_v,
      decision: new Date(start).toISOString(), has_contract: hasContract, candle_covered: candleCovered,
      calendar_as_of: calendarAsOf, evaluable,
      blocked: !evaluable ? (!hasContract ? 'contract_missing' : !candleCovered ? 'candle_coverage' : 'calendar_not_as_of') : null,
    };
  });
  const tally = list => list.reduce((acc, k) => { acc[k] = (acc[k] || 0) + 1; return acc; }, {});
  return {
    available: true,
    source: path.relative(ROOT, LEDGER_FILE).split(path.sep).join('/'),
    ledger_records: log.length,
    pilot_records: pilot.length,
    calendar_fetched_at: calendarFetch ? new Date(calendarFetch).toISOString() : null,
    with_contract: cases.filter(c => c.has_contract).length,
    candle_covered: cases.filter(c => c.has_contract && c.candle_covered).length,
    evaluable: cases.filter(c => c.evaluable).length,
    blocked: tally(cases.filter(c => !c.evaluable).map(c => c.blocked)),
    cases,
  };
}

// ── main ─────────────────────────────────────────────────────────────────────
function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const evaluatorFile = path.join(ROOT, 'api', '_aatas_operational_entry.js');
  const fixture = runFixtures();
  const historical = loadHistorical();
  const technical = fixture.checks.every(c => c.pass) && fixture.summary.a_expectation_pass === fixture.summary.cases;
  const report = {
    generated_at: new Date().toISOString(),
    scope: 'PLAN AJ §0 — timing dan keputusan Momentum, lokal, tanpa spread atau laba-rugi',
    contract: CONTRACT,
    evaluator_sha256: stableHash(fs.readFileSync(evaluatorFile, 'utf8'), 32),
    fixture: {
      input_hash: stableHash(buildFixtures().map(c => ({ n: c.name, s: c.st, c: c.candles, t: c.times })), 16),
      summary: fixture.summary,
      checks: fixture.checks,
      cases: fixture.cases,
    },
    historical,
    technical_pass: technical,
    limitations: [
      'Fixture menguji mekanisme, bukan akurasi pasar.',
      'Arsip AATAS tidak punya kalender as-of; kasus historis dengan kalender sesudah keputusan dihitung data belum lengkap.',
      'Tidak ada pemanggilan AI, tulis Redis, order, atau perubahan produksi.',
    ],
  };
  fs.writeFileSync(path.join(OUT_DIR, 'fixture-report.json'), JSON.stringify({ generated_at: report.generated_at, contract: CONTRACT, evaluator_sha256: report.evaluator_sha256, ...report.fixture }, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'historical-report.json'), JSON.stringify({ generated_at: report.generated_at, contract: CONTRACT, historical }, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify({
    generated_at: report.generated_at,
    reproduce: 'node scripts/aatas_entry_trade_timing_replay.cjs',
    inputs: { ledger: historical.source || null, candles: 'arsip ohlcv:*:1h di ledger', evaluator: 'api/_aatas_operational_entry.js' },
    evaluator_sha256: report.evaluator_sha256,
    technical_pass: report.technical_pass,
    limitations: report.limitations,
  }, null, 2));
  console.log(JSON.stringify({
    technical_pass: report.technical_pass,
    fixture: report.fixture.summary,
    checks: report.fixture.checks,
    historical: {
      pilot_records: historical.pilot_records ?? null,
      with_contract: historical.with_contract ?? null,
      candle_covered: historical.candle_covered ?? null,
      evaluable: historical.evaluable ?? null,
      blocked: historical.blocked ?? historical.reason,
    },
  }, null, 2));
}

if (require.main === module) main();
module.exports = { buildFixtures, runCase, runFixtures, entryTradeDecision, labelA, loadHistorical, zoneOf };
