'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const rank = require('../../scripts/aatas_currency_rank_replay.cjs');

test('urutan 28 pair menaruh mata uang terkuat melawan terlemah di urutan pertama', () => {
  const currencies = ['JPY', 'NZD', 'CAD', 'GBP', 'AUD', 'EUR', 'USD', 'CHF'];
  const rows = currencies.map((currency, i) => ({ currency, score: 1 - i * 0.2, rank: i + 1, strengths: [], weaknesses: [] }));
  const pairs = rank.pairOrder(rows);
  assert.equal(pairs.length, 28);
  assert.equal(pairs[0].pair, 'JPYCHF');
  assert.equal(pairs.at(-1).pair, 'USDCHF');
  assert.equal(pairs[0].direction, 'bullish');
  for (let i = 1; i < pairs.length; i += 1) assert.ok(pairs[i - 1].diff >= pairs[i].diff);
  assert.equal(new Set(pairs.map(row => row.pair)).size, 28);
  assert.deepEqual(rank.topBottom(pairs, rows), ['JPYCHF', 'JPYUSD', 'NZDCHF', 'NZDUSD']);
});

test('arah pair hanya dari skor mata uang, bukan dari nama pair', () => {
  const scores = { EUR: 0.4, USD: -0.2, GBP: 0, JPY: 0 };
  assert.equal(rank.pairDirection('EURUSD', scores), 'bullish');
  assert.equal(rank.pairDirection('USDEUR', scores), 'bearish');
  assert.equal(rank.pairDirection('GBPJPY', scores), 'neutral');
  assert.equal(rank.pairDirection('EURCHF', scores), null);
  assert.equal(rank.labelToPair('EUR/USD'), 'EURUSD');
  assert.equal(rank.labelToPair('XAU/USD'), null);
});

test('peringkat menyimpan kekuatan dan kelemahan tiap mata uang', () => {
  const scores = { USD: 0.6, EUR: -0.4 };
  const detail = { USD: { growth: 0.8, inflation: -0.5, usable: 6 }, EUR: { growth: -0.3, inflation: 0.9, usable: 5 } };
  const rows = rank.rankCurrencies(scores, detail);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].currency, 'USD');
  assert.equal(rows[0].rank, 1);
  assert.deepEqual(rows[0].strengths, ['pertumbuhan di atas kebiasaan']);
  assert.deepEqual(rows[0].weaknesses, ['inflasi turun di bawah kebiasaan']);
  assert.deepEqual(rows[1].strengths, ['inflasi naik di atas kebiasaan']);
  assert.deepEqual(rows[1].weaknesses, ['pertumbuhan di bawah kebiasaan']);
  assert.equal(rank.rankCurrencies({ USD: null, EUR: 0.1 }, detail).length, 1);
});

test('skor tidak memakai rilis sesudah cutoff dan menghormati seri inverse', () => {
  const rows = [];
  for (let i = 0; i < 12; i += 1) {
    const actual = 2 + i * 0.1, forecast = actual - (i % 3) * 0.05, previous = actual - ((i + 1) % 3) * 0.05;
    rows.push({ currency: 'USD', series: 'inflation:yoy:monthly', pillar: 'inflation', inverse: false,
      time_ms: Date.parse('2026-01-01') + i * 30 * 86400000, actual, forecast, previous });
    rows.push({ currency: 'EUR', series: 'inflation:yoy:monthly', pillar: 'inflation', inverse: true,
      time_ms: Date.parse('2026-01-01') + i * 30 * 86400000, actual, forecast, previous });
  }
  const byCurrency = new Map([['USD', rows.filter(r => r.currency === 'USD')], ['EUR', rows.filter(r => r.currency === 'EUR')]]);
  const cutoff = Date.parse('2026-01-01') + 9 * 30 * 86400000;
  const at = rank.scoreAt(byCurrency, cutoff, 'historical_proxy');
  assert.ok(Number.isFinite(at.scores.USD));
  // Dua seri identik, satu inverse: skornya harus berlawanan tanda persis.
  assert.ok(Math.abs(at.scores.EUR + at.scores.USD) < 1e-9);
  const later = rank.scoreAt(byCurrency, cutoff + 90 * 86400000, 'historical_proxy');
  assert.notEqual(later.scores.USD, at.scores.USD);
  assert.equal(later.detail.USD.usable, 1);
});
