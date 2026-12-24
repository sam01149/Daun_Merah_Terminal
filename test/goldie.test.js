const test = require('node:test');
const assert = require('node:assert/strict');
const goldie = require('../api/_goldie');

function makeTrendCandles(count, stepSec, startEpoch, startPrice, deltaPerBar, spreadRange = 4) {
  const out = [];
  let px = startPrice;
  for (let i = 0; i < count; i++) {
    const o = px;
    const c = +(px + deltaPerBar).toFixed(2);
    const h = +(Math.max(o, c) + spreadRange).toFixed(2);
    const l = +(Math.min(o, c) - spreadRange).toFixed(2);
    out.push({ t: startEpoch + i * stepSec, o: +o.toFixed(2), h, l, c, v: 0 });
    px = c;
  }
  return out;
}

test('computeEma, computeWilderRsi, computeWilderAtr menghasilkan nilai valid', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 3000 + i * 2);
  const ema20 = goldie.computeEma(closes, 20);
  assert.ok(Number.isNaN(ema20[18]));
  assert.ok(Number.isFinite(ema20[19]));
  assert.ok(ema20[39] > ema20[19]);

  const rsi2 = goldie.computeWilderRsi(closes, 2);
  assert.equal(rsi2[39], 100);

  const candles = makeTrendCandles(30, 3600, 1700000000, 3000, 1, 5);
  const atr = goldie.computeWilderAtr(candles, 14);
  assert.ok(Number.isFinite(atr[29]) && atr[29] > 8);
});

test('G1 Anti-BOS 24j memblokir SELL saat 6 jam terakhir menjebol puncak 24 jam sebelumnya', () => {
  const start = 1797900000;
  // 24 bar awal datar di max high 3620
  const bars = [];
  for (let i = 0; i < 24; i++) {
    bars.push({ t: start + i * 3600, o: 3600, h: 3620, l: 3585, c: 3605 });
  }
  // 6 bar terakhir menjebol ke 3630
  for (let i = 24; i < 30; i++) {
    bars.push({ t: start + i * 3600, o: 3610, h: i === 28 ? 3630 : 3618, l: 3605, c: 3615 });
  }
  const sellCheck = goldie.checkG1Bos24(bars, -1);
  assert.equal(sellCheck.pass, false);
  const buyCheck = goldie.checkG1Bos24(bars, 1);
  assert.equal(buyCheck.pass, true);
});

test('evaluateGoldieTick: dedup per bar H1 mencegah duplikat dan memicu NY Open 12 UTC', () => {
  // Buat tren turun rapi di D1, H4, H1 yang berakhir tepat sebelum 12:00 UTC (2026-12-22 12:00 UTC)
  const evalEpoch = Math.floor(Date.UTC(2026, 11, 22, 12, 0, 0) / 1000);
  const h1 = makeTrendCandles(260, 3600, evalEpoch - 260 * 3600, 3900, -1.0, 4);
  // Tambahkan forming bar pada evalEpoch
  h1.push({ t: evalEpoch, o: 3639.5, h: 3640, l: 3639, c: 3639.5, v: 0 });
  const h4 = makeTrendCandles(260, 14400, evalEpoch - 260 * 14400, 4200, -2.0, 8);
  const d1 = makeTrendCandles(90, 86400, evalEpoch - 90 * 86400, 4100, -4.0, 15);

  const res1 = goldie.evaluateGoldieTick({
    h1Candles: h1, h4Candles: h4, d1Candles: d1,
    state: null, nowSec: evalEpoch + 60,
  });
  assert.equal(res1.ok, true);
  assert.ok(res1.newSignals.some(s => s.key === 'NY' && s.side === -1));
  assert.ok(res1.messages.length >= 1);
  assert.ok(res1.messages[0].includes('GOLDIE v3.1 SINYAL'));
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(res1.messages[0]), 'Pesan Telegram dilarang berisi emoji');

  // Panggilan kedua pada jam yang sama wajib skip (dedup)
  const res2 = goldie.evaluateGoldieTick({
    h1Candles: h1, h4Candles: h4, d1Candles: d1,
    state: res1.state, nowSec: evalEpoch + 180,
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.skipped, 'already_evaluated_bar');
  assert.equal(res2.messages.length, 0);
});

test('evaluateGoldieTick: Guard G1 memblokir SELL saat terjadi break 24j pada 6 bar terakhir', () => {
  const evalEpoch = Math.floor(Date.UTC(2026, 11, 24, 0, 0, 0) / 1000); // 07:00 WIB
  const h1 = makeTrendCandles(260, 3600, evalEpoch - 260 * 3600, 3900, -1.0, 3);
  // Naikkan 3 bar terakhir melewati puncak 24j sebelumnya tapi masih di bawah EMA200, lalu tutup 1 candle merah agar RSI2>=90 memicu SELL
  const prevHigh24 = Math.max(...h1.slice(-30, -6).map(x => x.h));
  const last = h1.length - 1;
  h1[last - 2].c = +(prevHigh24 + 2).toFixed(2);
  h1[last - 2].h = +(prevHigh24 + 4).toFixed(2);
  h1[last - 1].o = h1[last - 2].c;
  h1[last - 1].c = +(prevHigh24 + 8).toFixed(2);
  h1[last - 1].h = +(prevHigh24 + 10).toFixed(2);
  h1[last].o = h1[last - 1].c;
  h1[last].c = +(h1[last].o - 2).toFixed(2); // candle merah -> RSI2[2] tinggi
  h1[last].h = +(h1[last].o + 1).toFixed(2);
  h1[last].l = +(h1[last].c - 1).toFixed(2);

  const h4 = makeTrendCandles(260, 14400, evalEpoch - 260 * 14400, 4400, -2.0, 8);
  const d1 = makeTrendCandles(90, 86400, evalEpoch - 90 * 86400, 4200, -4.0, 15);

  const res = goldie.evaluateGoldieTick({
    h1Candles: h1, h4Candles: h4, d1Candles: d1,
    state: null, nowSec: evalEpoch + 60,
  });
  assert.equal(res.ok, true);
  assert.equal(res.newSignals.length, 0);
  assert.ok(res.blockedByG1.some(b => b.engine === 'RSI2 Turn' && b.dir === 'SELL'));
});

test('ledger Goldie: menghitung Net 1x/2x, dedup ID, dan statistik portfolio', () => {
  const slot = {
    key: 'RSI', name: 'RSI2 Turn', side: -1, openPx: 3600, initSl: 3625, sl: 3625,
    tp: 3550, slDist: 25, openEpoch: 1798000000,
  };
  const winEntry = goldie.buildSettledEntry(slot, 3550, 1798014400, 'TP');
  assert.equal(winEntry.r_gross, 2);
  assert.equal(winEntry.r_net_1x, 1.996); // 2.0 - 0.10/25
  assert.equal(winEntry.r_net_2x, 1.984); // 2.0 - 0.40/25

  const slot2 = { ...slot, key: 'NY', name: 'NY Open 19WIB', openEpoch: 1798020000 };
  const lossEntry = goldie.buildSettledEntry(slot2, 3625, 1798048800, 'SL');
  assert.equal(lossEntry.r_gross, -1);
  assert.equal(lossEntry.r_net_2x, -1.016);

  let ledger = goldie.appendLedgerEntries(null, [winEntry, lossEntry]);
  // Dedup jika masuk ulang
  ledger = goldie.appendLedgerEntries(ledger, [winEntry]);
  assert.equal(ledger.entries.length, 2);

  const stats = goldie.computeGoldieLedgerStats(ledger);
  assert.equal(stats.settled_count, 2);
  assert.equal(stats.wins_2x, 1);
  assert.equal(stats.win_rate_2x, 50);
  assert.equal(stats.net_r_2x, 0.968);
  assert.equal(stats.max_dd_r_2x, 1.016);
});

test('isolasi UI Goldie: Mesin 3 ada di dev-auto-entry.html, nol di index.html', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const devHtml = fs.readFileSync(path.join(__dirname, '..', 'dev-auto-entry.html'), 'utf8');
  const pubHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(devHtml.includes('id="aatasGoldieSummary"'));
  assert.ok(devHtml.includes('/api/admin?action=goldie_tick&op=status'));
  assert.ok(devHtml.includes('Goldie (v3.1 XAU)'));
  assert.equal(pubHtml.includes('goldie_tick'), false);
});
