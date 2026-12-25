const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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

test('G1 Close Anti-BOS 24j: abaikan wick palsu, blokir SELL hanya saat Close menembus Close 24j', () => {
  const start = 1797900000;
  // 24 bar awal: close bergerak di rentang 3595..3605, max high 3620
  const bars = [];
  for (let i = 0; i < 24; i++) {
    const cl = i % 2 === 0 ? 3595 : 3605;
    bars.push({ t: start + i * 3600, o: 3600, h: 3620, l: 3585, c: cl });
  }
  // 6 bar terakhir: wick spike 3630 TAPI close tetap 3602 (di dalam 3595..3605) -> G1 Close LOLOS!
  for (let i = 24; i < 30; i++) {
    bars.push({ t: start + i * 3600, o: 3600, h: i === 28 ? 3630 : 3610, l: 3595, c: 3602 });
  }
  assert.equal(goldie.checkG1Bos24(bars, -1).pass, true);
  assert.equal(goldie.checkG1Bos24(bars, 1).pass, true);

  // Jika Close benar-benar menembus 3612 > 3605 -> G1 Close MEMBLOKIR SELL, BUY tetap lolos!
  bars[28].c = 3612;
  assert.equal(goldie.checkG1Bos24(bars, -1).pass, false);
  assert.equal(goldie.checkG1Bos24(bars, 1).pass, true);
});

test('evaluateGoldieTick: V2 C5_KEEP_RSI larang NY/RSI solo, izinkan saat EMA aktif + tampilkan slot di Telegram', () => {
  assert.equal(goldie.DEFAULT_CFG.emaTrailAtrMult, 3.0);
  assert.equal(goldie.DEFAULT_CFG.nyMaxHoldH, 16);
  assert.equal(goldie.DEFAULT_CFG.emaOnlySolo, true);

  const evalEpoch = Math.floor(Date.UTC(2026, 11, 22, 12, 0, 0) / 1000);
  const h1 = makeTrendCandles(260, 3600, evalEpoch - 260 * 3600, 3900, -1.0, 4);
  h1.push({ t: evalEpoch, o: 3639.5, h: 3640, l: 3639, c: 3639.5, v: 0 });
  const h4 = makeTrendCandles(260, 14400, evalEpoch - 260 * 14400, 4200, -2.0, 8);
  const d1 = makeTrendCandles(90, 86400, evalEpoch - 90 * 86400, 4100, -4.0, 15);

  // Tanpa EMA aktif -> NY solo tidak boleh buka posisi (emaOnlySolo=true)
  const resSolo = goldie.evaluateGoldieTick({
    h1Candles: h1, h4Candles: h4, d1Candles: d1,
    state: null, nowSec: evalEpoch + 60,
  });
  assert.equal(resSolo.ok, true);
  assert.equal(resSolo.newSignals.length, 0);

  // Dengan EMA aktif searah (SELL) -> Pra-NY boleh konfirmasi, pesan memuat info slot aktif tanpa emoji
  const stateWithEma = {
    version: '3.11',
    lastEvaluatedH1: evalEpoch - 3600,
    lastNyDayUtc: '',
    slots: {
      RSI: null,
      EMA: {
        key: 'EMA', name: 'EMA20 Pullback', side: -1, openPx: 3650, initSl: 3670, sl: 3670,
        tp: 0, rr: 0, slDist: 20, peakPx: 3650, openEpoch: evalEpoch - 3600,
        maxHoldH: 72, trailMult: 3.0, trailActR: 1.0, exitPlan: 'Trail 3.0x ATR / Max 72j',
      },
      NY: null,
    },
  };
  const res1 = goldie.evaluateGoldieTick({
    h1Candles: h1, h4Candles: h4, d1Candles: d1,
    state: stateWithEma, nowSec: evalEpoch + 60,
  });
  assert.equal(res1.ok, true);
  const nySig = res1.newSignals.find(s => s.key === 'NY' && s.side === -1 && s.name.includes('Pra-NY'));
  assert.ok(nySig);
  assert.equal(nySig.maxHoldH, 16);
  assert.ok(res1.messages.length >= 1);
  assert.ok(res1.messages[0].includes('[EMAS | GOLDIE v3.11 SINYAL - XAU/USD]'));
  assert.ok(res1.messages[0].includes('Slot aktif: 2/3 (2.0R terbuka)'));
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(res1.messages[0]), 'Pesan Telegram dilarang berisi emoji');

  const res2 = goldie.evaluateGoldieTick({
    h1Candles: h1, h4Candles: h4, d1Candles: d1,
    state: res1.state, nowSec: evalEpoch + 180,
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.skipped, 'already_evaluated_bar');
  assert.equal(res2.messages.length, 0);
});

test('evaluateGoldieTick: Guard G1 Close memblokir RSI2 SELL (saat EMA aktif) bila terjadi break Close 24j', () => {
  const evalEpoch = Math.floor(Date.UTC(2026, 11, 24, 0, 0, 0) / 1000);
  const h1 = makeTrendCandles(260, 3600, evalEpoch - 260 * 3600, 3900, -1.0, 3);
  const prevClose24 = Math.max(...h1.slice(-30, -6).map(x => x.c));
  const last = h1.length - 1;
  h1[last - 2].c = +(prevClose24 + 2).toFixed(2);
  h1[last - 2].h = +(prevClose24 + 4).toFixed(2);
  h1[last - 1].o = h1[last - 2].c;
  h1[last - 1].c = +(prevClose24 + 8).toFixed(2);
  h1[last - 1].h = +(prevClose24 + 10).toFixed(2);
  h1[last].o = h1[last - 1].c;
  h1[last].c = +(h1[last].o - 2).toFixed(2);
  h1[last].h = +(h1[last].o + 1).toFixed(2);
  h1[last].l = +(h1[last].c - 1).toFixed(2);

  const h4 = makeTrendCandles(260, 14400, evalEpoch - 260 * 14400, 4400, -2.0, 8);
  const d1 = makeTrendCandles(90, 86400, evalEpoch - 90 * 86400, 4200, -4.0, 15);

  const stateWithEma = {
    version: '3.11',
    lastEvaluatedH1: evalEpoch - 3600,
    lastNyDayUtc: '',
    slots: {
      RSI: null,
      EMA: {
        key: 'EMA', name: 'EMA20 Pullback', side: -1, openPx: 3750, initSl: 3900, sl: 3900,
        tp: 0, rr: 0, slDist: 150, peakPx: 3750, openEpoch: evalEpoch - 3600,
        maxHoldH: 72, trailMult: 3.0, trailActR: 1.0, exitPlan: 'Trail 3.0x ATR / Max 72j',
      },
      NY: null,
    },
  };
  const res = goldie.evaluateGoldieTick({
    h1Candles: h1, h4Candles: h4, d1Candles: d1,
    state: stateWithEma, nowSec: evalEpoch + 60,
  });
  assert.equal(res.ok, true);
  assert.equal(res.newSignals.length, 0);
  assert.ok(res.blockedByG1.some(b => b.engine === 'RSI2 Turn' && b.dir === 'SELL'));
});

test('replay bar terlewat & gap-through SL: menangkap SL yang sempat tembus saat cron bolong 2 jam', () => {
  const evalEpoch = Math.floor(Date.UTC(2026, 11, 23, 15, 0, 0) / 1000);
  const h1 = makeTrendCandles(260, 3600, evalEpoch - 260 * 3600, 3900, -1.0, 3);
  const h4 = makeTrendCandles(260, 14400, evalEpoch - 260 * 14400, 4200, -2.0, 8);
  const d1 = makeTrendCandles(90, 86400, evalEpoch - 90 * 86400, 4100, -4.0, 15);

  // Buat posisi SELL virtual terbuka 3 jam lalu (SL 3660), lalu 2 bar sebelum terakhir terjadi GAP naik di Open 3668!
  const openEp = evalEpoch - 3 * 3600;
  const gapBarIdx = h1.length - 2; // bar yang terlewat saat cron bolong
  h1[gapBarIdx].o = 3668;
  h1[gapBarIdx].h = 3672;
  h1[gapBarIdx].l = 3662;
  h1[gapBarIdx].c = 3665;
  // Bar terakhir kembali di bawah 3660 dan hijau (tanpa replay, SL 3660 akan luput!)
  h1[h1.length - 1].o = 3645;
  h1[h1.length - 1].h = 3655;
  h1[h1.length - 1].l = 3640;
  h1[h1.length - 1].c = 3650;

  const priorState = {
    version: '3.11',
    lastEvaluatedH1: openEp, // cron bolong 2 jam (openEp+3600 & openEp+7200)
    lastNyDayUtc: '',
    slots: {
      RSI: {
        key: 'RSI', name: 'RSI2 Turn', side: -1, openPx: 3635, initSl: 3660, sl: 3660,
        tp: 3585, rr: 2, slDist: 25, peakPx: 3635, openEpoch: openEp, maxHoldH: 96, trailMult: 0, trailActR: 1,
      },
      EMA: null,
      NY: null,
    },
  };

  const res = goldie.evaluateGoldieTick({
    h1Candles: h1, h4Candles: h4, d1Candles: d1,
    state: priorState, nowSec: evalEpoch + 60,
  });
  assert.equal(res.ok, true);
  assert.equal(res.replayedBars, 2);
  assert.equal(res.closedTrades.length, 1);
  assert.equal(res.closedTrades[0].gap_sl, true);
  assert.equal(res.closedTrades[0].exit_px, 3668); // diisi di Open gap, bukan SL 3660!
  assert.equal(res.state.slots.RSI, null);
});

test('ledger Goldie: menghitung Net 1x, Net 2x + swap inap, dedup ID, dan statistik portfolio', () => {
  // Buka 22 Des 12:00 UTC, tutup 24 Des 12:00 UTC = 2 malam UTC -> swap = 2 * $0.15 = $0.30
  const openEp = Math.floor(Date.UTC(2026, 11, 22, 12, 0, 0) / 1000);
  const closeEp = Math.floor(Date.UTC(2026, 11, 24, 12, 0, 0) / 1000);
  const slot = {
    key: 'RSI', name: 'RSI2 Turn', side: -1, openPx: 3600, initSl: 3625, sl: 3625,
    tp: 3550, slDist: 25, openEpoch: openEp,
  };
  const winEntry = goldie.buildSettledEntry(slot, 3550, closeEp, 'TP');
  assert.equal(winEntry.nights, 2);
  assert.equal(winEntry.swap_usd, 0.3);
  assert.equal(winEntry.r_gross, 2);
  assert.equal(winEntry.r_net_1x, 1.996); // 2.0 - 0.10/25
  assert.equal(winEntry.r_net_2x, 1.972); // 2.0 - (0.40 + 0.30)/25

  const slot2 = { ...slot, key: 'NY', name: 'Pra-NY 19WIB (12UTC)', openEpoch: openEp + 3600 };
  const lossEntry = goldie.buildSettledEntry(slot2, 3625, openEp + 8 * 3600, 'SL');
  assert.equal(lossEntry.nights, 0);
  assert.equal(lossEntry.swap_usd, 0);
  assert.equal(lossEntry.r_gross, -1);
  assert.equal(lossEntry.r_net_2x, -1.016);

  let ledger = goldie.appendLedgerEntries(null, [winEntry, lossEntry]);
  ledger = goldie.appendLedgerEntries(ledger, [winEntry]);
  assert.equal(ledger.entries.length, 2);

  const stats = goldie.computeGoldieLedgerStats(ledger);
  assert.equal(stats.settled_count, 2);
  assert.equal(stats.wins_2x, 1);
  assert.equal(stats.win_rate_2x, 50);
  assert.equal(stats.net_r_2x, 0.956);
  assert.equal(stats.max_dd_r_2x, 1.016);
});

test('isolasi UI Goldie: Mesin 3 ada di dev-auto-entry.html, nol di index.html, lock admin pakai Lua token-check', () => {
  const devHtml = fs.readFileSync(path.join(__dirname, '..', 'dev-auto-entry.html'), 'utf8');
  const pubHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '..', 'api', 'admin.js'), 'utf8');
  assert.ok(devHtml.includes('id="aatasGoldieSummary"'));
  assert.ok(devHtml.includes('/api/admin?action=goldie_tick&op=status'));
  assert.ok(devHtml.includes('Goldie (v3.1 XAU)'));
  assert.equal(pubHtml.includes('goldie_tick'), false);
  assert.ok(adminJs.includes("redis.call('GET',KEYS[1])==ARGV[1]"));
  const goldieSlice = adminJs.slice(adminJs.indexOf('async function handleGoldieTick'));
  assert.equal(goldieSlice.includes("redisCmd('DEL', lockKey)"), false);
});
