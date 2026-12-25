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

test('dev-auto-entry.html: memuat panel Kripto TRINITY (tanpa PAXG)', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'dev-auto-entry.html'), 'utf8');
  assert.ok(html.includes('aatasCryptoSummary'));
  assert.ok(html.includes('/api/admin?action=crypto_trinity&op=status'));
  assert.ok(html.includes('CRYPTONIAN_G1') || html.includes('Cryptonian G1'));
  assert.ok(html.includes('Anchor O1'));
  assert.ok(html.includes('PAXG'));
});
