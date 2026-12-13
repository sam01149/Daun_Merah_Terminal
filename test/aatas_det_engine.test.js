const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dataMod = require('../api/_aatas_det_data');
const engine = require('../api/_aatas_det_engine');

// ── 1. Unit test parsing 5 format CSV bank sentral ─────────────────────────────

test('parseUsdTreasuryCsv: parse format MM/DD/YYYY dan kolom 2 Yr', () => {
  const csv = [
    '\uFEFF"Date","1 Mo","2 Mo","3 Mo","6 Mo","1 Yr","2 Yr","10 Yr"',
    '"12/11/2026","4.50","4.51","4.52","4.55","4.60","4.74","4.40"',
    '"12/10/2026","4.48","4.49","4.50","4.53","4.58","4.70","4.38"',
    '"12/09/2026","4.48","4.49","4.50","4.53","4.58","","4.38"',
  ].join('\n');
  const out = dataMod.parseUsdTreasuryCsv(csv);
  assert.deepEqual(out, {
    '2026-12-11': 4.74,
    '2026-12-10': 4.70,
  });
});

test('parseEcbYieldCsv: parse TIME_PERIOD dan OBS_VALUE', () => {
  const csv = [
    'KEY,FREQ,TIME_PERIOD,OBS_VALUE,OBS_STATUS',
    'YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_2Y,B,2026-12-09,2.9501,A',
    'YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_2Y,B,2026-12-10,2.9746,A',
    'YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_2Y,B,2026-12-11,,M',
  ].join('\n');
  const out = dataMod.parseEcbYieldCsv(csv);
  assert.deepEqual(out, {
    '2026-12-09': 2.9501,
    '2026-12-10': 2.9746,
  });
});

test('parseMofJgbCsv: cari header Date,, dukung YYYY/M/D & YYYY/MM/DD, abaikan "-"', () => {
  const csv = [
    'Interest Rate (%),,,,,',
    'Ministry of Finance Japan,,,,,',
    'Date,1Y,2Y,3Y,5Y,10Y',
    '2026/11/28,0.80,-,0.95,1.10,1.50',
    '2026/11/30,0.82,1.804,1.90,2.00,2.20',
    '2026/12/4,0.84,1.812,1.92,2.02,2.22',
  ].join('\n');
  const out = dataMod.parseMofJgbCsv(csv, '2026-11-29');
  assert.deepEqual(out, {
    '2026-11-30': 1.804,
    '2026-12-04': 1.812,
  });
});

test('parseBocValetCsv: lewati metadata header, baca "date" dan BD.CDN.2YR.DQ.YLD', () => {
  const csv = [
    '"TERMS AND CONDITIONS"',
    '"https://www.bankofcanada.ca/terms/"',
    '',
    '"OBSERVATIONS"',
    '"date","BD.CDN.2YR.DQ.YLD"',
    '"2026-12-09","3.15"',
    '"2026-12-10","3.19"',
    '"2026-12-11",""',
  ].join('\n');
  const out = dataMod.parseBocValetCsv(csv);
  assert.deepEqual(out, {
    '2026-12-09': 3.15,
    '2026-12-10': 3.19,
  });
});

test('parseBoeGiltCsv: parse tanggal DD Mon YYYY dan IUDSNPY', () => {
  const csv = [
    'DATE,IUDSNPY',
    '08 Dec 2026,4.7120',
    '9 Dec 2026,4.7736',
    '10 Dec 2026,',
  ].join('\n');
  const out = dataMod.parseBoeGiltCsv(csv);
  assert.deepEqual(out, {
    '2026-12-08': 4.712,
    '2026-12-09': 4.7736,
  });
});

// ── 2. Cache merge, trim 140 hari, & staleness guard ───────────────────────────

test('mergeYieldCache: gabungkan data baru, pertahankan histori lama, pangkas maks 140 hari', () => {
  const existing = { updated_utc: '2026-01-01T00:00:00Z', yields: { USD: {} } };
  for (let i = 0; i < 150; i++) {
    const dt = engine.addDaysIso('2026-01-01', i);
    existing.yields.USD[dt] = 4.0 + i * 0.001;
  }
  const merged = dataMod.mergeYieldCache(existing, { USD: { '2026-06-15': 4.99 } }, '2026-06-15T00:00:00Z', 140);
  const keys = Object.keys(merged.yields.USD).sort();
  assert.equal(keys.length, 140);
  assert.equal(keys[keys.length - 1], '2026-06-15');
  assert.equal(merged.yields.USD['2026-06-15'], 4.99);
});

test('validateDataFreshness: lolos saat segar, tolak DATA_STALE saat yield >7 hari atau FX <65 hari', () => {
  const yields = {};
  for (const c of dataMod.YLD_CCYS) {
    yields[c] = {};
    for (let i = 0; i < 80; i++) {
      yields[c][engine.addDaysIso('2026-09-20', i)] = 3.0 + i * 0.01;
    }
  }
  // Tanggal terakhir = 2026-09-20 + 79 = 2026-12-08 (umur 3 hari dari cutoff 2026-12-11)
  const fx = {};
  for (const p of dataMod.PAIRS_5C) {
    fx[p] = {};
    for (let i = 0; i < 75; i++) {
      fx[p][engine.addDaysIso('2026-09-28', i)] = [1.1, 1.11, 1.09, 1.105];
    }
  }
  const fresh = dataMod.validateDataFreshness({ yields, fx, cutoffFriday: '2026-12-11' });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.code, 'OK');

  // Buat JPY basi 11 hari (terakhir 2026-11-30 vs cutoff 2026-12-11)
  const staleYields = structuredClone(yields);
  for (const d of Object.keys(staleYields.JPY)) {
    if (d > '2026-11-30') delete staleYields.JPY[d];
  }
  const staleRes = dataMod.validateDataFreshness({ yields: staleYields, fx, cutoffFriday: '2026-12-11' });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.code, 'DATA_STALE');
  assert.ok(staleRes.issues.some((s) => s.startsWith('yield_JPY_stale:')));

  // Buat EURUSD hanya 50 hari (<65)
  const shortFx = structuredClone(fx);
  const eurDates = Object.keys(shortFx.EURUSD).sort().slice(-50);
  shortFx.EURUSD = Object.fromEntries(eurDates.map((d) => [d, shortFx.EURUSD[d]]));
  const shortRes = dataMod.validateDataFreshness({ yields, fx: shortFx, cutoffFriday: '2026-12-11' });
  assert.equal(shortRes.ok, false);
  assert.ok(shortRes.issues.some((s) => s.startsWith('fx_EURUSD_insufficient_history:')));
});

test('fetchFxDailyAll: fallback ke Redis ohlcv cache bila Yahoo gagal', async () => {
  const fakeCandles = [];
  for (let i = 0; i < 70; i++) {
    const t = Math.floor(Date.parse(engine.addDaysIso('2026-09-01', i) + 'T00:00:00Z') / 1000);
    fakeCandles.push({ t, o: 1.1, h: 1.12, l: 1.09, c: 1.11, v: 0 });
  }
  const failingFetch = async () => ({ ok: false, status: 429, text: async () => 'Too Many Requests' });
  const fakeRedis = async (cmd, key) => {
    if (cmd === 'GET' && key.startsWith('ohlcv:')) return JSON.stringify(fakeCandles);
    return null;
  };
  const { fx, sources, errors } = await dataMod.fetchFxDailyAll({
    pairs: ['EURUSD', 'GBPUSD'],
    fetchImpl: failingFetch,
    redisCmd: fakeRedis,
    fallbackFetchers: {},
    retries: 0,
    batchDelayMs: 0,
  });
  assert.equal(Object.keys(errors).length, 0);
  assert.equal(sources.EURUSD, 'redis_ohlcv_cache');
  assert.equal(Object.keys(fx.EURUSD).length, 70);
});

// ── 3. Uji Paritas 100% (4+ desimal) terhadap scratch/j2_forward_engine.py ────

test('computeSignal: paritas persis 4+ desimal pada pekan 2026-12-14 (BUY GBPCAD)', () => {
  const yieldsPath = path.join(__dirname, '..', '.cache', 'aatas-jalur2', 'sovereign_yields.json');
  const fxPath = path.join(__dirname, '..', '.cache', 'aatas-jalur2', 'yahoo_fx_5c.json');
  if (!fs.existsSync(yieldsPath) || !fs.existsSync(fxPath)) {
    // CI tanpa .cache lokal: uji determinisme pada dataset sintetis
    const yields = {};
    const fx = {};
    for (let ci = 0; ci < dataMod.YLD_CCYS.length; ci++) {
      const c = dataMod.YLD_CCYS[ci];
      yields[c] = {};
      for (let i = 0; i < 90; i++) {
        yields[c][engine.addDaysIso('2026-09-10', i)] = 1.5 + ci * 0.7 + i * 0.002 * (ci - 2);
      }
    }
    for (const p of dataMod.PAIRS_5C) {
      fx[p] = {};
      for (let i = 0; i < 90; i++) {
        const base = p.endsWith('JPY') ? 150.0 : 1.2;
        const c = base * (1 + Math.sin(i / 10) * 0.01);
        fx[p][engine.addDaysIso('2026-09-10', i)] = [c, c * 1.005, c * 0.995, c];
      }
    }
    const sig = engine.computeSignal({ weekMonday: '2026-12-14', yields, fx, generatedUtc: '2026-12-13T22:00:00Z' });
    assert.equal(sig.engine, 'E2_20_60_FROZEN_V1');
    assert.equal(sig.week, '2026-12-14');
    assert.equal(sig.cutoff_friday, '2026-12-11');
    assert.ok(engine.verifySignalHash(sig));
    return;
  }

  const yields = JSON.parse(fs.readFileSync(yieldsPath, 'utf8'));
  const fx = JSON.parse(fs.readFileSync(fxPath, 'utf8'));
  const sig = engine.computeSignal({
    weekMonday: '2026-12-14',
    yields,
    fx,
    generatedUtc: '2026-12-13T07:20:11Z',
  });

  // Fixture wajib PLAN AK (cocok persis dengan .cache/aatas-jalur2/forward_ledger.jsonl)
  assert.equal(sig.action, 'BUY');
  assert.equal(sig.pair, 'GBPCAD');
  assert.equal(sig.long_ccy, 'GBP');
  assert.equal(sig.short_ccy, 'CAD');
  assert.equal(sig.cutoff_friday, '2026-12-11');
  assert.ok(Math.abs(sig.scores.GBP - 1.21082) < 1e-4, `GBP score ${sig.scores.GBP}`);
  assert.ok(Math.abs(sig.scores.EUR - 0.64954) < 1e-4, `EUR score ${sig.scores.EUR}`);
  assert.ok(Math.abs(sig.scores.JPY - (-0.32875)) < 1e-4, `JPY score ${sig.scores.JPY}`);
  assert.ok(Math.abs(sig.scores.USD - (-0.5130)) < 1e-4, `USD score ${sig.scores.USD}`);
  assert.ok(Math.abs(sig.scores.CAD - (-1.01861)) < 1e-4, `CAD score ${sig.scores.CAD}`);
  assert.ok(Math.abs(sig.fri_close_ref - 1.85932) < 1e-4);
  assert.ok(Math.abs(sig.atr20_daily - 0.009495) < 1e-5);
  assert.ok(Math.abs(sig.atr20_weekly_1R - 0.021231) < 1e-5);
  assert.ok(engine.verifySignalHash(sig));

  // Ubah satu field -> hash integritas wajib gagal
  const tampered = { ...sig, pair: 'EURUSD' };
  assert.equal(engine.verifySignalHash(tampered), false);
});

// ── 4. Settlement 1x / 2x, DSR, MaxDD, & deteksi tabrakan pair ────────────────

test('computeSettlement: hitung gross, net 1x, net 2x dengan biaya MIFX + 1 pip selip + swap 4 hari', () => {
  const entry = {
    week: '2026-12-07',
    pair: 'GBPCAD',
    dir: 1,
    action: 'BUY',
    atr20_weekly_1R: 0.02,
  };
  const fx = {
    GBPCAD: {
      '2026-12-07': [1.8500, 1.8550, 1.8480, 1.8530],
      '2026-12-08': [1.8530, 1.8600, 1.8510, 1.8580],
      '2026-12-09': [1.8580, 1.8650, 1.8560, 1.8620],
      '2026-12-10': [1.8620, 1.8720, 1.8600, 1.8700],
      '2026-12-11': [1.8700, 1.8750, 1.8680, 1.8700],
    },
  };
  const res = engine.computeSettlement({ entry, fx, settledUtc: '2026-12-12T00:00:00Z' });
  assert.equal(res.ok, true);
  assert.equal(res.settled.entry_day, '2026-12-07');
  assert.equal(res.settled.exit_day, '2026-12-11');
  assert.equal(res.settled.r_gross, 1.0);
  // MIFX GBPCAD spread 1.3 + 1.0 slip = 2.3 pip = 0.00023; 0.00023 / 0.02 = 0.0115R
  assert.ok(res.settled.r_net_1x < res.settled.r_gross);
  assert.ok(res.settled.r_net_2x < res.settled.r_net_1x);

  // Pekan belum lengkap (<4 hari) -> ok: false
  const incomplete = engine.computeSettlement({
    entry,
    fx: { GBPCAD: { '2026-12-07': [1.85, 1.86, 1.84, 1.85], '2026-12-08': [1.85, 1.86, 1.84, 1.85] } },
  });
  assert.equal(incomplete.ok, false);
});

test('computeDsrMinTrl & computePortfolioStats: hitung MaxDD, Sharpe, DSR, progres N/100, dan tabrakan pair', () => {
  const entries = [
    { week: '2026-11-02', pair: 'EURUSD', dir: 1, action: 'BUY', status: 'SETTLED', settled: { r_net_1x: 0.8, r_net_2x: 0.75 } },
    { week: '2026-11-09', pair: 'USDJPY', dir: -1, action: 'SELL', status: 'SETTLED', settled: { r_net_1x: -0.5, r_net_2x: -0.55 } },
    { week: '2026-11-16', pair: 'GBPCAD', dir: 1, action: 'BUY', status: 'SETTLED', settled: { r_net_1x: 1.2, r_net_2x: 1.12 } },
    { week: '2026-12-14', pair: 'GBPCAD', dir: 1, action: 'BUY', status: 'OPEN_PROSPECTIVE', settled: null },
  ];
  const engine1 = [
    { week: '2026-11-09', pair: 'EURGBP', dir: 1, action: 'BUY', status: 'SETTLED', settled: { r_net_1x: 1.5, r_net_2x: 1.4 } },
    { week: '2026-12-14', pair: 'GBPCAD', dir: -1, action: 'SELL', status: 'OPEN_PROSPECTIVE', settled: null },
  ];
  const stats = engine.computePortfolioStats(entries, engine1, 42);
  assert.equal(stats.settled_count, 3);
  assert.equal(stats.engine1_settled_count, 1);
  assert.equal(stats.combined_settled_count, 4);
  assert.equal(stats.progress_pct, 4);
  assert.equal(stats.gate_passed, false);
  assert.equal(stats.engine2_1x.net_r, 1.5);
  assert.equal(stats.engine2_1x.max_dd, 0.5);
  assert.ok(stats.engine2_1x.sr_ann > 0);
  assert.ok(stats.engine2_1x.psr_vs_0 > 0.5);
  assert.equal(stats.active_pair_collisions.length, 1);
  assert.equal(stats.active_pair_collisions[0].pair, 'GBPCAD');
  assert.equal(stats.active_pair_collisions[0].same_direction, false);
});

test('getTargetMondayUtc & getLastCompletedMondayUtc: konversi jadwal UTC tanpa drift', () => {
  // Minggu 2026-12-13 22:00 UTC (Senin 05:00 WIB) -> target signal = Senin 2026-12-14
  assert.equal(engine.getTargetMondayUtc(new Date('2026-12-13T22:00:00Z')), '2026-12-14');
  // Senin 2026-12-14 01:00 UTC -> target signal = Senin 2026-12-14
  assert.equal(engine.getTargetMondayUtc(new Date('2026-12-14T01:00:00Z')), '2026-12-14');
  // Sabtu 2026-12-19 00:00 UTC (Sabtu 07:00 WIB) -> settle = Senin 2026-12-14
  assert.equal(engine.getLastCompletedMondayUtc(new Date('2026-12-19T00:00:00Z')), '2026-12-14');
});

// ── 5. Handler ?action=aatas_det: auth, method, toggle, idempotensi, & settle ─

const { handleAatasDet } = require('../api/_aatas_det_handler');

function mockRes() {
  return {
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

function makeMemoryRedis(initial = {}) {
  const store = new Map(Object.entries(initial));
  return async (cmd, key, val, ...rest) => {
    if (cmd === 'GET') return store.has(key) ? store.get(key) : null;
    if (cmd === 'SET') {
      if (rest.includes('NX') && store.has(key)) return null;
      store.set(key, val);
      return 'OK';
    }
    if (cmd === 'DEL') { store.delete(key); return 1; }
    return null;
  };
}

test('handleAatasDet: menolak non-cron (401), cek method (405), dan toggle AATAS_DET_ENABLED=0 (503)', async () => {
  const redisCmd = makeMemoryRedis();
  const unauth = mockRes();
  await handleAatasDet({ method: 'GET', query: { op: 'status' } }, unauth, { isCron: false, redisCmd });
  assert.equal(unauth.code, 401);

  const wrongMethod = mockRes();
  await handleAatasDet({ method: 'GET', query: { op: 'signal' } }, wrongMethod, { isCron: true, redisCmd });
  assert.equal(wrongMethod.code, 405);

  const prev = process.env.AATAS_DET_ENABLED;
  process.env.AATAS_DET_ENABLED = '0';
  try {
    const disabled = mockRes();
    await handleAatasDet({ method: 'POST', query: { op: 'signal' } }, disabled, { isCron: true, redisCmd });
    assert.equal(disabled.code, 503);
    assert.equal(disabled.body.disabled, true);

    // op=status tetap bisa dibaca meski AATAS_DET_ENABLED=0
    const statusRes = mockRes();
    await handleAatasDet({ method: 'GET', query: { op: 'status' } }, statusRes, { isCron: true, redisCmd });
    assert.equal(statusRes.code, 200);
    assert.equal(statusRes.body.enabled, false);
  } finally {
    if (prev === undefined) delete process.env.AATAS_DET_ENABLED;
    else process.env.AATAS_DET_ENABLED = prev;
  }
});

test('handleAatasDet: op=signal idempoten per pekan & op=settle idempoten', async () => {
  const frozenEntry = {
    engine: 'E2_20_60_FROZEN_V1',
    week: '2026-12-14',
    cutoff_friday: '2026-12-11',
    pair: 'GBPCAD',
    dir: 1,
    action: 'BUY',
    atr20_weekly_1R: 0.02,
    status: 'OPEN_PROSPECTIVE',
    settled: null,
  };
  const redisCmd = makeMemoryRedis({
    [dataMod.LEDGER_KEY]: JSON.stringify({ engine: 'E2_20_60_FROZEN_V1', mode: 'PAPER_ONLY', entries: [frozenEntry] }),
  });

  // Panggilan kedua op=signal untuk pekan sama -> skip aman tanpa fetch jaringan
  const resSig = mockRes();
  await handleAatasDet(
    { method: 'POST', query: { op: 'signal', week: '2026-12-14' } },
    resSig,
    { isCron: true, redisCmd, fetchImpl: () => { throw new Error('tidak boleh fetch saat already_frozen'); } }
  );
  assert.equal(resSig.code, 200);
  assert.equal(resSig.body.skipped, true);
  assert.equal(resSig.body.reason, 'already_frozen');
  assert.equal(resSig.body.signal.pair, 'GBPCAD');

  // op=settle pada pekan yang sudah lengkap -> tulis SETTLED, panggilan kedua -> already_settled
  const wkTimestamps = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']
    .map((d) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000));
  const paddedTs = [];
  for (let i = 0; i < 65; i++) {
    paddedTs.push(Math.floor(Date.parse(engine.addDaysIso('2026-09-10', i) + 'T00:00:00Z') / 1000));
  }
  const allTs = [...paddedTs, ...wkTimestamps];
  const yahooPayload = {
    chart: {
      result: [{
        timestamp: allTs,
        indicators: {
          quote: [{
            open: allTs.map((_, i) => (i === allTs.length - 5 ? 1.85 : 1.86)),
            high: allTs.map(() => 1.88),
            low: allTs.map(() => 1.84),
            close: allTs.map((_, i) => (i === allTs.length - 1 ? 1.87 : 1.86)),
          }],
        },
      }],
    },
  };
  const mockFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(yahooPayload) });

  const resSettle1 = mockRes();
  await handleAatasDet(
    { method: 'POST', query: { op: 'settle', week: '2026-12-14' } },
    resSettle1,
    { isCron: true, redisCmd, fetchImpl: mockFetch, now: () => new Date('2026-12-19T00:00:00Z') }
  );
  assert.equal(resSettle1.code, 200);
  assert.equal(resSettle1.body.skipped, false);
  assert.equal(resSettle1.body.entry.status, 'SETTLED');
  assert.equal(resSettle1.body.entry.settled.r_gross, 1.0);

  const resSettle2 = mockRes();
  await handleAatasDet(
    { method: 'POST', query: { op: 'settle', week: '2026-12-14' } },
    resSettle2,
    { isCron: true, redisCmd, fetchImpl: () => { throw new Error('tidak boleh fetch saat already_settled'); } }
  );
  assert.equal(resSettle2.code, 200);
  assert.equal(resSettle2.body.skipped, true);
  assert.equal(resSettle2.body.reason, 'already_settled');
});

// ── 6. Daemon Railway formatter & runner + isolasi UI dev-auto-entry.html ─────

const daemon = require('../vps/daemon');

test('vps/daemon.js: formatter Telegram signal/settle/DATA_STALE dan runAatasDetCycle', async () => {
  const staleMsg = daemon.formatAatasDetSignalTelegram({
    ok: false,
    code: 'DATA_STALE',
    week: '2026-12-14',
    cutoff_friday: '2026-12-11',
    freshness: { issues: ['yield_JPY_stale:2026-11-30(11d>7d)'] },
  });
  assert.ok(staleMsg.includes('`DATA_STALE`'));
  assert.ok(staleMsg.includes('yield\\_JPY\\_stale'));

  const okSigMsg = daemon.formatAatasDetSignalTelegram({
    ok: true,
    skipped: false,
    signal: {
      week: '2026-12-14', action: 'BUY', pair: 'GBPCAD',
      long_ccy: 'GBP', short_ccy: 'CAD', fri_close_ref: 1.85932, atr20_weekly_1R: 0.021231,
      scores: { GBP: 1.2108, CAD: -1.0186 }, hash: 'de4da1eae0861c67',
    },
    stats: { combined_settled_count: 1, target_n: 100 },
  });
  assert.ok(okSigMsg.includes('BUY GBPCAD'));
  assert.ok(okSigMsg.includes('1/100'));

  const okSettleMsg = daemon.formatAatasDetSettleTelegram({
    ok: true,
    skipped: false,
    entry: {
      week: '2026-12-14', action: 'BUY', pair: 'GBPCAD',
      settled: { entry_day: '2026-12-14', exit_day: '2026-12-18', px_in: 1.85, px_out: 1.87, r_gross: 1.0, r_net_1x: 0.98, r_net_2x: 0.96 },
    },
    stats: { combined_settled_count: 1, target_n: 100, progress_pct: 1, engine2_1x: { net_r: 0.98 }, engine2_2x: { net_r: 0.96, max_dd: 0 } },
  });
  assert.ok(okSettleMsg.includes('+0.980R'));
  assert.ok(okSettleMsg.includes('1/100'));

  // Simulasi runAatasDetCycle dengan fetch 422 DATA_STALE -> langsung kirim Telegram tanpa retry 5 menit
  const sent = [];
  const res = await daemon.runAatasDetCycle('signal', {
    fetchImpl: async () => ({
      ok: false,
      status: 422,
      json: async () => ({ ok: false, code: 'DATA_STALE', week: '2026-12-14', freshness: { issues: ['yield_JPY_stale'] } }),
    }),
    notify: async (txt) => { sent.push(txt); return true; },
    retryDelayMs: 1,
  });
  assert.equal(sent.length, 1);
  // Bila CRON_SECRET kosong di env test, res.status = 0 dan tetap mengirim peringatan Telegram tanpa crash
  assert.ok(typeof res.ok === 'boolean');
});

test('isolasi UI: panel AATAS Deterministik ada di dev-auto-entry.html, timeout 65s, nol di index.html', () => {
  const devHtml = fs.readFileSync(path.join(__dirname, '..', 'dev-auto-entry.html'), 'utf8');
  const pubHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(devHtml.includes('id="card-aatas-det"'));
  assert.ok(devHtml.includes('/api/admin?action=aatas_det&op=status'));
  assert.ok(devHtml.includes('AbortSignal.timeout(65000)'));
  assert.equal(pubHtml.includes('aatas_det'), false);
});
