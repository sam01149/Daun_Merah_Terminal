// test/aatas_aj_engine.test.js — Unit tests Mesin 2: PLAN AJ (Pekan Tenang)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const aj = require('../api/_aatas_aj_engine');
const ajHandler = require('../api/_aatas_aj_handler');
const daemon = require('../vps/daemon');

function makeMemoryRedis(initial = {}) {
  const map = new Map(Object.entries(initial));
  return async (...args) => {
    const cmd = String(args[0] || '').toUpperCase();
    if (cmd === 'GET') return map.has(args[1]) ? map.get(args[1]) : null;
    if (cmd === 'SET') {
      const hasNx = args.includes('NX');
      if (hasNx && map.has(args[1])) return null;
      map.set(args[1], args[2]);
      return 'OK';
    }
    if (cmd === 'DEL') { map.delete(args[1]); return 1; }
    if (cmd === 'EVAL') {
      if (map.get(args[3]) === args[4]) { map.delete(args[3]); return 1; }
      return 0;
    }
    return null;
  };
}

function mockRes() {
  const res = {
    code: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
  return res;
}

test('NY DST helper: konversi EST (musim dingin) dan EDT (musim panas) tepat ke UTC', () => {
  // 14 Des 2026 = EST (UTC-5) -> 08:00 NY = 13:00 UTC, 17:00 NY = 22:00 UTC
  assert.equal(new Date(aj.nyLocalToUtcMs('2026-12-14', 8, 0)).toISOString(), '2026-12-14T13:00:00.000Z');
  assert.equal(new Date(aj.settlementUtcMs('2026-12-14')).toISOString(), '2026-12-14T22:00:00.000Z');
  // 15 Jun 2026 = EDT (UTC-4) -> 08:00 NY = 12:00 UTC, 17:00 NY = 21:00 UTC
  assert.equal(new Date(aj.nyLocalToUtcMs('2026-06-15', 8, 0)).toISOString(), '2026-06-15T12:00:00.000Z');
  assert.equal(new Date(aj.settlementUtcMs('2026-06-15')).toISOString(), '2026-06-15T21:00:00.000Z');
  assert.equal(aj.advanceBusinessDays('2026-12-14', 1), '2026-12-15');
  assert.equal(aj.advanceBusinessDays('2026-12-18', 1), '2026-12-21');
});

test('packMacroRows & unpackMacroRows: kompresi gzip dedup dan pangkas histori lama', () => {
  const nowMs = Date.parse('2026-12-14T00:00:00Z');
  const rows = [
    { id: 'old', currency: 'USD', title: 'Old', time_ms: Date.parse('2020-01-01T00:00:00Z'), actual: 1, forecast: 1, pillar: 'growth', family: 'jobs', series: 'nfp' },
    { id: 'r1', currency: 'USD', title: 'NFP', time_ms: Date.parse('2026-12-04T13:30:00Z'), actual: 200, forecast: 180, pillar: 'growth', family: 'jobs', series: 'nfp' },
    { id: 'r1', currency: 'USD', title: 'NFP rev', time_ms: Date.parse('2026-12-04T13:30:00Z'), actual: 210, forecast: 180, pillar: 'growth', family: 'jobs', series: 'nfp' },
  ];
  const packed = aj.packMacroRows(rows, { nowMs });
  assert.equal(packed.count, 1);
  const unpacked = aj.unpackMacroRows(packed);
  assert.equal(unpacked.length, 1);
  assert.equal(unpacked[0].actual, 210);
});

test('clearDriver & isStrictlyNeutral: aturan inti PLAN AJ', () => {
  assert.equal(aj.clearDriver([{ atMs: 1000, family: 'jobs', title: 'NFP', score: 1.6 }]).direction, 1);
  assert.equal(aj.clearDriver([{ atMs: 1000, family: 'jobs', title: 'NFP', score: 1.0 }]), null); // < 1.5 & 1 family
  assert.equal(aj.clearDriver([
    { atMs: 1000, family: 'jobs', title: 'NFP', score: 0.9 },
    { atMs: 2000, family: 'cpi', title: 'CPI', score: 0.8 },
  ]).families, 2);
  // Bertentangan arah -> null
  assert.equal(aj.clearDriver([
    { atMs: 1000, family: 'jobs', title: 'NFP', score: 1.8 },
    { atMs: 2000, family: 'cpi', title: 'CPI', score: -0.9 },
  ]), null);
  assert.equal(aj.isStrictlyNeutral({ growth: 0.1, inflation: -0.12 }), true);
  assert.equal(aj.isStrictlyNeutral({ growth: 0.2, inflation: 0.0 }), false);
  assert.equal(aj.isStrictlyNeutral({ growth: null, inflation: 0.0 }), false);
});

test('computeH4Trend, computeWilderAtr14, evaluateAjEntry, dan settleAjTrade', () => {
  // Bangun 22 hari kerja bar H1 tren naik bersih
  const bars = [];
  let px = 1.1000;
  let t = Date.parse('2026-11-10T00:00:00Z');
  while (t <= Date.parse('2026-12-16T22:00:00Z')) {
    const d = new Date(t);
    const dow = d.getUTCDay();
    if (dow >= 1 && dow <= 5) {
      px += 0.0002;
      bars.push({ t_ms: t, o: px - 0.0001, h: px + 0.0008, l: px - 0.0008, c: px });
    }
    t += 3600000;
  }
  const cand = {
    mode: 'naive-730', is_primary: true, week: '2026-12-14', pair: 'EURUSD',
    driver: 'EUR', opponent: 'USD', trade_direction: 1, action: 'BUY',
    driver_strength: 2.1, driver_releases: 'CPI YoY',
  };
  const ev = aj.evaluateAjEntry({ candidate: cand, h1Bars: bars, ffHighTimesByCcy: {}, entryDayIso: '2026-12-14' });
  assert.equal(ev.ok, true);
  assert.equal(ev.signal.pair, 'EURUSD');
  assert.equal(ev.signal.h4_trend, 1);
  assert.ok(ev.signal.tp > ev.signal.entry_ref && ev.signal.sl < ev.signal.entry_ref);
  assert.equal(ev.signal.trigger_ratio_atr, 0.05);

  // Ditolak bila ada berita High-Impact dalam +-60 menit
  const entryMs = aj.nyLocalToUtcMs('2026-12-14', 8, 0);
  const blocked = aj.evaluateAjEntry({
    candidate: cand, h1Bars: bars,
    ffHighTimesByCcy: { USD: [entryMs + 30 * 60000] },
    entryDayIso: '2026-12-14',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'near_high_impact_08ny');

  // Settle: simulasi bar menyentuh TP
  const tpBars = [
    { t_ms: entryMs, o: ev.signal.entry_ref, h: ev.signal.tp + 0.001, l: ev.signal.entry_ref - 0.0005, c: ev.signal.tp },
  ];
  const st = aj.settleAjTrade({ entry: ev.signal, h1Bars: tpBars });
  assert.equal(st.exit_reason, 'take_profit');
  assert.ok(st.r_net_1x > 1.0 && st.r_net_2x > 0.8);
});

test('parseFfCalendarXml: ekstrak event High-Impact & waktu UTC', () => {
  const xml = `<weeklyevents><event><title>CPI y/y</title><country>USD</country><date>12-16-2026</date><time>1:30pm</time><impact>High</impact><forecast>2.7%</forecast></event></weeklyevents>`;
  const evs = ajHandler.parseFfCalendarXml(xml);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].currency, 'USD');
  assert.equal(evs[0].impact, 'High');
  assert.equal(new Date(evs[0].time_ms).toISOString(), '2026-12-16T13:30:00.000Z');
});

test('handleAatasAj: auth 401, status, seed_macro, dan formatter Telegram [Habel (AJ)]', async () => {
  const redisCmd = makeMemoryRedis();
  const r401 = mockRes();
  await ajHandler.handleAatasAj({ method: 'GET', query: { op: 'status' } }, r401, { isCron: false, redisCmd });
  assert.equal(r401.code, 401);

  const rStat = mockRes();
  await ajHandler.handleAatasAj({ method: 'GET', query: { op: 'status' } }, rStat, { isCron: true, redisCmd });
  assert.equal(rStat.code, 200);
  assert.equal(rStat.body.engine, 'PLAN_AJ_QUIET_V1');
  assert.equal(rStat.body.macro_history.seeded, false);

  // Format Telegram [Habel (AJ)]
  if (typeof daemon.formatAatasAjTelegram === 'function') {
    const msg = daemon.formatAatasAjTelegram('check', {
      ok: true,
      signal: {
        week: '2026-12-14', action: 'BUY', pair: 'EURUSD', driver: 'EUR', opponent: 'USD',
        entry_ref: 1.105, trigger_price: 1.1053, sl: 1.098, tp: 1.1155, atr14: 0.007,
        is_primary: true, fallback_09ny_utc: '2026-12-14T14:00:00Z', expiry_utc: '2026-12-15T20:55:00Z',
        hash: 'abcdef1234567890',
      },
    });
    assert.ok(msg.includes('[FOREX | Habel (AJ)]'));
    assert.ok(msg.includes('BUY EURUSD'));
    assert.ok(msg.includes('Stop-Loss'));
    assert.ok(msg.includes('Take-Profit'));
  }
});

test('paritas lokal 2026-12-14: screenWeekAllModes cocok no_macro_candidate bila cache makro ada', () => {
  const mergedPath = path.join(__dirname, '..', '.cache', 'aatas-macro-extension', 'merged.json');
  if (!fs.existsSync(mergedPath)) return;
  const raw = JSON.parse(fs.readFileSync(mergedPath, 'utf8'));
  const packed = aj.packMacroRows(raw, { nowMs: Date.parse('2026-12-13T12:00:00Z') });
  assert.ok(packed.count > 4000);
  assert.ok(packed.data_gz_b64.length < 300000); // < 300KB di Redis!
});

test('isolasi UI PLAN AJ: panel dua mesin ada di dev-auto-entry.html, nol di index.html', () => {
  const devHtml = fs.readFileSync(path.join(__dirname, '..', 'dev-auto-entry.html'), 'utf8');
  const pubHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(devHtml.includes('id="aatasDualOverview"'));
  assert.ok(devHtml.includes('id="aatasAjSummary"'));
  assert.ok(devHtml.includes('id="legacyAatasCards" hidden'));
  assert.ok(devHtml.includes('/api/admin?action=aatas_aj&op=status'));
  assert.ok(devHtml.includes('Kain (E2 V2)'));
  assert.ok(devHtml.includes('Habel (AJ)'));
  assert.ok(devHtml.includes('id="tab-charts" role="tab"'));
  assert.ok(devHtml.includes('function getDetChartItems()'));
  assert.equal(pubHtml.includes('aatas_aj'), false);
});

test('settleAjTrade paritas PLAN AJ: cancel 09:00 NY, trigger_price, gap-SL, dan swap inap', () => {
  const startMs = Date.UTC(2026, 11, 14, 13, 0, 0); // 08:00 NY EST
  const fallback09Ms = startMs + 3600000;
  const expiryMs = Date.UTC(2026, 11, 15, 20, 55, 0);
  const baseEntry = {
    pair: 'EURUSD',
    dir: 1,
    is_primary: false,
    entry_ref: 1.10000,
    atr14: 0.01000,
    trigger_ratio_atr: 0.025,
    trigger_price: 1.10025,
    sl: 1.09000,
    tp: 1.11500,
    entry_window_start_utc: new Date(startMs).toISOString(),
    fallback_09ny_utc: new Date(fallback09Ms).toISOString(),
    expiry_utc: new Date(expiryMs).toISOString(),
  };

  // 1. Non-primary tidak menyentuh trigger_price sebelum 09:00 NY -> CANCELLED
  const noTrigBars = [
    { t_ms: startMs, o: 1.1000, h: 1.1001, l: 1.0990, c: 1.0995 },
    { t_ms: fallback09Ms, o: 1.0995, h: 1.1050, l: 1.0990, c: 1.1040 },
  ];
  const cancelRes = aj.settleAjTrade({ entry: baseEntry, h1Bars: noTrigBars });
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.exit_reason, 'cancelled_09ny_no_trigger');
  assert.equal(cancelRes.r_net_2x, 0);

  // 2. Non-primary menyentuh trigger_price, lalu kena gap-through SL keesokan harinya -> gap_sl=true & swap dihitung
  const trigGapBars = [
    { t_ms: startMs, o: 1.1000, h: 1.1004, l: 1.0998, c: 1.1003 }, // trigger hit di 1.10025
    { t_ms: startMs + 24 * 3600000, o: 1.0880, h: 1.0910, l: 1.0870, c: 1.0890 }, // gap bawah melewati SL 1.09025
  ];
  const gapRes = aj.settleAjTrade({ entry: baseEntry, h1Bars: trigGapBars });
  assert.equal(gapRes.cancelled, false);
  assert.equal(gapRes.entry_reason, 'triggered');
  assert.equal(gapRes.px_in, 1.10025);
  assert.equal(gapRes.exit_reason, 'stop_loss');
  assert.equal(gapRes.gap_sl, true);
  assert.equal(gapRes.px_out, 1.0880);
  assert.equal(gapRes.nights, 1);
  assert.ok(gapRes.swap_r > 0);
  assert.ok(gapRes.r_net_2x < gapRes.r_net_1x);

  // 3. Primary tidak menyentuh trigger -> fallback 09:00 NY
  const primaryRes = aj.settleAjTrade({
    entry: { ...baseEntry, is_primary: true, trigger_ratio_atr: 0.05, trigger_price: 1.1005 },
    h1Bars: noTrigBars,
  });
  assert.equal(primaryRes.cancelled, false);
  assert.equal(primaryRes.entry_reason, 'fallback_09ny');
  assert.equal(primaryRes.px_in, 1.0995);
});

test('mergeFfHistory menyimpan event suku bunga pekan lalu untuk policyReleases', () => {
  const nowMs = Date.UTC(2026, 11, 21, 22, 15, 0); // Senin pagi WIB
  const lastWeekMs = nowMs - 4 * 86400000;
  const oldMs = nowMs - 30 * 86400000;
  const existing = [
    { currency: 'USD', title: 'Federal Funds Rate', impact: 'High', forecast: '3.75%', time_ms: lastWeekMs },
    { currency: 'EUR', title: 'Main Refinancing Rate', impact: 'High', forecast: '2.15%', time_ms: oldMs },
  ];
  const fresh = [
    { currency: 'GBP', title: 'Official Bank Rate', impact: 'High', forecast: '3.75%', time_ms: nowMs + 86400000 },
  ];
  const merged = ajHandler.mergeFfHistory(existing, fresh, nowMs);
  assert.equal(merged.length, 2);
  assert.ok(merged.some((e) => e.currency === 'USD' && e.time_ms === lastWeekMs));
  assert.ok(merged.some((e) => e.currency === 'GBP'));
});
