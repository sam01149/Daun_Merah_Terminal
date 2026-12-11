'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { allocate, macroScoreAt, scanTrigger } = require('../../scripts/aatas_entry_trade_momentum_replay.cjs');

const hour = 3600;
const cutoff = Date.parse('2025-01-06T13:00:00Z') / 1000;
const plan = { cutoff_t: cutoff, bias: 'bullish', zone: { low: 100, high: 100.2 }, structural_target: 103.1 };
const atrHistory = Array.from({ length: 40 }, (_, index) => ({
  t: cutoff - (41 - index) * 6 * hour, o: 100, c: 100, l: 99.5, h: 100.5,
}));

test('Momentum replay rejects missing initial candles and intraday gaps', () => {
  const later = { t: cutoff + 4 * hour, o: 103, c: 103, l: 102, h: 104 };
  assert.equal(scanTrigger(plan, [later], atrHistory, 'structural').reason, 'initial_gap_candle_coverage');
  const first = { ...later, t: cutoff };
  assert.equal(scanTrigger(plan, [first, later], atrHistory, 'structural').reason, 'intraday_candle_gap');
});

test('ATR contract can use a trigger that fails the structural stop and target test', () => {
  const trigger = { t: cutoff, o: 100.3, c: 100.9, l: 100.1, h: 101 };
  const next = { t: cutoff + hour, o: 101, c: 101.3, l: 100.7, h: 101.4 };
  assert.equal(scanTrigger(plan, [trigger, next], atrHistory, 'structural').status, 'no_trigger');
  const outcome = scanTrigger(plan, [trigger, next], atrHistory, 'atr');
  assert.equal(outcome.status, 'trigger');
  assert.equal(outcome.sl, 100);
  assert.equal(outcome.tp, 103);
});

test('exposure retains open positions and releases closed positions at candle close', () => {
  const candidates = [
    { pair: 'EURUSD', filled_t: cutoff, closed_t: null },
    { pair: 'EURGBP', filled_t: cutoff + hour, closed_t: cutoff + 2 * hour },
    { pair: 'EURNZD', filled_t: cutoff + 2 * hour, closed_t: null },
    { pair: 'EURAUD', filled_t: cutoff + 3 * hour, closed_t: null },
  ];
  assert.deepEqual(allocate(candidates).map(row => row.pair), ['EURUSD', 'EURGBP', 'EURAUD']);
});

test('observed macro mode requires an observed vintage by the cutoff', () => {
  const cutoffMs = cutoff * 1000;
  const makeRows = (vintage_kind, observationLag) => Array.from({ length: 10 }, (_, index) => ({
    currency: 'EUR', series: 'cpi', pillar: 'inflation', actual: index + 1, forecast: 1, previous: 1,
    time_ms: cutoffMs - (10 - index) * hour * 1000,
    observed_at: observationLag ? cutoffMs + hour * 1000 : cutoffMs - hour * 1000,
    vintage_kind,
  }));
  for (const rows of [makeRows('historical_snapshot', true), makeRows('observed', true), makeRows(undefined, false)]) {
    const source = new Map([['EUR', rows]]);
    assert.equal(macroScoreAt(source, cutoffMs, 'observed').scores.EUR, null);
    assert.ok(Number.isFinite(macroScoreAt(source, cutoffMs, 'historical_proxy').scores.EUR));
  }
  const observed = new Map([['EUR', makeRows('observed', false)]]);
  assert.ok(Number.isFinite(macroScoreAt(observed, cutoffMs, 'observed').scores.EUR));
  const backfillAlreadyCaptured = new Map([['EUR', makeRows('historical_snapshot', false)]]);
  assert.ok(Number.isFinite(macroScoreAt(backfillAlreadyCaptured, cutoffMs, 'observed').scores.EUR));
});
