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
    last_signal_id: null,
    last_regime: null,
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

  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: `Method Not Allowed — op=${op} wajib POST` });
  }

  const body = (req.body && typeof req.body === 'object') ? req.body : null;
  const doNotify = req.query?.notify === '1' || req.query?.notify === 'true';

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
  handleCryptoTrinity,
};
