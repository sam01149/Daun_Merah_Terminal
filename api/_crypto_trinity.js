// api/_crypto_trinity.js — Adapter Kontrak & Handler TRINITY 2-Mesin (Daun_Merah_Crypto)
// Underscore prefix = modul internal, tidak memakan slot Vercel Serverless Function (12/12 Hobby penuh).
//
// Cakupan (keputusan user 2026-12-25):
//   - HANYA 2 mesin kripto: CRYPTONIAN_G1 (USD-M Perp) dan ANCHOR_O1_CARRY (delta-netral Spot+Perp).
//   - PAXGUSDT / PAXG_SPOT sengaja DITOLAK agar tidak dobel eksposur emas dengan Goldie (XAU/USD).
//   - Mode terkunci PAPER_ONLY (referensi & pencatatan uji maju, tanpa eksekusi order uang riil).
//   - Terisolasi penuh dari setup_log_auto:v1, Kain (aatas_det), Habel (aatas_aj), dan Goldie.
//
// Operasi (auth wajib CRON_SECRET via x-cron-secret / x-admin-secret / x-vercel-cron):
//   GET  ?action=crypto_trinity&op=status
//   GET  ?action=crypto_trinity&op=tick[&dry_run=1][&test_notify=1]
//   POST ?action=crypto_trinity&op=scan[&dry_run=1][&notify=1]
//   POST ?action=crypto_trinity&op=ingest[&notify=1]
//   POST ?action=crypto_trinity&op=settle[&notify=1]
//   POST ?action=crypto_trinity&op=seed_paper

const crypto = require('node:crypto');

const CRYPTO_LEDGER_KEY = 'crypto_trinity:ledger:v1';
const CRYPTO_STATE_KEY  = 'crypto_trinity:state:v1';
const CRYPTO_LOCK_KEY   = 'crypto_trinity:lock:v1';
const MAX_LEDGER_ENTRIES = 500;
const TARGET_FORWARD_N = 100;
const LOCK_TTL_SEC = 30;
const PORTFOLIO_ID = 'TRINITY_G1_ANCHOR';
const ENGINE_MODE = 'PAPER_ONLY';

const ALLOWED_ENGINES = new Set(['CRYPTONIAN_G1', 'ANCHOR_O1_CARRY']);
const REJECTED_GOLD_TOKENS = new Set(['PAXG_SPOT', 'PAXGUSDT', 'PAXG', 'XAUTUSDT', 'XAUT']);

// Semesta likuid untuk scanner otomatis harian (tanpa PAXG/stablecoin).
const SCAN_UNIVERSE = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT',
  'DOGEUSDT', 'AVAXUSDT', 'LINKUSDT', 'DOTUSDT', 'LTCUSDT', 'ATOMUSDT',
  'UNIUSDT', 'AAVEUSDT', 'NEARUSDT', 'TRXUSDT', 'BCHUSDT', 'ETCUSDT',
  'FILUSDT', 'ARBUSDT', 'OPUSDT', 'SUIUSDT', 'APTUSDT', 'INJUSDT',
];

// Prior backtest terverifikasi langsung dari Daun_Merah_Crypto/.cache/al-crypto/
// (round9_orthogonal.json & round10_trinity.json, periode 2022-07-01 s.d. 2026-12-18, M=68).
// Ditampilkan jujur sebagai konteks historis — BUKAN bukti hasil forward live.
const VERIFIED_PRIORS = {
  period: '2022-07-01 s.d. 2026-12-18',
  m_trials: 68,
  paxg_excluded_reason: 'Dikeluarkan agar tidak menggandakan risiko emas dengan Goldie (XAU/USD).',
  engines: {
    CRYPTONIAN_G1: {
      label: 'Cryptonian G1 (USD-M Perp)',
      venue: 'BINANCE_USDM_PERP',
      source_candidate: 'G1_Regime_Protected',
      corr_vs_cryptonian: 0.95,
      rule_summary: 'Rotasi altcoin mingguan+bulanan + rem BTC < 0,985*SMA100 + stablecoin 30h > +2% squeeze guard; wajib SL 2,0x ATR, opsi BEP +1,0x ATR.',
      stress_2x: { sharpe: 1.092, cagr_pct: 24.05, maxdd_pct: -18.07, calmar: 1.331, worst_year_pct: 1.6, years_pos: '5/5' },
      base_1x:   { sharpe: 1.203, cagr_pct: 27.09, maxdd_pct: -17.13, calmar: 1.582, worst_year_pct: 3.4, years_pos: '5/5' },
      maker_05x: { sharpe: 1.259, cagr_pct: 28.64, maxdd_pct: -16.65, calmar: 1.720 },
    },
    ANCHOR_O1_CARRY: {
      label: 'Anchor O1 Carry (Delta-Netral)',
      venue: 'BINANCE_DELTA_NEUTRAL',
      source_candidate: 'O1_SpotPerp_Carry',
      corr_vs_cryptonian: 0.046,
      rule_summary: '50% Beli Spot + 50% Short Perp koin sama; masuk fund7 > +10%/th & basis >= -0,20%, keluar < +3%/th, maks 3 pasang.',
      stress_2x: { sharpe: 1.526, cagr_pct: 0.85, maxdd_pct: -0.36, calmar: 2.342, worst_year_pct: 0.0, years_pos: '3/5' },
      base_1x:   { sharpe: 3.999, cagr_pct: 1.56, maxdd_pct: -0.17, calmar: 9.064, worst_year_pct: 0.0, years_pos: '3/5' },
      maker_05x: { sharpe: 5.515, cagr_pct: 1.92, maxdd_pct: -0.09, calmar: 20.792, worst_year_pct: 0.0, years_pos: '3/5' },
    },
  },
};

// Snapshot awal nyata dari Daun_Merah_Crypto/scratch/al/paper/signals.csv (2026-12-14).
// Hanya ditulis bila endpoint POST op=seed_paper dipanggil eksplisit.
const INITIAL_PAPER_SIGNALS = [
  {
    schema_version: '1.0',
    source: 'Daun_Merah_Crypto',
    source_ref: 'scratch/al/paper/signals.csv',
    portfolio: PORTFOLIO_ID,
    mode: ENGINE_MODE,
    engine: 'CRYPTONIAN_G1',
    signal_id: 'tri_20261214_G1_LINKUSDT',
    symbol: 'LINKUSDT',
    venue: 'BINANCE_USDM_PERP',
    side: 'SELL',
    entry: null,
    sl: null,
    sl_rule: '2.0x ATR14 (level presisi diisi dari feed live)',
    bep: null,
    tp: null,
    weight: 0.0916,
    funding_apr_7d: null,
    regime: { btc_above_sma100: false, breadth_50: 0.033, liquid_coins: 30 },
    timestamp_utc: '2026-12-14T00:00:00Z',
    status: 'OPEN_PROSPECTIVE',
    settled: null,
  },
];

function roundN(x, digits = 4) {
  const n = Number(x);
  if (!Number.isFinite(n)) return null;
  const f = 10 ** digits;
  return Math.round((n + Number.EPSILON) * f) / f;
}

function escTgMd(v) {
  return String(v == null ? '' : v).replace(/([_*`\[])/g, '\\$1');
}

function canonicalStringify(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(canonicalStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(val[k])).join(',') + '}';
}

function computeSignalHash(recordWithoutHash) {
  const clone = { ...recordWithoutHash };
  delete clone.hash;
  return crypto.createHash('sha256').update(canonicalStringify(clone), 'utf8').digest('hex');
}

function verifySignalHash(record) {
  if (!record || typeof record.hash !== 'string' || record.hash.length !== 64) return false;
  return computeSignalHash(record) === record.hash;
}

function createEmptyLedger() {
  return {
    portfolio: PORTFOLIO_ID,
    mode: ENGINE_MODE,
    entries: [],
    updated_at: null,
  };
}

function parseLedger(raw) {
  if (!raw) return createEmptyLedger();
  try {
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!p || !Array.isArray(p.entries)) return createEmptyLedger();
    return {
      portfolio: PORTFOLIO_ID,
      mode: ENGINE_MODE,
      entries: p.entries.filter(Boolean),
      updated_at: p.updated_at || null,
    };
  } catch (_) {
    return createEmptyLedger();
  }
}

function createEmptyState() {
  return {
    portfolio: PORTFOLIO_ID,
    mode: ENGINE_MODE,
    last_ingest_utc: null,
    last_tick_utc: null,
    last_signal_id: null,
    last_regime: null,
    live_prices: {},
    live_funding_apr: {},
    funding_source: null,
    btc_sma50: null,
    btc_sma100: null,
    btc_kill_level: null,
    last_btc_kill_alert_day: null,
    funding_warn_days: {},
    updated_at: null,
  };
}

function parseState(raw) {
  if (!raw) return createEmptyState();
  try {
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!p || typeof p !== 'object') return createEmptyState();
    return { ...createEmptyState(), ...p, portfolio: PORTFOLIO_ID, mode: ENGINE_MODE };
  } catch (_) {
    return createEmptyState();
  }
}

function validateTrinitySignal(payload, { requireSl = true, allowMissingHash = false } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'invalid_payload', error: 'Payload harus berupa objek JSON.' };
  }

  const engine = String(payload.engine || '').trim().toUpperCase();
  const symbol = String(payload.symbol || '').trim().toUpperCase();
  if (REJECTED_GOLD_TOKENS.has(engine) || REJECTED_GOLD_TOKENS.has(symbol)) {
    return {
      ok: false,
      reason: 'paxg_excluded_goldie_owns_gold',
      error: 'PAXG/emas kripto ditolak: risiko emas sudah ditangani Goldie (XAU/USD).',
    };
  }
  if (!ALLOWED_ENGINES.has(engine)) {
    return {
      ok: false,
      reason: 'unsupported_engine',
      error: `Engine tidak didukung: ${engine || '(kosong)'}. Gunakan CRYPTONIAN_G1 atau ANCHOR_O1_CARRY.`,
    };
  }

  const signalId = String(payload.signal_id || '').trim();
  if (!signalId || signalId.length > 120) {
    return { ok: false, reason: 'missing_signal_id', error: 'signal_id wajib diisi (maks 120 karakter).' };
  }
  if (!symbol || !/^[A-Z0-9]{4,20}$/.test(symbol)) {
    return { ok: false, reason: 'invalid_symbol', error: `symbol tidak valid: ${symbol || '(kosong)'}.` };
  }

  const side = String(payload.side || '').trim().toUpperCase();
  if (engine === 'CRYPTONIAN_G1' && side !== 'BUY' && side !== 'SELL') {
    return { ok: false, reason: 'invalid_side', error: 'CRYPTONIAN_G1 wajib memakai side BUY atau SELL.' };
  }
  if (engine === 'ANCHOR_O1_CARRY' && side !== 'LONG_SPOT_SHORT_PERP') {
    return { ok: false, reason: 'invalid_side', error: 'ANCHOR_O1_CARRY wajib memakai side LONG_SPOT_SHORT_PERP.' };
  }

  const weight = Number(payload.weight);
  if (!Number.isFinite(weight) || weight <= 0 || weight > 1.0) {
    return { ok: false, reason: 'invalid_weight', error: 'weight wajib berada di rentang (0, 1.0] (nol utang).' };
  }

  const entry = payload.entry == null ? null : Number(payload.entry);
  const sl = payload.sl == null ? null : Number(payload.sl);
  const bep = payload.bep == null ? null : Number(payload.bep);
  const tp = payload.tp == null ? null : Number(payload.tp);
  if (entry != null && (!Number.isFinite(entry) || entry <= 0)) {
    return { ok: false, reason: 'invalid_entry', error: 'entry harus angka positif atau null.' };
  }
  if (sl != null && (!Number.isFinite(sl) || sl <= 0)) {
    return { ok: false, reason: 'invalid_sl', error: 'sl harus angka positif atau null.' };
  }
  if (engine === 'CRYPTONIAN_G1' && requireSl && sl == null) {
    return { ok: false, reason: 'missing_hard_sl', error: 'CRYPTONIAN_G1 wajib menyertakan hard SL (2,0x ATR).' };
  }
  if (engine === 'CRYPTONIAN_G1' && entry != null && sl != null) {
    if (side === 'BUY' && sl >= entry) {
      return { ok: false, reason: 'invalid_sl_direction', error: 'Untuk BUY, sl harus di bawah entry.' };
    }
    if (side === 'SELL' && sl <= entry) {
      return { ok: false, reason: 'invalid_sl_direction', error: 'Untuk SELL, sl harus di atas entry.' };
    }
  }

  const tsRaw = String(payload.timestamp_utc || '').trim();
  const tsMs = Date.parse(tsRaw);
  if (!tsRaw || !Number.isFinite(tsMs)) {
    return { ok: false, reason: 'invalid_timestamp', error: 'timestamp_utc wajib format ISO-8601 valid.' };
  }

  // Integritas SHA-256 kanonis (jika hash dikirim, wajib cocok untuk anti-tamper).
  if (payload.hash != null) {
    if (!verifySignalHash(payload)) {
      return { ok: false, reason: 'hash_mismatch', error: 'SHA-256 hash tidak cocok dengan payload kanonis.' };
    }
  } else if (!allowMissingHash) {
    return { ok: false, reason: 'missing_hash', error: 'Field hash SHA-256 wajib dikirim.' };
  }

  const venue = engine === 'CRYPTONIAN_G1' ? 'BINANCE_USDM_PERP' : 'BINANCE_DELTA_NEUTRAL';
  const normalized = {
    schema_version: String(payload.schema_version || '1.0'),
    source: 'Daun_Merah_Crypto',
    source_ref: payload.source_ref ? String(payload.source_ref) : null,
    portfolio: PORTFOLIO_ID,
    mode: ENGINE_MODE, // Dipaksa PAPER_ONLY — tidak bisa di-override payload.
    engine,
    signal_id: signalId,
    symbol,
    venue: payload.venue ? String(payload.venue).toUpperCase() : venue,
    side,
    entry: entry != null ? roundN(entry, 6) : null,
    sl: sl != null ? roundN(sl, 6) : null,
    sl_rule: payload.sl_rule ? String(payload.sl_rule) : null,
    bep: bep != null && Number.isFinite(bep) && bep > 0 ? roundN(bep, 6) : null,
    tp: tp != null && Number.isFinite(tp) && tp > 0 ? roundN(tp, 6) : null,
    weight: roundN(weight, 4),
    funding_apr_7d: payload.funding_apr_7d != null && Number.isFinite(Number(payload.funding_apr_7d))
      ? roundN(Number(payload.funding_apr_7d), 2)
      : null,
    regime: payload.regime && typeof payload.regime === 'object' ? payload.regime : null,
    timestamp_utc: new Date(tsMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    status: payload.status === 'CANCELLED' ? 'CANCELLED' : 'OPEN_PROSPECTIVE',
    settled: null,
  };
  normalized.hash = payload.hash || computeSignalHash(normalized);
  return { ok: true, signal: normalized };
}

function computeTrinityStats(ledger) {
  const parsed = parseLedger(ledger);
  const entries = parsed.entries;
  const open = entries.filter((e) => e.status === 'OPEN_PROSPECTIVE');
  const settled = entries.filter((e) => e.status === 'SETTLED' && e.settled);

  const byEngine = {
    CRYPTONIAN_G1: { open: 0, settled: 0, wins: 0, net_pct_maker: 0, net_pct_stress_2x: 0, max_dd_pct_2x: 0 },
    ANCHOR_O1_CARRY: { open: 0, settled: 0, wins: 0, net_pct_maker: 0, net_pct_stress_2x: 0, max_dd_pct_2x: 0 },
  };
  for (const e of open) {
    if (byEngine[e.engine]) byEngine[e.engine].open++;
  }

  let combMaker = 0;
  let comb2x = 0;
  let wins2x = 0;
  let eq = 0;
  let peak = 0;
  let maxDd2x = 0;
  const eqByEng = { CRYPTONIAN_G1: { eq: 0, peak: 0, dd: 0 }, ANCHOR_O1_CARRY: { eq: 0, peak: 0, dd: 0 } };

  const chrono = settled.slice().sort((a, b) => String(a.settled.settled_utc || a.timestamp_utc).localeCompare(String(b.settled.settled_utc || b.timestamp_utc)));
  for (const e of chrono) {
    const pm = Number(e.settled.net_pct_maker ?? e.settled.net_pct ?? 0);
    const p2 = Number(e.settled.net_pct_stress_2x ?? e.settled.net_pct ?? 0);
    combMaker += pm;
    comb2x += p2;
    if (p2 > 0) wins2x++;
    eq += p2;
    if (eq > peak) peak = eq;
    if (peak - eq > maxDd2x) maxDd2x = peak - eq;

    const b = byEngine[e.engine];
    const eb = eqByEng[e.engine];
    if (b && eb) {
      b.settled++;
      if (p2 > 0) b.wins++;
      b.net_pct_maker += pm;
      b.net_pct_stress_2x += p2;
      eb.eq += p2;
      if (eb.eq > eb.peak) eb.peak = eb.eq;
      if (eb.peak - eb.eq > eb.dd) eb.dd = eb.peak - eb.eq;
      b.max_dd_pct_2x = roundN(-eb.dd, 2);
    }
  }

  for (const k of Object.keys(byEngine)) {
    byEngine[k].net_pct_maker = roundN(byEngine[k].net_pct_maker, 2);
    byEngine[k].net_pct_stress_2x = roundN(byEngine[k].net_pct_stress_2x, 2);
    byEngine[k].win_rate_2x = byEngine[k].settled > 0
      ? roundN((byEngine[k].wins / byEngine[k].settled) * 100, 1)
      : null;
  }

  const totalCashWeight = roundN(open.reduce((acc, e) => acc + (Number(e.weight) || 0), 0), 4);

  return {
    target_n: TARGET_FORWARD_N,
    total_entries: entries.length,
    open_count: open.length,
    settled_count: settled.length,
    progress_pct: roundN(Math.min(100, (settled.length / TARGET_FORWARD_N) * 100), 1),
    total_active_weight: totalCashWeight,
    cash_cap_ok: totalCashWeight <= 1.0,
    win_rate_2x: settled.length > 0 ? roundN((wins2x / settled.length) * 100, 1) : null,
    net_pct_maker: roundN(combMaker, 2),
    net_pct_stress_2x: roundN(comb2x, 2),
    max_dd_pct_2x: roundN(-maxDd2x, 2),
    by_engine: byEngine,
  };
}

function formatTrinityTelegram(signal, eventType = 'signal') {
  if (!signal || typeof signal !== 'object') return null;
  const isAnchor = signal.engine === 'ANCHOR_O1_CARRY';
  const engineTag = isAnchor ? 'ANCHOR O1' : 'CRYPTONIAN G1';
  const headerPrefix = `*[KRIPTO | ${engineTag}]`;

  if (eventType === 'settle' && signal.settled) {
    const st = signal.settled;
    const fmtP = (v) => (v == null ? '-' : `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
    return [
      `${headerPrefix} Sinyal Selesai — ${escTgMd(signal.symbol)}*`,
      `Mode: ${ENGINE_MODE} | Venue: ${escTgMd(signal.venue || '-')}`,
      `Aksi: *${escTgMd(signal.side)}* | Alasan: ${escTgMd(st.exit_reason || '-')}`,
      `Hasil: *${fmtP(st.net_pct_maker)}* (Maker 0,05%) | *${fmtP(st.net_pct_stress_2x)}* (Stres 0,20%)`,
      `Kode segel: \`${String(signal.hash || '').slice(0, 12)}\``,
    ].join('\n');
  }

  const lines = [
    `${headerPrefix} Sinyal Baru — ${escTgMd(signal.symbol)}*`,
    `Mode: ${ENGINE_MODE} | Venue: ${escTgMd(signal.venue || '-')}`,
    `Aksi: *${escTgMd(signal.side)}* | Bobot Kas: ${(Number(signal.weight || 0) * 100).toFixed(1)}%`,
  ];
  if (signal.entry != null) lines.push(`Entry Acuan: ${signal.entry}`);
  if (isAnchor) {
    if (signal.funding_apr_7d != null) lines.push(`Funding 7h (Tahunan): ${signal.funding_apr_7d >= 0 ? '+' : ''}${signal.funding_apr_7d}%/th`);
    lines.push('Aturan Keluar: funding 7h < +3%/th');
  } else {
    lines.push(`Hard SL: ${signal.sl != null ? signal.sl : (escTgMd(signal.sl_rule || '2,0x ATR14'))}${signal.bep != null ? ` | Geser BEP: ${signal.bep}` : ''}`);
  }
  lines.push(`Kode segel: \`${String(signal.hash || '').slice(0, 12)}\``);
  return lines.join('\n');
}

function computeSimpleMovingAverage(values, period) {
  if (!Array.isArray(values) || values.length < period || period <= 0) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const v = Number(values[i]);
    if (!Number.isFinite(v)) return null;
    sum += v;
  }
  return roundN(sum / period, 2);
}

// Ambil harga spot + SMA50/SMA100 BTC dari data-api.binance.vision (publik, gratis, bebas geo-block).
async function fetchLiveSpotAndBtcRegime(symbols, { fetchImpl = fetch } = {}) {
  const uniq = [...new Set(['BTCUSDT', ...(symbols || []).map((s) => String(s || '').toUpperCase()).filter(Boolean)])];
  const prices = {};
  let btcSma50 = null;
  let btcSma100 = null;
  let btcClose = null;

  await Promise.all([
    (async () => {
      try {
        const param = encodeURIComponent(JSON.stringify(uniq));
        const r = await fetchImpl(`https://data-api.binance.vision/api/v3/ticker/price?symbols=${param}`, {
          signal: AbortSignal.timeout(6000),
        });
        if (!r.ok) return;
        const arr = await r.json();
        if (Array.isArray(arr)) {
          for (const row of arr) {
            const px = Number(row?.price);
            if (row?.symbol && Number.isFinite(px) && px > 0) prices[row.symbol] = roundN(px, 6);
          }
        }
      } catch (_) {}
    })(),
    (async () => {
      try {
        const r = await fetchImpl('https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=105', {
          signal: AbortSignal.timeout(6000),
        });
        if (!r.ok) return;
        const arr = await r.json();
        if (Array.isArray(arr) && arr.length >= 100) {
          const closes = arr.map((k) => Number(k[4])).filter(Number.isFinite);
          btcClose = closes[closes.length - 1];
          btcSma50 = computeSimpleMovingAverage(closes, 50);
          btcSma100 = computeSimpleMovingAverage(closes, 100);
        }
      } catch (_) {}
    })(),
  ]);

  const btcKillLevel = btcSma100 != null ? roundN(0.985 * btcSma100, 2) : null;
  return {
    prices,
    btc_price: prices.BTCUSDT ?? btcClose ?? null,
    btc_sma50: btcSma50,
    btc_sma100: btcSma100,
    btc_kill_level: btcKillLevel,
  };
}

// Ambil funding rate tahunan (%), coba Binance fapi dulu, otomatis fallback ke Hyperliquid (publik, gratis).
async function fetchLiveFundingApr(symbols, { fetchImpl = fetch } = {}) {
  const uniq = [...new Set((symbols || []).map((s) => String(s || '').toUpperCase()).filter(Boolean))];
  if (!uniq.length) return { fundingApr: {}, source: null };

  // 1) Binance USD-M Perp (mungkin geo-block di region tertentu)
  try {
    const r = await fetchImpl('https://fapi.binance.com/fapi/v1/premiumIndex', {
      signal: AbortSignal.timeout(4000),
    });
    if (r.ok) {
      const arr = await r.json();
      if (Array.isArray(arr) && arr.length > 0) {
        const out = {};
        const wanted = new Set(uniq);
        for (const row of arr) {
          if (!wanted.has(row?.symbol)) continue;
          const fr = Number(row.lastFundingRate);
          if (Number.isFinite(fr)) out[row.symbol] = roundN(fr * 3 * 365 * 100, 2); // 8h interval -> APR %
        }
        if (Object.keys(out).length > 0) return { fundingApr: out, source: 'binance_fapi' };
      }
    }
  } catch (_) {}

  // 2) Fallback: Hyperliquid public info API (bebas geo-block, tanpa API key, funding per jam)
  try {
    const r = await fetchImpl('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
      signal: AbortSignal.timeout(5000),
    });
    if (r.ok) {
      const payload = await r.json();
      const meta = Array.isArray(payload) ? payload[0] : null;
      const ctxs = Array.isArray(payload) ? payload[1] : null;
      if (meta && Array.isArray(meta.universe) && Array.isArray(ctxs)) {
        const baseMap = new Map();
        for (const sym of uniq) {
          if (sym.endsWith('USDT')) baseMap.set(sym.slice(0, -4), sym);
        }
        const out = {};
        for (let i = 0; i < meta.universe.length; i++) {
          const name = meta.universe[i]?.name;
          const mappedSym = baseMap.get(name);
          if (!mappedSym) continue;
          const fr = Number(ctxs[i]?.funding);
          if (Number.isFinite(fr)) out[mappedSym] = roundN(fr * 24 * 365 * 100, 2); // 1h interval -> APR %
        }
        if (Object.keys(out).length > 0) return { fundingApr: out, source: 'hyperliquid' };
      }
    }
  } catch (_) {}

  return { fundingApr: {}, source: 'unavailable' };
}

async function fetchStablecoinGrowth30d({ fetchImpl = fetch } = {}) {
  try {
    const r = await fetchImpl('https://stablecoins.llama.fi/stablecoincharts/all', {
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return { growth_30d_pct: null, total_usd: null };
    const arr = await r.json();
    if (!Array.isArray(arr) || arr.length < 32) return { growth_30d_pct: null, total_usd: null };
    const cur = Number(arr[arr.length - 1]?.totalCirculatingUSD?.peggedUSD);
    const prev = Number(arr[arr.length - 31]?.totalCirculatingUSD?.peggedUSD);
    if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev <= 0) {
      return { growth_30d_pct: null, total_usd: null };
    }
    return { growth_30d_pct: roundN(((cur / prev) - 1) * 100, 2), total_usd: Math.round(cur) };
  } catch (_) {
    return { growth_30d_pct: null, total_usd: null };
  }
}

function zscoreMap(map) {
  const keys = Object.keys(map);
  if (keys.length < 2) return Object.fromEntries(keys.map((k) => [k, 0]));
  const vals = keys.map((k) => Number(map[k]));
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length;
  const sd = Math.sqrt(variance);
  const out = {};
  for (let i = 0; i < keys.length; i++) {
    out[keys[i]] = sd > 1e-9 ? (vals[i] - mean) / sd : 0;
  }
  return out;
}

function computeAtr14FromKlines(klines) {
  if (!Array.isArray(klines) || klines.length < 16) return null;
  const trs = [];
  for (let i = klines.length - 14; i < klines.length; i++) {
    const h = Number(klines[i][2]);
    const l = Number(klines[i][3]);
    const pc = Number(klines[i - 1][4]);
    if (![h, l, pc].every(Number.isFinite)) return null;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  return trs.reduce((a, b) => a + b, 0) / 14;
}

// Scanner otomatis harian untuk menghasilkan kandidat sinyal nyata CRYPTONIAN_G1 & ANCHOR_O1_CARRY.
async function scanTrinitySignals({ fetchImpl = fetch, nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), existingEntries = [] } = {}) {
  const dayKey = nowIso.slice(0, 10).replace(/-/g, '');
  const [fundingRes, stableRes, ...klineResults] = await Promise.all([
    fetchLiveFundingApr(SCAN_UNIVERSE, { fetchImpl }),
    fetchStablecoinGrowth30d({ fetchImpl }),
    ...SCAN_UNIVERSE.map(async (sym) => {
      try {
        const r = await fetchImpl(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1d&limit=105`, {
          signal: AbortSignal.timeout(6000),
        });
        if (!r.ok) return [sym, null];
        const arr = await r.json();
        return [sym, Array.isArray(arr) && arr.length >= 60 ? arr : null];
      } catch (_) {
        return [sym, null];
      }
    }),
  ]);

  const klinesBySym = Object.fromEntries(klineResults.filter(([, v]) => Array.isArray(v)));
  const btcK = klinesBySym.BTCUSDT;
  if (!btcK || btcK.length < 100) {
    return { ok: false, reason: 'missing_btc_klines', candidates: [], regime: null };
  }

  const btcCloses = btcK.map((k) => Number(k[4]));
  const btcPx = btcCloses[btcCloses.length - 1];
  const btcSma50 = computeSimpleMovingAverage(btcCloses, 50);
  const btcSma100 = computeSimpleMovingAverage(btcCloses, 100);
  const btcAboveSma100 = btcSma100 != null && btcPx > btcSma100;
  const squeezeGuard = stableRes.growth_30d_pct != null && btcSma50 != null &&
    stableRes.growth_30d_pct > 2.0 && btcPx > btcSma50;

  let above50 = 0;
  let totalCoins = 0;
  const mom14 = {};
  const fundMap = {};
  const closeMap = {};
  const atrMap = {};

  for (const sym of Object.keys(klinesBySym)) {
    const k = klinesBySym[sym];
    const closes = k.map((row) => Number(row[4]));
    const cNow = closes[closes.length - 1];
    const sma50 = computeSimpleMovingAverage(closes, 50);
    if (sma50 != null) {
      totalCoins++;
      if (cNow > sma50) above50++;
    }
    if (closes.length >= 16) {
      const cPrev = closes[closes.length - 15];
      if (Number.isFinite(cPrev) && cPrev > 0) mom14[sym] = (cNow / cPrev) - 1;
    }
    const atr = computeAtr14FromKlines(k);
    if (atr != null && atr > 0) atrMap[sym] = atr;
    closeMap[sym] = cNow;
    if (fundingRes.fundingApr[sym] != null) fundMap[sym] = fundingRes.fundingApr[sym];
  }

  const breadth50 = totalCoins > 0 ? roundN(above50 / totalCoins, 3) : 0;
  const scoredSyms = Object.keys(mom14).filter((s) => fundMap[s] != null && atrMap[s] != null && s !== 'BTCUSDT');
  const zMom = zscoreMap(Object.fromEntries(scoredSyms.map((s) => [s, mom14[s]])));
  const zFund = zscoreMap(Object.fromEntries(scoredSyms.map((s) => [s, fundMap[s]])));
  const ranked = scoredSyms
    .map((sym) => ({ sym, score: zMom[sym] - zFund[sym], px: closeMap[sym], atr: atrMap[sym], fundApr: fundMap[sym] }))
    .sort((a, b) => b.score - a.score);

  const openList = (existingEntries || []).filter((e) => e && e.status === 'OPEN_PROSPECTIVE');
  const openG1Syms = new Set(openList.filter((e) => e.engine === 'CRYPTONIAN_G1').map((e) => e.symbol));
  const openO1Syms = new Set(openList.filter((e) => e.engine === 'ANCHOR_O1_CARRY').map((e) => e.symbol));
  const usedWeight = openList.reduce((acc, e) => acc + (Number(e.weight) || 0), 0);
  let freeCash = Math.max(0, 1.0 - usedWeight);

  const regime = {
    btc_price: roundN(btcPx, 2),
    btc_sma50: btcSma50,
    btc_sma100: btcSma100,
    btc_kill_level: btcSma100 != null ? roundN(0.985 * btcSma100, 2) : null,
    btc_above_sma100: btcAboveSma100,
    breadth_50: breadth50,
    liquid_coins: totalCoins,
    stablecoin_30d_pct: stableRes.growth_30d_pct,
    squeeze_guard_active: squeezeGuard,
    funding_source: fundingRes.source,
  };

  const candidates = [];
  // 1) CRYPTONIAN_G1: pilih 1 posisi arah terkuat bila belum ada posisi G1 aktif di koin yang sama
  if (ranked.length > 0 && openG1Syms.size < 2 && freeCash >= 0.05) {
    const bullMode = btcAboveSma100 && breadth50 >= 0.5;
    const pick = bullMode ? ranked[0] : ranked[ranked.length - 1];
    if (pick && !openG1Syms.has(pick.sym)) {
      const side = bullMode ? 'BUY' : 'SELL';
      const baseWt = bullMode ? 0.20 : (squeezeGuard ? 0.08 : 0.15);
      const wt = roundN(Math.min(baseWt, freeCash), 4);
      const slDist = 2.0 * pick.atr;
      const sl = roundN(side === 'BUY' ? pick.px - slDist : pick.px + slDist, 6);
      const bep = roundN(side === 'BUY' ? pick.px + pick.atr : pick.px - pick.atr, 6);
      const raw = {
        schema_version: '1.0',
        source: 'Daun_Merah_Crypto',
        source_ref: 'auto_scan_live',
        portfolio: PORTFOLIO_ID,
        mode: ENGINE_MODE,
        engine: 'CRYPTONIAN_G1',
        signal_id: `tri_${dayKey}_G1_${pick.sym}`,
        symbol: pick.sym,
        venue: 'BINANCE_USDM_PERP',
        side,
        entry: roundN(pick.px, 6),
        sl,
        sl_rule: '2.0x ATR14 (auto)',
        bep,
        tp: null,
        weight: wt,
        funding_apr_7d: roundN(pick.fundApr, 2),
        regime,
        timestamp_utc: nowIso,
        status: 'OPEN_PROSPECTIVE',
        settled: null,
      };
      raw.hash = computeSignalHash(raw);
      candidates.push(raw);
      freeCash = Math.max(0, freeCash - wt);
    }
  }

  // 2) ANCHOR_O1_CARRY: pilih koin dengan funding > +10%/th (maks 3 pasang aktif total)
  const carryPicks = Object.entries(fundingRes.fundingApr)
    .filter(([sym, apr]) => apr > 10.0 && closeMap[sym] && !openO1Syms.has(sym) && !REJECTED_GOLD_TOKENS.has(sym))
    .sort((a, b) => b[1] - a[1]);

  let o1SlotsLeft = Math.max(0, 3 - openO1Syms.size);
  for (const [sym, apr] of carryPicks) {
    if (o1SlotsLeft <= 0 || freeCash < 0.10) break;
    const wt = roundN(Math.min(0.20, freeCash), 4);
    const raw = {
      schema_version: '1.0',
      source: 'Daun_Merah_Crypto',
      source_ref: 'auto_scan_live',
      portfolio: PORTFOLIO_ID,
      mode: ENGINE_MODE,
      engine: 'ANCHOR_O1_CARRY',
      signal_id: `tri_${dayKey}_O1_${sym}`,
      symbol: sym,
      venue: 'BINANCE_DELTA_NEUTRAL',
      side: 'LONG_SPOT_SHORT_PERP',
      entry: roundN(closeMap[sym], 6),
      sl: null,
      bep: null,
      tp: null,
      weight: wt,
      funding_apr_7d: roundN(apr, 2),
      regime,
      timestamp_utc: nowIso,
      status: 'OPEN_PROSPECTIVE',
      settled: null,
    };
    raw.hash = computeSignalHash(raw);
    candidates.push(raw);
    freeCash = Math.max(0, freeCash - wt);
    o1SlotsLeft--;
  }

  return { ok: true, candidates, regime, funding_source: fundingRes.source };
}

// Evaluasi murni tick 24/7: cek Hard SL, geser BEP, warning BTC < 0.985*SMA100, warning funding Anchor < +3%/th.
function evaluateTrinityTick({ ledger, state, liveSpot, fundingApr = {}, fundingSource = null, nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }) {
  const curLedger = parseLedger(ledger);
  const curState = parseState(state);
  const prices = (liveSpot && liveSpot.prices) || {};
  const utcDay = nowIso.slice(0, 10);
  const messages = [];
  const closedSignals = [];
  const bepMoves = [];
  let changed = false;

  const nextEntries = curLedger.entries.map((entry) => {
    if (!entry || entry.status !== 'OPEN_PROSPECTIVE') return entry;
    const px = Number(prices[entry.symbol]);

    // 1. CRYPTONIAN_G1: cek Hard SL & BEP real-time
    if (entry.engine === 'CRYPTONIAN_G1' && Number.isFinite(px) && px > 0) {
      const isBuy = entry.side === 'BUY';
      const isSell = entry.side === 'SELL';
      const hitSl = entry.sl != null && ((isBuy && px <= entry.sl) || (isSell && px >= entry.sl));
      if (hitSl) {
        const entryPx = Number(entry.entry);
        const grossPct = (Number.isFinite(entryPx) && entryPx > 0)
          ? ((isBuy ? (px - entryPx) : (entryPx - px)) / entryPx) * 100
          : 0;
        const settledObj = {
          settled_utc: nowIso,
          exit_px: roundN(px, 6),
          exit_reason: entry.bep_triggered ? 'bep_sl_hit' : 'hard_sl_hit',
          net_pct_maker: roundN(grossPct - 0.10, 3),     // 0.05%/sisi x 2
          net_pct_stress_2x: roundN(grossPct - 0.40, 3), // 0.20%/sisi x 2
        };
        const updated = { ...entry, status: 'SETTLED', settled: settledObj };
        closedSignals.push(updated);
        const msg = formatTrinityTelegram(updated, 'settle');
        if (msg) messages.push(msg);
        changed = true;
        return updated;
      }

      const hitBep = entry.bep != null && entry.entry != null && !entry.bep_triggered &&
        ((isBuy && px >= entry.bep) || (isSell && px <= entry.bep));
      if (hitBep) {
        const updated = { ...entry, sl: roundN(entry.entry, 6), bep_triggered: true };
        bepMoves.push(updated);
        messages.push([
          `*[KRIPTO | CRYPTONIAN G1] Geser BEP — ${escTgMd(entry.symbol)}*`,
          `Mode: ${ENGINE_MODE} | Venue: ${escTgMd(entry.venue || '-')}`,
          `Harga menyentuh BEP (${px}). SL digeser ke entry (${updated.sl}).`,
          `Kode segel: \`${String(entry.hash || '').slice(0, 12)}\``,
        ].join('\n'));
        changed = true;
        return updated;
      }
    }

    return entry;
  });

  // 2. Cek rem BTC harian (< 0.985 * SMA100) bila ada posisi LONG G1 aktif
  let lastBtcKillAlertDay = curState.last_btc_kill_alert_day || null;
  const btcPx = Number(liveSpot?.btc_price);
  const btcKill = Number(liveSpot?.btc_kill_level);
  const hasOpenLongG1 = nextEntries.some((e) => e && e.status === 'OPEN_PROSPECTIVE' && e.engine === 'CRYPTONIAN_G1' && e.side === 'BUY');
  if (hasOpenLongG1 && Number.isFinite(btcPx) && Number.isFinite(btcKill) && btcPx < btcKill && lastBtcKillAlertDay !== utcDay) {
    lastBtcKillAlertDay = utcDay;
    messages.push([
      '*[KRIPTO | CRYPTONIAN G1] Peringatan Rem BTC Harian*',
      `Mode: ${ENGINE_MODE} | Venue: BINANCE_USDM_PERP`,
      `BTC ${btcPx} < batas 0,985*SMA100 (${btcKill}). Cek penutupan posisi LONG aktif saat candle harian tutup.`,
    ].join('\n'));
  }

  // 3. Cek funding Anchor O1 (< +3%/th) — dedup 1x/hari per sinyal
  const warnDays = { ...(curState.funding_warn_days || {}) };
  for (const e of nextEntries) {
    if (!e || e.status !== 'OPEN_PROSPECTIVE' || e.engine !== 'ANCHOR_O1_CARRY') continue;
    const fApr = fundingApr[e.symbol];
    if (fApr != null && Number.isFinite(Number(fApr)) && Number(fApr) < 3.0 && warnDays[e.signal_id] !== utcDay) {
      warnDays[e.signal_id] = utcDay;
      messages.push([
        `*[KRIPTO | ANCHOR O1] Peringatan Funding Rendah — ${escTgMd(e.symbol)}*`,
        `Mode: ${ENGINE_MODE} | Sumber: ${escTgMd(fundingSource || '-')}`,
        `Funding tahunan saat ini ${Number(fApr) >= 0 ? '+' : ''}${Number(fApr).toFixed(2)}%/th (< +3%/th). Pertimbangkan tutup pasangan carry.`,
      ].join('\n'));
    }
  }

  const nextLedger = changed
    ? { portfolio: PORTFOLIO_ID, mode: ENGINE_MODE, entries: nextEntries, updated_at: nowIso }
    : curLedger;
  const nextState = {
    ...curState,
    last_tick_utc: nowIso,
    live_prices: prices,
    live_funding_apr: fundingApr,
    funding_source: fundingSource || curState.funding_source || null,
    btc_sma50: liveSpot?.btc_sma50 ?? curState.btc_sma50 ?? null,
    btc_sma100: liveSpot?.btc_sma100 ?? curState.btc_sma100 ?? null,
    btc_kill_level: liveSpot?.btc_kill_level ?? curState.btc_kill_level ?? null,
    last_btc_kill_alert_day: lastBtcKillAlertDay,
    funding_warn_days: warnDays,
    updated_at: nowIso,
  };

  return {
    ledger: nextLedger,
    ledger_changed: changed,
    state: nextState,
    closed_count: closedSignals.length,
    bep_move_count: bepMoves.length,
    messages,
  };
}

async function acquireLock(redisCmd, lockKey = CRYPTO_LOCK_KEY, ttlSec = LOCK_TTL_SEC) {
  const token = crypto.randomUUID();
  return await redisCmd('SET', lockKey, token, 'NX', 'EX', String(ttlSec)) === 'OK' ? token : null;
}

async function releaseLock(redisCmd, lockKey, token) {
  if (!token) return;
  await redisCmd('EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end", 1, lockKey, token);
}

async function handleCryptoTrinity(req, res, {
  isCron,
  redisCmd,
  sendTelegram = null,
  fetchImpl = fetch,
  now = () => new Date(),
} = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!isCron) {
    return res.status(401).json({ error: 'Unauthorized — kunci admin/cron wajib untuk crypto_trinity' });
  }

  const op = String(req.query?.op || 'status').trim().toLowerCase();
  const method = String(req.method || 'GET').toUpperCase();
  const nowIso = now().toISOString().replace(/\.\d{3}Z$/, 'Z');

  if (op === 'status') {
    if (method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ error: 'Method Not Allowed — op=status hanya menerima GET' });
    }
    try {
      const [rawLedger, rawState] = await Promise.all([
        redisCmd('GET', CRYPTO_LEDGER_KEY),
        redisCmd('GET', CRYPTO_STATE_KEY),
      ]);
      const ledger = parseLedger(rawLedger);
      const state = parseState(rawState);
      const stats = computeTrinityStats(ledger);
      const activeSignals = ledger.entries
        .filter((e) => e && e.status === 'OPEN_PROSPECTIVE')
        .sort((a, b) => String(b.timestamp_utc || '').localeCompare(String(a.timestamp_utc || '')));
      return res.status(200).json({
        ok: true,
        enabled: true,
        portfolio: PORTFOLIO_ID,
        mode: ENGINE_MODE,
        allowed_engines: [...ALLOWED_ENGINES],
        paxg_excluded: true,
        state,
        active_signals: activeSignals,
        stats,
        priors: VERIFIED_PRIORS,
        entries: ledger.entries,
      });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (op === 'klines') {
    if (method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ error: 'Method Not Allowed — op=klines hanya menerima GET' });
    }
    const sym = String(req.query?.symbol || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,20}$/.test(sym)) {
      return res.status(400).json({ ok: false, error: `symbol tidak valid: ${sym}` });
    }
    const tfMap = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d' };
    const interval = tfMap[String(req.query?.tf || '1h').toLowerCase()] || '1h';
    try {
      const r = await fetchImpl(`https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(sym)}&interval=${interval}&limit=300`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) {
        return res.status(502).json({ ok: false, error: `HTTP ${r.status} dari Binance Vision` });
      }
      const arr = await r.json();
      const candles = Array.isArray(arr)
        ? arr.map((k) => ({
            t: Math.floor(Number(k[0]) / 1000),
            o: Number(k[1]),
            h: Number(k[2]),
            l: Number(k[3]),
            c: Number(k[4]),
          })).filter((b) => Number.isFinite(b.t) && Number.isFinite(b.o) && Number.isFinite(b.c))
        : [];
      return res.status(200).json({ ok: true, symbol: sym, tf: interval, source: 'Binance Vision', candles });
    } catch (e) {
      return res.status(502).json({ ok: false, error: e.message });
    }
  }

  if (op === 'tick') {
    const dryRun = req.query?.dry_run === '1' || req.query?.dry_run === 'true';
    const testNotify = req.query?.test_notify === '1' || req.query?.test_notify === 'true';
    if (testNotify) {
      if (typeof sendTelegram === 'function') {
        await sendTelegram(
          `*[KRIPTO | TRINITY TEST]*\nMode: ${ENGINE_MODE}\nKoneksi tick 24/7 dan Telegram aktif.\nWaktu UTC: ${nowIso}`,
          { logPrefix: 'crypto_trinity' }
        );
      }
      return res.status(200).json({ ok: true, op: 'tick', test_notify: true, sent: typeof sendTelegram === 'function' });
    }

    const token = dryRun ? null : await acquireLock(redisCmd);
    if (!dryRun && !token) {
      return res.status(200).json({ ok: true, op: 'tick', skipped: true, reason: 'lock_busy' });
    }
    try {
      const [rawLedger, rawState] = await Promise.all([
        redisCmd('GET', CRYPTO_LEDGER_KEY),
        redisCmd('GET', CRYPTO_STATE_KEY),
      ]);
      const ledger = parseLedger(rawLedger);
      const state = parseState(rawState);
      const openSymbols = ledger.entries
        .filter((e) => e && e.status === 'OPEN_PROSPECTIVE' && e.symbol)
        .map((e) => e.symbol);
      const fundingSymbols = ledger.entries
        .filter((e) => e && e.status === 'OPEN_PROSPECTIVE' && e.engine === 'ANCHOR_O1_CARRY' && e.symbol)
        .map((e) => e.symbol);

      const [liveSpot, fundingRes] = await Promise.all([
        fetchLiveSpotAndBtcRegime(openSymbols, { fetchImpl }),
        fetchLiveFundingApr(fundingSymbols, { fetchImpl }),
      ]);

      const evalRes = evaluateTrinityTick({
        ledger,
        state,
        liveSpot,
        fundingApr: fundingRes.fundingApr,
        fundingSource: fundingRes.source,
        nowIso,
      });

      if (!dryRun) {
        const writes = [redisCmd('SET', CRYPTO_STATE_KEY, JSON.stringify(evalRes.state))];
        if (evalRes.ledger_changed) {
          writes.push(redisCmd('SET', CRYPTO_LEDGER_KEY, JSON.stringify(evalRes.ledger)));
        }
        await Promise.all(writes);
        if (typeof sendTelegram === 'function' && evalRes.messages.length > 0) {
          for (const msg of evalRes.messages) {
            await sendTelegram(msg, { logPrefix: 'crypto_trinity' });
          }
        }
      }

      return res.status(200).json({
        ok: true,
        op: 'tick',
        dry_run: dryRun,
        timestamp_utc: nowIso,
        btc_price: liveSpot.btc_price,
        btc_sma50: liveSpot.btc_sma50,
        btc_sma100: liveSpot.btc_sma100,
        btc_kill_level: liveSpot.btc_kill_level,
        funding_source: fundingRes.source,
        live_prices: liveSpot.prices,
        live_funding_apr: fundingRes.fundingApr,
        closed_count: evalRes.closed_count,
        bep_move_count: evalRes.bep_move_count,
        alerts_sent: dryRun ? 0 : evalRes.messages.length,
        alerts_preview: dryRun ? evalRes.messages : undefined,
        stats: computeTrinityStats(evalRes.ledger),
      });
    } catch (e) {
      return res.status(500).json({ ok: false, op: 'tick', error: e.message });
    } finally {
      if (token) await releaseLock(redisCmd, CRYPTO_LOCK_KEY, token);
    }
  }

  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: `Method Not Allowed — op=${op} wajib POST` });
  }

  const body = (req.body && typeof req.body === 'object') ? req.body : null;
  const doNotify = req.query?.notify === '1' || req.query?.notify === 'true';

  if (op === 'scan') {
    const dryRun = req.query?.dry_run === '1' || req.query?.dry_run === 'true';
    const token = dryRun ? null : await acquireLock(redisCmd);
    if (!dryRun && !token) {
      return res.status(200).json({ ok: true, op: 'scan', skipped: true, reason: 'lock_busy' });
    }
    try {
      const ledger = parseLedger(await redisCmd('GET', CRYPTO_LEDGER_KEY));
      const scanRes = await scanTrinitySignals({ fetchImpl, nowIso, existingEntries: ledger.entries });
      if (!scanRes.ok) {
        return res.status(422).json({ ok: false, op: 'scan', reason: scanRes.reason });
      }
      const seen = new Set(ledger.entries.map((e) => e.signal_id));
      const added = [];
      for (const cand of scanRes.candidates) {
        if (seen.has(cand.signal_id)) continue;
        const checked = validateTrinitySignal(cand, { requireSl: true, allowMissingHash: false });
        if (checked.ok) {
          added.push(checked.signal);
          seen.add(checked.signal.signal_id);
        }
      }
      if (!dryRun && added.length > 0) {
        const nextLedger = {
          portfolio: PORTFOLIO_ID,
          mode: ENGINE_MODE,
          entries: [...added, ...ledger.entries].slice(0, MAX_LEDGER_ENTRIES),
          updated_at: nowIso,
        };
        const nextState = {
          ...parseState(await redisCmd('GET', CRYPTO_STATE_KEY)),
          last_ingest_utc: nowIso,
          last_signal_id: added[0].signal_id,
          last_regime: scanRes.regime,
          funding_source: scanRes.funding_source,
          btc_sma50: scanRes.regime.btc_sma50,
          btc_sma100: scanRes.regime.btc_sma100,
          btc_kill_level: scanRes.regime.btc_kill_level,
          updated_at: nowIso,
        };
        await Promise.all([
          redisCmd('SET', CRYPTO_LEDGER_KEY, JSON.stringify(nextLedger)),
          redisCmd('SET', CRYPTO_STATE_KEY, JSON.stringify(nextState)),
        ]);
        if (doNotify && typeof sendTelegram === 'function') {
          for (const sig of added) {
            const msg = formatTrinityTelegram(sig, 'signal');
            if (msg) await sendTelegram(msg, { logPrefix: 'crypto_trinity' });
          }
        }
        return res.status(200).json({
          ok: true,
          op: 'scan',
          dry_run: false,
          added_count: added.length,
          added,
          regime: scanRes.regime,
          stats: computeTrinityStats(nextLedger),
        });
      }
      return res.status(200).json({
        ok: true,
        op: 'scan',
        dry_run: dryRun,
        added_count: added.length,
        candidates: dryRun ? added : undefined,
        regime: scanRes.regime,
        stats: computeTrinityStats(ledger),
      });
    } finally {
      if (token) await releaseLock(redisCmd, CRYPTO_LOCK_KEY, token);
    }
  }

  if (op === 'ingest') {
    const check = validateTrinitySignal(body, { requireSl: true, allowMissingHash: false });
    if (!check.ok) {
      return res.status(422).json({ ok: false, reason: check.reason, error: check.error });
    }
    const token = await acquireLock(redisCmd);
    if (!token) {
      return res.status(200).json({ ok: true, op: 'ingest', skipped: true, reason: 'lock_busy' });
    }
    try {
      const ledger = parseLedger(await redisCmd('GET', CRYPTO_LEDGER_KEY));
      const existing = ledger.entries.find((e) => e && e.signal_id === check.signal.signal_id);
      if (existing) {
        return res.status(200).json({
          ok: true,
          op: 'ingest',
          skipped: true,
          reason: 'already_ingested',
          signal: existing,
          stats: computeTrinityStats(ledger),
        });
      }
      const nextEntries = [check.signal, ...ledger.entries].slice(0, MAX_LEDGER_ENTRIES);
      const nextLedger = { portfolio: PORTFOLIO_ID, mode: ENGINE_MODE, entries: nextEntries, updated_at: nowIso };
      const nextState = {
        ...parseState(await redisCmd('GET', CRYPTO_STATE_KEY)),
        last_ingest_utc: nowIso,
        last_signal_id: check.signal.signal_id,
        last_regime: check.signal.regime || null,
        updated_at: nowIso,
      };
      await Promise.all([
        redisCmd('SET', CRYPTO_LEDGER_KEY, JSON.stringify(nextLedger)),
        redisCmd('SET', CRYPTO_STATE_KEY, JSON.stringify(nextState)),
      ]);
      if (doNotify && typeof sendTelegram === 'function') {
        const msg = formatTrinityTelegram(check.signal, 'signal');
        if (msg) await sendTelegram(msg, { logPrefix: 'crypto_trinity' });
      }
      return res.status(200).json({
        ok: true,
        op: 'ingest',
        signal: check.signal,
        stats: computeTrinityStats(nextLedger),
      });
    } finally {
      await releaseLock(redisCmd, CRYPTO_LOCK_KEY, token);
    }
  }

  if (op === 'settle') {
    const signalId = String(body?.signal_id || '').trim();
    if (!signalId) {
      return res.status(422).json({ ok: false, reason: 'missing_signal_id', error: 'signal_id wajib diisi.' });
    }
    const netMaker = Number(body?.net_pct_maker ?? body?.net_pct);
    const net2x = Number(body?.net_pct_stress_2x ?? body?.net_pct);
    if (!Number.isFinite(netMaker) || !Number.isFinite(net2x)) {
      return res.status(422).json({ ok: false, reason: 'invalid_pnl', error: 'net_pct_maker dan net_pct_stress_2x wajib angka valid.' });
    }
    const token = await acquireLock(redisCmd);
    if (!token) {
      return res.status(200).json({ ok: true, op: 'settle', skipped: true, reason: 'lock_busy' });
    }
    try {
      const ledger = parseLedger(await redisCmd('GET', CRYPTO_LEDGER_KEY));
      const idx = ledger.entries.findIndex((e) => e && e.signal_id === signalId);
      if (idx === -1) {
        return res.status(404).json({ ok: false, reason: 'signal_not_found', error: `signal_id tidak ditemukan: ${signalId}` });
      }
      const target = ledger.entries[idx];
      if (target.status === 'SETTLED') {
        return res.status(200).json({
          ok: true,
          op: 'settle',
          skipped: true,
          reason: 'already_settled',
          signal: target,
          stats: computeTrinityStats(ledger),
        });
      }
      const settledObj = {
        settled_utc: body?.settled_utc || nowIso,
        exit_px: body?.exit_px != null && Number.isFinite(Number(body.exit_px)) ? roundN(Number(body.exit_px), 6) : null,
        exit_reason: String(body?.exit_reason || 'manual_or_scheduled_exit'),
        net_pct_maker: roundN(netMaker, 3),
        net_pct_stress_2x: roundN(net2x, 3),
      };
      const updatedEntry = { ...target, status: 'SETTLED', settled: settledObj };
      const nextEntries = [...ledger.entries];
      nextEntries[idx] = updatedEntry;
      const nextLedger = { portfolio: PORTFOLIO_ID, mode: ENGINE_MODE, entries: nextEntries, updated_at: nowIso };
      await redisCmd('SET', CRYPTO_LEDGER_KEY, JSON.stringify(nextLedger));
      if (doNotify && typeof sendTelegram === 'function') {
        const msg = formatTrinityTelegram(updatedEntry, 'settle');
        if (msg) await sendTelegram(msg, { logPrefix: 'crypto_trinity' });
      }
      return res.status(200).json({
        ok: true,
        op: 'settle',
        signal: updatedEntry,
        stats: computeTrinityStats(nextLedger),
      });
    } finally {
      await releaseLock(redisCmd, CRYPTO_LOCK_KEY, token);
    }
  }

  if (op === 'seed_paper') {
    const token = await acquireLock(redisCmd);
    if (!token) {
      return res.status(200).json({ ok: true, op: 'seed_paper', skipped: true, reason: 'lock_busy' });
    }
    try {
      const ledger = parseLedger(await redisCmd('GET', CRYPTO_LEDGER_KEY));
      const seen = new Set(ledger.entries.map((e) => e.signal_id));
      const added = [];
      for (const rawSig of INITIAL_PAPER_SIGNALS) {
        if (seen.has(rawSig.signal_id)) continue;
        const checked = validateTrinitySignal(rawSig, { requireSl: false, allowMissingHash: true });
        if (checked.ok) {
          added.push(checked.signal);
          seen.add(checked.signal.signal_id);
        }
      }
      if (!added.length) {
        return res.status(200).json({
          ok: true,
          op: 'seed_paper',
          skipped: true,
          reason: 'already_seeded',
          stats: computeTrinityStats(ledger),
        });
      }
      const nextLedger = {
        portfolio: PORTFOLIO_ID,
        mode: ENGINE_MODE,
        entries: [...added, ...ledger.entries].slice(0, MAX_LEDGER_ENTRIES),
        updated_at: nowIso,
      };
      const nextState = {
        ...parseState(await redisCmd('GET', CRYPTO_STATE_KEY)),
        last_ingest_utc: nowIso,
        last_signal_id: added[0].signal_id,
        last_regime: added[0].regime || null,
        updated_at: nowIso,
      };
      await Promise.all([
        redisCmd('SET', CRYPTO_LEDGER_KEY, JSON.stringify(nextLedger)),
        redisCmd('SET', CRYPTO_STATE_KEY, JSON.stringify(nextState)),
      ]);
      return res.status(200).json({
        ok: true,
        op: 'seed_paper',
        added_count: added.length,
        added,
        stats: computeTrinityStats(nextLedger),
      });
    } finally {
      await releaseLock(redisCmd, CRYPTO_LOCK_KEY, token);
    }
  }

  return res.status(400).json({ ok: false, error: `op tidak dikenali: ${op}. Gunakan status, ingest, settle, atau seed_paper.` });
}

module.exports = {
  CRYPTO_LEDGER_KEY,
  CRYPTO_STATE_KEY,
  CRYPTO_LOCK_KEY,
  PORTFOLIO_ID,
  ENGINE_MODE,
  ALLOWED_ENGINES,
  VERIFIED_PRIORS,
  INITIAL_PAPER_SIGNALS,
  canonicalStringify,
  computeSignalHash,
  verifySignalHash,
  validateTrinitySignal,
  computeTrinityStats,
  formatTrinityTelegram,
  parseLedger,
  parseState,
  computeSimpleMovingAverage,
  fetchLiveSpotAndBtcRegime,
  fetchLiveFundingApr,
  fetchStablecoinGrowth30d,
  scanTrinitySignals,
  evaluateTrinityTick,
  handleCryptoTrinity,
};
