'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runFixtures, entryTradeDecision, labelA, buildFixtures } = require('../../scripts/aatas_entry_trade_timing_replay.cjs');

test('timing fixture: label A dan B sesuai acuan pada candle tertutup', () => {
  const { cases, checks } = runFixtures();
  for (const item of cases) {
    assert.equal(item.a, item.expectA, `${item.name}: A`);
    assert.equal(item.b, item.expectB, `${item.name}: B`);
  }
  assert.ok(checks.every(c => c.pass), JSON.stringify(checks));
});

test('timing fixture: entry tidak terjadi sebelum close, sesudah invalidasi, atau tanpa open berikutnya', () => {
  const cases = runFixtures().cases;
  const pre = cases.find(c => c.name === 'entry_before_trigger_close');
  assert.ok(pre.log.every(row => row.a !== 'ENTRY' && row.b !== 'ENTRY'));
  const invalid = cases.find(c => c.name === 'invalidation_before_fill');
  assert.equal(invalid.log.at(-1).a, 'RELAKAN');
  assert.equal(invalid.log.at(-1).b, 'RELAKAN');
  const missing = cases.find(c => c.name === 'next_open_not_in_feed');
  assert.ok(missing.log.every(row => row.a !== 'ENTRY' && row.b !== 'ENTRY'));
});

test('timing fixture: entry valid memakai open H1 berikutnya yang sudah tersedia', () => {
  const item = buildFixtures().find(c => c.name === 'entry_at_trigger_close_buy');
  const atClose = entryTradeDecision({ setup: item.st, candles: item.candles, now: item.times[0], events: item.events });
  assert.equal(atClose.decision, 'TUNGGU');
  const after = entryTradeDecision({ setup: item.st, candles: item.candles, now: item.times[1], events: item.events });
  assert.equal(after.decision, 'ENTRY');
  assert.equal(after.at, (Date.parse('2026-11-05T12:00:00Z') + 3600e3));
});

test('timing fixture: data belum lengkap terpisah dari relakan', () => {
  const cases = runFixtures().cases;
  assert.equal(cases.find(c => c.name === 'calendar_empty').a, 'DATA_BELUM_LENGKAP');
  assert.equal(cases.find(c => c.name === 'calendar_empty').b, 'DATA_BELUM_LENGKAP');
  // Bucket H6 parsial: kedua lengan memakai bucket lengkap terakhir, bukan data belum lengkap.
  assert.equal(cases.find(c => c.name === 'h6_bucket_partial').a, 'ENTRY');
  assert.equal(cases.find(c => c.name === 'h6_bucket_partial').b, 'ENTRY');
});

test('timing fixture: replay ulang tidak menggandakan transisi', () => {
  const item = buildFixtures().find(c => c.name === 'entry_at_trigger_close_buy');
  const first = structuredClone(item.st);
  require('../../api/_aatas_operational_entry').evaluate(first, item.candles, item.times[1], item.events);
  const saved = JSON.stringify(first);
  require('../../api/_aatas_operational_entry').evaluate(first, item.candles, item.times[1], item.events);
  assert.equal(JSON.stringify(first), saved);
  assert.equal(labelA(first).decision, 'ENTRY');
});
