'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const bt = require('../../scripts/aatas_currency_strength_backtest.cjs');

const bar = (t, o, h, l, c) => ({ t, o, h, l, c });

test('gap pembukaan melewati stop atau target dieksekusi sebelum sisa candle', () => {
  for (const sign of [1, -1]) {
    const first = bar(0, 100, 100.5, 99.5, 100);
    for (const [move, expected] of [[-3, -3], [3, 2]]) {
      const next = bar(3600, 100 + sign * move, 104, 96, 100);
      const trade = bt.simulate({ candles: [first, next], entryIndex: 0, sign, atr: 1, spread: 0.1 });
      assert.equal(trade.gross_r, expected);
      assert.equal(trade.net_r, expected - 0.1);
      assert.equal(trade.ambiguous, 0);
    }
  }
});

test('kandidat mengikuti jumlah mata uang kuat dan lemah yang diminta', () => {
  const rows = ['JPY', 'NZD', 'CAD', 'GBP', 'AUD', 'EUR', 'USD', 'CHF']
    .map((currency, i) => ({ currency, score: 1 - i * 0.2, rank: i + 1 }));
  const ordering = require('../../scripts/aatas_currency_rank_replay.cjs').pairOrder(rows);
  const one = bt.candidatesFor({ strong: 1, weak: 1, min_gap: null }, ordering);
  assert.equal(one.length, 1);
  assert.equal(one[0].pair, 'JPYCHF');
  const four = bt.candidatesFor({ strong: 2, weak: 2, min_gap: null }, ordering);
  assert.equal(four.length, 4);
  assert.deepEqual(four.map(row => row.pair), ['JPYCHF', 'JPYUSD', 'NZDCHF', 'NZDUSD']);
  const strict = bt.candidatesFor({ strong: 1, weak: 1, min_gap: 10 }, ordering);
  assert.equal(strict.length, 0);
});

test('simulasi menghormati SL, TP, dan urutan yang tidak diketahui di satu candle', () => {
  const candles = [bar(0, 100, 101, 99, 100), bar(3600, 100, 102.5, 99.5, 102)];
  const tp = bt.simulate({ candles, entryIndex: 1, sign: 1, atr: 1, spread: 0.1 });
  assert.equal(tp.outcome, 'tp');
  assert.equal(tp.gross_r, 2);
  assert.ok(tp.net_r < 2 && tp.net_r > 1.8);
  const sl = bt.simulate({ candles: [bar(0, 100, 101, 99, 100), bar(3600, 100, 100.5, 98, 98.5)], entryIndex: 1, sign: 1, atr: 1, spread: 0.1 });
  assert.equal(sl.outcome, 'sl');
  assert.equal(sl.net_r, -1.1);
  const both = bt.simulate({ candles: [bar(0, 100, 101, 99, 100), bar(3600, 100, 103, 98, 99)], entryIndex: 1, sign: 1, atr: 1, spread: 0.1 });
  assert.equal(both.outcome, 'sl');
  assert.equal(both.ambiguous, 1);
  const sell = bt.simulate({ candles: [bar(0, 100, 101, 99, 100), bar(3600, 100, 100.5, 97, 98)], entryIndex: 1, sign: -1, atr: 1, spread: 0.1 });
  assert.equal(sell.outcome, 'tp');
});

test('posisi yang tidak selesai dihitung timeout pada harga terakhir', () => {
  const candles = [bar(0, 100, 101, 99, 100)];
  for (let i = 1; i <= 6; i += 1) candles.push(bar(i * 3600, 100, 100.4, 99.6, 100 + i * 0.05));
  const row = bt.simulate({ candles, entryIndex: 1, sign: 1, atr: 1, spread: 0.1, maxBars: 3 });
  assert.equal(row.timeout, true);
  assert.equal(row.outcome, 'timeout');
  assert.equal(row.bars, 3);
});

test('ringkasan menghitung net, biaya, dan hasil tanpa pemenang terbesar', () => {
  const trades = [
    { net_r: 2, stress_r: 1.8, gross_r: 2.1, ambiguous: 0, timeout: false, entry_t: 0 },
    { net_r: -1, stress_r: -1.2, gross_r: -0.9, ambiguous: 1, timeout: false, entry_t: 0 },
    { net_r: -0.5, stress_r: -0.7, gross_r: -0.4, ambiguous: 0, timeout: true, entry_t: 0 },
  ];
  const s = bt.summarize(trades);
  assert.equal(s.trades, 3);
  assert.equal(s.closed, 2);
  assert.equal(s.wins, 1);
  assert.ok(Math.abs(s.net_r - 0.5) < 1e-9);
  assert.ok(Math.abs(s.gross_r - 0.8) < 1e-9);
  assert.ok(Math.abs(s.spread_cost_r - 0.3) < 1e-9);
  assert.ok(Math.abs(s.net_r_without_best - (-1.5)) < 1e-9);
  assert.equal(s.ambiguous_same_bar, 1);
  assert.equal(s.timeout, 1);
});

test('cutoff dibatasi tanggal mulai dan tanggal akhir', () => {
  const candles = [];
  for (let day = 0; day < 10; day += 1) {
    for (let hour = 0; hour < 24; hour += 1) candles.push(bar(Date.UTC(2024, 0, 1 + day, hour) / 1000, 1, 1, 1, 1));
  }
  const all = bt.cutoffTimes(candles, '2024-01-01', 'Europe/London', null);
  assert.ok(all.length > 0);
  const bounded = bt.cutoffTimes(candles, '2024-01-01', 'Europe/London', '2024-01-03');
  assert.ok(bounded.length < all.length);
  assert.ok(bounded.every(ms => ms <= Date.parse('2024-01-03T23:59:59Z')));
});

test('MAE dan MFE dihitung dari harga fill tanpa stop', () => {
  const candles = [bar(0, 100, 101, 99, 100), bar(3600, 100, 101, 98, 100), bar(7200, 100, 103, 99, 102)];
  const buy = bt.excursion(candles, 0, 24, 1, 1);
  assert.equal(buy.mfe, 3);
  assert.equal(buy.mae, 2);
  const sell = bt.excursion(candles, 0, 24, -1, 1);
  assert.equal(sell.mfe, 2);
  assert.equal(sell.mae, 3);
  assert.equal(bt.excursion(candles, 0, 24, 1, 0), null);
});

test('persentil dan ringkasan MAE pemenang', () => {
  assert.equal(bt.percentile([1, 2, 3, 4], 0.5), 2);
  assert.equal(bt.percentile([1, 2, 3, 4], 0.75), 3);
  assert.equal(bt.percentile([], 0.5), null);
  const summary = bt.excursionSummary([{ mfe: 3, mae: 1 }, { mfe: 2.5, mae: 2 }, { mfe: 1, mae: 5 }]);
  assert.equal(summary.n, 3);
  assert.equal(summary.winners, 2);
  assert.equal(summary.mae_winners.p50, 1);
  assert.equal(summary.mae_winners.p75, 2);
  assert.equal(summary.mae_all.p50, 2);
});

test('bootstrap per minggu deterministik untuk seed yang sama', () => {
  const trades = [];
  for (let week = 0; week < 20; week += 1) {
    for (let i = 0; i < 3; i += 1) trades.push({ net_r: week % 2 ? 1 : -1, exit_t: week * 7 * 86400 });
  }
  const a = bt.bootstrapMean(trades, { reps: 200, seed: 7 });
  const b = bt.bootstrapMean(trades, { reps: 200, seed: 7 });
  assert.deepEqual(a, b);
  assert.ok(a.lower <= a.upper);
  assert.ok(bt.weekKey(Date.UTC(2026, 0, 1)) === '2026-W01');
});
