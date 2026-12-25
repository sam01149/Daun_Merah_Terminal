const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ct = require('../api/_crypto_trinity');

function makeMockRedis() {
  const store = new Map();
  return async function redisCmd(cmd, ...args) {
    const c = String(cmd).toUpperCase();
    if (c === 'GET') return store.has(args[0]) ? store.get(args[0]) : null;
    if (c === 'SET') {
      const [key, val, opt1] = args;
      if (opt1 === 'NX' && store.has(key)) return null;
      store.set(key, String(val));
      return 'OK';
    }
    if (c === 'DEL') {
      const existed = store.delete(args[0]);
      return existed ? 1 : 0;
    }
    if (c === 'EVAL') {
      // Lua lock release check
      const key = args[2];
      const token = args[3];
      if (store.get(key) === token) {
        store.delete(key);
        return 1;
      }
      return 0;
    }
    return null;
  };
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
  };
}

function makeSignedSignal(overrides = {}) {
  const base = {
    schema_version: '1.0',
    source: 'Daun_Merah_Crypto',
    portfolio: ct.PORTFOLIO_ID,
    mode: 'PAPER_ONLY',
    engine: 'CRYPTONIAN_G1',
    signal_id: 'tri_20261225_G1_BTCUSDT',
    symbol: 'BTCUSDT',
    venue: 'BINANCE_USDM_PERP',
    side: 'BUY',
    entry: 95000,
    sl: 91200,
    bep: 96900,
    tp: null,
    weight: 0.35,
    funding_apr_7d: null,
    timestamp_utc: '2026-12-25T12:00:00Z',
    status: 'OPEN_PROSPECTIVE',
    settled: null,
    ...overrides,
  };
  base.hash = ct.computeSignalHash(base);
  return base;
}

test('validateTrinitySignal: terima CRYPTONIAN_G1 dan ANCHOR_O1_CARRY valid', () => {
  const g1 = ct.validateTrinitySignal(makeSignedSignal());
  assert.equal(g1.ok, true);
  assert.equal(g1.signal.mode, 'PAPER_ONLY');
  assert.equal(g1.signal.engine, 'CRYPTONIAN_G1');

  const anchor = ct.validateTrinitySignal(makeSignedSignal({
    engine: 'ANCHOR_O1_CARRY',
    signal_id: 'tri_20261225_O1_ETHUSDT',
    symbol: 'ETHUSDT',
    venue: 'BINANCE_DELTA_NEUTRAL',
    side: 'LONG_SPOT_SHORT_PERP',
    entry: 3400,
    sl: null,
    bep: null,
    weight: 0.40,
    funding_apr_7d: 14.5,
  }));
  assert.equal(anchor.ok, true);
  assert.equal(anchor.signal.engine, 'ANCHOR_O1_CARRY');
  assert.equal(anchor.signal.funding_apr_7d, 14.5);
});

test('validateTrinitySignal: tolak PAXG/emas kripto, SL hilang, weight > 1, hash diubah', () => {
  const paxgEng = ct.validateTrinitySignal(makeSignedSignal({ engine: 'PAXG_SPOT', symbol: 'PAXGUSDT' }));
  assert.equal(paxgEng.ok, false);
  assert.equal(paxgEng.reason, 'paxg_excluded_goldie_owns_gold');

  const paxgSym = ct.validateTrinitySignal(makeSignedSignal({ engine: 'CRYPTONIAN_G1', symbol: 'PAXGUSDT' }));
  assert.equal(paxgSym.ok, false);
  assert.equal(paxgSym.reason, 'paxg_excluded_goldie_owns_gold');

  const noSl = ct.validateTrinitySignal(makeSignedSignal({ sl: null }));
  assert.equal(noSl.ok, false);
  assert.equal(noSl.reason, 'missing_hard_sl');

  const badSlDir = ct.validateTrinitySignal(makeSignedSignal({ side: 'BUY', entry: 95000, sl: 96000 }));
  assert.equal(badSlDir.ok, false);
  assert.equal(badSlDir.reason, 'invalid_sl_direction');

  const overCash = ct.validateTrinitySignal(makeSignedSignal({ weight: 1.25 }));
  assert.equal(overCash.ok, false);
  assert.equal(overCash.reason, 'invalid_weight');

  const badSideAnchor = ct.validateTrinitySignal(makeSignedSignal({
    engine: 'ANCHOR_O1_CARRY',
    side: 'BUY',
    sl: null,
  }));
  assert.equal(badSideAnchor.ok, false);
  assert.equal(badSideAnchor.reason, 'invalid_side');

  const tampered = makeSignedSignal();
  tampered.weight = 0.99;
  const hashFail = ct.validateTrinitySignal(tampered);
  assert.equal(hashFail.ok, false);
  assert.equal(hashFail.reason, 'hash_mismatch');
});

test('handleCryptoTrinity: auth 401, ingest idempoten, settle, stats, seed_paper, dan Telegram [KRIPTO | ...]', async () => {
  const redisCmd = makeMockRedis();
  const sentMessages = [];
  const sendTelegram = async (text) => { sentMessages.push(text); };

  // Auth 401
  const r401 = makeRes();
  await ct.handleCryptoTrinity({ method: 'GET', query: { op: 'status' } }, r401, { isCron: false, redisCmd });
  assert.equal(r401.statusCode, 401);

  // Ingest G1 + notify
  const g1Sig = makeSignedSignal({ mode: 'LIVE_TRY_OVERRIDE' });
  const rIng = makeRes();
  await ct.handleCryptoTrinity(
    { method: 'POST', query: { op: 'ingest', notify: '1' }, body: g1Sig },
    rIng,
    { isCron: true, redisCmd, sendTelegram }
  );
  assert.equal(rIng.statusCode, 200);
  assert.equal(rIng.body.signal.mode, 'PAPER_ONLY'); // tidak bisa di-override ke live
  assert.equal(sentMessages.length, 1);
  assert.ok(sentMessages[0].includes('[KRIPTO | CRYPTONIAN G1]'));
  assert.ok(sentMessages[0].includes('Mode: PAPER_ONLY'));

  // Duplicate ingest idempoten
  const rDup = makeRes();
  await ct.handleCryptoTrinity(
    { method: 'POST', query: { op: 'ingest', notify: '1' }, body: g1Sig },
    rDup,
    { isCron: true, redisCmd, sendTelegram }
  );
  assert.equal(rDup.statusCode, 200);
  assert.equal(rDup.body.skipped, true);
  assert.equal(rDup.body.reason, 'already_ingested');
  assert.equal(sentMessages.length, 1);

  // Ingest Anchor O1 + notify
  const o1Sig = makeSignedSignal({
    engine: 'ANCHOR_O1_CARRY',
    signal_id: 'tri_20261225_O1_SOLUSDT',
    symbol: 'SOLUSDT',
    venue: 'BINANCE_DELTA_NEUTRAL',
    side: 'LONG_SPOT_SHORT_PERP',
    entry: 190,
    sl: null,
    bep: null,
    weight: 0.45,
    funding_apr_7d: 18.2,
  });
  const rIng2 = makeRes();
  await ct.handleCryptoTrinity(
    { method: 'POST', query: { op: 'ingest', notify: '1' }, body: o1Sig },
    rIng2,
    { isCron: true, redisCmd, sendTelegram }
  );
  assert.equal(rIng2.statusCode, 200);
  assert.equal(sentMessages.length, 2);
  assert.ok(sentMessages[1].includes('[KRIPTO | ANCHOR O1]'));

  // Settle G1 + notify
  const rSettle = makeRes();
  await ct.handleCryptoTrinity(
    {
      method: 'POST',
      query: { op: 'settle', notify: '1' },
      body: {
        signal_id: g1Sig.signal_id,
        exit_px: 98500,
        exit_reason: 'weekly_rebalance',
        net_pct_maker: 3.55,
        net_pct_stress_2x: 3.25,
      },
    },
    rSettle,
    { isCron: true, redisCmd, sendTelegram }
  );
  assert.equal(rSettle.statusCode, 200);
  assert.equal(rSettle.body.stats.settled_count, 1);
  assert.equal(rSettle.body.stats.net_pct_stress_2x, 3.25);
  assert.equal(rSettle.body.stats.win_rate_2x, 100);
  assert.equal(sentMessages.length, 3);
  assert.ok(sentMessages[2].includes('[KRIPTO | CRYPTONIAN G1] Sinyal Selesai'));

  // Seed paper nyata dari signals.csv (2026-12-14 LINKUSDT)
  const rSeed = makeRes();
  await ct.handleCryptoTrinity(
    { method: 'POST', query: { op: 'seed_paper' } },
    rSeed,
    { isCron: true, redisCmd }
  );
  assert.equal(rSeed.statusCode, 200);
  assert.equal(rSeed.body.added_count, 1);
  assert.equal(rSeed.body.added[0].symbol, 'LINKUSDT');

  // Status read-only
  const rStat = makeRes();
  await ct.handleCryptoTrinity(
    { method: 'GET', query: { op: 'status' } },
    rStat,
    { isCron: true, redisCmd }
  );
  assert.equal(rStat.statusCode, 200);
  assert.equal(rStat.body.paxg_excluded, true);
  assert.equal(rStat.body.stats.open_count, 2); // Anchor O1 + LINKUSDT
  assert.equal(rStat.body.stats.settled_count, 1);
  assert.equal(rStat.body.stats.cash_cap_ok, true);
  assert.ok(rStat.body.priors.engines.CRYPTONIAN_G1);
  assert.ok(rStat.body.priors.engines.ANCHOR_O1_CARRY);
});

test('dev-auto-entry.html: memuat panel Kripto TRINITY (tanpa PAXG) & chart posisi kripto', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'dev-auto-entry.html'), 'utf8');
  assert.ok(html.includes('aatasCryptoSummary'));
  assert.ok(html.includes('/api/admin?action=crypto_trinity&op=status'));
  assert.ok(html.includes('CRYPTONIAN_G1') || html.includes('Cryptonian G1'));
  assert.ok(html.includes('Anchor O1'));
  assert.ok(html.includes('PAXG'));
  assert.ok(html.includes('fetchBinanceCryptoCandles'));
  assert.ok(html.includes('isCryptoChartSymbol'));
  assert.ok(html.includes('chartAssetFilter'));
  assert.ok(html.includes('chart-group-header'));
});

test('evaluateTrinityTick: BEP move, hard SL settle, rem BTC harian, dan alert funding Anchor', () => {
  const g1Buy = makeSignedSignal({
    signal_id: 'tri_tick_g1_bep',
    symbol: 'BTCUSDT',
    side: 'BUY',
    entry: 50000,
    sl: 48000,
    bep: 51000,
    weight: 0.30,
  });
  const o1 = makeSignedSignal({
    engine: 'ANCHOR_O1_CARRY',
    signal_id: 'tri_tick_o1_lowfund',
    symbol: 'ETHUSDT',
    venue: 'BINANCE_DELTA_NEUTRAL',
    side: 'LONG_SPOT_SHORT_PERP',
    entry: 3000,
    sl: null,
    bep: null,
    weight: 0.30,
    funding_apr_7d: 12.0,
  });

  // Tick 1: BTC naik ke 51200 -> BEP terpicu, SL digeser ke 50000; ETH funding turun ke 1.2%/th -> alert
  const t1 = ct.evaluateTrinityTick({
    ledger: { entries: [g1Buy, o1] },
    state: {},
    liveSpot: { prices: { BTCUSDT: 51200, ETHUSDT: 3010 }, btc_price: 51200, btc_sma100: 50000, btc_kill_level: 49250 },
    fundingApr: { ETHUSDT: 1.2 },
    fundingSource: 'hyperliquid',
    nowIso: '2026-12-25T14:00:00Z',
  });
  assert.equal(t1.bep_move_count, 1);
  assert.equal(t1.closed_count, 0);
  const moved = t1.ledger.entries.find((e) => e.signal_id === 'tri_tick_g1_bep');
  assert.equal(moved.sl, 50000);
  assert.equal(moved.bep_triggered, true);
  assert.ok(t1.messages.some((m) => m.includes('Geser BEP')));
  assert.ok(t1.messages.some((m) => m.includes('Funding Rendah')));

  // Tick 2: BTC turun ke 49000 -> kena BEP SL (50000) -> auto-settled
  const t2 = ct.evaluateTrinityTick({
    ledger: t1.ledger,
    state: t1.state,
    liveSpot: { prices: { BTCUSDT: 49000, ETHUSDT: 3000 }, btc_price: 49000, btc_sma100: 50000, btc_kill_level: 49250 },
    fundingApr: { ETHUSDT: 1.0 },
    fundingSource: 'hyperliquid',
    nowIso: '2026-12-25T14:05:00Z',
  });
  assert.equal(t2.closed_count, 1);
  const settled = t2.ledger.entries.find((e) => e.signal_id === 'tri_tick_g1_bep');
  assert.equal(settled.status, 'SETTLED');
  assert.equal(settled.settled.exit_reason, 'bep_sl_hit');
  // Tidak kirim ulang warning funding di hari UTC sama (dedup)
  assert.equal(t2.messages.filter((m) => m.includes('Funding Rendah')).length, 0);
});

test('fetchLiveFundingApr: fallback otomatis ke Hyperliquid saat Binance fapi gagal', async () => {
  const mockFetch = async (url) => {
    if (url.includes('fapi.binance.com')) throw new Error('geo blocked');
    if (url.includes('api.hyperliquid.xyz')) {
      return {
        ok: true,
        async json() {
          return [
            { universe: [{ name: 'BTC' }, { name: 'ETH' }] },
            [{ funding: '0.00002' }, { funding: '0.00005' }],
          ];
        },
      };
    }
    return { ok: false };
  };
  const res = await ct.fetchLiveFundingApr(['BTCUSDT', 'ETHUSDT'], { fetchImpl: mockFetch });
  assert.equal(res.source, 'hyperliquid');
  assert.ok(res.fundingApr.BTCUSDT > 0);
  assert.ok(res.fundingApr.ETHUSDT > res.fundingApr.BTCUSDT);
});

test('scanTrinitySignals: hasilkan sinyal CRYPTONIAN_G1 dan ANCHOR_O1_CARRY valid dalam batas kas <= 100%', async () => {
  const mkKlines = (start, step, n = 105) =>
    Array.from({ length: n }, (_, i) => {
      const c = start + step * i;
      return [i * 86400000, String(c - 1), String(c + 2), String(c - 2), String(c)];
    });
  const mockFetch = async (url) => {
    if (url.includes('fapi.binance.com')) throw new Error('blocked');
    if (url.includes('api.hyperliquid.xyz')) {
      return {
        ok: true,
        async json() {
          return [
            { universe: [{ name: 'BTC' }, { name: 'ETH' }, { name: 'SOL' }, { name: 'LINK' }] },
            [
              { funding: '0.00001' }, // ~8.76%
              { funding: '0.00003' }, // ~26.28% -> O1 carry!
              { funding: '0.000005' }, // ~4.38%
              { funding: '0.00000' }, // 0%
            ],
          ];
        },
      };
    }
    if (url.includes('stablecoins.llama.fi')) {
      const arr = Array.from({ length: 35 }, (_, i) => ({
        date: i,
        totalCirculatingUSD: { peggedUSD: 100000000000 + i * 10000000 },
      }));
      return { ok: true, async json() { return arr; } };
    }
    if (url.includes('symbol=BTCUSDT')) return { ok: true, async json() { return mkKlines(60000, -100); } };
    if (url.includes('symbol=ETHUSDT')) return { ok: true, async json() { return mkKlines(3000, -5); } };
    if (url.includes('symbol=SOLUSDT')) return { ok: true, async json() { return mkKlines(200, -1); } };
    if (url.includes('symbol=LINKUSDT')) return { ok: true, async json() { return mkKlines(20, -0.1); } };
    return { ok: false };
  };

  const res = await ct.scanTrinitySignals({
    fetchImpl: mockFetch,
    nowIso: '2026-12-25T14:00:00Z',
    existingEntries: [],
  });
  assert.equal(res.ok, true);
  assert.equal(res.funding_source, 'hyperliquid');
  assert.ok(res.candidates.length >= 2);
  const g1 = res.candidates.find((c) => c.engine === 'CRYPTONIAN_G1');
  const o1 = res.candidates.find((c) => c.engine === 'ANCHOR_O1_CARRY');
  assert.ok(g1 && g1.sl != null);
  assert.ok(o1 && o1.side === 'LONG_SPOT_SHORT_PERP' && o1.funding_apr_7d > 10);
  const totalWt = res.candidates.reduce((a, c) => a + c.weight, 0);
  assert.ok(totalWt <= 1.0);
});

test('handleCryptoTrinity op=klines: proxy candle Binance Vision ke format {t,o,h,l,c}', async () => {
  const redisCmd = makeMockRedis();
  const mockFetch = async () => ({
    ok: true,
    async json() {
      return [
        [1798070400000, '2.20', '2.30', '2.15', '2.25'],
        [1798074000000, '2.25', '2.28', '2.22', '2.247'],
      ];
    },
  });
  const r = makeRes();
  await ct.handleCryptoTrinity(
    { method: 'GET', query: { op: 'klines', symbol: 'NEARUSDT', tf: '1h' } },
    r,
    { isCron: true, redisCmd, fetchImpl: mockFetch }
  );
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.symbol, 'NEARUSDT');
  assert.equal(r.body.candles.length, 2);
  assert.deepEqual(r.body.candles[0], { t: 1798070400, o: 2.2, h: 2.3, l: 2.15, c: 2.25 });
});
