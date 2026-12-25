// api/admin.js — consolidated admin endpoint
// GET/POST    /api/admin?action=health[&source=...]        → health check all sources
// GET/POST    /api/admin?action=redis-keys[&key=...]       → Redis key registry
// GET/POST/DELETE /api/admin?action=admin-prompts&key=...  → manage AI prompt templates
// GET         /api/admin?action=push                       → cron: send push notifications
//
// Auth: health/redis-keys/admin-prompts use x-admin-secret header
//       push uses x-cron-secret header
// Update cron-job.org URLs:
//   /api/health → /api/admin?action=health
//   /api/push   → /api/admin?action=push

const operationalEntry = require('./_aatas_operational_entry');
const { professionalPrompt } = require('./_aatas_professional_prompt');
const { SHADOW_ENABLED, groupHistory, summary: operationSummary } = require('./_aatas_operation');
const PUSH_KW  = require('./_push_keywords');
const newscat  = require('../newscat');
const { autoUpdateFundamentals, autoUpdateFundamentalsFromCalendar, _fetchCalendarEventsForFund, reconcileFundamentalKeys } = require('./_fundamental_parser');
// PLAN AC Tahap 1 (2026-09-06): mergeCbRate/CB_FALLBACK/RATES_CACHE_KEY/RATES_TTL_MS
// dipakai jalur auto untuk overlay suku bunga CB (cache saja, tanpa scrape) ke blok
// [DATA RILIS EKONOMI] — lihat _formatFundIndicatorLines.
const { getLiveCbRates, mergeCbRate, CB_FALLBACK, RATES_CACHE_KEY, RATES_TTL_MS } = require('./_cb_rates');
const { configureVapid, sendWebPush, subKey } = require('./_webpush');
const { isCronCall: _isCronCallReq, isCronDedupFresh } = require('./_cron_dedup');
const { resolveRedisCredentials } = require('./_redis');
const marketHours = require('./_market_hours');
const cb = require('./_circuit_breaker');
const rateLimit = require('./_ratelimit');
const { allowAiCall } = require('./_ai_guard');
const { isDeepSeekDisabled, getDeepSeekApiKey, getDeepSeekUrl, isRelinkActive, resolveDeepSeekCircuit } = require('./_deepseek');
const { requireAppKey, safeEqual } = require('./_app_key');
// PLAN AJ: alert harga manual tab Teknikal (numpang endpoint, slot function penuh).
const priceAlerts = require('./_price_alerts');
// Goldie v3.1 Signal-Only XAU/USD H1 (numpang endpoint, slot function penuh).
const goldie = require('./_goldie');
const { fetchYahooOhlcv1h, fetchFallbackCandles, shouldSendYahooAlert, mapYahooSymbolToDeriv, mapYahooSymbolToTwelveData, fetchDerivCandles, mergeVolumeByTimestamp } = require('./_ohlcv_fetch');
const { CURRENCIES, buildSmartBiasRows, buildPanelTone } = require('./_smart_bias');
const {loadMacroConditions}=require('./_macro_conditions_store');
const {buildMacroConditions,buildQualitativeBiasRows}=require('./_macro_candidate');
const statsNzCore=require('./_statsnz_core');
const fsoCore=require('./_fso_core');
const institutionViews = require('./_institution_views');
const { computePrimeExecution, resampleCandles } = require('./_prime_execution');
const manualAnalysis = require('./_manual_analysis');
const analysisFollowUp = require('./_analysis_follow_up');
const { buildPairContext, computeCurrencyStrength } = require('./_pair_context');
const { validateTightenSl, computePreventiveTightenSl, _evaluateManaged, _aggManagementStats, isCorroborated, isManagedPending } = require('./_position_review');
const { isCorrelatedExposureBlocked, correlatedExposureBlock, isClosedEarly, isManagedResolved, isLiveExposure, isTimingConflictBlocked, isInvalidationTriggered, INVALIDATION_TRIGGER_TYPES, INVALIDATION_TRIGGER_DIRECTIONS, INVALIDATION_TRIGGER_TIMEFRAMES, CORRELATED_PAIRS, POLICY_VERSION, POLICY_EPOCHS, policyVersionForTs, AATAS_EPOCH, isGoldRegimeBlocked } = require('./_auto_entry_guard');
const { computeLevelCandidates } = require('./_levels');
const { bindExecutionContract, validateStoredExecutionContract } = require('./_aatas_execution_contract');
const { buildAcademyShadow, mergeAcademyShadow, applyCompletedEventReactions, rankAcademyCohort } = require('./_aatas_academy');
const {
  buildEntryOptimizationShadow,
  mergeEntryOptimizationShadow,
  applyEntryOptimizationShadow,
} = require('./_aatas_entry_optimization');
const { handleAatasDet } = require('./_aatas_det_handler');
const { handleAatasAj } = require('./_aatas_aj_handler');
const { handleCryptoTrinity } = require('./_crypto_trinity');

// Keputusan user 2026-10-02: selama fase pengumpulan data, Gate B tidak boleh
// menghentikan kandidat baru berdasarkan rolling realized-R. Kode/perhitungannya
// tetap berada di _auto_entry_guard.js beserta tesnya agar dapat diaktifkan lagi
// secara eksplisit setelah sampel cukup; Gate lain tetap aktif.
const GATE_B_DRAWDOWN_ENABLED = false;

// Gate D live-sign lookup (audit 2026-08-16): terjemahkan simbol Yahoo di
// CORRELATED_PAIRS ke label instrumen api/correlations.js, supaya sign statis di
// tabel itu bisa ditimpa kalau sistem SENDIRI sudah mendeteksi pergeseran rezim
// nyata. SENGAJA pakai `anomalies` (syarat |r20-r60|>0,4, ambang yang sudah dipakai
// & tervalidasi di tempat lain di correlations.js), BUKAN r20 mentah — r20 harian itu
// berisik (bisa lintas-nol tanpa perubahan rezim sungguhan untuk pasangan yang
// korelasinya memang tidak kuat); menimpa asumsi hasil riset manual dengan noise
// harian berisiko MENURUNKAN kualitas gate, bukan menaikkan (diskusi user
// 2026-08-16). Kalau tidak ada anomali terdeteksi untuk pasangan ini, diam-diam
// TIDAK override -> tetap pakai sign statis yang sudah diriset. Pasangan yang salah
// satu legnya bukan instrumen langsung di correlations.js (mis. CHFJPY=X, cross rate
// yang tidak difetch sendiri) juga sengaja TIDAK dipetakan -> fallback sign statis.
const CORR_SYMBOL_TO_LABEL = {
  'DX-Y.NYB': 'DXY', 'EURUSD=X': 'EUR', 'GBPUSD=X': 'GBP', 'USDJPY=X': 'JPY',
  'AUDUSD=X': 'AUD', 'USDCAD=X': 'CAD', 'NZDUSD=X': 'NZD', 'USDCHF=X': 'CHF',
  'GC=F': 'Gold',
};
function _buildLiveCorrSign(corrData) {
  if (!corrData || !Array.isArray(corrData.anomalies)) return null;
  const out = {};
  for (const { a, b } of CORRELATED_PAIRS) {
    const la = CORR_SYMBOL_TO_LABEL[a], lb = CORR_SYMBOL_TO_LABEL[b];
    if (!la || !lb) continue;
    const anomaly = corrData.anomalies.find(x => x.pair === `${la}|${lb}` || x.pair === `${lb}|${la}`);
    if (!anomaly || anomaly.r20 == null) continue;
    out[`${a}|${b}`] = anomaly.r20 >= 0 ? 'positive' : 'negative';
  }
  return out;
}

// Kalimat penjelas Gate D untuk entri ghost (2026-08-31, `canceled_detail`). Dibuat di
// server, BUKAN di frontend, karena satu-satunya saat kebenarannya bisa dipastikan adalah
// detik gate menyala: partner yang mengikat bisa saja sudah closed/expired waktu user
// membuka kartunya nanti, jadi rekonstruksi di klien akan menebak, bukan melaporkan.
// Sengaja menyebut nama pair pengikat + bias + status + angka korelasinya: keluhan yang
// memicu ini persis karena user mengecek pair yang dibatalkan, tidak menemukan entri
// ganda di sana (memang tidak ada — yang mengikat pair LAIN), dan menyimpulkan gate-nya
// salah nyala.
function _formatCorrelationBlockDetail(block) {
  if (!block) return null;
  const label = block.partner_label
    || (OHLCV_FIXED_PAIRS.find(p => p.symbol === block.partner) || {}).label
    || block.partner;
  const statusTxt = block.partner_status === 'open' ? 'sudah terisi (open)' : 'masih menunggu fill (pending)';
  const rTxt = block.r != null
    ? ` (r=${String(block.r).replace('.', ',')}, riset ${block.r_asof || '—'})`
    : ' (tanda korelasi dari data live hari itu, bukan angka riset statis)';
  const arah = block.sign === 'positive'
    ? 'korelasi positif, jadi bias yang SAMA dihitung sebagai satu taruhan arah yang sama'
    : 'korelasi negatif, jadi bias yang BERLAWANAN dihitung sebagai satu taruhan arah yang sama';
  return `Yang mengikat exposure BUKAN pair ini sendiri (pair ini tidak punya entri ganda), melainkan ${label} ${block.partner_bias || '—'} yang ${statusTxt}: ${arah}${rTxt}.`;
}

// Actions callable from the frontend without a secret → rate-limited per IP.
// AI-triggering actions get a tighter budget than cache reads.
const PUBLIC_ACTION_LIMITS = {
  fundamental_get:      30,
  fundamental_refresh:  10,
  fundamental_analysis:  5,
  ohlcv_read:           30,
  ohlcv_chart:          30,
  ohlcv_analyze:         5,
  analysis_follow_up:   30,
  ohlcv_critic:          3,
  ohlcv_dashboard:      30,
  smart_bias:           20,
  institution_views:    20,
  prime_execution:      20,
  setup_stats:          20,
  polymarket:           30,
  gdpnow:               10,
  price_alerts:         60,
};

module.exports = async function handler(req, res) {
  if (requireAppKey(req, res)) return; // gate APP_KEY (cron/admin secret lolos) — lihat api/_app_key.js
  const action = req.query.action;

  // Cron traffic (Vercel cron header atau secret valid) tidak pernah kena 429
  const isCron = req.headers['x-vercel-cron'] === '1' ||
    (process.env.CRON_SECRET && (
      safeEqual(req.headers['x-cron-secret']  || '', process.env.CRON_SECRET) ||
      safeEqual(req.headers['x-admin-secret'] || '', process.env.CRON_SECRET)));
  // Pause AATAS selama investigasi bandwidth; jalur publik/manual tetap aktif.
  // Hanya request terautentikasi yang mendapat status pause agar scope developer
  // tidak bocor. Dibuka kembali hanya setelah perbaikan dan verifikasi kuota.
  const aatasPaused = process.env.AATAS_PAUSED !== '0';
  if (action === 'setup_stats' && req.query.scope === 'auto' && req.query.source === 'dashboard') {
    return autoDashboardStatsHandler(req, res, aatasPaused);
  }
  const autoAnalyze = action === 'ohlcv_analyze' && (req.query.auto === '1' || req.body?.auto === 1 || req.body?.auto === true);
  const autoAction = (action === 'setup_stats' && req.query.scope === 'auto') || autoAnalyze ||
    ['position_review', 'friday_tighten', 'setup_log_archive'].includes(action);
  if (aatasPaused && isCron && autoAction) {
    return res.status(503).json({ error: 'AATAS sementara dihentikan untuk investigasi bandwidth', paused: true });
  }
  if (!isCron && PUBLIC_ACTION_LIMITS[action]) {
    if (await rateLimit(req, res, { limit: PUBLIC_ACTION_LIMITS[action], windowSecs: 60, endpoint: `admin_${action}` })) return;
  }
  if (action === 'health')        return healthHandler(req, res);
  if (action === 'redis-keys')    return redisKeysHandler(req, res);
  if (action === 'admin-prompts') return adminPromptsHandler(req, res);
  if (action === 'push')                return pushHandler(req, res);
  if (action === 'inflation_staleness_check') return inflationStalenessCheckHandler(req, res);
  if (action === 'fundamental_get')     return fundamentalGetHandler(req, res);
  if (action === 'fundamental_seed')    return fundamentalSeedHandler(req, res);
  if (action === 'fundamental_refresh') return fundamentalRefreshHandler(req, res);
  if (action === 'fundamental_analysis') return fundamentalAnalysisHandler(req, res);
  if (action === 'journal_import')      return journalImportHandler(req, res);
  if (action === 'circuit-reset')       return circuitResetHandler(req, res);
  if (action === 'circuit-status')      return circuitStatusHandler(req, res);
  if (action === 'deepseek_balance')    return deepseekBalanceHandler(req, res);
  if (action === 'gdpnow')             return gdpnowHandler(req, res);
  if (action === 'ohlcv_sync')         return ohlcvSyncHandler(req, res);
  if (action === 'ohlcv_read')         return ohlcvReadHandler(req, res);
  if (action === 'ohlcv_chart')        return ohlcvChartHandler(req, res);
  if (action === 'ohlcv_analyze')      return ohlcvAnalyzeHandler(req, res);
  if (action === 'analysis_follow_up') return analysisFollowUpHandler(req, res);
  if (action === 'ohlcv_critic')       return ohlcvCriticHandler(req, res);
  if (action === 'ohlcv_dashboard')    return ohlcvDashboardHandler(req, res);
  if (action === 'smart_bias')         return smartBiasHandler(req, res);
  if (action === 'institution_views')  return institutionViewsHandler(req, res);
  if (action === 'statsnz_core')       return statsNzCoreHandler(req, res);
  if (action === 'fso_core')           return fsoCoreHandler(req, res);
  if (action === 'prime_execution')    return primeExecutionHandler(req, res);
  if (action === 'setup_stats')        return setupStatsHandler(req, res);
  if (action === 'setup_override')     return setupOverrideHandler(req, res);
  if (action === 'position_review')    return positionReviewHandler(req, res);
  if (action === 'friday_tighten')     return fridayTightenHandler(req, res);
  if (action === 'polymarket')         return polymarketHandler(req, res);
  if (action === 'push_subscribe_dev') return pushSubscribeDevHandler(req, res);
  if (action === 'price_alerts')       return priceAlertsHandler(req, res);
  if (action === 'goldie_tick')        return goldieTickHandler(req, res, isCron);
  if (action === 'setup_log_archive')  return setupLogArchiveHandler(req, res);
  if (action === 'aatas_det')          return handleAatasDet(req, res, { isCron, redisCmd });
  if (action === 'aatas_aj')           return handleAatasAj(req, res, { isCron, redisCmd });
  if (action === 'crypto_trinity')     return handleCryptoTrinity(req, res, { isCron, redisCmd, sendTelegram: _sendTelegramRaw });
  return res.status(400).json({ error: 'Missing ?action= — use health, redis-keys, admin-prompts, push, inflation_staleness_check, fundamental_get, fundamental_seed, fundamental_refresh, fundamental_analysis, journal_import, circuit-reset, circuit-status, deepseek_balance, gdpnow, ohlcv_sync, ohlcv_read, ohlcv_chart, ohlcv_analyze, ohlcv_critic, ohlcv_dashboard, smart_bias, institution_views, statsnz_core, fso_core, prime_execution, setup_stats, setup_override, position_review, friday_tighten, polymarket, push_subscribe_dev, price_alerts, setup_log_archive, or aatas_det' });
};

// ── Shared Redis helper ────────────────────────────────────────────────────────

// Watcher VPS hanya perlu setup yang benar-benar open beserta levelnya. Riwayat
// lengkap tetap berada di key utama untuk statistik, audit, dan evaluasi TP/SL.
// Keduanya harus ditulis bersamaan agar watcher tidak memakai snapshot status lama.
const AUTO_SETUP_LOG_KEY = 'setup_log_auto:v1';
const AUTO_SETUP_WATCH_KEY = 'setup_watch_open:v1';

async function redisCmd(...args) {
  const REDIS_URL   = process.env.UPSTASH_REDIS_REST_URL;
  const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!REDIS_URL || !REDIS_TOKEN) return null;
  return (await redisRequest(REDIS_URL, REDIS_TOKEN, args)).result;
}

async function redisRequest(url, token, args) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(5000),
  });
  return r.json();
}

// Upstash REST /multi-exec menjalankan seluruh command sebagai satu transaksi.
// Ini menghindari jendela kecil di mana log utama sudah berubah tetapi watcher
// masih membaca daftar open yang lama (atau sebaliknya).
async function redisMultiExec(commands) {
  const REDIS_URL   = process.env.UPSTASH_REDIS_REST_URL;
  const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!REDIS_URL || !REDIS_TOKEN) return null;
  const r = await fetch(`${REDIS_URL}/multi-exec`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(5000),
  });
  const rows = await r.json();
  if (!r.ok || !Array.isArray(rows) || rows.some(row => row && row.error)) {
    const detail = Array.isArray(rows)
      ? rows.find(row => row && row.error)?.error
      : 'respons transaksi Redis tidak valid';
    throw new Error(`Redis multi-exec gagal: ${detail || r.status}`);
  }
  return rows.map(row => row?.result);
}

// Pure/testable. Sengaja mempertahankan aturan watcher lama: hanya `open` dan
// level SL/TP numerik yang boleh masuk; field historis besar tidak ikut dikirim.
function _buildAutoSetupWatchlist(log) {
  if (!Array.isArray(log)) return [];
  return log.filter(s => s && s.status === 'open').map(s => ({
    symbol: s.symbol, bias: s.bias, sl: parseFloat(s.sl), tp: parseFloat(s.tp),
  })).filter(s => Number.isFinite(s.sl) && Number.isFinite(s.tp));
}

async function persistAutoSetupLog(log) {
  const entries = Array.isArray(log) ? log : [];
  return redisMultiExec([
    ['SET', AUTO_SETUP_LOG_KEY, JSON.stringify(entries)],
    ['SET', AUTO_SETUP_WATCH_KEY, JSON.stringify(_buildAutoSetupWatchlist(entries))],
  ]);
}

async function persistSetupLog(key, log) {
  if (key === AUTO_SETUP_LOG_KEY) return persistAutoSetupLog(log);
  return redisCmd('SET', key, JSON.stringify(log));
}

// ── Arsip setup_log_auto:v1 sebelum tergeser cap 200 (audit 2026-08-27) ────────
// Populasi AATAS v2 (policy_v>=31) baru n=5 (0 closed) saat audit ditulis — laju
// pengisian ~1.5 entri/hari BARU menyentuh cap 200 sekitar 9 minggu lagi, TAPI
// begitu tersentuh, entri tertua (bisa termasuk sampel n>=30 yang jadi dasar
// statistik AATAS) tergeser keluar PERMANEN (setup_log_auto:v1 ditulis via SET
// overwrite penuh, bukan append — lihat api/admin.js .slice(0,200) di jalur
// tulis auto-entry). Handler ini MURNI ADDITIVE dan read-mostly terhadap
// setup_log_auto:v1: baca apa adanya, gabung (dedup by id) ke key TERPISAH
// `setup_log_auto_archive:v1` (cap jauh lebih besar, 5000 — bukan 200). TIDAK
// PERNAH menulis balik ke setup_log_auto:v1 dan TIDAK menyentuh gate/keputusan
// auto-entry apa pun — nol risiko terhadap alur trading yang sedang berjalan.
// Dipicu terjadwal dari .github/workflows/setup-log-archive.yml (GH Actions),
// pola sama persis dengan setup-tp-sl-watch.yml (fallback GH Actions paralel
// daemon Railway, auth x-admin-secret/x-cron-secret === CRON_SECRET).
async function setupLogArchiveHandler(req, res) {
  if (req.method === 'OPTIONS') return res.status(204).end();
  const CRON_SECRET = process.env.CRON_SECRET;
  const secret = req.headers['x-admin-secret'] || req.headers['x-cron-secret'];
  const isVercelCron = req.headers['x-vercel-cron'] === '1';
  if (!isVercelCron && (!CRON_SECRET || !safeEqual(secret || '', CRON_SECRET))) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const rawCurrent = await redisCmd('GET', 'setup_log_auto:v1');
    const current = rawCurrent ? JSON.parse(rawCurrent) : [];
    const rawArchive = await redisCmd('GET', 'setup_log_auto_archive:v1');
    const archiveParsed = rawArchive ? JSON.parse(rawArchive) : [];
    const archive = Array.isArray(archiveParsed) ? archiveParsed : [];
    const { mergeSetupArchive } = require('./_data_values');
    const merged = mergeSetupArchive(archive, current);
    if (JSON.stringify(archive) !== JSON.stringify(merged.entries)) {
      await redisCmd('SET', 'setup_log_auto_archive:v1', JSON.stringify(merged.entries));
    }
    return res.status(200).json({ ok: true, current_total: Array.isArray(current) ? current.length : 0, archive_total: merged.entries.length, added: merged.added, updated: merged.updated });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

// BUG DITEMUKAN & DIFIX (2026-07-25, audit lanjutan pasca-insiden GC=F): lock
// `lock:setuplog_write:*` sebelumnya SELALU dicoba SEKALI lalu skip-diam-diam kalau
// gagal (fail-open) — cukup aman untuk tick evaluasi pasif (self-healing tick
// berikutnya), TAPI fatal untuk jalur penulisan SINYAL AUTO-ENTRY: kalau lock kebetulan
// dipegang proses lain (makin mungkin sekarang setelah lebih banyak handler ikut pakai
// lock yang sama), satu panggilan AI yang sudah selesai & sukses bisa hilang TANPA JEJAK
// selain console.warn — sinyal trading nyata lenyap begitu saja. Helper ini retry
// singkat (default 4x, jeda 300ms, total <=1.2 detik — kecil dibanding latensi AI call
// yang sudah puluhan detik) sebelum benar-benar menyerah, dipakai KHUSUS di jalur tulis
// yang konsekuensinya nyata kalau hilang (bukan di tick evaluasi pasif yang memang
// sengaja fail-open cepat).
async function _acquireLockWithRetry(lockKey, { retries = 4, delayMs = 300, ttlSec = 10 } = {}) {
  for (let i = 0; i <= retries; i++) {
    const got = await redisCmd('SET', lockKey, '1', 'NX', 'EX', String(ttlSec)).catch(() => null);
    if (got === 'OK') return true;
    if (i < retries) await new Promise(r => setTimeout(r, delayMs));
  }
  return false;
}

// ── Health handler (was api/health.js) ────────────────────────────────────────

const HEALTH_CORS            = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' };
const HEALTH_ALERT_THRESHOLD = 2 * 60 * 60 * 1000;
const HEALTH_REDIS_KEY       = 'health_last_ok';
// Hash "sumber ini sedang/pernah DOWN sejak kapan" — dipakai deteksi PULIH yang benar
// (audit S336). Field dihapus begitu sumbernya OK lagi, jadi hash ini hampir selalu kosong.
const HEALTH_DOWN_KEY        = 'health_down_since';
const HEALTH_RECOVER_THRESHOLD_MS = 5 * 60 * 1000; // 5 min down before recovery event

// Maps each health source to the Redis cache keys it populates.
// When a source goes DOWN, its cache is cleared so the next live request
// fetches fresh data immediately after recovery rather than serving stale.
const SOURCE_CACHE_KEYS = {
  fred:           ['real_yields', 'risk_regime'],
  yahoo_move:     ['risk_regime'],
  financialjuice: ['rss_cache'],
  cftc:           ['cot_cache_v2'],
  forexfactory:   [],
  redis:          [], // can't clear Redis keys if Redis itself is down
  vps_heartbeat:  [], // tidak ada cache turunan — hanya sinyal umur beat
  data_freshness: [], // self-heal-nya trigger ohlcv_sync (lihat trySelfHealOhlcvSync), bukan clear cache
};

// Dipakai bersama sendHealthTelegram (alert developer) & _notifyAutoEntryTelegram
// (2026-09-06, notifikasi siklus sinyal auto-entry) — satu chat Telegram yang sama
// (TELEGRAM_CHAT_ID), `logPrefix` cuma beda label di log kalau gagal kirim.
async function _sendTelegramRaw(text, { logPrefix = 'Telegram' } = {}) {
  const TG_TOKEN   = process.env.TELEGRAM_BOT_TOKEN;
  const TG_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
  if (!TG_TOKEN || !TG_CHAT_ID) return;
  try {
    await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TG_CHAT_ID, text, parse_mode: 'Markdown', disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10000),
    });
  } catch(e) { console.warn(`${logPrefix}: Telegram alert failed:`, e.message); }
}

async function sendHealthTelegram(text) {
  return _sendTelegramRaw(text, { logPrefix: 'health' });
}

// M1 (audit 2026-07-18): Yahoo Finance = titik gagal tunggal semua candle FX.
// Counter "gagal beruntun" dihitung per-RUN ohlcv_sync (bukan per-pair) — hanya
// naik kalau SEMUA pair butuh fallback/gagal di run itu (sinyal Yahoo down
// sistemik, bukan hiccup 1 simbol). Reset ke 0 begitu ada 1 pair sukses via Yahoo.
async function trackYahooHealth(yahooFullyDownThisRun) {
  try {
    if (!yahooFullyDownThisRun) {
      await redisCmd('DEL', 'yahoo_fail_streak');
      return;
    }
    const streak = Number(await redisCmd('INCR', 'yahoo_fail_streak')) || 1;
    const lastAlertRaw = await redisCmd('GET', 'yahoo_last_alert_ts');
    const lastAlertTs = lastAlertRaw ? Number(lastAlertRaw) : 0;
    const now = Date.now();
    if (shouldSendYahooAlert(streak, lastAlertTs, now)) {
      await sendHealthTelegram(
        `🔴 *Daun Merah — Yahoo Finance OHLCV Down*\n\n` +
        `${streak}x sync beruntun: semua pair jatuh ke fallback Twelve Data atau gagal total.\n` +
        `Cek status Yahoo Finance / kemungkinan IP block Vercel.\n\n` +
        `_Dicek: ${new Date(now).toISOString().substring(0, 16)} UTC_`
      );
      await redisCmd('SET', 'yahoo_last_alert_ts', String(now));
    }
  } catch (e) { console.warn('trackYahooHealth failed:', e.message); }
}

// 2026-08-13 (diskusi user, daun_merah.md Session 313): sejak fallback lintas-vendor
// dihentikan untuk pair yang primary-nya Deriv (lihat komentar di ohlcvSyncHandler —
// campur candle Deriv+Yahoo/Twelve Data di array yang sama dipakai evaluasi SL/TP
// auto-entry lebih berisiko daripada cache sedikit basi), kalau Deriv down cache
// TIDAK ter-refresh sama sekali (bukan diam-diam ganti vendor) — user perlu tahu ini
// terjadi, bukan cuma log server yang tidak pernah dilihat. Pola SAMA persis dengan
// trackYahooHealth (reuse shouldSendYahooAlert, generic pure function walau namanya
// Yahoo — threshold 3x sync beruntun, cooldown 6 jam) supaya satu mekanisme alert
// konsisten, bukan reinvent.
async function trackDerivHealth(derivFullyDownThisRun) {
  try {
    if (!derivFullyDownThisRun) {
      await redisCmd('DEL', 'deriv_fail_streak');
      return;
    }
    const streak = Number(await redisCmd('INCR', 'deriv_fail_streak')) || 1;
    const lastAlertRaw = await redisCmd('GET', 'deriv_last_alert_ts');
    const lastAlertTs = lastAlertRaw ? Number(lastAlertRaw) : 0;
    const now = Date.now();
    if (shouldSendYahooAlert(streak, lastAlertTs, now)) {
      await sendHealthTelegram(
        `🔴 *Daun Merah — Deriv OHLCV Down*\n\n` +
        `${streak}x sync beruntun: semua pair primary Deriv gagal fetch. Cache TIDAK di-fallback ke Yahoo/Twelve Data (kebijakan sejak Session 313 — hindari campur skala harga vendor di evaluasi SL/TP) — data candle akan makin basi sampai Deriv pulih.\n` +
        `Cek status Deriv API (\`api.derivws.com\`).\n\n` +
        `_Dicek: ${new Date(now).toISOString().substring(0, 16)} UTC_`
      );
      await redisCmd('SET', 'deriv_last_alert_ts', String(now));
    }
  } catch (e) { console.warn('trackDerivHealth failed:', e.message); }
}

async function probeFred() {
  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) return { status: 'UNCONFIGURED', note: 'FRED_API_KEY not set' };
  const r = await fetch(
    `https://api.stlouisfed.org/fred/series/observations?series_id=VIXCLS&api_key=${apiKey}&limit=1&sort_order=desc&file_type=json`,
    { headers: { 'User-Agent': 'DaunMerah/1.0' }, signal: AbortSignal.timeout(10000) }
  );
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const json = await r.json();
  const obs = (json.observations || []).filter(o => o.value !== '.');
  if (obs.length === 0) throw new Error('No observations returned');
  return { latest_date: obs[0].date, series: 'VIXCLS' };
}

async function probeYahooMove() {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastError;
  for (const host of hosts) {
    try {
      const r = await fetch(`https://${host}/v8/finance/chart/%5EMOVE?range=1d&interval=5m`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const json = await r.json();
      const price = json?.chart?.result?.[0]?.meta?.regularMarketPrice;
      if (!price || price <= 0) throw new Error('no valid MOVE price');
      return { price: +Number(price).toFixed(1), host };
    } catch (e) {
      lastError = e;
    }
  }
  throw new Error(`both Yahoo MOVE hosts failed: ${lastError?.message || 'unknown error'}`);
}

async function probeForexFactory() {
  const r = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.xml', {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DaunMerah/1.0)' },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const txt = await r.text();
  if (!txt.includes('<eventInfo>') && !txt.includes('<event>')) throw new Error('Unexpected XML structure');
  return { size_bytes: txt.length };
}

// PLAN U-3 lanjutan (2026-07-20): probe di atas ('forexfactory') cek sumber XML lama yang
// SUDAH TIDAK dipakai lagi sejak calendar.js pindah ke TradingView (session 2026-07-13,
// fallback FF dihapus) — jadi tidak pernah membuktikan calendar_v1 sendiri sehat. Cache ini
// yang benar-benar dipakai fundamental_shock (U-1) & filter berita keras auto-entry (U-3);
// kalau pipeline TradingView->Redis rusak diam-diam (bukan sumbernya, tapi proses tulisnya),
// probe lama tetap bilang OK padahal calendar_v1 basi. Probe ini baca calendar_v1 LANGSUNG.
async function probeCalendarCache() {
  const raw = await redisCmd('GET', 'calendar_v1');
  if (!raw) throw new Error('calendar_v1 kosong/belum pernah ter-fetch');
  let obj;
  try { obj = JSON.parse(raw); } catch (e) { throw new Error('calendar_v1 tidak valid JSON'); }
  const fetchedAtMs = obj.fetched_at ? new Date(obj.fetched_at).getTime() : NaN;
  if (isNaN(fetchedAtMs)) throw new Error('calendar_v1 tanpa fetched_at yang valid');
  const ageMins = Math.round((Date.now() - fetchedAtMs) / 60000);
  const STALE_THRESHOLD_MINS = 180; // 3 jam — longgar dari cadence normal (polling user tiap 90s + digest cron), cukup ketat untuk menangkap pipeline yang benar-benar mati
  if (ageMins > STALE_THRESHOLD_MINS) {
    throw new Error(`calendar_v1 basi: ${ageMins} menit sejak fetch terakhir (ambang ${STALE_THRESHOLD_MINS})`);
  }
  return { age_mins: ageMins, event_count: Array.isArray(obj.events) ? obj.events.length : null, source: obj.source || null };
}

async function probeFinancialJuice() {
  const r = await fetch('https://www.financialjuice.com/feed.ashx?xy=rss', {
    headers: {
      'User-Agent': 'Feedly/1.0 (+http://www.feedly.com/fetcher.html; like FeedFetcher-Google)',
      'Referer': 'https://www.financialjuice.com/',
      'Accept': 'application/rss+xml,*/*',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const txt = await r.text();
  if (!txt.includes('<rss')) throw new Error('Response is not valid RSS');
  return { size_bytes: txt.length };
}

async function probeCFTC() {
  const r = await fetch('https://www.cftc.gov/dea/options/financial_lof.htm', {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DaunMerah/1.0)' },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const txt = await r.text();
  if (!txt.includes('EURO FX') && !txt.includes('JAPANESE YEN')) throw new Error('Currency data not found in page');
  return { size_bytes: txt.length };
}

async function probeRedis() {
  const result = await redisCmd('PING');
  if (result !== 'PONG') throw new Error(`Unexpected PING response: ${result}`);
  return {};
}

// Plan Q-1: daemon vps/heartbeat.js (Render free tier) menulis epoch tiap 60s
// dengan TTL 300s (EX 300) — key otomatis hilang kalau proses berhenti kirim
// beat. Key hilang PADAHAL 'vps:heartbeat:configured' (marker permanen, tanpa
// TTL, ditulis sekali oleh heartbeat.js saat beat pertama) sudah ada berarti
// daemon sempat jalan lalu benar-benar mati — itu baru DOWN asli (alert
// Telegram). Kalau marker itu SENDIRI belum ada, artinya Render belum pernah
// di-deploy — status UNCONFIGURED (pola sama probeFred), BUKAN DOWN, supaya
// tidak spam alert sebelum user sempat deploy. Gate Q-1: tidak boleh ada gap
// >5 menit selama 7 hari berturut-turut, dihitung SETELAH daemon terkonfirmasi jalan.
async function probeVpsHeartbeat() {
  const raw = await redisCmd('GET', 'vps:heartbeat');
  if (raw) {
    const ageMs = Date.now() - Number(raw) * 1000;
    if (ageMs > 5 * 60 * 1000) throw new Error(`Heartbeat basi: ${Math.round(ageMs / 1000)}s sejak beat terakhir`);
    return { age_seconds: Math.round(ageMs / 1000) };
  }
  const everConfigured = await redisCmd('GET', 'vps:heartbeat:configured');
  if (!everConfigured) return { status: 'UNCONFIGURED', note: 'Render belum di-deploy — lihat vps/README-deploy.md' };
  throw new Error('vps:heartbeat hilang >5 menit — daemon sempat aktif, sekarang tidak terdeteksi');
}

// SELF-HEALING sisi Vercel (jalan walau daemon Railway mati total): probe umur
// candle sentinel EURUSD. Basi >3 jam saat market FX buka = SEMUA jalur pengisi
// (stream daemon, cron daemon, GH Actions) sedang gagal → healthHandler tidak
// cuma melapor DOWN tapi langsung memicu ohlcv_sync (lihat trySelfHealOhlcvSync).
// Kunci dedup Redis `selfheal:ohlcv_sync` SENGAJA sama dengan supervisor
// vps/daemon.js — dua lapisan ini saling dedup, tidak dobel trigger.
async function probeDataFreshness() {
  const raw = await redisCmd('GET', 'ohlcv:EURUSD=X:1h');
  let arr = null;
  try { arr = raw ? JSON.parse(raw) : null; } catch(_) { arr = null; }
  const newest = marketHours.newestCandleEpoch(arr);
  const ageMins = newest != null ? Math.round((Date.now() - newest * 1000) / 60000) : null;
  if (!marketHours.isFxMarketOpen(new Date())) {
    return { note: 'market FX tutup — umur candle tidak dinilai', candle_age_mins: ageMins, sentinel: 'EURUSD=X' };
  }
  if (marketHours.isCandleStale(arr, Date.now())) {
    throw new Error(newest == null
      ? 'ohlcv:EURUSD=X:1h kosong/tidak terbaca padahal market buka'
      : `candle terakhir ${ageMins} menit lalu (ambang 180) padahal market buka`);
  }
  return { candle_age_mins: ageMins, sentinel: 'EURUSD=X' };
}

// Fire-and-forget self-heal: NX 1 jam anti spam, lalu panggil ohlcv_sync di
// host sendiri. Timeout klien 5 detik DISENGAJA pendek — begitu request sampai,
// invocation ohlcv_sync jalan sampai selesai di function-nya sendiri (maxDuration
// 60s) walau klien ini sudah putus; health check tidak perlu menunggu hasilnya.
async function trySelfHealOhlcvSync(req) {
  const CRON_SECRET = process.env.CRON_SECRET;
  if (!CRON_SECRET) return { attempted: false, reason: 'CRON_SECRET kosong' };
  try {
    const got = await redisCmd('SET', 'selfheal:ohlcv_sync', '1', 'NX', 'EX', 3600);
    if (got !== 'OK') return { attempted: false, reason: 'heal sudah dicoba <1 jam lalu, masih menunggu hasil' };
  } catch(e) { return { attempted: false, reason: `Redis: ${e.message}` }; }
  const host = req.headers.host || 'financial-feed-app.vercel.app';
  try {
    await fetch(`https://${host}/api/admin?action=ohlcv_sync`, {
      headers: { 'x-cron-secret': CRON_SECRET },
      signal: AbortSignal.timeout(5000),
    });
    console.log('health: self-heal — ohlcv_sync dipicu karena candle sentinel basi saat market buka');
    return { attempted: true };
  } catch(e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') {
      console.log('health: self-heal — ohlcv_sync dipicu (fire-and-forget, klien putus duluan by design)');
      return { attempted: true, note: 'fire-and-forget' };
    }
    return { attempted: false, reason: e.message };
  }
}

const PROBES = {
  fred:           { fn: probeFred,           label: 'FRED API' },
  yahoo_move:     { fn: probeYahooMove,      label: 'MOVE Index (Yahoo)' },
  forexfactory:   { fn: probeForexFactory,   label: 'ForexFactory' },
  calendar_cache: { fn: probeCalendarCache,  label: 'Calendar Cache (calendar_v1, fundamental_shock)' },
  financialjuice: { fn: probeFinancialJuice, label: 'FinancialJuice RSS' },
  cftc:           { fn: probeCFTC,           label: 'CFTC COT' },
  redis:          { fn: probeRedis,          label: 'Upstash Redis' },
  vps_heartbeat:  { fn: probeVpsHeartbeat,   label: 'VPS Heartbeat (Plan Q-1)' },
  data_freshness: { fn: probeDataFreshness,  label: 'Data Freshness (candle FX)' },
};

async function healthHandler(req, res) {
  Object.entries(HEALTH_CORS).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') return res.status(204).end();

  const CRON_SECRET = process.env.CRON_SECRET;
  if (!CRON_SECRET || !safeEqual(req.headers['x-admin-secret'] || '', CRON_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized — set x-admin-secret header' });
  }

  const singleSource = req.query.source;
  const targetProbes = singleSource
    ? (PROBES[singleSource] ? { [singleSource]: PROBES[singleSource] } : null)
    : PROBES;

  if (!targetProbes) {
    return res.status(400).json({ error: `Unknown source. Valid: ${Object.keys(PROBES).join(', ')}` });
  }

  const startTime = Date.now();

  let lastOkMap = {};
  try {
    const raw = await redisCmd('HGETALL', HEALTH_REDIS_KEY);
    if (raw && Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 2) lastOkMap[raw[i]] = raw[i + 1];
    }
  } catch(e) { console.warn('health: Redis HGETALL failed:', e.message); }

  // Catatan sumber yang BENAR-BENAR pernah teramati DOWN (audit S336, 2026-08-29).
  // Sebelumnya "pulih" disimpulkan dari `gapMs > 5 menit` saja — asumsinya health-watch
  // jalan tiap 5 menit, jadi jeda panjang sejak OK terakhir PASTI berarti sumbernya
  // sempat mati. Asumsi itu SALAH di produksi: GitHub Actions cuma melayani ~3-4 run
  // per hari (lihat warm-and-watch.yml), jadi `gapMs` untuk sumber yang sehat sempurna
  // pun selalu ~7 jam > ambang 5 menit. Akibatnya SETIAP kali health jalan, ia mengira
  // FRED/MOVE/CFTC "baru pulih" lalu MENGHAPUS `real_yields`, `risk_regime`, dan
  // `cot_cache_v2` — jadi watchdog-nya sendiri ikut jadi penyebab blok makro kosong di
  // prompt AI (diverifikasi live: ketiga key hilang persis setelah satu run health).
  // Sekarang pulih = "pernah tercatat DOWN, sekarang OK" — tidak lagi bergantung pada
  // seberapa sering health dipanggil.
  let downMap = {};
  try {
    const raw = await redisCmd('HGETALL', HEALTH_DOWN_KEY);
    if (raw && Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 2) downMap[raw[i]] = raw[i + 1];
    }
  } catch(e) { console.warn('health: Redis HGETALL (down) failed:', e.message); }

  const settled = await Promise.allSettled(
    Object.entries(targetProbes).map(async ([key, probe]) => {
      const t0 = Date.now();
      try {
        const detail = await probe.fn();
        return { key, label: probe.label, status: 'OK', latency_ms: Date.now() - t0, detail };
      } catch(e) {
        return { key, label: probe.label, status: 'DOWN', latency_ms: Date.now() - t0, error: e.message };
      }
    })
  );

  const now = new Date().toISOString();
  const report = {};
  const toAlert = [];
  const toRecover = [];

  for (const r of settled) {
    const { key, label, status, latency_ms, detail, error } = r.value;
    const lastOk = lastOkMap[key] || null;
    const gapMs  = lastOk ? Date.now() - new Date(lastOk).getTime() : null;

    // For DOWN sources: gapMs = how long it's been since last OK (= downtime duration)
    // For OK sources that just recovered: gapMs = how long the gap was while it was down
    const downMs   = status === 'DOWN' && gapMs != null ? gapMs : null;
    const downMins = downMs ? Math.round(downMs / 60000) : null;

    report[key] = {
      label, status, latency_ms,
      last_ok: status === 'OK' ? now : lastOk,
      ...(detail || {}),
      ...(error ? { error } : {}),
      ...(downMins != null ? { down_since_mins: downMins } : {}),
    };

    if (status === 'OK') {
      redisCmd('HSET', HEALTH_REDIS_KEY, key, now).catch(() => {});

      // Deteksi PULIH (diperbaiki S336): syaratnya sumber ini PERNAH TERCATAT DOWN di
      // `health:down_since`, bukan sekadar "sudah lama tidak terlihat OK". Lihat komentar
      // panjang di dekat `downMap` di atas — versi lama memakai `gapMs > 5 menit`, yang
      // dengan kadence health nyata (~3-4x/hari) SELALU benar, sehingga setiap run
      // menghapus real_yields/risk_regime/cot_cache_v2 tanpa ada outage sama sekali.
      const downSince = downMap[key] || null;
      if (downSince) {
        const outageMs = Date.now() - new Date(downSince).getTime();
        redisCmd('HDEL', HEALTH_DOWN_KEY, key).catch(() => {});
        // Ambang tetap dipakai, tapi sekarang mengukur LAMA OUTAGE yang benar-benar
        // teramati — bukan jarak antar-pemanggilan health.
        if (outageMs > HEALTH_RECOVER_THRESHOLD_MS) {
          toRecover.push({ key, label, downMins: Math.round(outageMs / 60000) });

          // Clear cache SAAT RECOVERY (bukan saat DOWN) — supaya request berikutnya
          // langsung fetch data segar pasca-outage. Dulu clear dilakukan saat DOWN,
          // yang justru menghapus salinan stale yang dipakai handler sebagai fallback
          // "serve stale" selama outage — user dapat 502 padahal ada data lama.
          const cacheKeys = SOURCE_CACHE_KEYS[key] || [];
          for (const ck of cacheKeys) {
            redisCmd('DEL', ck).catch(() => {});
            console.log(`health: cleared cache key "${ck}" — ${label} pulih setelah ${Math.round(outageMs / 60000)} menit down, request berikutnya fetch segar`);
          }
        }
      }
    } else {
      // Stempel awal outage SEKALI saja (jangan ditimpa tiap run, kalau ditimpa maka
      // durasi outage selalu terbaca 0 dan cache tidak pernah dibersihkan saat pulih).
      if (!downMap[key]) redisCmd('HSET', HEALTH_DOWN_KEY, key, now).catch(() => {});
      if (!lastOk || downMs > HEALTH_ALERT_THRESHOLD) {
        toAlert.push({ label, error, lastOk });
      }
    }
  }

  // SELF-HEALING: candle basi terdeteksi → langsung sembuhkan (trigger
  // ohlcv_sync), bukan hanya alert. Hasil percobaan dilampirkan ke report
  // supaya terlihat di respons health & log cron.
  if (report.data_freshness && report.data_freshness.status === 'DOWN') {
    report.data_freshness.self_heal = await trySelfHealOhlcvSync(req);
  }

  if (toAlert.length > 0) {
    const lines = toAlert.map(d =>
      `• *${d.label}*: ${d.error}${d.lastOk ? ` (OK terakhir: ${d.lastOk.substring(0, 16)} UTC)` : ' (belum pernah OK)'}`
    ).join('\n');
    sendHealthTelegram(`🔴 *Daun Merah — Source Alert*\n\n${lines}\n\n_Dicek: ${now.substring(0, 16)} UTC_`);
  }

  if (toRecover.length > 0) {
    const lines = toRecover.map(d => `• *${d.label}*: kembali OK setelah ${d.downMins} menit`).join('\n');
    sendHealthTelegram(`✅ *Daun Merah — Recovery*\n\n${lines}\n\n_Dicek: ${now.substring(0, 16)} UTC_`);
  }

  const statuses = Object.values(report).map(r => r.status);
  const overall  = statuses.every(s => s === 'OK' || s === 'UNCONFIGURED') ? 'OK'
    : statuses.some(s => s === 'OK') ? 'DEGRADED' : 'DOWN';

  // Pemakaian budget AI hari ini (observability untuk guard _ai_guard.js) — SEMUA
  // provider yang punya limit terdaftar (2026-08-15, sebelumnya cuma gemini/deepseek
  // hardcoded, luput mistral/mistral_newstranslate/nvidia/deepseek_experimental).
  let aiBudget = null;
  try {
    const { getUsage, DEFAULT_LIMITS } = require('./_ai_guard');
    const usages = await Promise.all(Object.keys(DEFAULT_LIMITS).map(getUsage));
    aiBudget = Object.fromEntries(usages.map(u => [u.provider, { used: u.used, limit: u.limit }]));
  } catch(e) { /* diagnostik opsional — jangan gagalkan health check */ }

  // Storage Redis (2026-08-15, dashboard Upstash 326K/500K command/bulan): REST
  // API data-plane (UPSTASH_REDIS_REST_URL/TOKEN, yang dipakai app ini) TIDAK
  // expose command-count bulanan atau ukuran byte — itu cuma ada di Management
  // API (kredensial akun terpisah, belum dikonfigurasi). DBSIZE (jumlah key) jadi
  // proxy TERDEKAT yang bisa diambil tanpa kredensial tambahan — cukup untuk
  // mengendus pertumbuhan tak wajar (key sampah/orphan menumpuk), BUKAN pengganti
  // cek dashboard Upstash langsung untuk command-count/storage-byte sesungguhnya.
  let redisKeyCount = null;
  try { redisKeyCount = await redisCmd('DBSIZE'); } catch(e) { /* opsional */ }

  // Akun 2 (2026-08-27): rate limit counter dipindah ke sini supaya tidak rebutan
  // kuota command dengan akun utama di atas — lihat api/_ratelimit.js.
  let redisKeyCount2 = null;
  try {
    const url2   = process.env.UPSTASH2_REDIS_REST_URL;
    const token2 = process.env.UPSTASH2_REDIS_REST_TOKEN;
    if (url2 && token2) {
      const r2 = await fetch(url2, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token2}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(['DBSIZE']),
        signal: AbortSignal.timeout(5000),
      });
      redisKeyCount2 = (await r2.json()).result;
    }
  } catch(e) { /* opsional */ }

  return res.status(200).json({
    overall,
    checked_at: now,
    duration_ms: Date.now() - startTime,
    sources: report,
    ...(aiBudget ? { ai_budget: aiBudget } : {}),
    ...(redisKeyCount != null ? {
      redis_key_count: redisKeyCount,
      redis_note: 'DBSIZE — proxy jumlah key, BUKAN command-count/storage-byte bulanan (cek dashboard Upstash langsung untuk itu)',
    } : {}),
    ...(redisKeyCount2 != null ? { redis2_key_count: redisKeyCount2, redis2_note: 'DBSIZE akun 2 (rate limit)' } : {}),
  });
}

// ── Redis keys handler (was api/redis-keys.js) ────────────────────────────────

const KEY_REGISTRY = [
  { key: 'cb_bias',            owner: 'api/market-digest.js',  ttl_expected: null,   note: 'CB bias per currency, updated on each digest run' },
  { key: 'digest_history',     owner: 'api/market-digest.js',  ttl_expected: null,   note: 'Max 7 AI digest entries (array)' },
  { key: 'cot_cache_v2',       owner: 'api/feeds.js',          ttl_expected: 21600,  note: 'CFTC COT payload — TTL 6h' },
  { key: 'risk_regime',        owner: 'api/risk-regime.js',    ttl_expected: 1800,   note: 'VIX/MOVE/HY risk regime classifier' },
  { key: 'rss_cache',          owner: 'api/feeds.js',          ttl_expected: 60,     note: 'FinancialJuice RSS XML' },
  { key: 'real_yields',        owner: 'api/real-yields.js',    ttl_expected: 21600,  note: 'Real yield per currency (DGS10-T10YIE for USD)' },
  { key: 'rate_path',          owner: 'api/rate-path.js',      ttl_expected: 14400,  note: 'USD rate path heuristic (SOFR/EFFR)' },
  { key: 'correlations',       owner: 'api/correlations.js',   ttl_expected: 86400,  note: '20d+60d cross-asset correlation matrix' },
  { key: 'prompt_digest',      owner: 'api/admin.js',          ttl_expected: null,   note: 'AI prompt for market briefing (fallback: hardcoded)' },
  { key: 'health_last_ok',     owner: 'api/admin.js',          ttl_expected: null,   note: 'HSET: source → last OK timestamp for alerting' },
  { key: 'push_subs',          owner: 'api/admin.js',          ttl_expected: null,   note: 'HSET push subscriptions endpoint → JSON' },
  { key: 'push_subs_dev',      owner: 'api/admin.js',          ttl_expected: null,   note: 'HSET push subscriptions dev-only (alert TP/SL setup_log_auto:v1) endpoint → JSON, terpisah dari push_subs publik' },
  { key: 'aatas_ai_health:v1', owner: 'api/admin.js',          ttl_expected: null,   note: 'Status operasional AI AATAS (unavailable dipertahankan hingga sukses; available TTL 24j), dibaca konsol developer' },
  { key: 'aatas_ai_alert:v1',  owner: 'api/admin.js',          ttl_expected: 21600,  note: 'Dedup alert Telegram/PWA kesehatan AI AATAS, maksimum satu alert gagal per 6 jam' },
  { key: 'aatas_det:yield_cache:v2', owner: 'api/_aatas_det_handler.js', ttl_expected: null, note: 'PLAN AK V2 yield dua tahun' },
  { key: 'aatas_det:ledger:v2', owner: 'api/_aatas_det_handler.js', ttl_expected: null, note: 'PLAN AK V2 simulasi jam UTC' },
  { key: 'aatas_det:inputs:v2:*', owner: 'api/_aatas_det_handler.js', ttl_expected: null, note: 'Masukan sinyal V2 menurut hash' },
  { key: 'aatas_det:lock:v2', owner: 'api/_aatas_det_handler.js', ttl_expected: 55, note: 'Kunci bersama untuk pembaruan ledger' },
  { key: 'aatas_det:yield_cache:v1', owner: 'api/_aatas_det_handler.js', ttl_expected: null, note: 'PLAN AK: cache rolling 140 hari yield 2Y harian resmi (USD/EUR/JPY/CAD/GBP)' },
  { key: 'aatas_det:ledger:v1',      owner: 'api/_aatas_det_handler.js', ttl_expected: null, note: 'PLAN AK: ledger uji maju deterministik E2_20_60_FROZEN_V1 (PAPER_ONLY, terisolasi dari setup_log_auto:v1)' },
  { key: 'aatas_aj:macro_history:v1', owner: 'api/_aatas_aj_handler.js', ttl_expected: null, note: 'PLAN AJ: arsip makro 4 tahun terkompresi gzip untuk saringan 7 mode' },
  { key: 'aatas_aj:ledger:v1',       owner: 'api/_aatas_aj_handler.js', ttl_expected: null, note: 'PLAN AJ: ledger saringan & sinyal uji maju Mesin 2 (PAPER_ONLY)' },
  { key: 'aatas_aj:lock:v1',         owner: 'api/_aatas_aj_handler.js', ttl_expected: 50,   note: 'PLAN AJ: mutex bersama screen/check/settle' },
  { key: 'crypto_trinity:ledger:v1', owner: 'api/_crypto_trinity.js',   ttl_expected: null, note: 'TRINITY 2-mesin kripto (CRYPTONIAN_G1 + ANCHOR_O1_CARRY, tanpa PAXGUSDT, PAPER_ONLY)' },
  { key: 'crypto_trinity:state:v1',  owner: 'api/_crypto_trinity.js',   ttl_expected: null, note: 'State & regime terakhir ingest sinyal kripto TRINITY' },
  { key: 'crypto_trinity:lock:v1',   owner: 'api/_crypto_trinity.js',   ttl_expected: 30,   note: 'Mutex ingest/settle/seed_paper kripto TRINITY' },
  { key: 'seen_guids_set',     owner: 'api/admin.js',          ttl_expected: 86400,  note: 'Redis SET of seen RSS GUIDs for push dedup (SADD/SMEMBERS, atomic)' },
  { key: 'push_lock',          owner: 'api/admin.js',          ttl_expected: 55,     note: 'Distributed lock to prevent concurrent push cron runs' },
  { key: 'sizing_history:*',   owner: 'api/sizing-history.js', ttl_expected: null,   note: 'Sorted set: sizing calculations per device (max 10 entries)' },
  { key: 'journal:*',          owner: 'api/journal.js',        ttl_expected: null,   note: 'Full journal entry JSON per device' },
  { key: 'journal_index:*',      owner: 'api/journal.js',        ttl_expected: null,   note: 'Sorted set: journal entry IDs by created_at timestamp' },
  { key: 'fundamental:*',        owner: 'api/admin.js',          ttl_expected: null,   note: 'HSET fundamental data per currency (no TTL — overwritten when new data)' },
  { key: 'macro_surprise_history:v1', owner: 'api/_macro_surprise.js', ttl_expected: null, note: 'Legacy S452, dipertahankan untuk rollback; tidak dibaca fondasi aktif' },
  { key: 'macro_surprise_events:v1', owner: 'api/_macro_surprise.js', ttl_expected: null, note: 'Legacy sebelum pemisahan definisi seri; jangan dipakai untuk analisis' },
  { key: 'macro_surprise_history:v2', owner: 'api/_macro_surprise.js', ttl_expected: null, note: 'Index rilis berdasarkan definisi, ukuran perubahan, cadence, penyesuaian musiman' },
  { key: 'macro_surprise_events:v2', owner: 'api/_macro_surprise.js', ttl_expected: null, note: 'Payload first-seen immutable dengan provenance; backfill bukan vintage asli' },
  { key: 'macro_surprise_vintages:v2', owner: 'api/_macro_surprise.js', ttl_expected: null, note: 'Versi payload append-only menurut content hash' },
  { key: 'macro_surprise_manifest:v2', owner: 'scripts/rebuild_macro_foundation.js', ttl_expected: null, note: 'Aktivasi hanya setelah verifikasi jumlah dan digest rekonstruksi' },
  { key: 'macro_conditions_index:v1', owner: 'api/_macro_conditions_store.js', ttl_expected: null, note: 'Index kondisi ekonomi, loader membaca 180 hari terbaru' },
  { key: 'macro_conditions_events:v1', owner: 'api/_macro_conditions_store.js', ttl_expected: null, note: 'Estimasi terakhir yang diketahui per seri/periode; actual tanpa consensus boleh masuk' },
  { key: 'macro_conditions_vintages:v1', owner: 'api/_macro_conditions_store.js', ttl_expected: null, note: 'Arsip versi kondisi menurut source event dan content hash' },
  { key: 'macro_conditions_manifest:v1', owner: 'scripts/seed_macro_conditions.js', ttl_expected: null, note: 'Seed kondisi diaktifkan setelah hitung ulang dan pemeriksaan isi' },
  { key: 'macro_conditions_batch:*', owner: 'api/_macro_conditions_store.js', ttl_expected: 21600, note: 'Fingerprint batch kalender/fundamental; polling identik tidak menulis seluruh dataset lagi' },
  { key: 'statsnz_core_nzd:v1', owner: 'api/_statsnz_core.js', ttl_expected: null, note: 'Snapshot resmi core CPI NZD, rilis dan workbook yang sama untuk current/previous' },
  { key: 'statsnz_core_nzd:vintages:v1', owner: 'api/_statsnz_core.js', ttl_expected: null, note: 'Versi unik snapshot Stats NZ menurut content hash' },
  { key: 'lock:statsnz_core', owner: 'api/_statsnz_core.js', ttl_expected: 50, note: 'Single-flight pembaruan Stats NZ' },
  { key: 'fso_core_chf:v1', owner: 'api/_fso_core.js', ttl_expected: null, note: 'Inflasi inti Swiss resmi, Core inflation 1 YoY' },
  { key: 'fso_core_chf:vintages:v1', owner: 'api/_fso_core.js', ttl_expected: null, note: 'Versi unik data FSO' },
  { key: 'lock:fso_core', owner: 'api/_fso_core.js', ttl_expected: 55, note: 'Single-flight FSO' },
  { key: 'institution_views:v3', owner: 'api/_institution_views.js', ttl_expected: null, note: 'Maksimal 40 laporan ringkas; tanggal/horizon diperiksa lagi saat dibaca' },
  { key: 'institution_views:attempt:*', owner: 'api/admin.js', ttl_expected: 21600, note: 'Jeda retry ekstraksi institusi per content hash' },
  { key: 'fundamental_analysis', owner: 'api/admin.js',          ttl_expected: 21600,  note: 'AI analysis of fundamental data (Gemini only), cached 6h' },
  { key: 'cb_decisions',         owner: 'api/market-digest.js',  ttl_expected: null,   note: 'HSET CB rate decisions detected from headlines, overrides CB_FALLBACK metadata' },
  { key: 'vps:heartbeat',        owner: 'vps/heartbeat.js',      ttl_expected: 300,    note: 'Plan Q-1: epoch beat daemon Render, dibaca api/admin.js?action=health source=vps_heartbeat' },
  { key: 'vps:heartbeat:configured', owner: 'vps/heartbeat.js',  ttl_expected: null,   note: 'Plan Q-1: marker permanen "daemon pernah jalan" — beda UNCONFIGURED (belum deploy) vs DOWN asli' },
  { key: 'selfheal:ohlcv_sync',      owner: 'api/admin.js + vps/daemon.js', ttl_expected: 3600,  note: 'NX lock self-heal: candle basi → trigger ohlcv_sync otomatis, maks 1x/jam lintas dua lapisan' },
  { key: 'selfheal:ohlcv_alert_ts',  owner: 'vps/daemon.js',     ttl_expected: 86400,  note: 'Dedup 6 jam alert Telegram "self-heal gagal, candle masih basi setelah trigger otomatis"' },
  { key: 'ohlcv_sync:last_run_at',   owner: 'api/admin.js',      ttl_expected: 5400,   note: 'Plan V-2: marker ISO timestamp cron dedup — GH Actions & Railway daemon Q-6 memicu ohlcv_sync 2x/jam, pemicu kedua dalam window 45 menit di-skip' },
  // Audit celah "kesalahan trader" auto-entry (Session 250, 2026-07-28) — counter
  // INCR polos, TTL none (akumulasi permanen, reset manual via DEL kalau perlu histori
  // baru). 'considered' = penyebut (kandidat yang lolos guard dup/blockedByOpenPosition
  // lama, dievaluasi ke-3 gate sisa); 'saved' = lolos semua gate; 3 sisanya = alasan
  // ditahan. considered = saved + correlation_cap + drawdown_circuit_breaker +
  // critic_veto berlaku untuk data SEBELUM 2026-08-20 DAN SESUDAH 2026-08-22 (invarian,
  // boleh dicek manual) — TIDAK berlaku untuk jendela 20-22 Agustus (POLICY_EPOCHS v29,
  // Gate B beku sementara sebelum diaktifkan ulang v30 dengan katup darurat waktu, lihat
  // isDrawdownEmergencyValveOpen di api/_auto_entry_guard.js). Gate C (regime_confidence)
  // DIHAPUS sesi sama (2026-07-28) — lihat DEPRECATED_KEYS + api/_auto_entry_guard.js.
  { key: 'auto_guard_stats:considered',              owner: 'api/admin.js', ttl_expected: null, note: 'Audit-guard: total kandidat auto-entry yang dievaluasi ke-3 gate sisa' },
  { key: 'auto_guard_stats:saved',                   owner: 'api/admin.js', ttl_expected: null, note: 'Audit-guard: kandidat lolos semua gate, tersimpan ke setup_log_auto:v1' },
  { key: 'auto_guard_stats:correlation_cap',         owner: 'api/admin.js', ttl_expected: null, note: 'Audit-guard Gate D: ditahan (correlated exposure XAU/USD-EUR/USD)' },
  { key: 'auto_guard_stats:drawdown_circuit_breaker', owner: 'api/admin.js', ttl_expected: null, note: 'Audit-guard Gate B: beku 20-22 Agustus 2026 (v29), aktif lagi sejak v30 dengan katup darurat waktu (isDrawdownEmergencyValveOpen)' },
  { key: 'auto_guard_stats:critic_veto',              owner: 'api/admin.js', ttl_expected: null, note: 'Audit-guard Gate A: AI Kritikus verdict "batalkan"' },
  // Gate A juga menimbang refine-in-place (2026-08-18) — counter TERPISAH dari yang di atas
  // (bukan campur ke 'considered'/'saved'/'critic_veto' milik kandidat BARU) karena semantiknya
  // beda: refine yang ditahan tidak membatalkan posisi pending-nya, cuma level baru yang tidak
  // diterapkan. '_refine' bisa nempel ke gateKey manapun (critic_veto/correlation_cap/
  // drawdown_circuit_breaker) tergantung gate mana yang menahan.
  { key: 'auto_guard_stats:saved_refine',             owner: 'api/admin.js', ttl_expected: null, note: 'Audit-guard: refine-in-place lolos semua gate, level baru diterapkan ke setup pending' },
  { key: 'auto_guard_stats:critic_veto_refine',        owner: 'api/admin.js', ttl_expected: null, note: 'Audit-guard Gate A: AI Kritikus verdict "batalkan" pada REFINE — level lama dipertahankan' },
  // Gate E DILONGGARKAN (2026-08-04, sesi sama dengan pembuatannya) dari hard block jadi
  // flag observasi non-blocking + konteks tambahan ke Gate A — lihat api/_auto_entry_guard.js.
  // TIDAK ikut invarian considered=saved+correlation_cap+drawdown+critic_veto di atas
  // (kandidat conflict:'waktu' tetap lanjut ke gate lain, jadi bisa dobel-hitung di sini).
  { key: 'auto_guard_stats:conflict_waktu_flagged',   owner: 'api/admin.js', ttl_expected: null, note: 'Audit-guard: kandidat bertanda conflict:"waktu" dari AI (observasi saja, TIDAK menahan — diteruskan ke Gate A dgn konteks tambahan)' },
  // AATAS v2 (2026-08-25): dua key observabilitas baru. Counter di bawah mengukur
  // KETATNYA ATURAN, bukan kejujuran model — dia hanya naik kalau Step 1-2 digagalkan
  // oleh pemeriksaan KODE (strong_vs_weak/jumlah konfirmasi/kata indikator terlarang)
  // padahal AI sendiri melaporkan lolos atau diam. TIDAK ikut invarian
  // considered=saved+... di atas (gate ini jalan SEBELUM kandidat sampai ke gate itu).
  { key: 'auto_guard_stats:gate1_code_override',      owner: 'api/admin.js', ttl_expected: null, note: 'AATAS v2 Gate 1: Step 1-2 digagalkan pemeriksaan KODE (bukan laporan AI) — indikator penilaian apakah aturan barunya terlalu ketat/longgar' },
  { key: 'auto_guard_stats:gate1_arah_mismatch',      owner: 'api/admin.js', ttl_expected: null, note: '[CEK ARAH DRIVER] (2026-08-31): subset gate1_code_override — driver/konfirmasi menunjuk arah BERLAWANAN dengan fundamental_bias.arah (kasus nyata AUD/NZD: bearish tapi driver bilang NZD tertekan). Dipisah supaya ketatnya aturan termuda bisa dinilai sendiri' },
  { key: 'auto_guard_stats:gate1_skor_dua_sisi',      owner: 'api/admin.js', ttl_expected: null, note: 'Gate skema dua-sisi fundamental (2026-09-04): subset gate1_code_override — case_bullish_pct/case_bearish_pct hilang, jumlahnya bukan 100, atau sisi yang menang berlawanan dengan arah yang dideklarasikan. Dipantau supaya laju entry nol karena ketidakpatuhan skema bisa dibedakan dari nol karena kondisi pasar' },
  { key: 'auto_guard_stats:gate_struktur_melawan_bias', owner: 'api/admin.js', ttl_expected: null, note: '(2026-09-02) technical.struktur_vs_bias==="berlawanan" — sebelumnya cuma imbauan teks Step 4 (kasus nyata AUDNZD=X:1788182128048: struktur H4 bullish diakui sendiri, tapi tetap keluar setup bearish). Sekarang gate keras di kode, counter ini mengukur seberapa sering menyala' },
  { key: 'aatas_reject_log:v1',                       owner: 'api/admin.js', ttl_expected: null, note: 'List (cap 200): kandidat auto-entry AATAS yang ditolak (alasan + seluruh field checklist + reasoning_note). Key TERPISAH dari setup_log_auto:v1 supaya cap 200 sampel nyata tidak tergeser keluar' },
  { key: 'aatas_academy_rank:v1',                     owner: 'api/admin.js', ttl_expected: null, note: 'List (cap 400): snapshot ranking Academy shadow per slot auto-entry; observasi saja, tidak dibaca gate/entry' },
  // Audit 2026-08-27: arsip preventif sebelum setup_log_auto:v1 (cap 200) menggeser
  // keluar entri lama secara permanen — lihat komentar lengkap di setupLogArchiveHandler.
  { key: 'setup_log_auto_archive:v1',                 owner: 'api/admin.js', ttl_expected: null, note: 'List gabungan (cap 5000) dari setup_log_auto:v1, di-merge dedup-by-id via action=setup_log_archive (GH Actions terjadwal). TIDAK PERNAH dibaca alur trading — murni cadangan sebelum cap 200 tergeser' },
  // [SISTEM HAKIM] aktivasi jalur cron (2026-07-29) — counter INCR polos terpisah dari
  // auto_guard_stats:* karena BUKAN gate (tidak pernah membatalkan penyimpanan sendiri).
  // 'considered' = setup auto-entry di mana cbDir tersedia (client/manual atau fallback
  // server _computeCbDirServerSide) & dicek terhadap bias; 'fired' = subset yang
  // konflik, forced conflict='arah'. Ukuran dampaknya yang sebenarnya (menang/kalah,
  // bukan cuma frekuensi) ada di setup_stats?scope=auto -> global.sistem_hakim_calibration.
  { key: 'sistem_hakim_stats:considered', owner: 'api/admin.js', ttl_expected: null, note: '[SISTEM HAKIM] auto-entry: cbDir tersedia & dicek vs bias teknikal' },
  { key: 'sistem_hakim_stats:fired',      owner: 'api/admin.js', ttl_expected: null, note: '[SISTEM HAKIM] auto-entry: konflik terdeteksi, conflict dipaksa "arah"' },
  { key: 'sistem_hakim_stats:corrected',   owner: 'api/admin.js', ttl_expected: null, note: '[SISTEM HAKIM] auto-entry (2026-08-05): cbDir SEARAH tapi AI salah klaim "konflik" — dikoreksi balik ke searah/none' },
  // Sapuan celah observabilitas (2026-08-05, audit "apa yang mengganggu pengumpulan
  // data" auto-entry): 9 key ini SUDAH lama ditulis (LPUSH/SET dari vps/daemon.js &
  // api/admin.js) tapi tidak pernah didaftarkan di sini — satu-satunya jalan bacanya
  // sebelum ini adalah akses Redis mentah langsung (di luar API resmi aplikasi).
  // Murni tambahan visibilitas baca, TIDAK mengubah perilaku auto-entry apa pun.
  { key: 'auto_skip_log',                  owner: 'vps/daemon.js', ttl_expected: null, note: 'List (cap 200): alasan auto-entry di-skip sebelum AI dipanggil (hard news/breaking news/kejutan ekonomi)' },
  { key: 'auto_cycle_response_log:v1',     owner: 'vps/daemon.js', ttl_expected: null, note: 'List (cap 500): status respons tiap pemanggilan auto-entry untuk audit slot' },
  { key: 'posreview_skip_log',             owner: 'vps/daemon.js', ttl_expected: null, note: 'List (cap 50): alasan review posisi berbasis berita di-skip (berita belum terkonfirmasi/UNCONFIRMED)' },
  { key: 'surprise_log:v1',                owner: 'vps/daemon.js', ttl_expected: null, note: 'List (cap 300): kejutan data ekonomi yang dievaluasi Gate "kejutan ekonomi" (Plan X, checkSurpriseSkip)' },
  { key: 'calendar_actual_latency_log:v1', owner: 'vps/daemon.js', ttl_expected: null, note: 'List (cap 100): sampel keterlambatan calendar_v1.actual vs waktu rilis asli (pollCalendarLatency, Plan U-3 sub-riset)' },
  { key: 'consistency_log:v1',             owner: 'vps/daemon.js', ttl_expected: null, note: 'List (cap 60): skor uji konsistensi jawaban AI (1 slot/hari, jalur diagnostik terpisah dari produksi)' },
  { key: 'position_review_log:v1',         owner: 'api/admin.js',  ttl_expected: null, note: 'List (cap 100): log tiap kali AI mengevaluasi ulang posisi terbuka (tighten_sl/close_early/hold)' },
  { key: 'xau_history',                    owner: 'api/market-digest.js', ttl_expected: null, note: 'List (cap 4): riwayat harga XAU untuk market-digest (beda fitur dari auto-entry)' },
  { key: 'daemon_news_cursor',             owner: 'vps/daemon.js', ttl_expected: 172800, note: 'Epoch ms terakhir polling berita diproses — indikasi daemon masih aktif memproses feed' },
  { key: 'daemon_degraded_alert_ts',       owner: 'vps/daemon.js', ttl_expected: null,   note: 'Epoch ms alert Telegram terakhir "Deriv WS reconnect gagal >10 menit" (dedup 6 jam, bukan indikator daemon mati total)' },
];

// Key list-type (LPUSH) & timestamp-string yang bernilai dibaca isinya, bukan cuma
// exists/ttl — dipisah dari auto_guard_stats:*/sistem_hakim_stats:* (integer INCR)
// di getKeyInfo karena tipe Redis-nya beda (LIST vs STRING).
const LIST_LOG_KEYS = new Set([
  'auto_skip_log', 'auto_cycle_response_log:v1', 'posreview_skip_log', 'surprise_log:v1',
  'calendar_actual_latency_log:v1', 'consistency_log:v1',
  'position_review_log:v1', 'xau_history', 'aatas_reject_log:v1', 'aatas_academy_rank:v1',
]);
const TIMESTAMP_KEYS = new Set(['daemon_news_cursor', 'daemon_degraded_alert_ts']);

const DEPRECATED_KEYS = [
  { key: 'cot_cache',          replaced_by: 'cot_cache_v2',    note: 'Old COT format, superseded in Task 10b' },
  { key: 'fundamentals_cache', replaced_by: null,              note: 'Fundamentals tab removed from UI' },
  { key: 'seen_guids',         replaced_by: 'seen_guids_set',  note: 'JSON array replaced by Redis native SET for atomic dedup' },
  { key: 'auto_guard_stats:regime_confidence', replaced_by: null, note: 'Gate C dihapus (2026-07-28, sesi sama dengan pembuatannya) - buta arah, keputusan user' },
];

async function getKeyInfo(key) {
  if (key.includes('*')) return { exists: 'wildcard_pattern', ttl_actual: null };
  const [exists, ttl] = await Promise.all([redisCmd('EXISTS', key), redisCmd('TTL', key)]);
  const ttl_actual = ttl === -1 ? 'no_ttl' : ttl === -2 ? 'not_set' : ttl;
  // auto_guard_stats:* (Session 250) — counter INCR polos, nilainya sendiri yang
  // ingin dilihat (bukan cuma exists/ttl kayak key lain di registry). Dibatasi
  // prefix ini saja supaya tidak GET key non-string lain (hash/set/sorted-set)
  // yang bisa error/salah baca via GET biasa.
  if (key.startsWith('auto_guard_stats:') || key.startsWith('sistem_hakim_stats:')) {
    const raw = await redisCmd('GET', key);
    return { exists: exists === 1, ttl_actual, value: raw ? parseInt(raw, 10) : 0 };
  }
  if (TIMESTAMP_KEYS.has(key)) {
    const raw = await redisCmd('GET', key);
    return { exists: exists === 1, ttl_actual, value: raw ? new Date(Number(raw)).toISOString() : null };
  }
  if (LIST_LOG_KEYS.has(key)) {
    const raw = await redisCmd('LRANGE', key, '0', '19');
    let entries = raw || [];
    try { entries = entries.map(x => JSON.parse(x)); } catch (e) { /* biarkan mentah kalau bukan JSON */ }
    return { exists: exists === 1, ttl_actual, shown: entries.length, note: 'menampilkan 20 entri terbaru saja', entries };
  }
  return { exists: exists === 1, ttl_actual };
}

async function redisKeysHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const CRON_SECRET = process.env.CRON_SECRET;
  if (!CRON_SECRET || !safeEqual(req.headers['x-admin-secret'] || '', CRON_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized — set x-admin-secret header' });
  }

  if (req.method === 'POST' && req.query.cleanup === 'true') {
    const deletable = DEPRECATED_KEYS.filter(d => !d.key.includes('*'));
    const deleted = [];
    for (const dep of deletable) {
      try {
        const result = await redisCmd('DEL', dep.key);
        if (result === 1) deleted.push(dep.key);
      } catch(e) { console.warn('redis-keys: cleanup DEL failed for', dep.key, e.message); }
    }
    return res.status(200).json({
      ok: true,
      deleted,
      skipped: deletable.filter(d => !deleted.includes(d.key)).map(d => d.key),
      deprecated_list: DEPRECATED_KEYS,
    });
  }

  const singleKey = req.query.key;
  if (singleKey) {
    const entry = KEY_REGISTRY.find(k => k.key === singleKey);
    if (!entry) {
      return res.status(404).json({ error: 'Key not in registry', hint: 'GET /api/admin?action=redis-keys for full list' });
    }
    try {
      const liveInfo = await getKeyInfo(singleKey);
      return res.status(200).json({ ...entry, ...liveInfo, checked_at: new Date().toISOString() });
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  const [activeWithInfo, deprecatedWithInfo] = await Promise.all([
    Promise.all(KEY_REGISTRY.map(async entry => {
      try { return { ...entry, ...(await getKeyInfo(entry.key)) }; }
      catch(e) { return { ...entry, exists: 'error', error: e.message }; }
    })),
    Promise.all(DEPRECATED_KEYS.map(async entry => {
      try {
        const exists = entry.key.includes('*') ? 'wildcard_pattern'
          : (await redisCmd('EXISTS', entry.key)) === 1;
        return { ...entry, exists };
      } catch(e) { return { ...entry, exists: 'error' }; }
    })),
  ]);

  const deprecatedPresent = deprecatedWithInfo.filter(d => d.exists === true).map(d => d.key);

  return res.status(200).json({
    active_keys: activeWithInfo,
    deprecated_keys: deprecatedWithInfo,
    deprecated_present_count: deprecatedPresent.length,
    cleanup_hint: deprecatedPresent.length > 0
      ? `POST /api/admin?action=redis-keys&cleanup=true with x-admin-secret to delete: ${deprecatedPresent.join(', ')}`
      : 'No deprecated keys found in Redis',
    checked_at: new Date().toISOString(),
  });
}

// ── Admin prompts handler (was api/admin-prompts.js) ──────────────────────────

const ALLOWED_PROMPT_KEYS = new Set(['prompt_digest']);

async function adminPromptsHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const CRON_SECRET = process.env.CRON_SECRET;
  if (!CRON_SECRET || !safeEqual(req.headers['x-admin-secret'] || '', CRON_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized — set x-admin-secret header' });
  }

  const key = req.query.key;
  if (!key || !ALLOWED_PROMPT_KEYS.has(key)) {
    return res.status(400).json({ error: 'key must be one of: ' + [...ALLOWED_PROMPT_KEYS].join(', ') });
  }

  if (req.method === 'GET') {
    try {
      const val = await redisCmd('GET', key);
      return res.status(200).json({ key, value: val || null, source: val ? 'redis' : 'hardcoded_fallback' });
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  if (req.method === 'POST') {
    let body = '';
    await new Promise(r => { req.on('data', c => body += c); req.on('end', r); });
    if (!body.trim()) return res.status(400).json({ error: 'Body cannot be empty' });
    try {
      await redisCmd('SET', key, body.trim());
      return res.status(200).json({ ok: true, key, length: body.trim().length });
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  if (req.method === 'DELETE') {
    try {
      await redisCmd('DEL', key);
      return res.status(200).json({ ok: true, key, message: 'Deleted — hardcoded default will be used' });
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}

// ── Push handler (was api/push.js) ────────────────────────────────────────────

async function pushHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  const CRON_SECRET   = process.env.CRON_SECRET;
  const REDIS_URL     = process.env.UPSTASH_REDIS_REST_URL;

  if (!CRON_SECRET || !safeEqual(req.headers['x-cron-secret'] || '', CRON_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (!configureVapid() || !REDIS_URL) {
    return res.status(200).json({ status: 'Not configured' });
  }

  // Distributed lock: prevent concurrent cron runs from double-sending
  const lockAcquired = await redisCmd('SET', 'push_lock', String(Date.now()), 'NX', 'EX', '55');
  if (!lockAcquired) {
    return res.status(200).json({ status: 'Locked — concurrent run skipped' });
  }

  let seenGuids = new Set();
  try {
    const members = await redisCmd('SMEMBERS', 'seen_guids_set');
    if (Array.isArray(members) && members.length > 0) seenGuids = new Set(members);
  } catch(e) {}

  let xml = null;
  const RSS_UAS = [
    'Feedly/1.0 (+http://www.feedly.com/fetcher.html; like FeedFetcher-Google)',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15',
    'NewsBlur Feed Fetcher - 1000000 subscribers',
  ];
  const PUSH_RSS_URL = 'https://www.financialjuice.com/feed.ashx?xy=rss';
  for (const ua of RSS_UAS) {
    try {
      const r = await fetch(PUSH_RSS_URL, {
        headers: { 'User-Agent': ua, 'Referer': 'https://www.financialjuice.com/', 'Accept': 'application/rss+xml, application/xml, */*', 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(12000),
      });
      if (r.ok) {
        const text = await r.text();
        if (text.includes('<rss')) { xml = text; break; }
      }
    } catch(e) { console.warn('RSS attempt failed:', ua.substring(0, 20), e.message); }
  }
  if (!xml) {
    await redisCmd('DEL', 'push_lock').catch(() => {});
    return res.status(200).json({ status: 'RSS unavailable' });
  }

  const items = parsePushRSS(xml);
  const isFirst = seenGuids.size === 0;
  const newItems = isFirst ? [] : items.filter(i => !seenGuids.has(i.guid));

  // SADD is atomic — safe even if two runs overlap at this point
  if (items.length > 0) {
    try {
      await redisCmd('SADD', 'seen_guids_set', ...items.map(i => i.guid));
      await redisCmd('EXPIRE', 'seen_guids_set', '86400');
    } catch(e) { console.warn('push: seen_guids_set write failed:', e.message); }
  }

  await redisCmd('DEL', 'push_lock').catch(() => {});

  if (newItems.length === 0) return res.status(200).json({ status: isFirst ? 'Initialized' : 'No new items' });

  // Telegram batch "N berita baru" DIHAPUS 2026-08-11 (Session 305 lanjutan) —
  // duplikat dengan alert Telegram Q-4/S304 (vps/daemon.js, sumber berita sama
  // FinancialJuice), sekarang jalur satu-satunya untuk Telegram. Push
  // notification ke device/browser subscriber (di bawah) TIDAK terdampak,
  // fitur beda (push_subs, bukan Telegram).

  // A2.3 Fase 1: kurangi kebisingan device push — hanya kategori bernilai tinggi.
  // 'market-moving' selalu lolos (override semua filter). Diperketat sesuai feedback user
  // (2026-06-29): macro & geopolitical mendominasi feed FinancialJuice dan jadi noise, jadi
  // di-drop dari push device — tetap masuk feed in-app & Telegram, cuma tak nge-push device.
  // A2.4 quiet hours: di luar market-moving, tahan push selama jam tidur WIB (23:00–06:00).
  const PUSH_CATS = new Set(['market-moving', 'econ-data']);
  const wibHour = new Date(Date.now() + 7 * 3600000).getUTCHours();
  const isQuietHours = wibHour >= 23 || wibHour < 6;
  const pushItems = newItems.filter(i => {
    const cat = detectPushCat(i.title);
    if (cat === 'market-moving') return true;
    if (isQuietHours) return false;
    return PUSH_CATS.has(cat);
  });

  // Baca semua subscription — raw HGETALL = [key, value, key, value, ...]
  let subs = [];
  try {
    const raw = await redisCmd('HGETALL', 'push_subs');
    if (raw && Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 2) {
        try { subs.push(JSON.parse(raw[i + 1])); } catch(e) {}
      }
    }
  } catch(e) {}

  let totalStaleKeys = [];
  if (subs.length > 0 && pushItems.length > 0) {
    const EMOJI = { 'market-moving': '🔴', 'forex': '💱', 'energy': '⚡', 'macro': '🏦', 'geopolitical': '🌐', 'econ-data': '📋', 'news': '📰' };
    // A2.3 Fase 2: per-item send with per-subscriber category filtering.
    // market-moving always reaches everyone; other categories respect each subscriber's preferences.
    for (const item of pushItems) {
      const cat = detectPushCat(item.title);
      const targetSubs = subs.filter(sub => {
        if (cat === 'market-moving') return true;
        const userCats = sub.categories;
        if (!userCats || !Array.isArray(userCats)) return PUSH_CATS.has(cat); // legacy fallback
        return userCats.includes(cat);
      });
      if (targetSubs.length === 0) continue;
      const payload = {
        title: `${EMOJI[cat] || '📰'} Daun Merah`,
        body:  item.title,
        url:   item.link || '/',
        icon:  '/icon.svg',
      };
      const stale = await sendWebPush(targetSubs, payload);
      totalStaleKeys.push(...stale);
    }
    if (totalStaleKeys.length > 0) {
      const unique = [...new Set(totalStaleKeys)];
      await redisCmd('HDEL', 'push_subs', ...unique);
    }
  }

  return res.status(200).json({ status: 'OK', new_items: newItems.length, pushed_items: pushItems.length, subscribers: subs.length });
}

// ── Inflation staleness reminder (2026-08-15) ───────────────────────────────
// GBP/AUD INFLATION_EXPECTATIONS (real-yields.js) ketahuan lewat ambang stale
// 90 hari cuma karena diaudit manual — nilainya sendiri butuh riset per-currency
// ke sumber resmi bank sentral tiap update (BoE IAS/RBA SoMP/dst berbeda format,
// TIDAK aman di-auto-scrape, lihat daun_merah_progress.md). Daripada nunggu
// ketahuan manual lagi, cron mingguan ping ini + kirim Telegram begitu ada
// currency yang MELEWATI ambang — dedup per as_of (1x alert per rilis basi,
// bukan spam tiap minggu untuk currency yang sama sampai user update).
async function inflationStalenessCheckHandler(req, res) {
  const CRON_SECRET = process.env.CRON_SECRET;
  if (!CRON_SECRET || !safeEqual(req.headers['x-cron-secret'] || '', CRON_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized — set x-cron-secret header' });
  }
  const { INFLATION_EXPECTATIONS } = require('./real-yields');
  const now = Date.now();
  const stale = [];
  for (const [cur, inf] of Object.entries(INFLATION_EXPECTATIONS || {})) {
    const staleDays = Math.floor((now - new Date(inf.as_of).getTime()) / 86400000);
    if (staleDays > 90) stale.push({ cur, staleDays, source: inf.source, as_of: inf.as_of });
  }

  const toAlert = [];
  for (const s of stale) {
    const dedupKey = `inflation_stale_alerted:${s.cur}`;
    const lastAlertedAsOf = await redisCmd('GET', dedupKey).catch(() => null);
    if (lastAlertedAsOf === s.as_of) continue; // sudah pernah dialert untuk rilis yang sama
    toAlert.push(s);
    await redisCmd('SET', dedupKey, s.as_of).catch(() => {});
  }

  if (toAlert.length > 0) {
    const lines = toAlert.map(s => `• *${s.cur}*: ${s.staleDays} hari sejak ${s.as_of} (${s.source})`).join('\n');
    await sendHealthTelegram(
      `🟡 *Daun Merah — Data Inflasi Basi*\n\nReal yield ${toAlert.map(s => s.cur).join('/')} pakai ekspektasi inflasi >90 hari — cari rilis kuartalan terbaru & update \`INFLATION_EXPECTATIONS\` di \`api/real-yields.js\`:\n\n${lines}\n\n_Dicek: ${new Date(now).toISOString().substring(0, 16)} UTC_`
    );
  }

  return res.status(200).json({ stale_count: stale.length, alerted: toAlert.map(s => s.cur), stale: stale.map(s => s.cur) });
}

// ── Push Subscribe (dev-only, alert TP/SL setup_log_auto:v1) ────────────────
// TERPISAH TOTAL dari `push_subs` publik (api/subscribe.js, dipakai berita/
// digest) — auto-entry tetap scope developer-only (Plan U-7 REVISI
// VISIBILITAS, lihat dev-auto-entry.html). Kalau numpang hash publik, siapa
// pun user biasa yang subscribe notif berita bisa kebagian alert TP/SL
// eksperimen ini — bocor eksistensi fitur yang sengaja disembunyikan. Auth
// SAMA seperti aksi dev lain di file ini (x-admin-secret/x-cron-secret ==
// CRON_SECRET), BUKAN requireAppKey publik dari api/subscribe.js.
function _validDevPushSub(sub) {
  if (!sub || typeof sub !== 'object') return false;
  if (typeof sub.endpoint !== 'string' || !sub.endpoint.startsWith('https://') || sub.endpoint.length > 1024) return false;
  if (!sub.keys || typeof sub.keys.p256dh !== 'string' || typeof sub.keys.auth !== 'string') return false;
  if (sub.keys.p256dh.length > 256 || sub.keys.auth.length > 64) return false;
  return true;
}

async function pushSubscribeDevHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const CRON_SECRET = process.env.CRON_SECRET;
  const secret = req.headers['x-admin-secret'] || req.headers['x-cron-secret'];
  if (!CRON_SECRET || !safeEqual(secret || '', CRON_SECRET)) return res.status(401).json({ error: 'Unauthorized' });

  try {
    let body = '';
    await new Promise(r => { req.on('data', c => body += c); req.on('end', r); });
    if (req.method === 'DELETE') {
      const { endpoint } = body ? JSON.parse(body) : {};
      if (!endpoint || typeof endpoint !== 'string' || endpoint.length > 1024) {
        return res.status(400).json({ error: 'endpoint required' });
      }
      await redisCmd('HDEL', 'push_subs_dev', subKey(endpoint));
      return res.status(200).json({ ok: true });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    let parsed;
    try { parsed = JSON.parse(body); } catch (e) { return res.status(400).json({ error: 'Invalid JSON' }); }
    const sub = parsed?.subscription;
    if (!_validDevPushSub(sub)) return res.status(400).json({ error: 'Invalid subscription' });
    const subData = {
      endpoint: sub.endpoint,
      expirationTime: sub.expirationTime ?? null,
      keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
    };
    await redisCmd('HSET', 'push_subs_dev', subKey(sub.endpoint), JSON.stringify(subData));
    return res.status(201).json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

// Kirim push (subscriber dev SAJA, lihat pushSubscribeDevHandler) saat setup
// setup_log_auto:v1 baru transisi ke tp/sl/ambiguous — dipanggil dari
// _buildAutoScopeStats setiap kali _evaluateSetups jalan (manual dev-console,
// trigger event-driven daemon.js Q-7, atau slot auto-entry 2x/hari), supaya
// TIDAK bergantung user membuka dev-auto-entry.html manual untuk tahu hasil.
async function _notifySetupOutcome(setup) {
  if (!configureVapid()) return;
  let subs = [];
  try {
    const raw = await redisCmd('HGETALL', 'push_subs_dev');
    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 2) { try { subs.push(JSON.parse(raw[i + 1])); } catch (e) {} }
    }
  } catch (e) {}
  if (!subs.length) return;
  const label = setup.label || setup.symbol;
  const outcomeText = setup.status === 'tp' ? 'kena TP' : setup.status === 'sl' ? 'kena SL' : 'ambigu (SL & TP di candle sama)';
  const level = setup.status === 'tp' ? setup.tp : setup.status === 'sl' ? setup.sl : `${setup.sl} / ${setup.tp}`;
  // (2026-09-07) posisi yang sudah ditutup dini: outcome ini HANTU (andai dibiarkan),
  // bukan hasil posisi riil — beri label supaya tidak dibaca sebagai TP/SL sungguhan.
  const ghost = isClosedEarly(setup) || !!setup.choppy_management;
  const payload = {
    title: `${label} ${ghost ? 'hantu ' : ''}${outcomeText}`,
    body: `${setup.bias === 'bearish' ? 'Bearish' : 'Bullish'} entry ${setup.entry_zone} — level ${level}${ghost ? ' (posisi riil sudah ditutup dini oleh sistem; ini hasil andai dibiarkan)' : ''}`,
    url: '/dev-auto-entry.html',
    icon: '/icon.svg',
  };
  try {
    const staleKeys = await sendWebPush(subs, payload);
    if (staleKeys.length) await redisCmd('HDEL', 'push_subs_dev', ...staleKeys).catch(() => {});
  } catch (e) { console.warn('_notifySetupOutcome: sendWebPush gagal:', e.message); }
}

// Notifikasi Telegram siklus hidup sinyal auto-entry (2026-09-06, diskusi user) —
// BEDA dari _notifySetupOutcome di atas (web push, subscriber dev PWA, cuma
// tp/sl/ambiguous): ini mencakup SELURUH siklus (lahir/refine/terisi/dibatalkan/
// kadaluarsa/closed), dikirim ke chat Telegram yang SAMA dengan alert developer
// (sendHealthTelegram/_sendTelegramRaw) — auto-entry masih eksperimen
// developer-only (isolasi senyap Plan U-7), jadi TIDAK PERNAH boleh menyentuh
// setup_log:v1 (manual, publik). Guard `setup.source !== 'auto'` di
// _notifyAutoEntryTelegram menjaga itu di titik terakhir sebelum kirim.
function _autoEntryDirectionLabel(bias) {
  return bias === 'bearish' ? 'SELL' : bias === 'bullish' ? 'BUY' : '—';
}

// Skema dua-sisi fundamental (POLICY_EPOCHS v43, gate1_skor_dua_sisi) — ambil
// angka SISI YANG MENANG (searah bias yang sudah dikunci), bukan breakdown dua sisi.
function _resolveFundamentalPct(fundamentalBias, bias) {
  if (!fundamentalBias) return null;
  const pct = bias === 'bearish' ? fundamentalBias.case_bearish_pct : fundamentalBias.case_bullish_pct;
  return (pct === undefined || pct === null || isNaN(Number(pct))) ? null : Number(pct);
}

function _autoEntryStatusLabel(status) {
  if (status === 'canceled') return 'cancel';
  if (status === 'closed_early') return 'closed early'; // (2026-09-07) ditutup dini oleh AI position review
  return status;
}

// Pure, dites unit terpisah dari network (pola sama _corroborateLevel). Format
// PERSIS sesuai keputusan user (rapat 2026-09-06) — jangan ubah wording/urutan
// baris tanpa diskusi ulang.
function _formatAutoEntrySignalMessage({ pair, bias, price, tp, sl, fundamentalPct, teknikalPct, status, refined }) {
  const priceLine = refined ? `${price} (refined)` : `${price}`;
  return [
    'signal entry',
    `${pair} ${_autoEntryDirectionLabel(bias)}`,
    `Price: ${priceLine}`,
    `Take Profit : ${tp}`,
    `Stop Loss: ${sl}`,
    `Fundamental: ${fundamentalPct != null ? fundamentalPct + '%' : '—'}`,
    `Teknikal: ${teknikalPct != null ? teknikalPct + '%' : '—'}`,
    `status: ${_autoEntryStatusLabel(status)}`,
  ].join('\n');
}

async function _notifyAutoEntryTelegram(setup, status, opts = {}) {
  if (!setup || setup.source !== 'auto') return; // isolasi U-7: manual (setup_log:v1) tidak pernah dikirim
  try {
    const text = _formatAutoEntrySignalMessage({
      pair: setup.label || setup.symbol,
      bias: setup.bias,
      price: setup.entry_zone,
      tp: setup.tp,
      sl: setup.sl,
      fundamentalPct: _resolveFundamentalPct(setup.fundamental_bias, setup.bias),
      teknikalPct: setup.checklist_pct ?? null,
      status,
      refined: !!opts.refined,
    });
    await _sendTelegramRaw(text, { logPrefix: 'auto-entry' });
  } catch (e) { console.warn('_notifyAutoEntryTelegram gagal:', e.message); }
}

// Status AI AATAS sengaja dipisah dari circuit breaker. Circuit breaker adalah rem
// internal yang berdurasi pendek; status ini adalah jejak yang dibaca manusia di
// konsol developer agar slot auto yang gagal tidak terlihat seperti "memang tidak ada
// kandidat". Hanya jalur auto terautentikasi yang menulisnya.
const AATAS_AI_HEALTH_KEY = 'aatas_ai_health:v1';
const AATAS_AI_ALERT_DEDUP_KEY = 'aatas_ai_alert:v1';
const AATAS_AI_ALERT_DEDUP_SEC = 6 * 60 * 60;

function _describeAatasAiFailure(error) {
  const value = String(error || 'unknown');
  if (value.includes('HTTP402_insufficient_balance')) return 'Saldo API DeepSeek habis (HTTP 402).';
  if (value.includes('AI daily budget exceeded')) return 'Batas panggilan harian internal AATAS tercapai.';
  if (value.includes('circuit_open')) return 'Circuit breaker sedang menahan panggilan setelah kegagalan sebelumnya.';
  if (value.includes('no_key')) return 'Kunci API DeepSeek belum tersedia di server.';
  if (value.includes('parse_gagal')) return 'Respons AI tidak dapat dibaca oleh validator.';
  return 'DeepSeek tidak merespons atau menolak panggilan.';
}

function _formatAatasAiHealthNotification(health) {
  const unavailable = health?.state === 'unavailable';
  if (unavailable) {
    return {
      telegram: [
        '*AATAS: AI sedang bermasalah*',
        health.reason || 'Penyebab belum teridentifikasi.',
        'Tidak ada setup virtual baru yang dibuat. Pemantauan TP/SL setup yang sudah ada tetap berjalan.',
      ].join('\n'),
      push: {
        title: 'AATAS: AI sedang bermasalah',
        body: 'Setup virtual baru ditahan aman. Pemantauan setup lama tetap berjalan.',
        url: '/dev-auto-entry.html', icon: '/icon.svg',
      },
    };
  }
  return {
    telegram: '*AATAS: AI pulih*\nPanggilan DeepSeek kembali berhasil. Siklus berikutnya dapat menilai kandidat baru.',
    push: {
      title: 'AATAS: AI pulih',
      body: 'Panggilan DeepSeek kembali berhasil; kandidat berikutnya dapat dinilai.',
      url: '/dev-auto-entry.html', icon: '/icon.svg',
    },
  };
}

async function _getAatasAiHealth() {
  try {
    const raw = await redisCmd('GET', AATAS_AI_HEALTH_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    console.warn('AATAS AI health read gagal:', e.message);
    return null;
  }
}

async function _recordAatasAiUnavailable(error) {
  try {
    const previous = await _getAatasAiHealth();
    const now = new Date().toISOString();
    const health = {
      state: 'unavailable',
      reason: _describeAatasAiFailure(error),
      since: previous?.state === 'unavailable' && previous.since ? previous.since : now,
      checked_at: now,
    };
    await redisCmd('SET', AATAS_AI_HEALTH_KEY, JSON.stringify(health));
    const firstAlert = await redisCmd('SET', AATAS_AI_ALERT_DEDUP_KEY, '1', 'NX', 'EX', String(AATAS_AI_ALERT_DEDUP_SEC));
    return { health, shouldNotify: firstAlert === 'OK' };
  } catch (e) {
    console.warn('AATAS AI health unavailable record gagal:', e.message);
    return null;
  }
}

async function _recordAatasAiRecovered() {
  try {
    const previous = await _getAatasAiHealth();
    if (previous?.state !== 'unavailable') return { health: previous, shouldNotify: false };
    const health = {
      state: 'available',
      recovered_at: new Date().toISOString(),
      previous_reason: previous.reason || null,
    };
    await redisCmd('SET', AATAS_AI_HEALTH_KEY, JSON.stringify(health), 'EX', '86400');
    await redisCmd('DEL', AATAS_AI_ALERT_DEDUP_KEY);
    return { health, shouldNotify: true };
  } catch (e) {
    console.warn('AATAS AI health recovery record gagal:', e.message);
    return null;
  }
}

async function _sendAatasAiHealthPush(payload) {
  if (!configureVapid()) return;
  let subs = [];
  try {
    const raw = await redisCmd('HGETALL', 'push_subs_dev');
    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 2) { try { subs.push(JSON.parse(raw[i + 1])); } catch (e) {} }
    }
  } catch (e) { return; }
  if (!subs.length) return;
  try {
    const staleKeys = await sendWebPush(subs, payload);
    if (staleKeys.length) await redisCmd('HDEL', 'push_subs_dev', ...staleKeys).catch(() => {});
  } catch (e) { console.warn('AATAS AI health web push gagal:', e.message); }
}

async function _dispatchAatasAiHealthNotification(health) {
  const notification = _formatAatasAiHealthNotification(health);
  // Alert best-effort tidak boleh memperpanjang slot AI sampai timeout Vercel.
  await Promise.race([
    Promise.allSettled([
      _sendTelegramRaw(notification.telegram, { logPrefix: 'aatas-ai-health' }),
      _sendAatasAiHealthPush(notification.push),
    ]),
    new Promise(resolve => setTimeout(resolve, 2500)),
  ]);
}

// Push terpisah untuk transisi tp/sl yang DITAHAN oleh _corroborateGoldTransitions
// (lihat komentar di sana) — supaya user tahu ada breach yang ditunda verifikasi,
// bukan diam-diam ketinggalan sampai ada yang curiga manual (insiden GC=F:1785244513683,
// Session 260-261 daun_merah.md).
async function _notifyDivergenceHold(setup) {
  if (!configureVapid()) return;
  let subs = [];
  try {
    const raw = await redisCmd('HGETALL', 'push_subs_dev');
    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 2) { try { subs.push(JSON.parse(raw[i + 1])); } catch (e) {} }
    }
  } catch (e) {}
  if (!subs.length) return;
  const label = setup.label || setup.symbol;
  const wouldBe = setup.divergence_hold?.would_be_status === 'tp' ? 'TP' : 'SL';
  const payload = {
    title: `${label}: kena ${wouldBe} ditahan — perlu verifikasi`,
    body: `Candle ${setup.symbol} tembus level tapi sumber kedua (spot) tidak konfirmasi — kemungkinan divergensi futures/expiry, bukan pasar riil. Status tetap open, cek manual.`,
    url: '/dev-auto-entry.html',
    icon: '/icon.svg',
  };
  try {
    const staleKeys = await sendWebPush(subs, payload);
    if (staleKeys.length) await redisCmd('HDEL', 'push_subs_dev', ...staleKeys).catch(() => {});
  } catch (e) { console.warn('_notifyDivergenceHold: sendWebPush gagal:', e.message); }
}

function parsePushRSS(xml) {
  const items = [], re = /<item>([\s\S]*?)<\/item>/g; let m;
  while ((m = re.exec(xml)) !== null) {
    const b = m[1];
    const get = tag => { const r1 = new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>`).exec(b); const r2 = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(b); return (r1 || r2)?.[1]?.trim() || ''; };
    const title = decodeXmlEntitiesAdmin(get('title')).replace(/^FinancialJuice:\s*/i, '').trim(), guid = get('guid'), link = b.match(/<link>(.*?)<\/link>/)?.[1] || '';
    if (guid && title && !BLOCKED_HEADLINE_RE.test(title)) items.push({ title, guid, link });
  }
  return items;
}

// Session 158: matching pindah ke engine word-boundary newscat.js — substring
// polos bikin salah kategori push ("software"⊂'war'→geopolitical, "turmoil"⊂
// 'oil'→energy). Daftar keyword tetap di _push_keywords.js (tuning kebisingan
// push sengaja beda dari filter feed), urutan first-match juga dipertahankan.
const PUSH_RX = Object.fromEntries(
  Object.entries(PUSH_KW).map(([k, list]) => [k, newscat.compileList(list)])
);
const PUSH_CAT_ORDER = [
  ['MARKET_MOVING', 'market-moving'],
  ['FOREX',         'forex'],
  ['ENERGY',        'energy'],
  ['MACRO',         'macro'],
  ['GEOPOLITICAL',  'geopolitical'],
  ['ECON_DATA',     'econ-data'],
];
function detectPushCat(t) {
  t = newscat.normalize(t);
  // Rilis kalender (Actual + Forecast/Previous) selalu econ-data — tanpa ini
  // "Korea Trade Balance Actual …" nyangkut duluan di GEOPOLITICAL via 'korea*'.
  if (newscat.isCalendarRelease(t)) return 'econ-data';
  for (const [key, cat] of PUSH_CAT_ORDER) {
    if (newscat.anyMatch(t, PUSH_RX[key])) return cat;
  }
  return 'news';
}

// ── Fundamental Data handlers ──────────────────────────────────────────────────

const FUND_CURRENCIES = ['USD','EUR','GBP','JPY','CAD','AUD','NZD','CHF'];

const FJ_RSS_URL = 'https://www.financialjuice.com/feed.ashx?xy=rss';

// Judul auto-generated FinancialJuice yang pernah rusak ("Currency Strength Chart:
// Strongest: GBP, USD, AUD, CAD, NZD, JPY, CHF, NZD - Weakest") ikut disaring di sini
// juga — handler ini fetch FJ_RSS_URL LANGSUNG (bukan lewat /api/feeds?type=rss),
// jadi filter di feeds.js:stripBlockedHeadlines tidak menjangkau jalur ini. Sama
// persis pola/alasan dengan filter di feeds.js — lihat komentar di sana.
const BLOCKED_HEADLINE_RE = /currency strength chart/i;

// Duplikat dari feeds.js:decodeXmlEntities (bukan module `_*` bersama, sama alasan
// duplikasi BLOCKED_HEADLINE_RE di atas — jalur ini fetch XML FinancialJuice
// LANGSUNG, bukan lewat feeds.js). BUG DITEMUKAN & DIFIX (2026-08-15, audit §3.1):
// parseRSSHeadlines TIDAK decode entity ("&amp;" tetap literal), beda dari
// parseRSSItems (feeds.js, sudah didecode sejak fix S162) — akibatnya title yang
// sama ("External Migration & Visitors") menghasilkan 2 key fundamental berbeda
// tergantung pipeline mana yang memproses duluan (fragmentasi key NZD, ketahuan
// live saat audit). Pasang decode yang sama di sini & parsePushRSS di bawah (pola
// sama, XML mentah yang sama) supaya title selalu ternormalisasi sebelum dipakai
// jadi key Redis atau ditampilkan di push notification.
const XML_NAMED_ENTITIES_ADMIN = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeXmlEntitiesAdmin(s) {
  if (!s) return s;
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, ent) => {
    if (ent[0] === '#') {
      const code = (ent[1] === 'x' || ent[1] === 'X') ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return XML_NAMED_ENTITIES_ADMIN[ent] !== undefined ? XML_NAMED_ENTITIES_ADMIN[ent] : m;
  });
}

function parseRSSHeadlines(xml) {
  const items = [], re = /<item>([\s\S]*?)<\/item>/g; let m;
  while ((m = re.exec(xml)) !== null) {
    const b = m[1];
    const get = tag => { const r1=new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>`).exec(b); const r2=new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(b); return (r1||r2)?.[1]?.trim()||''; };
    const title=decodeXmlEntitiesAdmin(get('title')).replace(/^FinancialJuice:\s*/i,'').trim(), guid=get('guid'), pubDate=get('pubDate');
    if (guid && title && !BLOCKED_HEADLINE_RE.test(title)) items.push({ title, guid, pubDate });
  }
  return items;
}

async function fundamentalRefreshHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    // Fetch live FJ RSS + news_history in parallel for maximum coverage
    const [rssResult, histRaw] = await Promise.allSettled([
      fetch(FJ_RSS_URL, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FJFeed/1.0)' }, signal: AbortSignal.timeout(10000) }),
      redisCmd('ZREVRANGE', 'news_history', 0, 149),
    ]);

    const seen = new Set();
    const headlines = [];

    // Live RSS first (most current)
    if (rssResult.status === 'fulfilled' && rssResult.value.ok) {
      const xml = await rssResult.value.text();
      for (const item of parseRSSHeadlines(xml)) {
        if (!seen.has(item.guid)) { seen.add(item.guid); headlines.push(item); }
      }
    }

    // news_history as supplement (last 36h)
    if (histRaw.status === 'fulfilled' && Array.isArray(histRaw.value)) {
      for (const entry of histRaw.value) {
        try {
          const item = JSON.parse(entry);
          if (item.guid && !seen.has(item.guid)) { seen.add(item.guid); headlines.push(item); }
        } catch(_) {}
      }
    }

    // Plan W-5 (2026-08-03): calendar_v1.actual (TradingView, terstruktur) dicoba
    // DULU sebagai lapis tambahan sebelum parsing headline FinancialJuice — kalau
    // rilis yang sama juga muncul di headline, nilainya konsisten (real-world sama).
    let calendarUpdated = {};
    try {
      const calendarEvents = await _fetchCalendarEventsForFund(redisCmd);
      if (calendarEvents.length > 0) calendarUpdated = await autoUpdateFundamentalsFromCalendar(calendarEvents, redisCmd);
    } catch(e) { console.warn('fundamental_refresh: calendar layer gagal:', e.message); }

    // Audit 2026-08-12 (laporan user, confidence JPY selalu "rendah"): bersihkan key
    // yatim (case-mismatch/sinonim rilis) tiap refresh — lihat komentar
    // reconcileFundamentalKeys di _fundamental_parser.js. Idempotent, aman gagal-diam.
    let reconciled = {};
    try { reconciled = await reconcileFundamentalKeys(redisCmd); } catch(e) { console.warn('fundamental_refresh: reconcile gagal:', e.message); }

    if (headlines.length === 0) return res.status(200).json({ updated: calendarUpdated, calendar_updated: calendarUpdated, reconciled, headlines: 0 });

    const updated = await autoUpdateFundamentals(headlines, redisCmd);

    // Self-heal: reset quantity indicators that were incorrectly written as % values (legacy bad data)
    // and move mistaken Core PCE YoY values back to the correct key.
    try {
      const QUANTITY_SEED_KEYS = ['NFP', 'Jobless Claims', 'Employment Change', 'Claimant Count', 'Building Approvals', 'Housing Starts', 'Durable Goods Orders'];
      const hashes = await redisCmd('HMGET', 'fundamental:USD', ...QUANTITY_SEED_KEYS, 'Core PCE');
      const fixArgs = ['HSET', 'fundamental:USD'];
      const SEED_USD = FUND_SEED.USD || {};
      let needFix = false;
      for (let i = 0; i < QUANTITY_SEED_KEYS.length; i++) {
        const raw = hashes?.[i];
        if (!raw) continue;
        try {
          const entry = JSON.parse(raw);
          if (entry.actual && String(entry.actual).endsWith('%')) {
            const seed = SEED_USD[QUANTITY_SEED_KEYS[i]];
            if (seed) { fixArgs.push(QUANTITY_SEED_KEYS[i], JSON.stringify(seed)); needFix = true; }
          }
        } catch(_) {}
      }
      // Core PCE: if value >2% it's YoY — move to 'Core PCE YoY', reset 'Core PCE' to MoM seed
      const pcRaw = hashes?.[QUANTITY_SEED_KEYS.length];
      if (pcRaw) {
        try {
          const pcEntry = JSON.parse(pcRaw);
          const pcVal = parseFloat(pcEntry.actual);
          if (!isNaN(pcVal) && pcVal > 2.0) {
            fixArgs.push('Core PCE YoY', pcRaw);       // save as YoY
            const pcSeed = SEED_USD['Core PCE'];
            if (pcSeed) fixArgs.push('Core PCE', JSON.stringify(pcSeed)); // restore MoM seed
            needFix = true;
          }
        } catch(_) {}
      }
      if (needFix && fixArgs.length > 2) await redisCmd(...fixArgs);
    } catch(e) { console.warn('sanitize quantity indicators failed:', e.message); }

    // BUG DITEMUKAN & DIFIX (2026-08-15, audit §3.1, laporan user): 'CPI YoY'/
    // 'CPI MoM' EUR ternyata rilis INSEE Prancis (actual 2.1%/prev 2.9% YoY,
    // actual 0.6%/prev 0.3% MoM — dikonfirmasi cocok persis data resmi INSEE 14
    // Agu 2026, BUKAN Eurostat/Eurozone yang seharusnya ~2.9% YoY, lihat 'CPI
    // Flash YoY' yang tetap benar). Root cause: nilai ini DITULIS SEBELUM guard
    // EUR_INFLATION_KEYS (commit 71ee23a, 2026-08-15 pagi) dideploy — guard
    // sekarang mencegah tulisan BARU dari rilis 1 negara anggota, tapi tidak
    // retroaktif membersihkan nilai lama yang sudah kepalang tertulis (beda dari
    // reconcileFundamentalKeys yang menangani key DUPLIKAT, bukan value SALAH di
    // key yang namanya sudah benar). One-time cleanup: hapus KALAU nilai masih
    // persis kombinasi yang sudah diverifikasi salah ini (exact-match, bukan
    // heuristik umum — supaya tidak pernah menghapus data baru yang sah begitu
    // rilis Eurozone-wide resmi berikutnya masuk). Auto no-op selamanya setelah
    // sukses sekali.
    try {
      const EUR_FR_CONTAMINATION = {
        'CPI YoY': { actual: '2.1%', previous: '2.9%' },
        'CPI MoM': { actual: '0.6%', previous: '0.3%' },
      };
      const eurBadKeys = Object.keys(EUR_FR_CONTAMINATION);
      const eurRaw = await redisCmd('HMGET', 'fundamental:EUR', ...eurBadKeys);
      const eurDelArgs = ['HDEL', 'fundamental:EUR'];
      for (let i = 0; i < eurBadKeys.length; i++) {
        const raw = eurRaw?.[i];
        if (!raw) continue;
        try {
          const entry = JSON.parse(raw);
          const bad = EUR_FR_CONTAMINATION[eurBadKeys[i]];
          if (entry.actual === bad.actual && entry.previous === bad.previous) {
            eurDelArgs.push(eurBadKeys[i]);
          }
        } catch(_) {}
      }
      if (eurDelArgs.length > 2) await redisCmd(...eurDelArgs);
    } catch(e) { console.warn('sanitize EUR France-contamination failed:', e.message); }

    // BUG DITEMUKAN & DIFIX (2026-11-11, laporan user): 'CPI MoM' USD sempat terisi
    // nilai rilis unadjusted NSA (actual 0.17%/previous 0.59% — rilis sekunder TradingView
    // "Inflation Rate MoM NSA", BUKAN headline resmi 0.4%/0.3%). Guard di _fundamental_parser.js
    // sekarang menolak rilis NSA baru, tapi nilai lama yang sudah tertulis di Redis perlu
    // dibersihkan agar slot 'CPI MoM' pulih kembali atau diisi ulang rilis SA resmi.
    try {
      const USD_NSA_CONTAMINATION = {
        'CPI MoM': { actual: '0.17%', previous: '0.59%' },
      };
      const usdBadKeys = Object.keys(USD_NSA_CONTAMINATION);
      const usdRaw = await redisCmd('HMGET', 'fundamental:USD', ...usdBadKeys);
      const usdDelArgs = ['HDEL', 'fundamental:USD'];
      for (let i = 0; i < usdBadKeys.length; i++) {
        const raw = usdRaw?.[i];
        if (!raw) continue;
        try {
          const entry = JSON.parse(raw);
          const bad = USD_NSA_CONTAMINATION[usdBadKeys[i]];
          if (entry.actual === bad.actual && entry.previous === bad.previous) {
            usdDelArgs.push(usdBadKeys[i]);
          }
        } catch(_) {}
      }
      if (usdDelArgs.length > 2) await redisCmd(...usdDelArgs);
    } catch(e) { console.warn('sanitize USD NSA-contamination failed:', e.message); }

    // Also refresh GDP Nowcast if data is stale (>6h) — piggyback on refresh call
    let gdpUpdated = false;
    try {
      const gdpRaw = await redisCmd('HGET', 'fundamental:USD', 'GDP Nowcast');
      const gdpEntry  = gdpRaw ? JSON.parse(gdpRaw) : null;
      // Use the stored date field to judge staleness; fall back to "always refresh" if absent
      const gdpDate   = gdpEntry?.date ? new Date(gdpEntry.date).getTime() : 0;
      const ageMs     = Date.now() - gdpDate;
      if (ageMs > 6 * 3600 * 1000) {
        const vals  = await fetchGdpNowData();
        const value = parseFloat(vals[0].value);
        const prev  = vals.length > 1 ? parseFloat(vals[1].value) : null;
        await redisCmd('HSET', 'fundamental:USD', 'GDP Nowcast', JSON.stringify({
          actual:   `${value.toFixed(1)}%`,
          previous: prev != null ? `${prev.toFixed(1)}%` : null,
          period:   vals[0].date,
          date:     vals[0].date,
          source:   'Atlanta Fed GDPNow',
        }));
        gdpUpdated = true;
      }
    } catch(e) { console.warn('gdpnow in fundamental_refresh failed:', e.message); }

    return res.status(200).json({ updated, calendar_updated: calendarUpdated, reconciled, headlines: headlines.length, gdp_nowcast_refreshed: gdpUpdated });
  } catch(e) {
    return res.status(500).json({ error: e.message });
  }
}
// Gemini AI Studio — PRIMARY fundamental_analysis (2026-08-10 satu-satunya provider;
// 2026-08-11 sempat didemote jadi fallback di belakang SambaNova akun 2; 2026-08-12
// dipromosikan BALIK jadi primary/satu-satunya — SambaNova akun 2 diputus kontrak
// total setelah akunnya diblokir billing SambaNova sendiri, "A payment method is
// required", dan ganti API key TIDAK memperbaikinya, lihat daun_merah_vendor.md)
// + fallback terakhir journal AI Coach (2026-07-19).
// Konstanta sama dengan market-digest.js (GEMINI_URL/GEMINI_MODEL/CB_GEMINI di
// sana): endpoint OpenAI-compat resmi, alias -latest supaya tidak basi saat Google
// ganti generasi (sekarang resolve ke gemini-3.5-flash). Lolos gate ToS produksi
// (daun_merah_riset.md S183: free tier boleh produksi, prompt = berita publik).
// Budget guard 'gemini' sudah ada di _ai_guard.js. NVIDIA API (GLM 5.2/Nemotron)
// SENGAJA tidak dipakai — ToS Trial melarang produksi (dicek ulang live 2026-08-11,
// masih berlaku) DAN riwayat tes live proyek ini sendiri gagal teknis (Plan N,
// session 145-147) — lihat KEPUTUSAN GATE AWAL di daun_merah_riset.md.
const GEMINI_URL_FUND   = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
// Model STABIL eksplisit, BUKAN alias `-latest` (2026-11-30). Bukti live saat user
// melaporkan HTTP 500 intermiten: alias `gemini-flash-latest` sudah bergeser ke
// generasi terbaru (gemini-3.8-flash) yang sedang kelebihan beban — permintaan
// sepele pun HANG >30 detik di endpoint native MAUPUN OpenAI-compat, dan model
// 3.8-flash langsung balas 503 "high demand". Kedua percobaan handler habis di
// timeout 22s / 503 -> HTTP 500 ke user. Model stabil yang sama-sama sehat saat
// diuji: gemini-3.5-flash dan gemini-3.6-flash (masing-masing ~1,8-2,1 detik).
// Ini juga rekomendasi riset sendiri (daun_merah_riset.md: aplikasi produksi
// sebaiknya memakai model stable yang spesifik, bukan alias yang di-hot-swap).
// Urutan primary/fallback = keputusan user (2026-11-30): gemini-3.6-flash primary,
// gemini-3.5-flash cadangan. Keduanya terverifikasi menyelesaikan prompt produksi
// asli (prompt 15,9 ribu token): 3.6-flash 7,3 detik / 4560 karakter finish=stop,
// 3.5-flash 5287 karakter di produksi.
const GEMINI_MODEL_FUND          = 'gemini-3.6-flash';
const GEMINI_MODEL_FUND_FALLBACK = 'gemini-3.5-flash';
// Circuit key SENGAJA khusus fitur ini (2026-08-25, sebelumnya 'ai:gemini' dipakai
// bersama market-digest.js & journal.js) — lihat penjelasan lengkap di CB_GEMINI
// market-digest.js & daun_merah.md Session 328.
const CB_GEMINI_ADMIN   = 'ai:gemini:fundamental';

const FUND_SEED = {
  USD: {
    'Fed Rate':          { actual:'3.75%',      period:'Apr 2026',    date:'—', source:'seed' },
    'CPI YoY':           { actual:'3.3%',       period:'Apr 2026',    date:'—', source:'seed' },
    'Core CPI MoM':      { actual:'0.2%',       period:'Apr 2026',    date:'—', source:'seed' },
    'NFP':               { actual:'178K',       period:'Apr 2026',    date:'—', source:'seed' },
    'Unemployment Rate': { actual:'4.3%',       period:'Apr 2026',    date:'—', source:'seed' },
    'GDP QoQ':           { actual:'2.0%',       period:'Q1 2026',     date:'—', source:'seed' },
    'Core PCE':          { actual:'0.3%',       period:'Mar 2026',    date:'—', source:'seed' },
    'Jobless Claims':    { actual:'200K',       period:'May W1 2026', date:'—', source:'seed' },
    'Retail Sales MoM':  { actual:'1.7%',       period:'Apr 2026',    date:'—', source:'seed' },
    'ISM Manufacturing': { actual:'54.5',       period:'Apr 2026',    date:'—', source:'seed' },
    'ISM Services':      { actual:'51.0',       period:'Apr 2026',    date:'—', source:'seed' },
    'PPI MoM':           { actual:'0.2%',       period:'Apr 2026',    date:'—', source:'seed' },
  },
  EUR: {
    'CPI Flash YoY':     { actual:'3.0%',       period:'Apr 2026',    date:'—', source:'seed' },
    'German CPI YoY':    { actual:'2.9%',       period:'Apr 2026',    date:'—', source:'seed' },
    'GDP QoQ Flash':     { actual:'0.1%',       period:'Q1 2026',     date:'—', source:'seed' },
    'ECB Rate':          { actual:'2.15%',      period:'Apr 2026',    date:'—', source:'seed' },
    'Manufacturing PMI': { actual:'52.2',       period:'Apr 2026',    date:'—', source:'seed' },
    'Services PMI':      { actual:'47.6',       period:'Apr 2026',    date:'—', source:'seed' },
    'Unemployment Rate': { actual:'6.2%',       period:'Mar 2026',    date:'—', source:'seed' },
    'ZEW Sentiment':     { actual:'-17.2',      period:'Apr 2026',    date:'—', source:'seed' },
    'IFO Business':      { actual:'84.4',       period:'Apr 2026',    date:'—', source:'seed' },
    'Retail Sales MoM':  { actual:'-0.1%',      period:'Mar 2026',    date:'—', source:'seed' },
  },
  GBP: {
    'CPI YoY':           { actual:'3.3%',       period:'Mar 2026',    date:'—', source:'seed' },
    'GDP MoM':           { actual:'0.1%',       period:'Mar 2026',    date:'—', source:'seed' },
    'BOE Rate':          { actual:'3.75%',      period:'May 2026',    date:'—', source:'seed' },
    'Manufacturing PMI': { actual:'53.7',       period:'Apr 2026',    date:'—', source:'seed' },
    'Services PMI':      { actual:'52.7',       period:'Apr 2026',    date:'—', source:'seed' },
    'Employment Change': { actual:'25K',        period:'Mar 2026',    date:'—', source:'seed' },
    'Claimant Count':    { actual:'26.8K',      period:'Apr 2026',    date:'—', source:'seed' },
    'Retail Sales MoM':  { actual:'0.7%',       period:'Mar 2026',    date:'—', source:'seed' },
  },
  JPY: {
    'CPI YoY':              { actual:'1.5%',    period:'Mar 2026',    date:'—', source:'seed' },
    'GDP QoQ':              { actual:'0.5%',    period:'Q1 2026',     date:'—', source:'seed' },
    'BOJ Rate':             { actual:'0.75%',   period:'Apr 2026',    date:'—', source:'seed' },
    'Tankan Mfg Index':     { actual:'17',      period:'Q1 2026',     date:'—', source:'seed' },
    'Unemployment Rate':    { actual:'2.7%',    period:'Mar 2026',    date:'—', source:'seed' },
    'Retail Sales YoY':     { actual:'1.7%',    period:'Mar 2026',    date:'—', source:'seed' },
    'Industrial Production':{ actual:'-0.5%',   period:'Mar 2026',    date:'—', source:'seed' },
    'Trade Balance':        { actual:'667B JPY',period:'Mar 2026',    date:'—', source:'seed' },
  },
  CAD: {
    'CPI YoY':           { actual:'2.4%',       period:'Mar 2026',    date:'—', source:'seed' },
    'BOC Rate':          { actual:'2.25%',      period:'Apr 2026',    date:'—', source:'seed' },
    'Employment Change': { actual:'14.1K',      period:'Apr 2026',    date:'—', source:'seed' },
    'Unemployment Rate': { actual:'6.7%',       period:'Apr 2026',    date:'—', source:'seed' },
    'GDP MoM':           { actual:'0.2%',       period:'Feb 2026',    date:'—', source:'seed' },
    'Retail Sales MoM':  { actual:'0.6%',       period:'Feb 2026',    date:'—', source:'seed' },
    'Trade Balance':     { actual:'1780M CAD',  period:'Mar 2026',    date:'—', source:'seed' },
    'Ivey PMI':          { actual:'57.7',       period:'Apr 2026',    date:'—', source:'seed' },
  },
  AUD: {
    'Employment Change': { actual:'17.9K',      period:'Mar 2026',    date:'—', source:'seed' },
    'CPI QoQ':           { actual:'0.6%',       period:'Q1 2026',     date:'—', source:'seed' },
    'GDP QoQ':           { actual:'0.3%',       period:'Q1 2026',     date:'—', source:'seed' },
    'RBA Rate':          { actual:'4.35%',      period:'May 2026',    date:'—', source:'seed' },
    'Unemployment Rate': { actual:'4.5%',       period:'Apr 2026',    date:'—', source:'seed' },
    // "Retail Sales MoM" DIHAPUS 2026-08-10 (permintaan user, riset web terverifikasi):
    // ABS resmi menghentikan publikasi "Retail Trade, Australia" setelah rilis Juni
    // 2025, digantikan indikator ini — seed lama tidak akan PERNAH bisa ke-update lagi
    // lewat jalur otomatis apa pun karena rilis aslinya sudah tidak diterbitkan. Lihat
    // daun_merah.md Session 298 lanjutan.
    'Household Spending MoM': { actual:'0.8%',   period:'Jun 2026',    date:'—', source:'seed' },
    'Trade Balance':     { actual:'-1841M AUD', period:'Mar 2026',    date:'—', source:'seed' },
    'NAB Business Conf': { actual:'-29',        period:'Apr 2026',    date:'—', source:'seed' },
  },
  NZD: {
    'CPI QoQ':           { actual:'0.6%',       period:'Q4 2025',     date:'—', source:'seed' },
    'GDP QoQ':           { actual:'0.2%',       period:'Q4 2025',     date:'—', source:'seed' },
    'RBNZ Rate':         { actual:'2.25%',      period:'Apr 2026',    date:'—', source:'seed' },
    'Employment Change': { actual:'0.2%',       period:'Q4 2025',     date:'—', source:'seed' },
    'Unemployment Rate': { actual:'5.3%',       period:'Q4 2025',     date:'—', source:'seed' },
    'Trade Balance':     { actual:'698M NZD',   period:'Mar 2026',    date:'—', source:'seed' },
    // Ditambah 2026-07-29 — parser sudah kenal keyword ini (prefix 'nz pmi'/'new
    // zealand pmi', 'new zealand business'), tapi belum pernah diseed sebagai
    // starting point. Sebelumnya NZD cuma 6 indikator (mentok tier "Med").
    'Manufacturing PMI': { actual:'48.5',       period:'Apr 2026',    date:'—', source:'seed' },
    'Business Confidence':{ actual:'15',        period:'Apr 2026',    date:'—', source:'seed' },
  },
  CHF: {
    'GDP QoQ':           { actual:'0.2%',       period:'Q4 2025',     date:'—', source:'seed' },
    'SNB Rate':          { actual:'0.0%',       period:'Mar 2026',    date:'—', source:'seed' },
    'CPI YoY':           { actual:'0.6%',       period:'Apr 2026',    date:'—', source:'seed' },
    'KOF Barometer':     { actual:'97.9',       period:'Apr 2026',    date:'—', source:'seed' },
    'Unemployment Rate': { actual:'2.8%',       period:'Q1 2026',     date:'—', source:'seed' },
    // Ditambah 2026-07-29 — parser sudah kenal keyword ini (prefix 'swiss trade'/
    // 'switzerland trade', 'swiss retail'/'switzerland retail'), tapi belum pernah
    // diseed. CHF sebelumnya cuma 5 indikator, currency paling sedikit datanya.
    'Trade Balance':     { actual:'3200M CHF',  period:'Mar 2026',    date:'—', source:'seed' },
    'Retail Sales MoM':  { actual:'0.3%',       period:'Mar 2026',    date:'—', source:'seed' },
  },
};

async function fundamentalGetHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const [pairs, liveCbRates] = await Promise.all([
      Promise.all(FUND_CURRENCIES.map(async cur => {
        const raw = await redisCmd('HGETALL', `fundamental:${cur}`);
        const data = {};
        if (Array.isArray(raw)) {
          for (let i = 0; i < raw.length; i += 2) {
            try { data[raw[i]] = JSON.parse(raw[i + 1]); } catch(_) { data[raw[i]] = { actual: raw[i + 1] }; }
          }
        }
        if (cur === 'USD' && data['CPI MoM'] && data['CPI MoM'].actual === '0.17%' && data['CPI MoM'].previous === '0.59%') {
          delete data['CPI MoM'];
          redisCmd('HDEL', 'fundamental:USD', 'CPI MoM').catch(() => null);
        }
        return [cur, data];
      })),
      getLiveCbRates().catch(e => { console.warn('getLiveCbRates failed:', e.message); return []; }),
    ]);

    // Overlay live-scraped CB rate onto "{Bank} Rate" row — this is the field that
    // previously stayed frozen on its seed value (e.g. ECB Rate missed a hike).
    // _cb_rates.js already merges 6h-cached scrape + cb_decisions, so this is
    // always at most ~6h stale instead of "since whenever it was last seeded".
    const dataByCur = Object.fromEntries(pairs);
    for (const cb of liveCbRates) {
      const bucket = dataByCur[cb.currency];
      if (!bucket) continue;
      bucket[`${cb.short} Rate`] = {
        actual: `${cb.rate}%`,
        period: cb.last_meeting,
        date: cb.rate_as_of || cb.last_meeting,
        source: cb.rate_source,
      };
    }

    return res.status(200).json({ ok: true, data: dataByCur, fetched_at: new Date().toISOString() });
  } catch(e) {
    return res.status(500).json({ error: e.message });
  }
}

// Query opsional (2026-08-03, Plan W-3/W-4 temuan 3): `?currency=AUD&key=GDP%20QoQ`
// men-scope seed HANYA ke 1 currency/indikator, dipakai buat tambal seed drift
// (kode FUND_SEED sudah diupdate manual tapi endpoint ini belum pernah dipicu ulang
// untuk field itu) TANPA nge-overwrite indikator lain di currency yang sama yang
// sudah ter-update live dari berita asli (lihat AUD contoh nyata: Employment
// Change/Unemployment Rate/Trade Balance/NAB Business Conf sudah source:'headline',
// full reseed AUD akan menimpa balik ke nilai seed lama — HARUS scoped per-field).
// Tanpa param = perilaku lama (full reseed semua currency), backward-compatible.
async function fundamentalSeedHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const CRON_SECRET = process.env.CRON_SECRET;
  if (!CRON_SECRET || !safeEqual(req.headers['x-admin-secret'] || '', CRON_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const onlyCurrency = req.query.currency ? String(req.query.currency).toUpperCase() : null;
  const onlyKey = req.query.key || null;
  const seededAt = new Date().toISOString();
  try {
    const written = [];
    for (const [cur, indicators] of Object.entries(FUND_SEED)) {
      if (onlyCurrency && cur !== onlyCurrency) continue;
      const args = ['HSET', `fundamental:${cur}`];
      let any = false;
      for (const [key, val] of Object.entries(indicators)) {
        if (onlyKey && key !== onlyKey) continue;
        args.push(key, JSON.stringify({ ...val, seeded_at: seededAt }));
        any = true;
      }
      if (any) {
        await redisCmd(...args);
        written.push(cur);
      }
    }
    return res.status(200).json({ ok: true, seeded: written, scoped: !!(onlyCurrency || onlyKey) });
  } catch(e) {
    return res.status(500).json({ error: e.message });
  }
}

// Umur data dalam hari dari field `date` entri fundamental ("YYYY-MM-DD" dari parser
// headline; seed lama pakai '—' = tidak diketahui). Return null kalau tak bisa dihitung.
function _fundAgeDays(dateStr, nowMs = Date.now()) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}/.test(String(dateStr))) return null;
  const ms = nowMs - new Date(String(dateStr).slice(0, 10) + 'T00:00:00Z').getTime();
  if (isNaN(ms) || ms < 0) return null;
  return Math.floor(ms / 86400000);
}

// Umur SEJAK SEED (bukan sejak rilis data asli — itu tidak diketahui untuk entri
// seed, lihat _fundAgeDays). Dipakai HANYA saat `date` masih '—' (Plan W-3,
// 2026-08-03): entri seed sebelumnya lolos tanpa peringatan umur sama sekali,
// beda dari real-yields.js yang punya flag stale eksplisit setelah 90 hari.
function _fundSeedAgeDays(seededAt, nowMs = Date.now()) {
  if (!seededAt) return null;
  const ms = nowMs - new Date(seededAt).getTime();
  if (isNaN(ms) || ms < 0) return null;
  return Math.floor(ms / 86400000);
}

// Satu baris data untuk prompt AI fundamental. Dulu cuma "key: actual (period)" —
// previous & date yang SUDAH tersimpan di Redis dibuang, jadi AI menilai level statis
// tanpa arah perubahan dan tanpa tahu datanya segar atau basi (audit 2026-07-19).
function _formatFundDataLine(key, v, nowMs = Date.now()) {
  const parts = [`  ${key}: ${v.actual || '—'} (${v.period || '—'})`];
  const extras = [];
  const age = _fundAgeDays(v.date, nowMs);
  if (age !== null) {
    extras.push(age === 0 ? 'rilis hari ini' : `rilis ${age} hari lalu`);
  } else {
    const seedAge = _fundSeedAgeDays(v.seeded_at, nowMs);
    if (seedAge !== null) extras.push(seedAge === 0 ? 'berdasar data seed, belum terkonfirmasi update — diseed hari ini' : `berdasar data seed, belum terkonfirmasi update — sejak ${seedAge} hari lalu`);
  }
  if (v.previous && v.previous !== '—' && v.previous !== v.actual) extras.push(`sebelumnya ${v.previous}`);
  // Audit 2026-08-12: forecast (ekspektasi konsensus pasar sebelum rilis) — dulu
  // dibuang di parser walau sudah ada di sumber (FinancialJuice & calendar_v1),
  // AI cuma bisa lihat actual vs previous (arah bulan-ke-bulan), tidak pernah tahu
  // apakah rilis itu beat/miss ekspektasi pasar (sering lebih market-moving).
  if (v.forecast && v.forecast !== '—' && v.forecast !== v.actual) extras.push(`forecast ${v.forecast}`);
  if (extras.length > 0) parts.push(` [${extras.join('; ')}]`);
  return parts.join('');
}

// ── Seleksi baris data prompt fundamental (audit 2026-11-30) ──────────────────
// Dulu SEMUA field hash dikirim apa adanya ke AI. Verifikasi live: 423 field untuk
// 8 currency (USD 125, CHF 20), membuat prompt 15.908 token. Dari jumlah itu 64 baris
// adalah hasil lelang obligasi (bid-to-cover / high yield / tenor yield) yang TIDAK
// disebut kerangka analisis dan TIDAK dipakai skor UI (`FUND_SCORE_RULES`), sementara
// aturan bobot waktu menyuruh AI memprioritaskan tag "rilis <=14 hari" — lelang rilis
// hampir tiap minggu, jadi noise paling "segar" justru bisa menenggelamkan data makro.
// Sekarang: baris teknis lelang dibuang, indikator inti (sama dengan yang discore UI)
// dijamin masuk, sisanya diisi yang paling baru, maksimal FUND_PROMPT_MAX_ROWS per
// currency supaya kedalaman data antar currency sebanding (bukan USD 6x CHF).
const FUND_PROMPT_SKIP_RE = /bid-to-cover|high yield|awarded high|\byield\b/i;
const FUND_PROMPT_MAX_ROWS = 20;
const FUND_PROMPT_CORE_KEYS = new Set([
  // Suku bunga bank sentral
  'Fed Rate', 'ECB Rate', 'BOE Rate', 'BOJ Rate', 'BOC Rate', 'RBA Rate', 'RBNZ Rate', 'SNB Rate',
  // Inflasi
  'CPI YoY', 'CPI MoM', 'CPI QoQ', 'Core CPI MoM', 'Core CPI YoY', 'Core PCE', 'Core PCE YoY',
  'PPI MoM', 'Core PPI MoM', 'CPI Flash YoY', 'German CPI YoY',
  // Pertumbuhan
  'GDP QoQ', 'GDP QoQ Flash', 'GDP MoM', 'GDP Nowcast',
  // Tenaga kerja
  'NFP', 'Employment Change', 'Unemployment Rate', 'Jobless Claims', 'Continuing Claims',
  'Claimant Count', 'Participation Rate', 'Wage Growth', 'JOLTS Job Openings', 'ADP Employment',
  'ADP Employment Weekly',
  // Aktivitas & sentimen
  'ISM Manufacturing', 'ISM Services', 'Manufacturing PMI', 'Services PMI', 'Composite PMI',
  'Chicago PMI', 'Ivey PMI', 'Tankan Mfg Index', 'Industrial Production', 'Factory Orders',
  'Capacity Utilization', 'IFO Business', 'ZEW Sentiment', 'KOF Barometer', 'GfK Consumer Climate',
  'Consumer Confidence', 'Business Confidence', 'NAB Business Conf',
  // Permintaan
  'Retail Sales MoM', 'Retail Sales YoY', 'Retail Sales Control Group MoM', 'Household Spending MoM',
  'Building Approvals', 'Building Permits', 'Housing Starts', 'Durable Goods Orders',
  'Existing Home Sales', 'New Home Sales', 'Personal Income', 'Personal Spending',
  // Eksternal
  'Trade Balance', 'Current Account',
]);

// Return array [key, value] terpilih. Aturannya: SEMUA indikator inti yang ada selalu
// ikut (tidak boleh terpotong — verifikasi live 2026-11-30 menunjukkan cap 20 sempat
// membuang 21 indikator inti USD termasuk Fed Rate/CPI/NFP), lalu pelengkap (indikator
// non-inti) diisi yang paling baru sampai total menyentuh FUND_PROMPT_MAX_ROWS. Urutan
// keluaran: inti dulu (paling baru duluan), lalu pelengkap. Fungsi murni.
function _selectFundPromptRows(data, nowMs = Date.now()) {
  const entries = Object.entries(data || {}).filter(([k]) => !FUND_PROMPT_SKIP_RE.test(k));
  const ageOf = ([, v]) => {
    const age = _fundAgeDays(v && v.date, nowMs);
    return age === null ? Number.MAX_SAFE_INTEGER : age;
  };
  const byAge = (a, b) => (ageOf(a) - ageOf(b)) || a[0].localeCompare(b[0]);
  const core = entries.filter(([k]) => FUND_PROMPT_CORE_KEYS.has(k)).sort(byAge);
  const rest = entries.filter(([k]) => !FUND_PROMPT_CORE_KEYS.has(k)).sort(byAge);
  const fill = Math.max(0, FUND_PROMPT_MAX_ROWS - core.length);
  return [...core, ...rest.slice(0, fill)];
}

// Backstop terhadap Gemini yang tetap menulis markdown (**tebal**, *miring*, ### header,
// bullet "-"/"*", pemisah "---") walau prompt sudah eksplisit melarangnya (2026-08-10,
// terbukti di produksi — instruksi prompt saja tidak cukup diandalkan). Output fitur ini
// ditampilkan lewat textContent (plain text, bukan parser markdown), jadi karakter itu
// harus dibuang di sisi kode, bukan cuma diminta lewat prompt.
function _stripMarkdown(text) {
  if (!text) return text;
  return text
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')            // baris pemisah "---"/"***"/"___"
    .replace(/^#{1,6}\s+/gm, '')                    // header "### Judul" -> "Judul"
    .replace(/^([ \t]*)[-*]\s+/gm, '$1')            // bullet "- " / "* " di awal baris
    .replace(/\*\*(.+?)\*\*/g, '$1')                // **tebal** -> tebal
    .replace(/__(.+?)__/g, '$1')                    // __tebal__ -> tebal
    .replace(/(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])/g, '$1') // *miring* -> miring
    .replace(/(?<![\w_])_(?!\s)(.+?)(?<!\s)_(?![\w_])/g, '$1')   // _miring_ -> miring
    .replace(/`([^`]+)`/g, '$1')                    // `kode` -> kode
    .replace(/\n{3,}/g, '\n\n')                     // rapikan baris kosong beruntun bekas "---"
    .trim();
}

// Ekstrak urutan 8 currency dari section "RANKING KEKUATAN FUNDAMENTAL:" di output AI
// (2026-08-11 — fitur "pergerakan ranking vs update sebelumnya", respons user "gimana
// kalau dikembangkan"). Parse murni deterministik dari teks yang SUDAH di-generate —
// TIDAK minta AI menghitung delta sendiri (rawan salah hitung/hallucinate), delta
// dihitung di kode lewat _formatFundRankingDelta di bawah. Gagal parse (format AI
// menyimpang) -> null, fail-open (delta cuma tidak ditampilkan, bukan error).
function _parseFundRankingOrder(text) {
  if (!text) return null;
  const m = text.match(/RANKING KEKUATAN FUNDAMENTAL:\s*([\s\S]*?)(?:\n\s*\n|TERKUAT:|$)/i);
  if (!m) return null;
  const CUR_RE = /\b(USD|EUR|GBP|JPY|CAD|AUD|NZD|CHF)\b/;
  const order = [];
  for (const line of m[1].split('\n')) {
    const lm = line.trim().match(/^\d+\.\s*(.*)$/);
    if (!lm) continue;
    const cm = lm[1].match(CUR_RE);
    if (cm) order.push(cm[1]);
  }
  const uniq = [...new Set(order)];
  return uniq.length === 8 ? uniq : null;
}

// Bandingkan ranking baru vs sebelumnya, hasilkan 1 blok teks deterministik (bukan
// ditulis AI) yang ditempel ke akhir `analysis`. hoursLabel sudah diformat pemanggil.
function _formatFundRankingDelta(prevOrder, newOrder, hoursLabel) {
  if (!Array.isArray(prevOrder) || !Array.isArray(newOrder) || prevOrder.length !== 8 || newOrder.length !== 8) return null;
  const prevPos = {}; prevOrder.forEach((c, i) => { prevPos[c] = i + 1; });
  const clauses = newOrder.map((cur, i) => {
    const np = i + 1, pp = prevPos[cur];
    if (pp == null) return `${cur} baru di #${np}`;
    if (pp === np) return `${cur} tetap #${np}`;
    return `${cur} ${pp > np ? 'naik' : 'turun'} ke #${np} (dari #${pp})`;
  });
  return `PERGERAKAN RANKING VS UPDATE SEBELUMNYA (${hoursLabel}):\n${clauses.join('. ')}.`;
}

async function fundamentalAnalysisHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({ error: 'No AI provider configured (GEMINI_API_KEY)' });
  }

  // Return cached if fresh (6h). Cache lama juga dipertahankan sebagai `previousObj`
  // (dipakai di bawah untuk hitung pergerakan ranking vs update sebelumnya, 2026-08-11)
  // BAHKAN kalau sudah basi/force=true — delta tetap valid selama ada angka lama untuk
  // dibandingkan, cuma label "X jam lalu" jadi lebih besar.
  let previousObj = null;
  try {
    const cached = await redisCmd('GET', 'fundamental_analysis');
    if (cached) {
      previousObj = JSON.parse(cached);
      if (req.query.force !== 'true' && Date.now() - new Date(previousObj.generated_at).getTime() < 6 * 3600 * 1000) {
        return res.status(200).json({ ...previousObj, from_cache: true });
      }
    }
  } catch(e) {}

  // Load all fundamental data
  const fundData = {};
  for (const cur of FUND_CURRENCIES) {
    const raw = await redisCmd('HGETALL', `fundamental:${cur}`);
    const d = {};
    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 2) {
        try { d[raw[i]] = JSON.parse(raw[i + 1]); } catch(_) {}
      }
    }
    fundData[cur] = d;
  }

  const nowMs = Date.now();
  const dataBlock = FUND_CURRENCIES.map(cur => {
    const d = fundData[cur] || {};
    const selected = _selectFundPromptRows(d, nowMs);
    const lines = selected
      .map(([k, v]) => _formatFundDataLine(k, v, nowMs))
      .join('\n');
    const omitted = Object.keys(d).length - selected.length;
    const note = omitted > 0 ? `\n  (${omitted} indikator lain tidak disertakan)` : '';
    return `${cur}:\n${lines || '  (no data)'}${note}`;
  }).join('\n\n');

  const prompt = `Kamu adalah analis forex makro senior. Berikut data fundamental ekonomi terbaru per currency:

${dataBlock}

Tugasmu BUKAN sekadar mengurutkan 8 currency dari terkuat ke terlemah — itu cuma kesimpulan akhir. Yang lebih penting adalah SINTESA: gambaran koheren tiap currency (rezim pertumbuhan-inflasi, arah kebijakan moneter, tenaga kerja) dan tema besar yang menghubungkan mereka, bukan daftar angka yang dibaca ulang.

ATURAN BOBOT WAKTU (penting — pasar men-trade data terbaru, bukan level lama):
- Beri bobot TERBESAR pada data dengan tag "rilis <=14 hari lalu", terutama yang berubah vs "sebelumnya" — arah perubahan (membaik/memburuk) lebih penting daripada level absolutnya.
- Data tanpa tag rilis atau lebih tua dari ~45 hari perlakukan sebagai latar belakang, BUKAN bukti utama ranking.
- Currency yang beberapa rilis terbarunya konsisten membaik layak naik ranking meski levelnya biasa saja; sebaliknya level bagus yang datanya basi dan mulai memburuk harus turun.
- Indikator yang MEMANG kuartalan/musiman menurut sifatnya (mis. GDP QoQ, CPI QoQ negara yang rilis inflasinya per-kuartal seperti AUD/NZD) WAJAR berumur 1-3 bulan di antara rilis — itu bukan tanda data rusak/diabaikan, cuma siklus rilis normal. Bedakan dari indikator yang SEHARUSNYA rilis bulanan tapi tag-nya "berdasar data seed, belum terkonfirmasi update" — itu baru sinyal data benar-benar tidak ter-update, bukan sekadar tenor rilisnya panjang.
- Kalau ada tag "forecast X" di suatu indikator, itu ekspektasi konsensus pasar SEBELUM rilis — bandingkan actual vs forecast (beat/in-line/miss), bukan cuma actual vs "sebelumnya". Rilis yang beat ekspektasi (walau levelnya turun dari bulan lalu) sering lebih bullish bagi currency itu daripada rilis yang cuma sama dengan bulan lalu tapi miss ekspektasi — beat/miss vs konsensus adalah sinyal yang biasanya lebih menggerakkan pasar daripada arah vs previous saja.

CATATAN DATA: daftar per currency sudah dipangkas ke indikator makro paling relevan (maksimal 20 baris). Baris lelang obligasi/teknis (bid-to-cover, high yield, tenor yield) dan sisa rilis minor sengaja tidak disertakan karena bukan bagian kerangka di bawah. Jumlah baris yang lebih sedikit TIDAK berarti fundamental currency itu lebih tipis — jangan pakai banyaknya baris sebagai bukti kekuatan/kelemahan.

KERANGKA ANALISIS per currency (pakai ini untuk menyusun OUTLOOK, bukan buat mengarang indikator yang tidak ada di data):
1. Arah & momentum kebijakan moneter: level suku bunga + status (baru dinaikkan/dipangkas/ditahan) = hawkish/netral/dovish. PAKAI KRITERIA INI KONSISTEN untuk SEMUA 8 currency TERMASUK CHF — status "safe-haven" CHF adalah karakteristik struktural, BUKAN alasan untuk mengabaikan suku bunga rendah/inflasi ultra-rendahnya sendiri. Kalau CHF tetap dinaikkan ranking meski suku bunganya terendah, jelaskan alasan konkret (mis. capital inflow risk-off), bukan cuma label "safe-haven" generik.
2. Rezim pertumbuhan-inflasi: klasifikasikan tiap currency sebagai salah satu — "reflasi" (growth & inflasi sama-sama naik), "disinflasi sehat" (inflasi turun, growth tetap positif — goldilocks), "stagflasi" (growth lemah, inflasi masih tinggi), atau "perlambatan" (growth & inflasi sama-sama turun). Dasarkan pada GDP/PMI vs CPI/PPI yang ADA di data, jangan menebak angka yang tidak disebutkan.
3. Tenaga kerja: unemployment rate + employment change + klaim (kalau datanya ada) — ketat/melonggar/lemah.
4. Sensitivitas komoditas kalau relevan: AUD terhadap commodity prices (terutama minerals), NZD terhadap ekspor dairy & demand Asia, CAD terhadap harga minyak.
5. PMI: >50 = ekspansi, <50 = kontraksi.
6. JANGAN memakai satu indikator sebagai bukti kesimpulan indikator lain yang tidak berkaitan langsung — misal PPI (harga di level produsen) TIDAK membuktikan kuat/lemahnya permintaan konsumen (itu urusan Retail Sales/Consumer Spending); PPI turun/negatif berarti tekanan deflasi di sisi produsen, BUKAN bukti demand domestik kuat.
7. Confidence data: kalau mayoritas indikator currency itu bertag data seed / belum terkonfirmasi update, atau usianya lebih dari ~45 hari, tandai confidence currency itu "rendah" secara eksplisit — jangan menutupi kelemahan data dengan narasi yang terdengar percaya diri.

JANGAN mengarang tanggal rilis, angka, atau event kalender yang tidak ada di data di atas.

JANGAN pakai markdown sama sekali (tanpa **tebal**, *miring*, tanda pagar #, bullet "-"/"*", atau pemisah "---") — outputmu ditampilkan APA ADANYA sebagai teks polos, bukan lewat parser markdown, jadi karakter-karakter itu akan muncul literal dan merusak tampilan. Pakai HURUF KAPITAL untuk nama currency/header seperti contoh format di bawah, dan angka urut biasa (1. 2. 3.) untuk daftar.

Format jawaban WAJIB (Bahasa Indonesia, padat tapi tersintesa — fokus pada MAKNA & keterkaitan antar indikator, bukan menyalin ulang angka mentah yang sudah ada di grid data):

TEMA MAKRO LINTAS-CURRENCY:
[2-3 kalimat: pola besar yang terlihat lintas 8 currency — misal rate divergence yang melebar/menyempit, kelompok currency yang bergerak searah karena tema sama (commodity, risk sentiment, dsb)]

OUTLOOK PER CURRENCY:
USD — [rezim growth-inflasi] + [arah/momentum kebijakan moneter] + [tenaga kerja singkat]. Confidence data: [tinggi/sedang/rendah].
EUR — ...
GBP — ...
JPY — ...
CAD — ...
AUD — ...
NZD — ...
CHF — ...
(1-2 kalimat per currency; jelaskan MAKNA gabungan datanya, bukan sekadar sebut ulang angka)

RANKING KEKUATAN FUNDAMENTAL:
1. [currency] — [alasan satu kalimat, merujuk outlook di atas]
2. [currency] — [alasan satu kalimat]
... (8 currency)

TERKUAT: [currency]
[2 kalimat ringkasan kenapa paling kuat]

TERLEMAH: [currency]
[2 kalimat ringkasan kenapa paling lemah]

SETUP FUNDAMENTAL PALING SEARAH:
1. [currency A] vs [currency B] — [1 kalimat kenapa fundamental dua sisi paling mendukung satu arah]
2. [currency C] vs [currency D] — [1 kalimat]
3. [currency E] vs [currency F] — [1 kalimat]
(Ini untuk identifikasi pair dengan setup fundamental paling kuat — bukan rekomendasi entry)

PERLU DIWASPADAI:
[1-3 poin singkat: currency dengan confidence data rendah yang rankingnya jangan terlalu dipercaya, ATAU currency yang arah fundamentalnya baru mulai berbalik (momentum belum established) sehingga posisinya di ranking rawan berubah di rilis berikutnya. Kalau tidak ada yang perlu diwaspadai, tulis satu baris: "Tidak ada — data cukup segar dan konsisten."]`;

  const fundMessages = [{ role: 'user', content: prompt }];
  let analysis = null;

  // Primary — SATU-SATUNYA provider (2026-08-12: SambaNova akun 2 diputus kontrak
  // total, akunnya diblokir billing SambaNova sendiri — "A payment method is required" —
  // ganti API key TIDAK memperbaikinya, jadi diputuskan cabut daripada terus retry
  // provider yang butuh bayar. Gemini dipromosikan balik jadi primary, lihat
  // daun_merah_vendor.md). Retry 1x — Gemini free tier sesekali balas 503 overloaded,
  // transient, percobaan ulang identik langsung sukses (temuan Session 307).
  // Jeda 2s antar percobaan (2026-08-25): dibuktikan manual 2x retry BERUNTUN tanpa
  // jeda kena 503 "high demand" identik berturut-turut — kemungkinan overload belum
  // sempat reda. Timeout per percobaan dikecilkan 25s->22s supaya 2 percobaan + jeda
  // (22+22+2=46s) tetap muat aman di bawah maxDuration 60s & AbortSignal client 55s.
  // Percobaan 2 pindah ke MODEL fallback (2026-11-30): retry ke model yang SAMA tidak
  // menolong kalau penyebabnya kapasitas model itu sendiri (persis insiden ini).
  // max_tokens 3500 -> 8000 (2026-11-30): Gemini 3.x menghitung token "thinking" ke
  // dalam batas output. Terbukti live setelah deploy model stabil: jawaban berhenti di
  // TENGAH KALIMAT setelah 536 karakter (finish_reason=length) walau HTTP 200 — trace
  // thinking untuk prompt data 8 currency menghabiskan hampir seluruh 3500. 8000 memberi
  // ruang nyata untuk jawaban (~1000-1200 token) + thinking, tanpa menaikkan timeout.
  const GEMINI_KEY = process.env.GEMINI_API_KEY;
  if (GEMINI_KEY && await cb.canCall(CB_GEMINI_ADMIN)) {
    for (let attempt = 1; attempt <= 2 && !analysis; attempt++) {
      const model = attempt === 1 ? GEMINI_MODEL_FUND : GEMINI_MODEL_FUND_FALLBACK;
      try {
        if (!await allowAiCall('gemini')) throw new Error('AI daily budget exceeded');
        if (attempt === 2) await new Promise(r => setTimeout(r, 2000));
        const r = await fetch(GEMINI_URL_FUND, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${GEMINI_KEY}` },
          body: JSON.stringify({ model, messages: fundMessages, max_tokens: 8000, temperature: 0.3, reasoning_effort: 'low' }),
          signal: AbortSignal.timeout(22000),
        });
        if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e?.error?.message || `HTTP ${r.status}`); }
        const data = await r.json();
        const txt = data?.choices?.[0]?.message?.content?.trim() || '';
        if (!txt) throw new Error('Empty response');
        if (data?.choices?.[0]?.finish_reason === 'length') console.warn('fundamental_analysis: Gemini output truncated (finish_reason=length) — pertimbangkan naikkan max_tokens lagi');
        analysis = _stripMarkdown(txt);
        await cb.onSuccess(CB_GEMINI_ADMIN);
        console.log(`fundamental_analysis: Gemini OK (attempt ${attempt}, model=${model})`);
      } catch(e) {
        console.warn(`fundamental_analysis Gemini failed (attempt ${attempt}):`, e.message);
      }
    }
    if (!analysis) await cb.onFailure(CB_GEMINI_ADMIN);
  }

  if (!analysis) return res.status(500).json({ error: 'Gemini AI provider failed for fundamental_analysis' });

  // Pergerakan ranking vs update sebelumnya (2026-08-11) — murni dihitung di kode dari
  // ranking yang barusan di-generate vs ranking tersimpan dari cache lama (`previousObj`,
  // lihat atas). Fail-open total: parse gagal / belum ada cache lama -> analysis tetap
  // dikirim apa adanya tanpa blok delta, bukan error.
  const rankingOrder = _parseFundRankingOrder(analysis);
  if (rankingOrder && previousObj && Array.isArray(previousObj.ranking) && previousObj.generated_at) {
    const hoursAgo = Math.max(1, Math.round((Date.now() - new Date(previousObj.generated_at).getTime()) / 3600000));
    const deltaBlock = _formatFundRankingDelta(previousObj.ranking, rankingOrder, `~${hoursAgo} jam lalu`);
    if (deltaBlock) analysis = `${analysis}\n\n${deltaBlock}`;
  }

  try {
    const result = { analysis, generated_at: new Date().toISOString(), from_cache: false, ranking: rankingOrder || undefined };
    await redisCmd('SET', 'fundamental_analysis', JSON.stringify(result), 'EX', '21600');
    return res.status(200).json(result);
  } catch(e) {
    return res.status(500).json({ error: e.message });
  }
}

// ── Journal Import ─────────────────────────────────────────────────────────────
// POST /api/admin?action=journal_import
// Body: { device_id, entries: [...] }
// Accepts original created_at / closed_at timestamps (preserves trade history order)

async function journalImportHandler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const secret = req.headers['x-admin-secret'] || req.headers['x-cron-secret'];
  if (!process.env.CRON_SECRET || !secret || !safeEqual(secret || '', process.env.CRON_SECRET || '')) return res.status(403).json({ error: 'Forbidden' });

  let body = '';
  await new Promise(r => { req.on('data', c => body += c); req.on('end', r); });
  let parsed;
  try { parsed = JSON.parse(body); } catch(e) { return res.status(400).json({ error: 'Invalid JSON' }); }

  const { device_id, entries } = parsed;
  // device_id dipakai langsung sebagai bagian key Redis (journal:{device_id}:{id}) —
  // jalur ini dulu TIDAK memvalidasi charset/panjang seperti api/journal.js
  // (DEVICE_ID_RE), sehingga karakter ':' atau spasi bisa merusak struktur key.
  // Endpoint ini memang admin-only (CRON_SECRET), tapi validasinya disamakan
  // supaya konsisten dengan titik lain yang menulis key journal.
  if (!device_id || !/^[A-Za-z0-9_-]{1,64}$/.test(device_id) || !Array.isArray(entries) || entries.length === 0)
    return res.status(400).json({ error: 'device_id and entries[] required' });

  const indexKey = `journal_index:${device_id}`;
  let imported = 0;

  for (const data of entries) {
    const id  = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const createdAt = data.created_at || new Date().toISOString();
    const score     = new Date(createdAt).getTime();

    const entry = {
      id, device_id,
      created_at:        createdAt,
      pair:              data.pair              || '',
      direction:         data.direction         || '',
      regime_at_entry:   null,
      thesis_text:       data.thesis_text       || '',
      driver_references: [],
      cb_bias_snapshot:  null,
      cot_snapshot:      null,
      entry_price:       data.entry_price  != null ? parseFloat(data.entry_price)  : null,
      stop_price:        data.stop_price   != null ? parseFloat(data.stop_price)   : null,
      target_price:      data.target_price != null ? parseFloat(data.target_price) : null,
      size_lots:         data.size_lots    != null ? parseFloat(data.size_lots)    : null,
      rr_planned:        data.rr_planned   != null ? parseFloat(data.rr_planned)   : null,
      time_horizon:      data.time_horizon  || '',
      status:            data.status        || 'closed',
      exit_price:        data.exit_price   != null ? parseFloat(data.exit_price)   : null,
      exit_reason:       data.exit_reason   || null,
      r_actual:          data.r_actual     != null ? parseFloat(data.r_actual)     : null,
      attribution_notes: data.attribution_notes || null,
      closed_at:         data.closed_at     || null,
    };

    await redisCmd('SET', `journal:${device_id}:${id}`, JSON.stringify(entry));
    await redisCmd('ZADD', indexKey, score, id);
    imported++;
  }

  return res.status(200).json({ ok: true, imported });
}

// ── Circuit breaker status + reset ───────────────────────────────────────────

const KNOWN_CIRCUITS = ['ai:deepseek', 'fred', 'ff', 'fj', 'cftc', 'redis', 'fxssi', 'actionforex',
  // PLAN V-3 (2026-07-20): breaker terpisah untuk call isAutoCall/test_deepseek=1 (developer-only)
  'ai:deepseek:experimental',
  // Translate NEWS (api/_news_translate.js) — TADINYA absen dari daftar ini, ketahuan
  // 2026-08-05 saat circuit-nya trip berulang (macet total) TAPI tak kelihatan sama
  // sekali di endpoint diagnostik ?action=circuit-status/circuit-reset ini.
  // 'ai:mistral:newstranslate' -> 'ai:gemini:newstranslate' (2026-09-06, S351-352):
  // provider translate pindah ke Gemini flash-lite, lihat api/_news_translate.js
  // §PIVOT KE GEMINI + daun_merah_vendor.md untuk alasan lengkap.
  // 2026-11-17: translate memakai rantai Groq (primary) -> Gemini (fallback), circuit terpisah.
  'ai:groq:newstranslate',
  'ai:gemini:newstranslate',
  // 2026-08-25 (Session 328): 'ai:gemini' dipecah 3 karena dulu dipakai bersama lintas
  // fitur (lihat CB_GEMINI di market-digest.js) — burst kegagalan di satu fitur men-trip
  // circuit fitur lain yang tidak pernah gagal sendiri.
  'ai:gemini:digest', 'ai:gemini:journal', 'ai:gemini:fundamental'];

async function circuitStatusHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const secret = req.headers['x-admin-secret'];
  if (!secret || !safeEqual(secret || '', process.env.CRON_SECRET || '')) return res.status(401).json({ error: 'Unauthorized' });

  const results = {};
  for (const src of KNOWN_CIRCUITS) {
    try {
      const raw = await redisCmd('GET', `circuit:${resolveDeepSeekCircuit(src)}`);
      results[src] = raw ? JSON.parse(raw) : { state: 'closed', failures: 0 };
    } catch(e) {
      results[src] = { error: e.message };
    }
  }
  return res.status(200).json({ circuits: results });
}

// Cek saldo DeepSeek (2026-07-30, diskusi user — "aku perlu tahu batas credit itu
// kapan"): satu-satunya deteksi saldo habis sebelum ini murni REAKTIF (HTTP 402 saat
// generate call sungguhan, baru ketahuan setelah kejadian, auto-fallback ke SambaNova
// tanpa notifikasi apa pun). Endpoint ini query langsung `GET /user/balance` resmi
// DeepSeek (read-only, TIDAK lewat allowAiCall/circuit breaker — bukan generate call,
// tidak masuk hitungan pagar biaya 50/hari) supaya bisa dicek kapan saja on-demand.
async function deepseekBalanceHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  const secret = req.headers['x-admin-secret'] || req.headers['x-cron-secret'];
  if (!secret || !safeEqual(secret || '', process.env.CRON_SECRET || '')) return res.status(401).json({ error: 'Unauthorized' });

  if (isRelinkActive()) {
    return res.status(200).json({ provider: 'relink', is_available: null, balance_infos: [],
      error: 'Saldo token Relink tersedia di dashboard Relink; bukan saldo API resmi DeepSeek.', checked_at: Date.now() });
  }

  const DEEPSEEK_KEY = getDeepSeekApiKey();
  if (!DEEPSEEK_KEY) {
    return res.status(200).json({ error: isDeepSeekDisabled() ? 'DeepSeek dinonaktifkan sementara' : 'DEEPSEEK_API_KEY belum diset' });
  }

  try {
    const r = await fetch('https://api.deepseek.com/user/balance', {
      headers: { 'Authorization': `Bearer ${DEEPSEEK_KEY}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return res.status(200).json({ error: `HTTP ${r.status}` });
    const j = await r.json();
    return res.status(200).json({ is_available: j.is_available, balance_infos: j.balance_infos || [], checked_at: Date.now() });
  } catch (e) {
    return res.status(200).json({ error: e.message });
  }
}

// ── GDPNow helper + handler (Atlanta Fed nowcast) ────────────────────────────
// Uses keyless FRED CSV endpoint (same pattern as cb-status.js scrapeUSD).
// Falls back to FRED API with key if CSV fails.

async function fetchGdpNowData() {
  // Primary: keyless FRED CSV (no API key required)
  try {
    const csvUrl = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=GDPNOW&sort_order=desc&limit=5';
    const r = await fetch(csvUrl, { headers: { 'User-Agent': 'DaunMerah/1.0' }, signal: AbortSignal.timeout(10000) });
    if (r.ok) {
      const text = await r.text();
      const lines = text.trim().split('\n').filter(l => l && !l.startsWith('DATE'));
      const vals = lines
        .map(l => { const p = l.split(','); return { date: p[0]?.trim(), value: p[1]?.trim() }; })
        .filter(v => v.value && v.value !== '.');
      if (vals.length > 0) return vals; // [{ date, value }, ...]
    }
  } catch(e) { console.warn('gdpnow CSV failed:', e.message); }

  // Fallback: FRED API with key
  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) throw new Error('FRED CSV unavailable and FRED_API_KEY not set');
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=GDPNOW&api_key=${apiKey}&limit=5&sort_order=desc&file_type=json`;
  const r = await fetch(url, { headers: { 'User-Agent': 'DaunMerah/1.0' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`FRED API HTTP ${r.status}`);
  const json = await r.json();
  const obs = (json.observations || []).filter(o => o.value !== '.');
  if (obs.length === 0) throw new Error('No GDPNOW observations');
  return obs.map(o => ({ date: o.date, value: o.value }));
}

async function gdpnowHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    const vals = await fetchGdpNowData();
    const latest = vals[0];
    const value  = parseFloat(latest.value);
    const prev   = vals.length > 1 ? parseFloat(vals[1].value) : null;

    await redisCmd('HSET', 'fundamental:USD', 'GDP Nowcast', JSON.stringify({
      actual:   `${value.toFixed(1)}%`,
      previous: prev != null ? `${prev.toFixed(1)}%` : null,
      period:   latest.date,
      date:     latest.date,
      source:   'Atlanta Fed GDPNow',
    }));

    return res.status(200).json({ ok: true, value, date: latest.date, source: 'FRED GDPNOW' });
  } catch(e) {
    console.warn('gdpnow failed:', e.message);
    return res.status(500).json({ error: e.message });
  }
}

// ── OHLCV Sync — called by Vercel cron every hour ────────────────────────────
// Fetches 1H candles for the fixed tracked pairs.
// Stores as JSON array in Redis (key: ohlcv:{symbol}:1h, TTL 8h, max 120 candles).
// Self-healing: if Yahoo fails for one pair, others still sync. TTL ensures stale data
// expires automatically if the cron stops running.

const OHLCV_FIXED_PAIRS = [
  { symbol: 'GC=F',     label: 'XAU/USD' },
  { symbol: 'EURUSD=X', label: 'EUR/USD' },
  { symbol: 'GBPUSD=X', label: 'GBP/USD' },
  { symbol: 'USDJPY=X', label: 'USD/JPY' },
  { symbol: 'AUDUSD=X', label: 'AUD/USD' },
  { symbol: 'USDCAD=X', label: 'USD/CAD' },
  { symbol: 'USDCHF=X', label: 'USD/CHF' },
  { symbol: 'NZDUSD=X', label: 'NZD/USD' },
  // Plan U (2026-07-26, redesain independensi Golden Trio — lihat
  // daun_merah_riset.md): AUD/NZD & EUR/GBP masuk pair auto-entry baru,
  // butuh cache ohlcv:*:1h/4h/1d terjaga sama seperti 8 pair di atas.
  // EUR/GBP juga sudah di YAHOO_TO_DERIV_SYMBOL (vps/daemon.js) — dobel
  // sumber (Deriv stream + fallback cron ini) sama seperti EUR/USD/GBP/USD.
  // AUD/NZD TIDAK ada di Deriv map, tetap Yahoo-only (beda dari GC=F yang sudah
  // dimigrasi ke Deriv spot 2026-07-30 — lihat _ohlcv_fetch.js).
  { symbol: 'AUDNZD=X', label: 'AUD/NZD' },
  { symbol: 'EURGBP=X', label: 'EUR/GBP' },
  // Pair ke-5 auto-entry (2026-08-08, pair_workflow.md folder professional_llm_trader) —
  // Yahoo-only sama pola AUD/NZD, TIDAK ada di YAHOO_TO_DERIV_SYMBOL.
  { symbol: 'CHFJPY=X', label: 'CHF/JPY' },
];

// Dashboard hanya menampilkan delapan pair pertama. Batasi display fallback ke
// daftar ini: Twelve Data free tier menerima 8 request/menit, sehingga satu cold
// load dashboard tidak pernah menarik pair auto-entry yang tidak dirender.
const OHLCV_DASHBOARD_PAIRS = OHLCV_FIXED_PAIRS.slice(0, 8);

const OHLCV_PAIR_SYMBOL_MAP = {
  'EUR/USD': 'EURUSD=X', 'GBP/USD': 'GBPUSD=X', 'USD/JPY': 'USDJPY=X',
  'AUD/USD': 'AUDUSD=X', 'USD/CAD': 'USDCAD=X', 'USD/CHF': 'USDCHF=X',
  'NZD/USD': 'NZDUSD=X', 'EUR/JPY': 'EURJPY=X', 'GBP/JPY': 'GBPJPY=X',
  'EUR/GBP': 'EURGBP=X', 'AUD/JPY': 'AUDJPY=X', 'EUR/AUD': 'EURAUD=X',
  'GBP/AUD': 'GBPAUD=X', 'GBP/CAD': 'GBPCAD=X', 'XAU/USD': 'GC=F',
};

// PLAN U-2: 14 pair FX (XAU/USD dikecualikan — bukan currency) dipakai untuk
// currency strength lintas pair di api/_pair_context.js.
const FX_PAIRS_FOR_STRENGTH = Object.entries(OHLCV_PAIR_SYMBOL_MAP)
  .filter(([label]) => label !== 'XAU/USD')
  .map(([label, symbol]) => ({ label, symbol }));

// fetchYahooOhlcv1h + fetchBinancePaxg1h dipindah ke ./_ohlcv_fetch.js (plan G6) —
// dipakai bersama cb-status.js ?section=shock. Perilaku tidak berubah.

async function fetchYahooOhlcvDaily(symbol) {
  // range=1y — PLAN AH memerlukan EMA200 Daily; UI lama tetap memakai slice 30/6 bulan.
  // 6 bulan (posisi dalam range, jarak dari puncak) + bahan cluster S/R;
  // konsumen yang butuh window 30D (stat UI, blok "Daily 30D") slice(-30) sendiri.
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1y`;
  const r = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Accept': 'application/json',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`Yahoo ${symbol} daily HTTP ${r.status}`);
  const json = await r.json();
  const result = json?.chart?.result?.[0];
  if (!result) throw new Error(`No daily chart result for ${symbol}`);
  const timestamps = result.timestamp || [];
  const q = result.indicators?.quote?.[0] || {};
  const candles = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    const vol = q.volume?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    if (isNaN(o) || isNaN(h) || isNaN(l) || isNaN(c)) continue;
    candles.push({ t: timestamps[i], o: +o.toFixed(6), h: +h.toFixed(6), l: +l.toFixed(6), c: +c.toFixed(6), v: Math.round(vol || 0) });
  }
  return candles;
}

function resampleTo4h(candles1h) {
  const bucket = 4 * 3600;
  const map = new Map();
  for (const c of candles1h) {
    const key = Math.floor(c.t / bucket) * bucket;
    if (!map.has(key)) {
      map.set(key, { t: key, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 });
    } else {
      const b = map.get(key);
      b.h = Math.max(b.h, c.h);
      b.l = Math.min(b.l, c.l);
      b.c = c.c;
      b.v += (c.v || 0);
    }
  }
  return [...map.values()].sort((a, b) => a.t - b.t);
}

async function ohlcvSyncHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();

  // Auth: GitHub Actions sends x-cron-secret; Vercel internal cron sends x-vercel-cron
  const isVercelCron = req.headers['x-vercel-cron'] === '1';
  const cronSecret   = req.headers['x-cron-secret'];
  if (!isVercelCron && (!cronSecret || !safeEqual(cronSecret || '', process.env.CRON_SECRET || ''))) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // V-2 (Plan V, 2026-07-20): ohlcv_sync dipicu 2x/jam tanpa saling tahu — GH
  // Actions ohlcv-sync.yml (menit :00) DAN Railway daemon Q-6 (menit :05) —
  // keduanya full fetch Deriv+Yahoo/TwelveData ~15 pair + TA-warm 8 pair, sia-sia
  // karena datanya identik. Window 45 menit: lebih pendek dari interval 60 menit
  // (sync jam berikutnya tetap jalan), lebih panjang dari offset 5 menit antara
  // kedua sumber cron (pemicu kedua pasti ke-dedup).
  const OHLCV_SYNC_DEDUP_WINDOW_MS = 45 * 60 * 1000;
  if (_isCronCallReq(req)) {
    try {
      const lastRunAt = await redisCmd('GET', 'ohlcv_sync:last_run_at');
      if (isCronDedupFresh(lastRunAt, Date.now(), OHLCV_SYNC_DEDUP_WINDOW_MS)) {
        console.log('ohlcv_sync: cron call kedua (last_run_at masih fresh) — skip sync ulang');
        return res.status(200).json({ ok: true, skipped: true, reason: 'cron_dedup', synced_at: lastRunAt });
      }
    } catch(e) { console.warn('ohlcv_sync: cron dedup check gagal (fail-open, tetap sync):', e.message); }
  }

  // Pair sinkronisasi bersifat tetap. Generator thesis Ringkasan dihentikan
  // 2026-10-23, jadi tidak ada lagi pair dinamis dari rekomendasi AI.
  const pairsToSync = [...OHLCV_FIXED_PAIRS];

  // Plan P (2026-07-18): Deriv primary untuk pair FX — dicoba BERURUTAN (bukan
  // paralel per pair, edge case Plan P: "jangan loop 15 pair paralel tanpa jeda dari
  // satu function") sebelum masuk fan-out Yahoo di bawah. GC=F (XAU/USD) ikut Deriv
  // sejak 2026-07-30 (lihat _ohlcv_fetch.js) — mapYahooSymbolToDeriv('GC=F') sekarang
  // truthy, jadi otomatis masuk loop ini seperti pair FX lain. Hasil disimpan per symbol,
  // dikonsumsi loop paralel Yahoo/TwelveData di bawah — pair yang sudah dapat Deriv
  // skip Yahoo sepenuhnya (satu array satu sumber, tidak pernah gabung).
  // Guard budget (Plan P): kalau Deriv down TOTAL, loop sekuensial 7 pair x 2
  // interval x timeout 8s bisa sampai 112s — jauh lewat batas 60s Vercel/55s GH
  // Actions. Berhenti mencoba Deriv untuk pair SISA begitu elapsed lewat ambang,
  // biar masih ada waktu cukup untuk fan-out Yahoo di bawah untuk semua pair.
  const derivPrefetchStart = Date.now();
  const DERIV_PREFETCH_BUDGET_MS = 20000;
  const derivResults = new Map(); // symbol -> { candles1h, candles1d }
  for (const { symbol } of pairsToSync) {
    if (!mapYahooSymbolToDeriv(symbol)) continue; // GC=F — bukan kandidat Deriv
    if (Date.now() - derivPrefetchStart > DERIV_PREFETCH_BUDGET_MS) {
      console.warn(`ohlcv_sync: Deriv prefetch budget habis — sisa pair langsung ke Yahoo`);
      break;
    }
    const entry = { candles1h: null, candles1d: null };
    try { entry.candles1h = await fetchDerivCandles(symbol, '1h', 420); }
    catch (e) { console.warn(`ohlcv_sync: Deriv 1h ${symbol} gagal (${e.message}), fallback Yahoo`); }
    try { entry.candles1d = await fetchDerivCandles(symbol, '1d', 220); }
    catch (e) { console.warn(`ohlcv_sync: Deriv 1d ${symbol} gagal (${e.message}), fallback Yahoo`); }
    derivResults.set(symbol, entry);
  }

  // Fetch all pairs in parallel — individual failures don't block others.
  // M1 (2026-07-18): Yahoo gagal/0 candle -> fallback Twelve Data (no-op kalau
  // TWELVEDATA_API_KEY belum diset — fetchFallbackCandles throw, error asli tetap
  // dilempar lewat catch di bawah, perilaku identik sebelum M1 ada).
  const results = await Promise.allSettled(
    pairsToSync.map(async ({ symbol, label }) => {
      const deriv = derivResults.get(symbol);
      const isDerivPrimary = !!mapYahooSymbolToDeriv(symbol);

      let candles1h, source1h, skip1h = false;
      if (deriv?.candles1h) {
        candles1h = deriv.candles1h; source1h = 'deriv';
        // Volume XAU: Deriv tidak punya volume — tarik terpisah dari Yahoo GC=F dan
        // gabung by-timestamp (field v saja, harga Deriv tidak tersentuh). Lihat
        // catatan lengkap di refreshOhlcvFromYahoo. Sebelum resample ke 4H supaya
        // agregat volume 4H ikut benar.
        if (symbol === 'GC=F') {
          try { candles1h = mergeVolumeByTimestamp(candles1h, await fetchYahooOhlcv1h(symbol)); } catch (e) {}
        }
      } else if (isDerivPrimary) {
        // 2026-08-13 (diskusi user, daun_merah.md Session 313): pair yang MEMANG
        // primary-nya Deriv (14 pair FX + GC=F) TIDAK BOLEH jatuh ke Yahoo/Twelve
        // Data kalau Deriv gagal — candle campur vendor beda skala harga di array
        // yang sama dipakai evaluasi SL/TP auto-entry lebih berisiko daripada cache
        // sedikit basi (lihat insiden basis blowout GC=F & audit AUD/NZD S313).
        // Biarkan cache LAMA (Deriv) apa adanya sampai Deriv pulih — trackDerivHealth
        // di bawah alert Telegram kalau sistemik (bukan hiccup 1 pair).
        skip1h = true;
        source1h = 'skipped_deriv_down';
      } else {
        // AUD/NZD & CHF/JPY: TIDAK ada di Deriv map sama sekali, Yahoo memang
        // primary-nya sendiri (bukan fallback lintas-vendor dari Deriv) — perilaku
        // tidak berubah.
        source1h = 'yahoo';
        try {
          candles1h = await fetchYahooOhlcv1h(symbol);
          if (candles1h.length === 0) throw new Error(`${symbol}: empty candles`);
        } catch (yahooErr) {
          candles1h = await fetchFallbackCandles(symbol, '1h');
          source1h = 'twelvedata';
        }
      }

      const candles4h = skip1h ? null : resampleTo4h(candles1h);

      let candles1d, source1d, skip1d = false;
      if (deriv?.candles1d) {
        candles1d = deriv.candles1d; source1d = 'deriv';
        if (symbol === 'GC=F') {
          try { candles1d = mergeVolumeByTimestamp(candles1d, await fetchYahooOhlcvDaily(symbol)); } catch (e) {}
        }
      } else if (isDerivPrimary) {
        skip1d = true;
        source1d = 'skipped_deriv_down';
      } else {
        source1d = 'yahoo';
        try {
          candles1d = await fetchYahooOhlcvDaily(symbol);
          if (candles1d.length === 0) throw new Error(`${symbol}: empty daily candles`);
        } catch (yahooErr) {
          candles1d = await fetchFallbackCandles(symbol, '1d');
          source1d = 'twelvedata';
        }
      }

      // Store 3 TFs + source tag (diagnosa M1) in parallel — timeframe yang di-skip
      // (skip1h/skip1d) TIDAK ditulis sama sekali, cache lama (TTL 25h) tetap dipakai
      // apa adanya sampai Deriv pulih.
      const writes = [
        redisCmd('SET', `ohlcv:${symbol}:source`, JSON.stringify({ '1h': source1h, '1d': source1d }), 'EX', '90000'),
      ];
      if (!skip1h) {
        writes.push(redisCmd('SET', `ohlcv:${symbol}:1h`, JSON.stringify(candles1h.slice(-420)), 'EX', '90000'));
        writes.push(redisCmd('SET', `ohlcv:${symbol}:4h`, JSON.stringify(candles4h.slice(-110)),  'EX', '90000'));
      }
      if (!skip1d) {
        writes.push(redisCmd('SET', `ohlcv:${symbol}:1d`, JSON.stringify(candles1d.slice(-220)), 'EX', '90000'));
      }
      await Promise.all(writes);

      const n1h = skip1h ? 0 : Math.min(420, candles1h.length);
      const n4h = skip1h ? 0 : Math.min(110, candles4h.length);
      const n1d = skip1d ? 0 : Math.min(220, candles1d.length);
      console.log(`ohlcv_sync: ${label} — 1H:${n1h}(${source1h}) 4H:${n4h} 1D:${n1d}(${source1d})`);
      return { symbol, label, count1h: n1h, count4h: n4h, count1d: n1d, source1h, source1d, skipped: skip1h || skip1d };
    })
  );

  // BUG DITEMUKAN & DIFIX (2026-08-13, Session 313, ketahuan lewat test skenario
  // campuran skip+gagal): sebelumnya `.filter(rejected).map((r,i)=>pairsToSync[i])`
  // memakai index HASIL FILTER, bukan index ASLI di `results`/`pairsToSync` — begitu
  // filter membuang elemen, index-nya bergeser dan symbol yang dilaporkan gagal jadi
  // SALAH (menunjuk pair lain). Selama ini masih ketutupan karena skenario yang
  // pernah diuji cuma "semua gagal" atau "semua sukses" (filter tidak mengubah
  // panjang/urutan relatif index 0..n secara kebetulan) — begitu kebijakan skip
  // pair-Deriv (Session 313) menciptakan skenario CAMPURAN (sebagian fulfilled,
  // sebagian rejected) untuk pertama kali, baru ketahuan. Fix: zip index ASLI dulu
  // SEBELUM filter.
  const zipped = results.map((r, i) => ({ symbol: pairsToSync[i]?.symbol, r }));
  const synced = zipped.filter(z => z.r.status === 'fulfilled').map(z => z.r.value);
  const failed = zipped.filter(z => z.r.status === 'rejected')
    .map(z => ({ symbol: z.symbol, error: z.r.reason?.message }));

  // M1: run ini dianggap "Yahoo down sistemik" kalau TIDAK ADA satu pair pun yang
  // berhasil via Yahoo (semua fallback/gagal) — hindari alert dari hiccup 1 simbol.
  await trackYahooHealth(!synced.some(s => s.source1h === 'yahoo'));

  // 2026-08-13 (Session 313): sama semangat trackYahooHealth di atas — run ini
  // dianggap "Deriv down sistemik" kalau SEMUA pair primary Deriv (14 FX + GC=F)
  // di-skip (bukan cuma 1 pair hiccup). synced-nya sendiri dijamin ADA (skip tidak
  // pernah throw), jadi cek `every` di sini aman dari false-positive kosong.
  const derivPrimarySynced = synced.filter(s => mapYahooSymbolToDeriv(s.symbol));
  await trackDerivHealth(derivPrimarySynced.length > 0 && derivPrimarySynced.every(s => s.source1h === 'skipped_deriv_down'));

  // V-2: tandai "baru saja sync" HANYA kalau run ini benar-benar dapat sesuatu —
  // run yang gagal total tidak boleh menahan pemicu berikutnya (fail-open, biar
  // sync berikutnya tetap coba lagi, bukan didedup gara-gara run yang gagal).
  if (synced.length > 0) {
    try {
      await redisCmd('SET', 'ohlcv_sync:last_run_at', new Date().toISOString(), 'EX', '5400');
    } catch(e) { console.warn('ohlcv_sync: gagal set last_run_at (non-fatal):', e.message); }
  }

  console.log(`ohlcv_sync complete: ${synced.length}/${pairsToSync.length} synced (1H+4H+1D per pair)`);

  // Warm `ta:<symbol>:1d` (RSI/SMA) for synced pairs so Analisa indicators are
  // always available, not just after the TEK tab happens to be opened.
  const host  = req.headers.host || 'financial-feed-app.vercel.app';
  const proto = host.includes('localhost') ? 'http' : 'https';
  await Promise.allSettled(
    pairsToSync.map(({ symbol }) =>
      fetch(`${proto}://${host}/api/correlations?action=ta&symbol=${encodeURIComponent(symbol)}&interval=1d`, {
        headers: { 'x-cron-secret': process.env.CRON_SECRET || '' },
        signal: AbortSignal.timeout(15000),
      }).catch(e => console.warn(`ohlcv_sync: ta warm failed for ${symbol}:`, e.message))
    )
  );

  return res.status(200).json({ ok: true, synced, failed, synced_at: new Date().toISOString() });
}

// ── OHLCV helpers ─────────────────────────────────────────────────────────────

function _macdFull(closes) {
  if (!closes || closes.length < 35) return null;
  const k12 = 2/13, k26 = 2/27, k9 = 2/10;
  const ema12 = new Array(closes.length);
  ema12[11] = closes.slice(0, 12).reduce((a, b) => a + b, 0) / 12;
  for (let i = 12; i < closes.length; i++) ema12[i] = closes[i] * k12 + ema12[i-1] * (1-k12);
  const ema26 = new Array(closes.length);
  ema26[25] = closes.slice(0, 26).reduce((a, b) => a + b, 0) / 26;
  for (let i = 26; i < closes.length; i++) ema26[i] = closes[i] * k26 + ema26[i-1] * (1-k26);
  const macdLine = [];
  for (let i = 25; i < closes.length; i++) macdLine.push(ema12[i] - ema26[i]);
  if (macdLine.length < 9) return null;
  let sig = macdLine.slice(0, 9).reduce((a, b) => a + b, 0) / 9;
  for (let i = 9; i < macdLine.length; i++) sig = macdLine[i] * k9 + sig * (1-k9);
  const last = macdLine[macdLine.length - 1];
  return { macd: last, signal: sig, histogram: last - sig };
}

function _atr14h1(candles) {
  if (!candles || candles.length < 15) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const { h, l } = candles[i], pc = candles[i-1].c;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  return trs.slice(-14).reduce((a, b) => a + b, 0) / Math.min(14, trs.length);
}

// ── OHLCV Read — structured metrics for Analisa tab ──────────────────────────

// 5-bar pivot detection: candle i is a swing high if its high is strictly higher
// than the `lookback` candles on each side. Returns the `keep` most recent swings of each type.
function _findSwings(candles, lookback = 2, keep = 2) {
  if (!candles || candles.length < (lookback * 2 + 1)) return { swing_highs: [], swing_lows: [], last_swing_high: null, last_swing_low: null };
  const highs = [], lows = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    let isHigh = true, isLow = true;
    for (let j = 1; j <= lookback; j++) {
      if (candles[i].h < candles[i - j].h || candles[i].h <= candles[i + j].h) isHigh = false;
      if (candles[i].l > candles[i - j].l || candles[i].l >= candles[i + j].l) isLow  = false;
    }
    if (isHigh) highs.push({ price: candles[i].h, t: candles[i].t });
    if (isLow)  lows.push({ price: candles[i].l,  t: candles[i].t });
  }
  // Keep the N most recent of each (already sorted oldest→newest, so slice(-keep))
  const swingHighs = highs.slice(-keep);
  const swingLows  = lows.slice(-keep);
  return {
    swing_highs:     swingHighs,
    swing_lows:      swingLows,
    last_swing_high: swingHighs.length > 0 ? swingHighs[swingHighs.length - 1] : null,
    last_swing_low:  swingLows.length  > 0 ? swingLows[swingLows.length   - 1] : null,
  };
}

// ── Struktur teknikal untuk AI Analisa (semua pure function — dites di test/admin/ta_struct.test.js) ──

// Klasifikasi market structure dari 2 swing high + 2 swing low terakhir H4:
// HH+HL = bullish, LH+LL = bearish, selain itu mixed/range. BOS = close terakhir
// menembus swing terakhir (sinyal struktur berubah, bukan sekadar range).
function _classifyStructure(swingHighs, swingLows, lastClose, dec) {
  if (!Array.isArray(swingHighs) || !Array.isArray(swingLows) || swingHighs.length < 2 || swingLows.length < 2 || typeof lastClose !== 'number') return null;
  const f = n => n.toFixed(dec);
  const [hOld, hNew] = swingHighs.slice(-2);
  const [lOld, lNew] = swingLows.slice(-2);
  let label;
  if (hNew.price > hOld.price && lNew.price > lOld.price)      label = 'Bullish (HH + HL)';
  else if (hNew.price < hOld.price && lNew.price < lOld.price) label = 'Bearish (LH + LL)';
  else                                                         label = 'Mixed/Range (swing tidak searah)';
  let bos = null;
  if (lastClose > hNew.price)      bos = `close terakhir ${f(lastClose)} menembus DI ATAS swing high terakhir ${f(hNew.price)} (break of structure bullish)`;
  else if (lastClose < lNew.price) bos = `close terakhir ${f(lastClose)} menembus DI BAWAH swing low terakhir ${f(lNew.price)} (break of structure bearish)`;
  return {
    label,
    detail: `swing high ${f(hOld.price)} → ${f(hNew.price)}, swing low ${f(lOld.price)} → ${f(lNew.price)}`,
    bos,
  };
}

// Cluster level S/R dari pivot Daily (window penuh, ~6 bulan) + swing 4H.
// Level berdekatan (≤ tolerance) digabung; kekuatan diukur dari jumlah candle Daily
// yang high/low-nya menyentuh area itu. Return max 3 resistance + 3 support terkuat.
function _clusterSrLevels(dailyCandles, swings4h, nowPrice, tolerance, dec) {
  if (!Array.isArray(dailyCandles) || dailyCandles.length < 10 || typeof nowPrice !== 'number' || !(tolerance > 0)) return null;
  const dSw = _findSwings(dailyCandles, 2, 100);
  const candidates = [
    ...dSw.swing_highs.map(s => s.price),
    ...dSw.swing_lows.map(s => s.price),
    ...(swings4h?.swing_highs || []).map(s => s.price),
    ...(swings4h?.swing_lows  || []).map(s => s.price),
  ].filter(p => typeof p === 'number' && !isNaN(p)).sort((a, b) => a - b);
  if (candidates.length === 0) return null;
  const clusters = [];
  for (const p of candidates) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(p - last.sum / last.n) <= tolerance) { last.sum += p; last.n++; }
    else clusters.push({ sum: p, n: 1 });
  }
  const levels = clusters.map(cl => {
    const center = cl.sum / cl.n;
    let touches = 0;
    for (const c of dailyCandles) {
      if (Math.abs(c.h - center) <= tolerance || Math.abs(c.l - center) <= tolerance) touches++;
    }
    return { price: +center.toFixed(dec), touches };
  });
  const strongest = arr => {
    const pick = [...arr]
      .sort((a, b) => b.touches - a.touches || Math.abs(a.price - nowPrice) - Math.abs(b.price - nowPrice))
      .slice(0, 3);
    // Cluster TERDEKAT ke harga wajib ikut — top-3 by sentuhan bisa semuanya zona lama
    // ratusan pip jauhnya (bagus untuk TP, tapi entry/SL butuh struktur immediate).
    const nearest = [...arr].sort((a, b) => Math.abs(a.price - nowPrice) - Math.abs(b.price - nowPrice))[0];
    if (nearest && !pick.includes(nearest)) pick[pick.length - 1] = nearest;
    return pick;
  };
  const above = strongest(levels.filter(l => l.price >= nowPrice)).sort((a, b) => a.price - b.price);
  const below = strongest(levels.filter(l => l.price <  nowPrice)).sort((a, b) => b.price - a.price);
  if (above.length === 0 && below.length === 0) return null;
  return { above, below };
}

// Fibonacci retracement dari leg dominan 4H (10 hari): ekstrem tertinggi & terendah
// window, arah leg dari urutan waktunya (low duluan = leg naik).
function _fibLevels(c4h, dec) {
  if (!Array.isArray(c4h) || c4h.length < 10) return null;
  let hiIdx = 0, loIdx = 0;
  c4h.forEach((c, i) => {
    if (c.h > c4h[hiIdx].h) hiIdx = i;
    if (c.l < c4h[loIdx].l) loIdx = i;
  });
  const hi = c4h[hiIdx].h, lo = c4h[loIdx].l;
  if (!(hi > lo)) return null;
  const up = loIdx < hiIdx;
  const range = hi - lo;
  const lvl = r => +(up ? hi - range * r : lo + range * r).toFixed(dec);
  return {
    direction:  up ? 'naik' : 'turun',
    swing_low:  +lo.toFixed(dec),
    swing_high: +hi.toFixed(dec),
    f382: lvl(0.382), f500: lvl(0.5), f618: lvl(0.618),
  };
}

// Pivot point klasik dari candle daily terakhir yang sudah selesai.
function _dailyPivots(prevDay, dec) {
  if (!prevDay || [prevDay.h, prevDay.l, prevDay.c].some(v => typeof v !== 'number' || isNaN(v))) return null;
  const { h, l, c } = prevDay;
  const p = (h + l + c) / 3;
  return {
    p:  +p.toFixed(dec),
    r1: +(2 * p - l).toFixed(dec), s1: +(2 * p - h).toFixed(dec),
    r2: +(p + (h - l)).toFixed(dec), s2: +(p - (h - l)).toFixed(dec),
  };
}

// High/low minggu lalu (minggu kalender Senin-start UTC) dari candle daily.
function _prevWeekHighLow(dailyCandles, dec) {
  if (!Array.isArray(dailyCandles) || dailyCandles.length < 6) return null;
  const weekIdx = t => Math.floor((Math.floor(t / 86400) + 3) / 7); // epoch Kamis → +3 = minggu mulai Senin
  const curWeek = weekIdx(dailyCandles[dailyCandles.length - 1].t);
  const prev = dailyCandles.filter(c => weekIdx(c.t) === curWeek - 1);
  if (prev.length === 0) return null;
  return {
    high: +Math.max(...prev.map(c => c.h)).toFixed(dec),
    low:  +Math.min(...prev.map(c => c.l)).toFixed(dec),
  };
}

// Deteksi pola candlestick klasik pada `count` candle terakhir: engulfing,
// pin bar (hammer/shooting star), inside bar, doji. Deterministik dari OHLC —
// AI tinggal memakai label, tidak menebak pola sendiri.
function _detectCandlePatterns(candles, count, dec) {
  if (!Array.isArray(candles) || candles.length < 2) return [];
  const out = [];
  const n = candles.length;
  for (let k = Math.max(1, n - count); k < n; k++) {
    const c = candles[k], p = candles[k - 1];
    const body = Math.abs(c.c - c.o), range = c.h - c.l;
    if (!(range > 0)) continue;
    const upper = c.h - Math.max(c.c, c.o), lower = Math.min(c.c, c.o) - c.l;
    const pBody = Math.abs(p.c - p.o);
    const labels = [];
    if (pBody > 0 && body > pBody && c.c > c.o && p.c < p.o && c.c >= Math.max(p.o, p.c) && c.o <= Math.min(p.o, p.c)) labels.push('Bullish Engulfing');
    if (pBody > 0 && body > pBody && c.c < c.o && p.c > p.o && c.o >= Math.max(p.o, p.c) && c.c <= Math.min(p.o, p.c)) labels.push('Bearish Engulfing');
    if (body > 0 && lower >= body * 2 && upper <= body * 0.8) labels.push('Pin Bar bawah (rejection ke atas)');
    if (body > 0 && upper >= body * 2 && lower <= body * 0.8) labels.push('Pin Bar atas (rejection ke bawah)');
    if (c.h < p.h && c.l > p.l) labels.push('Inside Bar');
    if (body <= range * 0.1) labels.push('Doji');
    const isLast = k === n - 1;
    for (const label of labels) out.push({ t: c.t, label, close: +c.c.toFixed(dec), running: isLast });
  }
  return out;
}

// RSI-14 Wilder dari deret close. Return null kalau data kurang.
function _rsi14(closes) {
  if (!Array.isArray(closes) || closes.length < 15) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= 14; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  gain /= 14; loss /= 14;
  for (let i = 15; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * 13 + Math.max(d, 0)) / 14;
    loss = (loss * 13 + Math.max(-d, 0)) / 14;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

// On-demand fresh OHLCV pull for the Analisa tab. ohlcv_sync (cron) only runs ~1x/day on
// the Vercel Hobby plan, so the Redis snapshot it writes can be hours stale. This runs when
// a user opens/refreshes a pair so candles are near real-time. Throttled per-symbol via Redis
// (ohlcv_fresh:<symbol>) so rapid refreshes / multiple clients don't hammer Yahoo. Writes the
// same ohlcv:<symbol>:* keys the sync cron uses, keeping the snapshot warm for
// ohlcv_analyze / ohlcv_dashboard too. Per-timeframe allSettled so a transient daily failure
// doesn't throw away a good 1H fetch. Returns true if anything was refreshed.
const OHLCV_FRESH_THROTTLE = 90; // seconds — within this window, reads reuse the just-written snapshot

async function refreshOhlcvFromYahoo(symbol) {
  // Skip if this symbol was refreshed within the throttle window (another read/client did it).
  try {
    if (await redisCmd('GET', `ohlcv_fresh:${symbol}`)) return false;
  } catch (e) { /* throttle check best-effort — fall through to fetch */ }

  // Plan P (2026-07-18): Deriv primary untuk pair FX — dicoba dulu SEBELUM Yahoo.
  // GC=F (XAU/USD) ikut Deriv sejak 2026-07-30 (lihat catatan REVISI di _ohlcv_fetch.js).
  // REVISI 2026-08-13 (Session 313): gagal Deriv untuk pair `derivEligible` TIDAK LAGI
  // fallback ke Yahoo/TwelveData (lihat catatan di bawah, dekat `need1h`/`need1d`) —
  // cache lama dibiarkan, bukan diganti vendor lain.
  const derivEligible = !!mapYahooSymbolToDeriv(symbol);
  let candles1h = null, source1h = null, candles1d = null, source1d = null;
  if (derivEligible) {
    const [rd1h, rd1d] = await Promise.allSettled([
      fetchDerivCandles(symbol, '1h', 420),
      fetchDerivCandles(symbol, '1d', 220),
    ]);
    if (rd1h.status === 'fulfilled') { candles1h = rd1h.value; source1h = 'deriv'; }
    else console.warn(`refreshOhlcvFromYahoo: Deriv 1h ${symbol} gagal (${rd1h.reason?.message}), fallback Yahoo`);
    if (rd1d.status === 'fulfilled') { candles1d = rd1d.value; source1d = 'deriv'; }
    else console.warn(`refreshOhlcvFromYahoo: Deriv 1d ${symbol} gagal (${rd1d.reason?.message}), fallback Yahoo`);
  }

  // Volume XAU (diskusi user 2026-07-30, lanjutan migrasi Deriv di atas): Deriv
  // frxXAUUSD tidak punya volume sama sekali (v:0) — satu-satunya sumber volume
  // riil gold adalah Yahoo GC=F futures (dipakai `computeOhlcvMetrics`/market-digest.js
  // untuk anotasi "Volume avg/Today [HIGH/low]"). Harga tetap dari Deriv (spot, alasan
  // migrasi di atas) — HANYA field v yang ditarik dari Yahoo dan digabung by-timestamp
  // (`mergeVolumeByTimestamp`), o/h/l/c Deriv tidak pernah tersentuh. Ini BUKAN
  // pelanggaran aturan anti-campur-sumber Plan P-3 di bawah (itu soal harga candle,
  // bukan volume — volume orthogonal, tidak dipakai untuk level SL/TP/zona apa pun).
  // Best-effort: gagal = candle Deriv tetap v:0 (graceful, sama seperti FX yang memang
  // tidak pernah punya volume — konsumen sudah guard `v > 0`).
  if (symbol === 'GC=F') {
    if (candles1h) {
      try { candles1h = mergeVolumeByTimestamp(candles1h, await fetchYahooOhlcv1h(symbol)); } catch (e) {}
    }
    if (candles1d) {
      try { candles1d = mergeVolumeByTimestamp(candles1d, await fetchYahooOhlcvDaily(symbol)); } catch (e) {}
    }
  }

  // Aturan anti-campur-sumber (Plan P-3): hanya minta Yahoo untuk interval yang BELUM
  // didapat dari Deriv — satu array candle HARUS dari satu sumber, tidak pernah gabung.
  //
  // 2026-08-13 (diskusi user, daun_merah.md Session 313): kalau pair-nya MEMANG
  // primary-nya Deriv (`derivEligible`) tapi Deriv-nya gagal, JANGAN fallback ke
  // Yahoo/Twelve Data di sini juga — endpoint on-demand ini menulis key Redis
  // (`ohlcv:<symbol>:1h`) yang SAMA dipakai `_evaluateSetups` untuk SL/TP auto-entry,
  // jadi risikonya identik dengan ohlcvSyncHandler (campur skala harga vendor beda
  // di array yang sama). Cache lama (Deriv) dibiarkan apa adanya, bukan ditimpa.
  const need1h = !candles1h && !derivEligible, need1d = !candles1d && !derivEligible;
  const [r1h, r1d] = await Promise.allSettled([
    need1h ? fetchYahooOhlcv1h(symbol) : Promise.resolve(null),
    need1d ? fetchYahooOhlcvDaily(symbol) : Promise.resolve(null),
  ]);

  // M1: kalau Yahoo gagal/0 candle di jalur on-demand ini, coba Twelve Data sebelum
  // menyerah — no-op (tetap reject) kalau TWELVEDATA_API_KEY belum diset.
  if (need1h) {
    candles1h = (r1h.status === 'fulfilled' && r1h.value?.length) ? r1h.value : null;
    source1h = candles1h ? 'yahoo' : null;
    if (!candles1h) {
      try { candles1h = await fetchFallbackCandles(symbol, '1h'); source1h = 'twelvedata'; } catch (e) {}
    }
  }
  if (need1d) {
    candles1d = (r1d.status === 'fulfilled' && r1d.value?.length) ? r1d.value : null;
    source1d = candles1d ? 'yahoo' : null;
    if (!candles1d) {
      try { candles1d = await fetchFallbackCandles(symbol, '1d'); source1d = 'twelvedata'; } catch (e) {}
    }
  }

  const writes = [];
  if (candles1h) {
    const candles4h = resampleTo4h(candles1h);
    writes.push(redisCmd('SET', `ohlcv:${symbol}:1h`, JSON.stringify(candles1h.slice(-420)), 'EX', '90000'));
    writes.push(redisCmd('SET', `ohlcv:${symbol}:4h`, JSON.stringify(candles4h.slice(-110)),  'EX', '90000'));
  }
  if (candles1d) {
    writes.push(redisCmd('SET', `ohlcv:${symbol}:1d`, JSON.stringify(candles1d.slice(-220)), 'EX', '90000'));
  }
  if (candles1h || candles1d) {
    writes.push(redisCmd('SET', `ohlcv:${symbol}:source`, JSON.stringify({
      '1h': source1h || (derivEligible ? 'skipped_deriv_down' : 'yahoo'),
      '1d': source1d || (derivEligible ? 'skipped_deriv_down' : 'yahoo'),
    }), 'EX', '90000'));
  }
  if (writes.length === 0) {
    // Arm a short throttle so a Yahoo outage doesn't make every read pay the full fetch timeout —
    // reads within 30s skip the retry and serve the last snapshot immediately.
    try { await redisCmd('SET', `ohlcv_fresh:${symbol}`, '0', 'EX', '30'); } catch (e) {}
    const reason = derivEligible
      ? 'Deriv gagal, tidak di-fallback ke vendor lain (kebijakan Session 313) — cache lama tetap dipakai'
      : `Yahoo fetch failed (1h: ${r1h.reason?.message || 'ok'}, 1d: ${r1d.reason?.message || 'ok'})`;
    throw new Error(`${symbol}: ${reason}`);
  }
  // Only arm the throttle once we've actually written fresh candles.
  writes.push(redisCmd('SET', `ohlcv_fresh:${symbol}`, '1', 'EX', String(OHLCV_FRESH_THROTTLE)));
  await Promise.all(writes);
  return true;
}

function parseOhlcvCache(raw, key, arrayOnly = false) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return arrayOnly && !Array.isArray(parsed) ? null : parsed;
  } catch (e) {
    console.warn(`ohlcv: cache ${key} korup, diabaikan:`, e.message);
    return null;
  }
}

async function loadOhlcvData(symbol, label) {
  // Pull fresh candles from Yahoo on read (throttled) so the Analisa tab is near real-time
  // instead of bound to the ~daily sync cron. If Yahoo is down we fall through to the last
  // snapshot — the candle-age badge in the UI will flag the staleness.
  try {
    await refreshOhlcvFromYahoo(symbol);
  } catch (e) {
    console.warn(`ohlcv_read: fresh fetch failed for ${symbol}, using snapshot:`, e.message);
  }

  const [raw1h, raw4h, raw1d, rawTa] = await Promise.all([
    redisCmd('GET', `ohlcv:${symbol}:1h`),
    redisCmd('GET', `ohlcv:${symbol}:4h`),
    redisCmd('GET', `ohlcv:${symbol}:1d`),
    redisCmd('GET', `ta:${symbol}:1d`),
  ]);

  // Redis adalah cache, bukan sumber kebenaran. Satu value korup tidak boleh
  // menggagalkan seluruh kartu Analisa atau mencegah jalur display fallback.
  const c1hCached = parseOhlcvCache(raw1h, `ohlcv:${symbol}:1h`, true);
  const c4hCached = parseOhlcvCache(raw4h, `ohlcv:${symbol}:4h`, true);
  const c1dCached = parseOhlcvCache(raw1d, `ohlcv:${symbol}:1d`, true);
  const taCached = parseOhlcvCache(rawTa, `ta:${symbol}:1d`);
  const input = {
    symbol, label,
    c1h:     c1hCached,
    // H4 adalah turunan deterministik H1. Bila key H4 hilang tetapi H1 sehat,
    // bentuk ulang dari snapshot Deriv yang sama, bukan ganti vendor tampilan.
    c4h:     c4hCached || (c1hCached?.length ? resampleTo4h(c1hCached) : null),
    c1dFull: c1dCached,
    ta:      taCached,
  };
  let data = computeOhlcvMetrics(input);

  // Sumber spot Deriv adalah satu-satunya sumber yang BOLEH masuk snapshot
  // evaluator. Namun bila snapshot itu kosong/terlalu pendek, kartu Analisa publik
  // tidak perlu menjadi blank: ambil Twelve Data secara terpisah untuk tampilan.
  // Tidak ada satu pun hasil di bawah yang ditulis ke `ohlcv:<symbol>:*`, sehingga
  // auto-entry tetap menahan diri saat Deriv bermasalah (kebijakan Session 313).
  const needDisplayH1 = !data.h1.available;
  const needDisplayH4 = !data.h4.available;
  const needDisplay1h = needDisplayH1 || needDisplayH4;
  const needDisplay1d = !data.d1.available;
  if ((needDisplay1h || needDisplay1d) && mapYahooSymbolToDeriv(symbol)) {
    const [fallback1h, fallback1d] = await Promise.allSettled([
      needDisplay1h ? getDisplayFallbackCandles(symbol, '1h') : Promise.resolve(null),
      needDisplay1d ? getDisplayFallbackCandles(symbol, '1d') : Promise.resolve(null),
    ]);
    const display1h = fallback1h.status === 'fulfilled' ? fallback1h.value : input.c1h;
    const display1d = fallback1d.status === 'fulfilled' ? fallback1d.value : input.c1dFull;
    if ((needDisplay1h && Array.isArray(display1h) && display1h.length) || (needDisplay1d && Array.isArray(display1d) && display1d.length)) {
      data = computeOhlcvMetrics({
        ...input,
        c1h: display1h,
        c4h: (needDisplayH4 && Array.isArray(display1h) && display1h.length) ? resampleTo4h(display1h) : input.c4h,
        c1dFull: display1d,
      });
      data.display_source = {
        ...(needDisplayH1 && fallback1h.status === 'fulfilled' ? { h1: 'Twelve Data (tampilan)' } : {}),
        ...(needDisplayH4 && fallback1h.status === 'fulfilled' ? { h4: 'Twelve Data (tampilan)' } : {}),
        ...(needDisplay1d && fallback1d.status === 'fulfilled' ? { d1: 'Twelve Data (tampilan)' } : {}),
      };
    }
  }
  // Input internal PLAN AH sengaja non-enumerable: handler auto dapat membangun
  // shadow deterministik dari candle primary, tetapi payload OHLCV publik dan prompt
  // lama tidak membengkak/berubah. Display fallback lintas-provider tidak masuk sini.
  Object.defineProperty(data, '_entry_optimization_inputs', {
    value: {
      candles1h: input.c1h || [],
      candles4h: input.c4h || [],
      candles1d: input.c1dFull || [],
    },
    enumerable: false,
  });
  return data;
}

// Perakitan metrik murni dari candle mentah — dipisah dari I/O Redis/Yahoo supaya bisa
// diuji end-to-end tanpa infra (test/admin/ta_struct.test.js + scripts smoke test).
function computeOhlcvMetrics({ symbol, label, c1h, c4h, c1dFull, ta }) {
  const isXau = symbol === 'GC=F';
  const isJpy = symbol.includes('JPY');
  const dec   = isXau ? 2 : isJpy ? 3 : 5;
  const c1d   = c1dFull ? c1dFull.slice(-30) : null;    // stat "Daily 30D" (UI + blok lama) tetap 30 bar
  const out   = { symbol, label, dec, is_xau: isXau, loaded_at: new Date().toISOString() };

  // Indicators (RSI/SMA from correlations TA cache — may be null if TEK tab never loaded)
  if (ta && ta.rsi_14 != null) {
    const rsi = ta.rsi_14;
    const rsiLabel = rsi >= 70 ? 'Overbought' : rsi <= 30 ? 'Oversold' : rsi >= 55 ? 'Bullish' : rsi <= 45 ? 'Bearish' : 'Neutral';
    out.indicators = {
      available:      true,
      rsi_14:         rsi,
      rsi_label:      rsiLabel,
      sma_50:         ta.sma_50   != null ? +ta.sma_50.toFixed(dec)  : null,
      sma_200:        ta.sma_200  != null ? +ta.sma_200.toFixed(dec) : null,
      vs_sma50:       ta.price_vs_sma50  || null,
      vs_sma200:      ta.price_vs_sma200 || null,
      computed_at:    ta.computed_at || null,
    };
  } else {
    out.indicators = { available: false };
  }
  const tp   = (a, b) => (b - a) / a * 100;

  // Daily
  if (c1d && c1d.length >= 5) {
    const hi = Math.max(...c1d.map(c => c.h)), lo = Math.min(...c1d.map(c => c.l));
    const curr = c1d[c1d.length - 1].c, chg = +tp(c1d[0].o, curr).toFixed(2);
    const half = Math.floor(c1d.length / 2);
    const avgO = c1d.slice(0, half).reduce((s,c) => s+c.c, 0) / half;
    const avgN = c1d.slice(half).reduce((s,c) => s+c.c, 0) / (c1d.length - half);
    const t = tp(avgO, avgN);
    const trend = t > 0.3 ? 'Uptrend' : t < -0.3 ? 'Downtrend' : 'Sideways';
    const topR  = [...c1d].sort((a,b) => b.h - a.h).slice(0,2).map(c => +c.h.toFixed(dec));
    const botS  = [...c1d].sort((a,b) => a.l - b.l).slice(0,2).map(c => +c.l.toFixed(dec));
    let vol = null;
    if (isXau) {
      const vArr = c1d.map(c => c.v).filter(v => v > 0);
      if (vArr.length > 3) {
        const vAvg = Math.round(vArr.reduce((s,v) => s+v, 0) / vArr.length);
        const vLast = c1d[c1d.length - 1].v;
        vol = { avg: vAvg, last: vLast, status: vLast > vAvg * 1.5 ? 'HIGH' : vLast < vAvg * 0.7 ? 'low' : 'Normal' };
      }
    }
    out.d1 = { available: true, high: +hi.toFixed(dec), low: +lo.toFixed(dec), current: +curr.toFixed(dec), change_pct: chg, trend, resistance: topR, support: botS, vol };
  } else { out.d1 = { available: false }; }

  // 4H
  if (c4h && c4h.length >= 6) {
    const hi = Math.max(...c4h.map(c => c.h)), lo = Math.min(...c4h.map(c => c.l));
    const curr = c4h[c4h.length - 1].c, chg = +tp(c4h[0].o, curr).toFixed(2);
    const n = Math.max(1, c4h.length - 10);
    const avgO = c4h.slice(0, n).reduce((s,c) => s+c.c, 0) / n;
    const avgN = c4h.slice(-10).reduce((s,c) => s+c.c, 0) / 10;
    const t = tp(avgO, avgN);
    const trend = t > 0.15 ? 'Uptrend' : t < -0.15 ? 'Downtrend' : 'Sideways';
    const swings = _findSwings(c4h, 2, 4);
    out.h4 = {
      available: true, high: +hi.toFixed(dec), low: +lo.toFixed(dec), current: +curr.toFixed(dec), change_pct: chg, trend,
      // Legacy single-swing fields (backwards compat with UI table)
      swing_high: swings.last_swing_high ? { price: +swings.last_swing_high.price.toFixed(dec), t: swings.last_swing_high.t } : null,
      swing_low:  swings.last_swing_low  ? { price: +swings.last_swing_low.price.toFixed(dec),  t: swings.last_swing_low.t  } : null,
      // Extended: up-to-4 swing highs & lows for AI entry/SL/TP precision + struktur HH/HL
      swing_highs: swings.swing_highs.map(s => ({ price: +s.price.toFixed(dec), t: s.t })),
      swing_lows:  swings.swing_lows.map(s  => ({ price: +s.price.toFixed(dec), t: s.t  })),
      // Raw 12 candle terakhir untuk pembacaan pola oleh AI (grounded, bukan menebak)
      candles12: c4h.slice(-12),
    };
  } else { out.h4 = { available: false }; }

  // 1H
  if (c1h && c1h.length >= 6) {
    const c120 = c1h.slice(-120), c24 = c1h.slice(-24);
    const hi = Math.max(...c120.map(c => c.h)), lo = Math.min(...c120.map(c => c.l));
    const curr = c120[c120.length - 1].c, chg = +tp(c120[0].o, curr).toFixed(2);
    const older = c120.slice(0, Math.max(1, c120.length - 24));
    const avgO = older.reduce((s,c) => s+c.c, 0) / older.length;
    const avgN = c24.reduce((s,c) => s+c.c, 0) / c24.length;
    const t = tp(avgO, avgN);
    const trend = t > 0.08 ? 'Uptrend' : t < -0.08 ? 'Downtrend' : 'Sideways';
    let volAvg = 0;
    if (isXau) {
      const vArr = c120.map(c => c.v).filter(v => v > 0);
      volAvg = vArr.length ? Math.round(vArr.reduce((s,v) => s+v, 0) / vArr.length) : 0;
    }
    out.h1 = { available: true, high: +hi.toFixed(dec), low: +lo.toFixed(dec), current: +curr.toFixed(dec), change_pct: chg, trend, candles24: c24, vol_avg: volAvg };
  } else { out.h1 = { available: false }; }

  // 4.0b: surface actual candle age, not just server read time — loaded_at is when THIS
  // request ran, not when ohlcv_sync last wrote data. If the cron stalls, candles can be
  // ~25h stale while loaded_at still reads "now", giving a false impression of freshness.
  out.last_candle_t = (c1h && c1h.length) ? c1h[c1h.length - 1].t : null;

  // MACD from H4 candles (EMA 12/26/9) — needs 35+ bars
  if (c4h && c4h.length >= 35) {
    const m = _macdFull(c4h.map(c => c.c));
    if (m) {
      const histUp = m.histogram > 0, macdUp = m.macd > 0;
      const status = histUp && macdUp ? 'Bullish' : !histUp && !macdUp ? 'Bearish' : histUp ? 'Recovering' : 'Weakening';
      out.macd = {
        available: true,
        macd:      +m.macd.toFixed(dec + 2),
        signal:    +m.signal.toFixed(dec + 2),
        histogram: +m.histogram.toFixed(dec + 2),
        status,
      };
    }
  }
  if (!out.macd) out.macd = { available: false };

  // ATR-14 from H1 candles (14-hour rolling volatility)
  if (c1h && c1h.length >= 15) {
    const atrVal = _atr14h1(c1h);
    if (atrVal != null) {
      const pipSize = isJpy ? 0.01 : isXau ? null : 0.0001;
      out.atr = {
        available: true,
        atr_h1:   +atrVal.toFixed(dec),
        atr_pips: pipSize ? Math.round(atrVal / pipSize) : null,
      };
    }
  }
  if (!out.atr) out.atr = { available: false };

  // ── Struktur tambahan untuk AI Analisa (semua guarded — data lama/klien tanpa
  // field ini tetap jalan; buildOhlcvText juga guard per-blok) ─────────────────

  // Konteks 6 bulan: posisi harga dalam range panjang — anchor yang selama ini
  // hilang (AI cuma tahu 30 hari, tidak bisa bilang "di puncak 6 bulan").
  const nowP = out.h1?.available ? out.h1.current : (out.d1?.available ? out.d1.current : null);
  const atrD = c1dFull && c1dFull.length >= 15 ? _atr14h1(c1dFull) : null;
  if (c1dFull && c1dFull.length >= 40 && typeof nowP === 'number') {
    const hi6 = Math.max(...c1dFull.map(c => c.h));
    const lo6 = Math.min(...c1dFull.map(c => c.l));
    const chg6 = +((nowP - c1dFull[0].o) / c1dFull[0].o * 100).toFixed(2);
    out.d1_ext = {
      available: true,
      high_6m: +hi6.toFixed(dec), low_6m: +lo6.toFixed(dec),
      pos_pct: hi6 > lo6 ? Math.round((nowP - lo6) / (hi6 - lo6) * 100) : null,
      chg_6m_pct: chg6,
      dist_high_pct: +((nowP - hi6) / hi6 * 100).toFixed(2),
      atr_d: atrD != null ? +atrD.toFixed(dec) : null,
      bars: c1dFull.length,
    };
  } else { out.d1_ext = { available: false }; }

  // Market structure H4 (HH/HL vs LH/LL + BOS)
  const h4LastClose = (c4h && c4h.length) ? c4h[c4h.length - 1].c : null;
  const struct = out.h4?.available ? _classifyStructure(out.h4.swing_highs, out.h4.swing_lows, h4LastClose, dec) : null;
  out.structure = struct ? { available: true, ...struct } : { available: false };

  // Cluster S/R (pivot Daily 6 bulan + swing H4, kekuatan = jumlah sentuhan Daily)
  const tol = atrD != null ? atrD * 0.35 : (typeof nowP === 'number' ? nowP * 0.0015 : null);
  const sr = (c1dFull && typeof nowP === 'number' && tol) ? _clusterSrLevels(c1dFull, out.h4?.available ? out.h4 : null, nowP, tol, dec) : null;
  out.sr_levels = sr ? { available: true, ...sr } : { available: false };

  // Fibonacci retracement leg dominan 4H
  const fib = _fibLevels(c4h, dec);
  out.fib = fib ? { available: true, ...fib } : { available: false };

  // Pivot harian klasik + prev day/week H-L. Bar daily terakhir umumnya masih
  // berjalan (hari ini) — bar "kemarin" yang sudah close ada di index len-2.
  if (c1dFull && c1dFull.length >= 3) {
    const prevDay = c1dFull[c1dFull.length - 2];
    const piv = _dailyPivots(prevDay, dec);
    out.ref_levels = {
      available: true,
      pivots: piv,
      prev_day:  { high: +prevDay.h.toFixed(dec), low: +prevDay.l.toFixed(dec), close: +prevDay.c.toFixed(dec) },
      prev_week: _prevWeekHighLow(c1dFull, dec),
    };
  } else { out.ref_levels = { available: false }; }

  // Pola candlestick terdeteksi (H4 3 terakhir, Daily 2 terakhir)
  const patH4 = c4h ? _detectCandlePatterns(c4h, 3, dec) : [];
  const patD1 = c1dFull ? _detectCandlePatterns(c1dFull, 2, dec) : [];
  out.patterns = (patH4.length || patD1.length) ? { available: true, h4: patH4, d1: patD1 } : { available: false };

  // RSI-14 H4 (timing entry — pelengkap RSI Daily dari cache TA)
  if (c4h && c4h.length >= 18) {
    const closes = c4h.map(c => c.c);
    const rsiNow  = _rsi14(closes);
    const rsiPrev = _rsi14(closes.slice(0, -3));
    if (rsiNow != null) {
      out.rsi_h4 = {
        available: true,
        value: +rsiNow.toFixed(1),
        direction: rsiPrev != null ? (rsiNow > rsiPrev + 1 ? 'naik' : rsiNow < rsiPrev - 1 ? 'turun' : 'datar') : null,
      };
    }
  }
  if (!out.rsi_h4) out.rsi_h4 = { available: false };

  return out;
}

function buildOhlcvText(data) {
  const { label, dec, is_xau, d1, h4, h1 } = data;
  const f = n => n.toFixed(dec);
  const fmtWib = ts => {
    const d = new Date((ts + 7 * 3600) * 1000);
    return `${String(d.getUTCMonth()+1).padStart(2,'0')}/${String(d.getUTCDate()).padStart(2,'0')} ${String(d.getUTCHours()).padStart(2,'0')}WIB`;
  };
  const lines = [`${label} MULTI-TIMEFRAME`];
  if (d1.available) {
    lines.push(`[Daily 30D] Range: ${f(d1.low)}–${f(d1.high)} | Trend: ${d1.trend} | 30D: ${d1.change_pct >= 0 ? '+' : ''}${d1.change_pct}%`);
    lines.push(`  Resistance: ${d1.resistance.map(f).join(', ')} | Support: ${d1.support.map(f).join(', ')}`);
    if (is_xau && d1.vol) lines.push(`  Volume avg: ${(d1.vol.avg/1000).toFixed(0)}K | Today: ${(d1.vol.last/1000).toFixed(0)}K [${d1.vol.status}]`);
  }
  if (h4.available) {
    lines.push(`[4H 10D] Range: ${f(h4.low)}–${f(h4.high)} | Trend: ${h4.trend} | 10D: ${h4.change_pct >= 0 ? '+' : ''}${h4.change_pct}%`);
    // Show up to 2 swing highs and 2 swing lows for better AI entry/SL/TP precision (B2 4.0c)
    const shArr = (h4.swing_highs && h4.swing_highs.length > 0) ? h4.swing_highs : (h4.swing_high ? [h4.swing_high] : []);
    const slArr = (h4.swing_lows  && h4.swing_lows.length  > 0) ? h4.swing_lows  : (h4.swing_low  ? [h4.swing_low]  : []);
    const shTxt = shArr.length > 0 ? shArr.map(s => `${f(s.price)} (${fmtWib(s.t)})`).join(' → ') : 'N/A';
    const slTxt = slArr.length > 0 ? slArr.map(s => `${f(s.price)} (${fmtWib(s.t)})`).join(' → ') : 'N/A';
    lines.push(`  Swing Highs H4 (lama→baru): ${shTxt}`);
    lines.push(`  Swing Lows  H4 (lama→baru): ${slTxt}`);
  }
  if (h1.available) {
    lines.push(`[1H 5D] Range: ${f(h1.low)}–${f(h1.high)} | Now: ${f(h1.current)} | 5D: ${h1.change_pct >= 0 ? '+' : ''}${h1.change_pct}% | Trend: ${h1.trend}`);
  }
  if (data.indicators?.available) {
    const ind = data.indicators;
    const smaLine = [
      ind.sma_50  != null ? `SMA 50: ${f(ind.sma_50)} (price ${ind.vs_sma50})` : null,
      ind.sma_200 != null ? `SMA 200: ${f(ind.sma_200)} (price ${ind.vs_sma200})` : null,
    ].filter(Boolean).join(' | ');
    lines.push(`[INDIKATOR Daily] RSI 14: ${ind.rsi_14} (${ind.rsi_label}) | ${smaLine}`);
  }
  if (data.macd?.available) {
    const m = data.macd;
    const sign = m.histogram >= 0 ? '+' : '';
    lines.push(`[MACD H4 12,26,9] Line: ${m.macd} | Signal: ${m.signal} | Hist: ${sign}${m.histogram} [${m.status}]`);
  }
  if (data.atr?.available) {
    const a = data.atr;
    const pipsStr = a.atr_pips ? ` (${a.atr_pips} pip)` : '';
    lines.push(`[ATR-14 H1] Volatilitas: ${a.atr_h1}${pipsStr} — gunakan untuk SL minimum dan sizing`);
  }

  // ── Blok struktur (semua guarded — cache klien lama tanpa field ini tetap jalan) ──
  if (data.d1_ext?.available) {
    const e = data.d1_ext;
    const parts = [
      `Range: ${f(e.low_6m)}–${f(e.high_6m)}`,
      e.pos_pct != null ? `Posisi now: ${e.pos_pct}% dari range (0%=low, 100%=high)` : null,
      `6M: ${e.chg_6m_pct >= 0 ? '+' : ''}${e.chg_6m_pct}%`,
      `Jarak dari puncak 6M: ${e.dist_high_pct}%`,
      e.atr_d != null ? `ATR-14 Daily: ${f(e.atr_d)}` : null,
    ].filter(Boolean);
    lines.push(`[KONTEKS 6 BULAN — Daily ${e.bars} bar] ${parts.join(' | ')}`);
  }
  if (data.structure?.available) {
    lines.push(`[STRUKTUR H4] ${data.structure.label} — ${data.structure.detail}${data.structure.bos ? ` | BOS: ${data.structure.bos}` : ''}`);
  }
  if (data.sr_levels?.available) {
    const fmtLvl = l => `${f(l.price)} (${l.touches}x sentuh)`;
    lines.push(`[LEVEL S/R — cluster pivot Daily 6 bulan + swing H4, makin banyak sentuhan makin kuat]`);
    if (data.sr_levels.above?.length) lines.push(`  Resistance (di atas Now): ${data.sr_levels.above.map(fmtLvl).join(', ')}`);
    if (data.sr_levels.below?.length) lines.push(`  Support (di bawah Now): ${data.sr_levels.below.map(fmtLvl).join(', ')}`);
  }
  if (data.fib?.available) {
    const fb = data.fib;
    lines.push(`[FIBONACCI leg 4H ${fb.direction} ${f(fb.swing_low)}→${f(fb.swing_high)}] 38.2%: ${f(fb.f382)} | 50%: ${f(fb.f500)} | 61.8%: ${f(fb.f618)}`);
  }
  if (data.ref_levels?.available) {
    const r = data.ref_levels;
    if (r.pivots) lines.push(`[PIVOT HARIAN klasik dari daily kemarin] P: ${f(r.pivots.p)} | R1: ${f(r.pivots.r1)} | S1: ${f(r.pivots.s1)} | R2: ${f(r.pivots.r2)} | S2: ${f(r.pivots.s2)}`);
    const refParts = [
      r.prev_day  ? `Prev Day H/L/C: ${f(r.prev_day.high)}/${f(r.prev_day.low)}/${f(r.prev_day.close)}` : null,
      r.prev_week ? `Prev Week H/L: ${f(r.prev_week.high)}/${f(r.prev_week.low)}` : null,
    ].filter(Boolean);
    if (refParts.length) lines.push(`[LEVEL REFERENSI] ${refParts.join(' | ')}`);
  }
  if (data.patterns?.available) {
    const fmtPat = p => `${fmtWib(p.t)} ${p.label} (close ${f(p.close)})${p.running ? ' [candle berjalan, belum close]' : ''}`;
    lines.push(`[POLA CANDLE terdeteksi dari OHLC]`);
    if (data.patterns.h4?.length) lines.push(`  H4: ${data.patterns.h4.map(fmtPat).join('; ')}`);
    if (data.patterns.d1?.length) lines.push(`  Daily: ${data.patterns.d1.map(fmtPat).join('; ')}`);
    if (!data.patterns.h4?.length && !data.patterns.d1?.length) lines.push(`  (tidak ada pola signifikan di candle terakhir)`);
  }
  if (data.rsi_h4?.available) {
    lines.push(`[RSI-14 H4] ${data.rsi_h4.value}${data.rsi_h4.direction ? ` (${data.rsi_h4.direction} vs 3 candle lalu)` : ''}`);
  }
  const fmtCandle = c => `${fmtWib(c.t)} O:${f(c.o)} H:${f(c.h)} L:${f(c.l)} C:${f(c.c)}`;
  if (Array.isArray(h4?.candles12) && h4.candles12.length > 0) {
    lines.push(`[${h4.candles12.length} candle H4 terakhir (lama→baru) — baca pola & momentum langsung dari sini:]`);
    h4.candles12.forEach(c => lines.push(fmtCandle(c)));
  }
  if (Array.isArray(h1?.candles24) && h1.candles24.length > 0) {
    const c12 = h1.candles24.slice(-12);
    lines.push(`[${c12.length} candle 1H terakhir (lama→baru) — konteks entry intraday:]`);
    c12.forEach(c => lines.push(fmtCandle(c)));
  }
  return lines.join('\n');
}

async function ohlcvReadHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const { symbol, label } = req.query;
  if (!symbol) return res.status(400).json({ error: 'symbol required' });
  try {
    return res.status(200).json(await loadOhlcvData(symbol, label || symbol));
  } catch(e) {
    return res.status(500).json({ error: e.message });
  }
}

// Candle mentah (bukan metrik turunan seperti ohlcv_read/computeOhlcvMetrics) untuk
// chart Lightweight Charts di dev-auto-entry.html (revamp dashboard Professional LLM
// Trader, 2026-08-18) — baca langsung snapshot `ohlcv:<symbol>:<tf>` yang SUDAH ada di
// Redis (dipopulasi ohlcv_sync cron + refresh-on-read di bawah). Bila source Deriv
// benar-benar tidak dapat dijangkau dan snapshot 1H sudah basi, handler ini boleh
// memakai Twelve Data sebagai cadangan TAMPILAN chart saja — tidak pernah menulis
// snapshot evaluator auto-entry.
// Same throttled-refresh pattern dengan loadOhlcvData supaya candle tidak basi kalau
// tab chart baru dibuka lama setelah sync cron terakhir.
const DISPLAY_FALLBACK_TTL = { '1h': 300, '1d': 21600 }; // H1 5m, D1 6j — cukup segar tanpa membakar kuota
// Cadangan ini sengaja punya namespace Redis sendiri. Ia hanya untuk pembacaan
// manusia (chart dan kartu Analisa); key `ohlcv:<symbol>:*` tetap eksklusif
// snapshot Deriv yang dipakai evaluator/auto-entry.
async function getDisplayFallbackCandles(symbol, interval) {
  const cacheKey = `ohlcv_display:twelvedata:${symbol}:${interval}`;
  try {
    const cached = await redisCmd('GET', cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed?.candles) && parsed.candles.length) return parsed.candles;
    }
  } catch (e) { /* cache hanya optimasi kuota; fetch tetap boleh dicoba */ }
  const candles = await fetchFallbackCandles(symbol, interval);
  try { await redisCmd('SET', cacheKey, JSON.stringify({ candles }), 'EX', String(DISPLAY_FALLBACK_TTL[interval] || 60)); } catch (e) {}
  return candles;
}

async function ohlcvChartHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const { symbol } = req.query;
  if (!symbol) return res.status(400).json({ error: 'symbol required' });
  const requestedTf = req.query.tf || '1h';

  // Timeframe menit (1m, 5m, 15m) diambil on-demand dari Deriv lewat server —
  // jadi jembatan bagi client di jaringan Indonesia yang koneksi browser-nya diblokir ISP (TrustPositif).
  if (['1m', '5m', '15m'].includes(requestedTf)) {
    try {
      const candles = await fetchDerivCandles(symbol, requestedTf, 300);
      return res.status(200).json({ symbol, tf: requestedTf, candles });
    } catch (e) {
      return res.status(502).json({ error: `Gagal mengambil candle ${requestedTf} dari Deriv: ${e.message}` });
    }
  }

  const tf = ['1h', '4h', '1d'].includes(requestedTf) ? requestedTf : '1h';
  try {
    try { await refreshOhlcvFromYahoo(symbol); } catch (e) {
      console.warn(`ohlcv_chart: fresh fetch failed for ${symbol}, using snapshot:`, e.message);
    }
    // `tf=1d` dan `tf=4h` tidak bisa dipakai sendiri untuk menilai kebaruan: candle
    // Daily memang baru berganti sekali sehari. Status selalu diturunkan dari candle
    // 1H, sumber yang sama dengan evaluator auto-entry.
    const [raw, raw1h] = await Promise.all([
      redisCmd('GET', `ohlcv:${symbol}:${tf}`),
      tf === '1h' ? Promise.resolve(null) : redisCmd('GET', `ohlcv:${symbol}:1h`),
    ]);
    const candles = parseOhlcvCache(raw, `ohlcv:${symbol}:${tf}`, true) || [];
    const candles1h = tf === '1h' ? candles : (parseOhlcvCache(raw1h, `ohlcv:${symbol}:1h`, true) || []);
    const lastCandleT = marketHours.newestCandleEpoch(candles1h);
    const candleAgeMins = lastCandleT == null ? null : Math.max(0, Math.round((Date.now() - lastCandleT * 1000) / 60000));
    const stale = marketHours.isFxMarketOpen() && marketHours.isCandleStale(candles1h, Date.now());
    // Cadangan ini EXPLICIT display-only: Twelve Data hanya menjawab Chart Posisi saat
    // Deriv tidak tersedia dan cache 1H sudah basi. Ia TIDAK mengganti `ohlcv:<symbol>:1h`,
    // sehingga ohlcv_analyze/auto-entry tetap memakai gate kualitas data Deriv yang sama.
    if (tf === '1h' && stale && mapYahooSymbolToDeriv(symbol)) {
      try {
        const displayCandles = await getDisplayFallbackCandles(symbol, '1h');
        const displayLastT = marketHours.newestCandleEpoch(displayCandles);
        if (displayLastT != null && !marketHours.isCandleStale(displayCandles, Date.now())) {
          const displayAgeMins = Math.max(0, Math.round((Date.now() - displayLastT * 1000) / 60000));
          return res.status(200).json({
            symbol, tf, candles: displayCandles, last_candle_t: displayLastT,
            candle_age_mins: displayAgeMins, stale: false, live_source: 'Twelve Data',
          });
        }
      } catch (e) {
        console.warn(`ohlcv_chart: Twelve Data display fallback ${symbol} gagal:`, e.message);
      }
    }
    return res.status(200).json({ symbol, tf, candles, last_candle_t: lastCandleT, candle_age_mins: candleAgeMins, stale });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

// Ambil max 6 level expiry milik pair ini, diurutkan dari yang paling dekat ke harga
// sekarang (magnet paling relevan duluan). Pure function — dites di test/lib/guards.test.js.
function _pickExpiryLevels(expiries, pairLabel, nowPrice) {
  if (!Array.isArray(expiries) || !pairLabel) return [];
  const want = String(pairLabel).toUpperCase().replace('/', '');
  const rows = [];
  for (const e of expiries) {
    if ((e.pair || '').toUpperCase().replace('/', '') !== want) continue;
    const num = parseFloat(e.level);
    if (isNaN(num)) continue;
    rows.push({ level: e.level, num, size: (e.size || '').trim() });
  }
  if (typeof nowPrice === 'number') rows.sort((a, b) => Math.abs(a.num - nowPrice) - Math.abs(b.num - nowPrice));
  return rows.slice(0, 6);
}

// ── Zona konfluensi deterministik (session 166) ───────────────────────────────
// Akar masalah "hasil Analisa AI lompat-lompat tiap re-generate": AI dibiarkan
// MEMILIH sendiri level entry dari belasan kandidat struktur yang tersebar di prompt
// (S/R, fib, pivot, prev day/week, swing H4, SMA, expiry) + temperature sampling —
// dua generate dengan data sama persis bisa menghasilkan zona berbeda. Fungsi ini
// memindahkan pemilihannya ke kode: kumpulkan semua level struktur, cluster yang
// berdekatan (≤ tolerance ~0.35x ATR Daily), skor = jumlah struktur yang bertumpuk
// (S/R diberi bobot ekstra dari sentuhan, expiry setengah bobot karena berlaku 1 hari),
// lalu ranking. AI tinggal MENARASIKAN zona teratas, bukan memilih bebas.
// Pure function — dites di test/admin/ta_struct.test.js.
function _confluenceZones(data, expiryLvls) {
  const dec = data?.dec ?? 5;
  const now = data?.h1?.available ? data.h1.current : null;
  if (typeof now !== 'number' || isNaN(now)) return null;
  const f = n => n.toFixed(dec);
  const cands = [];
  const add = (price, name, w = 1) => {
    const p = typeof price === 'number' ? price : parseFloat(price);
    if (!isNaN(p) && p > 0) cands.push({ price: p, name, w });
  };
  for (const l of data.sr_levels?.above || []) add(l.price, `S/R ${f(l.price)} (${l.touches}x sentuh)`, 1 + Math.min(2, Math.max(0, l.touches - 1) * 0.25));
  for (const l of data.sr_levels?.below || []) add(l.price, `S/R ${f(l.price)} (${l.touches}x sentuh)`, 1 + Math.min(2, Math.max(0, l.touches - 1) * 0.25));
  if (data.fib?.available) {
    add(data.fib.f382, `fib 38.2% ${f(data.fib.f382)}`);
    add(data.fib.f500, `fib 50% ${f(data.fib.f500)}`);
    add(data.fib.f618, `fib 61.8% ${f(data.fib.f618)}`);
  }
  const piv = data.ref_levels?.available ? data.ref_levels.pivots : null;
  if (piv) {
    add(piv.p, `pivot P ${f(piv.p)}`);
    add(piv.r1, `pivot R1 ${f(piv.r1)}`); add(piv.s1, `pivot S1 ${f(piv.s1)}`);
    add(piv.r2, `pivot R2 ${f(piv.r2)}`); add(piv.s2, `pivot S2 ${f(piv.s2)}`);
  }
  const pd = data.ref_levels?.available ? data.ref_levels.prev_day : null;
  if (pd) { add(pd.high, `prev day high ${f(pd.high)}`); add(pd.low, `prev day low ${f(pd.low)}`); }
  const pw = data.ref_levels?.available ? data.ref_levels.prev_week : null;
  if (pw) { add(pw.high, `prev week high ${f(pw.high)}`); add(pw.low, `prev week low ${f(pw.low)}`); }
  for (const s of data.h4?.swing_highs || []) add(s.price, `swing high H4 ${f(s.price)}`);
  for (const s of data.h4?.swing_lows  || []) add(s.price, `swing low H4 ${f(s.price)}`);
  if (data.indicators?.available) {
    if (data.indicators.sma_50  != null) add(data.indicators.sma_50,  `SMA50 Daily ${f(data.indicators.sma_50)}`);
    if (data.indicators.sma_200 != null) add(data.indicators.sma_200, `SMA200 Daily ${f(data.indicators.sma_200)}`);
  }
  for (const l of expiryLvls || []) add(l.num, `option expiry ${l.level}${l.size ? ` (${l.size})` : ''}`, 0.5);
  if (cands.length === 0) return null;

  const atrD = (data.d1_ext?.available && data.d1_ext.atr_d != null) ? data.d1_ext.atr_d : null;
  const tol = atrD != null ? atrD * 0.35 : now * 0.0015;

  cands.sort((a, b) => a.price - b.price);
  const clusters = [];
  for (const c of cands) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(c.price - last.sum / last.n) <= tol) {
      last.sum += c.price; last.n++; last.score += c.w; last.members.push(c.name);
    } else {
      clusters.push({ sum: c.price, n: 1, score: c.w, members: [c.name] });
    }
  }
  const built = clusters.map(z => ({
    center:  +(z.sum / z.n).toFixed(dec),
    score:   +z.score.toFixed(2),
    members: z.members,
  }));
  // Ranking: skor tertinggi dulu; seri → yang paling dekat ke Now menang (lebih
  // actionable buat entry). Max 3 zona per sisi supaya prompt tetap ringkas.
  const rank = arr => [...arr].sort((a, b) => b.score - a.score || Math.abs(a.center - now) - Math.abs(b.center - now)).slice(0, 3);
  const out = {
    now:       +now.toFixed(dec),
    tolerance: +tol.toFixed(dec),
    above:     rank(built.filter(z => z.center >= now)),
    below:     rank(built.filter(z => z.center <  now)),
  };
  if (out.above.length === 0 && out.below.length === 0) return null;
  return out;
}

// ── Outcome logging setup Analisa AI (Tier 1 riset, session 166) ──────────────
// Setiap setup lengkap (entry/sl/tp) yang dihasilkan ohlcv_analyze dicatat ke Redis
// `setup_log:v1`, lalu dievaluasi lazy tiap kali `?action=setup_stats` dipanggil
// (tanpa cron baru, tanpa AI call): candle 1H sejak setup dibuat menentukan apakah
// harga MASUK zona entry dulu (pending→open), lalu kena TP atau SL duluan. Dari sini
// win-rate NYATA per pair bisa dihitung — bukan self-assessment "keyakinan" LLM.
//
// Status: pending (belum fill) → open (sudah masuk zona) → tp | sl | ambiguous
// (TP & SL tersentuh di candle 1H yang sama — tidak bisa tahu urutannya, JANGAN
// dihitung menang/kalah); pending terlalu lama → expired; gap data (candle tertua
// > 24 jam setelah setup dibuat, tidak tahu apa yang terjadi) → stale.
// Pure function — dites di test/admin/ta_struct.test.js.
//
// PLAN U-1 (2026-07-20): saat status jadi 'sl', dua deteksi label penyebab loss
// otomatis (lihat _detectLossLabel) — mencegah AI "salah belajar" saat SL sebenarnya
// dipicu news shock/fakeout, bukan level teknikal buruk. Deteksi HANYA jalan pada
// transisi open->sl di tick evaluasi ini (bukan re-scan entri 'sl' lama dari sebelum
// fitur ini ada — entri lama tetap tereevaluasi normal, cuma tidak dapat label
// retroaktif). `calendarEvents` opsional (default []) = backward-compatible, caller
// lama yang panggil dengan 3 argumen tetap jalan tanpa fundamental_shock.
// `newsItems` opsional (audit 2026-08-03, S274) = breaking news (news_history)
// untuk deteksi fundamental_shock TIDAK terjadwal — lihat _detectLossLabel.
function _evaluateSetups(setups, candlesBySymbol, nowMs, calendarEvents, newsItems) {
  const DAY = 86400000;
  const nums = s => (String(s).match(/[\d.]+/g) || []).map(Number).filter(n => !isNaN(n));
  for (const st of setups || []) {
    if (!st || (st.status !== 'pending' && st.status !== 'open')) continue;
    if (operationalEntry.evaluate(st, candlesBySymbol?.[st.symbol] || [], nowMs, calendarEvents)) continue;
    const e = nums(st.entry_zone), sl = nums(st.sl)[0], tp = nums(st.tp)[0];
    if (!e.length || sl == null || tp == null || (st.bias !== 'bullish' && st.bias !== 'bearish')) {
      st.status = 'invalid';
      continue;
    }
    // PLAN AD: hanya record baru yang membawa kontrak harus tetap konsisten saat
    // evaluator berjalan. Histori legacy tanpa kontrak sengaja tidak disentuh.
    const contractCheck = validateStoredExecutionContract(st);
    if (!contractCheck.ok) {
      st.status = 'invalid';
      st.execution_contract_error = contractCheck.reason;
      continue;
    }
    const eLo = Math.min(...e), eHi = Math.max(...e);
    const rawCandles = candlesBySymbol?.[st.symbol] || [];
    const all = Array.isArray(rawCandles) ? [...rawCandles].sort((a, b) => a.t - b.t) : [];
    // Gap data: setup masih pending tapi candle tertua yang tersedia sudah > 24 jam
    // setelah setup dibuat — kejadian di gap tidak diketahui, jangan mengarang hasil.
    if (st.status === 'pending' && all.length && all[0].t * 1000 > st.ts + DAY) {
      st.status = 'stale';
      continue;
    }
    // BUG DITEMUKAN & DIFIX (2026-07-25, diskusi user — status 'tp' palsu di GC=F): kalau
    // status SUDAH 'open' dari pass evaluasi SEBELUMNYA (bukan transisi baru di pass ini),
    // scan SL/TP di bawah HARUS mulai dari `filled_t` (kapan posisi benar-benar live),
    // BUKAN dari `ts` (waktu sinyal/refine dibuat). Sebelum fix ini, re-evaluasi record
    // 'open' selalu scan ulang dari `ts` — kalau harga kebetulan menyentuh level TP/SL di
    // SATU candle mana pun antara `ts` dan `filled_t` (periode SEBELUM posisi live sama
    // sekali), evaluator salah menganggap itu TP/SL posisi ini. Ini akar masalah yang lebih
    // dalam dari sekadar bug reset `ts` saat refine (sudah difix terpisah) — bug ini bisa
    // muncul kapan pun `filled_t` > `ts` secara wajar (bukan cuma gara-gara refine).
    //
    // BUG DITEMUKAN & DIFIX (2026-08-28, kasus XAU/USD false-fill): untuk transisi
    // pending->open PERTAMA KALI (belum `wasAlreadyOpen`), scan dulu SELALU mulai dari
    // `st.ts` — waktu ide trade ini PERTAMA lahir, bukan waktu level entry YANG BERLAKU
    // SEKARANG dipasang. Kalau setup ini sempat di-refine (level entry berubah), harga
    // yang kebetulan menyentuh level baru itu SEBELUM refine terjadi (periode SEBELUM
    // level itu sendiri ada) salah dianggap fill — phantom fill varian baru, tidak
    // ditutup oleh guard v33 (guard v33 cuma memvalidasi sisi harga SAAT refine, bukan
    // titik mulai scan histori). `level_set_at` (fallback ke `ts` untuk record lama
    // sebelum field ini ada) menandai kapan level entry TERBARU mulai berlaku — dipakai
    // di sini SUPAYA scan fill pertama kali tidak menengok ke histori sebelum level itu
    // ada. `ts` sendiri tetap dipertahankan apa adanya (horizon_days masih dihitung dari
    // `ts` ASLI, lihat catatan di blok refine `_evaluateSetups`).
    const wasAlreadyOpen = st.status === 'open';
    const scanFromMs = (wasAlreadyOpen && st.filled_t) ? st.filled_t * 1000 : (st.level_set_at || st.ts);
    for (const c of all) {
      if (c.t * 1000 <= scanFromMs) continue;
      if (st.status === 'pending') {
        if (st.entry_execution === 'zone_touch_after_calendar') {
          const eventWait = _aatasEventWait(calendarEvents, st.label, c.t * 1000);
          if ((st.entry_wait_until && c.t * 1000 <= st.entry_wait_until) || eventWait.until) continue;

          // Kontrak eksekusi AATAS: sesudah jendela kalender berakhir, H/L candle
          // saja tidak cukup untuk membuktikan entry. Candle yang SUDAH dibuka di
          // sisi entry (atau bahkan melewati SL) dapat berisi spike saat event yang
          // sebelumnya sengaja ditunggu; menandainya filled akan menciptakan posisi
          // virtual di harga rencana yang tidak pernah terkonfirmasi. Entry baru
          // sah hanya bila candle dimulai dari sisi tunggu yang benar lalu menyentuh
          // zona. Jika pembukaannya sudah melewati SL, tesis telah invalid sebelum
          // fill yang sah sehingga setup dibatalkan, bukan dihitung sebagai SL.
          //
          // Scope sengaja hanya `zone_touch_after_calendar`: ini kontrak auto-entry
          // baru (v53+), tidak menulis ulang semantik/riwayat setup manual atau lama.
          const candleOpen = Number(c.o);
          if (c.o == null || !Number.isFinite(candleOpen)) continue; // data tanpa urutan pembuka tidak cukup untuk mengarang fill
          const invalidatedBeforeFill = st.bias === 'bearish' ? candleOpen >= sl : candleOpen <= sl;
          if (invalidatedBeforeFill) {
            st.status = 'canceled';
            st.canceled_reason = 'entry_invalidated_before_fill';
            st.canceled_t = c.t * 1000;
            st.canceled_detail = 'Harga pembukaan candle setelah masa tunggu kalender sudah melewati SL sebelum entry dapat dikonfirmasi.';
            break;
          }
          const freshTouch = st.bias === 'bearish' ? candleOpen < eLo && c.h >= eLo : candleOpen > eHi && c.l <= eHi;
          if (!freshTouch) continue;
        }
        const filled = st.bias === 'bearish' ? c.h >= eLo : c.l <= eHi;
        if (filled) { st.status = 'open'; st.filled_t = c.t; }
      }
      if (st.status === 'open') {
        const hitSl = st.bias === 'bearish' ? c.h >= sl : c.l <= sl;
        const hitTp = st.bias === 'bearish' ? c.l <= tp : c.h >= tp;
        if (hitSl && hitTp) { st.status = 'ambiguous'; st.closed_t = c.t; break; }
        if (hitSl) {
          st.status = 'sl'; st.closed_t = c.t;
          const label = _detectLossLabel({ closedT: c.t, eLo, eHi, tp, bias: st.bias, pairLabel: st.label }, all, calendarEvents, newsItems);
          if (label) { st.loss_label = label.loss_label; st.label_reason = label.reason; st.label_by = 'auto'; st.label_criteria_v = label.criteria_v; }
          break;
        }
        if (hitTp) {
          st.status = 'tp'; st.closed_t = c.t;
          const tpLabel = _detectTpLabel({ closedT: c.t, eLo, eHi, sl, bias: st.bias }, all);
          if (tpLabel) { st.tp_label = tpLabel.tp_label; st.tp_label_reason = tpLabel.reason; }
          break;
        }
      }
    }
    const horizonMs = Math.max(2, st.horizon_days || 5) * 1.5 * DAY;
    if (st.status === 'pending' && nowMs - st.ts > horizonMs) st.status = 'expired';
  }
  return setups;
}

// Track 1 (Road to Professional LLM Trader, 2026-08-04): tegakkan invalidasi
// teknikal terstruktur (`invalidation_trigger`, diisi AI sendiri saat generate
// sinyal) sebagai exit dini DETERMINISTIK — nol biaya AI tambahan, reuse candle
// H1 yang SAMA dengan _evaluateSetups di atas (dipanggil SETELAH-nya, supaya
// `closed_t` yang baru saja di-set jadi boundary prioritas TP/SL — lihat komentar
// isInvalidationTriggered, api/_auto_entry_guard.js). Status/tp/sl MENTAH tetap
// dievaluasi _evaluateSetups apa adanya (prinsip U-5a, ghost/counterfactual tidak
// boleh ditimpa).
//
// BUG DITEMUKAN & DIFIX (2026-08-04, sesi sama — user tanya "gimana kalau dia
// ngasal batalkan trade"): versi pertama menulis hasil ke `intervention`/
// `managed_status` (field bersama U-5a) — field itu JUGA dipakai guard "1
// intervensi per posisi" di positionReviewHandler (~baris 3746, `if
// (st.intervention) skip 'already_managed'`) dan runFridayTightenCycle (~baris
// 3969, `candidates = ...filter(!s.intervention)`). Akibatnya kalau AI menulis
// `invalidation_trigger` yang ASAL (level ngawur, gampang kesenggol noise
// biasa) dan kode ini menyalakannya duluan, posisi itu jadi TIDAK PERNAH
// kebagian giliran direview AI position-review yang MERESPONS BERITA ASLI —
// mekanisme kode-murni yang belum terverifikasi kualitasnya jadi menghalangi
// mekanisme AI yang jauh lebih penting. Field SEKARANG dipisah total
// (`tech_invalidated`, BUKAN `intervention`) — murni observasional, TIDAK
// pernah menghalangi AI position review atau tighten preventif Jumat menyentuh
// posisi yang sama. Konsekuensinya: `tech_invalidated` bisa hidup BERDAMPINGAN
// dengan `intervention` AI di posisi yang sama (dua catatan independen, bukan
// satu slot rebutan) — ini yang diinginkan, bukan bug.
function _evaluateTechInvalidation(setups, candlesBySymbol) {
  const ACTIVE_OR_JUST_RESOLVED = new Set(['pending', 'open', 'tp', 'sl', 'ambiguous']);
  for (const st of setups || []) {
    if (!st || !st.invalidation_trigger || st.tech_invalidated) continue;
    if (!ACTIVE_OR_JUST_RESOLVED.has(st.status)) continue;
    const candles = candlesBySymbol?.[st.symbol] || [];
    const boundaryMs = st.closed_t ? st.closed_t * 1000 : Infinity;
    // BUG DITEMUKAN & DIFIX (2026-08-28, sama root cause `level_set_at` di
    // _evaluateSetups): `invalidation_trigger` diperbarui ke generasi TERBARU setiap
    // kali setup di-refine (lihat komentar "ikut diperbarui" di refineCandidate.fields),
    // tapi start-scan-nya dulu selalu `st.ts` (lahirnya ide PERTAMA) — trigger BARU bisa
    // salah tercatat "tersentuh" oleh candle SEBELUM refine yang bahkan memunculkan
    // trigger itu terjadi. `level_set_at` (fallback ke `ts` untuk record lama) dipasang
    // di sini SUPAYA histori sebelum trigger ini berlaku diabaikan, TANPA mengubah
    // prinsip "cek walau masih pending, jangan tunggu fill" (lihat komentar
    // isInvalidationTriggered di api/_auto_entry_guard.js).
    const result = isInvalidationTriggered({
      invalidation_trigger: st.invalidation_trigger, candles, startMs: st.level_set_at || st.ts, boundaryMs,
    });
    if (result?.triggered) {
      st.tech_invalidated = {
        at: result.at,
        level: st.invalidation_trigger.level,
        type: st.invalidation_trigger.type,
        direction: st.invalidation_trigger.direction,
      };
    }
  }
  return setups;
}

// PLAN U-3 lanjutan (2026-07-24, diskusi user soal "setup bagus keburu ditarik karena
// noise"): counterfactual untuk pending yang DIBATALKAN via Flip Guard non-whipsaw
// (canceled_reason:'bias_flip', lihat penulisan setup_log auto sekitar "Skenario
// Pembalikan Bias"). Begitu status jadi 'canceled', _evaluateSetups DI ATAS berhenti
// mengevaluasi setup itu selamanya (loop-nya cuma jalan utk status pending/open) — jadi
// pembatalan itu tidak pernah diukur tepat atau tidaknya. Fungsi ini SENGAJA terpisah
// (bukan menyambung status asli) supaya prinsip "data mentah/status TIDAK PERNAH ditimpa"
// (U-5a) tetap berlaku — hasilnya ditulis ke field ghost_* baru, status tetap 'canceled'
// apa adanya. Logikanya sengaja MIRIP _evaluateSetups (pending->open->sl/tp/expired),
// cuma start dari waktu pembatalan (canceled_t) memakai level entry_zone/sl/tp yang sudah
// dibekukan sejak sebelum di-cancel.
//
// (2026-08-08, diskusi user) Digeneralisasi: awalnya cuma 'bias_flip', sekarang juga
// menyertakan kandidat yang DITAHAN Gate D/B/A (correlation_cap/drawdown/critic_veto,
// lihat penulisan ghost entry di ohlcvAnalyzeHandler) — pertanyaannya sama persis
// ("apakah pembatalan/penahanan ini tepat atau kandidat yang dibuang sebenarnya
// benar?"), cuma sumber pembatalannya beda. Satu fungsi, satu logic, filter diperluas.
const GHOST_TRACKED_CANCEL_REASONS = new Set([
  'bias_flip', 'gate_correlation_cap', 'gate_drawdown_circuit_breaker', 'gate_critic_veto',
]);
function _evaluateCanceledGhost(setups, candlesBySymbol, nowMs) {
  const DAY = 86400000;
  const nums = s => (String(s).match(/[\d.]+/g) || []).map(Number).filter(n => !isNaN(n));
  for (const st of setups || []) {
    if (!st || st.status !== 'canceled' || !GHOST_TRACKED_CANCEL_REASONS.has(st.canceled_reason)) continue;
    if (st.ghost_status) continue; // sudah resolved, jangan re-evaluasi
    if (st.entry_execution === operationalEntry.CONTRACT) { st.ghost_status = 'unavailable'; st.ghost_note = 'Kontrak rejection tidak direkonstruksi dengan evaluator sentuhan legacy.'; continue; }
    const startTs = st.canceled_t || st.ts;
    if (!Number.isFinite(startTs)) continue;
    const e = nums(st.entry_zone), sl = nums(st.sl)[0], tp = nums(st.tp)[0];
    if (!e.length || sl == null || tp == null || (st.bias !== 'bullish' && st.bias !== 'bearish')) {
      st.ghost_status = 'invalid';
      continue;
    }
    const eLo = Math.min(...e), eHi = Math.max(...e);
    const rawCandles = candlesBySymbol?.[st.symbol] || [];
    const all = Array.isArray(rawCandles) ? [...rawCandles].sort((a, b) => a.t - b.t) : [];
    // BUG DITEMUKAN & DIFIX (audit AATAS 2026-09-06): evaluator ini dulu SELALU mengulang
    // dari fase 'pending' + scan dari `canceled_t`, walau `ghost_filled_t` sudah tercatat
    // di tick sebelumnya — padahal Redis cuma menyimpan 120 candle H1 terakhir (~5 hari
    // trading, `ohlcv:<sym>:1h` punya retention terbatas) sementara horizon ghost 1,5x horizon_days
    // (7,5 hari). Begitu candle yang mengisi ghost tergeser keluar jendela, tick
    // berikutnya "membatalkan" fill itu (mulai lagi dari pending pada candle yang
    // tersisa) — kalau harga tidak menyentuh entry lagi, ghost yang sebenarnya sudah
    // terisi berakhir 'expired' (dihitung `expired_no_fill`), padahal nasib aslinya
    // (TP/SL) tidak pernah dievaluasi. _evaluateSetups SUDAH menangani kelas ini untuk
    // setup asli (`wasAlreadyOpen` -> scan dari `filled_t`) dan punya penjaga gap data
    // (candle tertua > 24 jam setelah lahir -> 'stale', jangan mengarang hasil); dua-
    // duanya direplikasi di sini apa adanya, bukan aturan baru.
    const wasGhostOpen = Number.isFinite(st.ghost_filled_t);
    let ghostPhase = wasGhostOpen ? 'open' : 'pending';
    const scanFromMs = wasGhostOpen ? st.ghost_filled_t * 1000 : startTs;
    if (!wasGhostOpen && all.length && all[0].t * 1000 > startTs + DAY) {
      st.ghost_status = 'stale';
      continue;
    }
    for (const c of all) {
      if (c.t * 1000 <= scanFromMs) continue;
      if (ghostPhase === 'pending') {
        const filled = st.bias === 'bearish' ? c.h >= eLo : c.l <= eHi;
        if (filled) { ghostPhase = 'open'; st.ghost_filled_t = c.t; }
      }
      if (ghostPhase === 'open') {
        const hitSl = st.bias === 'bearish' ? c.h >= sl : c.l <= sl;
        const hitTp = st.bias === 'bearish' ? c.l <= tp : c.h >= tp;
        if (hitSl && hitTp) { st.ghost_status = 'ambiguous'; st.ghost_closed_t = c.t; break; }
        if (hitSl) { st.ghost_status = 'sl'; st.ghost_closed_t = c.t; break; }
        if (hitTp) { st.ghost_status = 'tp'; st.ghost_closed_t = c.t; break; }
      }
    }
    // Kadaluarsa HANYA untuk ghost yang belum pernah terisi — sama seperti _evaluateSetups
    // yang cuma meng-expire 'pending'. Ghost yang sudah terisi tapi belum kena TP/SL tetap
    // dipantau (dulu ikut di-expire dan salah dihitung sebagai "expired tanpa fill").
    const horizonMs = Math.max(2, st.horizon_days || 5) * 1.5 * DAY;
    if (!st.ghost_status && ghostPhase === 'pending' && nowMs - startTs > horizonMs) st.ghost_status = 'expired';
  }
  return setups;
}

// Agregat ghost cancel-flip untuk _aggSetupStats di bawah — pola sama _aggManagementStats
// (api/_position_review.js): saved = flip TEPAT (harga aslinya lanjut ke SL), cost = flip
// SALAH (harga aslinya lanjut ke TP, berarti setup yang dibatalkan sebenarnya benar —
// PERSIS ketakutan "setup bagus ditarik karena noise"), pending = belum resolve (belum
// kena entry_zone sama sekali/masih ditunggu).
function _aggCancelFlipGhostStats(arr) {
  const list = (Array.isArray(arr) ? arr : []).filter(x => x && x.canceled_reason === 'bias_flip');
  return {
    total: list.length,
    saved: list.filter(x => x.ghost_status === 'sl').length,
    cost: list.filter(x => x.ghost_status === 'tp').length,
    ambiguous: list.filter(x => x.ghost_status === 'ambiguous').length,
    expired_no_fill: list.filter(x => x.ghost_status === 'expired').length,
    // 'stale' (2026-09-06): candle di jendela Redis sudah tidak menjangkau waktu
    // pembatalan — hasil tidak diketahui, dipisah supaya tidak menggembungkan pending.
    stale: list.filter(x => x.ghost_status === 'stale').length,
    pending: list.filter(x => !x.ghost_status).length,
  };
}

// Agregat ghost KHUSUS kandidat yang ditahan Gate D/B/A (2026-08-08, diskusi user —
// gap yang sebelumnya "sengaja belum dibuat" karena dianggap kerja lebih besar dari
// pencatatan ringan `auto_guard_stats:*`, lihat komentar di ohlcvAnalyzeHandler dekat
// `autoGuardConsidered`). Dipecah PER GATE (bukan digabung 1 angka) — correlation_cap/
// drawdown/critic_veto jawab pertanyaan berbeda (masing-masing "apakah gate ini
// beneran nyaring yang jelek, atau kebetulan buang kandidat yang sebenarnya menang").
// saved = gate BENAR menahan (ghost_status sl — kandidat itu memang bakal kalah kalau
// diambil), cost = gate SALAH menahan (ghost_status tp — kandidat itu sebenarnya menang).
function _aggGateRejectGhostStats(arr) {
  const list = (Array.isArray(arr) ? arr : [])
    .filter(x => x && typeof x.canceled_reason === 'string' && x.canceled_reason.startsWith('gate_'));
  const byGate = {};
  for (const x of list) {
    const g = byGate[x.canceled_reason] || (byGate[x.canceled_reason] = {
      total: 0, saved: 0, cost: 0, ambiguous: 0, expired_no_fill: 0, stale: 0, pending: 0,
    });
    g.total++;
    if (x.ghost_status === 'sl') g.saved++;
    else if (x.ghost_status === 'tp') g.cost++;
    else if (x.ghost_status === 'ambiguous') g.ambiguous++;
    else if (x.ghost_status === 'expired') g.expired_no_fill++;
    else if (x.ghost_status === 'stale') g.stale++;
    else g.pending++;
  }
  return byGate;
}

// Keyword currency-leg untuk breaking news (audit 2026-08-03: _detectLossLabel
// sebelumnya CUMA cek kalender terjadwal, buta breaking news mendadak — SL
// gara-gara headline geopolitical/energy jatuh ke bucket 'teknikal' yang salah).
// DUPLIKASI SADAR dari POSREVIEW_CURRENCY_KEYWORDS/detectCurrencyLegs
// (vps/daemon.js — Docker terisolasi dari build context Vercel ini), pola sama
// newscat.js/isCorroborated yang sudah diduplikasi lintas file di proyek ini.
// XAU ikut disertakan (bukan cuma 8 major FX) — pola sama _detectLossLabel
// sendiri yang sudah memetakan XAU->leg USD untuk kalender.
const LOSS_LABEL_CURRENCY_KEYWORDS = {
  USD: ['fed', 'fomc', 'dollar', 'usd', 'powell', 'nonfarm', 'nfp', 'treasury'],
  EUR: ['ecb', 'euro', 'eur', 'lagarde', 'eurozone'],
  GBP: ['boe', 'pound', 'gbp', 'sterling', 'bailey'],
  JPY: ['boj', 'yen', 'jpy', 'ueda'],
  AUD: ['rba', 'aussie', 'aud', 'australia'],
  CAD: ['boc', 'loonie', 'cad', 'canada'],
  CHF: ['snb', 'franc', 'chf', 'swiss'],
  NZD: ['rbnz', 'kiwi', 'nzd', 'zealand'],
  XAU: ['gold', 'xau', 'bullion', 'hormuz', 'opec', 'gulf oil', 'oil supply'],
};

// Audit S277 (2026-08-04): dulu `t.includes(kw)` polos (substring) — "Saudi
// official..." salah match leg AUD gara-gara "Saudi" mengandung "aud" (pola sama
// yang sudah difix di detectCurrencyLegs, vps/daemon.js — duplikasi sadar, jaga
// tetap sinkron). Word-boundary regex, precompiled sekali di module scope.
const LOSS_LABEL_CURRENCY_KEYWORD_RE = Object.fromEntries(
  Object.entries(LOSS_LABEL_CURRENCY_KEYWORDS).map(([ccy, kws]) => [
    ccy,
    kws.map(kw => new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')),
  ])
);

function _newsMatchesLegs(title, legs) {
  const t = String(title || '');
  return (legs || []).some(leg => (LOSS_LABEL_CURRENCY_KEYWORD_RE[leg] || []).some(re => re.test(t)));
}

// news_history (api/feeds.js) cuma retensi 36 jam (ZREMRANGEBYSCORE arsip) —
// cukup karena _detectLossLabel breaking-news HANYA jalan pada transisi
// open->sl SAAT tick evaluasi ini (bukan re-scan retroaktif, lihat komentar di
// atas _evaluateSetups), jadi closedT selalu baru. Best-effort/fail-open ke
// array kosong — Redis gagal TIDAK BOLEH menggagalkan evaluasi tp/sl utama.
async function _fetchRecentNewsItems() {
  try {
    const cutoff = Date.now() - 36 * 3600000;
    const raw = await redisCmd('ZRANGEBYSCORE', 'news_history', String(cutoff), '+inf');
    if (!Array.isArray(raw)) return [];
    return raw.map(s => { try { return JSON.parse(s); } catch (e) { return null; } }).filter(Boolean);
  } catch (e) { return []; }
}

// Deteksi penyebab loss otomatis (PLAN U-1, diperluas 2026-08-03 audit S274).
// Prioritas: fundamental_shock (kalender TERJADWAL) > fundamental_shock (breaking
// news TIDAK terjadwal) > fakeout_sl — satu label saja, tidak menumpuk. Pure
// function, dites unit.
// - fundamental_shock (kalender): ada event kalender impact 'High' untuk currency
//   salah satu kaki pair (dari `pairLabel`, mis. "XAU/USD" -> legs ['XAU','USD'])
//   dalam ±2 jam dari closedT. XAU otomatis lolos ke leg USD saja (calendar tidak
//   pernah punya currency "XAU"), pola sama seperti _buildAnalyzeCalBlock.
// - fundamental_shock (breaking news): pola SAMA dengan isCorroborated yang dipakai
//   review posisi terbuka (api/_position_review.js) — market-moving lolos otomatis,
//   geopolitical/energy butuh >=2 sumber (guid beda, overlap >=2 token, dalam 30
//   menit). Filter currency legs via LOSS_LABEL_CURRENCY_KEYWORDS di atas supaya
//   tidak salah atribusi ke berita global yang tidak relevan pair ini. Window ±2
//   jam dari closedT, sama seperti cek kalender.
// - fakeout_sl (kriteria KETAT, jangan jadi mesin pemaaf): dalam <=4 jam setelah
//   closedT, harga KEMBALI menembus zona entry DAN menyentuh TP asli — butuh KEDUA
//   syarat, bukan salah satu.
//
// v2 (2026-08-13, diskusi user — daun_merah.md Session 313): jendela fundamental_shock
// SEBELUMNYA simetris ±2 jam (Math.abs), jadi SL yang sebenarnya murni teknikal tapi
// KEBETULAN ada event high-impact dalam 2 jam SEBELUM closedT ikut dilabel "bukan
// salah AI" — bukti nyata ditemukan: EURUSD=X:1786004144720 & GC=F:1786004121103
// closed_t 2026-08-07T12:00Z, dilabel "Non Farm Payrolls" padahal NFP baru rilis
// 12:30 UTC (30 menit SETELAH SL kena). Diperbaiki jadi SATU ARAH: event/berita
// HARUS terjadi PADA/SEBELUM closedT (SL adalah REAKSI atas shock, bukan kebetulan
// mendahuluinya), maksimal 2 jam sebelumnya. `criteria_v` distempel di return value
// SETIAP kali label diberikan (termasuk fakeout_sl, supaya field ini konsisten
// menandai "ruleset versi berapa yang menghasilkan label ini") — label lama di
// data historis TIDAK punya field ini sama sekali (null/absent = v1, jangan
// diasumsikan kriteria v2 tanpa cek field ini eksplisit). Pola sama seperti
// `cme_priority_prompt_v` (S292).
const LOSS_LABEL_CRITERIA_V = 2;

function _detectLossLabel({ closedT, eLo, eHi, tp, bias, pairLabel }, allCandles, calendarEvents, newsItems) {
  const legs = String(pairLabel || '').toUpperCase().split('/').map(s => s.trim()).filter(Boolean);
  const closedMs = closedT * 1000;
  if (legs.length && Array.isArray(calendarEvents)) {
    const TWO_H = 2 * 3600000;
    const shock = calendarEvents.find(ev => {
      if (!ev || ev.impact !== 'High') return false;
      if (!legs.includes(String(ev.currency || '').toUpperCase())) return false;
      const evMs = _calEventMsWib(ev.date, ev.time_wib);
      return evMs != null && closedMs >= evMs && (closedMs - evMs) <= TWO_H;
    });
    if (shock) return { loss_label: 'fundamental_shock', reason: shock.event || 'event high-impact', criteria_v: LOSS_LABEL_CRITERIA_V };
  }

  if (legs.length && Array.isArray(newsItems)) {
    const TWO_H = 2 * 3600000;
    const relevant = newsItems.filter(n => n && _newsMatchesLegs(n.title, legs));
    const nearby = relevant.filter(n => {
      const t = Date.parse(n.pubDate);
      return Number.isFinite(t) && closedMs >= t && (closedMs - t) <= TWO_H;
    });
    const shock = nearby.find(n => isCorroborated(n, relevant));
    if (shock) return { loss_label: 'fundamental_shock', reason: shock.title || 'breaking news', criteria_v: LOSS_LABEL_CRITERIA_V };
  }

  const FOUR_H = 4 * 3600000;
  let reenteredEntry = false, touchedTp = false;
  for (const c of allCandles || []) {
    const cMs = c.t * 1000;
    if (cMs <= closedMs) continue;
    if (cMs - closedMs > FOUR_H) break;
    // Reentry ke zona entry: SL yang membalik bisa datang dari arah manapun (beda
    // dari fill awal yang selalu dari luar zona ke arah favorit) — overlap range
    // candle [l,h] vs zona [eLo,eHi] agnostik arah, bukan cek satu sisi seperti fill.
    if (c.h >= eLo && c.l <= eHi) reenteredEntry = true;
    if (bias === 'bearish' ? c.l <= tp : c.h >= tp) touchedTp = true;
  }
  if (reenteredEntry && touchedTp) {
    return { loss_label: 'fakeout_sl', reason: 'harga kembali ke zona entry dan mencapai TP asli dalam 4 jam setelah SL', criteria_v: LOSS_LABEL_CRITERIA_V };
  }
  return null;
}

// Deteksi nuansa TP (2026-08-04, "jurnal end-to-end" — mirror fakeout_sl di atas, TP
// sebelum ini tidak punya klasifikasi sama sekali beda dari SL yang sudah 3 kategori).
// Kriteria KETAT sama seperti fakeout_sl (butuh KEDUA syarat, bukan salah satu): dalam
// <=4 jam setelah TP kena, harga kembali ke zona entry DAN sempat menyentuh SL asli —
// artinya TP itu kemungkinan cuma "grazed" (nyentuh sekali lalu balik ke arah SL),
// bukan gerakan bersih sesuai thesis. SENGAJA TIDAK meniru fundamental_shock: label itu
// dibuat untuk MENGECUALIKAN SL dari win_rate_adjusted (SL akibat news bukan salah
// teknikal) — TP tidak punya keperluan analog (menang tetap menang, terlepas sebabnya).
// Default null (bukan 'clean') kalau tidak terdeteksi — konsisten dengan _detectLossLabel:
// null = kategori teknikal/default implisit, bukan "belum pernah dicek".
function _detectTpLabel({ closedT, eLo, eHi, sl, bias }, allCandles) {
  const FOUR_H = 4 * 3600000;
  const closedMs = closedT * 1000;
  let reenteredEntry = false, touchedSl = false;
  for (const c of allCandles || []) {
    const cMs = c.t * 1000;
    if (cMs <= closedMs) continue;
    if (cMs - closedMs > FOUR_H) break;
    if (c.h >= eLo && c.l <= eHi) reenteredEntry = true;
    if (bias === 'bearish' ? c.h >= sl : c.l <= sl) touchedSl = true;
  }
  if (reenteredEntry && touchedSl) {
    return { tp_label: 'grazed_tp', reason: 'harga kembali ke zona entry dan mencapai SL asli dalam 4 jam setelah TP' };
  }
  return null;
}

// ══════════════════════════════════════════════════════════════════════════
// Korroborasi sumber kedua untuk simbol proxy futures (PLAN U, 2026-07-29,
// insiden GC=F:1785244513683 — lihat daun_merah.md Session 260-261): GC=F
// (COMEX gold futures) dipakai sebagai harga acuan "XAU/USD" karena punya
// volume asli (dipakai analisis, lihat catatan _ohlcv_fetch.js), tapi rawan
// basis blowout vs spot beberapa hari menjelang kontrak aktif expiry (likuiditas
// menipis, thin trading — fenomena pasar riil, BUKAN cuma bad print/glitch).
// Kejadian nyata: candle GC=F 2026-07-29T07:00Z H 4106.70 dengan volume riil
// 12607 (dikonfirmasi Yahoo regularMarketDayHigh resmi + candle 1m volume
// berkelanjutan) padahal Twelve Data XAU/USD spot cuma H 4047.76 jam yang sama
// — kalau dipercaya mentah-mentah, SL/TP GC=F bisa "benar" secara harga futures
// tapi TIDAK merepresentasikan apa yang benar-benar bisa ditradingkan user di
// broker spot (persis yang bikin user curiga lewat chart MT5-nya).
//
// Guard ini TIDAK mencoba membedakan "bad print" vs "basis blowout riil" (dua-
// duanya sama-sama harus tidak dipercaya mentah untuk finalisasi tp/sl) — cukup
// cross-check candle jam yang sama dari Twelve Data XAU/USD (sumber independen,
// SUDAH ada di codebase sbg fallback Yahoo, tidak ada integrasi vendor baru).
// Toleransi 15 USD basis normal futures-vs-spot (lihat catatan "beda beberapa
// dolar" _ohlcv_fetch.js) — cukup longgar untuk spread wajar, cukup ketat
// menangkap divergensi >$50 seperti insiden ini.
//
// UPDATE 2026-07-30: insiden basis blowout TERULANG (divergensi ~$60, lihat
// [[project-gcf-futures-spot-basis-blowout]]) — DAN ketahuan guard ini cuma jalan
// di scope=auto (setup_log_auto:v1, lihat _buildAutoScopeStats/positionReviewHandler),
// TIDAK PERNAH menyentuh setup_log:v1 (manual, yang user pantau di UI — lihat
// setupStatsHandler yang tidak memanggil _finalizeSetupTransitions sama sekali).
// Root cause sebenarnya diperbaiki di sumbernya: GC=F sekarang fetch dari Deriv
// frxXAUUSD (spot) sebagai primary, bukan lagi futures (lihat _ohlcv_fetch.js) —
// otomatis berlaku untuk SEMUA konsumen (manual + auto), tidak perlu menambal guard
// ini ke jalur ketiga. Guard di bawah TETAP dipertahankan untuk scope=auto sebagai
// lapis kedua (cross-check Deriv vs Twelve Data, dua-duanya spot) — sekarang
// menangkap anomali/glitch feed, bukan lagi mismatch futures-vs-spot yang sudah
// hilang di sumbernya.
const GOLD_BASIS_TOLERANCE_USD = 15;
const CORROBORATION_SYMBOLS = new Set(['GC=F']);

// Pure function, dites unit terpisah dari network. direction: 'above' kalau
// breach dari bawah ke atas (level perlu dikonfirmasi candle spot h >= level -
// toleransi), 'below' sebaliknya. Return null (BUKAN false) kalau tidak bisa
// diverifikasi (candle spot jam itu tidak ketemu) — caller WAJIB fail-open pada
// null, beda dari false (gagal konfirmasi tegas).
function _corroborateLevel(level, direction, spotCandles, breachTMs) {
  if (!Array.isArray(spotCandles) || !spotCandles.length) return null;
  const HOUR_MS = 3600000;
  const match = spotCandles.find(c => Math.abs(c.t * 1000 - breachTMs) < HOUR_MS);
  if (!match) return null;
  return direction === 'above'
    ? match.h >= (level - GOLD_BASIS_TOLERANCE_USD)
    : match.l <= (level + GOLD_BASIS_TOLERANCE_USD);
}

function _breachDirection(bias, status) {
  if (status === 'sl') return bias === 'bearish' ? 'above' : 'below';
  if (status === 'tp') return bias === 'bearish' ? 'below' : 'above';
  return null; // 'ambiguous' sengaja tidak ditangani — kasus langka, di luar scope guard ini
}

// Dipanggil SETELAH _evaluateSetups mendeteksi transisi baru ke tp/sl untuk
// simbol di CORROBORATION_SYMBOLS. Kalau spot TIDAK mengkonfirmasi breach,
// revert status -> 'open' + catat `divergence_hold` (audit trail, pola sama
// seperti `data_fix_*` — data mentah lain TIDAK disentuh) supaya evaluasi tick
// berikutnya tetap jalan normal (kalau breach berlanjut & kali ini terkonfirmasi,
// akan closed dengan benar; kalau divergensi mereda, tidak pernah ke-tp/sl-kan).
//
// Fetch Twelve Data dilakukan DI LUAR lock utama pemanggil (bisa sampai ~10
// detik, hampir sama dengan TTL lock `lock:setuplog_write:*` — kalau ikut
// ditahan di dalam lock yang sama berisiko race lock kadaluarsa saat masih
// dipegang). Revert (kalau ada) pakai siklus lock SENDIRI yang pendek, re-read
// Redis fresh dan cek status/closed_t belum berubah lagi sebelum menimpa —
// fail-open (skip, dicoba tick berikutnya) kalau lock gagal diambil atau entri
// sudah keburu berubah oleh proses lain sejak snapshot awal.
async function _corroborateGoldTransitions(log, transitioned) {
  const candidates = transitioned.filter(s => s && CORROBORATION_SYMBOLS.has(s.symbol) && s.status !== 'ambiguous');
  if (!candidates.length) return [];
  const toRevert = [];
  for (const st of candidates) {
    const direction = _breachDirection(st.bias, st.status);
    const level = parseFloat(st.status === 'tp' ? st.tp : st.sl);
    if (direction == null || isNaN(level) || !st.closed_t) continue;
    let spotCandles;
    try { spotCandles = await fetchFallbackCandles(st.symbol, '1h'); }
    catch (e) { continue; } // fail-open: Twelve Data gagal/limit habis -> percaya _evaluateSetups apa adanya
    const ok = _corroborateLevel(level, direction, spotCandles, st.closed_t * 1000);
    if (ok === false) toRevert.push({ id: st.id, status: st.status, closed_t: st.closed_t, level, direction });
  }
  if (!toRevert.length) return [];

  const lockKey = 'lock:setuplog_write:setup_log_auto:v1';
  const got = await _acquireLockWithRetry(lockKey);
  if (!got) return []; // fail-open: dicoba lagi tick berikutnya
  const flagged = [];
  try {
    const raw = await redisCmd('GET', 'setup_log_auto:v1');
    let fresh = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(fresh)) fresh = [];
    for (const r of toRevert) {
      const idx = fresh.findIndex(x => x && x.id === r.id);
      if (idx === -1) continue;
      const cur = fresh[idx];
      // Entri sudah berubah lagi sejak snapshot (proses lain sempat proses) -> skip,
      // jangan timpa perubahan yang lebih baru.
      if (cur.status !== r.status || cur.closed_t !== r.closed_t) continue;
      cur.status = 'open';
      delete cur.closed_t;
      cur.loss_label = null; cur.label_reason = null; cur.label_by = null;
      cur.divergence_hold = {
        would_be_status: r.status, level: r.level, direction: r.direction,
        reason: 'gc_f_vs_spot_divergence', flagged_at: Date.now(),
      };
      // Sinkronkan objek in-memory `log` (referensi sama dengan `st`/`transitioned`)
      // supaya payload response tick ini konsisten, bukan cuma Redis. Object.assign
      // TIDAK menghapus properti yang sudah tidak ada di `cur` (closed_t dihapus di
      // atas) — delete eksplisit dulu sebelum assign supaya in-memory match persis.
      const inMemory = log.find(x => x && x.id === r.id);
      if (inMemory) { delete inMemory.closed_t; Object.assign(inMemory, cur); }
      flagged.push(cur);
    }
    if (flagged.length) await persistAutoSetupLog(fresh);
  } finally { redisCmd('DEL', lockKey).catch(() => {}); }
  return flagged;
}

// Wrapper bersama dipakai _buildAutoScopeStats & positionReviewHandler supaya
// kedua jalur yang bisa memfinalisasi transisi tp/sl konsisten — sama-sama lewat
// korroborasi sebelum notifikasi, tidak ada jalur yang lolos tanpa guard ini.
async function _finalizeSetupTransitions(log, statusBeforeById, choppyBeforeById = new Map()) {
  const changed = s => s && statusBeforeById.has(s.id) && statusBeforeById.get(s.id) !== s.status;
  // 'outcome' (tp/sl/ambiguous) tetap lewat _corroborateGoldTransitions (basis
  // blowout GC=F) sebelum dianggap final, persis perilaku lama. 'lifecycle'
  // (open/expired, 2026-09-06, notifikasi Telegram siklus sinyal) TIDAK relevan
  // dengan korroborasi basis futures-vs-spot, jadi langsung dianggap confirmed.
  const outcomeTransitioned = log.filter(s => changed(s) && (s.status === 'tp' || s.status === 'sl' || s.status === 'ambiguous'));
  const lifecycleTransitioned = log.filter(s => changed(s) && (s.status === 'open' || s.status === 'expired'));
  const choppyTransitioned = log.filter(s => s?.choppy_management?.status && choppyBeforeById.has(s.id) && choppyBeforeById.get(s.id) !== s.choppy_management.status);
  if (!outcomeTransitioned.length && !lifecycleTransitioned.length && !choppyTransitioned.length) return;
  const divergenceFlagged = outcomeTransitioned.length ? await _corroborateGoldTransitions(log, outcomeTransitioned) : [];
  const divergenceIds = new Set(divergenceFlagged.map(s => s.id));
  const confirmed = outcomeTransitioned.filter(s => !divergenceIds.has(s.id));
  // (2026-09-07) Ghost outcome posisi yang SUDAH ditutup dini (close_early) TIDAK
  // dikirim ke Telegram sebagai "status: tp/sl" — itu bukan hasil posisi riil (posisi
  // ditutup di harga intervensi), pembaca sinyal akan salah baca. Push PWA dev tetap
  // dikirim dengan label "hantu" (lihat _notifySetupOutcome) karena itu alat audit.
  await Promise.allSettled([
    ...confirmed.map(s => _notifySetupOutcome(s)),
    ...confirmed.filter(s => !isClosedEarly(s) && !s.choppy_management).map(s => _notifyAutoEntryTelegram(s, s.status)),
    ...lifecycleTransitioned.filter(s => !s.choppy_management).map(s => _notifyAutoEntryTelegram(s, s.status)),
    ...choppyTransitioned.map(s => _notifyAutoEntryTelegram({ ...s, sl: s.choppy_management.stop }, s.choppy_management.gross_r === 0 ? 'breakeven' : s.choppy_management.gross_r > 0 && s.choppy_management.status !== 'tp' ? 'profit_locked' : s.choppy_management.status)),
    ...divergenceFlagged.map(s => _notifyDivergenceHold(s)),
  ]);
}

// Riset tambahan (2026-07-20, diskusi user pasca-Plan U): estimasi spread retail
// standar per pair, dalam satuan HARGA (bukan pip) — dipakai HANYA untuk expectancy
// biaya transaksi di _costAdjustedR di bawah. Angka ESTIMASI ballpark broker retail
// menengah (BUKAN kutipan broker riil tertentu, BUKAN diverifikasi live) — cukup
// untuk arah besar "apakah edge borderline termakan biaya", bukan presisi akuntansi.
// Fallback null (tidak ada di tabel) -> expectancy cost-adjusted diskip utuh untuk
// setup itu (fail-open, sama pola dengan field lain di file ini).
const SPREAD_PRICE_ESTIMATE = {
  'XAU/USD': 0.30,
  'EUR/USD': 0.00012, 'GBP/USD': 0.00016, 'AUD/USD': 0.00018, 'NZD/USD': 0.00025,
  'USD/CAD': 0.00020, 'USD/CHF': 0.00020, 'USD/JPY': 0.017,
  'EUR/JPY': 0.025, 'GBP/JPY': 0.035, 'AUD/JPY': 0.025,
  'EUR/GBP': 0.00020, 'EUR/AUD': 0.00035, 'GBP/AUD': 0.00045, 'GBP/CAD': 0.00040,
  // AUD/NZD ditambahkan 2026-07-28 (riset akurasi auto-entry, daun_merah_riset.md):
  // pair ini masuk AUTO_ENTRY_PAIRS sejak redesain 4-pair Session 247 tapi tidak pernah
  // ada di tabel ini, jadi SEMUA setup AUD/NZD diam-diam di-skip dari cost_expectancy
  // (fallback null di _costAdjustedR) — angka expectancy net cuma mewakili 3 dari 4 pair
  // tanpa tanda apa pun di payload. Ballpark konsisten tabel (NZD/USD 0.00025, EUR/AUD
  // 0.00035); cross AUD-NZD likuiditasnya di antara keduanya.
  'AUD/NZD': 0.00030,
  // CHF/JPY ditambahkan 2026-08-08 (pair_workflow.md folder professional_llm_trader,
  // Tahap 2d) — WAJIB diisi sebelum pair ini live, pelajaran dari insiden AUD/NZD di
  // atas (lupa isi = diam-diam ke-skip dari cost_expectancy tanpa tanda apa pun).
  // Skala satuan sama seperti pair JPY-quoted lain (EUR/JPY 0.025, GBP/JPY 0.035,
  // AUD/JPY 0.025) — CHF/JPY likuiditasnya di antara EUR/JPY & GBP/JPY.
  'CHF/JPY': 0.030,
};

// R-multiple realized SEBELUM vs SESUDAH biaya spread, per setup closed (tp/sl).
// Risk (1R) = |entry_mid - sl|; gross R menang = st.rr (risk_reward tersimpan saat
// setup dibuat) atau dihitung ulang dari tp kalau rr kosong; gross R kalah = -1 by
// definisi. Cost dalam satuan R = spread_price / risk (dibayar sekali round-trip,
// masuk DAN keluar posisi) — dikurangkan dari gross R either arah (menang jadi
// lebih kecil, kalah jadi lebih besar), sama seperti biaya riil bekerja. Pure
// function, tidak menyentuh data mentah setup — murni untuk agregat expectancy.
function _costAdjustedR(st) {
  if (st.status !== 'tp' && st.status !== 'sl') return null;
  const spread = SPREAD_PRICE_ESTIMATE[st.label];
  if (spread == null) return null;
  const nums = s => (String(s).match(/[\d.]+/g) || []).map(Number).filter(n => !isNaN(n));
  const e = nums(st.entry_zone), slNum = nums(st.sl)[0], tpNum = nums(st.tp)[0];
  if (!e.length || slNum == null) return null;
  const entryMid = (Math.min(...e) + Math.max(...e)) / 2;
  const risk = Math.abs(entryMid - slNum);
  if (!risk) return null;
  let grossR;
  if (st.status === 'sl') {
    grossR = -1;
  } else {
    // BUG DITEMUKAN & DIFIX (2026-07-29, audit lanjutan celah kesalahan trader):
    // prioritas dibalik — geometri RIIL (tp/entry_zone/sl yang benar-benar tersimpan)
    // sekarang menang atas `rr` (target saat setup dibuat/direfine). `rr` cuma cache;
    // kalau level di-refine tapi `structured.risk_reward` kebetulan null di generate
    // itu, `rr` lama bisa meleset dari level FINAL yang sebenarnya dipakai. Fallback ke
    // `rr` tersimpan HANYA kalau tp memang tidak ada (data lama/tak lengkap).
    grossR = tpNum != null ? Math.round((Math.abs(tpNum - entryMid) / risk) * 100) / 100
      : (typeof st.rr === 'number' ? st.rr : null);
    if (grossR == null) return null;
  }
  const costR = spread / risk;
  return { grossR, netR: grossR - costR };
}

// Rata-rata expectancy R gross vs net-biaya lintas setup closed yang punya data
// spread & level lengkap. n bisa < (tp+sl) kalau sebagian pair/level tidak
// terhitung (fail-open per-entri, bukan all-or-nothing).
// BUG DITEMUKAN & DIFIX (2026-07-29, audit lanjutan): pair yang tidak ada di
// SPREAD_PRICE_ESTIMATE dulu diam-diam dikecualikan dari n tanpa tanda apa pun sama
// sekali (persis insiden AUD/NZD 2026-07-28, baru ketahuan manual). `missing_spread_table`
// sekarang merekam label pair closed (tp/sl) mana saja yang hilang dari tabel spread —
// supaya gap serupa di pair baru langsung kelihatan di payload, bukan nunggu ketahuan lagi.
function _aggCostExpectancy(arr) {
  const rs = arr.map(_costAdjustedR).filter(Boolean);
  const missingSpreadTable = [...new Set(
    (arr || [])
      .filter(x => x && (x.status === 'tp' || x.status === 'sl') && SPREAD_PRICE_ESTIMATE[x.label] == null)
      .map(x => x.label)
  )];
  if (!rs.length) return { n: 0, avg_r_gross: null, avg_r_net: null, missing_spread_table: missingSpreadTable };
  const avg = key => +(rs.reduce((a, r) => a + r[key], 0) / rs.length).toFixed(2);
  return { n: rs.length, avg_r_gross: avg('grossR'), avg_r_net: avg('netR'), missing_spread_table: missingSpreadTable };
}

// PLAN (2026-07-20, item #5 diskusi user): kalibrasi confidence AI — win-rate
// dipecah per level confidence yang AI nyatakan sendiri saat setup dibuat (field
// `confidence` di setup_log, lihat instruksi JSON ohlcv_analyze). Tujuan: AI yang
// terkalibrasi baik seharusnya win-rate "tinggi" > "sedang" > "rendah"; kalau flat
// atau terbalik, confidence-nya tidak informatif (jangan dipakai untuk sizing).
// Hanya closed (tp/sl) yang dihitung, sama seperti win_rate_raw.
function _confidenceCalibration(arr) {
  const out = {};
  for (const level of ['tinggi', 'sedang', 'rendah']) {
    const sub = arr.filter(x => x.confidence === level && (x.status === 'tp' || x.status === 'sl'));
    const tp = sub.filter(x => x.status === 'tp').length;
    out[level] = { n: sub.length, win_rate: sub.length ? Math.round(tp / sub.length * 100) : null };
  }
  return out;
}

// [SISTEM HAKIM] kalibrasi (2026-07-29, diskusi user — "cari cara mengukurnya tanpa
// merusak statistika kita"): pola PERSIS _confidenceCalibration di atas, field BARU
// murni aditif (`sistem_hakim`, ditulis saat setup dibuat/di-refine — lihat penulisan
// setup_log_auto), TIDAK menyentuh field/kalibrasi yang sudah ada. Tujuannya membedakan
// win-rate setup yang "fired" (Sistem Hakim memaksa conflict='arah', biasanya lalu
// ditahan Flip Guard sebagai whipsaw) vs "clear" (cbDir tersedia & dicek, tidak ada
// konflik) — kalau "fired" TIDAK kalah dari "clear" dalam sampel yang cukup, itu sinyal
// Sistem Hakim mungkin cuma menahan sinyal yang sebenarnya sah (noise, bukan filter
// berguna). n kecil di awal (fitur baru) — jangan disimpulkan apa pun sebelum n memadai.
// Bucket ketiga "corrected" (2026-08-05, audit kasus AUDNZD:1785849311337): cbDir
// SEARAH dgn bias teknikal tapi AI sendiri salah mengklaim 'konflik' — Sistem Hakim
// mengoreksi balik ke 'searah'/'none'. Dipisah dari "clear" supaya kalibrasi bisa
// melihat apakah koreksi ini justru menyelamatkan setup yang sebenarnya valid.
function _sistemHakimCalibration(arr) {
  const out = {};
  for (const tag of ['fired', 'clear', 'corrected']) {
    const sub = arr.filter(x => x.sistem_hakim === tag && (x.status === 'tp' || x.status === 'sl'));
    const tp = sub.filter(x => x.status === 'tp').length;
    out[tag] = { n: sub.length, win_rate: sub.length ? Math.round(tp / sub.length * 100) : null };
  }
  return out;
}

// Agregat statistik dari log setup. Ambiguous TIDAK masuk pembagi win-rate manapun.
// PLAN U-1: dua metrik — win_rate_raw (semua tp/sl apa adanya, TIDAK PERNAH disensor)
// dan win_rate_adjusted (sl berlabel loss_label dikeluarkan dari pembagi). `win_rate`
// lama tetap ada = alias raw (kompatibilitas UI/prompt existing). `canceled` (status
// baru U-3, auto-cancel virtual) TIDAK masuk pembagi win-rate manapun, sama seperti
// ambiguous — cukup dihitung terpisah.
function _aggSetupStats(arr) {
  const by = s => arr.filter(x => x.status === s).length;
  const tp = by('tp'), sl = by('sl');
  const slEntries = arr.filter(x => x.status === 'sl');
  const lossCauses = { teknikal: 0, fundamental_shock: 0, fakeout_sl: 0 };
  for (const x of slEntries) {
    if (x.loss_label === 'fundamental_shock') lossCauses.fundamental_shock++;
    else if (x.loss_label === 'fakeout_sl') lossCauses.fakeout_sl++;
    else lossCauses.teknikal++;
  }
  const slAdjusted = lossCauses.teknikal; // sl berlabel dikeluarkan dari pembagi adjusted
  const winRateRaw = (tp + sl) > 0 ? Math.round(tp / (tp + sl) * 100) : null;
  return {
    total: arr.length,
    pending: by('pending'), open: by('open'),
    tp, sl, ambiguous: by('ambiguous'), expired: by('expired'), stale: by('stale') + by('invalid'),
    canceled: by('canceled'),
    win_rate: winRateRaw,
    win_rate_raw: winRateRaw,
    win_rate_adjusted: (tp + slAdjusted) > 0 ? Math.round(tp / (tp + slAdjusted) * 100) : null,
    loss_causes: lossCauses,
    // Expectancy R gross vs net-biaya spread (estimasi) — lihat _aggCostExpectancy.
    cost_expectancy: _aggCostExpectancy(arr),
    // Kalibrasi confidence AI (win-rate per level tinggi/sedang/rendah).
    confidence_calibration: _confidenceCalibration(arr),
    // [SISTEM HAKIM] kalibrasi win-rate fired vs clear — lihat _sistemHakimCalibration.
    sistem_hakim_calibration: _sistemHakimCalibration(arr),
    // PLAN U-5a: manajemen posisi VIRTUAL dilaporkan TERPISAH — makna win_rate di
    // atas TIDAK berubah (tetap kinerja ghost/pasif apa adanya).
    management: _aggManagementStats(arr),
    // PLAN U-3 lanjutan (2026-07-24): counterfactual pending yang dibatalkan via Flip
    // Guard non-whipsaw — lihat _evaluateCanceledGhost/_aggCancelFlipGhostStats di atas.
    cancel_flip_ghost: _aggCancelFlipGhostStats(arr),
    // (2026-08-08) counterfactual kandidat yang ditahan Gate D/B/A — lihat
    // _aggGateRejectGhostStats di atas.
    gate_reject_ghost: _aggGateRejectGhostStats(arr),
  };
}

// PLAN U-7: hapus blok `management`/`cancel_flip_ghost`/`gate_reject_ghost` (U-5a/U-3
// lanjutan/2026-08-08) dari agregat sebelum dikirim ke payload PUBLIK — diagnostik
// keputusan AI eksperimen HANYA boleh terlihat lewat scope=auto (REVISI VISIBILITAS).
// Field informasi U-1 (win_rate_raw/adjusted, loss_causes) tetap ikut apa adanya karena
// bukan bagian tiga blok itu.
function _omitManagement(stats) {
  const { management, cancel_flip_ghost, gate_reject_ghost, ...rest } = stats;
  return rest;
}

// PLAN U-7: ringkasan consistency_log:v1 (uji konsistensi LLM 3x/hari, U-3) untuk
// payload developer scope=auto. List Redis (LPUSH+LTRIM cap 60 di daemon) — dibaca
// penuh di sini (bukan endpoint publik/sering-dipanggil, hemat Redis tidak kritis).
async function _consistencySummary(read = redisCmd) {
  try {
    const raw = await read('LRANGE', 'consistency_log:v1', '0', '-1');
    const entries = Array.isArray(raw)
      ? raw.map(s => { try { return JSON.parse(s); } catch (e) { return null; } }).filter(Boolean)
      : [];
    // AATAS (2026-08-22): angka agregat discope ke populasi kebijakan AATAS, alasan yang
    // SAMA dengan reset statistik setup (_statsPayloadFromLog). Konsistensi = properti
    // PROMPT + model ("kalau AI ditanya 3x, jawabannya sama tidak?"). AATAS mengganti
    // prompt jalur auto seluruhnya, jadi 24 sampel lama menjawab pertanyaan tentang
    // prompt yang sudah tidak dipakai auto-entry — menggabungkannya membuat angkanya
    // tidak berarti apa-apa, persis kesalahan yang dihindari di reset win rate.
    // Entri tidak punya `policy_v` (probe tidak menyimpan setup), jadi keanggotaan
    // populasi direkonstruksi dari `ts` — sah di sini karena `ts`-nya waktu probe
    // benar-benar jalan, bukan estimasi retroaktif atas data pihak lain.
    // `recent` TIDAK difilter (pola sama tabel Riwayat Setup): riwayat mentah tetap
    // bisa dibaca, cuma tidak ikut dihitung.
    const inAatas = e => {
      const v = policyVersionForTs(e && e.ts);
      return typeof v === 'number' && v >= AATAS_EPOCH;
    };
    const scoped = entries.filter(inAatas);
    const identical = scoped.filter(e => e.bias_identical).length;
    return {
      total: scoped.length,
      bias_identical: identical,
      bias_identical_pct: scoped.length ? Math.round(identical / scoped.length * 100) : null,
      recent: entries.slice(0, 10),
      from_policy_v: AATAS_EPOCH,
    };
  } catch (e) { return { total: 0, bias_identical: 0, bias_identical_pct: null, recent: [], from_policy_v: AATAS_EPOCH }; }
}

// Baca `calendar_actual_latency_log:v1` (list Redis, cap 100 — vps/daemon.js) dan
// ringkas via _summarizeLatency. Best-effort seperti _consistencySummary.
// SENGAJA TIDAK discope ke populasi AATAS (beda dari _consistencySummary di atas):
// ini mengukur seberapa cepat pipeline data kalender mendapat angka rilis aktual —
// murni infrastruktur, tidak ada hubungannya dengan cara AI mengambil keputusan.
// Membuangnya cuma akan menghapus data infra yang masih berlaku tanpa alasan.
async function _pipelineLatencySummary(read = redisCmd) {
  try {
    const raw = await read('LRANGE', 'calendar_actual_latency_log:v1', '0', '-1');
    const entries = Array.isArray(raw)
      ? raw.map(s => { try { return JSON.parse(s); } catch (e) { return null; } }).filter(Boolean)
      : [];
    return _summarizeLatency(entries);
  } catch (e) { return { n: 0, avg_min: null, median_min: null, min_min: null, max_min: null }; }
}

// Riset tambahan (2026-07-20, item #4 diskusi user): ringkas seberapa cepat pipeline
// Daun Merah "tahu" angka rilis makro aktual, dari `calendar_actual_latency_log:v1`
// (ditulis daemon `pollCalendarLatency`, poll tiap 10 menit — lihat vps/daemon.js).
// latency_ms = jarak waktu rilis terjadwal -> field `actual` calendar_v1 terisi.
// Pure function atas array entries (bukan I/O) supaya testable tanpa Redis.
function _summarizeLatency(entries) {
  const ms = (entries || []).map(e => e && e.latency_ms).filter(n => typeof n === 'number' && n >= 0);
  if (!ms.length) return { n: 0, avg_min: null, median_min: null, min_min: null, max_min: null };
  const sorted = [...ms].sort((a, b) => a - b);
  const toMin = v => Math.round(v / 60000);
  const mid = sorted.length % 2
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return {
    n: ms.length,
    avg_min: toMin(ms.reduce((a, b) => a + b, 0) / ms.length),
    median_min: toMin(mid),
    min_min: toMin(sorted[0]),
    max_min: toMin(sorted[sorted.length - 1]),
  };
}

// PLAN U-7: payload developer-only scope=auto — agregat `setup_log_auto:v1`
// dievaluasi TERPISAH dari `setup_log:v1` (tidak pernah digabung satu array, aturan
// satu-array-satu-sumber), + blok `management` (U-5a) + ringkasan konsistensi (U-3).
function _statsPayloadFromLog(log) {
  // Rekonstruksi versi kebijakan untuk entri LAMA (dibuat sebelum stempel `policy_v`
  // ada, 2026-08-18) — dihitung SAAT DIBACA, TIDAK pernah ditulis balik ke Redis:
  // `policy_v` = fakta yang direkam saat setup lahir, `policy_v_est` = perkiraan dari
  // `ts` (prinsip U-5a — rekonstruksi tidak boleh menyamar jadi data asli). Salinan
  // dangkal HANYA untuk entri yang perlu (entri baru dipakai apa adanya, nol overhead).
  const decorated = (log || []).map(s => {
    if (!s || s.policy_v != null) return s;
    const est = policyVersionForTs(s.ts);
    return est == null ? s : { ...s, policy_v_est: est };
  });
  log = decorated;
  // AATAS (2026-08-22, permintaan eksplisit user): angka AGREGAT direset ke populasi
  // kebijakan baru — dihitung ULANG hanya dari setup ber-`policy_v` (atau `policy_v_est`
  // untuk entri lama) >= AATAS_EPOCH. Alasannya bukan kosmetik: sebelum AATAS, arah
  // trade ditentukan teknikal dulu dengan makro sebagai catatan kaki; sesudahnya makro
  // yang jadi gate. Win-rate gabungan dua arsitektur itu tidak menjawab pertanyaan apa
  // pun. Entri TANPA policy_v maupun policy_v_est (ts korup) DIKELUARKAN dari agregat —
  // tidak bisa dipastikan milik populasi mana, jangan ditebak.
  //
  // `recent` (tabel Riwayat Setup) & `symbols[k].history` SENGAJA TIDAK difilter: histori
  // lengkap tetap terlihat apa adanya, cuma tidak ikut dihitung. Ini permintaan user yang
  // spesifik — reset statistik, BUKAN menyembunyikan riwayat.
  const aatasLog = log.filter(_isAatasEpochSetup);
  const bySymbol = {};
  for (const s of log) { (bySymbol[s.symbol] = bySymbol[s.symbol] || []).push(s); }
  const symbols = {};
  for (const k of Object.keys(bySymbol)) {
    symbols[k] = _aggSetupStats(bySymbol[k].filter(_isAatasEpochSetup));
    symbols[k].history = bySymbol[k];
  }
  // `recent` dulu di-cap slice(0,10) di sini + dashboard sengaja bikin tabel selalu
  // 10 baris tanpa filter/paginasi. Sekarang dikirim penuh (log sudah newest-first,
  // ditulis via unshift) — dashboard yang paginasi client-side supaya bisa filter
  // status/pair tanpa kehilangan baris lama di luar 10 teratas.
  // `policy_epochs` ikut dikirim (developer scope saja — kedua pemanggil fungsi ini
  // adalah jalur scope=auto) supaya siapa pun yang menganalisis statistiknya tidak
  // perlu membuka source code untuk tahu versi berapa artinya apa: tiap epoch bawa
  // tanggal, label perubahan, dan `impact` (entry/pair_set/levels/exit/context/eval)
  // sebagai panduan di mana sampel LAYAK dibelah.
  // `stats_from_policy_v` ikut dikirim supaya dashboard bisa menjelaskan sendiri kenapa
  // angkanya nol/kecil (bukan "data hilang") tanpa siapa pun harus membuka source code.
  const grouped = groupHistory(aatasLog);
  const aggregateGroups = groups => Object.fromEntries(Object.entries(groups).map(([key, rows]) => [key, operationSummary(rows, _aggSetupStats(rows), rows.map(_costAdjustedR).filter(Boolean).map(r => r.netR))]));
  return { symbols, global: _aggSetupStats(aatasLog), by_policy: aggregateGroups(grouped.policies), by_strategy: aggregateGroups(grouped.strategies), by_pair_direction: aggregateGroups(grouped.pairDirections), by_environment: aggregateGroups(grouped.environments), shadow_enabled: SHADOW_ENABLED, recent: log, policy_epochs: POLICY_EPOCHS, stats_from_policy_v: AATAS_EPOCH };
}

// BUG DITEMUKAN & DIFIX (2026-07-25, diskusi user — status 'tp' palsu tersimpan di
// GC=F ts 1784708110704 padahal harga riil belum kena TP): siklus GET->evaluate->SET
// pasif di sini dulu TANPA lock, sementara jalur refine (ohlcv_analyze?auto=1, lihat
// `stalePending`) menulis array yang SAMA pakai lock `lock:setuplog_write:*`. Kalau
// keduanya jalan berdekatan waktu, yang menang timpa-menimpa (last-write-wins di
// seluruh array) — bisa membekukan hasil evaluasi basi (dihitung dari level SEBELUM
// refine) sambil field lain (entry/sl/tp/ts) sudah keburu ter-refine. Sekarang seluruh
// siklus GET->evaluate->SET di sini dibungkus lock YANG SAMA supaya saling eksklusif
// dengan refine. Kalau lock sedang dipegang pihak lain, skip evaluasi pasif tick ini
// (fail-open — baca snapshot mentah apa adanya, dicoba lagi tick berikutnya) daripada
// ikut menulis dan berpotensi menimpa balik perubahan yang sedang berlangsung.
// Efisiensi command Redis (2026-08-15, audit dashboard Upstash — 326K/500K
// command/bulan): 3 titik di _buildAutoScopeStats dulu masing-masing loop N
// GET ohlcv:<sym>:1h terpisah (1 command/symbol). MGET satu command untuk
// semua symbol yang belum ada di cache lokal candlesBySymbol — fail-open per
// BATCH (bukan per-symbol lagi, tapi filosofi sama: gagal = dicoba tick
// berikutnya, bukan macet permanen).
async function _fetchCandlesInto(symbols, candlesBySymbol) {
  const missing = [...new Set(symbols)].filter(sym => sym && !candlesBySymbol[sym]);
  if (!missing.length) return;
  try {
    const results = await redisCmd('MGET', ...missing.map(sym => `ohlcv:${sym}:1h`));
    missing.forEach((sym, i) => {
      const r = results && results[i];
      if (!r) return;
      try { candlesBySymbol[sym] = JSON.parse(r); } catch (e) { /* candle korup -> symbol itu tetap pending */ }
    });
  } catch (e) { /* Redis gagal -> semua symbol di batch ini tetap tak ter-update, dicoba lagi tick berikutnya */ }
}

// Dedup KHUSUS sumber cron 5-menit yang dobel (GH Actions setup-tp-sl-watch.yml
// + node-cron internal vps/daemon.js, keduanya `*/5 * * * *` tanpa saling tahu —
// lihat komentar startScheduler Q-7). Trigger event-driven (harga baru saja
// sentuh TP/SL, `maybeTriggerSetupWatch`) TIDAK PERNAH kirim `source=cron5`,
// jadi TIDAK PERNAH kena skip di sini — itu jalur cepat Q-7 yang justru harus
// selalu diproses penuh. Window (3 menit) SENGAJA lebih pendek dari interval
// cron (5 menit) — pola sama `OHLCV_SYNC_DEDUP_WINDOW_MS`, supaya tiap siklus
// tetap dapat 1x evaluasi penuh, cuma pemicu KEDUA yang datang belakangan
// (dobel identik) yang di-skip. Dev console memakai `source=dashboard` untuk
// membaca riwayat tanpa evaluasi.
const SETUP_STATS_CRON5_DEDUP_WINDOW_MS = 3 * 60 * 1000;
const SETUP_STATS_LAST_RUN_KEY = 'setup_stats_auto:last_run_at';

async function _cheapAutoScopeStats() {
  const rawFallback = await redisCmd('GET', 'setup_log_auto:v1');
  let logFallback = rawFallback ? JSON.parse(rawFallback) : [];
  if (!Array.isArray(logFallback)) logFallback = [];
  return {
    scope: 'auto', ..._statsPayloadFromLog(logFallback),
    consistency: await _consistencySummary(), pipeline_latency: await _pipelineLatencySummary(),
  };
}

async function readAutoDashboardHistory({ url, token }) {
  async function read(...args) {
    if (!url || !token) throw new Error('Redis tidak dikonfigurasi');
    const reply = await redisRequest(url, token, args);
    if (reply.error || reply.result === undefined) throw new Error('Redis tidak dapat dibaca');
    return reply.result;
  }
  const raw = await read('GET', AUTO_SETUP_LOG_KEY);
  const log = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(log)) throw new Error('Format riwayat tidak valid');
  const latest = log.reduce((ts, row) => Number.isFinite(row?.ts) ? Math.max(ts, row.ts) : ts, 0);
  return { read, log, latest };
}

async function autoDashboardStatsHandler(req, res, paused) {
  res.setHeader('Cache-Control', 'private, no-store');
  const secret = process.env.CRON_SECRET;
  if (!secret || !['x-admin-secret', 'x-cron-secret'].some(header => safeEqual(req.headers[header] || '', secret))) {
    return res.status(401).json({ error: 'Akses dashboard AATAS ditolak' });
  }
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'GET only' });
  }

  try {
    const active = resolveRedisCredentials();
    const sources = [active];
    // Migrasi Redis meninggalkan riwayat yang lebih baru di akun 1. Saat jeda,
    // tampilkan satu riwayat utuh dari sumber dengan setup terbaru.
    if (paused && active.account === 2) sources.push(resolveRedisCredentials(1));
    const results = await Promise.allSettled(sources.map(readAutoDashboardHistory));
    const histories = results.filter(result => result.status === 'fulfilled').map(result => result.value);
    const history = histories.reduce((best, item) => !best || item.latest > best.latest ? item : best, null);
    if (!history) throw new Error('Riwayat tidak tersedia');
    const [consistency, pipeline_latency, ai_health] = await Promise.all([
      _consistencySummary(history.read),
      _pipelineLatencySummary(history.read),
      paused ? null : _getAatasAiHealth(),
    ]);
    return res.status(200).json({
      scope: 'auto', paused, ..._statsPayloadFromLog(history.log),
      history_latest_at: history.latest || null, consistency, pipeline_latency, ai_health,
    });
  } catch {
    return res.status(503).json({ error: 'Riwayat AATAS sementara tidak dapat dibaca', paused });
  }
}

async function _buildAutoScopeStats() {
  const setupLogKey = AUTO_SETUP_LOG_KEY;
  const lockKey = `lock:setuplog_write:${setupLogKey}`;
  const gotLock = await redisCmd('SET', lockKey, '1', 'NX', 'EX', '10').catch(() => null);
  if (gotLock !== 'OK') return _cheapAutoScopeStats();
  try {
  const raw = await redisCmd('GET', setupLogKey);
  if (!raw) {
    await redisCmd('SET', SETUP_STATS_LAST_RUN_KEY, new Date().toISOString(), 'EX', '900').catch(() => {});
    return {
      scope: 'auto', symbols: {}, global: _aggSetupStats([]), recent: [], policy_epochs: POLICY_EPOCHS, stats_from_policy_v: AATAS_EPOCH,
      consistency: await _consistencySummary(), pipeline_latency: await _pipelineLatencySummary(),
    };
  }
  let log = JSON.parse(raw);
  if (!Array.isArray(log)) log = [];
  const active = [...new Set(log.filter(s => s && (s.status === 'pending' || s.status === 'open')).map(s => s.symbol))];
  // Academy shadow: setup closed/canceled tetap dapat reaction sheet untuk skenario
  // yang didaftarkan SEBELUM event. Hanya symbol dengan reaction belum tersimpan yang
  // ikut MGET; sesudah lengkap/unavailable terminal, ia tidak menambah beban tick lagi.
  const academyNow = Date.now();
  const academyReactionPending = SHADOW_ENABLED ? log.filter(s => s?.academy_shadow?.event_scenarios?.some(scenario => {
    const eventMs = Date.parse(scenario?.event_at || '');
    return scenario?.scenario_id
      && !s.academy_shadow?.event_reactions?.[scenario.scenario_id]
      && Number.isFinite(eventMs)
      && academyNow >= eventMs + 3 * 3600000;
  })) : [];
  const optimizationPending = SHADOW_ENABLED ? log.filter(s => ['waiting_zone', 'confirmed', 'filled', 'unavailable'].includes(s?.entry_optimization_shadow?.state)) : [];
  const candleSymbols = [...new Set([
    ...active,
    ...academyReactionPending.map(s => s.symbol).filter(Boolean),
    ...optimizationPending.map(s => s.symbol).filter(Boolean),
  ])];
  const candlesBySymbol = {};
  let calendarEvents = [];
  let newsItems = [];
  await Promise.all([
    _fetchCandlesInto(candleSymbols, candlesBySymbol),
    (async () => {
      if (!candleSymbols.length) return;
      try {
        const [thisWeek, nextWeek] = await Promise.all([
          redisCmd('GET', 'calendar_v1'),
          redisCmd('GET', 'calendar_next_v1'),
        ]);
        const ev1 = thisWeek ? (JSON.parse(thisWeek).events || []) : [];
        const ev2 = nextWeek ? (JSON.parse(nextWeek).events || []) : [];
        calendarEvents = [...ev1, ...ev2];
      } catch (e) { /* kalender gagal -> deteksi fundamental_shock diskip */ }
    })(),
    (async () => {
      if (!active.length) return;
      newsItems = await _fetchRecentNewsItems();
    })(),
  ]);
  const before = JSON.stringify(log);
  // Q-7 (2026-07-28, diskusi user — TP/SL telat diketahui karena satu-satunya
  // trigger evaluasi sebelumnya cuma buka dev-auto-entry.html manual/slot
  // auto-entry 2x/hari): snapshot status SEBELUM _evaluateSetups mutasi objek
  // in-place, supaya transisi ke tp/sl/ambiguous di bawah bisa dideteksi lalu
  // di-push ke dev (lihat _notifySetupOutcome) — bukan diam-diam ketinggalan
  // sampai request berikutnya.
  const statusBeforeById = new Map(JSON.parse(before).map(s => [s.id, s.status]));
  const choppyBeforeById = new Map(JSON.parse(before).map(s => [s.id, s.choppy_management?.status]));
  log = _evaluateSetups(log, candlesBySymbol, Date.now(), calendarEvents, newsItems);
  // Track 1 (2026-08-04): invalidasi teknikal deterministik — SETELAH _evaluateSetups
  // supaya `closed_t` (kalau ada) jadi boundary prioritas TP/SL asli. Candle SAMA
  // (candlesBySymbol sudah difetch di atas untuk `active`), nol fetch tambahan.
  log = _evaluateTechInvalidation(log, candlesBySymbol);
  const managedPending = log.filter(isManagedPending); // reaktif + preventif (fix 2026-09-07, lihat isManagedPending)
  if (managedPending.length) {
    await _fetchCandlesInto(managedPending.map(s => s.symbol), candlesBySymbol);
    log = _evaluateManaged(log, candlesBySymbol);
  }
  // PLAN U-3 lanjutan (2026-07-24): sama pola managedPending di atas, tapi untuk ghost
  // cancel-flip (lihat _evaluateCanceledGhost) — symbol yang cuma dikenal lewat pending
  // yang sudah dibatalkan mungkin belum ada di `active`/candlesBySymbol sama sekali.
  const ghostPending = log.filter(s => s && s.status === 'canceled' && GHOST_TRACKED_CANCEL_REASONS.has(s.canceled_reason) && !s.ghost_status);
  if (ghostPending.length) {
    await _fetchCandlesInto(ghostPending.map(s => s.symbol), candlesBySymbol);
    log = _evaluateCanceledGhost(log, candlesBySymbol, Date.now());
  }
  // Tidak pernah mengubah status/level/setup produksi: hanya menempelkan hasil reaction
  // deterministik pada envelope Academy yang sudah ada. Error tetap fail-open.
  if (SHADOW_ENABLED) try {
    const academyApplied = applyCompletedEventReactions(log, candlesBySymbol, calendarEvents, Date.now());
    if (academyApplied.changed) log = academyApplied.records;
  } catch (e) { console.warn('Academy reaction shadow gagal (diabaikan):', e.message); }
  // PLAN AH: evaluator entry gabungan AATAS+Prime hanya memperbarui envelope shadow.
  // Status/fill/SL/TP produksi di record induk tidak pernah dibaca balik dari hasil ini.
  if (SHADOW_ENABLED) try {
    const optimizationApplied = applyEntryOptimizationShadow(log, candlesBySymbol, Date.now());
    if (optimizationApplied.changed) log = optimizationApplied.records;
  } catch (e) { console.warn('AATAS Entry Optimalization shadow gagal (diabaikan):', e.message); }
  const after = JSON.stringify(log);
  if (after !== before) await persistSetupLog(setupLogKey, log);
  await _finalizeSetupTransitions(log, statusBeforeById, choppyBeforeById);
  await redisCmd('SET', SETUP_STATS_LAST_RUN_KEY, new Date().toISOString(), 'EX', '900').catch(() => {});
  return {
    scope: 'auto', ..._statsPayloadFromLog(log),
    consistency: await _consistencySummary(), pipeline_latency: await _pipelineLatencySummary(),
  };
  } finally { redisCmd('DEL', lockKey).catch(() => {}); }
}

async function _finalizeAcademyRanking(slotId, expectedLabels, setupLog) {
  if (!SHADOW_ENABLED || !slotId) return null;
  try {
    const [rejectRaw, skipRaw] = await Promise.all([
      redisCmd('LRANGE', 'aatas_reject_log:v1', '0', '199'),
      redisCmd('LRANGE', 'auto_skip_log', '0', '199'),
    ]);
    const parseList = rows => (Array.isArray(rows) ? rows : []).map(row => {
      try { return typeof row === 'string' ? JSON.parse(row) : row; } catch (e) { return null; }
    }).filter(Boolean);
    const ranking = rankAcademyCohort([
      ...(Array.isArray(setupLog) ? setupLog : []),
      ...parseList(rejectRaw),
      ...parseList(skipRaw),
    ], slotId, expectedLabels);
    ranking.finalized_at = new Date().toISOString();
    const seenKey = `aatas_academy_rank_seen:${slotId.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(0, 120)}`;
    const first = await redisCmd('SET', seenKey, '1', 'NX', 'EX', String(45 * 86400));
    if (first === 'OK') {
      await redisCmd('LPUSH', 'aatas_academy_rank:v1', JSON.stringify(ranking));
      await redisCmd('LTRIM', 'aatas_academy_rank:v1', '0', '399');
    }
    return ranking;
  } catch (e) {
    console.warn('Academy ranking shadow gagal (diabaikan):', e.message);
    return null;
  }
}

async function setupStatsHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    // PLAN U-7 (REVISI VISIBILITAS): scope=auto developer-only dicek PALING AWAL —
    // jalur ini TIDAK PERNAH menyentuh setup_log:v1, murni terpisah dari payload
    // publik di bawah. Tanpa CRON_SECRET valid, JANGAN masuk sini (fall through ke
    // publik biasa — tidak ada respons yang membocorkan keberadaan scope ini).
    if (req.query.scope === 'auto' && _isCronCallReq(req)) {
      if (req.query.source === 'cron5') {
        try {
          const lastRunAt = await redisCmd('GET', SETUP_STATS_LAST_RUN_KEY);
          if (isCronDedupFresh(lastRunAt, Date.now(), SETUP_STATS_CRON5_DEDUP_WINDOW_MS)) {
            return res.status(200).json({ ...(await _cheapAutoScopeStats()), ai_health: await _getAatasAiHealth() });
          }
        } catch (e) { /* dedup check gagal -> fail-open, tetap evaluasi penuh */ }
      }
      const stats = await _buildAutoScopeStats();
      let academy = null;
      if (req.query.source === 'academy_finalize') {
        const slotId = String(req.query.academy_slot_id || '').trim().slice(0, 160);
        const expectedLabels = String(req.query.academy_expected || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 10);
        academy = await _finalizeAcademyRanking(slotId, expectedLabels, stats.recent);
      }
      return res.status(200).json({ ...stats, ai_health: await _getAatasAiHealth(), academy: academy || undefined });
    }

    const raw = await redisCmd('GET', 'setup_log:v1');
    if (!raw) return res.status(200).json({ symbols: {}, global: _omitManagement(_aggSetupStats([])), recent: [] });
    let log = JSON.parse(raw);
    if (!Array.isArray(log)) log = [];
    // Evaluasi lazy hanya symbol yang punya setup aktif — hemat Redis call
    const active = [...new Set(log.filter(s => s && (s.status === 'pending' || s.status === 'open')).map(s => s.symbol))];
    // PLAN U-2: currency strength (global, lintas 14 pair FX) numpang response ini
    // supaya U-4 bisa tampil tanpa call baru — gabung ke fetch candle yang sudah ada
    // (dedup symbol yang overlap dengan `active`, bukan fetch dobel).
    const strengthSymbols = [...new Set(FX_PAIRS_FOR_STRENGTH.map(p => p.symbol))];
    const candlesBySymbol = {};
    let calendarEvents = [];
    let newsItems = [];
    await Promise.all([
      ...[...new Set([...active, ...strengthSymbols])].map(async sym => {
        try {
          const r = await redisCmd('GET', `ohlcv:${sym}:1h`);
          if (r) candlesBySymbol[sym] = JSON.parse(r);
        } catch (e) { /* candle hilang → setup symbol itu tetap pending / strength skip pair ini */ }
      }),
      // Kalender dipakai deteksi fundamental_shock (PLAN U-1) — hanya perlu kalau ada
      // setup aktif yang bisa berpindah status ke 'sl' di tick ini. calendar_v1/next_v1
      // sama seperti dipakai ohlcvAnalyzeHandler, gagal fetch = fail-open (label kosong).
      (async () => {
        if (!active.length) return;
        try {
          const [thisWeek, nextWeek] = await Promise.all([
            redisCmd('GET', 'calendar_v1'),
            redisCmd('GET', 'calendar_next_v1'),
          ]);
          const ev1 = thisWeek ? (JSON.parse(thisWeek).events || []) : [];
          const ev2 = nextWeek ? (JSON.parse(nextWeek).events || []) : [];
          calendarEvents = [...ev1, ...ev2];
        } catch (e) { /* kalender gagal → deteksi fundamental_shock diskip, bukan crash */ }
      })(),
      (async () => {
        if (!active.length) return;
        newsItems = await _fetchRecentNewsItems();
      })(),
    ]);
    const before = JSON.stringify(log);
    log = _evaluateSetups(log, candlesBySymbol, Date.now(), calendarEvents, newsItems);
    // Track 1 (2026-08-04): invalidasi teknikal deterministik — SETELAH _evaluateSetups
    // supaya `closed_t` (kalau ada) jadi boundary prioritas TP/SL asli. Candle SAMA
    // (candlesBySymbol sudah difetch di atas untuk `active`), nol fetch tambahan.
    log = _evaluateTechInvalidation(log, candlesBySymbol);
    // PLAN U-5a: outcome manajemen (tighten_sl) dievaluasi SETELAH ghost pasif —
    // butuh candle symbol yang sudah punya intervention, mungkin di luar `active`
    // (posisi yang di-manage tapi status ghost-nya sudah tp/sl/dst) — fetch tambahan
    // best-effort, gagal = _evaluateManaged tetap jalan tanpa update (fail-open).
    const managedPending = log.filter(isManagedPending); // reaktif + preventif (fix 2026-09-07, lihat isManagedPending)
    if (managedPending.length) {
      await Promise.all([...new Set(managedPending.map(s => s.symbol))].map(async sym => {
        if (candlesBySymbol[sym]) return;
        try {
          const r = await redisCmd('GET', `ohlcv:${sym}:1h`);
          if (r) candlesBySymbol[sym] = JSON.parse(r);
        } catch (e) { /* symbol itu tetap tak ter-update, dicoba lagi tick berikutnya */ }
      }));
      log = _evaluateManaged(log, candlesBySymbol);
    }
    const after = JSON.stringify(log);
    // BUG DITEMUKAN & DIFIX (2026-07-25, audit lanjutan pasca-insiden GC=F): tick
    // evaluasi pasif di sini menulis setup_log:v1 TANPA lock, sementara jalur append
    // manual (ohlcvAnalyzeHandler, non-auto) SUDAH pakai lock `lock:setuplog_write:*`
    // untuk key yang sama. Race-nya lebih ringan dari kasus auto (manual tidak pernah
    // refine in-place, jadi tidak bisa fabrikasi status salah) tapi tetap bisa
    // lost-update: entri baru dari append hilang, atau transisi status hasil evaluate
    // ketimpa balik. Response tetap pakai `log` hasil evaluasi in-memory (selalu akurat
    // untuk request ini); yang dijaga lock cuma PERSIST-nya — fail-open kalau lock
    // dipegang pihak lain (dicoba lagi request berikutnya, pola sama _buildAutoScopeStats).
    if (after !== before) {
      const lk = 'lock:setuplog_write:setup_log:v1';
      const got = await redisCmd('SET', lk, '1', 'NX', 'EX', '10').catch(() => null);
      if (got === 'OK') {
        try { await redisCmd('SET', 'setup_log:v1', after); }
        finally { redisCmd('DEL', lk).catch(() => {}); }
      }
    }
    const bySymbol = {};
    for (const s of log) { (bySymbol[s.symbol] = bySymbol[s.symbol] || []).push(s); }
    const symbols = {};
    for (const k of Object.keys(bySymbol)) { symbols[k] = _aggSetupStats(bySymbol[k]); symbols[k].history = bySymbol[k]; }
    const strengthInput = FX_PAIRS_FOR_STRENGTH.map(p => ({ label: p.label, candles: candlesBySymbol[p.symbol] }));
    // PLAN U-7: blok `management` (U-5a) DIPINDAH keluar payload PUBLIK — hanya
    // muncul di scope=auto (di atas). Field informasi U-1 tetap publik apa adanya.
    const publicSymbols = {};
    for (const k of Object.keys(symbols)) publicSymbols[k] = _omitManagement(symbols[k]);
    return res.status(200).json({
      symbols: publicSymbols, global: _omitManagement(_aggSetupStats(log)), recent: log.slice(0, 10),
      pair_context: { strength: computeCurrencyStrength(strengthInput) },
    });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

const LOSS_LABELS = new Set(['fundamental_shock', 'fakeout_sl', 'invalid_manual']);
const SETUP_STATUSES = new Set(['pending', 'open', 'tp', 'sl', 'ambiguous', 'expired', 'stale', 'canceled', 'invalid']);

// PLAN U-1 Lapis 4: override admin — set/hapus loss_label + label_reason per id setup.
// Sama seperti fundamentalSeedHandler/journalImportHandler: header x-admin-secret ATAU
// x-cron-secret sama dengan CRON_SECRET.
//
// EXTENSION (2026-07-25, diskusi user — status 'tp' palsu di GC=F ts 1784708110704
// akibat race condition evaluate-vs-refine, lihat komentar _buildAutoScopeStats):
// selain loss_label, endpoint ini sekarang juga menerima `data_fix` opsional untuk
// mengoreksi status/filled_t/closed_t yang TERBUKTI korup oleh bug — BUKAN untuk
// mengubah hasil trade sesuka hati. `reason` WAJIB diisi (jejak audit), tersimpan di
// `data_fix_reason`/`data_fix_by:'admin'`/`data_fix_at`, terpisah dari `label_by`
// (auto/manual detection biasa) supaya jelas mana koreksi manual atas bug. Read-modify-
// write dibungkus lock yang SAMA dengan _buildAutoScopeStats/refine supaya endpoint ini
// sendiri tidak menambah race condition baru.
async function setupOverrideHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const CRON_SECRET = process.env.CRON_SECRET;
  const secret = req.headers['x-admin-secret'] || req.headers['x-cron-secret'];
  if (!CRON_SECRET || !safeEqual(secret || '', CRON_SECRET)) return res.status(401).json({ error: 'Unauthorized' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    let body = '';
    await new Promise(r => { req.on('data', c => body += c); req.on('end', r); });
    let parsed;
    try { parsed = JSON.parse(body); } catch (e) { return res.status(400).json({ error: 'Invalid JSON' }); }

    if (parsed?.scope === 'auto' && process.env.AATAS_PAUSED !== '0') {
      return res.status(503).json({ error: 'Operasional AATAS dijeda', paused: true });
    }
    const { id } = parsed || {};
    const lossLabel = parsed?.loss_label ?? null;
    const labelReason = parsed?.label_reason;
    const dataFix = parsed?.data_fix ?? null;
    if (!id) return res.status(400).json({ error: 'id required' });
    if (lossLabel !== null && !LOSS_LABELS.has(lossLabel)) {
      return res.status(400).json({ error: 'loss_label harus salah satu: fundamental_shock, fakeout_sl, invalid_manual, atau null' });
    }
    if (lossLabel !== null && (!labelReason || !String(labelReason).trim())) {
      return res.status(400).json({ error: 'label_reason wajib saat mengisi loss_label' });
    }
    if (dataFix) {
      if (!dataFix.reason || !String(dataFix.reason).trim()) {
        return res.status(400).json({ error: 'data_fix.reason wajib diisi' });
      }
      if (dataFix.status != null && !SETUP_STATUSES.has(dataFix.status)) {
        return res.status(400).json({ error: `data_fix.status harus salah satu: ${[...SETUP_STATUSES].join(', ')}` });
      }
      for (const k of ['filled_t', 'closed_t']) {
        if (dataFix[k] !== undefined && dataFix[k] !== null && !(Number.isFinite(dataFix[k]) && dataFix[k] > 0)) {
          return res.status(400).json({ error: `data_fix.${k} harus unix timestamp detik (angka > 0) atau null` });
        }
      }
      // (2026-08-28, fix fill hantu varian 2, POLICY_EPOCHS v34) `level_set_at` epoch
      // MILIDETIK (beda unit dari filled_t/closed_t yang detik) — dipakai _evaluateSetups
      // sebagai anchor scan fill pertama kali. WAJIB diisi (bukan null) kalau data_fix
      // mengembalikan status ke 'pending': tanpa ini, ts LAMA yang masih menempel akan
      // membuat evaluator langsung scan ulang candle historis yang sama dan mem-fill
      // ulang setup ini di detik yang sama persis (bug yang sedang diperbaiki di sini).
      if (dataFix.level_set_at !== undefined && dataFix.level_set_at !== null && !(Number.isFinite(dataFix.level_set_at) && dataFix.level_set_at > 0)) {
        return res.status(400).json({ error: 'data_fix.level_set_at harus unix timestamp milidetik (angka > 0) atau null' });
      }
    }

    // PLAN U-7: scope=auto melabel setup EKSPERIMEN (setup_log_auto:v1), default
    // (tanpa scope) tetap setup_log:v1 (manual) seperti semula U-1.
    const logKey = parsed?.scope === 'auto' ? 'setup_log_auto:v1' : 'setup_log:v1';
    const lockKey = `lock:setuplog_write:${logKey}`;
    const gotLock = await _acquireLockWithRetry(lockKey);
    if (!gotLock) {
      return res.status(409).json({ error: 'setup_log sedang ditulis proses lain, coba lagi sesaat lagi' });
    }
    try {
      const raw = await redisCmd('GET', logKey);
      let log = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(log)) log = [];
      const idx = log.findIndex(x => x && x.id === id);
      if (idx === -1) return res.status(404).json({ error: 'setup id tidak ditemukan' });

      if (parsed?.loss_label !== undefined) {
        log[idx].loss_label = lossLabel;
        log[idx].label_reason = lossLabel !== null ? String(labelReason).trim() : null;
        log[idx].label_by = lossLabel !== null ? 'admin' : null;
      }
      if (dataFix) {
        if (dataFix.status != null) log[idx].status = dataFix.status;
        for (const k of ['filled_t', 'closed_t', 'level_set_at']) {
          if (dataFix[k] === undefined) continue;
          if (dataFix[k] === null) delete log[idx][k]; else log[idx][k] = dataFix[k];
        }
        log[idx].data_fix_reason = String(dataFix.reason).trim();
        log[idx].data_fix_by = 'admin';
        log[idx].data_fix_at = Date.now();
      }

      await redisCmd('SET', logKey, JSON.stringify(log));
      return res.status(200).json({ ok: true, setup: log[idx] });
    } finally { redisCmd('DEL', lockKey).catch(() => {}); }
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

// PLAN U-5a — Review posisi VIRTUAL dipicu event-driven dari daemon (U-5b) saat
// headline market-moving/geopolitical menyentuh currency kaki pair setup `open`.
// Auth SAMA seperti setupOverrideHandler (x-admin-secret/x-cron-secret===CRON_SECRET)
// — endpoint ini TIDAK PERNAH publik, daemon adalah satu-satunya pemanggil produksi.
// Data mentah (entry_zone/sl/tp/status) TIDAK PERNAH disentuh (prinsip #2 §U-5) —
// hanya field `intervention`/`managed_status`/`review_count` yang ditulis di sini.
async function positionReviewHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const CRON_SECRET = process.env.CRON_SECRET;
  const secret = req.headers['x-admin-secret'] || req.headers['x-cron-secret'];
  if (!CRON_SECRET || !safeEqual(secret || '', CRON_SECRET)) return res.status(401).json({ error: 'Unauthorized' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    let body = '';
    await new Promise(r => { req.on('data', c => body += c); req.on('end', r); });
    let parsed;
    try { parsed = JSON.parse(body); } catch (e) { return res.status(400).json({ error: 'Invalid JSON' }); }

    const { id, trigger } = parsed || {};
    if (!id) return res.status(400).json({ error: 'id required' });
    if (!trigger || typeof trigger.guid !== 'string' || !trigger.guid.trim()
      || typeof trigger.title !== 'string' || !trigger.title.trim()) {
      return res.status(400).json({ error: 'trigger.guid dan trigger.title wajib' });
    }

    // PLAN U-7 (REVISI VISIBILITAS): position_review HANYA melayani setup EKSPERIMEN
    // di setup_log_auto:v1 — setup manual pengguna TIDAK PERNAH direview/diintervensi.
    const raw = await redisCmd('GET', 'setup_log_auto:v1');
    let log = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(log)) log = [];
    const idx = log.findIndex(x => x && x.id === id);
    if (idx === -1) {
      // id bisa jadi setup MANUAL (setup_log:v1) — tolak eksplisit TANPA call AI,
      // beda dari 404 generik (id benar-benar tidak ditemukan di kedua log).
      try {
        const rawManual = await redisCmd('GET', 'setup_log:v1');
        const manualLog = rawManual ? JSON.parse(rawManual) : [];
        if (Array.isArray(manualLog) && manualLog.some(x => x && x.id === id)) {
          return res.status(200).json({ skipped: 'not_experiment' });
        }
      } catch (e) { /* fail-open -> 404 generik di bawah */ }
      return res.status(404).json({ error: 'setup id tidak ditemukan' });
    }

    // Langkah 2a: re-cek murah SEBELUM call AI — tick _evaluateSetups pakai candle
    // symbol ini + kalender, sama pola setupStatsHandler (fail-open kalau gagal fetch).
    const symbol = log[idx].symbol;
    let candles = [];
    try {
      const rawC = await redisCmd('GET', `ohlcv:${symbol}:1h`);
      if (rawC) candles = JSON.parse(rawC);
    } catch (e) { /* fail-open: evaluate tetap jalan, status apa adanya tanpa candle baru */ }
    let calendarEvents = [];
    try {
      const [thisWeek, nextWeek] = await Promise.all([
        redisCmd('GET', 'calendar_v1'),
        redisCmd('GET', 'calendar_next_v1'),
      ]);
      const ev1 = thisWeek ? (JSON.parse(thisWeek).events || []) : [];
      const ev2 = nextWeek ? (JSON.parse(nextWeek).events || []) : [];
      calendarEvents = [...ev1, ...ev2];
    } catch (e) { /* opsional — deteksi fundamental_shock ghost diskip, bukan crash */ }
    const newsItems = await _fetchRecentNewsItems();

    // BUG DITEMUKAN & DIFIX (2026-07-25, diskusi user — lihat komentar _buildAutoScopeStats
    // soal race condition evaluate-vs-refine): tick evaluasi pasif di sini JUGA menulis
    // setup_log_auto:v1 tanpa lock — sumber race yang sama, TERBUKTI nyata (koreksi manual
    // GC=F sempat ketiban balik oleh handler ini). persistTick sekarang pakai lock yang sama.
    const before = JSON.stringify(log);
    // Snapshot SELURUH log (bukan cuma id yang direview) — 2026-09-06: _evaluateSetups
    // di bawah jalan atas SELURUH `log`, bukan cuma symbol yang direview (cek expired
    // TIDAK butuh candle, bisa kena setup LAIN yang kebetulan lewat horizon di tick
    // yang sama). Snapshot sempit sebelum ini membuat transisi status pending->expired
    // pada setup lain itu tidak pernah masuk _finalizeSetupTransitions (statusBeforeById
    // tidak kenal id-nya) — notifikasi Telegram hilang permanen (fresh snapshot
    // _buildAutoScopeStats berikutnya sudah melihat status baru itu sebagai "sudah
    // dari awal begitu", bukan transisi).
    const statusBeforeById = new Map(log.map(s => [s.id, s.status]));
    _evaluateSetups(log, { [symbol]: candles }, Date.now(), calendarEvents, newsItems);
    await _finalizeSetupTransitions(log, statusBeforeById);
    const persistTick = async () => {
      if (JSON.stringify(log) === before) return;
      const lk = 'lock:setuplog_write:setup_log_auto:v1';
      const got = await redisCmd('SET', lk, '1', 'NX', 'EX', '10').catch(() => null);
      if (got !== 'OK') return; // fail-open: skip tick ini, dicoba lagi request berikutnya
      try { await persistAutoSetupLog(log); }
      finally { redisCmd('DEL', lk).catch(() => {}); }
    };
    const st = log[idx];

    if (st.status !== 'open') {
      await persistTick();
      return res.status(200).json({ skipped: 'not_open', status: st.status });
    }
    if (isManagedResolved(st)) { await persistTick(); return res.status(200).json({ skipped: 'already_managed' }); }
    // Langkah 2b: satu intervensi per posisi — sudah ada tipe apa pun -> skip.
    if (st.intervention) {
      await persistTick();
      return res.status(200).json({ skipped: 'already_managed' });
    }

    // Langkah 2c: fact sheet ringkas + 1 AI call (DeepSeek v4-flash, pool eksperimen
    // — fitur ini developer-only, HANYA melayani id dari setup_log_auto:v1, lihat
    // langkah 2a di atas — fail-safe downgrade ke HOLD kalau offline/limit habis).
    // SambaNova akun 1 (primary lama di sini) diputus kontrak 2026-08-12 bareng akun 2
    // — lihat daun_merah_vendor.md.
    const closeLast = candles.length ? candles[candles.length - 1].c : null;
    const recentCandles = candles.slice(-12);
    const candleLines = recentCandles.length
      ? recentCandles.map(c => `t=${new Date(c.t * 1000).toISOString()} O:${c.o} H:${c.h} L:${c.l} C:${c.c}`).join('\n')
      : '(candle tidak tersedia)';
    const legs = String(st.label || '').toUpperCase().split('/').map(s => s.trim()).filter(Boolean);
    let calBlock = '(tidak ada event kalender high/medium ±12 jam untuk pair ini)';
    try {
      const now = Date.now();
      const nearby = calendarEvents
        .filter(e => e && (e.impact === 'High' || e.impact === 'Medium') && legs.includes(String(e.currency || '').toUpperCase()))
        .map(e => ({ ...e, _ms: _calEventMsWib(e.date, e.time_wib) }))
        .filter(e => e._ms != null && Math.abs(e._ms - now) <= 12 * 3600 * 1000)
        .sort((a, b) => Math.abs(a._ms - now) - Math.abs(b._ms - now));
      if (nearby.length) {
        calBlock = nearby.map(e => `- ${e.event} (${e.currency}, impact ${e.impact}) ${e._ms > now ? 'dalam' : 'sudah lewat'} ${Math.abs((e._ms - now) / 3600000).toFixed(1)} jam`).join('\n');
      }
    } catch (e) { /* opsional */ }

    const corroborated = trigger.corroborated === true;
    const triggerBlock = [
      `[TRIGGER PEMICU REVIEW]`,
      `Headline: ${trigger.title}`,
      `Kategori: ${trigger.cat || '—'}`,
      corroborated
        ? 'Status: TERKONFIRMASI (>=2 sumber berbeda dalam 30 menit).'
        : 'Status: BELUM TERKONFIRMASI — headline BELUM terkonfirmasi, diskon berat, DILARANG keputusan agresif dua arah, default HOLD kecuali fakta lain sangat kuat.',
    ].join('\n');

    const setupBlock = [
      `[SETUP SEDANG BERJALAN]`,
      `Pair: ${st.label} | Bias: ${st.bias} | Entry: ${st.entry_zone} | SL: ${st.sl} | TP: ${st.tp}`,
      `Filled: ${st.filled_t ? new Date(st.filled_t * 1000).toISOString() : '—'}`,
      ...(st.operational_contract ? ['Tesis awal: ' + JSON.stringify(st.fundamental_bias), 'Skenario sebelum berita: ' + JSON.stringify(st.operational_contract.scenarios), 'Fakta saat keputusan: ' + JSON.stringify(st.operational_contract.source_facts)] : []),
    ].join('\n');

    const candleBlock = `[±12 CANDLE H1 TERAKHIR]\n${candleLines}`;

    const userMsg = [setupBlock, triggerBlock, candleBlock, `[KALENDER ±12 JAM]\n${calBlock}`].join('\n\n')
      + '\n\nBalas HANYA satu objek JSON valid (tanpa markdown fence, tanpa teks lain) persis format ini: '
      + '{"decision":"HOLD","new_sl":null,"reason":"...","confidence":"rendah"}. '
      + 'decision salah satu: HOLD, TIGHTEN_SL, CLOSE_EARLY. new_sl WAJIB angka saat TIGHTEN_SL (arah lebih ketat dari SL lama), null selain itu. confidence salah satu: rendah, sedang, tinggi.';

    const messages = [
      { role: 'system', content: 'Kamu manajer risiko posisi trading yang sedang berjalan (VIRTUAL, bukan eksekusi broker nyata). Tugasmu menilai apakah posisi terbuka ini perlu diintervensi karena headline pemicu terlampir. HOLD = default aman kalau tidak ada alasan kuat. TIGHTEN_SL = geser stop loss lebih ketat (mengunci kerugian lebih kecil / profit) karena risiko meningkat, BUKAN memperlebar. CLOSE_EARLY = tutup posisi sekarang karena tesis awal sudah tidak valid. Kalau trigger BELUM TERKONFIRMASI, default HOLD kecuali bukti lain (candle/kalender) sangat kuat. Jangan mengarang harga — new_sl HARUS masuk akal relatif terhadap SL lama dan harga sekarang. Saat menilai apakah trigger ini MENDUKUNG atau MENGANCAM bias posisi (field "reason"): bias bullish = mata uang BASE (kiri label pair) menguat vs QUOTE (kanan); bias bearish = mata uang QUOTE menguat vs BASE — berlaku SAMA untuk pair silang non-USD (misal AUD/NZD bearish = diuntungkan kalau NZD menguat, BUKAN diancam olehnya). Cek dulu mata uang mana yang diuntungkan bias ini sebelum menyimpulkan trigger itu mendukung atau mengancam — jangan terbalik. Bahasa Indonesia.' + '\n' + professionalPrompt('review') },
      { role: 'user', content: userMsg },
    ];

    let rawText = null, model = null;

    // DeepSeek v4-flash, pool eksperimen ('ai:deepseek:experimental'/'deepseek_experimental'
    // — BUKAN pool produksi publik) karena fitur ini developer-only, hanya melayani id
    // dari setup_log_auto:v1 — sama isolasi dengan Gate A Kritikus & ohlcv_analyze
    // auto-entry. SambaNova akun 1 (primary lama di sini) diputus kontrak 2026-08-12.
    const DEEPSEEK_KEY = getDeepSeekApiKey();
    if (!rawText && DEEPSEEK_KEY && await cb.canCall('ai:deepseek:experimental')) {
      try {
        if (!await allowAiCall('deepseek_experimental')) throw new Error('AI daily budget exceeded');
        const r = await fetch(getDeepSeekUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${DEEPSEEK_KEY}` },
          body: JSON.stringify({ model: 'deepseek-v4-flash', messages, max_tokens: 400, temperature: 0, thinking: { type: 'disabled' } }),
          signal: AbortSignal.timeout(20000),
        });
        if (r.ok) {
          const j = await r.json(); rawText = j.choices?.[0]?.message?.content?.trim() || null; model = 'deepseek-v4-flash';
          if (rawText) await cb.onSuccess('ai:deepseek:experimental');
          else throw new Error('Empty response');
        } else {
          const errJ = await r.json().catch(() => ({}));
          throw new Error(r.status === 402 ? 'HTTP402_insufficient_balance' : (errJ?.error?.message || `HTTP ${r.status}`));
        }
      } catch (e) { console.warn('position_review DeepSeek failed:', e.message); await cb.onFailure('ai:deepseek:experimental'); }
    } else if (!rawText && DEEPSEEK_KEY) { console.log('position_review: DeepSeek circuit OPEN/budget habis'); }

    // Langkah 2d: parse + validasi kode (fail-safe -> downgrade HOLD).
    let decision = 'HOLD', confidence = 'rendah', reason = null, newSlRaw = null, downgraded = false;
    if (!rawText) {
      downgraded = true; reason = 'AI tidak tersedia (DeepSeek offline/timeout/limit habis)';
    } else {
      try {
        const s = rawText.indexOf('{'), e = rawText.lastIndexOf('}');
        const cleaned = s !== -1 && e !== -1 ? rawText.slice(s, e + 1) : rawText;
        const p = JSON.parse(cleaned);
        const DECISIONS = new Set(['HOLD', 'TIGHTEN_SL', 'CLOSE_EARLY']);
        decision = DECISIONS.has(p.decision) ? p.decision : 'HOLD';
        confidence = ['rendah', 'sedang', 'tinggi'].includes(p.confidence) ? p.confidence : 'rendah';
        reason = (typeof p.reason === 'string' && p.reason.trim()) ? p.reason.trim() : null;
        newSlRaw = Number.isFinite(p.new_sl) ? p.new_sl : (typeof p.new_sl === 'string' ? parseFloat(p.new_sl) : null);
        if (!DECISIONS.has(p.decision)) { downgraded = true; }
      } catch (e) {
        downgraded = true; decision = 'HOLD'; reason = 'output AI tidak patuh skema JSON';
        console.warn('position_review: JSON parse gagal:', e.message);
      }
    }

    if (decision === 'TIGHTEN_SL') {
      const eNums = (String(st.entry_zone).match(/[\d.]+/g) || []).map(Number).filter(n => !isNaN(n));
      const eLo = eNums.length ? Math.min(...eNums) : null;
      const eHi = eNums.length ? Math.max(...eNums) : null;
      const slOld = parseFloat((String(st.sl).match(/[\d.]+/) || [])[0]);
      const ok = validateTightenSl({ bias: st.bias, slOld, newSl: newSlRaw, closeLast, eLo, eHi });
      if (!ok) {
        decision = 'HOLD'; downgraded = true;
        reason = (reason ? reason + ' — ' : '') + 'TIGHTEN_SL ditolak validasi kode (SL melebar/menyalip zona entry/tidak valid)';
      }
    }
    if (decision === 'CLOSE_EARLY' && closeLast == null) {
      decision = 'HOLD'; downgraded = true;
      reason = (reason ? reason + ' — ' : '') + 'candle terakhir tidak tersedia untuk CLOSE_EARLY';
    }

    // Langkah 2e: terapkan HANYA field manajemen — data mentah/status TIDAK disentuh.
    // BUG DITEMUKAN & DIFIX (2026-07-25): `log`/`st` di sini adalah snapshot dari SEBELUM
    // call AI (bisa puluhan detik lalu, lihat langkah 2c) — menulisnya langsung berisiko
    // menimpa balik perubahan lain yang terjadi SELAMA AI mikir (persis race condition yang
    // ditemukan di _buildAutoScopeStats). Lock TIDAK dipegang selama call AI (lock TTL 10s,
    // AI call bisa puluhan detik) — sebagai gantinya, baca ULANG state TERBARU di bawah lock
    // tepat sebelum menulis, dan batalkan kalau posisi sudah berubah (sudah dikelola pihak
    // lain / bukan 'open' lagi) daripada menimpa buta.
    const lockKey2 = 'lock:setuplog_write:setup_log_auto:v1';
    const gotLock2 = await _acquireLockWithRetry(lockKey2);
    if (!gotLock2) {
      return res.status(409).json({ error: 'setup_log_auto sedang ditulis proses lain, keputusan AI dibuang, coba lagi' });
    }
    try {
      const rawFresh = await redisCmd('GET', 'setup_log_auto:v1');
      let logFresh = rawFresh ? JSON.parse(rawFresh) : [];
      if (!Array.isArray(logFresh)) logFresh = [];
      const idxFresh = logFresh.findIndex(x => x && x.id === id);
      if (idxFresh === -1) return res.status(404).json({ error: 'setup id hilang saat AI memproses' });
      const stFresh = logFresh[idxFresh];
      if (stFresh.status !== 'open' || stFresh.intervention) {
        return res.status(200).json({ skipped: 'race_detected', status: stFresh.status, note: 'posisi sudah berubah selama AI memproses, keputusan dibuang' });
      }
      stFresh.review_count = (stFresh.review_count || 0) + 1;
      if (decision === 'TIGHTEN_SL') {
        stFresh.intervention = { type: 'tighten_sl', t: Date.now(), price: null, new_sl: newSlRaw, reason, trigger_guid: trigger.guid };
      } else if (decision === 'CLOSE_EARLY') {
        stFresh.intervention = { type: 'close_early', t: Date.now(), price: closeLast, new_sl: null, reason, trigger_guid: trigger.guid };
        stFresh.managed_status = 'closed_early';
        stFresh.managed_closed_t = Math.floor(Date.now() / 1000);
        // (2026-09-07, disetujui user "tambahkan saja pesannya") Scope notifikasi Telegram
        // diperluas: closed_early. Tanpa ini posisi "hilang" dari Telegram — pembaca tahu
        // 'open', lalu tidak pernah dapat kabar lagi (ghost tp/sl-nya sengaja tidak
        // dikirim, lihat _finalizeSetupTransitions). Format tetap 8 baris yang sama,
        // status: "closed early". Satu baris kode = tepat sekali per kejadian (invarian
        // exactly-once yang sama dengan pending/cancel), fire-and-forget.
        _notifyAutoEntryTelegram(stFresh, 'closed_early').catch(() => {});
      }
      await persistAutoSetupLog(logFresh);
      st.review_count = stFresh.review_count; st.intervention = stFresh.intervention;
      st.managed_status = stFresh.managed_status; st.managed_closed_t = stFresh.managed_closed_t;
    } finally { redisCmd('DEL', lockKey2).catch(() => {}); }
    await redisCmd('LPUSH', 'position_review_log:v1', JSON.stringify({
      id, t: Date.now(), trigger: { guid: trigger.guid, title: trigger.title }, decision, confidence, downgraded,
    }));
    await redisCmd('LTRIM', 'position_review_log:v1', '0', '99');

    return res.status(200).json({ ok: true, decision, confidence, downgraded, model, setup: st });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

// PLAN U-3 lanjutan (2026-07-24, diskusi user soal weekend gap risk): tighten SL
// PREVENTIF sekali tiap Jumat sebelum market tutup, untuk SEMUA posisi eksperimen
// OPEN di setup_log_auto:v1 — beda dari position_review di atas (itu reaktif, dipicu
// berita spesifik + keputusan LLM). Ini murni kode (computePreventiveTightenSl), TIDAK
// ADA call AI — tidak butuh alasan/konteks per posisi, cuma "market mau tutup 2 hari,
// kita tidak bisa react apa-apa selama itu". Dipicu vps/daemon.js (runFridayTightenCycle)
// via cron Jumat, jam diatur env FRIDAY_TIGHTEN_HOUR_UTC di sisi daemon (bukan di sini).
async function fridayTightenHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const isVercelCron = req.headers['x-vercel-cron'] === '1';
  const cronSecret   = req.headers['x-cron-secret'];
  if (!isVercelCron && (!cronSecret || !safeEqual(cronSecret || '', process.env.CRON_SECRET || ''))) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  // BUG DITEMUKAN & DIFIX (2026-07-25): GET->mutate->SET di sini dulu TANPA lock, sumber
  // race yang sama dengan _buildAutoScopeStats/positionReviewHandler (lihat komentar di
  // situ). Tidak ada call AI di handler ini (murni kode) jadi seluruh siklus aman dibungkus
  // SATU lock, sama seperti _buildAutoScopeStats.
  const lockKey = 'lock:setuplog_write:setup_log_auto:v1';
  const gotLock = await _acquireLockWithRetry(lockKey);
  if (!gotLock) {
    return res.status(409).json({ error: 'setup_log_auto sedang ditulis proses lain, coba lagi' });
  }
  try {
    const raw = await redisCmd('GET', 'setup_log_auto:v1');
    let log = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(log)) log = [];
    // Satu intervensi per posisi (pola sama position_review langkah 2b) — kalau sudah
    // dikelola (reaktif ATAU preventif minggu lalu kalau entah bagaimana belum resolved),
    // jangan numpuk intervensi kedua di atasnya.
    const candidates = log.filter(s => s && s.status === 'open' && !s.intervention && !isManagedResolved(s));
    if (!candidates.length) return res.status(200).json({ ok: true, checked: 0, tightened: 0 });

    const candlesBySymbol = {};
    await Promise.all([...new Set(candidates.map(s => s.symbol))].map(async sym => {
      try {
        const r = await redisCmd('GET', `ohlcv:${sym}:1h`);
        if (r) candlesBySymbol[sym] = JSON.parse(r);
      } catch (e) { /* symbol itu dilewati minggu ini, dicoba lagi Jumat berikutnya */ }
    }));

    let tightened = 0;
    const results = [];
    for (const st of candidates) {
      const candles = candlesBySymbol[st.symbol];
      const closeLast = Array.isArray(candles) && candles.length ? candles[candles.length - 1].c : null;
      if (closeLast == null) { results.push({ id: st.id, tightened: false, reason: 'no_candle' }); continue; }
      const eNums = (String(st.entry_zone).match(/[\d.]+/g) || []).map(Number).filter(n => !isNaN(n));
      const eLo = eNums.length ? Math.min(...eNums) : null;
      const eHi = eNums.length ? Math.max(...eNums) : null;
      const slOld = parseFloat((String(st.sl).match(/[\d.]+/) || [])[0]);
      const newSl = computePreventiveTightenSl({ bias: st.bias, slOld, closeLast, eLo, eHi });
      if (newSl == null) { results.push({ id: st.id, tightened: false, reason: 'invalid_or_too_close' }); continue; }
      st.intervention = {
        type: 'tighten_sl_preventive', t: Date.now(), price: null, new_sl: newSl,
        reason: 'Tighten preventif sebelum weekend close — proteksi gap, bukan reaksi berita.',
        trigger_guid: null,
      };
      tightened++;
      results.push({ id: st.id, tightened: true, new_sl: newSl });
    }
    if (tightened > 0) await persistAutoSetupLog(log);
    return res.status(200).json({ ok: true, checked: candidates.length, tightened, results });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  } finally { redisCmd('DEL', lockKey).catch(() => {}); }
}

// Render blok [ZONA KONFLUENSI] untuk prompt AI. Zona diberi ID stabil (A1/B1 dst,
// urut skor) supaya instruksi entry_zone bisa merujuk "pilih dari daftar ini".
function _formatConfluenceBlock(zones, dec) {
  if (!zones || (!zones.above?.length && !zones.below?.length)) return '';
  const f = n => n.toFixed(dec ?? 5);
  const fmtZone = z => `${f(z.center)} [skor ${z.score}] = ${z.members.join(' + ')}`;
  const lines = [`[ZONA KONFLUENSI — dihitung DETERMINISTIK oleh kode dari struktur di atas (level berjarak ≤ ${f(zones.tolerance)} digabung); skor = jumlah & kekuatan struktur yang bertumpuk, diurutkan dari terkuat]`];
  if (zones.above.length) {
    lines.push('  Di ATAS Now (kandidat area jual / target buy):');
    zones.above.forEach((z, i) => lines.push(`  A${i + 1}. ${fmtZone(z)}`));
  }
  if (zones.below.length) {
    lines.push('  Di BAWAH Now (kandidat area beli / target sell):');
    zones.below.forEach((z, i) => lines.push(`  B${i + 1}. ${fmtZone(z)}`));
  }
  return lines.join('\n');
}

// Render blok [KANDIDAT SL/TP] untuk prompt AI (PLAN Z, 2026-08-18) — perluasan pola
// [ZONA KONFLUENSI] di atas ke sl/tp. Bias belum diketahui saat prompt dibangun (sama
// seperti entryZoneInstr), jadi dua varian (bearish & bullish) disajikan sekaligus;
// AI memilih sesuai bias yang ia tentukan sendiri di respons yang sama. Lihat
// api/_levels.js untuk cara kandidat ini dihitung & alasan desainnya.
function _formatLevelCandidatesBlock(lc) {
  if (!lc || (!lc.bearish && !lc.bullish)) return '';
  const f = n => n.toFixed(lc.dec ?? 5);
  const fmtList = (list, prefix) => list.map((c, i) => `    ${prefix}${i + 1}. ${f(c.price)} = ${c.label}`).join('\n');
  const lines = ['[KANDIDAT SL/TP — dihitung DETERMINISTIK oleh kode dari struktur yang sama dengan ZONA KONFLUENSI; pilih SATU sesuai bias yang kamu tentukan, JANGAN mengarang angka di luar daftar ini]'];
  if (lc.bearish) {
    lines.push('  Kalau bias BEARISH:');
    lines.push('    SL (di atas Now, melindungi entry):');
    lines.push(fmtList(lc.bearish.sl, 'S'));
    lines.push('    TP (di bawah Now, sisi profit):');
    lines.push(fmtList(lc.bearish.tp, 'T'));
  }
  if (lc.bullish) {
    lines.push('  Kalau bias BULLISH:');
    lines.push('    SL (di bawah Now, melindungi entry):');
    lines.push(fmtList(lc.bullish.sl, 'S'));
    lines.push('    TP (di atas Now, sisi profit):');
    lines.push(fmtList(lc.bullish.tp, 'T'));
  }
  return lines.join('\n');
}

// Kode mata uang + julukan yang lazim muncul di narasi Bahasa Indonesia — dipakai
// _extractRingkasanExcerpt untuk menilai apakah SEGMEN bicara soal satu leg pair,
// bukan cuma dari nama tag-nya. Ditambah 2026-08-31 setelah prompt Ringkasan
// mengizinkan tag bertema (misal {{TAG: China}}, {{TAG: Hormuz}}), bukan lagi wajib
// nama mata uang: verifikasi live menemukan paragraf ber-tag "China" yang isinya
// eksplisit "AUD dan NZD tidak mendapat katalis berarti" TIDAK terambil untuk pair
// AUD/NZD, karena string "China" memang tidak memuat "AUD"/"NZD".
//
// USD SENGAJA TIDAK ikut pencocokan teks (tetap lewat nama tag saja): hampir semua
// tema makro menyebut dolar/real yield USD, jadi mencocokkan teks untuk USD sama saja
// mengambil SEMUA segmen dan membatalkan penargetan per-pair yang jadi alasan fungsi
// ini ada (S194). Konteks USD sudah dijamin lewat jangkar tema + blok Konfirmasi yang
// selalu ikut.
const CUR_TEXT_ALIASES = {
  EUR: ['eur', 'euro'],
  GBP: ['gbp', 'sterling', 'poundsterling', 'pound'],
  JPY: ['jpy', 'yen'],
  CHF: ['chf', 'franc', 'swissy'],
  CAD: ['cad', 'loonie'],
  AUD: ['aud', 'aussie'],
  NZD: ['nzd', 'kiwi'],
};
function _segmentMentionsLeg(text, leg) {
  const aliases = CUR_TEXT_ALIASES[leg];
  if (!aliases) return false;
  const t = String(text || '').toLowerCase();
  return aliases.some(a => new RegExp('(^|[^a-z0-9])' + a + '([^a-z0-9]|$)').test(t));
}

// Ekstrak konteks makro dari artikel Ringkasan untuk pair tertentu (pure — dites unit).
// XAU: blok "XAUUSD:" lama, atau segmen emas relevan di briefing makro terpadu.
// Pair FX: bagian FX dipecah per marker
// {{TAG: NAMA}} yang disisipkan AI digest — ambil jangkar (teks sebelum tag pertama,
// tema utama hari itu) + segmen yang tag-nya menyebut salah satu leg pair + blok
// Konfirmasi (penutup currency kuat/lemah). Dulu excerpt FX = "3 paragraf pertama"
// apapun pair-nya — analisa NZD/USD bisa dapat konteks yang isinya melulu EUR/JPY.
// Artikel tanpa tag (model lama non-compliant) → fallback perilaku lama.
function _extractRingkasanExcerpt(article, label, isXau) {
  if (!article || typeof article !== 'string') return null;
  const cap = (s, n) => { s = s.trim(); return s.length > n ? s.slice(0, n - 3) + '...' : s; };
  if (isXau) {
    const clean = article.replace(/\{\{TAG:[^}]*\}\}/g, '').trim();
    const xauIdx = clean.search(/\bXAUUSD:/);
    if (xauIdx !== -1) return cap(clean.slice(xauIdx), 2500);
    const parts = article.split(/\{\{TAG:\s*([^}]+)\}\}\s*/);
    const picked = [];
    if (parts[0]?.trim()) picked.push(parts[0].trim());
    for (let i = 1; i < parts.length; i += 2) {
      const tag = parts[i] || '';
      const text = (parts[i + 1] || '').trim();
      if (text && /\b(?:xau(?:\/usd)?|gold|emas|bullion)\b/i.test(`${tag} ${text}`)) picked.push(text);
    }
    if (picked.length > 1) return cap(picked.join('\n\n'), 2500);
    const fallback = clean.split(/\n\n+/).slice(0, 3).join('\n\n');
    return fallback ? cap(fallback, 700) : null;
  }
  const xauIdx = article.search(/\bXAUUSD:/);
  const fxPart = (xauIdx !== -1 ? article.slice(0, xauIdx) : article).trim();
  if (!fxPart) return null;
  const parts = fxPart.split(/\{\{TAG:\s*([^}]+)\}\}\s*/);
  if (parts.length === 1) {
    return cap(fxPart.split(/\n\n+/).slice(0, 3).join('\n\n'), 700);
  }
  const legs = String(label || '').toUpperCase().split('/').map(s => s.trim()).filter(Boolean);
  const picked = [];
  if (parts[0].trim()) picked.push(parts[0].trim()); // jangkar tema utama — selalu ikut
  for (let i = 1; i < parts.length; i += 2) {
    const tag  = (parts[i] || '').toUpperCase();
    const text = (parts[i + 1] || '').trim();
    if (!text) continue;
    const relevan = tag.includes('KONFIRMASI')
      || legs.some(leg => tag.includes(leg))
      || legs.some(leg => _segmentMentionsLeg(text, leg));
    if (relevan) picked.push(text);
  }
  if (picked.length === 0) {
    return cap(fxPart.replace(/\{\{TAG:[^}]*\}\}/g, ' ').trim().split(/\n\n+/).slice(0, 3).join('\n\n'), 700);
  }
  // Cap 2500 (dinaikkan dari 900, S194): excerpt tertarget sudah minim noise dan isi
  // picked realistis 1.200-1.800 char — 900 masih memotong ekor blok Konfirmasi. 2500
  // praktis tak pernah memotong; tambahan ~500 token input tidak signifikan (DeepSeek
  // konteks 128K, biaya ~$0.00015/analisa). Fallback tanpa-tag SENGAJA tetap 700
  // (isinya "3 paragraf pertama" apapun pair-nya = noisy, jangan diperbesar).
  return cap(picked.join('\n\n'), 2500);
}

// Duplikasi SADAR dari CB_BIAS_LEVEL/_ckInferDirFromCbBias di index.html — pola sama
// dengan duplikasi vps/daemon.js<->api/*.js (lihat catatan drift di sana): kalau label
// bank sentral baru ditambah di index.html, ingat replikasi mapping ini juga.
const CB_BIAS_LEVEL = {
  'hawkish': 6, 'cautious hawkish': 5,
  'neutral': 4, 'data dependent': 4, 'on hold': 4, 'split': 4,
  'cautious dovish': 3, 'dovish': 2,
};
const CB_BIAS_NEUTRAL_LVL = 4;

// [SISTEM HAKIM] cbDir server-side (2026-07-29, diskusi user) — dulu HANYA dihitung
// client (index.html, _ckInferDirFromCbBias) dan dikirim lewat body POST manual;
// trigger cron auto-entry (vps/daemon.js) adalah GET tanpa body, jadi guard "Sistem
// Hakim" di ohlcvAnalyzeHandler diam-diam TIDAK PERNAH menyala di jalur otomatis.
// Dipanggil HANYA sebagai fallback saat body tidak mengirim cbDir (lihat pemanggil) —
// perilaku manual yang sudah ada tidak disentuh.
// Syarat kekuatan bukti SENGAJA lebih ketat dari versi client: client memaksa veto
// dari bias apa pun (termasuk confidence Medium/Low). User eksplisit tidak mau "Sistem
// Hakim" jadi pembuat keputusan di jalur otomatis — hanya aktif kalau confidence KEDUA
// leg 'High' (bukan Medium/Low) dan tidak sedang di-flag divergence_warning (Call 2
// digest menahan bias lama karena sinyal baru belum cukup kuat — jangan dipakai
// memaksa apa pun selama masih disputed). Untuk XAU, xau_confidence (skala 1-5) harus
// >=4. Fail-closed: data kurang/lemah -> null (Sistem Hakim diam, bukan menebak).
function _computeCbDirServerSide({ label, isXau, cbBiasObj, xauThesis }) {
  if (isXau) {
    if (!xauThesis || typeof xauThesis.xau_confidence !== 'number' || xauThesis.xau_confidence < 4) return null;
    if (xauThesis.xau_bias === 'bullish') return 'long';
    if (xauThesis.xau_bias === 'bearish') return 'short';
    return null;
  }
  const legs = String(label || '').toUpperCase().split('/').map(s => s.trim()).filter(Boolean);
  if (legs.length !== 2) return null;
  const [base, quote] = legs;
  const bCb = cbBiasObj?.[base], qCb = cbBiasObj?.[quote];
  if (!bCb?.bias || !qCb?.bias) return null;
  if (bCb.confidence !== 'High' || qCb.confidence !== 'High') return null;
  if (bCb.divergence_warning || qCb.divergence_warning) return null;
  const bL = CB_BIAS_LEVEL[String(bCb.bias).toLowerCase()] ?? CB_BIAS_NEUTRAL_LVL;
  const qL = CB_BIAS_LEVEL[String(qCb.bias).toLowerCase()] ?? CB_BIAS_NEUTRAL_LVL;
  return bL === qL ? null : (bL > qL ? 'long' : 'short');
}

// Kontrak arah manual versi Prime Market Academy. Berbeda dari Sistem Hakim:
// ini mensyaratkan selisih minimal dua tingkat dan menerima confidence Medium/High,
// lalu dipakai sebagai pengunci arah makro untuk strategi momentum manual saja.
function _computePrimeManualDirection({ label, isXau, cbBiasObj, xauThesis }) {
  if (isXau) {
    if (!xauThesis || Number(xauThesis.xau_confidence) < 4) return null;
    if (xauThesis.xau_bias === 'bullish') return 'bullish';
    if (xauThesis.xau_bias === 'bearish') return 'bearish';
    return null;
  }
  const legs = String(label || '').toUpperCase().split('/').map(s => s.trim()).filter(Boolean);
  if (legs.length !== 2) return null;
  const [base, quote] = legs;
  const b = cbBiasObj?.[base], q = cbBiasObj?.[quote];
  if (!b?.bias || !q?.bias || b.divergence_warning || q.divergence_warning) return null;
  if (!['High', 'Medium'].includes(b.confidence) || !['High', 'Medium'].includes(q.confidence)) return null;
  const orthogonal = new Set(['data dependent', 'on hold', 'split']);
  if (orthogonal.has(String(b.bias).toLowerCase()) || orthogonal.has(String(q.bias).toLowerCase())) return null;
  const bLevel = CB_BIAS_LEVEL[String(b.bias).toLowerCase()];
  const qLevel = CB_BIAS_LEVEL[String(q.bias).toLowerCase()];
  if (!Number.isFinite(bLevel) || !Number.isFinite(qLevel) || Math.abs(bLevel - qLevel) < 2) return null;
  return bLevel > qLevel ? 'bullish' : 'bearish';
}

const MANUAL_ANALYSIS_POLICY_VERSION = manualAnalysis.POLICY;
const MANUAL_MIN_RR = 2;
const MANUAL_STRATEGIES = new Set(['momentum', 'range', 'tactical_fade', 'no_trade']);

function _manualTriggerContract(strategyId) {
  const common = { timeframe: '1h', session: 'london_or_new_york', rejection_required: true, breakout_allowed: false };
  if (strategyId === 'momentum') return { ...common, body_atr_min: 0.5, body_atr_max: 1, stop_rule: 'beyond_rejection_wick' };
  if (strategyId === 'range') return {
    ...common, body_atr_min: null, body_atr_max: null, rsi14_h1_divergence: 'recommended_optional',
    atr_period: 14, atr_timeframe: '6h', stop_atr: 1, target_atr: 2,
  };
  if (strategyId === 'tactical_fade') return {
    ...common, body_atr_min: null, body_atr_max: null, overreaction_story: 'thin_or_unconfirmed',
    horizon: 'short_term', macro_view_must_remain_unchanged: true,
  };
  return null;
}

function _enforceManualAcademyContract(structured, { lockedDirection = null, ...context } = {}) {
  if (!structured || typeof structured !== 'object') return structured;
  const result = { ...structured, analysis_policy_v: MANUAL_ANALYSIS_POLICY_VERSION };
  const strategyId = String(result.strategy_id || '').trim().toLowerCase();
  const macroDirection = String(result.macro_direction || '').trim().toLowerCase();
  result.strategy_id = MANUAL_STRATEGIES.has(strategyId) && strategyId !== 'no_trade' ? strategyId : null;
  result.macro_direction = ['bullish', 'bearish', 'neutral', 'mixed'].includes(macroDirection) ? macroDirection : null;
  result.macro_reason = typeof result.macro_reason === 'string' ? result.macro_reason.trim() || null : null;

  const observations = [];
  if (lockedDirection && result.macro_direction !== lockedDirection) {
    observations.push(`Arah berdasarkan data bank sentral: ${lockedDirection}.`);
  }
  if (result.strategy_id === 'momentum' && result.bias !== result.macro_direction) {
    observations.push('Arah skenario momentum berbeda dari arah makro.');
  }
  const measurement = manualAnalysis.measureScenario(result);
  const hasScenario = !measurement.reason;
  if (!hasScenario) {
    const fields = [['entry_zone', 2], ['sl', 1], ['tp', 1]];
    const allParsed = fields.every(([key, max]) => manualAnalysis.prices(result[key], max));
    if (fields.some(([key]) => result[key] != null)) observations.push(measurement.reason);
    for (const [key, max] of fields) {
      if (allParsed || !manualAnalysis.prices(result[key], max)) result[key] = null;
    }
    result.invalidation_condition = null;
    result.invalidation_trigger = null;
  } else {
    const assessment = manualAnalysis.assess(result, context);
    if (assessment.reason) observations.push(assessment.reason);
    if (Number.isFinite(context.nowPrice) && context.nowPrice <= Math.min(...measurement.sl, ...measurement.tp)) {
      observations.push('Harga acuan berada di atau di bawah batas bawah skenario.');
    } else if (Number.isFinite(context.nowPrice) && context.nowPrice >= Math.max(...measurement.sl, ...measurement.tp)) {
      observations.push('Harga acuan berada di atau di atas batas atas skenario.');
    }
  }
  if (!result.macro_reason) observations.push('Alasan makro belum tersedia.');
  if (context.formatIssue) observations.push(context.formatIssue);
  result.academy_contract_status = hasScenario ? 'conditional' : 'informational';
  result.academy_reject_reason = null;
  result.analysis_observations = observations;
  result.risk_reward = hasScenario ? Number(measurement.rr.toPrecision(12)) : null;
  result.trigger_contract = hasScenario ? _manualTriggerContract(result.strategy_id) : null;
  result.trigger_state = result.trigger_contract ? 'awaiting_closed_h1_rejection' : 'unavailable';
  if (result.strategy_id === 'tactical_fade') {
    result.time_horizon_days = null;
    result.trade_horizon = 'short_term_correction';
  }
  result.trigger = manualAnalysis.plannedTrigger(result);
  return result;
}

// [CEK KONTRADIKSI] (2026-08-10) — independen dari Sistem Hakim di atas (yang butuh cbDir,
// artinya bias bank sentral KEDUA kaki confidence High). Ditemukan dari kasus nyata CHF/JPY:
// AI menulis "...mendukung penguatan JPY vs CHF, searah dengan bias bullish CHF/JPY karena
// JPY... yang melemah" — JPY diklaim MENGUAT dan MELEMAH sekaligus di kalimat yang sama.
// cbDir tidak menyala waktu itu (bias CHF/SNB kemungkinan tidak confidence High), jadi
// setup ini lolos tanpa penjaga apa pun. Guard ini cek pola teksnya sendiri: kalau mata
// uang yang SAMA disebut menguat DAN melemah dalam satu makro_alignment_reason, itu tanda
// AI salah nalar arah (bukan halusinasi data — datanya bisa saja asli — tapi kesimpulan
// arahnya kontradiktif). Tiap kata arah (menguat/melemah) dipasangkan ke currency code
// TERDEKAT — jarak dihitung antar TEPI kata (gap), bukan index-ke-index mentah, supaya
// panjang kata arah sendiri tidak bikin currency yang sebenarnya nempel jadi kelihatan
// "lebih jauh" dari currency lain yang cuma kebetulan berdekatan (lihat riwayat commit
// test untuk kasus nyata yang menemukan ini: "menguatkan JPY dan melemahkan USD" — tanpa
// gap-distance, "melemahkan" salah nempel ke JPY yang cuma numpang lewat di klausa
// sebelumnya, bukan ke USD yang jadi objeknya). Currency yang didahului "terhadap"/"vs"
// (pola umum "A menguat/melemah TERHADAP B") dikecualikan dari pencarian — B di situ
// cuma pembanding, bukan subjek yang benar-benar bergerak, jadi tidak boleh ikut ditarik
// jadi pasangan kata arah. Maks jarak 45 karakter (di luar itu dianggap tak terkait).
const ALIGNMENT_CCY_RE = /\b(USD|EUR|GBP|JPY|AUD|NZD|CAD|CHF)\b/g;
const ALIGNMENT_STRENGTHEN_RE = /menguat|penguatan/gi;
const ALIGNMENT_WEAKEN_RE = /melemah|pelemahan/gi;
const ALIGNMENT_REF_PREFIX_RE = /\b(terhadap|vs)\s*$/i;
const ALIGNMENT_MAX_DIST = 45;
// Pola "XXX/YYY" (mis. "pair AUD/NZD", "CHF/JPY") menamai INSTRUMEN, bukan membuat klaim
// arah tentang satu currency spesifik — kedua kode di dalamnya HARUS dikecualikan sebagai
// target kata arah terdekat, sama semangatnya dengan pengecualian "terhadap/vs" di atas.
// Ditambahkan 2026-09-02 setelah temuan live: "...menekan pair AUD/NZD secara tidak
// langsung..." membuat "menekan" (kata arah) salah nempel ke AUD (kode currency TERDEKAT
// di dalam "AUD/NZD", cuma kebetulan disebut duluan) padahal kalimatnya tidak membuat
// klaim spesifik soal AUD — ini menghasilkan sinyal "mendukung" palsu yang menggagalkan
// syarat "nol pendukung" milik `_detectAatasDirectionMismatch`, sehingga inversi arah
// nyata (AUD/NZD) lolos gate walau gate-nya sendiri sudah ada (lihat riset.md folder
// professional_llm_trader). Currency yang SAMA yang disebut BERDIRI SENDIRI di tempat
// lain pada teks yang sama TETAP bisa jadi target seperti biasa — yang dikecualikan
// HANYA kemunculan token yang benar-benar berada di dalam konstruksi "XXX/YYY" itu.
const CCY_PAIR_MENTION_RE = /\b(USD|EUR|GBP|JPY|AUD|NZD|CAD|CHF)\/(USD|EUR|GBP|JPY|AUD|NZD|CAD|CHF)\b/g;
// Klausa yang menegasikan KEBERADAAN dukungan ("tidak ada data yang mendukung penguatan
// NZD") secara harfiah TIDAK mengklaim penguatan terjadi — kebalikannya, ia bilang tidak
// ada bukti untuk itu. Tanpa penjaga ini, kata arah di klausa semacam itu tetap ditarik
// jadi sinyal seolah arahnya benar-benar terjadi. Ditemukan sepasang dengan temuan
// CCY_PAIR_MENTION_RE di atas (2026-09-02, live nyata `AUDNZD=X:1788308131973`):
// "...tidak ada data NZD yang mendukung penguatan signifikan" tetap tertarik jadi
// "NZD menguat" tanpa penjaga ini, cukup untuk membuat gate arah AATAS diam walau fix
// pair-mention di atas sudah menutup jalur pertama. Batas klausa = pemisah kalimat
// (. atau ;) terdekat SEBELUM kata arah — koma tidak menutup klausa (banyak driver
// menyusun beberapa alasan dalam satu kalimat panjang berkoma).
const NEGATION_MARKER_RE = /\b(?:tidak ada|belum ada|tanpa|tidak (?:satu ?pun|pernah))\b/i;
function _isNegatedDirectionWord(text, start) {
  let clauseStart = 0;
  for (let i = start - 1; i >= 0; i--) {
    if (text[i] === '.' || text[i] === ';') { clauseStart = i + 1; break; }
  }
  return NEGATION_MARKER_RE.test(text.slice(clauseStart, start));
}
// Mesin pemindainya diekstrak (2026-08-31) supaya dipakai BERSAMA oleh dua penjaga:
// [CEK KONTRADIKSI] di bawah dan [CEK ARAH DRIVER] jalur AATAS. Kosakata arahnya
// SENGAJA tidak ikut dibagi — tiap penjaga membawa daftar katanya sendiri, supaya
// memperluas kosakata penjaga baru tidak diam-diam mengubah perilaku penjaga lama
// yang sudah jalan di produksi (satu variabel per perubahan).
function _scanCcyDirectionPairs(text, strengthenSrc, weakenSrc, refPrefixRe, refWindow) {
  if (!text || typeof text !== 'string') return [];
  const refRe = refPrefixRe || ALIGNMENT_REF_PREFIX_RE;
  const refWin = Number.isFinite(refWindow) ? refWindow : 15;
  const pairMentionSpans = [];
  {
    const re = new RegExp(CCY_PAIR_MENTION_RE.source, 'g');
    let m;
    while ((m = re.exec(text))) pairMentionSpans.push([m.index, m.index + m[0].length]);
  }
  const isInPairMention = (start, end) => pairMentionSpans.some(([s, e]) => start >= s && end <= e);
  const ccyPositions = [];
  {
    const re = new RegExp(ALIGNMENT_CCY_RE.source, 'g');
    let m;
    while ((m = re.exec(text))) {
      const start = m.index, end = m.index + m[0].length;
      const isReference = refRe.test(text.slice(Math.max(0, start - refWin), start));
      const isPairMention = isInPairMention(start, end);
      ccyPositions.push({ ccy: m[1], start, end, isReference, isPairMention });
    }
  }
  if (ccyPositions.length === 0) return [];

  const dirWords = [];
  for (const [src, dir] of [[strengthenSrc, 'strengthen'], [weakenSrc, 'weaken']]) {
    const re = new RegExp(src, 'gi');
    let m;
    while ((m = re.exec(text))) {
      if (_isNegatedDirectionWord(text, m.index)) continue;
      dirWords.push({ dir, start: m.index, end: m.index + m[0].length });
    }
  }

  const out = [];
  for (const d of dirWords) {
    let nearest = null, nearestGap = Infinity;
    for (const c of ccyPositions) {
      if (c.isReference || c.isPairMention) continue;
      const gap = c.start >= d.end ? c.start - d.end : (d.start >= c.end ? d.start - c.end : 0);
      if (gap < nearestGap) { nearestGap = gap; nearest = c; }
    }
    if (!nearest || nearestGap > ALIGNMENT_MAX_DIST) continue;
    out.push({ ccy: nearest.ccy, dir: d.dir });
  }
  return out;
}

function _detectAlignmentReasonContradiction(reason) {
  const dirByCcy = {};
  for (const p of _scanCcyDirectionPairs(reason, ALIGNMENT_STRENGTHEN_RE.source, ALIGNMENT_WEAKEN_RE.source)) {
    const prevDir = dirByCcy[p.ccy];
    if (prevDir && prevDir !== p.dir) return true;
    dirByCcy[p.ccy] = p.dir;
  }
  return false;
}

// Format blok fundamental terstruktur per pair untuk prompt Analisa (pure — dites unit).
// Sumber: cb_bias (dirawat Call 2 digest), cot_cache_v2 (CFTC; USD = Dollar Index),
// risk_regime — data langsung dari cache server, BUKAN turunan prosa artikel, jadi
// Analisa tetap dapat fundamental kedua leg meski artikel hari itu tidak membahasnya.
function _formatFundamentalBlock({ label, isXau, cbBias, cot, risk, retail, drivers, nowMs, hasCmeData, includePositioning = true }) {
  const legs = String(label || '').toUpperCase().split('/').map(s => s.trim()).filter(Boolean);
  if (legs.length === 0) return '';
  const ageH = iso => {
    if (!iso) return null;
    const ms = nowMs - new Date(iso).getTime();
    return (isNaN(ms) || ms < 0) ? null : Math.round(ms / 3600000);
  };
  const lines = [];
  let hasCotData = false;
  for (const leg of legs) {
    const parts = [];
    const cb = cbBias?.[leg];
    if (cb?.bias) {
      const a = ageH(cb.updated_at);
      parts.push(`bias CB ${cb.bias}${cb.confidence ? ` (confidence ${cb.confidence}${a != null ? `, update ${a}j lalu` : ''})` : ''}`);
    }
    const cp = includePositioning ? cot?.positions?.[leg] : null;
    if (cp && typeof cp.lev_net === 'number') {
      const k = n => `${n >= 0 ? '+' : ''}${(n / 1000).toFixed(1)}K`;
      // %OI + percentile 3thn (audit vendor 2026-07-12): normalisasi + ekstremitas —
      // "net +50K" tanpa konteks OI/persentil tidak bisa dinilai crowded atau tidak.
      const pctile = cot?.percentiles?.[leg];
      // Umur laporan (2026-08-10, diskusi user): report_date CFTC cuma tanggal (bukan
      // timestamp) — tetap dipakai untuk kasih AI angka konkret seberapa basi data ini,
      // bukan cuma label "mingguan" generik. Age dibulatkan ke hari (bukan jam) karena
      // granularitas sumbernya memang harian.
      const cotAgeD = cot?.report_date ? Math.floor((nowMs - new Date(cot.report_date).getTime()) / 86400000) : null;
      const extras = [
        typeof cp.lev_change_net === 'number' ? `${k(cp.lev_change_net)} w/w` : null,
        cp.lev_net_pct_oi != null ? `${cp.lev_net_pct_oi > 0 ? '+' : ''}${cp.lev_net_pct_oi}% dari OI` : null,
        pctile?.lev_pctile != null ? `persentil 3thn P${pctile.lev_pctile}${pctile.lev_pctile >= 90 ? ' — CROWDED LONG, rawan squeeze turun' : pctile.lev_pctile <= 10 ? ' — CROWDED SHORT, rawan squeeze naik' : ''}` : null,
        (cotAgeD != null && cotAgeD >= 0) ? `laporan ${cotAgeD} hari lalu` : null,
      ].filter(Boolean).join(', ');
      parts.push(`COT leveraged net ${k(cp.lev_net)}${extras ? ` (${extras})` : ''}`);
      hasCotData = true;
    }
    if (parts.length > 0) lines.push(`${leg}: ${parts.join(' | ')}`);
  }
  // Retail sentiment (mikro/taktis — intraday, kontrarian): keyed per PAIR, bukan per leg.
  const pairKey = isXau ? 'XAUUSD' : legs.join('');
  const rt = includePositioning ? retail?.positions?.[pairKey] : null;
  if (rt && rt.long_pct != null) {
    const sig = rt.signal === 'CONTRARIAN_SHORT'
      ? 'crowd retail berat LONG → sinyal kontrarian condong SHORT'
      : rt.signal === 'CONTRARIAN_LONG'
        ? 'crowd retail berat SHORT → sinyal kontrarian condong LONG'
        : 'seimbang, tidak ada sinyal kontrarian';
    const a = ageH(retail.fetched_at);
    lines.push(`RETAIL SENTIMENT ${pairKey}: ${rt.long_pct}% long / ${rt.short_pct}% short — ${sig}${a != null ? ` (data ${a < 1 ? '<1' : a}j lalu)` : ''} [kontrarian lemah kalau melawan COT; cek baris COT di atas]`);
  }
  if (risk?.regime) {
    const parts = [`Regime: ${String(risk.regime).toUpperCase()}`];
    if (risk.vix != null)  parts.push(`VIX ${risk.vix}${risk.vix_change_2d != null ? ` (${risk.vix_change_2d >= 0 ? '+' : ''}${risk.vix_change_2d} 2d)` : ''}`);
    if (risk.move != null) parts.push(`MOVE ${risk.move}`);
    lines.push(`RISK REGIME: ${parts.join(' | ')}`);
  }
  // Driver dolar/komoditas (2026-07-21, diskusi user): sebelumnya AI cuma dikasih label
  // ("geopolitik eskalasi", "real yield tinggi") tanpa angka mentah untuk menelusuri
  // mekanismenya sendiri — DXY/WTI di sini + breakdown real yield di bawah supaya klaim
  // makro_alignment_reason bisa mengutip data konkret (level & %chg), bukan template
  // generik. DXY/WTI selalu relevan (barometer dolar broad/risk-off berlaku lintas pair).
  const dxy = drivers?.dxy, wti = drivers?.wti;
  const dcParts = [];
  if (dxy?.pct != null) dcParts.push(`DXY ${dxy.level != null ? dxy.level.toFixed(2) : '?'} (${dxy.pct >= 0 ? '+' : ''}${dxy.pct.toFixed(2)}% hari ini)`);
  if (wti?.pct != null) dcParts.push(`WTI $${wti.level != null ? wti.level.toFixed(2) : '?'} (${wti.pct >= 0 ? '+' : ''}${wti.pct.toFixed(2)}% hari ini)`);
  if (dcParts.length > 0) lines.push(`DOLLAR & KOMODITAS: ${dcParts.join(' | ')}`);
  // Real yield per-leg (2026-08-04, rapat user): dulu cuma dicek untuk leg USD — real_yields
  // cache sebenarnya sudah punya nominal/inflation_exp/real untuk EUR/GBP/JPY/CAD/AUD/NZD/CHF
  // juga (lihat api/real-yields.js), jadi AUD/NZD & EUR/GBP (dua leg NON-USD) selama ini tidak
  // pernah dapat baris ini walau datanya sudah ada di cache. Loop semua leg pair ini, bukan
  // hardcode USD — cakupan otomatis ikut legs, tidak perlu daftar pair manual.
  const realYields = drivers?.realYields || {};
  // Label umur data (audit S336, 2026-08-29). Cache `real_yields` SUDAH membawa `as_of`
  // (tanggal observasi nominal) dan flag `stale` — dua-duanya sudah dihitung benar sejak
  // audit 2026-08-15 — tapi baris prompt di bawah ini MEMBUANGNYA, jadi AI tidak pernah
  // tahu seberapa basi angka yang dia kutip. Ini penting karena yield 10Y non-USD memakai
  // seri OECD BULANAN (`IRLTLT01*M156N`): observasi terakhir EUR = Januari 2026 (~8 bulan),
  // enam currency lain = Juni 2026 (~3 bulan), sementara USD (`DGS10`) harian. Tanpa label,
  // AI menyajikan yield Januari sebagai fakta hari ini — dan prompt di file ini secara
  // eksplisit menyuruh AI memakai real yield sebagai bukti `makro_alignment`.
  // Pola labelnya sengaja dibuat SAMA dengan baris COT di atas ("laporan N hari lalu"),
  // supaya AI membaca kebasian dengan cara yang sudah dikenalnya.
  const ryAgeDays = iso => {
    if (!iso) return null;
    const d = (nowMs - new Date(iso).getTime()) / 86400000;
    return (isNaN(d) || d < 0) ? null : Math.floor(d);
  };
  for (const leg of legs) {
    const ry = realYields[leg];
    if (!ry || ry.nominal == null || ry.inflation_exp == null || ry.real == null) continue;
    const goldNote = (isXau && leg === 'USD')
      ? ' (driver utama gold — kalau mau klaim "real yield naik/turun karena X", cek dulu apakah X ini sejalan dengan komponen nominal atau inflasi di atas, bukan cuma angka real yield akhir)'
      : '';
    const ageD = ryAgeDays(ry.as_of);
    // >45 hari = pasti bukan data harian lagi (seri bulanan + lag publikasi). Diberi
    // peringatan keras, bukan cuma angka, supaya tidak dipakai untuk klaim pergerakan
    // jangka pendek ("yield naik hari ini") yang datanya memang tidak bisa mendukung.
    const ageNote = ageD == null
      ? ''
      : ageD > 45
        ? ` [PERHATIAN: komponen nominal dari ${ry.as_of}, ${ageD} hari lalu — seri BULANAN, bukan harian. JANGAN pakai angka ini untuk klaim pergerakan/perubahan jangka pendek; pakai hanya sebagai level struktural kasar]`
        : ` [data ${ry.as_of}, ${ageD} hari lalu]`;
    lines.push(`REAL YIELD ${leg}: nominal ${ry.nominal}% − ekspektasi inflasi ${ry.inflation_exp}% = real yield ${ry.real}%${goldNote}${ageNote}${ry.source_inflation ? ` [Sumber inflasi: ${ry.source_inflation}; rilis ${ry.inflation_as_of || "tidak diketahui"}]` : ""}${ry.comparability_note ? ` [${ry.comparability_note}]` : ""}`);
  }
  // Catatan kausal EUR/USD (2026-08-08, pair_workflow.md folder professional_llm_trader
  // §"Faktor Kekuatan/Kelemahan per Pair"): driver dominan EUR/USD horizon 1-3 tahun
  // adalah DIFFERENTIAL suku bunga Fed-ECB (bukan level tiap kaki sendiri-sendiri) —
  // riset pasar: tiap penyempitan 50bp differential historisnya berasosiasi ~300-400
  // pip pergerakan EUR/USD, non-linear (dampak proporsional lebih besar saat level suku
  // bunga sudah rendah). Pola sama goldNote di atas — kasih arah kausal eksplisit,
  // bukan cuma angka mentah dua kaki terpisah yang AI harus simpulkan sendiri.
  if (label === 'EUR/USD' && realYields.EUR && realYields.USD
    && realYields.EUR.nominal != null && realYields.USD.nominal != null) {
    const diff = realYields.EUR.nominal - realYields.USD.nominal;
    // Peringatan beda VINTAGE (audit S336, 2026-08-29). Baris ini mengurangkan dua
    // angka yang tanggal observasinya bisa berjarak berbulan-bulan: USD dari `DGS10`
    // (harian, umur ~2 hari) dikurangi EUR dari `IRLTLT01EZM156N` (bulanan, observasi
    // terakhir Januari 2026 saat audit). Selisih dua vintage berbeda BUKAN differential
    // yang sesungguhnya — dan justru baris inilah yang prompt sebut "driver dominan",
    // jadi salahnya paling mahal. Kalau jaraknya lebar, larang eksplisit klaim ARAH
    // ("menyempit/melebar"), karena perubahan arah persis yang tidak bisa dibaca dari
    // dua titik waktu yang tidak sejajar.
    const dEur = realYields.EUR.as_of ? new Date(realYields.EUR.as_of).getTime() : null;
    const dUsd = realYields.USD.as_of ? new Date(realYields.USD.as_of).getTime() : null;
    const vintageGapD = (dEur && dUsd && !isNaN(dEur) && !isNaN(dUsd))
      ? Math.round(Math.abs(dUsd - dEur) / 86400000) : null;
    const vintageNote = (vintageGapD != null && vintageGapD > 45)
      ? ` [PERHATIAN VINTAGE: angka EUR dari ${realYields.EUR.as_of} dan USD dari ${realYields.USD.as_of} — beda ${vintageGapD} hari, jadi selisih di atas BUKAN differential sejati pada satu titik waktu. Pakai hanya sebagai gambaran level kasar; DILARANG menyimpulkan differential sedang "menyempit" atau "melebar" dari angka ini]`
      : '';
    lines.push(`DIFFERENTIAL SUKU BUNGA EUR-USD: ${diff >= 0 ? '+' : ''}${diff.toFixed(2)}pp (nominal, EUR minus USD) — ini driver dominan EUR/USD horizon 1-3 tahun (lebih penting dari level tiap kaki sendiri-sendiri); differential MENYEMPIT (ECB relatif lebih hawkish / Fed relatif lebih dovish) historisnya EUR/USD-bullish, MELEBAR sebaliknya bearish.${vintageNote}`);
  }
  if (lines.length === 0) return '';
  const baseNote = isXau
    ? 'catatan: XAU tidak punya bank sentral — pakai bias Fed (USD) + risk regime sebagai proxy arah dolar/haven'
    : 'gunakan untuk menilai apakah setup teknikal searah atau melawan fundamental kedua leg';
  // (2026-08-08, diskusi user — reordering prioritas COT vs CME) COT CFTC TIDAK
  // dihapus, tetap konteks positioning yang valid — cuma diturunkan bobotnya untuk
  // urusan MENENTUKAN ARAH, karena COT itu data mingguan yang bisa lag beberapa hari
  // (vs horizon trading sistem ini yang cuma ~3 hari). Ini framing/penekanan kalimat,
  // BUKAN aturan keras dengan angka ambang — AI tetap yang memutuskan, tidak ada
  // auto-block di sini.
  // (2026-08-10, diskusi user — perluas cakupan) Sebelumnya catatan "data mingguan,
  // bobot lebih rendah" HANYA muncul kalau hasCmeData true (pair itu juga punya blok
  // CME real-time) — pair TANPA CME (mis. CHF/JPY) sama sekali tidak dapat pengingat
  // staleness ini walau COT-nya sama basinya. Sekarang catatan dasar selalu muncul
  // kalau ada data COT sama sekali; kalimat tambahan soal prioritas CME cuma nempel
  // kalau hasCmeData true.
  const cotNote = includePositioning && hasCotData
    ? ` COT CFTC di atas itu data MINGGUAN (bisa lag beberapa hari dari tanggal laporan) — untuk MENENTUKAN ARAH beri bobot lebih rendah dibanding sinyal yang lebih real-time (bias CB terbaru, DXY/real yield, retail sentiment intraday${hasCmeData ? ', CME options skew' : ''}); COT lebih andal untuk mendeteksi CROWDING/ekstremitas positioning (lihat persentil) daripada arah harian.${hasCmeData ? ' Kalau prompt ini juga berisi blok SENTIMEN PASAR OPTIONS CME untuk pair yang sama, itu real-time dan LEBIH DIPRIORITASKAN untuk menentukan arah dibanding COT.' : ''}`
    : '';
  return `FUNDAMENTAL TERSTRUKTUR (cache server, bukan dari artikel — ${baseNote}.${cotNote}):\n${lines.join('\n')}`;
}

// Snapshot numerik ringkas dari SEMUA input makro yang dilihat AI saat itu (cb_bias,
// COT per leg, retail sentiment, DXY/WTI, real yield per leg, risk regime, CME skew) —
// disimpan ke tiap setup auto-entry (2026-08-08, diskusi user pasca-audit skew XAU/
// EUR-GBP: dari 4 trade lama, cuma 1 yang kebetulan nyebut angka skew di teks bebas
// `makro_alignment_reason`, 3 sisanya buta total karena tidak pernah direkam terpisah).
// Sebelumnya HANYA `regime` yang direkam (Track 1b) — field lain numpang lewat prompt
// lalu hilang, sama sekali tidak bisa direkonstruksi buat audit/kalibrasi nanti.
// Pure function — irisan per-leg pair ini SAJA (bukan seluruh cache global currency),
// biar ringan & relevan. Return null kalau semua sumber kosong (fail-open, konsisten
// dengan blok prompt lain di fungsi ini).
function _buildMacroSnapshot({ label, isXau, cbBias, cot, retail, risk, drivers, rrPair }) {
  const legs = String(label || '').toUpperCase().split('/').map(s => s.trim()).filter(Boolean);
  const cbByLeg = {}, cotByLeg = {}, realYieldByLeg = {};
  for (const leg of legs) {
    const cb = cbBias?.[leg];
    if (cb?.bias) cbByLeg[leg] = { bias: cb.bias, confidence: cb.confidence ?? null };
    const cp = cot?.positions?.[leg];
    if (cp && typeof cp.lev_net === 'number') {
      const pctile = cot?.percentiles?.[leg];
      cotByLeg[leg] = {
        lev_net: cp.lev_net,
        lev_change_net: cp.lev_change_net ?? null,
        lev_net_pct_oi: cp.lev_net_pct_oi ?? null,
        lev_pctile: pctile?.lev_pctile ?? null,
      };
    }
    const ry = drivers?.realYields?.[leg];
    if (ry && ry.nominal != null && ry.inflation_exp != null && ry.real != null) {
      realYieldByLeg[leg] = { nominal: ry.nominal, inflation_exp: ry.inflation_exp, real: ry.real,
        ...Object.fromEntries(['as_of','inflation_as_of','source_inflation','source_nominal','stale','comparability_note'].filter(k=>ry[k] != null).map(k=>[k,ry[k]])) };
    }
  }
  const pairKey = isXau ? 'XAUUSD' : legs.join('');
  const rt = retail?.positions?.[pairKey];
  const retailSnap = (rt && rt.long_pct != null)
    ? { long_pct: rt.long_pct, short_pct: rt.short_pct, signal: rt.signal ?? null }
    : null;
  const rrSnap = rrPair ? {
    rr_value: rrPair.rr_value ?? null,
    call_iv: rrPair.call_iv ?? null,
    put_iv: rrPair.put_iv ?? null,
    skew_change_pct: rrPair.skew_change_pct ?? null,
    vol_level: rrPair.vol_level ?? null,
    convexity: rrPair.convexity ?? null,
  } : null;
  const hasAny = Object.keys(cbByLeg).length || Object.keys(cotByLeg).length
    || Object.keys(realYieldByLeg).length || retailSnap || rrSnap
    || drivers?.dxy?.pct != null || drivers?.wti?.pct != null || risk?.regime;
  if (!hasAny) return null;
  return {
    v: 1,
    cb_bias: Object.keys(cbByLeg).length ? cbByLeg : null,
    cot: Object.keys(cotByLeg).length ? cotByLeg : null,
    retail: retailSnap,
    real_yields: Object.keys(realYieldByLeg).length ? realYieldByLeg : null,
    dxy: drivers?.dxy?.pct != null ? { level: drivers.dxy.level ?? null, pct: drivers.dxy.pct } : null,
    wti: drivers?.wti?.pct != null ? { level: drivers.wti.level ?? null, pct: drivers.wti.pct } : null,
    vix: risk?.vix ?? null,
    move: risk?.move ?? null,
    rr: rrSnap,
  };
}

// Ekstrak {dxy, wti, realYieldUsd, realYields} dari cache 'daily_snapshot'
// (correlations.js, action=daily-snapshot) + 'real_yields' (real-yields.js) — dipakai
// kedua caller _formatFundamentalBlock (ohlcvAnalyzeHandler & ohlcv_critic) supaya
// parsing tidak dobel-tulis. Fail-open per sumber: cache kosong/korup di salah satu
// tidak menghapus yang lain (pola sama dengan blok fundamental lain).
// realYields = peta LENGKAP semua currency di cache (EUR/GBP/JPY/CAD/AUD/NZD/CHF/USD),
// dipakai _formatFundamentalBlock untuk loop per-leg (2026-08-04). realYieldUsd tetap
// diekspor terpisah — alias realYields.USD, kompatibilitas caller lama.
function _extractMacroDrivers(rawSnap, rawRY) {
  let dxy = null, wti = null;
  try {
    if (rawSnap) {
      const snap = JSON.parse(rawSnap);
      dxy = snap?.drivers?.DXY || null;
      wti = snap?.drivers?.WTI || null;
    }
  } catch (e) { /* opsional */ }
  let realYields = null, realYieldUsd = null;
  try {
    if (rawRY) {
      realYields = JSON.parse(rawRY)?.currencies || null;
      realYieldUsd = realYields?.USD || null;
    }
  } catch (e) { /* opsional */ }
  return { dxy, wti, realYieldUsd, realYields };
}

// Session 157 lanjutan 7: konteks sentimen pasar options (CME CVOL) per pair, bahasa
// sederhana bukan istilah teknis mentah (skew/convexity) — supaya AI meneruskan
// dengan nada yang sama ke commentary, bukan sekadar dump angka jargon. 3 sinyal
// terpisah (lihat correlations.js untuk sumber field, dan diskusi kenapa 3 axis ini
// tidak saling redundant — level vs arah vs kelengkungan smile):
// 1. Arah + momentum sentimen (skew + skewPercentChange)
// 2. Level volatilitas yang diharapkan pasar (cvolPrice + %chg)
// 3. Antisipasi kejutan mendadak 2 arah sekaligus, independen dari arah (convexInd + %chg)
// Versi framing prompt CME-vs-COT (2026-08-08) — dipakai `_formatOptionsSentimentBlock`
// (implisit, lewat parameter `prioritized`) & direkam ke tiap setup auto-entry
// (`cme_priority_prompt_v` di buildNewSetupEntry, ohlcvAnalyzeHandler) supaya generasi
// data sebelum/sesudah perubahan framing bisa dibedakan tanpa nebak dari timestamp.
// Naikkan angka ini setiap kali TEKS framing di bawah direvisi lagi.
const COT_CME_PROMPT_VERSION = 2;

// ── AATAS — "Auto AI to Auto System" (2026-08-22) ─────────────────────────────
// Porting checklist SMC/ICT manual (index.html PB_REGIME_CHECK + PLAYBOOKS.smc_ict)
// ke jalur auto-entry, dengan 8 delta hasil rekonsiliasi dengan cara trading nyata
// user. Latar: audit 2026-08-21/22 menemukan win rate auto-entry anjlok 64% -> 25%
// dengan DUA pola mekanistik (bukan sekadar variasi statistik):
//   1. conflict='waktu' (AI menandai sendiri risiko event lalu tetap entry) -> 20% WR.
//   2. Fade-tren GC=F & CHF/JPY — short di tengah uptrend kuat karena "RSI overbought".
// Root cause: bias ditentukan dari TEKNIKAL dulu, makro cuma catatan kaki non-blocking.
// AATAS membalik urutannya: makro jadi GATE di depan, teknikal cuma presisi timing.
//
// ISOLASI (Opsi A plan AATAS, keputusan arsitektur wajib — dipilih & dicatat 2026-08-22):
// SELURUH blok ini HANYA aktif saat `isAutoCall === true`. Jalur manual publik ("Analisa
// AI") tetap memakai makro_alignment/confidence/Sistem Hakim/contradiction-guard APA
// ADANYA — dua tempat render badge "Keselarasan Makro" di index.html adalah fitur PUBLIK,
// mengganti field-nya = memutus fitur publik. Preseden pola karantina yang sama:
// framing CME-priority (`hasCmeData && isAutoCall`, 2026-08-08).
//
// Naikkan AATAS_PROMPT_VERSION setiap kali TEKS checklist di bawah direvisi — angka ini
// direkam per setup (`aatas_v`) supaya generasi prompt lama/baru bisa dibedakan tanpa
// menebak dari `ts`.
//
// v2 (2026-08-25) — AATAS v2 "Penegakan Kode": satu panggilan AI serba-ada dipecah jadi
// DUA panggilan ramping (Call 1 makro-only, Call 2 teknikal-only), AI Kritikus (Gate A)
// dibuang dari jalur auto, dan gate/skor/pilihan level TIDAK LAGI laporan bebas AI —
// ditegakkan/dihitung kode. Latar: 2 dari 4 setup live pertama v1 melanggar aturan v1
// sendiri (RSI 76.5 dipakai sebagai driver bearish XAU/USD; arah AUD/NZD dipinjam dari
// "struktur teknikal H4" padahal `strong_vs_weak:false`) — dua-duanya lolos karena
// larangan itu cuma imbauan teks di prompt.
// v6 (2026-09-06, PLAN AC Tahap 1) — blok [DATA RILIS EKONOMI] (fundamental:<CUR> kedua
// kaki) masuk Call 1 + Kritikus; Step 0(b) & Step 2 menunjuk blok itu secara eksplisit
// dan menegaskan driver harus tentang negara kaki pair sendiri.
// v7 (2026-09-06, permintaan user "kerjakan sekarang") — definisi `technical.score_pct`
// diperjelas di Call 2: skor STRUKTUR & LOKASI saja (Step 4-5 + 7), terpisah dari
// fundamental, bukan salinan checklist_pct. Latar: audit S350 lanjutan — 15/15 setup
// angkanya nyaris identik checklist_pct (AI menyalin skor total). Murni observability
// (angka ini tidak dibaca gate/verdict mana pun), jadi TIDAK ada epoch POLICY_EPOCHS baru.
// v8 (2026-09-06, PLAN AC Tahap 3 jalan tengah, POLICY_EPOCHS v45) — Call 2: menu
// kandidat TP disaring RR>=AATAS_MIN_RR (bukan 1:1) & instruksi tp menyebut 1:2;
// paksaan "pilih zona terdekat ke Now" DIHAPUS, diganti tuntutan konsisten dengan
// fib_reason AI sendiri (bukan tabel kedalaman baru — keputusan user).
// v12 (PLAN AF-1/2, 2026-10-12): kontrak trigger/volatilitas/options diselaraskan
// dengan evaluator dan menu level; fallback auto memakai RR>=2; Call 2 tidak diminta
// menulis verdict; skor teknikal tetap independen tanpa dipaksa berbeda angkanya.
// v13 (PLAN AF-3, 2026-10-12): data positioning COT/retail dikeluarkan secara
// struktural dari Call 1 agar penentu arah tidak menerima input yang checklist-nya
// sendiri nyatakan hanya untuk audit terpisah. Snapshot, jalur manual, dan Gate A
// tetap menerima data lengkap.
// v14 (PLAN AF-4, 2026-10-12): track record gabungan jalur auto menjadi statistik
// deskriptif mentah, bukan mandat adaptasi trigger/skor/gate. Gate A menerima pagar
// yang sama; formatter dan prompt Kritikus manual tetap memakai perilaku lama.
const AATAS_PROMPT_VERSION = 16;

// (2026-09-02) `final_validation` (Step 8, COT/retail) dipaksa nilai ini untuk SEMUA
// setup AATAS — Call 2 (yang mengisi field ini di v1/v2) tidak pernah menerima data
// COT/retail sama sekali, jadi nilai
// apa pun yang pernah ditulis di sana ("searah"/"melawan"/"netral") adalah karangan
// tanpa data — ditemukan dari audit live 2026-09-02 (`riset.md` folder
// professional_llm_trader). Dibuat konstan (bukan dihitung ulang tiap kali) supaya
// teksnya konsisten dan gampang di-grep kalau nanti Step 8 benar-benar diimplementasi
// (mis. dipindah ke Call 1 yang punya datanya).
const AATAS_STEP8_UNAVAILABLE = Object.freeze({
  cot: 'tidak tersedia', retail: 'tidak tersedia',
  efek: 'Data COT/retail tidak dikirim ke panggilan yang menilai Step 8 (keterbatasan pipeline saat ini) — tidak mempengaruhi checklist_pct.',
});

// (2026-09-02) verdict TIDAK LAGI diambil dari laporan bebas AI — diturunkan KODE dari
// checklist_pct + status gate/conflict, memakai band yang SUDAH tertulis di prompt sejak
// AATAS v1 (sama persis `ckGetVerdict()` di index.html/checklist manual, supaya bisa
// dibandingkan tanpa tabel penerjemah). Root cause yang ditutup: AI menulis skor DAN
// label sendiri, kadang tidak konsisten satu sama lain (live 2026-09-02: checklist_pct
// 78 tapi verdict "PERTIMBANGKAN", padahal band 75-89% di prompt sendiri = "SIAP
// TRADE") — label sekarang dijamin cocok skornya. TIDAK menyentuh CARA checklist_pct
// dihitung (tetap sepenuhnya opini AI, bobot fundamental/Step 2 tetap "tinggi" sesuai
// instruksi prompt — poin 9 plan lama "checklist_pct dihitung kode" TETAP DITUNDA,
// lihat progress.md).
// (2026-09-02, dipertimbangkan ulang sesi ini) enum 4-state, BUKAN boolean biner:
// gate keras HANYA untuk "berlawanan" (struktur dominan jelas menunjuk arah kebalikan
// bias) — "campur"/"netral" LOLOS, sama filosofinya dengan gate arah_driver_berlawanan
// (konservatif, cuma menahan kasus yang benar-benar jelas, supaya struktur
// ambigu/campuran tidak salah tembak).
// TIDAK memakai skor "confidence" tambahan (sempat dipertimbangkan) — angka self-report baru
// persis pola yang baru diperbaiki di checklist_pct/verdict (Session 343), sengaja
// dihindari supaya tidak menambah lapisan angka yang butuh kalibrasi baru.
function _isStructureOpposingBias(technical) {
  return !!(technical && technical.struktur_vs_bias === 'berlawanan');
}

// Ambang RR minimal AATAS Step 6. Angkanya BUKAN angka baru: prompt Step 6 sudah lama
// menulis "RR minimal 1:2 (ideal 1:3 ke atas) ... Kalau RR di bawah 1:2 ... 
// gate_risk_management.pass=false dan TIDAK ADA setup" — yang belum ada cuma
// penegakannya.
const AATAS_MIN_RR = 2;

// BUG DITEMUKAN & DIFIX (2026-09-04, audit setup harian atas permintaan user):
// `gate_risk_management` adalah SATU-SATUNYA gate AATAS yang masih 100% laporan bebas
// AI — `pass` dipercaya apa adanya, `note` tidak pernah diadu dengan level yang model
// itu sendiri kirim. Audit 16 setup populasi AATAS (policy_v>=31): 12 di antaranya
// menulis angka RR di `note` yang TIDAK cocok dengan entry/sl/tp di respons yang SAMA
// (9 dari 12 level-nya tidak pernah di-refine, jadi bukan efek perubahan level
// belakangan), dan klaimnya nyaris selalu mendarat di 2,1-2,6 — persis di atas ambang —
// sementara RR aktual berkisar 1,02 sampai 11,90. Pola itu bukan salah hitung acak,
// melainkan "menulis angka yang lolos". Akibat nyatanya: dua setup dengan RR aktual DI
// BAWAH 1:2 (AUDNZD=X:1788480927701 rr 1,24 dan AUDNZD=X:1788221723137 rr 1,02) tetap
// pass=true lalu jadi setup hidup, padahal aturan sistem sendiri memerintahkan NO TRADE.
//
// Kode SUDAH memegang angka yang benar sejak dulu: `structured.risk_reward` dihitung
// dari level FINAL di sanity-check RR (cari "RR check (only meaningful once direction"),
// setelah snap ke [KANDIDAT SL/TP]. Sekarang angka itu yang memutuskan; klaim model
// disimpan utuh di dalam note supaya jejak auditnya tidak hilang (prinsip sama seperti
// [CEK KONTRADIKSI]: koreksi ditandai, teks asli tetap dibawa).
//
// Pola & alasan SAMA dengan POLICY_EPOCHS v40 poin (3) dan (4) — `verdict` dan
// `final_validation` sudah lebih dulu dicabut dari laporan bebas AI ke perhitungan kode.
// Efeknya otomatis merambat tanpa cabang baru: pass=false -> _deriveAatasVerdict
// mengembalikan 'NO TRADE' -> _aatasRejectReason mengembalikan 'gate_risk_management'
// -> level di-null-kan -> setup tidak pernah lahir.
//
// FAIL-OPEN kalau `rr` bukan angka (level sudah di-drop sanity-check, atau memang bukan
// setup): gate dikembalikan APA ADANYA, jangan mengarang kegagalan dari ketiadaan data —
// pola sama _goldYieldCorrAnomaly (null = TIDAK DIKETAHUI, bukan "aman").
function _finalizeAatasDataNotes(st) {
  const original = st.reasoning_note_reported ?? st.reasoning_note ?? null;
  st.reasoning_note_reported = original;
  if (st.gate_risk_management && Number.isFinite(st.risk_reward)) {
    const gate = st.gate_risk_management;
    st.gate_risk_management = { ...gate, note_reported: gate.note_reported ?? gate.note ?? null,
      note: 'RR dari level final = 1:' + st.risk_reward.toFixed(2) + '; status gate: ' + String(gate.pass) + '. Catatan model tersedia di note_reported.' };
  }
  const facts = ['HASIL KODE: bias ' + (st.bias || 'tidak diketahui'),
    'RR final ' + (Number.isFinite(st.risk_reward) ? '1:' + st.risk_reward.toFixed(2) : 'tidak tersedia'),
    'checklist final ' + (st.checklist_pct ?? 'tidak tersedia') + '%',
    st.reasoning_note_truncated ? 'narasi model terpotong di batas keluaran; keputusan final tetap memakai field terstruktur dan kode' : null,
    st.regime_check?.event_note, st.trigger].filter(Boolean).join('; ');
  st.reasoning_note = facts + (original ? '\nLAPORAN ASLI MODEL (klaim angka/waktu dapat berbeda dari hasil kode di atas): ' + original : '');
  return st;
}

function _enforceAatasRrGate(gateRisk, rr) {
  if (!gateRisk || gateRisk.pass !== true) return gateRisk;
  if (!Number.isFinite(rr)) return gateRisk;
  // `rr` sudah dibulatkan 2 desimal di sanity-check — toleransi kecil supaya RR yang
  // memang persis 1:2 tidak gugur gara-gara pembulatan, bukan pelonggaran ambang.
  if (rr >= AATAS_MIN_RR - 0.005) return gateRisk;
  return {
    pass: false,
    note: `[CEK RR KODE] RR aktual dari level yang dikirim model = 1:${rr.toFixed(2)}, di bawah ambang Step 6 (1:${AATAS_MIN_RR}) — gate dipaksa gagal oleh kode, bukan oleh laporan model. Catatan asli model: ${gateRisk.note || '(kosong)'}`,
  };
}

function _deriveAatasVerdict({ checklistPct, conflict, gateRiskPass, hasTechnical, structureOpposing }) {
  if (gateRiskPass === false) return 'NO TRADE';
  // Call 2 tidak pernah menghasilkan penilaian teknikal (Gate 1 gagal -> short-circuit,
  // Call 2 gagal total, atau jawabannya tidak bisa diparse) -> tidak ada dasar untuk
  // verdict apa pun selain NO TRADE, terlepas dari checklist_pct (yang bisa saja null
  // ATAU sudah di-cap <=45 dari skor Call 1 di jalur short-circuit gate 1).
  if (!hasTechnical) return 'NO TRADE';
  // Struktur dominan JELAS berlawanan dengan bias terkunci — sebelumnya cuma imbauan
  // teks (kasus nyata: AUDNZD=X:1788182128048, technical.fib_reason sendiri menulis
  // "struktur H4 masih bullish... tapi entry di resistance karena bias bearish" dan
  // tetap keluar setup 78%). Sekarang ditegakkan kode, sama pola gate_risk_management.
  if (structureOpposing) return 'NO TRADE';
  if (!Number.isFinite(checklistPct)) return null;
  if (checklistPct < 50) return 'NO TRADE';
  if (conflict === 'arah') return 'KONFLIK-REVIEW';
  if (checklistPct < 75) return 'PERTIMBANGKAN';
  if (checklistPct < 90) return 'SIAP TRADE';
  return 'ENTRY';
}

// Anomali korelasi live yield-emas dari cache `correlations_v3` (api/correlations.js
// `gold_correlations.RealYield`). Ambang |r20-r60| > 0,4 = ambang anomali yang SUDAH
// tervalidasi & dipakai modul korelasi itu sendiri — bukan angka baru yang dikarang di
// sini (pelajaran 2026-08-16: jangan pakai r20 mentah harian sebagai pemicu, itu noise).
// Return null = TIDAK DIKETAHUI (cache kosong / seri RealYield tidak terhitung) — caller
// WAJIB memperlakukannya fail-open, bukan sebagai "tidak anomali".
function _goldYieldCorrAnomaly(corrData) {
  const ry = corrData && corrData.gold_correlations && corrData.gold_correlations.RealYield;
  if (!ry || ry.r20 == null || ry.r60 == null) return null;
  return Math.abs(ry.r20 - ry.r60) > 0.4;
}

// Hitung berapa dari 3 vote regime_check.gold (real_yield/dxy/risk_regime) yang searah
// dengan `arah` (bias makro terkunci) — pure, dipakai isGoldRegimeBlocked (2026-09-02).
// "netral" tidak dihitung ke arah manapun (bukan pendukung, bukan penentang). Return
// null kalau arah tidak valid ATAU tidak satu pun dari 3 field itu vote yang valid
// (AI belum ikut skema baru sama sekali) — caller (isGoldRegimeBlocked) WAJIB
// memperlakukan null sebagai fail-open, pola sama seluruh guard di file ini.
function _countGoldRegimeAligned(goldReport, arah) {
  const dir = String(arah || '').toLowerCase().trim();
  if (dir !== 'bullish' && dir !== 'bearish') return null;
  if (!goldReport || typeof goldReport !== 'object') return null;
  let count = 0, reported = 0;
  for (const k of ['real_yield', 'dxy', 'risk_regime']) {
    const v = String(goldReport[k] || '').toLowerCase().trim();
    if (v !== 'bullish' && v !== 'bearish' && v !== 'netral') continue;
    reported++;
    if (v === dir) count++;
  }
  return reported > 0 ? count : null;
}

// ── AATAS v2 (2026-08-25): checklist dipecah dua ──────────────────────────────
// v1 memakai SATU blok checklist Step 0-9 untuk satu panggilan AI yang melihat semua
// data. v2 memecahnya jadi dua blok yang dikirim ke dua panggilan berbeda, karena
// pemisahan DATA-nya (bukan cuma teksnya) yang bikin pelanggaran mustahil: Call 1
// tidak menerima satu byte pun data teknikal, jadi "RSI overbought" tidak bisa bocor
// ke driver fundamental walau modelnya ingin.
//
// Pembagian step: Call 1 = Step 0-3 (arah), Call 2 = Step 4-8 (lokasi, waktu, risiko,
// validasi akhir) + skor gabungan. Step 1-2 TIDAK cuma dinilai AI lagi — hasil
// laporannya ditegakkan ulang kode lewat `_evaluateAatasGate1`.
// Murni string-building (pure) supaya bisa diuji tanpa Redis/AI.

// Regex penegakan larangan indikator. Dipakai memindai teks driver+konfirmasi Call 1
// (kode, bukan imbauan) — kasus nyata yang ditutup: XAU/USD 2026-08-24 menyebut
// "RSI 76.5" sebagai alasan bearish di `fundamental_bias.driver`.
const AATAS_FORBIDDEN_INDICATOR_RE = /\b(RSI|MACD|SMA|EMA|pivot)\b/i;

// Blok checklist Call 1 — MAKRO SAJA (Step 0-3). Tidak menyebut chart sama sekali.
function _buildAatasMacroChecklistBlock({ label, isXau, goldCorr }) {
  const legs = String(label || '').toUpperCase().split('/').map(x => x.trim()).filter(Boolean);
  const legA = legs[0] || 'BASE', legB = legs[1] || 'QUOTE';
  const L = [];
  L.push('[CHECKLIST AATAS — BAGIAN 1 DARI 2: MAKRO/FUNDAMENTAL]');
  L.push('Tugasmu di sini HANYA menentukan ARAH dari makro/fundamental. Kamu SENGAJA tidak diberi data chart/indikator apa pun — lokasi & waktu masuk ditentukan di tahap terpisah setelah kamu selesai. DILARANG menyebut RSI, MACD, SMA, EMA, pivot, atau struktur chart sebagai alasan apa pun; teks yang menyebutnya akan otomatis ditolak kode dan setup dibatalkan.');
  L.push('GATE = wajib lolos penuh, tidak bisa ditawar: kalau gagal, TIDAK ADA setup. Bobot biasa = menyumbang skor persen, tidak menggagalkan sendirian.');
  L.push('');
  if (isXau) {
    L.push('STEP 0 REGIME CHECK (PRE-GATE, cabang XAU/USD):');
    L.push('- Real Yield + DXY + Risk Regime: nilai SATU PER SATU secara eksplisit apakah masing-masing mendukung emas NAIK (bullish), TURUN (bearish), atau netral. Laporkan TIGA field terpisah di regime_check.gold: real_yield, dxy, risk_regime (isi persis salah satu dari "bullish"/"bearish"/"netral") — kode yang menghitung berapa banyak yang sepakat dengan arahmu, jangan menyimpulkan sendiri kata "unanimous" atau semacamnya.');
    const corrTxt = goldCorr && goldCorr.r20 != null && goldCorr.r60 != null
      ? `Korelasi live emas vs real yield saat ini: r20 ${goldCorr.r20.toFixed(2)} vs r60 ${goldCorr.r60.toFixed(2)} (selisih ${Math.abs(goldCorr.r20 - goldCorr.r60).toFixed(2)}) — status: ${goldCorr.anomaly ? 'ANOMALI (di luar ambang 0,4)' : 'NORMAL'}.`
      : 'Korelasi live emas vs real yield: data tidak tersedia saat ini.';
    L.push(`- Idealnya ketiganya bertiga sepakat (3/3) dengan arahmu — itu conviction penuh, entry tetap boleh jalan berapa pun status korelasinya. Kalau TIDAK 3/3: ${corrTxt} Korelasi NORMAL (atau data tidak tersedia) -> tetap boleh lanjut, Real Yield sendiri cukup jadi penentu. Korelasi ANOMALI -> HANYA boleh lanjut kalau minimal 2 dari 3 sinyal tetap sepakat dengan arahmu (mayoritas menutupi korelasi yang sedang tidak bisa dipercaya); kalau cuma 0-1 dari 3 yang sepakat DAN korelasi anomali, itu TIDAK ENTRY sama sekali (satu-satunya hard-stop baru di Step 0).`);
    L.push('- Rate Path Fed implied (kalau ada di data di atas): konteks tambahan saja, TIDAK memblokir.');
    L.push('- Event high-impact <6 jam ke depan untuk USD/emas: TUNGGU sampai lewat (entry ditunda, ukuran risiko TIDAK dikecilkan) — set regime_check.event_wait=true dan jelaskan di conflict_note. Ini BUKAN alasan membatalkan tesis.');
    L.push('- COT & retail sentiment bukan bukti makro pada panggilan ini. Positioning tetap dinilai terpisah oleh lapisan audit risiko; jangan menebak atau memindahkannya ke field makro.');
  } else {
    L.push('STEP 0 REGIME CHECK (PRE-GATE):');
    L.push('- Regime saat ini (risk_on/neutral/elevated/risk_off) dari baris RISK REGIME.');
    L.push(`- CB Bias ${legA} dan ${legB} dari DUA sumber sekaligus: (a) bias resmi bank sentral di FUNDAMENTAL TERSTRUKTUR, dan (b) pembacaanmu sendiri atas angka rilis mentah di blok [DATA RILIS EKONOMI] (inflasi/GDP/tenaga kerja/PMI/retail, actual vs forecast vs previous) — kalau blok itu tidak ada untuk salah satu leg, katakan datanya tidak tersedia, jangan menebak dari negara lain. Kalau dua sumber ini BERBEDA untuk leg yang sama, itu TIDAK memblokir — set regime_check.cb_source_conflict=true dan turunkan checklist_pct sedikit.`);
    L.push('- Event high-impact <6 jam ke depan untuk pair ini: TUNGGU sampai lewat (entry ditunda, ukuran risiko TIDAK dikecilkan) — set regime_check.event_wait=true dan jelaskan di conflict_note. Ini BUKAN alasan membatalkan tesis, dan BUKAN alasan mengecilkan size.');
    L.push('- Real yield differential TIDAK dipakai sebagai pre-gate di pair FX (hanya relevan untuk XAU/USD).');
    L.push('- COT & retail sentiment bukan bukti makro pada panggilan ini. Positioning tetap dinilai terpisah oleh lapisan audit risiko; jangan menebak atau memindahkannya ke field makro.');
  }
  L.push('');
  L.push('STEP 1 VALIDITAS DRIVER (GATE): driver makro yang kamu pakai WAJIB (a) bukan asumsi pribadi, (b) punya bukti nyata — data rilis/statement resmi/event aktual yang ADA di konteks di atas, (c) bisa diverifikasi, (d) relevan pada waktu/horizon keputusan dengan tanggal sumber yang dapat diperiksa, dan (e) dirumuskan TANPA kata "akan"/"harusnya"/"kemungkinan"/"biasanya". Kalau salah satu tidak terpenuhi: gate_validitas_driver.pass=false dan TIDAK ADA setup.');
  L.push('');
  L.push(`STEP 2 FUNDAMENTAL BIAS (GATE, bobot tinggi): ada driver utama yang jelas; ${legA} jelas menguat atau melemah; ${legB} kebalikannya; minimal 2 konfirmasi dari kategori berbeda (data ekonomi / kebijakan moneter / geopolitik-risk sentiment); tidak ada konflik antar faktor; pair ini strong-vs-weak (bukan strong-vs-strong atau weak-vs-weak). Arah hasil step inilah bias-mu, dan itu FINAL — tahap teknikal setelah ini TIDAK BOLEH mengubahnya.`);
  L.push(`- KONVENSI ARAH (WAJIB dipatuhi persis, ini penyebab paling sering kesalahan): pair ${legA}/${legB} ditulis base/quote. "bullish" berarti ${legA} MENGUAT relatif ke ${legB} (pair naik). "bearish" berarti ${legA} MELEMAH relatif ke ${legB} — SAMA ARTINYA DENGAN ${legB} MENGUAT relatif ke ${legA} (pair turun). Sebelum menjawab, cek ulang: setiap driver/konfirmasi yang kamu tulis harus mendukung arah ini, BUKAN kebalikannya — kalau drivermu bilang "${legB} tertekan/melemah/rentan", itu argumen BULLISH (${legA} menang), bukan bearish, walau ${legB} kedengarannya "kena masalah".`);
  L.push('- MEKANISME SHORT SQUEEZE: penutupan short suatu mata uang berarti pembelian mata uang itu, sehingga mendukung penguatannya. Short squeeze mata uang quote mendukung pair turun, bukan naik. Terapkan konvensi ini juga dalam konflik dan paragraf penjelasan; crowded short sendiri tidak membuktikan squeeze akan terjadi.');
  L.push(`- DUA SISI KASUS (case_bullish_pct / case_bearish_pct): sebelum menyimpulkan arah, susun dulu kasus untuk KEDUA arah, lalu bagi 100 di antara keduanya sesuai kekuatan bukti — bukan sesuai seberapa yakin kamu pada kesimpulan yang sudah kamu ambil. case_bullish_pct = kekuatan kasus ${legA} menguat; case_bearish_pct = kekuatan kasus ${legB} menguat; jumlahnya WAJIB tepat 100. Kalau buktinya benar-benar berimbang, tulis apa adanya (mis. 52 dan 48) — angka mepet BUKAN kegagalan dan TIDAK membatalkan setup, itu informasi yang berguna. Yang salah adalah memaksakan angka tinggi supaya kesimpulanmu terlihat kuat: kalau kamu memberi 70 ke satu sisi, itu berarti kasus sisi lawan hanya 30 — pastikan kamu memang bersedia mengatakan itu. "arah" WAJIB sama dengan sisi yang angkanya lebih besar.`);
  L.push(`- konflik BUKAN tempat menaruh bukti pendukung sekunder — isi HANYA kalau ada faktor yang benar-benar MELAWAN arah yang kamu simpulkan di atas (mis. rilis domestik relevan yang berlainan sinyal; jangan mengarang positioning yang tidak dikirim). Bukti yang justru MENDUKUNG arahmu (walau kekuatannya sedang/lemah) masuk konfirmasi, bukan konflik. Kalau semua bukti searah, konflik null.`);
  L.push(`- strong_vs_weak WAJIB kamu nilai sendiri, dan kode MEMERIKSA jawabannya: kalau kamu isi false, setup otomatis dibatalkan. Jangan mengisi true supaya "lolos" — isi apa adanya.`);
  L.push(`- SEBELUM menjawab strong_vs_weak, telusuri MEKANISME lintas-faktornya, jangan cuma membandingkan label bias bank sentral mentah. Dua mata uang bisa sama-sama berlabel "hawkish" tapi salah satunya relatif lebih kuat karena faktor lain: pair komoditas WAJIB dicek ke penggeraknya (CAD ke harga minyak/WTI, NOK ke minyak, AUD & NZD ke logam industri/produk susu dan selera risiko China, JPY & CHF ke arus safe haven, EUR ke differential suku bunga vs Fed) — pola yang sama seperti instruksi WTI -> ekspektasi inflasi -> real yield. Kalau angka penggeraknya ada di data di atas, sebut angkanya.`);
  L.push('- konfirmasi WAJIB minimal 2 item dari KATEGORI BERBEDA, masing-masing menyebut data konkret. Kode menghitung jumlahnya — kurang dari 2 berarti setup dibatalkan.');
  L.push('- Boleh memakai TREN DATA AKUMULATIF sebagai fakta terhitung dari blok [DATA RILIS EKONOMI] (contoh: "3 dari 3 rilis data CAD terakhir meleset di bawah forecast") dan data pasar forward-looking RIIL kalau tersedia di atas (rate path). Driver dan konfirmasi utamamu HARUS tentang negara kaki pair ini sendiri — data negara lain (mis. AS untuk AUD/NZD) hanya boleh jadi pendukung tambahan, bukan satu-satunya alasan. Yang tetap DILARANG: spekulasi ("akan"/"harusnya"/"kemungkinan"/"biasanya") tanpa angka di baliknya.');
  L.push('');
  L.push('STEP 3 PRE-MARKET DECISION: bias dikunci dan tidak berubah kecuali ada berita besar (market-moving/geopolitik/data ekonomi penting). Kode melindungi entry dari kalender/breaking-news dan meminta analisa baru setelah event pada pending. Review posisi open tetap membutuhkan pemicu serta bukti baru. Jelaskan katalis berikutnya dan fakta apa yang membatalkan alasan awal; jangan menganggap semua perubahan tesis pasti sudah tertangani otomatis.');
  L.push('');
  L.push('YANG BUKAN URUSANMU DI SINI (ditangani tahap/kode lain, jangan dinilai): struktur teknikal & lokasi entry, level SL/TP & risk/reward, posisi COT/retail, skor akhir checklist. Fokus penuh ke arah makro + buktinya.');
  return L.join('\n');
}

// Blok checklist Call 2 — TEKNIKAL SAJA (Step 4-5 + timing Step 7). Bias sudah dikunci
// Call 1 dan dikirim sebagai FAKTA; tugas panggilan ini cuma menilai apakah lokasi yang
// SUDAH dipilih kode layak dimasuki, atau pasar sedang tidak layak entry sama sekali.
function _buildAatasTechnicalChecklistBlock({ isXau, lockedBias }) {
  const L = [];
  L.push('[CHECKLIST AATAS — BAGIAN 2 DARI 2: STRUKTUR & LOKASI ENTRY]');
  L.push(`Arah trade SUDAH DIKUNCI dari analisa makro/fundamental: ${lockedBias.toUpperCase()}. Itu FAKTA yang TIDAK BOLEH kamu ubah, tawar, atau balik — tugasmu bukan menentukan arah, tapi menentukan DI MANA dan KAPAN masuk (dan apakah struktur mengizinkan masuk sama sekali).`);
  L.push('INDIKATOR MOMENTUM DIBUANG: pembacaan RSI dan MACD sengaja TIDAK dikirim ke kamu, dan DILARANG dipakai sebagai alasan apa pun — "RSI overbought/oversold" sebagai alasan melawan tren adalah penyebab langsung rentetan kerugian sistem ini sebelumnya. SMA dan pivot boleh dipakai sebagai LEVEL HARGA struktural (setara cluster S/R), TIDAK PERNAH sebagai sinyal arah atau momentum.');
  L.push('GATE = wajib lolos penuh, tidak bisa ditawar: kalau gagal, TIDAK ADA setup (entry_zone/sl/tp/entry_basis = null). Bobot biasa = menyumbang skor persen, tidak menggagalkan sendirian.');
  L.push('');
  L.push('STEP 4 STRUKTUR TEKNIKAL (bobot tinggi): arah teknikal WAJIB sejalan dengan bias terkunci; ada Break of Structure (BOS)/shift; market tidak dalam ranging sempit; ada area jelas (supply-demand / cluster S/R). Konteks likuiditas (equal highs/lows, stop hunt/sweep) boleh disebut sebagai sinyal TAMBAHAN dengan bobot LEBIH RENDAH dari BOS/S-R — jangan pernah menjadikannya satu-satunya alasan entry.');
  if (isXau) L.push('- Tambahan XAU/USD: option expiry/volume sebagai lapis konfirmasi, dan sentimen options CME (kalau ada di atas) sebagai pemanis konfirmasi — TIDAK PERNAH jadi penentu sendiri.');
  L.push('- Kalau struktur teknikal jelas BERLAWANAN dengan bias terkunci, atau pasar ranging sempit: JANGAN membalik bias dan JANGAN memaksakan setup. Set entry_zone/sl/tp null dan jelaskan kondisi yang ditunggu di trigger; server yang menghitung label verdict.');
  L.push('- WAJIB isi technical.struktur_vs_bias, salah satu PERSIS: "selaras" (struktur jelas mendukung arah bias), "netral" (struktur tidak jelas mendukung ATAU melawan), "campur" (ada elemen mendukung DAN melawan sekaligus, timeframe/sinyal tidak sepakat), "berlawanan" (struktur dominan JELAS menunjuk arah kebalikan dari bias — bukan cuma satu pullback/retracement minor). HANYA pilih "berlawanan" jika kamu juga null-kan entry_zone/sl/tp karena struktur tidak layak — kode akan menegakkan ulang isian ini; JANGAN pilih label lain padahal strukturnya jelas berlawanan.');
  L.push('');
  L.push('STEP 5 ENTRY LOCATION + TRIGGER: entry HANYA di area valid (pullback/retest/liquidity sweep), bukan di tengah impuls. Fibonacci dipakai sebagai ZONA 0,382-0,618, bukan titik tunggal 0,618: tren KUAT (BOS bermomentum kuat) berarti retracement dangkal, condong ke 0,382; tren LEMAH/ranging berarti retracement dalam, condong ke 0,618; kalau kekuatan tren AMBIGU, pakai titik tengah zona (~0,5). Eksekusi operasional menunggu rejection H1 tertutup di zona setelah kalender, lalu memakai open H1 berikutnya jika sesi dan RR efektif tetap valid. Kode memisahkan momentum dan choppy; zona tengah range dan range sempit tidak layak. Jangan menyebut sentuhan zona saja sebagai entry terkonfirmasi.');
  L.push('');
  L.push('STEP 6 RISK MANAGEMENT (GATE): RR minimal 1:2 (ideal 1:3 ke atas) dan SL di balik struktur (bukan angka random). Risiko per entry FLAT 2% tanpa pengecualian kondisi apa pun — konflik/keraguan TIDAK PERNAH mengecilkan ukuran posisi, itu hanya alarm perhatian. Kalau RR di bawah 1:2 atau SL tidak punya dasar struktural: gate_risk_management.pass=false dan TIDAK ADA setup.');
  L.push('');
  L.push('STEP 7 TIMING: trigger dan fill hanya pada sesi London/New York dengan DST untuk semua pair, termasuk AUD/NZD; tidak ada pengecualian Tokyo. Jangan entry berdempetan dengan rilis high-impact. Laporkan event di horizon pada conflict="waktu". Kode membatalkan pending yang melewati event relevan untuk meminta analisa baru; tesis makro belum tentu salah. Jangan mengecilkan ukuran posisi.');
  L.push('');
  L.push('STEP 8 VALIDASI TERAKHIR (bobot RENDAH): TIDAK dinilai di sini — data COT/retail TIDAK dikirim ke panggilan ini (sengaja, keterbatasan pipeline saat ini), jadi jangan menebak/mengarang status COT/retail. final_validation diisi kode, bukan kamu.');
  L.push('');
  L.push('STEP 9 DISIPLIN: urusan setelah entry (manajemen posisi berjalan), BUKAN syarat sebelum entry — tidak dinilai di sini.');
  L.push('');
  L.push('YANG BUKAN URUSANMU DI SINI: arah/bias (sudah dikunci Step 0-2 dan sudah diverifikasi kode), penilaian ulang fundamental, status COT/retail (Step 8), dan label verdict (dihitung kode dari checklist_pct-mu). Kalau struktur tidak layak, null-kan level dan jelaskan fakta teknikalnya; jangan membalik arah.');
  return L.join('\n');
}

// Buang baris indikator murni dari teks DATA TEKNIKAL sebelum dikirim ke Call 2.
// v1 sudah melarang RSI/MACD/SMA/pivot memengaruhi keputusan lewat teks prompt, dan
// justru larangan itu yang dilanggar — jadi di v2 datanya tidak dikirim sama sekali,
// bukan cuma dilarang dipakai. Bonus: prompt Call 2 ikut mengecil.
// BATASNYA — yang dibuang HANYA baris yang menyajikan indikator sebagai PEMBACAAN
// MOMENTUM ("RSI 76.5 overbought", "MACD bullish crossover"): itu bentuk yang dipakai
// untuk melawan tren, dan itulah penyebab langsung rentetan kerugian sistem ini.
// Yang TETAP dikirim adalah baris yang menyajikan LEVEL HARGA struktural (pivot harian,
// prev day/week H-L, S/R, fibonacci) — termasuk nama struktur penyusun [ZONA KONFLUENSI]/
// [KANDIDAT SL/TP] yang masih bisa menyebut "SMA50 Daily"/"pivot S1" sebagai asal-usul
// angka. Dua alasannya: (1) level bukan sinyal arah, dan arah di v2 sudah dikunci Call 1
// sebelum panggilan ini ada; (2) instruksi pemilihan entry/SL/TP yang dipakai BERSAMA
// jalur manual memang merujuk level-level itu — menyensor datanya sambil tetap menyuruh
// AI memilih darinya cuma menghasilkan prompt yang menunjuk data yang tidak ada.
function _stripIndicatorLines(text) {
  if (typeof text !== 'string' || !text) return '';
  const DROP = ['[INDIKATOR Daily]', '[MACD H4', '[RSI-14 H4]'];
  return text.split('\n').filter(line => !DROP.some(p => line.startsWith(p))).join('\n');
}

// Normalisasi field AATAS dari jawaban model (pure, dipakai hanya di jalur isAutoCall).
// Prinsip sama seluruh normalisasi lain di handler ini: model tidak patuh skema ->
// null, JANGAN dipaksa ke satu nilai (nilai keliru mencemari data evaluasi lebih parah
// daripada nilai kosong). Tidak melempar apa pun — dipanggil di dalam try parse.
function _normalizeAatasFields(structured) {
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : null;
  const str = v => (typeof v === 'string' && v.trim()) ? v.trim() : null;
  const gate = v => {
    const o = obj(v);
    if (!o) return null;
    return { pass: (o.pass === true || o.pass === false) ? o.pass : null, note: str(o.note) };
  };
  // BUG DITEMUKAN & DIFIX (2026-08-31, verifikasi live sesi Gate D): `Number(null)` dan
  // `Number('')` dua-duanya = 0 — jadi Call 2 yang memulangkan `checklist_pct: null`
  // (atau string kosong) tersimpan sebagai skor **0%**, bukan "tidak diketahui". Bedanya
  // besar untuk populasi eksperimen ini: 0% terbaca seperti setup yang dinilai gagal
  // total padahal modelnya cuma tidak mengisi angkanya (ketahuan di
  // EURUSD=X:1788165295691 — `technical.score_pct` 70, tapi checklist_pct 0 & verdict
  // null). Sekarang hanya angka/string-angka yang benar-benar ada yang diterima; sisanya
  // null, sama seperti field checklist lain yang hilang.
  const pctIn = structured.checklist_pct;
  const pctRaw = (typeof pctIn === 'number' || (typeof pctIn === 'string' && pctIn.trim() !== ''))
    ? Number(pctIn)
    : NaN;
  const checklistPct = Number.isFinite(pctRaw) ? Math.max(0, Math.min(100, Math.round(pctRaw))) : null;
  // Klaim gate risk model diadu dengan RR yang DIHITUNG KODE dari level final — lihat
  // _enforceAatasRrGate. `structured.risk_reward` sudah terisi di titik ini: seluruh
  // sanity-check level berjalan sebelum _normalizeAatasFields dipanggil (lihat komentar
  // "Dijalankan SETELAH seluruh sanity-check level" di pemanggilnya).
  const gateRiskManagement = _enforceAatasRrGate(gate(structured.gate_risk_management), structured.risk_reward);
  const conflict = typeof structured.conflict === 'string' ? structured.conflict.toLowerCase().trim() : null;
  const technical = obj(structured.technical);
  const structureOpposing = _isStructureOpposingBias(technical);
  return {
    regime_check: obj(structured.regime_check),
    gate_validitas_driver: gate(structured.gate_validitas_driver),
    gate_risk_management: gateRiskManagement,
    fundamental_bias: obj(structured.fundamental_bias),
    technical,
    final_validation: obj(structured.final_validation),
    checklist_pct: checklistPct,
    verdict: _deriveAatasVerdict({
      checklistPct, conflict, hasTechnical: !!technical, structureOpposing,
      gateRiskPass: gateRiskManagement ? gateRiskManagement.pass : null,
    }),
    // Diekspos terpisah (bukan cuma dibaca dari technical.struktur_vs_bias di caller)
    // supaya _aatasRejectReason dapat sinyal yang SAMA PERSIS dipakai verdict — satu
    // sumber kebenaran, tidak ada risiko caller menghitung ulang dengan logika beda.
    _structureOpposing: structureOpposing,
    reasoning_note: str(structured.reasoning_note),
  };
}

// AATAS Step 0 cabang XAU/USD: "Rate Path Fed implied" sebagai konteks tambahan
// (non-blocking, sesuai plan). Datanya SUDAH ada di cache `rate_path` (api/rate-path.js)
// tapi selama ini hanya dipakai Ringkasan (market-digest.js) — tidak pernah sampai ke
// prompt analisa per-pair. Formatter pure, pola sama _formatOptionsSentimentBlock.
// Return '' kalau data tidak ada (fail-open, jangan bikin blok kosong di prompt).
function _formatRatePathBlock(ratePathData) {
  const rp = ratePathData && ratePathData.USD;
  if (!rp || rp.cumulative_3m_bps == null) return '';
  const arah = bps => bps < 0 ? `${Math.abs(bps)}bps PEMANGKASAN sudah diharga`
    : bps > 0 ? `${bps}bps KENAIKAN sudah diharga` : 'tidak ada perubahan diharga';
  const parts = [`3 bulan: ${arah(rp.cumulative_3m_bps)}`];
  if (rp.cumulative_6m_bps != null) parts.push(`6 bulan: ${arah(rp.cumulative_6m_bps)}`);
  return `RATE PATH FED (implied dari pasar suku bunga — konteks tambahan untuk emas, BUKAN penentu arah sendiri; ekspektasi pemangkasan biasanya menekan real yield dan mendukung emas, kenaikan sebaliknya):
${parts.join(' | ')}`;
}

// ── PLAN AC Tahap 1 (2026-09-06, POLICY_EPOCHS v44): data rilis ekonomi domestik ke Call 1 ──
// BUG DITEMUKAN & DIFIX (audit kualitatif Session 350 lanjutan): `fundamental:<CUR>`
// (CPI/GDP/tenaga kerja/PMI/keputusan bank sentral, actual vs forecast vs previous,
// 8 currency) SUDAH ADA di Redis dan dipakai kartu Fundamental publik + digest, tapi
// TIDAK PERNAH dibaca handler Analisa — Call 1 AATAS (penentu arah, makro-only)
// selama ini cuma menerima excerpt Ringkasan, label cb_bias, COT, retail, risk
// regime, DXY/WTI, real yield bulanan, dan kalender 7 hari KE DEPAN. Padahal
// checklist Step 0(b)/Step 2 menyuruh AI membaca "data inflasi/GDP/tenaga kerja
// mentah" dan "tren data akumulatif" — dua instruksi yang menunjuk data yang tidak
// ada di prompt. Akibat nyata: 9/9 kandidat AUD/NZD (08-31 s/d 09-04) driver-nya
// PMI China / Iran-AS / German orders / NFP AS / COT — nol data domestik, padahal
// AUD GDP beat, NZD rate hike, NZD unemployment naik, NZD retail miss semuanya
// tersimpan. Ini akar mekanistik flip-flop AUD/NZD: tanpa jangkar domestik, arah
// dibangun dari berita global yang berganti tiap slot.
//
// Desain: pure formatter (dites unit), HANYA jalur isAutoCall (jalur manual publik
// tidak berubah — isolasi Opsi A), dikirim ke Call 1 DAN fact sheet Kritikus (Gate A)
// supaya keduanya menilai bahan yang sama. Pemilihan indikator pakai REGEX KATEGORI,
// bukan nama key persis — key di Redis bervariasi casing/kata sisipan (bug
// fragmentasi HICP S315), dan per kategori diambil SATU entri bertanggal terbaru
// supaya key duplikat tidak jadi dua baris CPI. Cap 8 baris per currency & ambang
// umur 45 hari BUKAN angka baru: 45 hari sudah dipakai _formatFundamentalBlock untuk
// real yield, ~8 indikator utama = yang ditampilkan kartu Fundamental publik.
// Biaya: ~205 token/panggilan Call 1 (+4,4%), ≈ $0,09/bulan pada tarif v4-pro peak.
const FUND_RELEASE_CATEGORIES = [
  { id: 'rate',     max: 1, re: /cash rate|interest rate|rate decision|policy rate|refinanc|fed funds|\bocr\b|\b(?:rba|rbnz|ecb|boe|boj|snb|boc|fed)\s+rate\b/i,
    exclude: /unemployment|participation|inflation|exchange|jobless|mortgage|probabilit/i },
  { id: 'cpi_core', max: 1, re: /(?:core|trimmed|median|underlying)[^|]*(?:cpi|inflation|pce)|(?:cpi|inflation|pce)[^|]*(?:core|trimmed|median|underlying)/i,
    exclude: /expectation/i },
  { id: 'cpi',      max: 1, re: /\bcpi\b|\bhicp\b|inflation rate|\bpce\b/i,
    exclude: /core|trimmed|median|underlying|expectation|prelim|advance/i, prefer: /yoy|y\/y|annual/i },
  { id: 'gdp',      max: 2, re: /\bgdp\b/i, exclude: /deflator|price index/i, prefer: /qoq|q\/q/i },
  { id: 'jobs',     max: 2, re: /unemployment rate|employment change|\bnfp\b|non-?farm|payroll|jobless|claimant|jobs report/i,
    exclude: /weekly|\badp\b|manufacturing payroll|government payroll|private payroll/i },
  { id: 'pmi',      max: 1, re: /\bpmi\b|\bism\b/i, exclude: /employment index|new orders index|prices|construction/i, prefer: /manufactur|composite/i },
  { id: 'retail',   max: 1, re: /retail sales/i },
  { id: 'wage',     max: 1, re: /wage|earnings|labou?r cost/i },
];
const FUND_RELEASE_MAX_LINES = 8;
const FUND_RELEASE_OLD_DAYS = 45;

// Flat array hasil HGETALL ([k, v, k, v, ...]) -> objek {key: parsed}. Nilai yang
// bukan JSON dibungkus {actual: raw} — pola sama endpoint fundamental (cari
// "try { data[raw[i]] = JSON.parse"). Input bukan array -> objek kosong (fail-open).
function _hgetallToObj(raw) {
  const out = {};
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const k = String(raw[i]);
    const v = raw[i + 1];
    if (v && typeof v === 'object') { out[k] = v; continue; }
    try { out[k] = JSON.parse(v); } catch (e) { out[k] = { actual: v }; }
  }
  return out;
}

function _fundReleaseDateMs(ind) {
  const d = ind && typeof ind.date === 'string' ? ind.date.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const ms = Date.parse(d + 'T00:00:00Z');
  return Number.isFinite(ms) ? ms : null;
}

// Baris-baris indikator inti SATU currency. `indicators` = objek {namaKey: {actual,
// forecast, previous, date, source}} (hasil _hgetallToObj). Return [] kalau kosong.
// `cbLive` (opsional) = hasil `mergeCbRate` untuk currency ini ({short, rate,
// last_meeting, last_decision, last_bps, rate_source}) dari cache `cb_rates_live_v2`
// + `cb_decisions` — SUMBER YANG SAMA dengan baris "{Bank} Rate" di kartu Fundamental
// publik (endpoint fundamental_get meng-overlay ini di atas seed). Tanpa overlay, baris
// rate di hash sering tinggal SEED tanpa tanggal yang bisa basi (insiden ECB Rate,
// lihat header _cb_rates.js) — persis jenis angka yang tidak boleh disodorkan ke
// penentu arah sebagai fakta. Aturan pilih: live (bukan fallback) > baris rate
// BERTANGGAL di hash (mis. "Cash Rate" dari headline) > fallback statis (dilabeli) >
// seed tanpa tanggal.
function _formatFundIndicatorLines(indicators, nowMs, cbLive) {
  if (!indicators || typeof indicators !== 'object') return [];
  const clean = value => {
    if (value == null) return null;
    const text = String(value).trim();
    return !text || /^(?:-|—|null|undefined|[+-]?(?:nan|infinity)\s*%?)$/i.test(text) ? null : text;
  };
  const entries = Object.entries(indicators)
    .filter(([key, value]) => key && value && typeof value === 'object' && clean(value.actual) !== null);
  const used = new Set();
  const lines = [];
  // Overlay suku bunga bank sentral (lihat komentar fungsi).
  const rateCat = FUND_RELEASE_CATEGORIES[0];
  const hashRateDated = entries.some(([k, v]) => rateCat.re.test(k) && !rateCat.exclude.test(k) && _fundReleaseDateMs(v) != null);
  const liveOk = cbLive && Number.isFinite(Number(cbLive.rate)) && cbLive.short;
  if (liveOk && (cbLive.rate_source !== 'fallback' || !hashRateDated)) {
    const isFallback = cbLive.rate_source === 'fallback';
    const ms = _fundReleaseDateMs({ date: cbLive.last_meeting });
    const ageD = ms != null ? Math.max(0, Math.floor((nowMs - ms) / 86400000)) : null;
    // Klaim keputusan (hike/cut/hold + bp) HANYA ditulis kalau angka rate-nya sendiri
    // terverifikasi live. Pada fallback, `rate` = konstanta statis sedangkan
    // `last_decision` datang dari parse headline (`cb_decisions`) — dua sumber yang
    // bisa saling bertentangan (dicek live 2026-09-06: "3.75% | cut -25bp 1 hari lalu",
    // rate tidak ikut turun). Menyodorkan pasangan kontradiktif itu ke AI lebih buruk
    // daripada cuma menulis angkanya dengan label "belum terverifikasi".
    const dec = (!isFallback && cbLive.last_decision)
      ? ` | keputusan terakhir ${cbLive.last_decision}${Number.isFinite(Number(cbLive.last_bps)) && Number(cbLive.last_bps) !== 0 ? ` ${Number(cbLive.last_bps) > 0 ? '+' : ''}${cbLive.last_bps}bp` : ''}`
      : '';
    const when = isFallback
      ? 'nilai cadangan statis, belum terverifikasi live — cek bias CB resmi di blok fundamental'
      : (ms != null ? `rapat ${cbLive.last_meeting}, ${ageD} hari lalu` : 'tanggal rapat tidak diketahui');
    lines.push(`- ${cbLive.short} Rate: ${cbLive.rate}%${dec} (${when})`);
    for (const [k] of entries) if (rateCat.re.test(k) && !rateCat.exclude.test(k)) used.add(k);
  }
  if (!entries.length && !lines.length) return [];
  for (const cat of FUND_RELEASE_CATEGORIES) {
    const matches = entries
      .filter(([k]) => !used.has(k) && cat.re.test(k) && !(cat.exclude && cat.exclude.test(k)))
      .map(([k, v]) => ({ k, v, ms: _fundReleaseDateMs(v), pref: cat.prefer && cat.prefer.test(k) ? 1 : 0 }))
      // Tanggal terbaru dulu; tanpa tanggal (seed) paling belakang; tanggal sama ->
      // varian yang lebih informatif (YoY di atas MoM, manufaktur/komposit di atas
      // jasa) supaya pilihannya tidak bergantung urutan key di Redis.
      .sort((a, b) => ((b.ms ?? -Infinity) - (a.ms ?? -Infinity)) || (b.pref - a.pref));
    for (const m of matches.slice(0, cat.max)) {
      if (lines.length >= FUND_RELEASE_MAX_LINES) break;
      used.add(m.k);
      const f = clean(m.v.forecast), p = clean(m.v.previous);
      const parts = [`${m.k}: ${clean(m.v.actual)}`];
      if (f) parts.push(`forecast ${f}`);
      if (p) parts.push(`previous ${p}`);
      let when;
      if (m.ms == null) {
        when = m.v.source === 'seed' ? 'seed, tanggal rilis tidak diketahui' : 'tanggal rilis tidak diketahui';
      } else {
        const ageD = Math.max(0, Math.floor((nowMs - m.ms) / 86400000));
        when = `${m.v.date}, ${ageD} hari lalu${ageD > FUND_RELEASE_OLD_DAYS ? ' — LAMA' : ''}`;
      }
      lines.push(`- ${parts.join(' | ')} (${when})`);
    }
    if (lines.length >= FUND_RELEASE_MAX_LINES) break;
  }
  return lines;
}

// Blok lengkap untuk prompt: `legs` = currency kaki pair yang ada di FUND_CURRENCIES
// (XAU/USD -> ['USD']), `rawHashes` = array hasil HGETALL sejajar `legs`. Return ''
// kalau tidak ada satu pun baris (fail-open: prompt tetap jalan tanpa blok, pola sama
// semua blok lain di handler).
// `cbLiveByCur` (opsional) = {CUR: hasil mergeCbRate} — lihat _formatFundIndicatorLines.
function _formatFundReleaseBlock(legs, rawHashes, nowMs, cbLiveByCur) {
  const L = [];
  (Array.isArray(legs) ? legs : []).forEach((cur, i) => {
    const lines = _formatFundIndicatorLines(_hgetallToObj(rawHashes && rawHashes[i]), nowMs, cbLiveByCur && cbLiveByCur[cur]);
    if (!lines.length) return;
    L.push(`${cur}:`);
    L.push(...lines);
  });
  if (!L.length) return '';
  return [
    '[DATA RILIS EKONOMI — per kaki pair, actual vs forecast vs previous; TANGGAL = kapan dirilis]',
    ...L,
    'Cara pakai: actual vs forecast = kejutan (beat/miss), actual vs previous = arah tren; deretan beat/miss berturut boleh dipakai sebagai TREN DATA AKUMULATIF. Data berlabel LAMA (>45 hari) hanya level struktural, JANGAN dipakai untuk klaim momentum jangka pendek. Ini bahan utama Step 0(b) dan Step 2 — driver yang tidak menyentuh data negara pair ini sendiri bukan driver fundamental pair ini.',
  ].join('\n');
}

// Apakah satu entri setup termasuk POPULASI AATAS (arsitektur macro-first)?
// Urutan sumber: `policy_v` (fakta yang direkam) -> `policy_v_est` (kalau caller sudah
// mendekorasi) -> rekonstruksi dari `ts`. Entri yang tidak bisa ditentukan versinya
// (ts korup) dianggap BUKAN populasi AATAS — jangan menebak keanggotaan populasi.
function _isAatasEpochSetup(s) {
  if (!s) return false;
  const v = s.policy_v != null ? s.policy_v
    : (s.policy_v_est != null ? s.policy_v_est : policyVersionForTs(s.ts));
  return typeof v === 'number' && v >= AATAS_EPOCH;
}

// ── AATAS v2: penegakan kode atas laporan AI (semua pure, dites unit) ─────────

// [CEK ARAH DRIVER] (2026-08-31, Session 341) — penjaga inversi arah untuk jalur AATAS.
// Ditemukan dari setup live AUD/NZD: `arah: "bearish"` (= NZD harus MENGUNGGULI AUD) tapi
// driver-nya menulis "risk-off yang menekan NZD lebih dalam daripada AUD" — argumen untuk
// pair NAIK dipakai membenarkan setup JUAL. Seluruh pemetaan bukti tertukar sisi: faktor
// yang benar-benar bearish (real yield NZD > AUD, COT NZD crowded short) justru diparkir
// di field `konflik`.
//
// Kenapa penjaga BARU dan bukan memperluas yang lama: `_detectAlignmentReasonContradiction`
// (Session 301) hanya mencari SATU mata uang yang disebut menguat DAN melemah sekaligus,
// dan hanya dipasang di `makro_alignment_reason` — field jalur MANUAL, yang di jalur AATAS
// justru di-null-kan by design. Kasus ini beda bentuk: teksnya konsisten dengan dirinya
// sendiri (NZD melemah, titik), yang tidak konsisten adalah teks vs `arah`. Instruksi
// base/quote paling lengkap di codebase (contohnya bahkan menyebut AUD/NZD persis) menempel
// di spesifikasi field `makro_alignment` — jadi waktu AATAS memindahkan penentuan arah ke
// Call 1, penjaga inversi arah (prompt MAUPUN kode) ketinggalan di jalur lama.
//
// Kosakata arah sengaja LEBIH LUAS dari penjaga lama (menekan/menopang/terkuat/...): kasus
// nyata ini tidak memakai kata "menguat/melemah" sama sekali, jadi daftar lama tidak akan
// menangkapnya. Semua pakai batas kata, jadi "menekan" tidak ikut menangkap "menekankan".
//
// KONSERVATIF DENGAN SENGAJA: gagal HANYA kalau ada pernyataan yang melawan `arah` DAN
// NOL pernyataan yang mendukungnya. Alasannya, pemasangan kata-arah ke currency terdekat
// bisa salah tembak kalau subjek kalimatnya ditulis sebagai nama negara ("data tenaga kerja
// Australia melemah" -> kata "melemah" bisa nempel ke NZD yang cuma lewat di klausa
// sebelumnya). Aturan "nol pendukung" membuat salah-tembak semacam itu tidak pernah cukup
// untuk membatalkan setup sendirian — harga yang dibayar: sebagian inversi bercampur lolos
// (false negative). Trade-off itu dipilih karena ini gate KERAS di sistem yang sedang
// mengumpulkan sampel; counter `auto_guard_stats:gate1_arah_mismatch` yang mengukur apakah
// ambangnya perlu diperketat nanti.
// Ditulis sebagai literal RegExp (bukan string) dan dipakai lewat `.source` — pola sama
// ALIGNMENT_* di atas. Dalam bentuk string, '' terlanjur jadi karakter BACKSPACE saat
// JS mem-parse sumbernya, bukan word boundary; literal menutup kelas bug itu sepenuhnya.
// Pembanding versi AATAS: lebih luas dari ALIGNMENT_REF_PREFIX_RE (yang cuma tahu
// "terhadap"/"vs"). Ditemukan dari trigger live pertama (2026-08-31): driver berbunyi
// "AUD relatif lebih kuat dari NZD" — kata "lebih kuat" nempel ke NZD (jarak 6) alih-alih
// AUD (jarak 9), padahal NZD di situ TARGET PERBANDINGAN, bukan subjek yang bergerak.
// Akibatnya gate salah menuduh inversi pada driver yang justru koheren. Jendela lookbehind
// dilebarkan ke 30 karakter karena "dibandingkan dengan " sendiri sudah 20 karakter.
// Daftarnya TIDAK digabung ke penjaga lama: perilaku jalur manual sengaja dibiarkan utuh.
const AATAS_REF_PREFIX_RE = /\b(?:terhadap|vs|versus|melawan|dari|daripada|dibanding|dibandingkan|ketimbang)\s*(?:dengan\s*)?$/i;
const AATAS_REF_WINDOW = 30;
const AATAS_DIR_STRENGTHEN_RE = /\b(?:menguat(?:kan|nya)?|penguatan|menopang|terkuat|outperform)\b|\blebih kuat\b|\bpaling kuat\b/gi;
const AATAS_DIR_WEAKEN_RE     = /\b(?:melemah(?:kan|nya)?|pelemahan|menekan|tertekan|terpuruk|underperform)\b|\blebih lemah\b|\bpaling lemah\b/gi;
function _detectAatasDirectionMismatch({ label, arah, texts }) {
  const dir = String(arah || '').toLowerCase().replace(/[^a-z]/g, '');
  if (dir !== 'bullish' && dir !== 'bearish') return false;
  const legs = String(label || '').toUpperCase().split('/').map(x => x.trim()).filter(Boolean);
  if (legs.length !== 2 || legs[0] === legs[1]) return false;
  const [base, quote] = legs;

  let support = 0, oppose = 0;
  for (const t of (Array.isArray(texts) ? texts : [])) {
    for (const p of _scanCcyDirectionPairs(t, AATAS_DIR_STRENGTHEN_RE.source, AATAS_DIR_WEAKEN_RE.source, AATAS_REF_PREFIX_RE, AATAS_REF_WINDOW)) {
      // Mata uang di luar kedua kaki pair (misal USD di teks AUD/NZD) TIDAK bersuara —
      // itu justru inti kesalahan yang mau ditangkap: driver sumbu USD dipakai untuk
      // cross non-USD, di mana kedua kaki berbagi faktor yang sama.
      let implied = null;
      if (p.ccy === base) implied = (p.dir === 'strengthen') ? 'bullish' : 'bearish';
      else if (p.ccy === quote) implied = (p.dir === 'strengthen') ? 'bearish' : 'bullish';
      if (!implied) continue;
      if (implied === dir) support++; else oppose++;
    }
  }
  return oppose > 0 && support === 0;
}

// GATE Step 1+2 versi v2. `pass` FINAL = laporan AI **DAN** tiga pemeriksaan kode.
// Alasan gate keras (bukan pengurangan skor) sudah didebat & diputuskan: kasus nyata
// AUD/NZD 2026-08-24 punya score_pct 55 — pengurangan poin tetap menyisakan verdict
// "PERTIMBANGKAN" dan setup tetap lahir; hanya gate keras yang menutup polanya.
//
// `override_reason` != null berarti KODE yang menggagalkan (AI-nya sendiri lapor lolos
// atau diam) — dibedakan dari kegagalan yang AI akui sendiri, supaya counter
// observability `auto_guard_stats:gate1_code_override` mengukur ketatnya ATURAN INI,
// bukan kejujuran modelnya.
//
// Toleransi penjumlahan dua sisi kasus fundamental. Model menulis angka bulat; ±5
// menampung pembulatan wajar tanpa menerima jawaban yang jelas-jelas bukan pasangan
// komplementer (mis. 70 & 70 = 140 -> ditolak, itu justru pola yang mau ditutup).
const AATAS_CASE_SUM_TOLERANCE = 5;

// BUG DITEMUKAN & DIFIX (2026-09-04, ditunjukkan user): `fundamental_bias.score_pct`
// selama ini angka yang TIDAK MENGUKUR APA PUN. Bukti dari 16 setup populasi AATAS:
// AUD/NZD dapat 55/72/72/68 saat bullish DAN 70/68/62/62 saat bearish (rata-rata 66,8
// vs 65,5 — tidak bisa dibedakan); EUR/USD dapat angka yang SAMA PERSIS (62) untuk
// bullish maupun bearish. Sebarannya cuma 55-75, tidak pernah sekali pun di bawah 55 —
// artinya dalam 16 setup sistem ini TIDAK PERNAH mengatakan "fundamental di sini lemah".
//
// Akar masalahnya ada di prompt, bukan di model: spesifikasi JSON Call 1 cuma menulis
// `"score_pct":0-100` tanpa SATU KALIMAT PUN tentang angka itu mengukur apa, dan
// `_evaluateAatasGate1` tidak pernah membacanya. Tak terdefinisi + tak dipakai = model
// mengisinya sebagai keyakinan atas arah yang SUDAH dia pilih (dan struktur Step 2
// mengunci arah lebih dulu, "itu FINAL"), jadi angkanya secara desain tidak pernah bisa
// rendah. Logika user: kalau kasus bullish 70%, kasus bearish HARUS 30% — mustahil
// dua-duanya 70%.
//
// Fix: model sekarang diminta DUA angka yang WAJIB berjumlah 100 (`case_bullish_pct` +
// `case_bearish_pct`). `score_pct` tidak dihapus (dashboard & jalur short-circuit Gate 1
// masih memakainya, dan entri historis masih membawanya) tapi TIDAK LAGI diambil dari
// model — diturunkan kode dari sisi yang menang. `margin_pct` = selisihnya, ukuran
// keyakinan yang sesungguhnya: 52 vs 48 sekarang bisa dibedakan dari 80 vs 20, sesuatu
// yang mustahil dilakukan angka lama.
//
// SENGAJA TIDAK ADA GATE ATAS `margin_pct` (belum): apakah model benar-benar terkalibrasi
// -- apakah setup margin 60 memang menang lebih sering daripada margin 10 -- BELUM
// TERUKUR, dan memasang ambang atas angka yang belum tervalidasi persis kesalahan yang
// sudah berulang di proyek ini. Angka ini informasional dulu; ambang menyusul kalau
// datanya sudah bicara (rujuk aturan n>=30 untuk gerbang keputusan mesin).
//
// FAIL-OPEN: kalau pasangan angkanya tidak ada / bukan angka / jumlahnya di luar
// toleransi, fb dikembalikan APA ADANYA (score_pct lama dipertahankan, margin_pct null).
// Model lama atau jawaban cacat tidak boleh menggagalkan setup lewat jalur ini —
// penilaian ketidakpatuhan itu urusan Gate 1, bukan normalisasi.
function _normalizeFundamentalCase(fb) {
  if (!fb || typeof fb !== 'object' || Array.isArray(fb)) return fb;
  const num = v => (typeof v === 'number' || (typeof v === 'string' && String(v).trim() !== '')) ? Number(v) : NaN;
  const bull = num(fb.case_bullish_pct);
  const bear = num(fb.case_bearish_pct);
  if (!Number.isFinite(bull) || !Number.isFinite(bear)) return fb;
  if (bull < 0 || bear < 0) return fb;
  const sum = bull + bear;
  if (Math.abs(sum - 100) > AATAS_CASE_SUM_TOLERANCE || sum <= 0) return fb;
  // Renormalisasi ke tepat 100 supaya dua angka tersimpan konsisten dengan definisinya —
  // pembulatan sisi bullish, sisi bearish jadi komplemennya (tidak mungkin meleset 1).
  const b = Math.max(0, Math.min(100, Math.round(bull / sum * 100)));
  const r = 100 - b;
  return {
    ...fb,
    case_bullish_pct: b,
    case_bearish_pct: r,
    score_pct: Math.max(b, r),
    margin_pct: Math.abs(b - r),
  };
}

// Fail-CLOSED kalau `fundamental_bias` tidak ada sama sekali — beda sengaja dari
// fail-open v1: di v2 seluruh tugas Call 1 adalah menghasilkan objek ini, jadi
// ketiadaannya berarti panggilan itu gagal, bukan "model tidak menilai".
// Narrow guard for an explicit inverted short-squeeze mechanism, including conflict text.
// Negated/contrasting statements are left to semantic review; this is not general NLP.
function _detectSqueezeInversion(label, texts) {
  const legs = String(label || '').toUpperCase().split('/');
  if (legs.length !== 2 || !legs.every(x=>/^[A-Z]{3}$/.test(x))) return false;
  const quote = legs[1], pair = legs.join('/');
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    for (const clause of text.split(/[;\n]/)) {
      if (/\b(tidak|bukan|namun|tetapi)\b/i.test(clause)) continue;
      const normalized = clause.toLowerCase();
      const q = quote.toLowerCase();
      const posShort = normalized.indexOf('short');
      const posSqueeze = normalized.indexOf('squeeze');
      const posQuote = normalized.lastIndexOf(q, posSqueeze);
      if (posShort < 0 || posQuote < 0 || Math.abs(posShort-posQuote)>45 || posSqueeze<Math.max(posShort,posQuote)) continue;
      const consequence = normalized.slice(posSqueeze);
      const directWeakening = new RegExp('\\b'+q+'\\s+(?:bisa\\s+|dapat\\s+)?melemah\\b').test(consequence);
      const directPairRise = consequence.includes('rebound ' + pair.toLowerCase()) || consequence.includes('mendorong pair naik');
      if (/memicu|mendorong|menyebabkan|jika terjadi/.test(consequence) && (directWeakening || directPairRise)) return true;
    }
  }
  return false;
}

function _evaluateAatasGate1({ fundamental_bias, aiPass, label, lockedBias, macroNote }) {
  if (aiPass === false) return { pass: false, override_reason: null };
  const fb = (fundamental_bias && typeof fundamental_bias === 'object' && !Array.isArray(fundamental_bias)) ? fundamental_bias : null;
  if (!fb) return { pass: false, override_reason: 'fundamental_bias_kosong' };
  if (fb.strong_vs_weak !== true) return { pass: false, override_reason: 'strong_vs_weak_bukan_true' };
  const konfirmasi = Array.isArray(fb.konfirmasi)
    ? fb.konfirmasi.filter(x => typeof x === 'string' && x.trim())
    : [];
  if (konfirmasi.length < 2) return { pass: false, override_reason: 'konfirmasi_kurang_dari_2' };
  const teks = [typeof fb.driver === 'string' ? fb.driver : '', ...konfirmasi].join(' ');
  if (AATAS_FORBIDDEN_INDICATOR_RE.test(teks)) return { pass: false, override_reason: 'indikator_teknikal_di_driver' };
  // [CEK ARAH DRIVER] — dipindai per-teks (bukan `teks` yang sudah digabung) supaya kata
  // arah di ujung satu kalimat tidak salah dipasangkan ke currency di awal kalimat lain.
  // `label` boleh tidak dikirim (pemanggil lama/test unit lain): detektornya no-op, jadi
  // ketiadaan label TIDAK PERNAH menggagalkan setup.
  const arah = (typeof fb.arah === 'string' && fb.arah.trim()) ? fb.arah : lockedBias;
  // [CEK ARAH SKOR] Tanpa ini, dua angka baru case_bullish_pct/case_bearish_pct bisa
  // kembali jadi hiasan: model boleh saja menulis "bullish 30 / bearish 70" lalu tetap
  // mendeklarasikan arah bullish, dan tidak ada yang menangkapnya. Kelas SAMA dengan
  // arah_driver_berlawanan, cuma sumbernya angka bukan teks — jadi tidak butuh heuristik
  // sama sekali, murni perbandingan. Hanya dijalankan kalau pasangan angkanya memang
  // sudah lolos normalisasi (margin_pct terisi) DAN arahnya bullish/bearish; netral atau
  // angka tak ada -> tidak dinilai (fail-open, pola sama seluruh gate lain di sini).
  // Kepatuhan skema dua-sisi ditegakkan DI SINI, bukan cuma diminta di prompt — prompt
  // sekarang menjanjikan "kode akan menolak jawaban yang jumlahnya bukan 100", dan janji
  // prompt yang tidak ditegakkan kode persis kelas masalah yang sedang diperbaiki (lihat
  // _normalizeFundamentalCase). Gate ini SENGAJA memeriksa angka MENTAH-nya sendiri, BUKAN
  // `margin_pct` (field turunan _normalizeFundamentalCase): menggantungkan gate pada efek
  // samping fungsi lain berarti pemanggil yang lupa menormalisasi akan ditolak seolah
  // modelnya tidak patuh. Konsisten dengan gate skema lain di fungsi ini (strong_vs_weak,
  // konfirmasi<2) yang juga fail-closed. RISIKO yang disadari: kalau model rutin
  // mengabaikan field baru ini, laju entry bisa jatuh ke nol — dipantau lewat
  // auto_guard_stats:gate1_skor_dua_sisi (preseden Gate E hari pertama nol entry).
  const numPct = v => (typeof v === 'number' || (typeof v === 'string' && String(v).trim() !== '')) ? Number(v) : NaN;
  const bullPct = numPct(fb.case_bullish_pct), bearPct = numPct(fb.case_bearish_pct);
  if (!Number.isFinite(bullPct) || !Number.isFinite(bearPct)) {
    return { pass: false, override_reason: 'skor_dua_sisi_hilang' };
  }
  if (bullPct < 0 || bearPct < 0 || Math.abs(bullPct + bearPct - 100) > AATAS_CASE_SUM_TOLERANCE) {
    return { pass: false, override_reason: 'skor_dua_sisi_tidak_100' };
  }
  // Tanpa ini dua angka baru bisa kembali jadi hiasan: model boleh menulis "bullish 30 /
  // bearish 70" lalu tetap mendeklarasikan arah bullish dan tidak ada yang menangkapnya.
  // Kelas SAMA dengan arah_driver_berlawanan, cuma sumbernya angka bukan teks — jadi nol
  // heuristik, murni perbandingan. Arah netral tidak dinilai (tidak ada sisi yang "harus"
  // menang), dan seri (50/50) juga tidak — itu keraguan yang sah, bukan kontradiksi.
  const arahLower = String(arah).toLowerCase();
  if (arahLower === 'bullish' || arahLower === 'bearish') {
    if (bullPct !== bearPct
      && ((arahLower === 'bullish' && bearPct > bullPct) || (arahLower === 'bearish' && bullPct > bearPct))) {
      return { pass: false, override_reason: 'arah_vs_skor_berlawanan' };
    }
  }
  if (_detectAatasDirectionMismatch({
    label, arah,
    texts: [typeof fb.driver === 'string' ? fb.driver : '', ...konfirmasi],
  })) return { pass: false, override_reason: 'arah_driver_berlawanan' };
  if (_detectSqueezeInversion(label, [fb.driver, ...konfirmasi, fb.konflik, macroNote])) return { pass: false, override_reason: 'mekanisme_short_squeeze_terbalik' };
  if (typeof fb.driver !== 'string' || !fb.driver.trim()) return { pass: false, override_reason: 'driver_kosong' };
  const normalized = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (new Set(konfirmasi.map(normalized)).size < 2) return { pass: false, override_reason: 'konfirmasi_duplikat' };
  const locked = String(lockedBias || '').trim().toLowerCase();
  const reported = String(fb.arah || '').trim().toLowerCase();
  if (['bullish','bearish'].includes(locked) && reported && locked !== reported) return { pass: false, override_reason: 'arah_vs_bias_terkunci' };
  return { pass: true, override_reason: null };
}

// Pisahkan bagian JSON dan bagian prosa dari jawaban dua-bagian model (pure).
// Diekstrak dari jalur parse tunggal v1 supaya dipakai ulang oleh Call 1 & Call 2 —
// delimiter yang sama menjaga prosa keluar dari string JSON (akar QUAL-14 dulu).
function _splitJsonCommentary(rawText) {
  const DELIM = '===COMMENTARY===';
  const s = typeof rawText === 'string' ? rawText : '';
  const idx = s.indexOf(DELIM);
  const jsonPart = idx !== -1 ? s.slice(0, idx) : s;
  const prose = idx !== -1 ? s.slice(idx + DELIM.length).trim() : null;
  const jsonStart = jsonPart.indexOf('{');
  const jsonEnd = jsonPart.lastIndexOf('}');
  const cleaned = (jsonStart !== -1 && jsonEnd !== -1)
    ? jsonPart.slice(jsonStart, jsonEnd + 1)
    : jsonPart.replace(/```(?:json)?/gi, '').trim();
  return { jsonText: cleaned, commentary: prose || null };
}

// Keputusan "setup ini boleh lahir atau tidak" versi AATAS — pure & deterministik di
// KODE, bukan cuma imbauan di prompt (kriteria selesai plan AATAS: delta wajib ter-wire
// ke prompt DAN/ATAU logika gate kode). Return alasan (string) kalau setup harus
// dibatalkan, null kalau boleh lanjut. Fail-open: gate yang TIDAK dilaporkan model
// (null) tidak memblokir — pola sama seluruh guard lain di codebase ini.
// v2: `gate1Override` membedakan "KODE yang menggagalkan Step 1-2" dari "AI sendiri
// yang lapor gagal". Bedanya penting: satu mengukur ketatnya aturan baru, satunya
// mengukur kejujuran model — kalau dilebur jadi satu label, data itu hilang dan
// pertanyaan "apakah gate ini kelewat ketat?" tidak bisa dijawab dari log nanti.
function _aatasRejectReason({ gate_validitas_driver, gate_risk_management, verdict, goldBlocked, gate1Override, structureOpposing }) {
  if (goldBlocked) return 'gold_regime_split_corr_anomali';
  if (gate1Override) return `gate_validitas_driver_kode:${gate1Override}`;
  if (gate_validitas_driver && gate_validitas_driver.pass === false) return 'gate_validitas_driver';
  if (gate_risk_management && gate_risk_management.pass === false) return 'gate_risk_management';
  // (2026-09-02) technical.struktur_vs_bias === 'berlawanan' — sebelumnya cuma imbauan
  // teks Step 4, sekarang gate keras (ditegakkan kode, pola sama gate_risk_management).
  if (structureOpposing) return 'gate_struktur_melawan_bias';
  if (verdict === 'NO TRADE') return 'verdict_no_trade';
  return null;
}

// Satu panggilan DeepSeek untuk jalur Analisa (manual 1x, AATAS v2 auto 2x). Diekstrak
// dari blok fetch inline v1 supaya tiga pemanggil memakai jalur circuit-breaker/budget/
// timeout yang SAMA — dulu tiap blok menyalin logikanya sendiri dan gampang divergen.
// Config default = config PERSIS jalur manual produksi (max_tokens 1500, timeout 25s,
// pool publik) — jangan diubah tanpa sadar, itu mengubah fitur publik.
async function _callDeepSeekAnalyze(messages, {
  maxTokens = 1500, timeoutMs = 25000, cbKey = 'ai:deepseek', budgetKey = 'deepseek',
  modelName = 'deepseek-v4-flash', tag = 'ohlcv_analyze',
} = {}) {
  const DEEPSEEK_KEY = getDeepSeekApiKey();
  if (!DEEPSEEK_KEY) return { rawText: null, model: null, error: 'no_key', elapsedMs: null, truncated: false };
  if (!await cb.canCall(cbKey)) {
    console.log(`${tag}: DeepSeek circuit OPEN (${cbKey})`);
    return { rawText: null, model: null, error: 'circuit_open', elapsedMs: null, truncated: false };
  }
  const t0 = Date.now();
  try {
    if (!await allowAiCall(budgetKey)) throw new Error('AI daily budget exceeded');
    const r = await fetch(getDeepSeekUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${DEEPSEEK_KEY}` },
      body: JSON.stringify({ model: modelName, messages, max_tokens: maxTokens, temperature: 0, thinking: { type: 'disabled' } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) {
      const errJ = await r.json().catch(() => ({}));
      throw new Error(r.status === 402 ? 'HTTP402_insufficient_balance' : (errJ?.error?.message || `HTTP ${r.status}`));
    }
    const j = await r.json();
    const rawText = j.choices?.[0]?.message?.content?.trim() || null;
    if (!rawText) throw new Error('Empty response');
    // Deteksi output kepotong (2026-08-18, audit kinerja): urutan output = JSON dulu,
    // lalu prosa — kalau kena batas max_tokens yang hilang justru EKOR prosa, jadi JSON
    // tetap valid dan tidak ada tanda apa pun bahwa narasinya terputus. Warn-only.
    const truncated = j.choices?.[0]?.finish_reason === 'length';
    if (truncated) {
      console.warn(`${tag}: output KEPOTONG di batas max_tokens (finish_reason=length) — prosa kemungkinan terputus`);
    }
    await cb.onSuccess(cbKey);
    return { rawText, model: modelName, error: null, elapsedMs: Date.now() - t0, truncated };
  } catch (e) {
    console.warn(`${tag}: DeepSeek gagal:`, e.message);
    await cb.onFailure(cbKey);
    return { rawText: null, model: null, error: e.message, elapsedMs: Date.now() - t0, truncated: false };
  }
}

// ── AATAS v2: pipeline dua panggilan untuk jalur `isAutoCall` ─────────────────
// Call 1 = makro/fundamental. Menerima NOL data teknikal — itulah fix strukturalnya:
// "RSI overbought" tidak bisa bocor ke `fundamental_bias.driver` walau modelnya ingin,
// karena angkanya memang tidak pernah sampai ke sana.
// Call 2 = struktur & lokasi entry, dengan bias Call 1 masuk sebagai FAKTA terkunci.
//
// Call 2 TIDAK dipanggil kalau Gate 1 gagal (short-circuit) — itu penghematannya:
// kandidat yang sudah pasti mati tidak pernah membayar panggilan kedua.
//
// LINGKUP yang SENGAJA TIDAK diambil (keputusan user 2026-08-25, saat plan AATAS v2
// ditinjau ulang sebelum eksekusi): pemilihan level oleh kode, Gate 6 & checklist_pct
// dihitung kode, Step 8 mekanis, dan penghapusan AI Kritikus. Semuanya TIDAK menutup
// dua pelanggaran yang jadi latar plan ini (dua-duanya di lapisan fundamental), dan
// masing-masing memperkenalkan konstanta/heuristik baru yang belum tervalidasi. Call 2
// karena itu tetap memilih level dari menu deterministik seperti v1, dan seluruh
// jaring pengaman hilir (snap ke [KANDIDAT SL/TP], sanity-check arah & RR, Gate A/B/D)
// dipakai APA ADANYA — jalur ini menghasilkan objek `parsed` dengan bentuk yang sama
// persis seperti jawaban satu-panggilan v1, lalu menyerahkannya ke logika hilir yang
// sudah ada. Jangan menduplikasi logika itu di sini.
//
// Return:
//   { parsed, commentary, model, gate1, prompts, error }
//   parsed = objek gabungan Call 1 + Call 2 (null kalau Call 1 gagal total — perilaku
//            sama seperti kegagalan AI tunggal di v1: tidak ada setup untuk siklus itu)
//   gate1  = { pass, override_reason } hasil penegakan kode atas Step 1-2
// Model dipisah per-panggilan (2026-08-31, POLICY_EPOCHS v37) — sebelumnya kedua call
// memakai `deepseek-v4-flash` yang sama.
//
// Alasannya bukan "pro selalu lebih baik", tapi beban penilaian dua call ini memang tidak
// setara. Call 1 adalah SATU-SATUNYA titik di seluruh sistem yang memutuskan long/short,
// dan sejak v36 ia bekerja dengan konteks yang lebih ramping (makro murni, tanpa prosa
// teknikal) — makin sedikit datanya, makin berat bobot penalarannya. Call 2 tinggal
// memilih level dari menu deterministik `_levels.js` dengan arah yang sudah terkunci.
//
// Uji banding pada data live identik (XAU/USD, 2026-08-31, konteks makro yang sama):
// keputusan trade-nya IDENTIK (bias/entry/SL/TP/RR/confidence), yang berbeda justru
// `makro_alignment` — field yang menggerbang keputusan. flash melabeli "konflik" padahal
// paragrafnya sendiri sudah menyelesaikan konflik itu ("harga emas justru turun saat
// eskalasi terjadi, driver utamanya real yield, bukan geopolitik") — label melawan
// penalarannya sendiri. pro melabeli "searah" dengan penyelesaian berbasis bukti (VIX
// 14.43 contango + HY OAS turun = risk-on, jadi demand safe-haven tidak terkonfirmasi),
// dan spontan menandai jebakan price-derived ("currency strength ... tidak boleh
// dijadikan bukti fundamental") yang justru akar bug Session 302.
//
// Timeout SENGAJA tidak diubah (tetap 25s default `_callDeepSeekAnalyze`): satu variabel
// per perubahan, dan Call 1 pro pada prompt sebesar Ringkasan hanya makan ~15s sementara
// output di sini dibatasi 900 token. KALAU nanti muncul timeout di log `aatas_call1`,
// perbaikannya menaikkan timeout Call 1 — BUKAN mengembalikan model ke flash. Timeout =
// setup hilang diam-diam untuk siklus itu, dan itu mencemari sampel (terbaca "tidak ada
// sinyal" padahal sebenarnya gagal teknis). Anggaran waktu: 25s + 25s masih di bawah
// maxDuration 60s admin.js dan AbortSignal 55s daemon.
const AATAS_CALL1_MODEL = 'deepseek-v4-pro';   // penentu ARAH — penalaran murni, data paling sedikit
const AATAS_CALL2_MODEL = 'deepseek-v4-flash'; // pemilih LOKASI dari kandidat deterministik

async function _runAatasTwoCall({
  label, isXau, macroParts, technicalParts, goldCorrLive, levelInstrs, invalidationTail, aiCfg,
  call1ModelName, hasLevelCandidates = false,
}) {
  const prompts = { call1: null, call2: null };

  // ── Call 1: makro/fundamental ──────────────────────────────────────────────
  const call1Sys = 'Kamu analis makro/fundamental senior. Kamu HANYA menerima data makro — TIDAK ADA data chart, candle, atau indikator sama sekali, dan lokasi entry bukan urusanmu. WAJIB jawab dalam DUA bagian: (1) SATU objek JSON valid tanpa markdown fence berisi field {"evidence_claims":[...],"regime_check":{...},"gate_validitas_driver":{"pass":true,"note":"..."},"fundamental_bias":{...},"bias":"..."}; (2) setelah JSON, baris berisi PERSIS "===COMMENTARY===", lalu SATU paragraf prosa (bukan JSON, bebas tanda kutip). Bahasa Indonesia.' + '\n' + professionalPrompt('macro');
  const call1User = [
    `Analisa MAKRO/FUNDAMENTAL ${label}:`,
    '',
    macroParts.filter(Boolean).join('\n\n'),
    '',
    _buildAatasMacroChecklistBlock({ label, isXau, goldCorr: goldCorrLive }),
    '',
    'Isi field JSON berikut:',
    '- evidence_claims: maksimal empat klaim angka utama yang kamu gunakan, masing-masing {source_id,actual,previous,forecast} dari [FAKTA BERSUMBER], salin nilai persis tanpa mengubah unit. Jika tidak ada fakta bersumber relevan, gunakan []. Jangan mengarang source_id.',
    '- regime_check: hasil Step 0 sebagai objek — {"regime":"risk_on|neutral|elevated|risk_off" atau null, "cb_bias":{"<LEG>":"hawkish|dovish|netral"} untuk kedua leg pair (null kalau tidak ada data), "cb_source_conflict":true/false (bias resmi bank sentral vs pembacaanmu atas data mentah berbeda), "event_wait":true/false, "event_note":"..." atau null, "gold":null untuk pair FX}. Khusus XAU/USD, "gold" WAJIB diisi {"real_yield":"bullish|bearish|netral","dxy":"bullish|bearish|netral","risk_regime":"bullish|bearish|netral"} — ketiganya dinilai dari sudut pandang EMAS (bullish = mendukung emas naik), MASING-MASING diisi sendiri-sendiri apa adanya dari data di atas (jangan mengarang angka yang tidak dikirim); kode yang menghitung berapa yang sepakat, kamu TIDAK perlu (dan JANGAN) menyimpulkan sendiri satu label ringkasan seperti "unanimous".',
    '- gate_validitas_driver: hasil GATE Step 1 — {"pass":true/false,"note":"satu kalimat, sebut driver + buktinya"}. false kalau driver tidak punya bukti nyata di data, tidak bisa diverifikasi, sudah tidak relevan pada horizon keputusan, atau cuma bisa dirumuskan dengan kata "akan/harusnya/kemungkinan/biasanya".',
    '- fundamental_bias: hasil Step 2 — {"case_bullish_pct":0-100,"case_bearish_pct":0-100,"arah":"bullish|bearish|netral","driver":"...","konfirmasi":["...","..."],"konflik":"..." atau null,"strong_vs_weak":true/false}. konfirmasi minimal 2 item dari kategori berbeda, masing-masing menyebut data konkret DAN mendukung arah yang sama dengan "arah" (lihat KONVENSI ARAH di atas) — bukti yang justru melawan arah masuk konflik, bukan konfirmasi. case_bullish_pct dan case_bearish_pct WAJIB berjumlah TEPAT 100 — dua-duanya angka bulat. Kode akan menolak jawaban yang jumlahnya bukan 100, dan menolak setup kalau sisi yang lebih besar berlawanan dengan \"arah\" yang kamu tulis.',
    '- bias: ARAH AKHIR hasil Step 0-2 — bullish/bearish/neutral/mixed, MURNI dari makro/fundamental. Pakai "neutral" kalau fundamental memang tidak punya arah, "mixed" kalau faktor-faktornya saling bertabrakan. DILARANG menyebut atau memakai RSI/MACD/SMA/EMA/pivot/struktur chart sebagai alasan di field manapun. HARUS PERSIS SAMA dengan fundamental_bias.arah — cek ulang KONVENSI ARAH sebelum memutuskan.',
    '',
    'Setelah objek JSON, di baris baru tulis PERSIS "===COMMENTARY===" lalu tulis SATU paragraf ringkas 2-3 kalimat, maksimal 110 kata, sebagai teks biasa: kenapa tiap step dinilai begitu, dengan angka konkret. WAJIB diisi — paragraf inilah satu-satunya jejak naratif makro untuk audit nanti.',
  ].join('\n');
  prompts.call1 = { system: call1Sys, user: call1User };

  const r1 = await _callDeepSeekAnalyze(
    [{ role: 'system', content: call1Sys }, { role: 'user', content: call1User }],
    { ...aiCfg, modelName: call1ModelName || aiCfg.modelName, maxTokens: 900, tag: 'aatas_call1' },
  );
  if (!r1.rawText) return { parsed: null, commentary: null, model: null, gate1: null, prompts, error: r1.error };

  let p1 = null, macroNote = null;
  try {
    const split = _splitJsonCommentary(r1.rawText);
    p1 = JSON.parse(split.jsonText);
    macroNote = split.commentary;
  } catch (e) {
    console.warn('AATAS: Call 1 JSON parse gagal:', e.message);
    return { parsed: null, commentary: null, model: r1.model, gate1: null, prompts, error: 'call1_parse_gagal' };
  }

  // Normalisasi dua-sisi dijalankan SEBELUM apa pun menyentuh fb (gate 1, base,
  // checklist short-circuit, prompt Call 2) supaya seluruh hilir melihat satu bentuk
  // yang sama — score_pct di bawah ini SUDAH angka turunan kode, bukan angka model.
  const fb = _normalizeFundamentalCase(
    (p1.fundamental_bias && typeof p1.fundamental_bias === 'object' && !Array.isArray(p1.fundamental_bias))
      ? p1.fundamental_bias : null
  );
  const aiGate1 = (p1.gate_validitas_driver && typeof p1.gate_validitas_driver === 'object')
    ? p1.gate_validitas_driver : null;
  // `lockedBias` dihitung SEBELUM gate (2026-08-31) karena [CEK ARAH DRIVER] memakainya
  // sebagai cadangan waktu `fundamental_bias.arah` tidak diisi model. Murni pemindahan
  // urutan — nilainya tidak berubah, tidak ada yang lain di antara sini dan pemakaian lama.
  const biasRaw = String(p1.bias || '').toLowerCase().replace(/[^a-z]/g, '');
  const lockedBias = ['bullish', 'bearish', 'neutral'].includes(biasRaw)
    ? biasRaw
    : (['mixed', 'conflicting', 'campuran', 'konflik'].includes(biasRaw) ? 'mixed' : 'neutral');

  const gate1 = _evaluateAatasGate1({
    fundamental_bias: fb,
    aiPass: (aiGate1 && (aiGate1.pass === true || aiGate1.pass === false)) ? aiGate1.pass : null,
    label, lockedBias, macroNote,
  });
  // Laporan gate yang tersimpan = hasil FINAL (kode), dengan jejak siapa yang
  // menggagalkan. Laporan asli AI tidak dibuang — ikut di note supaya perbedaan
  // "AI bilang lolos tapi kode menolak" bisa dibaca lagi dari log, bukan ditebak.
  const gate1Field = {
    pass: gate1.pass,
    note: gate1.override_reason
      ? `[OVERRIDE KODE] ${gate1.override_reason} — laporan AI: ${(aiGate1 && aiGate1.note) || 'tidak ada'}`
      : ((aiGate1 && aiGate1.note) || null),
  };

  // Bentuk jawaban gabungan — sengaja SAMA PERSIS dengan skema jawaban satu-panggilan
  // v1, supaya seluruh logika hilir (normalisasi, gate, penulisan setup_log) tidak
  // perlu tahu bahwa sumbernya sekarang dua panggilan.
  const base = {
    bias: lockedBias,
    regime_check: p1.regime_check ?? null,
    gate_validitas_driver: gate1Field,
    fundamental_bias: fb,
    entry_zone: null, entry_basis: null, sl: null, tp: null,
    trigger: null, invalidation_condition: null, invalidation_trigger: null,
    time_horizon_days: null,
    technical: null, gate_risk_management: null, final_validation: AATAS_STEP8_UNAVAILABLE,
    conflict: 'none', conflict_note: null,
    checklist_pct: null, verdict: null,
    reasoning_note: macroNote,
    evidence_claims: Array.isArray(p1.evidence_claims) ? p1.evidence_claims.slice(0, 12) : [],
  };

  // Short-circuit: Gate 1 gagal -> Call 2 TIDAK dipanggil sama sekali. Verdict dipaksa
  // NO TRADE di sini (bukan menunggu penilaian AI yang tidak akan pernah datang), dan
  // seluruh field makro tetap terisi supaya alasan penolakannya tersimpan utuh.
  if (!gate1.pass) {
    base.verdict = 'NO TRADE';
    base.checklist_pct = fb && Number.isFinite(Number(fb.score_pct))
      ? Math.min(45, Math.max(0, Math.round(Number(fb.score_pct))))
      : null;
    return { parsed: base, commentary: macroNote, commentaryTruncated: r1.truncated, model: r1.model, gate1, prompts, error: null };
  }

  // ── Call 2: struktur & lokasi entry ────────────────────────────────────────
  const call2Sys = 'Kamu analis struktur pasar. Arah trade SUDAH DIKUNCI oleh analisa makro terpisah dan TIDAK BOLEH kamu ubah — tugasmu menentukan DI MANA dan KAPAN masuk, plus menilai apakah struktur mengizinkan masuk sama sekali. Kamu sengaja TIDAK menerima pembacaan momentum RSI/MACD, dan DILARANG memakainya sebagai alasan; SMA/pivot boleh dipakai hanya sebagai level harga struktural, tidak pernah sebagai sinyal arah. WAJIB jawab dalam DUA bagian: (1) SATU objek JSON valid tanpa markdown fence berisi HANYA field {"entry_zone":"...","entry_basis":"...","sl":"...","tp":"...","selected_sl_id":"...","selected_tp_id":"...","trigger":"...","invalidation_condition":"...","invalidation_trigger":{"type":"...","level":0,"timeframe":"...","direction":"..."},"time_horizon_days":0,"technical":{...},"gate_risk_management":{"pass":true,"note":"..."},"conflict":"...","conflict_note":"...","checklist_pct":0} — invalidation_trigger boleh null kalau tidak bisa distrukturkan; JANGAN sertakan field final_validation atau verdict, itu dihitung server (kamu tidak diberi data COT/retail, dan verdict diturunkan dari checklist_pct-mu); (2) setelah JSON, baris berisi PERSIS "===COMMENTARY===", lalu SATU paragraf prosa (bukan JSON, bebas tanda kutip). Bahasa Indonesia.' + '\n' + professionalPrompt('technical');
  const call2User = [
    `Tentukan lokasi & waktu entry ${label}:`,
    '',
    '[HASIL ANALISA MAKRO — FAKTA TERKUNCI, TIDAK BOLEH DIUBAH ATAU DIBALIK]',
    `Arah (bias): ${lockedBias.toUpperCase()}`,
    fb && fb.driver ? `Driver utama: ${fb.driver}` : null,
    fb && Number.isFinite(Number(fb.score_pct)) ? `Skor fundamental (Step 2): ${Math.round(Number(fb.score_pct))}%` : null,
    'GATE Step 1 (validitas driver) dan Step 2 (fundamental bias): SUDAH LOLOS, diverifikasi kode.',
    macroNote ? `Ringkasan penilaian makro: ${macroNote}` : null,
    '',
    technicalParts.filter(Boolean).join('\n\n'),
    '',
    _buildAatasTechnicalChecklistBlock({ isXau, lockedBias }),
    '',
    'Isi field JSON berikut:',
    ...(Array.isArray(levelInstrs) ? levelInstrs : []),
    hasLevelCandidates ? '- selected_sl_id dan selected_tp_id: jika [KANDIDAT SL/TP] menyediakan pool SL+TP lengkap untuk ARAH TERKUNCI, WAJIB isi ID kandidat yang persis dipilih (bullish_sl_N/bullish_tp_N atau bearish_sl_N/bearish_tp_N). Jika pool arah terkunci tidak tersedia/lengkap, ikuti fallback struktur pada instruksi sl/tp, set kedua ID null, dan JANGAN mengambil kandidat arah lawan atau mengarang ID.' : null,
    '- trigger: operasional memakai rejection H1 tertutup setelah kalender dan fill open H1 berikutnya, sesi London/New York dengan DST, RR efektif minimal 1:2; momentum body 0,5–1 ATR6H, choppy rejection tanpa batas minimum body. Kondisi pasar dan pemilihan strategi ditegakkan kode; jangan mengarang konfirmasi close H4 atau pola lain.',
    '- invalidation_condition: kondisi spesifik yang membatalkan skenario ini sepenuhnya (beda dari sl — ini soal struktur/tesis).',
    '- invalidation_trigger: versi TERSTRUKTUR dari invalidation_condition supaya KODE bisa mendeteksinya otomatis — {"type":"ma_break"|"price_level"|"swing_break","level":<satu angka>,"timeframe":"1h"|"4h"|"1d","direction":"above"|"below"}. "level" WAJIB satu angka konkret yang ADA di data di atas, "direction" = arah CLOSE candle yang membatalkan skenario. Kalau tidak bisa diringkas jadi satu level tunggal, set null — JANGAN mengarang angka.' + (invalidationTail || ''),
    '- time_horizon_days: estimasi jumlah hari realistis skenario ini main out (angka, misal 3, 5, 10) berdasarkan jarak entry-tp dibanding rata-rata gerak harian (ATR/sigma) di data.',
    '- technical: hasil Step 4-5 — {"score_pct":0-100,"bos":"ada|lemah|tidak ada","area":"level/zona yang dipakai + angkanya","fib_zone":"angka level fib yang dipakai","fib_reason":"kenapa dangkal (~0,382) / dalam (~0,618) / tengah (~0,5), dikaitkan ke kekuatan BOS","liquidity_context":"..." atau null,"ranging":true/false,"struktur_vs_bias":"selaras|netral|campur|berlawanan"}. liquidity_context bobotnya LEBIH RENDAH dari BOS/S-R. technical.score_pct = skor STRUKTUR & LOKASI SAJA (Step 4-5 + timing Step 7): kualitas BOS, kejelasan area, posisi entry di zona pullback yang benar, jarak dari impuls — dinilai TERPISAH dari fundamental dan bukan turunan checklist_pct. Dua penilaian independen boleh kebetulan menghasilkan angka sama; yang wajib berbeda adalah alasan dan bukti yang dinilai. Struktur "campur"/"netral", BOS lemah, atau ranging WAJIB membuat skor teknikal rendah (di bawah 60), sedangkan struktur "selaras" dengan BOS kuat layak di atas 70. struktur_vs_bias: lihat definisi & syarat di STEP 4 di atas — kode akan menegakkan ulang ("berlawanan" WAJIB membuat level null; kamu tidak bisa memaksakan setup sambil menulis label ini).',
    '- gate_risk_management: hasil GATE Step 6 — {"pass":true/false,"note":"sebut RR aktual dan dasar struktural SL"}. false kalau RR di bawah 1:2 atau SL tidak berpijak struktur. Risiko per entry selalu flat 2%, jangan pernah mengusulkan mengecilkan size.',
    '- JANGAN isi final_validation atau verdict — dua-duanya dihitung server, bukan kamu (lihat instruksi Step 8 di atas).',
    '- conflict: "waktu" kalau ada event high-impact relevan yang jatuh sebelum skenario selesai (termasuk event <6 jam yang bikin entry ditunda) — ini yang paling sering terjadi dan WAJIB dilaporkan jujur. "arah" HANYA kalau kamu tetap mengeluarkan setup padahal struktur berlawanan dengan bias terkunci (seharusnya tidak pernah terjadi — kalau terjadi, laporkan apa adanya, jangan disamarkan jadi "none"). "none" kalau tidak ada keduanya.',
    '- conflict_note: SATU kalimat pendek alasan konkret (sebut data/event spesifik) kalau conflict bukan "none"; null kalau "none".',
    '- checklist_pct: skor akhir gabungan seluruh step dalam persen (angka bulat 0-100), tertimbang: GATE (Step 1 & 6) bobot dua kali lipat, Step 2 & 4-5 bobot tinggi (Step 8 tidak dinilai di sini, lihat instruksi Step 8 di atas). Step 1 & 2 sudah lolos dengan skor fundamental yang disebut di atas — pakai angka itu apa adanya, jangan menilai ulang makro. Server yang menentukan label verdict dari angka ini, bukan kamu.',
    '',
    'Setelah objek JSON, di baris baru tulis PERSIS "===COMMENTARY===" lalu tulis SATU paragraf ringkas 2-3 kalimat, maksimal 110 kata dan angka konkret yang memang tersedia, sebagai teks biasa tentang struktur, lokasi entry, dan risiko utamanya; bila data tidak cukup, jelaskan kekurangannya tanpa mengarang angka.',
  ].filter(x => x !== null).join('\n');
  prompts.call2 = { system: call2Sys, user: call2User };

  const r2 = await _callDeepSeekAnalyze(
    [{ role: 'system', content: call2Sys }, { role: 'user', content: call2User }],
    { ...aiCfg, maxTokens: 900, tag: 'aatas_call2' },
  );
  if (!r2.rawText) {
    // Call 2 gagal = tidak ada yang pernah memeriksa struktur/lokasi. Menyimpan setup
    // tanpa itu lebih buruk daripada tidak ada setup — verdict dipaksa NO TRADE, tapi
    // seluruh hasil Call 1 tetap dikembalikan supaya siklusnya tidak hilang tanpa jejak.
    base.verdict = 'NO TRADE';
    base.gate_risk_management = { pass: null, note: 'Call 2 (struktur & lokasi) gagal — tidak ada penilaian teknikal untuk siklus ini' };
    return { parsed: base, commentary: macroNote, commentaryTruncated: r1.truncated, model: r1.model, gate1, prompts, error: r2.error };
  }

  let p2 = null, techNote = null;
  try {
    const split2 = _splitJsonCommentary(r2.rawText);
    p2 = JSON.parse(split2.jsonText);
    techNote = split2.commentary;
  } catch (e) {
    console.warn('AATAS: Call 2 JSON parse gagal:', e.message);
    base.verdict = 'NO TRADE';
    base.gate_risk_management = { pass: null, note: 'Jawaban Call 2 tidak bisa diparse — tidak ada penilaian teknikal untuk siklus ini' };
    return { parsed: base, commentary: macroNote, commentaryTruncated: r1.truncated || r2.truncated, model: r1.model, gate1, prompts, error: 'call2_parse_gagal' };
  }

  // Gabung: field Call 2 menimpa placeholder, KECUALI yang milik Call 1 (bias, gate 1,
  // fundamental_bias, regime_check) — urutannya sengaja begini supaya Call 2 tidak bisa
  // membalik arah lewat field yang tidak diminta darinya. `final_validation` juga
  // dipaksa (2026-09-02): Call 2 tidak pernah menerima data COT/retail (hanya masuk
  // aatasMacroParts/Call 1), jadi kalau Call 2 tetap menulis field ini (kebiasaan model,
  // walau sudah tidak diminta) itu pasti karangan tanpa data — dibuang, diganti nilai
  // jujur yang sama untuk semua setup AATAS.
  const parsed = {
    ...base, ...p2,
    bias: base.bias,
    regime_check: base.regime_check,
    gate_validitas_driver: base.gate_validitas_driver,
    fundamental_bias: base.fundamental_bias,
    evidence_claims: base.evidence_claims,
    final_validation: AATAS_STEP8_UNAVAILABLE,
    reasoning_note: [macroNote, techNote].filter(Boolean).join(' ') || null,
  };
  // Sejak v37 kedua call bisa memakai model BERBEDA (Call 1 pro, Call 2 flash), jadi satu
  // nama model tidak lagi jujur menggambarkan siapa yang memutuskan apa. Dilaporkan
  // gabungan "call1+call2" supaya atribusi sampel nanti tidak menebak — jalur yang berhenti
  // di Call 1 (Gate 1 gagal / parse gagal) tetap melaporkan satu nama, memang cuma itu yang jalan.
  const modelLabel = r2.model && r2.model !== r1.model ? `${r1.model}+${r2.model}` : r1.model;
  return { parsed, commentary: parsed.reasoning_note, commentaryTruncated: r1.truncated || r2.truncated, model: modelLabel, gate1, prompts, error: null };
}

// Ringkasan satu-dua baris hasil checklist AATAS untuk fact sheet AI Kritikus (Gate A).
// Sengaja padat: Kritikus sudah menerima blok fundamental/COT/CME/kalender lengkap di
// bawahnya — yang belum dia punya cuma HASIL PENILAIAN step-nya sendiri.
function _formatAatasCriticLine(structured) {
  if (!structured) return null;
  const parts = [];
  if (structured.checklist_pct != null || structured.verdict) {
    parts.push(`Checklist AATAS: ${structured.checklist_pct != null ? structured.checklist_pct + '%' : '—'}${structured.verdict ? ` (${structured.verdict})` : ''}`);
  }
  const rc = structured.regime_check;
  if (rc) {
    const rcBits = [];
    if (rc.regime) rcBits.push(`regime ${rc.regime}`);
    if (rc.cb_source_conflict === true) rcBits.push('CB bias dua sumber BERBEDA');
    if (rc.event_wait === true) rcBits.push(`menunggu event${rc.event_note ? ` (${rc.event_note})` : ''}`);
    if (rc.gold) {
      const fbArah = (structured.fundamental_bias && typeof structured.fundamental_bias.arah === 'string' && structured.fundamental_bias.arah)
        || (typeof structured.bias === 'string' ? structured.bias : null);
      const alignedCount = _countGoldRegimeAligned(rc.gold, fbArah);
      if (Number.isInteger(alignedCount) && alignedCount < 3) rcBits.push(`gold: real yield/DXY/regime cuma ${alignedCount}/3 sepakat`);
    }
    if (rcBits.length) parts.push(`Regime check: ${rcBits.join('; ')}`);
  }
  const fb = structured.fundamental_bias;
  if (fb && (fb.arah || fb.driver)) {
    parts.push(`Fundamental bias: ${fb.arah || '—'}${fb.driver ? ` — ${fb.driver}` : ''}${fb.konflik ? ` [konflik: ${fb.konflik}]` : ''}`);
  }
  const tc = structured.technical;
  if (tc && (tc.bos || tc.area)) {
    parts.push(`Teknikal: BOS ${tc.bos || '—'}${tc.area ? `, area ${tc.area}` : ''}${tc.fib_zone ? `, fib ${tc.fib_zone}` : ''}`);
  }
  const fv = structured.final_validation;
  if (fv && (fv.cot || fv.retail)) parts.push(`Validasi akhir: COT ${fv.cot || '—'}, retail ${fv.retail || '—'}`);
  if (structured.reasoning_note) parts.push(`Catatan analis: ${structured.reasoning_note}`);
  return parts.length ? parts.join('\n') : null;
}

function _formatOptionsSentimentBlock(rr, prioritized, lockedDirection) {
  if (!rr) return '';
  const val = rr.rr_value;
  const abs = Math.abs(val);
  const arah = abs < 0.2
    ? 'netral (tidak condong ke arah manapun)'
    : val < 0
      ? 'condong pesimis (put lebih diminati — pasar options bayar mahal untuk proteksi turun)'
      : 'condong optimis (call lebih diminati — pasar options bayar mahal untuk upside)';
  const lines = [`Sentimen pasar options: ${arah} (skor ${val > 0 ? '+' : ''}${val.toFixed(2)})`];

  if (rr.skew_change_pct != null && abs >= 0.1) {
    const arahSama = Math.sign(val) === Math.sign(rr.skew_change_pct);
    lines.push(arahSama
      ? `Sentimen ini SEDANG MENGUAT dibanding kemarin (${rr.skew_change_pct > 0 ? '+' : ''}${rr.skew_change_pct.toFixed(1)}%) — makin yakin ke arah itu.`
      : `Sentimen ini SEDANG MEREDA dibanding kemarin (${rr.skew_change_pct > 0 ? '+' : ''}${rr.skew_change_pct.toFixed(1)}%) — mulai ragu / berbalik arah, jangan anggap sentimen di atas masih penuh.`);
  }

  if (rr.vol_change_pct != null) {
    lines.push(rr.vol_change_pct > 0
      ? `Pasar memperkirakan pergerakan harga LEBIH BESAR dari biasanya (ekspektasi volatilitas naik ${rr.vol_change_pct.toFixed(1)}% dari kemarin).`
      : `Pasar memperkirakan pergerakan harga LEBIH TENANG dari biasanya (ekspektasi volatilitas turun ${Math.abs(rr.vol_change_pct).toFixed(1)}% dari kemarin).`);
  }

  if (rr.convexity_change_pct != null) {
    lines.push(rr.convexity_change_pct > 0
      ? `Ada tanda pasar mulai WASPADA kemungkinan kejutan mendadak ke arah manapun (naik ${rr.convexity_change_pct.toFixed(1)}% dari kemarin) — kalau ada rilis data/event besar dalam waktu dekat, sebut ini sebagai alasannya.`
      : `Tidak ada tanda pasar sedang mengantisipasi kejutan mendadak saat ini (indikator ini turun ${Math.abs(rr.convexity_change_pct).toFixed(1)}% dari kemarin).`);
  }

  // (2026-08-08, diskusi user — reordering prioritas COT vs CME) Framing baru ("CME
  // DIPRIORITASKAN di atas COT untuk arah") HANYA dipakai kalau `prioritized` true
  // (isAutoCall — eksperimen developer-only). Jalur manual publik ("Analisa AI" +
  // tombol "UJI KELEMAHAN") TETAP pakai framing lama ("cross-check tambahan, jangan
  // mengubah bias") — justifikasi reordering ini (klaim "0% win rate") sudah terbukti
  // salah hitung, jadi dikarantina ke eksperimen dulu sampai tervalidasi data
  // (macro_snapshot, lihat daun_merah_progress.md), tidak langsung memengaruhi apa
  // yang dibaca publik hari ini (prinsip isolasi Plan U/U-7).
  if (lockedDirection) {
    return `SENTIMEN PASAR OPTIONS (dari CME, real-time — konteks RISIKO untuk arah yang sudah dikunci, bukan izin meninjau ulang bias. Kalau data ini bertentangan dengan bias, nilai apakah struktur tidak layak lalu null-kan level; DILARANG membalik arah, membuat syarat fill tambahan, atau memilih level di luar menu kontrak):\n${lines.join('\n')}`;
  }
  return prioritized
    ? `SENTIMEN PASAR OPTIONS (dari CME, real-time — DIPRIORITASKAN di atas data COT mingguan untuk konfirmasi ARAH karena lebih up-to-date; kalau searah dengan bias teknikal, jadikan penguat keyakinan; kalau BERLAWANAN dengan bias teknikal, pertimbangkan serius sebagai alasan menurunkan keyakinan atau meninjau ulang arah — tetap keputusanmu berdasarkan kekuatan bukti lain, bukan otomatis dibatalkan):\n${lines.join('\n')}`
    : `SENTIMEN PASAR OPTIONS (dari CME, sumber terpisah dari data teknikal chart — pakai sebagai cross-check tambahan, BUKAN sinyal utama; kalau bertentangan dengan bias teknikal, sebut sebagai catatan risiko di paragraf integrasi, jangan mengubah bias):\n${lines.join('\n')}`;
}

// Track record historis disuapkan ke prompt Analisa (Plan I item 2, session 180) —
// AI menimbang rapornya sendiri sebelum percaya diri, bukan self-assessment
// "keyakinan" tanpa dasar. HANYA tp/sl (hasil final) yang dihitung — ambiguous
// (TP&SL sama-sama tersentuh, urutan tak diketahui), expired/stale/invalid/pending/
// open TIDAK dihitung sebagai menang/kalah (lihat _evaluateSetups). Sampel < 5 =
// noise, jangan disuap ke AI (return ''). Pure function — dites di ta_struct.test.js.
// PLAN U-3 lanjutan (2026-07-20): param `combined` opsional — true kalau `log` sudah
// digabung dari >1 sumber (manual + auto), cuma mengubah label supaya jejaknya jelas
// kalau prompt/log diperiksa nanti, tidak mengubah cara hitung. PLAN AF-4 menambah
// `descriptiveOnly` untuk jalur auto: statistik campuran tetap terlihat, tetapi tidak
// boleh berubah menjadi perintah adaptasi otomatis. Pemanggil Analisa manual dan auto
// sama-sama memilih descriptiveOnly=true; default dipertahankan untuk kompatibilitas helper.
function _formatTrackRecordBlock(log, symbol, combined, descriptiveOnly = false) {
  if (!Array.isArray(log) || !symbol) return '';
  const decided = log.filter(s => s && s.symbol === symbol && (s.status === 'tp' || s.status === 'sl'));
  const tp = decided.filter(s => s.status === 'tp').length;
  const sl = decided.filter(s => s.status === 'sl').length;
  const total = tp + sl;
  if (total < 5) return '';
  const winRate = Math.round(tp / total * 100);
  const advice = !descriptiveOnly && winRate < 50
    ? ' Win-rate di bawah 50% — WAJIB lebih konservatif: naikkan syarat konfirmasi di trigger atau turunkan keyakinan di kesimpulan, jangan abaikan fakta ini.'
    : '';
  const label = combined ? '[TRACK RECORD setup AI pair ini — gabungan seluruh sumber]' : '[TRACK RECORD setup AI pair ini]';
  const caveat = descriptiveOnly
    ? ` Catatan: ini hit-rate mentah ${combined ? 'gabungan manual+auto, ' : ''}lintas versi kebijakan dan segala arah; bukan net expectancy, bukan ukuran hasil setelah position management, dan bukan probabilitas setup baru. Angka ini hanya deskriptif — DILARANG otomatis memperketat atau melonggarkan trigger, skor, maupun gate hanya karena win rate ini.`
    : '';
  return `${label}\n${total} setup selesai (segala arah): ${tp} TP / ${sl} SL (win rate ${winRate}%).${advice}${caveat}`;
}

// Konversi event kalender (date "YYYY-MM-DD" kalender WIB + time_wib "HH:MM WIB",
// lihat api/calendar.js) jadi epoch ms — dipakai AI Kritikus (Plan I item 3) untuk
// filter "event <24 jam". "Tentative" (jam belum pasti) → null, jangan dihitung
// jaraknya (bisa salah jauh). Pure function — dites di ta_struct.test.js.
function _calEventMsWib(dateStr, timeWib) {
  if (!dateStr || !timeWib || timeWib === 'Tentative') return null;
  const m = /^(\d{2}):(\d{2})/.exec(timeWib);
  if (!m) return null;
  const t = new Date(`${dateStr}T${m[1]}:${m[2]}:00+07:00`).getTime();
  return isNaN(t) ? null : t;
}

// S-2 (Plan S, 2026-07-19): blok event kalender high-impact 7 hari ke depan untuk
// prompt ohlcv_analyze — AI diminta isi invalidation_condition/time_horizon_days
// tapi selama ini buta jadwal rilis, bisa kasih horizon yang melewati NFP/FOMC
// tanpa tahu. Filter currency by legs (split label "EUR/USD" -> ['EUR','USD']) —
// pola SAMA dengan blok "[KALENDER <24 JAM untuk pair ini]" di ohlcvCriticHandler
// (~baris 3376). XAU otomatis ke-filter ke leg USD saja karena calendar events
// tidak pernah punya currency "XAU" — tidak perlu isXau khusus. Pure function,
// dites di ta_struct.test.js.
function _aatasEventWait(events, label, nowMs) {
  const legs = String(label || '').toUpperCase().split('/');
  const upcoming = (Array.isArray(events) ? events : []).filter(e => e && e.impact === 'High' && legs.includes(e.currency))
    .map(e => ({event:e.event,currency:e.currency,at:_calEventMsWib(e.date,e.time_wib)}))
    .filter(e => Number.isFinite(e.at) && e.at >= nowMs && e.at - nowMs < 6 * 3600000);
  return { until: upcoming.length ? Math.max(...upcoming.map(e=>e.at)) : null, events: upcoming };
}

function _buildAnalyzeCalBlock(calThis, calNext, legs, nowMs) {
  if (!Array.isArray(legs) || legs.length === 0) return '';
  const events = [...(calThis?.events || []), ...(calNext?.events || [])];
  if (events.length === 0) return '';

  const cutoffMs = nowMs + 7 * 24 * 3600 * 1000;
  const seen = new Set();
  const upcoming = events
    .filter(e => e && legs.includes(e.currency) && e.impact === 'High')
    .map(e => ({ ...e, _ms: _calEventMsWib(e.date, e.time_wib) }))
    .filter(e => e._ms != null && e._ms > nowMs && e._ms <= cutoffMs)
    .filter(e => { const k = `${e.date}|${e.time_wib}|${e.currency}|${e.event}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a._ms - b._ms)
    .slice(0, 10);

  if (upcoming.length === 0) return '';

  const lines = upcoming.map(e => {
    const fp = (e.forecast || e.previous) ? ` [F: ${e.forecast || '—'} | P: ${e.previous || '—'}]` : '';
    return `- ${e.date} | ${e.time_wib} WIB | ${e.currency} | ${e.event}${fp} [dalam ${((e._ms-nowMs)/3600000).toFixed(1)} jam]`;
  });
  // Umur cache: calendar_v1/calendar_next_v1 (TTL 6 jam) cuma dijaga fresh oleh
  // polling tab Kalender manual — beda dari blok lain (fundamental/makro) yang semua
  // sudah punya age-guard eksplisit. Fail-open kalau fetched_at tidak ada (fixture
  // lama/format belum punya field ini) — TIDAK menambah baris, pola sama makroAgeH.
  const ages = [calThis?.fetched_at, calNext?.fetched_at]
    .map(ts => { const ms = ts ? nowMs - new Date(ts).getTime() : NaN; return (!isNaN(ms) && ms >= 0) ? ms / 3600000 : null; })
    .filter(h => h != null);
  const ageH = ages.length > 0 ? Math.round(Math.max(...ages) * 10) / 10 : null;
  const staleNote = (ageH != null && ageH > 4)
    ? `\n(Cache kalender ${ageH} jam lalu — SUDAH AGAK BASI, mungkin ada event/rilis baru yang belum masuk daftar ini.)`
    : '';
  return `[EVENT HIGH-IMPACT 7 HARI KE DEPAN]\n${lines.join('\n')}${staleNote}\nKalau event di atas jatuh dalam rentang time_horizon_days yang kamu tulis, WAJIB disebut di invalidation_condition atau trigger.`;
}

async function _loadManualAnalysisContext(data, nowMs = Date.now()) {
  const primary = data._entry_optimization_inputs || {};
  const legs = String(data.label || '').toUpperCase().split('/').map(c => c.trim()).filter(c => FUND_CURRENCIES.includes(c));
  const [input, raw] = await Promise.all([
    mapYahooSymbolToDeriv(data.symbol) ? manualAnalysis.loadInputs(primary, {
      symbol:data.symbol, now:nowMs, read:key=>redisCmd('GET',key),
      write:(key,value,ttl)=>redisCmd('SET',key,value,'EX',String(ttl)), fetchCandles:fetchDerivCandles,
    }) : Promise.resolve(primary),
    Promise.all(legs.map(c => redisCmd('HGETALL', `fundamental:${c}`).catch(() => null))),
  ]);
  return {
    symbol:data.symbol,
    input,
    evidence: manualAnalysis.technicalEvidence(input, nowMs, marketHours.isFxMarketOpen()),
    releaseBlock: _formatFundReleaseBlock(legs, raw, nowMs),
  };
}

async function analysisFollowUpHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const { mode, symbol } = req.query;
  const cronSecret = process.env.CRON_SECRET;
  const cron = !!cronSecret && safeEqual(req.headers['x-cron-secret'] || '', cronSecret);
  const appKey = process.env.APP_KEY;
  const client = !appKey || safeEqual(req.headers['x-app-key'] || '', appKey);
  const scheduled = mode === 'list' || mode === 'scheduled';
  if (scheduled ? !cron : !client) return res.status(403).json({ error: 'Akses Follow Up belum tersedia.' });
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    return res.status(503).json({ error: 'Penyimpanan Follow Up belum tersedia.' });
  }

  const store = analysisFollowUp.createStore(redisCmd);
  const marketClosed = !marketHours.isFxMarketOpen();
  try {
    if (mode === 'list' && req.method === 'GET') {
      const symbols = marketClosed || !analysisFollowUp.currentSlot() ? [] : await store.list();
      return res.status(200).json({ symbols });
    }
    const label = analysisFollowUp.PAIR_LABELS.get(symbol);
    if (!label) return res.status(400).json({ error: 'Pair Follow Up tidak didukung.' });
    const reply = state => res.status(200).json(analysisFollowUp.publicState(state, marketClosed));
    if (!mode && req.method === 'GET') return reply(await store.read(symbol));
    if (!mode && req.method === 'POST' && typeof req.body?.enabled === 'boolean') {
      return reply(await store.setEnabled(symbol, req.body.enabled));
    }
    if (req.method !== 'POST' || !['initial', 'scheduled'].includes(mode)) {
      return res.status(400).json({ error: 'Permintaan Follow Up tidak valid.' });
    }
    const slot = scheduled ? analysisFollowUp.currentSlot() : '';
    if (marketClosed || slot === null) return reply(await store.read(symbol));
    const run = require('node:crypto').randomUUID();
    if (!await store.claim(symbol, run, slot, String(req.body?.activation || ''))) return reply(await store.read(symbol));

    let payload;
    const capture = {
      setHeader() {},
      status() { return this; },
      json(data) { payload = data; },
    };
    const stillEnabled = async () => (await store.read(symbol))?.run === run;
    let outcome;
    try {
      await ohlcvAnalyzeHandler({ method: 'POST', query: {}, body: { symbol, label }, headers: {} }, capture, {
        followUp: true, stillEnabled,
      });
      outcome = payload?.structured && !payload.ai_status && !payload.ai_skipped
        ? { status: 'done', result: JSON.stringify(payload) }
        : { status: 'error', message: payload?.error || 'Analisa belum tersedia. Cek ulang pada jadwal berikutnya.' };
    } catch (error) {
      console.warn('Follow Up generation failed:', symbol, error.message);
      outcome = { status: 'error', message: 'Analisa gagal. Cek ulang pada jadwal berikutnya.' };
    }
    return reply(await store.finish(symbol, run, outcome) || await store.read(symbol));
  } catch (error) {
    console.warn('Follow Up storage failed:', error.message);
    return res.status(503).json({ error: 'Follow Up belum dapat dimuat. Coba lagi.' });
  }
}

async function ohlcvAnalyzeHandler(req, res, { followUp = false, stillEnabled } = {}) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const symbol = req.query.symbol || req.body?.symbol;
  const label  = req.query.label  || req.body?.label;
  if (!symbol) return res.status(400).json({ error: 'symbol required' });

  // Read-only functional verification, also available while markets are closed.
  // Uses exactly the same assembler as manual generation; no model or setup writes.
  if (req.query.mode === 'context') {
    try {
      const contextData = await loadOhlcvData(symbol, label || symbol);
      const context = await _loadManualAnalysisContext(contextData);
      return res.status(200).json({ analysis_policy_v: MANUAL_ANALYSIS_POLICY_VERSION,
        symbol, evidence: context.evidence, release_block: context.releaseBlock, market_closed: !marketHours.isFxMarketOpen() });
    } catch (e) {
      return res.status(503).json({ error:'Konteks analisa belum tersedia.', analysis_policy_v: MANUAL_ANALYSIS_POLICY_VERSION });
    }
  }

  // Read-only path: return whatever the last successful analysis for this symbol
  // was (manual click, or — for XAU/USD only — an auto-entry Plan U auto=1 run)
  // without spending an AI call. Frontend fallback: dipanggil hanya kalau
  // localStorage klien untuk XAU/USD masih kosong (device/browser baru) — REVISI
  // 2026-08-10, digest cron 3x/hari yang dulu memicu ANALISA XAU/USD sudah
  // dihapus (lihat runDigestCycle di vps/daemon.js & market-digest.yml), Analisa
  // XAU/USD sekarang murni tombol "Analisa Pair Ini" seperti pair lain.
  if (req.query.mode === 'cached') {
    try {
      const raw = await redisCmd('GET', `ohlcv_analysis:${symbol}`);
      if (!raw) return res.status(200).json({ commentary: null, structured: null, cached: false });
      // market_closed disertakan (bukan cuma di jalur generate) supaya auto-load XAU/USD
      // (frontend: _autoLoadXauAnalysis) juga bisa menampilkan banner "pasar tutup" saat
      // Sabtu/Minggu menyajikan analisa terakhir Jumat, bukan diam-diam tanpa keterangan.
      return res.status(200).json({ ...JSON.parse(raw), cached: true, market_closed: !marketHours.isFxMarketOpen() });
    } catch(e) {
      return res.status(200).json({ commentary: null, structured: null, cached: false });
    }
  }

  // PLAN T-1 (2026-07-19, rapat mitigasi weekend): pasar FX tutup Jumat 21:00 UTC
  // s/d Minggu ~22:00 UTC — generate baru selama itu cuma menganalisa candle
  // penutupan Jumat yang beku, nol nilai tambah tapi tetap makan AI call tiap
  // slot cron/klik manual. Gate ini cover cron GH Actions + daemon VPS + klik
  // manual sekaligus (semua lewat fungsi ini): nol AI call selama pasar tutup.
  if (!marketHours.isFxMarketOpen()) {
    try {
      const raw = await redisCmd('GET', `ohlcv_analysis:${symbol}`);
      if (raw) {
        return res.status(200).json({ ...JSON.parse(raw), cached: true, market_closed: true, ai_skipped: true });
      }
    } catch(e) { console.warn('ohlcv_analyze: market_closed cache read gagal:', e.message); }
    return res.status(200).json({
      commentary: null, structured: null, cached: false, market_closed: true, ai_skipped: true,
      error: 'Pasar forex sedang tutup (Sabtu/Minggu) — belum ada analisa tersimpan untuk pair ini.',
    });
  }

  // Q-6 (Plan Q, 2026-07-18) — REVISI 2026-08-10: market-digest.yml (GH Actions)
  // & vps/daemon.js DULU sama-sama memicu ANALISA XAU/USD tiap slot digest
  // (3x/hari); trigger itu sudah dihapus, Analisa XAU/USD kini murni tombol
  // manual seperti pair lain. Dedup 30 menit di bawah ini TETAP relevan untuk
  // cron sumber lain yang masih memanggil endpoint ini dengan header cron
  // (mis. auto-entry Plan U, flag auto=1, lihat isAutoCall) — tanpa guard ini,
  // slot auto-entry yang jatuh berdekatan bisa memanggil AI 2x untuk data yang
  // identik. Endpoint ini TIDAK PERNAH punya guard "jangan generate ulang kalau
  // baru saja generate" di luar jalur cron (beda dari market-digest.js yang
  // setidaknya punya single-flight 55 detik).
  const isCronCall = _isCronCallReq(req);
  // PLAN U-2: flag auto=1 menandai source:'auto' di setup_log (dipakai U-3 daemon
  // scheduler auto-entry). HANYA berlaku kalau request terautentikasi sebagai cron
  // call (CRON_SECRET valid) — publik TIDAK BISA spoof source:'auto' dan merusak
  // integritas statistik gate-live (n>=100 setup auto, kriteria fase tes plan U).
  const isAutoCall = isCronCall && (req.query.auto === '1' || req.body?.auto === 1 || req.body?.auto === true);
  // ID cohort hanya diterima dari request auto yang terautentikasi. Nilai ini murni
  // observasi Academy dan tidak dibaca oleh prompt, gate, atau evaluator entry.
  const academySlotId = isAutoCall
    ? String(req.query.academy_slot_id || req.body?.academy_slot_id || '').trim().replace(/[^a-zA-Z0-9:_+.-]/g, '_').slice(0, 160) || null
    : null;
  if (isCronCall) {
    const CRON_DEDUP_WINDOW_MS = 30 * 60 * 1000;
    try {
      const raw = await redisCmd('GET', `ohlcv_analysis:${symbol}`);
      if (raw) {
        const cached = JSON.parse(raw);
        if (isCronDedupFresh(cached.loaded_at, Date.now(), CRON_DEDUP_WINDOW_MS)) {
          console.log(`ohlcv_analyze: cron call kedua untuk ${symbol} (cache masih fresh) — skip generate ulang`);
          return res.status(200).json({ ...cached, cached: true, from_cron_dedup: true });
        }
      }
    } catch(e) { console.warn('ohlcv_analyze: cron dedup check gagal (fail-open, tetap generate):', e.message); }
  }

  // Input klien di-cap defensif: excerpt resmi max 2500 char (lihat _extractRingkasanExcerpt) —
  // body adalah input publik, jangan biarkan string raksasa menggelembungkan prompt AI.
  let ringkasanContext = req.body?.ringkasanContext || null;
  if (typeof ringkasanContext !== 'string' || !ringkasanContext.trim()) ringkasanContext = null;
  else if (ringkasanContext.length > 3000) ringkasanContext = ringkasanContext.slice(0, 2997) + '...';
  let ringkasanAt      = req.body?.ringkasanGeneratedAt || null;
  const clientOhlcv    = req.body?.ohlcvData       || null;
  // cbDir dari body: manual (index.html) selalu mengirim ini. Cron/auto tidak pernah
  // (GET tanpa body) — fallback server-side dihitung di bawah (_computeCbDirServerSide)
  // setelah cbBiasParsed/xauThesis siap, HANYA untuk isAutoCall (lihat di bawah), supaya
  // perilaku manual yang sudah ada persis sama seperti sebelumnya.
  let cbDir            = req.body?.cbDir           || null;
  let xauThesis        = null;

  // Fallback server-side untuk SEMUA pair (dulu GC=F saja): cron tidak punya browser,
  // dan user yang belum pernah buka tab Ringkasan tetap dapat konteks makro selama
  // latest_article masih hidup di Redis. Ekstraksi per-pair via _extractRingkasanExcerpt
  // (logic yang sama dengan client di index.html).
  if (!ringkasanContext) {
    try {
      const rawArticle = await redisCmd('GET', 'latest_article');
      if (rawArticle) {
        const artObj = JSON.parse(rawArticle);
        ringkasanContext = _extractRingkasanExcerpt(artObj.article || '', label || symbol, symbol === 'GC=F');
        if (ringkasanContext) ringkasanAt = artObj.generated_at || null;
      }
    } catch(e) { /* opsional — analisa tetap jalan tanpa konteks makro */ }
  }

  // Umur ringkasan: digest jalan ~3x/hari, excerpt bisa berjam-jam basi — tanpa
  // penanda umur AI menimbang narasi pre-rilis seolah kondisi sekarang.
  let makroAgeH = null;
  if (ringkasanContext && ringkasanAt) {
    const ms = Date.now() - new Date(ringkasanAt).getTime();
    if (!isNaN(ms) && ms >= 0) makroAgeH = Math.round(ms / 3600000 * 10) / 10;
  }

  try {
    let data = await loadOhlcvData(symbol, label || symbol);
    // Fallback: if Redis expired, use the client's cached data (same data shown in table)
    if (!data.h1.available && clientOhlcv?.h1?.available) {
      data = clientOhlcv;
    }
    if (!data.h1.available) return res.status(200).json({ commentary: null, ai_skipped: true, error: 'OHLCV belum tersedia — tunggu GitHub Actions sync pertama.' });

    // Cache lama masih berguna untuk pembacaan manusia (chart diberi badge basi),
    // tetapi TIDAK boleh menjadi dasar setup virtual baru. Saat Deriv sedang down,
    // kebijakan anti-campur-vendor sengaja mempertahankan cache terakhir; tanpa gate
    // ini auto-entry tetap menjalankan AI dengan harga yang sudah tertinggal berjam-jam.
    // Jalur manual tidak diubah: operator tetap bisa melihat/menilai cache dengan umur
    // candle yang sudah ditampilkan UI. Ini bukan kebijakan trading baru, melainkan
    // fail-safe kualitas data, jadi tidak mengubah POLICY_EPOCHS.
    const lastCandleT = Number(data.last_candle_t);
    const staleOhlcv = !Number.isFinite(lastCandleT)
      || marketHours.isCandleStale([{ t: lastCandleT }], Date.now());
    if (isAutoCall && staleOhlcv) {
      const candleAgeMins = Number.isFinite(lastCandleT)
        ? Math.max(0, Math.round((Date.now() - lastCandleT * 1000) / 60000))
        : null;
      const ageText = candleAgeMins == null ? 'tidak tersedia' : `${candleAgeMins} menit lalu`;
      console.warn(`ohlcv_analyze: auto-entry ${symbol} ditahan karena candle 1H basi (${ageText})`);
      return res.status(200).json({
        commentary: null,
        structured: null,
        ai_skipped: true,
        ohlcv_stale: true,
        last_candle_t: Number.isFinite(lastCandleT) ? lastCandleT : null,
        candle_age_mins: candleAgeMins,
        error: `Data OHLCV 1H basi (${ageText}); auto-entry ditunda sampai data kembali segar.`,
      });
    }

    const textBlock = buildOhlcvText(data);
    const nowPrice = data.h1?.current;
    const manualContext = isAutoCall ? null : await _loadManualAnalysisContext(data);
    if (followUp && manualContext.evidence.stale) {
      return res.status(200).json({ ai_skipped: true, error: 'Data harga belum cukup segar. Follow Up akan mencoba lagi pada jadwal berikutnya.' });
    }

    // Option expiries NY cut hari ini (fx_options_cache, ditulis /api/feeds?type=options,
    // TTL 4h) — level "magnet" intraday untuk pair ini, sebagai S/R tambahan konteks AI.
    // Data ini sudah lama diparse untuk tab TEK tapi belum pernah dikirim ke AI Analisa.
    let expiryBlock = '';
    let expiryLvls  = [];
    try {
      const rawOpt = await redisCmd('GET', 'fx_options_cache');
      if (rawOpt) {
        const opt = JSON.parse(rawOpt);
        const ageOk = opt.fetched_at && (Date.now() - new Date(opt.fetched_at).getTime()) < 24 * 3600 * 1000;
        if (ageOk) {
          const lvls = _pickExpiryLevels(opt.expiries, data.label, nowPrice);
          expiryLvls = lvls;
          if (lvls.length > 0) {
            expiryBlock = '\n\nOPTION EXPIRIES NY CUT HARI INI (level "magnet" intraday — harga cenderung tertarik ke cluster ini menjelang 15:00 NY / ~02:00 WIB; perlakukan sebagai S/R tambahan berlaku HARI INI saja, bukan sinyal arah):\n'
              + lvls.map(l => `- ${l.level}${l.size ? ` (${l.size})` : ''}`).join('\n');
          }
        }
      }
    } catch (e) { /* opsional — jangan gagalkan analisa kalau cache options kosong */ }

    // Sentimen pasar options (CME CVOL) per pair — session 157 lanjutan 7. Cache
    // ditulis correlations.js (rr_cache_v2, TTL 1h), dibaca read-only di sini (tidak
    // memicu fetch CME baru — kalau cache kosong/expired, blok ini kosong, tidak
    // menunggu/gagalkan analisa). NZD/USD & USD/CHF tidak punya data (options CME
    // terlalu illiquid) — blok otomatis kosong untuk keduanya, bukan bug.
    // (2026-08-08) Diangkat ke SEBELUM blok fundamental (dulu sesudah) supaya
    // rrPairSnapshot siap dipakai `hasCmeData` di _formatFundamentalBlock di bawah —
    // reordering prioritas COT vs CME (diskusi user), bukan mengubah data yang ditarik.
    let rrBlock = '';
    let rrPairSnapshot = null;
    try {
      const rawRR = await redisCmd('GET', 'rr_cache_v2');
      if (rawRR) {
        const rrCache = JSON.parse(rawRR);
        rrPairSnapshot = rrCache?.pairs?.[data.label] || null;
        // (2026-08-08, diskusi user) Framing "CME diprioritaskan" HANYA untuk
        // isAutoCall (eksperimen developer-only) — bukan jalur manual publik ("Analisa
        // AI" yang siapa saja bisa klik). Justifikasi awal reordering ini (klaim "0%
        // win rate") sudah terbukti salah hitung; sampai ada data yang benar-benar
        // memvalidasi, framing baru DIKARANTINA ke eksperimen dulu, tidak langsung
        // memengaruhi apa yang dibaca publik (prinsip isolasi Plan U/U-7).
        rrBlock = _formatOptionsSentimentBlock(rrPairSnapshot, isAutoCall);
      }
    } catch (e) { /* opsional — jangan gagalkan analisa kalau cache RR kosong */ }

    // Blok fundamental terstruktur per pair — langsung dari cache Redis (cb_bias, COT,
    // risk regime), bukan turunan artikel. Best-effort: gagal baca = blok kosong.
    let fundBlock = '';
    // PLAN AF-3: Call 1 memakai render khusus tanpa positioning. `fundBlock` penuh
    // tetap dipertahankan untuk jalur manual dan fact sheet Gate A/Kritikus.
    let aatasFundBlock = '';
    // Gate B auto-entry (drawdown circuit breaker adaptif, audit celah kesalahan
    // trader 2026-07-28) butuh label regime MENTAH terpisah dari fundBlock (yang cuma
    // teks prompt) — diisi di try yang sama supaya tidak fetch 'risk_regime' dua kali.
    let autoGuardRegime = null;
    // [SISTEM HAKIM] butuh objek cb_bias mentah (bukan fundBlock yang cuma teks prompt)
    // untuk _computeCbDirServerSide di bawah — diisi di try yang sama, tidak fetch dobel.
    let cbBiasParsed = null;
    let manualMacroDirection = null;
    // Snapshot makro (2026-08-08, diskusi user) — sebelumnya cot/retail/drivers/risk
    // cuma di-parse INLINE di parameter _formatFundamentalBlock di bawah, tidak pernah
    // disimpan ke variabel scope luar, jadi hilang begitu selesai dipakai buat prompt.
    // Diangkat ke sini supaya bisa dipakai lagi oleh _buildMacroSnapshot di
    // buildNewSetupEntry (~600 baris di bawah, fungsi yang sama, closure yang sama) —
    // TANPA fetch Redis kedua.
    let cotParsed = null;
    let retailParsed = null;
    let macroDrivers = null;
    let riskParsed = null;
    // PLAN AC Tahap 1 (2026-09-06): data rilis ekonomi domestik kedua kaki pair —
    // HANYA isAutoCall (jalur manual publik tidak berubah). Numpang Promise.all yang
    // sama (bukan round-trip terpisah). XAU/USD -> kaki USD saja (tidak ada
    // `fundamental:XAU`). Lihat komentar FUND_RELEASE_CATEGORIES.
    let operationalFacts = [];
    let fundReleaseBlock = '';
    let macroCapturedAt = null;
    const fundLegs = isAutoCall
      ? String(data.label || '').toUpperCase().split('/').map(s => s.trim()).filter(c => FUND_CURRENCIES.includes(c))
      : [];
    try {
      const [rawBias, rawCot, rawRisk, rawRetail, rawSnap, rawRY, rawFundHashes, rawCbRatesLive, rawCbDecisions] = await Promise.all([
        redisCmd('GET', 'cb_bias'),
        redisCmd('GET', 'cot_cache_v2'),
        redisCmd('GET', 'risk_regime'),
        redisCmd('GET', 'retail_sentiment_cache'),
        redisCmd('GET', 'daily_snapshot'),
        redisCmd('GET', 'real_yields'),
        Promise.all(fundLegs.map(c => redisCmd('HGETALL', `fundamental:${c}`).catch(() => null))),
        // Suku bunga CB live — HANYA cache (`cb_rates_live_v2`, TTL 6 jam) + `cb_decisions`,
        // TIDAK memanggil getLiveCbRates() yang bisa scrape 8 situs bank sentral kalau cache
        // kedaluwarsa (anggaran waktu handler ini sudah dipakai dua panggilan AI).
        fundLegs.length ? redisCmd('GET', RATES_CACHE_KEY).catch(() => null) : Promise.resolve(null),
        fundLegs.length ? redisCmd('HGETALL', 'cb_decisions').catch(() => null) : Promise.resolve(null),
      ]);
      let cbLiveByCur = null;
      if (fundLegs.length) {
        let liveRates = {}, liveSrc = 'fallback';
        try {
          const obj = rawCbRatesLive ? JSON.parse(rawCbRatesLive) : null;
          if (obj && obj.rates && (Date.now() - obj.fetchedAt) < RATES_TTL_MS) { liveRates = obj.rates; liveSrc = 'live_cached'; }
        } catch (e) { /* cache korup -> fallback statis berlabel */ }
        const decs = _hgetallToObj(rawCbDecisions);
        cbLiveByCur = {};
        for (const c of fundLegs) {
          if (!CB_FALLBACK[c]) continue;
          cbLiveByCur[c] = mergeCbRate(c, CB_FALLBACK[c], liveRates[c], decs[c], liveRates[c] ? liveSrc : 'fallback');
        }
      }
      macroCapturedAt = Date.now();
      if (isAutoCall) operationalFacts = operationalEntry.sourceFacts(fundLegs, rawFundHashes.map(_hgetallToObj), macroCapturedAt);
      const suppliedHashes = isAutoCall ? fundLegs.map((cur, i) => {
        const original = _hgetallToObj(rawFundHashes[i]);
        return Object.entries(original).filter(([key]) => operationalFacts.some(f => f.currency === cur && f.indicator === key && f.usable)).flatMap(([key,value]) => [key, JSON.stringify(value)]);
      }) : rawFundHashes;
      fundReleaseBlock = _formatFundReleaseBlock(fundLegs, suppliedHashes, macroCapturedAt, cbLiveByCur);
      riskParsed = rawRisk ? JSON.parse(rawRisk) : null;
      autoGuardRegime = riskParsed?.regime || null;
      cbBiasParsed = rawBias ? JSON.parse(rawBias) : null;
      cotParsed = rawCot ? JSON.parse(rawCot) : null;
      retailParsed = rawRetail ? JSON.parse(rawRetail) : null;
      macroDrivers = _extractMacroDrivers(rawSnap, rawRY);
      fundBlock = _formatFundamentalBlock({
        label: data.label, isXau: data.is_xau,
        cbBias: cbBiasParsed,
        cot:    cotParsed,
        risk:   riskParsed,
        retail: retailParsed,
        drivers: macroDrivers,
        nowMs:  Date.now(),
        // (2026-08-08, diskusi user, khusus XAU/USD & EUR/USD — satu-satunya pair
        // auto-entry yang punya data CME) reordering prioritas: COT (mingguan, lag)
        // diberi catatan eksplisit bahwa CME (real-time) lebih diutamakan untuk arah
        // KALAU datanya tersedia untuk pair ini. AUD/NZD & EUR/GBP otomatis TIDAK
        // kena (rrPairSnapshot selalu null buat mereka — bukan pair CVOL) — 0 baris
        // kode berubah untuk 2 pair itu, sesuai batas scope Section 4 rapat CME.
        // && isAutoCall (ditambah kemudian, sama hari): dikarantina ke eksperimen
        // developer-only saja, lihat komentar rrBlock di atas — TIDAK bocor ke jalur
        // manual publik sampai tervalidasi data.
        hasCmeData: !!rrPairSnapshot && isAutoCall,
      });
      aatasFundBlock = isAutoCall
        ? _formatFundamentalBlock({
          label: data.label, isXau: data.is_xau,
          cbBias: cbBiasParsed,
          cot: cotParsed,
          risk: riskParsed,
          retail: retailParsed,
          drivers: macroDrivers,
          nowMs: Date.now(),
          hasCmeData: !!rrPairSnapshot,
          includePositioning: false,
        })
        : fundBlock;
    } catch (e) { /* opsional — jangan gagalkan analisa kalau cache fundamental kosong */ }
    // Permintaan terjadwal tidak membawa arah CB dari browser.
    if (!cbDir && (isAutoCall || followUp)) {
      cbDir = _computeCbDirServerSide({ label: data.label, isXau: data.is_xau, cbBiasObj: cbBiasParsed, xauThesis });
    }
    if (!isAutoCall) {
      manualMacroDirection = _computePrimeManualDirection({
        label: data.label, isXau: data.is_xau, cbBiasObj: cbBiasParsed, xauThesis,
      });
    }

    // Track record historis setup AI pair ini (Plan I item 2) — 1 GET Redis, 0 AI call.
    // BUG LAMA DITEMUKAN & DIFIX (2026-07-20, saat kerja Plan U-3 lanjutan): parameter
    // kedua di bawah HARUS `symbol` (ticker, mis. "GBPUSD=X"/"GC=F" — sama dengan field
    // `.symbol` yang disimpan tiap entri setup_log), BUKAN `data.label` (label manusia,
    // mis. "GBP/USD"). Sejak fitur ini dibuat (Plan I item 2, session 180) kodenya
    // memakai `data.label`, yang TIDAK PERNAH cocok dengan `.symbol` manapun di
    // setup_log — filter `_formatTrackRecordBlock` gagal total untuk SEMUA pair,
    // blok "TRACK RECORD" tidak pernah benar-benar disuap ke prompt sejak awal. Baru
    // ketahuan sekarang lewat test end-to-end baru (isolation_auto.test.js) yang benar-
    // benar memeriksa isi prompt, bukan cuma pure-function `_formatTrackRecordBlock`
    // dengan data mock yang kebetulan konsisten (lihat ta_struct.test.js — semua test
    // lama pakai symbol sama untuk kedua argumen, tidak pernah menangkap mismatch ini).
    // PLAN U-3 lanjutan (2026-07-20, diskusi user): auto-entry (developer-only) baru mulai
    // mengumpulkan datanya sendiri (setup_log_auto:v1) — kalau cuma baca itu, ia "buta"
    // tanpa rapor sama sekali selama minggu-minggu pertama (gate _formatTrackRecordBlock
    // butuh >=5 setup selesai). KHUSUS isAutoCall: gabungkan setup_log:v1 + setup_log_auto:v1
    // (bootstrap dari data manual sambil datanya sendiri menumpuk). Call MANUAL SENGAJA
    // TIDAK diubah (tetap murni setup_log:v1) — commentary hasil call manual tampil ke
    // publik, menggabungkan data eksperimen developer-only ke situ berisiko membocorkan
    // pengaruhnya secara tidak langsung (lewat nada/kalimat komentar) — pelanggaran senyap U-7.
    let trackBlock = '';
    try {
      const rawSetupLog = await redisCmd('GET', 'setup_log:v1');
      let combinedLog = rawSetupLog ? JSON.parse(rawSetupLog) : [];
      if (!Array.isArray(combinedLog)) combinedLog = [];
      if (isAutoCall) {
        const rawAutoLog = await redisCmd('GET', 'setup_log_auto:v1');
        const autoLog = rawAutoLog ? JSON.parse(rawAutoLog) : [];
        if (Array.isArray(autoLog)) combinedLog = combinedLog.concat(autoLog);
      }
      // Hit-rate mentah hanya konteks deskriptif untuk KEDUA jalur. Prime Academy
      // tidak mengajarkan mengubah trigger setup baru dari win-rate campuran lintas
      // versi, arah, dan kebijakan.
      trackBlock = _formatTrackRecordBlock(combinedLog, symbol, isAutoCall, true);
    } catch (e) { /* opsional — jangan gagalkan analisa kalau log setup kosong/korup */ }

    // S-2: event kalender high-impact 7 hari ke depan khusus currency pair ini —
    // baca cache calendar_v1/calendar_next_v1 (ditulis api/calendar.js, TTL 6h,
    // dijaga fresh oleh polling tab Kalender) — JANGAN fetch TradingView baru di sini.
    let calAnalyzeBlock = '';
    let aatasCalendarEvents = [];
    try {
      const [rawCalThis, rawCalNext] = await Promise.all([
        redisCmd('GET', 'calendar_v1'),
        redisCmd('GET', 'calendar_next_v1'),
      ]);
      const legs = String(data.label).toUpperCase().split('/').map(s => s.trim()).filter(Boolean);
      const calendarThis = rawCalThis ? JSON.parse(rawCalThis) : null;
      const calendarNext = rawCalNext ? JSON.parse(rawCalNext) : null;
      aatasCalendarEvents = [...(calendarThis?.events || []), ...(calendarNext?.events || [])];
      calAnalyzeBlock = _buildAnalyzeCalBlock(
        rawCalThis ? JSON.parse(rawCalThis) : null,
        rawCalNext ? JSON.parse(rawCalNext) : null,
        legs, Date.now(),
      );
    } catch (e) { /* opsional — jangan gagalkan analisa kalau cache kalender kosong */ }

    // Gate D live-sign (audit 2026-08-16): fetch di luar lock (pola sama trackBlock/
    // calAnalyzeBlock di atas — JANGAN tambah I/O di dalam critical section mutasi
    // log di bawah). Hanya perlu untuk isAutoCall (Gate D cuma jalan untuk auto-entry).
    // AATAS (2026-08-22): cache yang SAMA juga membawa `gold_correlations.RealYield`
    // (korelasi live emas vs real yield) — dipakai sebagai arbitrase Step 0 cabang gold.
    // Numpang fetch ini, NOL I/O tambahan.
    let liveCorrSign = null;
    let goldCorrLive = null;
    if (isAutoCall) {
      try {
        const rawCorr = await redisCmd('GET', 'correlations_v3');
        const corrData = rawCorr ? JSON.parse(rawCorr) : null;
        liveCorrSign = corrData ? _buildLiveCorrSign(corrData) : null;
        if (data.is_xau && corrData) {
          const ry = corrData.gold_correlations && corrData.gold_correlations.RealYield;
          const anomaly = _goldYieldCorrAnomaly(corrData);
          goldCorrLive = ry ? { r20: ry.r20, r60: ry.r60, anomaly } : { r20: null, r60: null, anomaly };
        }
      } catch (e) { /* opsional — fallback ke sign statis di isCorrelatedExposureBlocked */ }
    }

    // AATAS Step 0 gold: rate path Fed implied (non-blocking). HANYA untuk XAU/USD jalur
    // auto — satu GET tambahan yang tidak menyentuh jalur manual publik sama sekali.
    let ratePathBlock = '';
    if (isAutoCall && data.is_xau) {
      try {
        const rawRate = await redisCmd('GET', 'rate_path');
        ratePathBlock = rawRate ? _formatRatePathBlock(JSON.parse(rawRate)) : '';
      } catch (e) { /* opsional — konteks tambahan, bukan syarat */ }
    }

    // PLAN U-2 (2026-07-20): rezim volatilitas (ATR14 H1 pair ini) + currency
    // strength (14 pair FX, %change H1 ~3 hari) — modul murni api/_pair_context.js,
    // I/O Redis di sini saja. Fail-open: gagal fetch/data kurang -> pairCtx.block
    // kosong, TIDAK menggagalkan analisa (pola sama semua blok di atas).
    let pairCtx = { regime: null, strength: null, block: '' };
    try {
      const symbolsToFetch = [...new Set([symbol, ...FX_PAIRS_FOR_STRENGTH.map(p => p.symbol)])];
      const rawCandles = await Promise.all(symbolsToFetch.map(s => redisCmd('GET', `ohlcv:${s}:1h`)));
      const candlesBySymbol = {};
      symbolsToFetch.forEach((s, i) => {
        if (!rawCandles[i]) return;
        try { candlesBySymbol[s] = JSON.parse(rawCandles[i]); } catch (e) { /* skip pair korup */ }
      });
      pairCtx = buildPairContext({ candlesBySymbol, symbol, label: data.label, fxPairs: FX_PAIRS_FOR_STRENGTH, auto: isAutoCall });
    } catch (e) { console.warn('ohlcv_analyze: pair context gagal (fail-open):', e.message); }

    const makroHeader = makroAgeH != null
      ? `KONTEKS MAKRO (dari Ringkasan ${makroAgeH} jam lalu${makroAgeH > 4 ? ' — SUDAH AGAK BASI: kalau ada rilis/berita besar setelah itu, beri bobot lebih rendah dan sebut ketidakpastiannya' : ''}):`
      : 'KONTEKS MAKRO:';
    // Zona konfluensi deterministik — dihitung SEKALI di kode dari struktur yang sama
    // dengan yang dilihat AI, supaya entry/SL/TP tidak "di-reroll" tiap re-generate.
    const confZones = _confluenceZones(data, expiryLvls);
    const confBlock = _formatConfluenceBlock(confZones, data.dec);
    // PLAN Z (2026-08-18): kandidat SL/TP deterministik — perluasan pola confZones
    // di atas. null kalau confZones sendiri null (data minim) ATAU tidak ada arah
    // (bearish/bullish) yang punya SL+TP layak (lihat api/_levels.js) — di kedua
    // kasus, levelBlock kosong dan slInstr/tpInstr di bawah JATUH ke instruksi lama.
    const levelCandidates = confZones
      // PLAN AC Tahap 3 bagian 1 (2026-09-06, POLICY_EPOCHS v45): jalur auto menyaring
      // kandidat TP dengan AATAS_MIN_RR (2) supaya menu yang dilihat Call 2 konsisten
      // dengan gate Step 6. Manual menyajikan semua kandidat struktur. Menu auto
      // dipakai snap-atau-tolak di hilir, jadi TP di luar menu auto ikut ditolak.
      ? computeLevelCandidates({ zones: confZones, atrD: (data.d1_ext?.available ? data.d1_ext.atr_d : null), isXau: data.is_xau, dec: data.dec, minRr: isAutoCall ? AATAS_MIN_RR : 0 })
      : null;
    const levelBlock = _formatLevelCandidatesBlock(levelCandidates);
    const manualLevelBlock = levelBlock ? '[KANDIDAT SL/TP — referensi struktur untuk momentum/fade; range memakai ATR14 H6, bukan daftar kandidat ini]\n' + levelBlock.split('\n').slice(1).join('\n') : '';

    const ctxParts = [];
    if (ringkasanContext) ctxParts.push(`${makroHeader}\n${ringkasanContext}`);
    if (fundBlock)        ctxParts.push(fundBlock);
    if (manualContext?.releaseBlock) ctxParts.push(manualContext.releaseBlock);
    if (manualContext) ctxParts.push('[BUKTI TEKNIKAL PRIME — hanya candle server yang sudah selesai]\n' + JSON.stringify(manualContext.evidence)
      + '\n[CANDLE H1 BERSUMBER — t dalam detik UTC; pilih timestamp persis untuk range/fade]\n'
      + JSON.stringify(manualAnalysis.closedRows(manualContext.input.candles1h, 3600, Date.now()).slice(-250).map(c => ({t:c.t,o:c.o,h:c.h,l:c.l,c:c.c}))));
    if (ratePathBlock)    ctxParts.push(ratePathBlock);
    if (rrBlock)          ctxParts.push(rrBlock);
    if (trackBlock)       ctxParts.push(trackBlock);
    if (calAnalyzeBlock)  ctxParts.push(calAnalyzeBlock);
    if (pairCtx.block)    ctxParts.push(pairCtx.block);
    ctxParts.push(`DATA TEKNIKAL:\n${textBlock}${expiryBlock}${confBlock ? '\n\n' + confBlock : ''}${manualLevelBlock ? '\n\n' + manualLevelBlock : ''}`);
    const makroBlock = ctxParts.join('\n\n');

    // AATAS v2 (2026-08-25): jalur `isAutoCall` memakai DUA kelompok data terpisah,
    // bukan satu `makroBlock` gabungan di atas. Ini inti fix-nya — bukan sekadar
    // penataan ulang teks: Call 1 (penentu arah) tidak pernah menerima satu byte pun
    // data teknikal, jadi "RSI overbought" tidak bisa jadi driver fundamental.
    //
    // Pembagian yang perlu dijelaskan:
    //  - `pairCtx.block` (currency strength + rezim volatilitas) masuk TEKNIKAL, bukan
    //    makro — isinya price-derived (turunan %perubahan harga H1). Pernah jadi bug
    //    nyata: ranking currency strength dipakai sebagai "bukti fundamental" (2026-08-10).
    //    Sudah dicek: `regime_check.regime` bersumber dari baris RISK REGIME di
    //    `fundBlock`, BUKAN dari sini, jadi Call 1 tidak kehilangan apa pun.
    //  - `calAnalyzeBlock` dikirim ke KEDUA call, bukan salah satu: Call 1 butuh untuk
    //    Step 0 (event <6 jam menunda entry), Call 2 butuh untuk conflict='waktu'
    //    terhadap time_horizon_days yang baru dihitung di sana. Bukan duplikasi keliru.
    //  - `trackBlock` (win-rate historis pair) masuk TEKNIKAL: yang membacanya adalah
    //    penilaian kelayakan setup, bukan penentuan arah makro.
    const aatasMacroParts = [];
    const aatasTechParts = [];
    if (isAutoCall) {
      if (ringkasanContext) aatasMacroParts.push(`${makroHeader}\n${ringkasanContext}`);
      if (aatasFundBlock)   aatasMacroParts.push(aatasFundBlock);
      // PLAN AC Tahap 1: data rilis domestik — persis setelah fundamental terstruktur,
      // sebelum rate path/CME/kalender, supaya AI membaca "bias resmi CB" lalu "angka
      // rilis mentahnya" berurutan (Step 0(b) membandingkan keduanya).
      if (fundReleaseBlock) aatasMacroParts.push(fundReleaseBlock);
      if (operationalFacts.length) aatasMacroParts.push('[FAKTA BERSUMBER] ' + JSON.stringify(operationalFacts.filter(f => f.usable)));
      aatasMacroParts.push('[KONTROL FAKTA OPERASIONAL] Bandingkan actual/previous/forecast tepat sesuai unit dan periode. Angka naik tidak boleh disebut turun. Suku bunga yang terakhir berubah berbulan-bulan lalu bukan bukti bank sentral masih agresif saat ini. Data berlabel stale/LAMA/fallback hanya konteks, bukan bukti driver terkini. Jika buktinya tidak cukup, pilih tidak ada trade.');
      if (ratePathBlock)    aatasMacroParts.push(ratePathBlock);
      if (rrBlock)          aatasMacroParts.push(rrBlock);
      if (calAnalyzeBlock)  aatasMacroParts.push(calAnalyzeBlock);

      if (trackBlock)       aatasTechParts.push(trackBlock);
      if (calAnalyzeBlock)  aatasTechParts.push(calAnalyzeBlock);
      if (pairCtx.block)    aatasTechParts.push(pairCtx.block);
      // (2026-09-02) Checklist Call 2 cabang XAU sudah lama menyebut "sentimen options
      // CME" sebagai pemanis konfirmasi Step 4 (_buildAatasTechnicalChecklistBlock), tapi
      // datanya (rrBlock) sebelumnya cuma dikirim ke aatasMacroParts (Call 1) — Call 2
      // menilai data yang tidak ada di konteksnya. rrBlock sudah membawa framing
      // non-blocking sendiri ("TIDAK PERNAH jadi penentu sendiri"), jadi aman dikirim ke
      // sini juga; pair FX tidak disentuh (instruksinya memang XAU-only).
      if (data.is_xau && rrPairSnapshot) aatasTechParts.push(_formatOptionsSentimentBlock(rrPairSnapshot, true, true));
      aatasTechParts.push(`DATA TEKNIKAL:\n${_stripIndicatorLines(textBlock)}${expiryBlock}${confBlock ? '\n\n' + confBlock : ''}${levelBlock ? '\n\n' + levelBlock : ''}`);
    }

    // Instruksi entry/sl/tp punya dua varian: kalau [ZONA KONFLUENSI] terhitung, AI
    // WAJIB memilih dari ranking deterministik itu (bukan mengarang kombinasi sendiri —
    // akar masalah hasil lompat-lompat antar re-generate); fallback ke instruksi lama
    // "pilih bebas dari struktur" hanya kalau zona gagal dihitung (data minim).
    // AATAS (2026-08-22): klausa "kapan TIDAK boleh keluarkan setup" beda antara jalur
    // manual (dasar lama: makro_alignment konflik) dan jalur auto (dasar baru: gate Step
    // 1/2 tidak lolos — makro sekarang PENENTU arah, bukan pembanding terpisah). Sisa
    // instruksi entry/sl/tp identik untuk dua jalur, jadi cuma klausa ini yang bercabang.
    // AATAS v2: klausa "kapan TIDAK boleh keluarkan setup" beda antara jalur manual
    // (dasar lama: makro_alignment konflik) dan jalur auto (dasar baru: bias sudah
    // dikunci makro, jadi yang membatalkan adalah struktur yang melawan/ranging).
    // Sisa instruksi entry/sl/tp IDENTIK untuk dua jalur — makanya cuma klausa ini yang
    // diparameterkan, bukan seluruh instruksinya disalin dua kali (salinan kedua pasti
    // divergen diam-diam suatu saat).
    const noSetupClauseAuto = 'ATAU jika struktur teknikal berlawanan dengan bias yang SUDAH DIKUNCI analisa makro, ATAU pasar sedang ranging sempit, set entry_zone, sl, tp, entry_basis ke null dan jelaskan di trigger kondisi apa yang ditunggu — JANGAN membalik bias mengikuti chart, dan JANGAN memaksakan setup supaya ada.';
    // `auto` (PLAN AC Tahap 3 bagian 2, 2026-09-06): jalur auto TIDAK lagi disuruh
    // "pilih yang lebih dekat ke Now" saat skor seri — kalimat itu sumber kontradiksi
    // nyata (AI menulis "retracement cenderung dalam" di fib_reason lalu tetap masuk di
    // zona terdekat, audit S350 lanjutan). Diganti tuntutan konsisten dengan kesimpulan
    // kedalaman retracement yang AI tulis sendiri — BUKAN tabel aturan baru (keputusan
    // user: jalan tengah, hapus paksaan, jangan tambah heuristik). Manual byte-identik.
    const buildEntryZoneInstr = (noSetupClause, { auto = false } = {}) => {
      const tieBreak = auto
        ? 'Kalau lebih dari satu zona layak, pilih yang KONSISTEN dengan kesimpulanmu sendiri di technical.fib_reason tentang kedalaman retracement (BOS kuat -> pullback dangkal, BOS lemah/struktur campur -> pullback lebih dalam) — JANGAN otomatis mengambil yang paling dekat ke Now hanya karena dekat; kalau kamu menulis "retracement cenderung dalam" lalu memilih zona terdekat, itu kontradiksi.'
        : 'Kalau dua zona skornya sama, pilih yang lebih dekat ke Now.';
      return confBlock
      ? `- entry_zone: WAJIB pilih dari daftar [ZONA KONFLUENSI] di atas — ambil zona dengan SKOR TERTINGGI yang searah bias dan konsisten dengan harga "Now": bias bearish → zona di ATAS Now (jual di rally ke resistance); bias bullish → zona di BAWAH Now (beli di pullback ke support); pengecualian hanya breakout/breakdown confirmation dengan trigger jelas. Tulis center zona itu atau range sempit di sekitarnya — JANGAN mengarang level di luar daftar. ${tieBreak} KALAU TIDAK ADA zona layak searah bias (struktur Mixed, harga di tengah range, semua zona skor rendah), ${noSetupClause}`
      : `- entry_zone: level atau range harga ideal untuk entry (angka konkret). WAJIB berpijak pada level STRUKTUR yang benar-benar ada di DATA TEKNIKAL: cluster [LEVEL S/R], level [FIBONACCI], [PIVOT HARIAN], Prev Day/Week H-L, swing H4, SMA, atau option expiry — jangan mengarang angka yang tidak ada di data. PRIORITASKAN KONFLUENSI: area di mana 2+ struktur berbeda jatuh berdekatan (misal fib 61.8% bertepatan dengan cluster S/R yang banyak disentuh dan pivot S1) — itu entry dengan dasar terkuat. WAJIB konsisten dengan harga "Now": kalau bias bearish, entry_zone >= Now (jual di rally ke resistance) ATAU di bawah Now kalau memang breakdown confirmation, TAPI jangan keduanya sekaligus. Kalau Now sudah melewati level breakdown/breakout relevan, jangan minta retracement ke arah berlawanan — definisikan entry di struktur terdekat dari Now.${auto ? ' Kedalaman entry WAJIB konsisten dengan kesimpulanmu sendiri di technical.fib_reason (BOS kuat -> pullback dangkal, BOS lemah/struktur campur -> pullback lebih dalam) — JANGAN otomatis mengambil yang paling dekat ke Now hanya karena dekat.' : ''} KALAU TIDAK ADA setup dengan dasar struktur jelas searah bias (misal struktur Mixed dan harga di tengah range, jauh dari semua level kuat), ${noSetupClause}`;
    };
    const entryBasisInstr = confBlock
      ? '- entry_basis: salin daftar struktur penyusun zona yang kamu pilih dari [ZONA KONFLUENSI] (bagian setelah tanda "=" di baris zona itu; boleh diringkas tapi minimal satu struktur bernama dengan angkanya). Kalau entry_zone null, field ini juga null.'
      : '- entry_basis: sebutkan struktur mana saja dari DATA TEKNIKAL yang jadi dasar entry_zone, dengan angkanya (contoh format: "fib 61.8% 1.1712 + cluster S/R 1.1709 (4x sentuh) + pivot S1 1.1705"). Minimal satu struktur bernama; makin banyak konfluensi makin baik. Kalau entry_zone null, field ini juga null.';
    // Buffer XAU dinaikkan ke 1x ATR (dari 0.5x default FX) — diskusi user 2026-07-30:
    // gold historically punya wick/fakeout jauh lebih agresif per-jam daripada FX
    // major (rentang harian ratusan dolar bukan tak lazim), 0.5x ATR-14 H1 terlalu
    // sempit dan kena stop dari noise normal, bukan invalidasi struktur asli.
    const slBufferMult = data.is_xau ? '1x' : '0.5x';
    // PLAN Z (2026-08-18): tiga varian sekarang, bukan dua. levelCandidates (paling
    // ketat, [KANDIDAT SL/TP] terhitung) > confBlock (fallback lama, struktur bebas
    // tapi tetap dari DATA TEKNIKAL) > generic (data paling minim). Kode DI LUAR sini
    // (blok snap/tolak dekat sanity-check RR) yang menegakkan varian pertama — instruksi
    // ini hanya mengarahkan AI, bukan satu-satunya jaring pengaman.
    //
    // levelCandidates BISA cuma punya SATU arah (mis. bearish ada, bullish null —
    // umum terjadi kalau filter RR di api/_levels.js membuang semua TP satu sisi).
    // Kalau AI akhirnya pilih bias yang arahnya TIDAK punya kandidat, instruksi
    // "wajib pilih dari daftar" itu mustahil dipatuhi — makanya varian levelCandidates
    // di bawah SELALU menyertakan klausa fallback eksplisit ke instruksi lama untuk
    // kasus itu, supaya AI tidak dipaksa taat pada daftar yang tidak ada.
    const slFallbackTail = confBlock
      ? ` struktur berikutnya setelah entry_zone dari [ZONA KONFLUENSI]/[LEVEL S/R], dengan buffer minimal ~${slBufferMult} ATR-14 H1 dari level itu`
      : ` swing H4, cluster S/R, atau Prev Day H/L yang ADA di data, dengan buffer minimal ~${slBufferMult} ATR-14 H1 dari level itu`;
    const slInstr = levelCandidates
      ? `- sl: WAJIB pilih SATU angka PERSIS dari [KANDIDAT SL/TP] di atas, baris SL sesuai bias yang kamu tentukan (bearish pakai daftar SL di bawah "Kalau bias BEARISH", bullish pakai daftar SL di bawah "Kalau bias BULLISH") — JANGAN mengarang angka lain. KALAU bias yang kamu pilih TIDAK punya baris SL sendiri di [KANDIDAT SL/TP] (daftar itu bisa cuma render satu arah), baru gunakan level di${slFallbackTail} (jangan tepat di level, rawan wick hunt). Untuk bearish, sl harus di atas entry_zone. Untuk bullish, sl harus di bawah entry_zone.`
      : confBlock
      ? `- sl: level stop loss konkret DI LUAR zona konfluensi yang melindungi entry — di balik zona [ZONA KONFLUENSI] atau struktur berikutnya setelah entry_zone, dengan buffer minimal ~${slBufferMult} ATR-14 H1 dari level itu (jangan tepat di level, rawan wick hunt)${data.is_xau ? '. XAU/USD historis lebih volatile per-jam dari FX major — buffer sempit gampang kena stop oleh noise, bukan invalidasi struktur asli' : ''}. Untuk bearish, sl harus di atas entry_zone. Untuk bullish, sl harus di bawah entry_zone.`
      : `- sl: level stop loss konkret DI LUAR struktur yang melindungi entry — di balik swing H4, cluster S/R, atau Prev Day H/L yang ADA di data, dengan buffer minimal ~${slBufferMult} ATR-14 H1 dari level itu (jangan tepat di level, rawan wick hunt)${data.is_xau ? '. XAU/USD historis lebih volatile per-jam dari FX major — buffer sempit gampang kena stop oleh noise, bukan invalidasi struktur asli' : ''}. Untuk bearish, sl harus di atas entry_zone. Untuk bullish, sl harus di bawah entry_zone.`;
    const tpFallbackTail = confBlock
      ? ' zona konfluensi BERIKUTNYA searah bias dari [ZONA KONFLUENSI] (atau struktur [LEVEL S/R] berikutnya)'
      : ' struktur berikutnya searah bias yang ADA di data (cluster S/R, swing, pivot, fib)';
    const minimumRrText = isAutoCall ? `1:${AATAS_MIN_RR}` : `1:${MANUAL_MIN_RR}`;
    const minimumRrValue = isAutoCall ? AATAS_MIN_RR : MANUAL_MIN_RR;
    const tpInstr = levelCandidates
      ? `- tp: WAJIB pilih SATU angka PERSIS dari [KANDIDAT SL/TP] di atas, baris TP sesuai bias yang kamu tentukan — JANGAN mengarang angka lain. KALAU bias yang kamu pilih TIDAK punya baris TP sendiri di [KANDIDAT SL/TP], baru gunakan${tpFallbackTail}. Untuk bearish, tp harus di bawah entry_zone. Untuk bullish, tp harus di atas entry_zone. Daftar TP (kalau ada untuk bias-mu) sudah disaring kode supaya risk/reward minimal 1:2 terhadap SL terdekat; kalau pakai fallback, WAJIB risk/reward minimal 1:2 sendiri — kalau tidak memungkinkan, tetapkan strategy_id "no_trade" dan jangan memaksakan level palsu.`
      : confBlock
      ? `- tp: zona konfluensi BERIKUTNYA searah bias dari daftar [ZONA KONFLUENSI] (atau struktur [LEVEL S/R] berikutnya kalau tidak ada zona lagi searah itu) — jangan mengarang. Untuk bearish, tp harus di bawah entry_zone. Untuk bullish, tp harus di atas entry_zone. WAJIB risk/reward (jarak entry→tp dibanding entry→sl) minimal ${minimumRrText} — kalau struktur data tidak memungkinkan RR ≥${minimumRrValue}, tetapkan strategy_id "no_trade" dan kosongkan level.`
      : `- tp: level take profit konkret = struktur berikutnya searah bias yang ADA di data (cluster S/R, swing, pivot, fib) — jangan mengarang. Untuk bearish, tp harus di bawah entry_zone. Untuk bullish, tp harus di atas entry_zone. WAJIB risk/reward (jarak entry→tp dibanding entry→sl) minimal ${minimumRrText} — kalau struktur data tidak memungkinkan RR ≥${minimumRrValue}, tetapkan strategy_id "no_trade" dan kosongkan level.`;
    // AATAS (2026-08-22, direvisi v2 2026-08-25) — jalur `isAutoCall` TIDAK LAGI lewat
    // sini. Prompt auto-entry sekarang dibangun terpisah di `_runAatasTwoCall` (dua
    // panggilan: makro-only lalu teknikal-only). Seluruh instruksi di bawah ini murni
    // jalur MANUAL publik ("Analisa AI"). Cabang auto tidak punya pemanggil di sini;
    // perubahan Prime Academy di bawah sengaja hanya mengubah manual dan tidak menyentuh
    // prompt/policy AATAS dua-call. Isolasi dua jalur tetap dijaga test/admin/aatas.test.js.
    const userMsg = [
      `Analisa ${data.label}:`,
      manualAnalysis.PROMPT_RULES,
      manualMacroDirection ? `Arah makro terkunci data CB: ${manualMacroDirection}. macro_direction wajib sama; range/fade boleh trade berbeda dengan alasan eksplisit.` : 'Tidak ada pengunci CB; jelaskan arah atau ketidakpastian dari bukti yang tersedia.',
      makroBlock,
      'Field tambahan: entry_basis menyebut struktur sumber dan level; confidence tinggi/sedang/rendah hanya untuk rencana yang memiliki level; conflict none/arah/waktu dengan conflict_note; makro_alignment searah/konflik/netral sesuai macro_direction vs bias.',
      'invalidation_condition harus spesifik. invalidation_trigger boleh null atau {type:"price_level"|"swing_break"|"ma_break",level:<angka sumber>,timeframe:"1h"|"4h"|"1d",direction:"above"|"below"}. Jangan menciptakan level.',
      'Jawab satu objek JSON, lalu delimiter ===COMMENTARY=== dan narasi biasa singkat. Jangan menulis keputusan penutup kedua.',
    ].join('\n\n');
    const messages = [
      { role:'system', content:'Kamu analis makro dan struktur pasar. Ikuti workflow Analisa manual Prime V3: makro dahulu, chart untuk strategi/lokasi/waktu, rencana bersyarat tanpa klaim siap entry. Jawab JSON valid tanpa markdown fence, lalu ===COMMENTARY=== dan narasi singkat bahasa Indonesia. Field JSON: strategy_id (momentum/range/tactical_fade atau null), macro_direction (bullish/bearish/neutral/mixed atau null), macro_reason, bias (bullish/bearish/neutral/mixed), entry_zone, entry_basis, sl, tp, invalidation_condition, invalidation_trigger, time_horizon_days, trade_horizon, range_start_t, fade_evidence, makro_alignment, makro_alignment_reason, \"conflict\", \"conflict_note\", confidence. Field tidak berlaku diisi null. Trigger disusun server; jangan mengklaim candle pemicu telah terbentuk.' },
      { role:'user', content:userMsg },
    ];

    let rawText = null, model = null;

    // Diagnostik DeepSeek v4-flash API resmi (Plan O-6, 2026-07-18) — gate SEBELUM
    // promosi jadi primary Analisa per Pair (beda dari Ringkasan yang sudah dipromosikan
    // langsung di Plan O-3/market-digest.js: di sini kualitas belum divalidasi live untuk
    // tugas Entry/SL/TP numerik, jadi TETAP terisolasi total dari cache produksi sampai
    // dinilai). response_format json_object
    // TIDAK dipakai (beda dari Call 2/3 market-digest.js) karena skema jawaban di sini
    // dua-bagian (JSON + "===COMMENTARY===" + prosa), bukan JSON murni.
    const testDeepseekOnly = req.query.test_deepseek === '1' || req.body?.test_deepseek === true;
    let deepseekError = null, deepseekElapsedMs = null;

    // AATAS v2: jalur `isAutoCall` tidak lewat blok diagnostik ini lagi — prompt-nya
    // beda total (dua panggilan). Kombinasi `auto=1&test_deepseek=1` (uji konsistensi
    // daemon) tetap jalan: pipeline AATAS di bawah yang dipakai, dan `isDiagnosticOnly`
    // tetap menggerbang semua penulisan cache/setup_log seperti sebelumnya.
    if (testDeepseekOnly && !isAutoCall) {
      const DEEPSEEK_KEY = getDeepSeekApiKey();
      // PLAN V-3: breaker key khusus ':experimental' — blok ini SELALU diagnostik developer-only,
      // kegagalannya TIDAK BOLEH mentrip 'ai:deepseek' yang dipakai Ringkasan/Analisa/Pre-Entry publik.
      if (DEEPSEEK_KEY && await cb.canCall('ai:deepseek:experimental')) {
        const t0ds = Date.now();
        try {
          // Audit S218: counter kuota juga dipisah dari produksi ('deepseek_experimental'),
          // senada dengan circuit breaker ':experimental' di atas — blok ini SELALU
          // developer-only (test_deepseek=1), jangan makan pagar biaya publik.
          if (!await allowAiCall('deepseek_experimental')) throw new Error('AI daily budget exceeded');
          console.log('ohlcv_analyze: trying DeepSeek v4-flash (API resmi) — diagnostik test_deepseek=1');
          const r = await fetch(getDeepSeekUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${DEEPSEEK_KEY}` },
            body: JSON.stringify({ model: 'deepseek-v4-flash', messages, max_tokens: 1500, temperature: 0, thinking: { type: 'disabled' } }),
            signal: AbortSignal.timeout(20000),
          });
          if (r.ok) {
            const j = await r.json(); rawText = j.choices?.[0]?.message?.content?.trim() || null; model = 'deepseek-v4-flash';
            if (rawText) await cb.onSuccess('ai:deepseek:experimental');
            else throw new Error('Empty response');
          } else {
            const errJ = await r.json().catch(() => ({}));
            throw new Error(r.status === 402 ? 'HTTP402_insufficient_balance' : (errJ?.error?.message || `HTTP ${r.status}`));
          }
          deepseekElapsedMs = Date.now() - t0ds;
          console.log('ohlcv_analyze: DeepSeek v4-flash OK,', deepseekElapsedMs, 'ms');
        } catch(e) {
          deepseekElapsedMs = Date.now() - t0ds;
          deepseekError = e.message;
          console.warn('ohlcv_analyze DeepSeek v4-flash failed:', e.message);
          await cb.onFailure('ai:deepseek:experimental');
        }
      } else if (DEEPSEEK_KEY) {
        deepseekError = 'circuit_open';
        console.log('ohlcv_analyze: test_deepseek=1 — circuit OPEN');
      } else {
        deepseekError = 'no_key';
        console.log('ohlcv_analyze: test_deepseek=1 — DEEPSEEK_API_KEY belum diset');
      }
    }

    // Diagnostik one-off (2026-08-17) — bandingkan deepseek-v4-pro vs flash persis di
    // titik Analisa AI per Pair (bukan cuma Ringkasan), pola isolasi identik dengan
    // blok flash di atas: circuit terpisah (ai:deepseek:pro_test), TIDAK PERNAH promosi
    // otomatis ke primary, TIDAK menyentuh cache produksi (lihat isDiagnosticOnly).
    const testDeepseekProOnly = req.query.test_deepseek_pro === '1' || req.body?.test_deepseek_pro === true;
    let deepseekProError = null, deepseekProElapsedMs = null;

    if (testDeepseekProOnly && !isAutoCall) {
      const DEEPSEEK_KEY = getDeepSeekApiKey();
      if (DEEPSEEK_KEY && await cb.canCall('ai:deepseek:pro_test')) {
        const t0dsp = Date.now();
        try {
          if (!await allowAiCall('deepseek_experimental')) throw new Error('AI daily budget exceeded');
          console.log('ohlcv_analyze: trying DeepSeek v4-pro — diagnostik test_deepseek_pro=1');
          const r = await fetch(getDeepSeekUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${DEEPSEEK_KEY}` },
            body: JSON.stringify({ model: 'deepseek-v4-pro', messages, max_tokens: 1500, temperature: 0, thinking: { type: 'disabled' } }),
            signal: AbortSignal.timeout(30000),
          });
          if (r.ok) {
            const j = await r.json(); rawText = j.choices?.[0]?.message?.content?.trim() || null; model = 'deepseek-v4-pro';
            if (rawText) await cb.onSuccess('ai:deepseek:pro_test');
            else throw new Error('Empty response');
          } else {
            const errJ = await r.json().catch(() => ({}));
            throw new Error(r.status === 402 ? 'HTTP402_insufficient_balance' : (errJ?.error?.message || `HTTP ${r.status}`));
          }
          deepseekProElapsedMs = Date.now() - t0dsp;
          console.log('ohlcv_analyze: DeepSeek v4-pro OK,', deepseekProElapsedMs, 'ms');
        } catch(e) {
          deepseekProElapsedMs = Date.now() - t0dsp;
          deepseekProError = e.message;
          console.warn('ohlcv_analyze DeepSeek v4-pro failed:', e.message);
          await cb.onFailure('ai:deepseek:pro_test');
        }
      } else if (DEEPSEEK_KEY) {
        deepseekProError = 'circuit_open';
        console.log('ohlcv_analyze: test_deepseek_pro=1 — circuit OPEN');
      } else {
        deepseekProError = 'no_key';
        console.log('ohlcv_analyze: test_deepseek_pro=1 — DEEPSEEK_API_KEY belum diset');
      }
    }

    // Dipakai untuk menggerbang cache produksi — SATU flag untuk SEMUA diagnostik
    // terisolasi (DeepSeek dkk), supaya nambah kandidat baru nanti tinggal OR ke sini,
    // bukan cari-cari tiap titik guard satu-satu.
    const isDiagnosticOnly = testDeepseekOnly || testDeepseekProOnly;
    // Scope terpisah dari DEEPSEEK_KEY di blok testDeepseekOnly di atas (itu lokal ke
    // if-block-nya sendiri) — dibutuhkan lagi di sini untuk tier primary produksi.
    const DEEPSEEK_KEY = getDeepSeekApiKey();

    // PLAN V-3 (2026-07-20): call isAutoCall (auto-entry, developer-only) berbagi provider
    // dengan traffic publik (Ringkasan/Analisa manual/Pre-Entry Check) — tanpa isolasi ini,
    // kegagalan eksperimen auto-entry bisa mentrip breaker yang sama dan menjatuhkan fitur
    // publik ke fallback padahal provider publik sebenarnya sehat. Key ':experimental'
    // terpisah total dari key produksi; 1 call = 1 key konsisten dari canCall sampai
    // onSuccess/onFailure (pakai konstanta ini, jangan tulis literal lagi).
    const isExperimental  = isAutoCall || testDeepseekOnly;
    const CB_DEEPSEEK_KEY   = followUp ? 'ai:deepseek:follow_up' : isExperimental ? 'ai:deepseek:experimental' : 'ai:deepseek';
    // Audit S218: counter KUOTA HARIAN (beda dari circuit breaker di atas) sempat lupa
    // ikut dipisah — auto-entry & manual rebutan pool sama walau breaker-nya sudah
    // terisolasi sejak V-3.
    const AI_BUDGET_DEEPSEEK_KEY = followUp ? 'deepseek_follow_up' : isExperimental ? 'deepseek_experimental' : 'deepseek';

    // Primary/satu-satunya (Plan O-6, 2026-07-18 promosi dari diagnostik ?test_deepseek=1;
    // 2026-08-12: SambaNova akun-1/akun-2 yang dulu jadi fallback berurutan di sini
    // DIPUTUS KONTRAK TOTAL — akunnya diblokir billing SambaNova sendiri, ganti API key
    // tidak memperbaikinya, lihat daun_merah_vendor.md). Kalau DeepSeek gagal/limit, fitur
    // ini sekarang tanpa fallback AI (tetap fungsional dengan data teknikal deterministik
    // saja, cuma commentary/structured setup AI-nya kosong).
    // AATAS v2 (2026-08-25): panggilan ini diekstrak ke `_callDeepSeekAnalyze` — config
    // (model, max_tokens 1500, temperature 0, timeout 25s, pool circuit/budget) SAMA
    // PERSIS seperti sebelumnya, cuma pindah tempat, supaya jalur manual dan dua
    // panggilan AATAS memakai satu implementasi circuit-breaker/budget yang sama.
    // Jalur `isAutoCall` TIDAK lewat sini — pipeline dua panggilannya tepat di bawah.
    if (!isAutoCall && !isDiagnosticOnly) {
      if (stillEnabled && !await stillEnabled()) return res.status(200).json({ ai_skipped: true });
      const r = await _callDeepSeekAnalyze(messages, {
        maxTokens: 1500, timeoutMs: 25000,
        cbKey: CB_DEEPSEEK_KEY, budgetKey: AI_BUDGET_DEEPSEEK_KEY,
        tag: `ohlcv_analyze ${data.label}`,
      });
      rawText = r.rawText;
      model = r.model;
      if (r.error) deepseekError = r.error;
    }

    // ── AATAS v2: pipeline dua panggilan (HANYA jalur auto-entry) ──────────────
    // Call 1 makro-only menentukan & mengunci arah, Gate 1 ditegakkan kode, baru Call 2
    // teknikal-only menentukan lokasi/waktu. Gate 1 gagal = Call 2 tidak pernah dipanggil.
    let aatasParsed = null, aatasCommentary = null, aatasCommentaryTruncated = false, aatasGate1 = null, aatasPrompts = null;
    if (isAutoCall) {
      const run = await _runAatasTwoCall({
        label: data.label, isXau: data.is_xau,
        macroParts: aatasMacroParts, technicalParts: aatasTechParts,
        goldCorrLive,
        // Instruksi pemilihan level dipakai BERSAMA jalur manual — satu-satunya yang
        // berbeda klausanya (noSetupClauseAuto). Kalau tidak dikirim ke Call 2, AI tidak
        // tahu wajib memilih dari [ZONA KONFLUENSI]/[KANDIDAT SL/TP] dan snap-atau-tolak
        // di hilir akan menolak hampir semua levelnya.
        levelInstrs: [
          buildEntryZoneInstr(noSetupClauseAuto, { auto: true }),
          entryBasisInstr,
          slInstr,
          tpInstr,
        ],
        hasLevelCandidates: !!levelCandidates,
        invalidationTail: levelCandidates
          ? ' Kalau type-nya "price_level" atau "swing_break", SEBAIKNYA level ini sama dengan salah satu angka di [KANDIDAT SL/TP] atau [ZONA KONFLUENSI] di atas (bukan angka baru yang tidak berkaitan) — konsisten dengan sl yang kamu pilih.'
          : '',
        aiCfg: {
          // isExperimental sudah true untuk isAutoCall -> pool ':experimental' terpisah
          // dari traffic publik (isolasi PLAN V-3), berlaku juga saat probe konsistensi
          // daemon memakai test_deepseek=1 bersamaan.
          cbKey: CB_DEEPSEEK_KEY, budgetKey: AI_BUDGET_DEEPSEEK_KEY,
          // aiCfg.modelName = model Call 2. Call 1 dikirim terpisah di bawah.
          modelName: testDeepseekProOnly ? 'deepseek-v4-pro' : AATAS_CALL2_MODEL,
        },
        // Flag diagnostik tetap bermakna: dengan test_deepseek_pro=1 KEDUA call pakai pro
        // (perbandingan apple-to-apple), tanpa flag dipakai pembagian produksi pro/flash.
        call1ModelName: testDeepseekProOnly ? 'deepseek-v4-pro' : AATAS_CALL1_MODEL,
      });
      aatasParsed = run.parsed;
      aatasCommentary = run.commentary;
      aatasCommentaryTruncated = run.commentaryTruncated === true;
      aatasGate1 = run.gate1;
      aatasPrompts = run.prompts;
      model = run.model;
      if (run.error) deepseekError = run.error;
      // Kegagalan AATAS sebelumnya hanya jadi console log/response cron 200; operator
      // tidak bisa membedakannya dari siklus yang memang tidak menemukan kandidat.
      // Simpan state dulu, lalu alert transisi saja (1x/6 jam + satu alert pulih).
      if (!isDiagnosticOnly) {
        const healthEvent = run.error
          ? await _recordAatasAiUnavailable(run.error)
          : await _recordAatasAiRecovered();
        if (healthEvent?.shouldNotify) await _dispatchAatasAiHealthNotification(healthEvent.health);
      }
    }

    let structured = null, commentary = aatasParsed ? aatasCommentary : rawText;
    // [SISTEM HAKIM] tag pengukuran (2026-07-29) — TIDAK dipakai gate/keputusan apa pun,
    // murni observasi ditulis ke setup_log_auto untuk analisis kalibrasi terpisah (lihat
    // _sistemHakimCalibration). evaluated=false berarti cbDir tidak tersedia sama sekali
    // (beda dari "dicek, ternyata selaras" — sama filosofi confidence:null vs 'rendah').
    let sistemHakimEvaluated = false, sistemHakimFired = false, conflictForcedBySistemHakim = false, sistemHakimCorrected = false;
    // [CEK KONTRADIKSI] lihat _detectAlignmentReasonContradiction — independen dari cbDir,
    // bisa nyala walau Sistem Hakim di atas diam (data central-bank-bias tidak lengkap).
    let contradictionGuardFired = false;
    if (rawText || aatasParsed) {
      try {
        // Pemisahan JSON vs prosa dilakukan SEBELUM menyentuh JSON — prosa hidup sebagai
        // teks biasa setelah delimiter, jadi tidak pernah perlu selamat dari escaping
        // string JSON (akar kegagalan parse QUAL-14 dulu). Logikanya sekarang di
        // `_splitJsonCommentary` supaya dipakai bersama dua panggilan AATAS.
        //
        // AATAS v2: jalur auto sudah membawa objek hasil parse dari `_runAatasTwoCall`,
        // bentuknya SENGAJA sama persis dengan jawaban satu-panggilan jalur manual —
        // supaya SELURUH logika hilir di bawah (snap ke [KANDIDAT SL/TP], sanity-check
        // arah & RR, normalisasi, gate AATAS, Gate A/B/D, penulisan setup_log) dipakai
        // bersama, bukan diduplikasi jadi dua jalur yang gampang divergen.
        let parsed, commentaryPart;
        if (aatasParsed) {
          parsed = aatasParsed;
          commentaryPart = aatasCommentary;
        } else {
          const split = _splitJsonCommentary(rawText);
          parsed = JSON.parse(split.jsonText);
          commentaryPart = split.commentary;
        }
        // Normalize bias (incl. "mixed/conflicting" per QUAL-7 — don't force into neutral)
        const biasRaw = (parsed.bias || '').toLowerCase().replace(/[^a-z]/g, '');
        const mixedAliases = ['mixed', 'conflicting', 'campuran', 'konflik'];
        if (!isAutoCall) parsed.bias_reported = parsed.bias ?? null;
        parsed.bias = !isAutoCall && ['long', 'buy'].includes(biasRaw) ? 'bullish'
          : !isAutoCall && ['short', 'sell'].includes(biasRaw) ? 'bearish'
          : ['bullish', 'bearish', 'neutral'].includes(biasRaw) ? biasRaw
          : mixedAliases.includes(biasRaw) ? 'mixed' : 'neutral';
        if (!isAutoCall) { delete parsed.academy_contract_status; delete parsed.academy_reject_reason; }
        structured    = parsed;
        commentary    = isAutoCall ? (commentaryPart || parsed.commentary || rawText)
          : (commentaryPart || (typeof parsed.commentary === 'string' ? parsed.commentary : ''));
        // AATAS v2: narasi 5 paragraf DIHAPUS untuk jalur auto (dashboard developer sudah
        // merender tiap field checklist sebagai kartu terpisah — narasinya duplikat &
        // boros token). `reasoning_note` (gabungan 1 paragraf makro + 1 paragraf teknikal)
        // TETAP ada dan tersimpan; itu satu-satunya jejak naratif untuk audit kualitatif,
        // dan justru teks bebas seperti itu yang dulu membuat pola kesalahan ketahuan.
        if (isAutoCall) commentary = null;
        if (structured.time_horizon_days != null) {
          const h = Number(structured.time_horizon_days);
          structured.time_horizon_days = (!isAutoCall && (!Number.isFinite(h) || h <= 0)) || isNaN(h) ? null : h;
        }

        // PLAN Z (2026-08-18): snap sl/tp ke [KANDIDAT SL/TP] (api/_levels.js) kalau
        // tersedia untuk bias yang dipilih AI — samakan filosofi dengan entry_zone
        // (sudah lama dipaksa dari [ZONA KONFLUENSI]). AI yang menulis angka DALAM
        // toleransi cluster zona (levelCandidates.tolerance — granularitas SAMA yang
        // dipakai _confluenceZones menyatukan level berdekatan) disamakan presisinya
        // ke kandidat itu (snap, hilangkan drift pembulatan AI); yang menyimpang jauh
        // dari SEMUA kandidat dianggap tidak patuh instruksi -> level trio di-null-kan
        // (perlakuan SAMA seperti sanity-check RR/direction di bawah — BUKAN mekanisme
        // penolakan baru). levelCandidates null (data minim) atau bias bukan
        // bullish/bearish -> langkah ini dilewati total, fallback ke instruksi lama
        // tanpa constraint tambahan (pola dua-varian yang sama seperti entryZoneInstr).
        if (isAutoCall && levelCandidates && structured.sl && structured.tp
          && (structured.bias === 'bearish' || structured.bias === 'bullish')) {
          const dir = levelCandidates[structured.bias]; // { sl:[...], tp:[...] } | null
          if (dir) {
            const numsLC = s => (String(s).match(/[\d.]+/g) || []).map(Number).filter(n => !isNaN(n));
            const snapTo = (rawVal, pool) => {
              const val = numsLC(rawVal)[0];
              if (val == null || !pool?.length) return null;
              let best = null, bestDist = Infinity;
              for (const c of pool) {
                const dist = Math.abs(c.price - val);
                if (dist < bestDist) { bestDist = dist; best = c; }
              }
              return bestDist <= levelCandidates.tolerance ? best : null;
            };
            const slSnap = snapTo(structured.sl, dir.sl);
            const tpSnap = snapTo(structured.tp, dir.tp);
            if (slSnap && tpSnap) {
              structured.sl = slSnap.price.toFixed(levelCandidates.dec);
              structured.tp = tpSnap.price.toFixed(levelCandidates.dec);
            } else {
              console.warn('ohlcv_analyze: sl/tp di luar [KANDIDAT SL/TP] — level trio di-null-kan', { bias: structured.bias, sl: structured.sl, tp: structured.tp });
              structured.entry_zone = structured.sl = structured.tp = null;
            }
          }
        }
        // Sanity-check entry_zone/sl/tp direction vs current price AND risk/reward —
        // drop the levels (keep bias/trigger/commentary) if the model produced a setup
        // that contradicts the live price it was given, atau RR di bawah kontrak
        // jalurnya (manual Prime=2; AATAS=2).
        // AATAS memerlukan harga live. Analisa manual menghitung skenario secara terpisah.
        const shouldValidateLevels = isAutoCall && structured.entry_zone && structured.sl && structured.tp
          && typeof nowPrice === 'number';
        if (shouldValidateLevels) {
          const nums = s => (String(s).match(/[\d.]+/g) || []).map(Number).filter(n => !isNaN(n));
          const entryNums = nums(structured.entry_zone);
          const slNum = nums(structured.sl)[0];
          const tpNum = nums(structured.tp)[0];
          if (entryNums.length && slNum != null && tpNum != null) {
            const entryLow = Math.min(...entryNums), entryHigh = Math.max(...entryNums);
            let valid = true;
            if (structured.bias === 'bearish') {
              valid = slNum > entryHigh && entryLow > tpNum;
              if (valid && typeof nowPrice === 'number') valid = nowPrice < slNum && nowPrice > tpNum;
            } else if (structured.bias === 'bullish') {
              valid = slNum < entryLow && entryHigh < tpNum;
              if (valid && typeof nowPrice === 'number') valid = nowPrice > slNum && nowPrice < tpNum;
            }
            // BUG DITEMUKAN & DIFIX (2026-08-25, user melihat chart CHF/JPY di dashboard:
            // marker "Filled" jauh dari garis Entry, harga tidak pernah menyentuh entry tapi
            // status sudah `open`). Pemeriksaan di atas membandingkan harga berjalan dengan
            // SL dan TP, tapi TIDAK PERNAH dengan entry_zone itu sendiri — satu-satunya
            // level yang justru menentukan kapan posisi dianggap terisi.
            //
            // Akibatnya (khusus jalur auto, lewat refine-in-place): level baru bisa mendarat
            // di sisi SALAH dari harga — entry jual di BAWAH harga berjalan, atau entry beli
            // di ATAS harga berjalan. Deteksi fill (`_evaluateSetups`, cari "const filled =")
            // menyimpulkan arah tunggu dari `bias` saja: bearish -> terisi begitu ada candle
            // dengan high >= entry. Kalau entry sudah di bawah harga, syarat itu dipenuhi
            // candle APA PUN — setup langsung ditandai `open` di harga yang tidak pernah
            // dipakai, bahkan retroaktif ke jam sebelum level itu ditulis.
            //
            // Kasus nyata: CHF/JPY entry di-refine ke 198.011 saat harga 198.424 -> ditandai
            // terisi pada candle 198.285-198.470; EUR/GBP entry di-refine ke 0.85613 saat
            // harga 0.85600 -> ditandai terisi pada candle 0.85560-0.85606. Dari 13 setup
            // yang candle-nya masih bisa dicek, 3 entry-nya di sisi salah dan KETIGANYA
            // hasil refine — nol setup yang LAHIR di sisi salah.
            //
            // Fix: entry wajib di sisi TUNGGU yang benar terhadap harga berjalan (jual =
            // entry >= harga, tunggu rally; beli = entry <= harga, tunggu pullback). Ini
            // sekaligus membuat rumus deteksi fill yang ada BENAR DENGAN SENDIRINYA, tanpa
            // mengubah rumusnya. Harga yang sedang berada DI DALAM zona tetap sah (batas
            // pakai <=/>=) — itu fill sah pada harga zona itu juga.
            //
            // Entry breakout/breakdown (sisi sebaliknya, ditunggu dari arah lain) SENGAJA
            // TIDAK didukung: AATAS Step 5 sendiri meminta entry di area pullback/retest
            // "bukan di tengah impuls", dan data live menunjukkan AI tidak pernah sekali pun
            // membuatnya saat setup lahir. Membangun jalur khusus untuknya berarti menambah
            // mekanisme yang tidak pernah terpakai dan belum tervalidasi.
            //
            // DIGERBANG `isAutoCall`: jalur manual publik ("Analisa AI") TIDAK disentuh —
            // isolasi Opsi A. Manual juga tidak pernah kena refine (refine hanya untuk auto),
            // jadi jalur itu tidak punya mekanisme yang memindahkan entry ke sisi salah.
            // Gate untuk refine-nya sendiri TIDAK perlu kode terpisah: blok penulisan
            // setup_log di bawah (termasuk cabang refineCandidate) mensyaratkan
            // entry_zone+sl+tp non-null, jadi menolak level di sini otomatis membatalkan
            // refine dan MEMPERTAHANKAN level lama apa adanya.
            if (valid && isAutoCall && typeof nowPrice === 'number') {
              const entrySideOk = structured.bias === 'bearish' ? nowPrice <= entryHigh
                : structured.bias === 'bullish' ? nowPrice >= entryLow
                  : true;
              if (!entrySideOk) {
                console.warn('ohlcv_analyze: entry di sisi SALAH dari harga berjalan — level ditolak (refine dibatalkan, level lama dipertahankan)', {
                  symbol, bias: structured.bias, entry_zone: structured.entry_zone, nowPrice,
                });
                valid = false;
              }
            }
            // RR check (only meaningful once direction itself is valid)
            if (valid) {
              const entryMid = (entryLow + entryHigh) / 2;
              const risk = Math.abs(entryMid - slNum), reward = Math.abs(tpNum - entryMid);
              if (risk > 0) {
                structured.risk_reward = Math.round((reward / risk) * 100) / 100;
                const minRequiredRr = AATAS_MIN_RR;
                if (reward / risk < minRequiredRr - 1e-9) valid = false;
              } else valid = false;
            }
            if (!valid) {
              console.warn(`ohlcv_analyze: entry/sl/tp inconsistent or RR<${AATAS_MIN_RR} — dropping levels`, { bias: structured.bias, entry_zone: structured.entry_zone, sl: structured.sl, tp: structured.tp, nowPrice, rr: structured.risk_reward });
              structured.entry_zone = structured.sl = structured.tp = null;
              structured.risk_reward = null;
            }
          }
        }
        // Snap kandidat atau pemeriksaan level di atas dapat membuang level setelah
        // kontrak awal lolos. Evaluasi ulang jalur manual agar status akhir dan
        // strategy_id selalu mencerminkan payload efektif yang benar-benar dikirim.
        if (!isAutoCall) {
          structured = _enforceManualAcademyContract(structured, { lockedDirection: manualMacroDirection, ...manualContext, story: ringkasanContext || '', macroAvailable: !!(ringkasanContext || fundBlock || manualContext?.releaseBlock), nowPrice });
        }
        // entry_basis hanya bermakna bersama entry_zone — ikut di-null kalau level
        // di-drop sanity check / model memang tidak memberi setup; buang juga non-string.
        if (typeof structured.entry_basis !== 'string' || !structured.entry_basis.trim() || !structured.entry_zone) {
          structured.entry_basis = null;
        }
        // PLAN AD: sesudah snap + sanity-check memakai angka efektif, ikat tiap setup
        // auto ke kandidat SL/TP yang dipilih. Kontrak gagal berarti tidak ada setup
        // baru; ia tidak boleh diam-diam memakai buffer ATR sebagai "struktur".
        if (isAutoCall && structured.entry_zone && structured.sl && structured.tp
          && levelCandidates?.[structured.bias]?.sl?.length && levelCandidates?.[structured.bias]?.tp?.length) {
          const contractResult = bindExecutionContract({
            structured, levelCandidates,
            revisionId: `${symbol}:${Date.now()}`,
            decidedAt: Date.now(),
          });
          if (contractResult.ok) {
            structured = contractResult.structured;
          } else {
            console.warn('ohlcv_analyze: kontrak entry/SL AATAS tidak valid — level ditolak', { symbol, reason: contractResult.reason });
            structured.entry_zone = structured.sl = structured.tp = null;
            structured.risk_reward = null;
            structured.execution_contract_reject = contractResult.reason;
          }
        }
        // Normalisasi makro_alignment: badge UI hanya kenal 3 nilai; paksa null kalau
        // memang tidak ada sumber makro/fundamental di prompt (model tidak boleh mengaku
        // menilai alignment dari data yang tidak dikirim).
        const ALIGN_CANON = new Map([
          ['searah', 'searah'], ['aligned', 'searah'],
          ['konflik', 'konflik'], ['conflict', 'konflik'], ['conflicting', 'konflik'],
          ['netral', 'netral'], ['neutral', 'netral'],
        ]);
        const alignRaw = String(structured.makro_alignment || '').toLowerCase().replace(/[^a-z]/g, '');
        structured.makro_alignment = (ringkasanContext || fundBlock) ? (ALIGN_CANON.get(alignRaw) || null) : null;
        structured.makro_alignment_reason = (structured.makro_alignment && typeof structured.makro_alignment_reason === 'string' && structured.makro_alignment_reason.trim())
          ? structured.makro_alignment_reason.trim()
          : null;

        // PLAN U-2: normalisasi conflict (none/arah/waktu) — dipakai U-4 (checklist
        // dua-kelas) & setup_log.alignment di bawah. Default "none" kalau model tidak
        // patuh skema, bukan null (beda dari makro_alignment yang boleh null-tanpa-data
        // — conflict SELALU punya jawaban karena tidak bergantung sumber makro saja).
        const CONFLICT_CANON = new Set(['none', 'arah', 'waktu']);
        const conflictRaw = String(structured.conflict || '').toLowerCase().replace(/[^a-z]/g, '');
        structured.conflict = CONFLICT_CANON.has(conflictRaw) ? conflictRaw : 'none';
        structured.conflict_note = (structured.conflict !== 'none' && typeof structured.conflict_note === 'string' && structured.conflict_note.trim())
          ? structured.conflict_note.trim()
          : null;

        // Riset tambahan (2026-07-20, item #5 diskusi user): normalisasi confidence
        // (tinggi/sedang/rendah) — dipakai kalibrasi win-rate per level di setup_stats
        // (_confidenceCalibration). BEDA dari conflict: kalau model tidak patuh skema,
        // default NULL (bukan dipaksa satu nilai) — memaksa nilai keliru mencemari data
        // kalibrasi, lebih aman diskip daripada dilabeli salah.
        const CONFIDENCE_CANON = new Set(['tinggi', 'sedang', 'rendah']);
        const confidenceRaw = String(structured.confidence || '').toLowerCase().replace(/[^a-z]/g, '');
        structured.confidence = (structured.entry_zone && CONFIDENCE_CANON.has(confidenceRaw)) ? confidenceRaw : null;

        // Track 1 (Road to Professional LLM Trader, 2026-08-04): invalidation_trigger
        // terstruktur, PARALEL dengan invalidation_condition (teks bebas, tidak diubah
        // di sini). Validasi ketat — fail-open ke null kalau AI tidak patuh skema atau
        // level bukan angka valid (prinsip sama confidence di atas: JANGAN paksa AI
        // mengarang angka, mending kosong daripada salah).
        {
          const t = structured.invalidation_trigger;
          const level = Number(t?.level);
          const validTrigger = t && INVALIDATION_TRIGGER_TYPES.has(t.type)
            && INVALIDATION_TRIGGER_DIRECTIONS.has(t.direction)
            && Number.isFinite(level);
          structured.invalidation_trigger = validTrigger ? {
            type: t.type, level,
            timeframe: INVALIDATION_TRIGGER_TIMEFRAMES.has(t.timeframe) ? t.timeframe : '1h',
            direction: t.direction,
          } : null;
        }

        // ── AATAS (2026-08-22): normalisasi field checklist + penegakan GATE ────────
        // Dijalankan SETELAH seluruh sanity-check level (arah vs harga, RR, snap ke
        // [KANDIDAT SL/TP]) supaya keputusan "batalkan setup" di bawah punya gambaran
        // final, bukan level yang masih mungkin di-null-kan blok lain sesudahnya.
        if (isAutoCall) {
          Object.assign(structured, _normalizeAatasFields(structured));
          // makro_alignment/reason BUKAN bagian skema AATAS lagi. Dinolkan EKSPLISIT
          // (bukan sekadar "tidak diminta") supaya model yang tetap mengirimnya karena
          // kebiasaan tidak meninggalkan label menyesatkan di log auto — pembaca data
          // nanti akan mengira konsep alignment masih hidup di populasi ini.
          structured.makro_alignment = null;
          structured.makro_alignment_reason = null;
          // Step 0 cabang gold — SATU-SATUNYA hard-block baru dari porting AATAS.
          // Pembagian sumber disengaja: vote per-sinyal (apakah Real Yield/DXY/Risk
          // Regime masing-masing searah) milik model, PENGHITUNGAN berapa yang sepakat
          // dihitung KODE (_countGoldRegimeAligned) — bukan dipercaya dari klaim
          // ringkasan AI sendiri (2026-09-02, closes potensi salah hitung model, pola
          // sama _detectAatasDirectionMismatch) — sedangkan FAKTA anomali korelasi
          // dihitung KODE dari cache correlations_v3 — angka tidak boleh ikut dikarang model.
          const goldReport = (data.is_xau && structured.regime_check) ? structured.regime_check.gold : null;
          const goldArah = (structured.fundamental_bias && typeof structured.fundamental_bias.arah === 'string' && structured.fundamental_bias.arah)
            || (typeof structured.bias === 'string' ? structured.bias : null);
          const goldAlignedCount = _countGoldRegimeAligned(goldReport, goldArah);
          const goldBlocked = !!data.is_xau && isGoldRegimeBlocked({
            alignedCount: goldAlignedCount,
            corrAnomaly: goldCorrLive ? goldCorrLive.anomaly : null,
          });
          const structureOpposing = !!structured._structureOpposing;
          delete structured._structureOpposing; // internal-only, jangan bocor ke response/log
          const rejectReason = _aatasRejectReason({
            gate_validitas_driver: structured.gate_validitas_driver,
            gate_risk_management: structured.gate_risk_management,
            verdict: structured.verdict,
            goldBlocked,
            gate1Override: aatasGate1 ? aatasGate1.override_reason : null,
            structureOpposing,
          });
          if (!rejectReason && structured.entry_zone && structured.sl && structured.tp) {
            const autoInputs = data._entry_optimization_inputs || {};
            const operationalInputs = mapYahooSymbolToDeriv(symbol)
              ? await manualAnalysis.loadInputs(autoInputs, {
                symbol, now: Date.now(), read: key => redisCmd('GET', key),
                write: (key, value, ttl) => redisCmd('SET', key, value, 'EX', String(ttl)),
                fetchCandles: fetchDerivCandles,
              })
              : autoInputs;
            const op = operationalEntry.buildContract(
              { ...structured, label: data.label }, operationalInputs,
              aatasCalendarEvents, Date.now(), operationalFacts);
            structured.operational_contract = op;
            structured.strategy_id = op.strategy;
            if (op.eligible && op.strategy === 'choppy') {
              structured.sl = String(op.planned_sl); structured.tp = String(op.planned_tp);
              structured.risk_reward = 2;
              structured.execution_contract = null;
              structured.selected_sl_id = structured.selected_tp_id = null;
            }
          }
          structured.aatas_reject_reason = rejectReason;
          if (!isDiagnosticOnly && structureOpposing) {
            redisCmd('INCR', 'auto_guard_stats:gate_struktur_melawan_bias').catch(() => {});
          }
          // Observabilitas v2 (poin 11 plan): berapa kali KODE — bukan laporan AI —
          // yang menggagalkan Step 1-2. Tanpa angka ini, pertanyaan "apakah gate baru
          // ini kelewat ketat/longgar?" cuma bisa dijawab dengan tebakan. Pola sama
          // `auto_guard_stats:*` yang sudah ada: INCR polos, fire-and-forget, gagal
          // tidak pernah menggagalkan alur auto-entry.
          // `!isDiagnosticOnly` WAJIB: probe uji konsistensi daemon memanggil jalur ini
          // 3x/hari dengan `auto=1&test_deepseek=1` — tanpa gerbang itu, counter yang
          // gunanya mengukur laju penolakan PRODUKSI akan diisi lalu lintas diagnostik.
          if (!isDiagnosticOnly && aatasGate1 && aatasGate1.override_reason) {
            redisCmd('INCR', 'auto_guard_stats:gate1_code_override').catch(() => {});
            // Counter TERPISAH untuk aturan termuda ([CEK ARAH DRIVER], 2026-08-31): tanpa
            // ini, penolakannya melebur ke counter gabungan dan pertanyaan "aturan baru ini
            // kelewat ketat atau tidak" tidak bisa dijawab tanpa membaca ulang tiap setup.
            if (aatasGate1.override_reason === 'arah_driver_berlawanan') {
              redisCmd('INCR', 'auto_guard_stats:gate1_arah_mismatch').catch(() => {});
            }
            // Counter TERPISAH untuk gate skema dua-sisi (2026-09-04). Ini SATU-SATUNYA
            // cara tahu cepat kalau model ternyata rutin mengabaikan field baru dan laju
            // entry jatuh ke nol karena kepatuhan skema, bukan karena kondisi pasar —
            // tanpa angka ini, dua sebab itu tidak bisa dibedakan tanpa membaca log satu
            // per satu (preseden Gate E hari pertama nol entry).
            if (aatasGate1.override_reason === 'skor_dua_sisi_hilang'
              || aatasGate1.override_reason === 'skor_dua_sisi_tidak_100'
              || aatasGate1.override_reason === 'arah_vs_skor_berlawanan') {
              redisCmd('INCR', 'auto_guard_stats:gate1_skor_dua_sisi').catch(() => {});
            }
          }
          if (rejectReason && (structured.entry_zone || structured.sl || structured.tp)) {
            // Level di-null-kan = setup tidak pernah lahir (blok penulisan setup_log di
            // bawah mensyaratkan entry_zone+sl+tp). Bias/commentary/field checklist TETAP
            // dikembalikan ke daemon supaya alasan penolakan tidak hilang dari log runtime.
            console.warn('AATAS: kandidat dibatalkan sebelum jadi setup', {
              symbol, reason: rejectReason, verdict: structured.verdict, pct: structured.checklist_pct,
            });
            structured.entry_zone = structured.sl = structured.tp = structured.entry_basis = null;
            structured.risk_reward = null;
          }
        }

        // [SISTEM HAKIM] Soft Block (Hak Veto User) - Mencegat halusinasi makro_alignment
        // AATAS (2026-08-22): DILEWATI untuk jalur auto — field yang dikoreksinya
        // (`makro_alignment`) sudah tidak diproduksi di jalur itu, dan pekerjaannya
        // (membandingkan arah makro vs bias) sekarang jadi urutan keputusan itu sendiri
        // (Step 0-2 menentukan arah, bukan membandingkannya belakangan). Kodenya TIDAK
        // dihapus: jalur manual publik masih memakainya persis seperti sebelumnya.
        // Konsekuensi yang DISENGAJA & wajib diketahui pembaca berikutnya:
        //  - `sistem_hakim` di setup auto baru selalu null -> _sistemHakimCalibration
        //    (fired/clear/corrected) PERMANEN kosong untuk populasi AATAS. Histori lama
        //    tetap valid. Itu bukan data hilang.
        //  - tidak ada lagi yang men-set conflict='arah' di jalur auto selain model sendiri,
        //    jadi Gate E (isTimingConflictBlocked) di sana praktis cuma akan melihat
        //    'waktu'/'none', dan `isWhipsaw` (conflict==='arah', Flip Guard) nyaris tidak
        //    pernah true lagi di jalur auto. Bukan gate rusak.
        if (cbDir && structured.bias && !isAutoCall) {
          sistemHakimEvaluated = true;
          const techBias = structured.bias.toLowerCase();
          const isTechLong = techBias.includes('bullish') || techBias === 'long';
          const isTechShort = techBias.includes('bearish') || techBias === 'short';

          if ((cbDir === 'long' && isTechShort) || (cbDir === 'short' && isTechLong)) {
            sistemHakimFired = true;
            structured.makro_alignment = 'konflik';
            structured.makro_alignment_reason = '[SISTEM HAKIM] Terdeteksi konflik nyata antara arah Makro/Fundamental dan Teknikal. Setup ini melanggar aturan konfluensi makro.';
            // Veto sistem = konflik arah nyata terverifikasi kode, bukan cuma klaim model —
            // paksa conflict='arah' kecuali model sudah lapor 'waktu' (lebih serius, jangan ditimpa turun).
            if (structured.conflict !== 'waktu') {
              conflictForcedBySistemHakim = structured.conflict !== 'arah';
              structured.conflict = 'arah';
              structured.conflict_note = structured.makro_alignment_reason;
            }
          } else if ((cbDir === 'long' && isTechLong) || (cbDir === 'short' && isTechShort)) {
            // Koreksi arah SEBALIKNYA (2026-08-05, ditemukan dari audit kasus nyata
            // AUDNZD:1785849311337): veto di atas hanya menangkap AI yang GAGAL
            // melihat konflik nyata. Tidak ada rem untuk kebalikannya — AI mengklaim
            // 'konflik'/arah' sendiri (di makro_alignment/conflict, teks bebas) padahal
            // cbDir (hitungan objektif dari cb_bias, sudah lolos syarat confidence
            // High + tanpa divergence_warning) justru SEARAH dengan bias teknikalnya.
            // Klaim salah begini menyeret setup ke jalur "hati-hati" (Gate A/Kritikus,
            // rawan tighten_sl reaktif) tanpa alasan nyata. cbDir tetap sumber kebenaran
            // terverifikasi kode di sini juga, jadi koreksi balik ke 'searah'/'none'.
            if (structured.makro_alignment === 'konflik') {
              sistemHakimCorrected = true;
              structured.makro_alignment = 'searah';
              structured.makro_alignment_reason = '[SISTEM HAKIM] Klaim konflik dari AI dikoreksi — arah Makro/Fundamental (cbDir) sebenarnya SEARAH dengan bias teknikal.';
            }
            if (structured.conflict === 'arah') {
              sistemHakimCorrected = true;
              structured.conflict = 'none';
              structured.conflict_note = null;
            }
          }
        }
        // Telemetri frekuensi murni (2026-07-29) — HANYA jalur auto-entry (baru
        // diaktifkan di sini), supaya tidak bercampur dengan manual yang sudah lama
        // jalan. Beda family dari `auto_guard_stats:*` SENGAJA: Sistem Hakim bukan
        // gate (tidak pernah membatalkan penyimpanan sendiri), jadi jangan disalahpahami
        // sebagai gate ke-4. Baca via redis-keys?key=sistem_hakim_stats:*.
        // AATAS: blok Sistem Hakim di atas digerbang `!isAutoCall`, jadi ketiga counter
        // ini SUDAH TIDAK PERNAH bertambah lagi sejak 2026-08-22. Kondisinya dipertahankan
        // apa adanya (bukan dihapus) supaya kalau suatu saat Sistem Hakim dihidupkan lagi
        // di jalur auto, telemetrinya ikut hidup tanpa perlu diingat ulang.
        if (isAutoCall && sistemHakimEvaluated) {
          redisCmd('INCR', 'sistem_hakim_stats:considered').catch(() => {});
          if (sistemHakimFired) redisCmd('INCR', 'sistem_hakim_stats:fired').catch(() => {});
          if (sistemHakimCorrected) redisCmd('INCR', 'sistem_hakim_stats:corrected').catch(() => {});
        }

        // [CEK KONTRADIKSI] jalan TERPISAH dari blok Sistem Hakim di atas — cek berapa pun
        // status makro_alignment saat ini (termasuk hasil Sistem Hakim, tapi teksnya sendiri
        // tidak pernah menyebut arah currency jadi tidak akan kena regex). Hanya perlu koreksi
        // kalau saat ini masih 'searah' — 'konflik'/'netral' sudah aman.
        // AATAS: `!isAutoCall` ditulis EKSPLISIT walau makro_alignment jalur auto memang
        // selalu null (jadi kondisi ini tidak akan true) — supaya niatnya terbaca, bukan
        // bergantung pada efek samping yang bisa berubah diam-diam nanti.
        if (!isAutoCall && structured.makro_alignment === 'searah'
          && _detectAlignmentReasonContradiction(structured.makro_alignment_reason)) {
          contradictionGuardFired = true;
          const originalReason = structured.makro_alignment_reason;
          structured.makro_alignment = 'konflik';
          structured.makro_alignment_reason = `[CEK KONTRADIKSI] Reasoning asli AI menyebut arah berlawanan untuk mata uang yang sama (dugaan salah nalar arah), otomatis dikoreksi jadi konflik. Teks asli: "${originalReason}"`;
          if (structured.conflict !== 'waktu') {
            structured.conflict = 'arah';
            structured.conflict_note = structured.makro_alignment_reason;
          }
        }
        if (isAutoCall && contradictionGuardFired) {
          redisCmd('INCR', 'contradiction_guard_stats:fired').catch(() => {});
        }

        // (2026-09-02) Sistem Hakim dan [CEK KONTRADIKSI] di atas cuma membetulkan field
        // TERSTRUKTUR (makro_alignment/conflict/conflict_note) — `commentary` (paragraf
        // "Ringkasan Eksekutif" yang paling sering dibaca manusia) sudah ditulis AI
        // SEBELUM koreksi ini jalan dan tidak pernah disentuh ulang. Celah ini didokumentasikan
        // sejak Session 316 (`audit_workflow.md` §3b) tapi tidak pernah ditutup — kasus nyata
        // `CHFJPY=X:1786436246374`: badge sudah "konflik" tapi paragraf masih bilang "konflik
        // tidak terdeteksi". Fix RINGAN (bukan regenerasi ulang, bukan panggilan AI baru):
        // sisipkan satu catatan singkat di akhir paragraf supaya pembaca yang cuma baca
        // narasi tidak tertipu — badge/field tetap sumber kebenaran final.
        if (!isAutoCall && commentary && (sistemHakimFired || sistemHakimCorrected || contradictionGuardFired)) {
          const noteParts = [];
          if (sistemHakimFired) noteParts.push('Sistem Hakim mendeteksi konflik makro-vs-teknikal yang tidak disebutkan di atas');
          if (sistemHakimCorrected) noteParts.push('Sistem Hakim mengoreksi klaim "konflik" yang ternyata salah (fundamental sebenarnya searah)');
          if (contradictionGuardFired) noteParts.push('sistem mendeteksi arah yang saling berlawanan untuk mata uang yang sama di paragraf ini (dugaan salah nalar arah)');
          commentary = `${commentary}\n\n[KOREKSI SISTEM setelah paragraf ini ditulis: ${noteParts.join('; ')} — paragraf di atas ditulis SEBELUM koreksi ini, mungkin tidak lagi mencerminkan status final. Cek badge/field "Keselarasan Makro" dan "Conflict" untuk status yang benar.]`;
        }
      } catch(e) {
        // Keep rawText as commentary, structured stays null
      }
    }

    if (!isAutoCall && rawText && !structured) {
      structured = _enforceManualAcademyContract({ bias: 'neutral' }, { formatIssue: 'Format rincian jawaban AI tidak dapat dibaca.' });
      commentary = rawText.split(/===COMMENTARY===/i).slice(1).join('').trim();
    }
    if (!isAutoCall && structured) {
      const narrative = typeof commentary === 'string' ? commentary.split(/(?:^|\n)\s*KESIMPULAN[^\n]*:?/i)[0].trim() : '';
      commentary = manualAnalysis.decisionSummary(structured)
        + (narrative ? '\n\nCATATAN ANALIS MODEL:\n' + narrative : '');
    }

    const resultPayload = {
      commentary, structured, model,
      hasMakro: !!ringkasanContext,
      hasFund:  !!fundBlock,
      // Zona konfluensi deterministik yang jadi dasar entry/sl/tp — diikutkan di payload
      // supaya UI bisa menampilkan/memverifikasi bahwa level AI memang dari ranking ini.
      confluence: confZones || null,
      makro_generated_at: (ringkasanContext && ringkasanAt) ? ringkasanAt : null,
      loaded_at: new Date().toISOString(),
      // PLAN U-2: rezim volatilitas + currency strength diikutkan di payload supaya
      // U-4 bisa menampilkan tanpa call baru (numpang response existing).
      pair_context: { regime: pairCtx.regime, strength: pairCtx.strength },
      // Echo prompt persis yang dikirim ke model — HANYA saat diagnostik isolated
      // (2026-08-17, dipakai user buat verifikasi manual di web DeepSeek), tidak pernah
      // di jalur produksi.
      // AATAS v2: jalur auto punya DUA prompt (call1/call2) — dikembalikan apa adanya
      // supaya verifikasi manual di web DeepSeek tetap bisa mereproduksi keduanya.
      debug_prompt: isDiagnosticOnly
        ? (isAutoCall ? aatasPrompts : { system: messages[0].content, user: messages[1].content })
        : undefined,
    };

    if (deepseekError && !isDiagnosticOnly) {
      resultPayload.ai_status = {
        state: 'unavailable',
        reason: _describeAatasAiFailure(deepseekError),
      };
    }
    if (!commentary && !structured) {
      resultPayload.error = 'DeepSeek sedang offline, timeout, atau limit harian habis';
    }

    // isDiagnosticOnly dikecualikan dari cache produksi — request diagnostik tidak boleh
    // menimpa hasil analisa AI real yang sedang ditampilkan ke user di tab Analisa.
    // PLAN U-7 (REVISI VISIBILITAS): call auto (isAutoCall) JUGA dikecualikan — eksperimen
    // developer-only, pengguna TIDAK PERNAH boleh melihat "Analisa sudah jadi"/auto-tick
    // checklist dari call daemon. Response HTTP ke daemon tetap payload penuh (di bawah),
    // hanya cache yang dibaca `mode=cached`/tab Analisa publik yang senyap.
    if ((commentary || structured) && !isDiagnosticOnly && !isAutoCall && !followUp) {
      // TTL 4 hari (bukan cuma beberapa jam): analisa terakhir sebelum market tutup Jumat
      // 21:00 UTC harus tetap hidup di Redis sampai market buka lagi Minggu malam/Senin
      // pagi WIB — gate market_closed di atas (baris ~4125) numpang key yang sama untuk
      // menyajikan "analisa terakhir Jumat" sepanjang weekend; TTL pendek bikin key ini
      // hangus sebelum weekend berakhir dan gate jatuh ke pesan "belum ada analisa".
      redisCmd('SET', `ohlcv_analysis:${symbol}`, JSON.stringify(resultPayload), 'EX', 345600).catch(() => {});
    }
    // Outcome logging (Tier 1 riset, session 166): catat setiap setup lengkap supaya
    // win-rate NYATA bisa dihitung via ?action=setup_stats. Best-effort — kegagalan
    // logging tidak boleh menggagalkan response analisa. Dedup: setup aktif dengan
    // level identik di symbol yang sama tidak dicatat dua kali (re-generate tanpa
    // perubahan level = satu keputusan yang sama, bukan dua track record).
    // PLAN U-1 (2026-07-20): setup makro_alignment==='konflik' SEKARANG DICATAT (dulu
    // di-skip total) dengan alignment:'konflik' — supaya statistik bisa membandingkan
    // kinerja setup konflik vs selaras (U-6 gate).
    // PLAN U-2: `source` sekarang 'auto' kalau isAutoCall (auto=1 + CRON_SECRET valid,
    // dipakai U-3), default 'manual'. `alignment` diisi dari `conflict` (U-2) —
    // conflict!=='none' dipetakan ke 'konflik' (menimpa makro_alignment kalau perlu,
    // menangkap kasus model bilang makro_alignment='netral' tapi conflict='arah'/'waktu'
    // dari perbandingan lain), fallback ke makro_alignment kalau conflict 'none'.
    // PLAN U-7: setup dari call auto ditulis ke key TERPISAH `setup_log_auto:v1` (cap 200
    // sendiri) — BUKAN `setup_log:v1` (tracker/win-rate/cap milik pengguna tidak tersentuh).
    // Skema field identik (U-1 + U-5a), tidak ada skema kedua.
    // ── AATAS v2 (poin 11 plan): kandidat yang ditolak TIDAK dibuang ─────────────
    // Sebelum ini, kandidat auto yang gagal gate cuma ada di response HTTP ke daemon —
    // begitu response dibalas, alasan penolakannya hilang permanen (tidak ada manusia
    // yang menonton saat cron jalan). Sekarang direkam.
    //
    // Ditulis ke KEY TERPISAH `aatas_reject_log:v1`, BUKAN menumpang `setup_log_auto:v1`
    // seperti tertulis di plan — perbedaan yang disengaja: setup_log_auto:v1 di-cap 200
    // entri dan itulah sampel n>=30 yang sedang dikumpulkan. Dengan 5 pair x 2 slot/hari,
    // kandidat tertolak bisa mengisi cap itu dalam ~3 minggu dan MENGGESER KELUAR setup
    // nyata yang jadi dasar statistik — merusak persis data yang mau dijaga. Pola list
    // terpisah ini sudah dipakai `auto_skip_log`/`surprise_log:v1` untuk kebutuhan yang
    // sama ("kenapa kita TIDAK entry"). Baca via redis-keys?key=aatas_reject_log:v1.
    if (isAutoCall && structured) {
      const wait = _aatasEventWait(aatasCalendarEvents, data.label, Date.now());
      structured.regime_check = { ...(structured.regime_check || {}),
        event_wait_reported: structured.regime_check?.event_wait ?? null,
        event_note_reported: structured.regime_check?.event_note ?? null,
        event_wait: wait.until != null,
        event_note: wait.until ? 'Tunggu sampai ' + new Date(wait.until).toISOString() + ' (jadwal kalender)' : 'Tidak ada event High relevan dalam kurang dari 6 jam pada kalender tersedia',
      };
      structured.entry_wait_until = wait.until;
      structured.trigger_reported = structured.trigger ?? null;
      structured.trigger = structured.entry_zone ? 'Sentuhan zona ' + structured.entry_zone + (wait.until ? ' setelah ' + new Date(wait.until).toISOString() : '') + '; tunduk jadwal event High relevan' : null;
      structured.reasoning_note_truncated = aatasCommentaryTruncated;
      _finalizeAatasDataNotes(structured);
      resultPayload.commentary = structured.reasoning_note;
    }

    if (isAutoCall && !isDiagnosticOnly && structured && structured.aatas_reject_reason) {
      const rejectEntry = {
        ts: Date.now(), symbol, label: data.label,
        record_kind: 'aatas_reject', academy_slot_id: academySlotId,
        reason: structured.aatas_reject_reason,
        bias: structured.bias ?? null,
        regime_check: structured.regime_check ?? null,
        gate_validitas_driver: structured.gate_validitas_driver ?? null,
        gate_risk_management: structured.gate_risk_management ?? null,
        fundamental_bias: structured.fundamental_bias ?? null,
        technical: structured.technical ?? null,
        final_validation: structured.final_validation ?? null,
        checklist_pct: structured.checklist_pct ?? null,
        verdict: structured.verdict ?? null,
        reasoning_note: structured.reasoning_note ?? null,
        reasoning_note_reported: structured.reasoning_note_reported ?? null,
        reasoning_note_truncated: structured.reasoning_note_truncated === true,
        conflict: structured.conflict ?? null,
        regime: autoGuardRegime,
        model, policy_v: POLICY_VERSION, aatas_v: AATAS_PROMPT_VERSION,
      };
      rejectEntry.academy_shadow = SHADOW_ENABLED ? buildAcademyShadow({
        setup: { ...structured, symbol, label: data.label }, events: aatasCalendarEvents,
        decisionMs: rejectEntry.ts, slotId: academySlotId,
      }) : undefined;
      rejectEntry.entry_optimization_shadow = SHADOW_ENABLED ? buildEntryOptimizationShadow({
        setup: { ...structured, symbol, label: data.label, ts: rejectEntry.ts },
        marketData: data._entry_optimization_inputs,
        decisionMs: rejectEntry.ts,
      }) : undefined;
      // Ditunggu agar finalisasi cohort yang dipanggil daemon sesudah seluruh pair tidak
      // mendahului log ini. Error tetap ditelan: pencatatan tidak boleh menggagalkan analisa.
      await redisCmd('LPUSH', 'aatas_reject_log:v1', JSON.stringify(rejectEntry))
        .then(() => redisCmd('LTRIM', 'aatas_reject_log:v1', '0', '199'))
        .catch(() => {});
    }

    // Keep the historical simulation cohort separate from the scenarios shown in Analisa.
    const manualLogEligible = !isAutoCall && !!structured?.strategy_id && structured.macro_reason
      && structured.risk_reward >= MANUAL_MIN_RR - 1e-9 && !structured.analysis_observations?.length;
    if (structured?.entry_zone && structured.sl && structured.tp && (isAutoCall || manualLogEligible) && !isDiagnosticOnly && !followUp) {
      const setupLogKey = isAutoCall ? AUTO_SETUP_LOG_KEY : 'setup_log:v1';
      // PLAN U-3 lanjutan (2026-07-20, diskusi user): baca-ubah-tulis array ini TIDAK
      // atomik — kalau AUTO_ENTRY_PAIRS diperluas (>1 pair berbagi array yang sama) dan
      // dua request nyaris bersamaan, yang nulis belakangan bisa menimpa perubahan yang
      // nulis duluan (lost update). Lock singkat (pola sama lock:market_digest_generate)
      // menyerialkan penulisan per key; kalau lock lagi dipegang, skip logging kali ini
      // saja (best-effort — kegagalan logging TIDAK PERNAH boleh menggagalkan response
      // analisa, sama seperti sebelumnya).
      const lockKey = `lock:setuplog_write:${setupLogKey}`;
      // BUG DITEMUKAN & DIFIX (2026-07-29, audit lanjutan celah kesalahan trader): lock
      // ini TTL 10 detik, tapi Gate A (AI Kritikus, _runCriticVerdict) timeout 25 detik —
      // sebelumnya seluruh Gate D/B/A + tulis akhir terjadi di BAWAH SATU lock yang sama,
      // jadi TIAP KALI Gate A benar-benar terpanggil, lock itu sudah kedaluwarsa jauh
      // sebelum selesai (window nyata utk proses lain menulis array yang sama -> lost
      // update). positionReviewHandler SUDAH punya pola yang benar untuk masalah yang
      // SAMA (lihat komentar `race_detected` di dekat lockKey2 di atas): lock dilepas
      // SEBELUM AI call, state dibaca ULANG & divalidasi di bawah lock BARU tepat sebelum
      // menulis. Pola itu direplikasi di sini via 2 fase: Fase 1 (di bawah) = semua
      // keputusan CEPAT (dup/openSame/stalePending refine-atau-flip, Gate D/B) — kalau
      // tidak perlu Gate A, selesai & tersimpan di sini juga (manual SELALU lewat sini,
      // Gate A tidak pernah menyentuh manual). Fase 2 (di bawah, di luar lock) = Gate A
      // (AI) TANPA lock, lalu re-acquire + baca ulang state segar sebelum tulis akhir.
      const { snapshotRevision } = require('./_data_values');
      const latestMacroSnapshot = _buildMacroSnapshot({
        label: data.label, isXau: data.is_xau,
        cbBias: cbBiasParsed, cot: cotParsed, retail: retailParsed,
        risk: riskParsed, drivers: macroDrivers, rrPair: rrPairSnapshot,
      });
      const snapshotWithReleases = isAutoCall && fundReleaseBlock
        ? { ...(latestMacroSnapshot || {}), v: 2, releases_as_supplied: fundReleaseBlock }
        : latestMacroSnapshot;
      const buildNewSetupEntry = () => {
        // Satu timestamp untuk ID, parent record, dan cutoff shadow. Ini mencegah
        // selisih beberapa milidetik yang dapat membuat candle boundary berbeda.
        const createdAt = Date.now();
        return {
        id: `${symbol}:${createdAt}`,
        symbol, label: data.label, bias: structured.bias,
        entry_zone: structured.entry_zone, sl: structured.sl, tp: structured.tp,
        rr: structured.risk_reward ?? null,
        // Narasi lengkap AI (2026-08-10, diskusi user — audit CHF/JPY: bias tetap
        // bullish walau makro_alignment "konflik" itu SAH karena bias murni dari
        // teknikal (Daily+H4+BOS), sedangkan makro_alignment field terpisah yang
        // membandingkan.
        // PREMIS DI ATAS SUDAH TIDAK BERLAKU UNTUK JALUR AUTO sejak AATAS (2026-08-22):
        // di sana bias TIDAK LAGI murni teknikal — arah lahir dari makro (Step 0-2) dan
        // teknikal cuma memilih lokasi/timing, jadi "bias melawan makro" bukan lagi
        // kondisi yang sah, melainkan justru yang dicegah. Rasionalisasi lama tetap
        // ditulis di sini sebagai konteks historis. Sejak policy manual `prime-v1`,
        // arah manual juga makro-first; chart hanya memilih strategi/lokasi/timing.
        // Alasan `commentary` disimpan tetap sama untuk dua jalur: penjelasan naratif cuma
        // ada di paragraf commentary, yang SEBELUM INI TIDAK PERNAH disimpan ke
        // setup_log_auto:v1 sama sekali — hilang permanen begitu response dibalas,
        // karena tidak ada manusia yang nonton live saat cron jalan). Disimpan apa
        // adanya (bisa null kalau model gagal generate teks), TANPA cap panjang —
        // sudah dibatasi alami oleh instruksi prompt (5 paragraf).
        commentary: commentary || null,
        horizon_days: structured.time_horizon_days ?? null,
        model, ts: createdAt, level_set_at: createdAt,
        status: isAutoCall && structured.operational_contract?.eligible !== true ? 'canceled' : 'pending',
        ...(isAutoCall && structured.operational_contract?.eligible !== true ? { canceled_reason: 'operation_no_trade', canceled_t: createdAt, canceled_detail: structured.operational_contract?.reason || 'operational_contract_missing' } : {}),
        source: isAutoCall ? 'auto' : 'manual',
        ...(!isAutoCall ? {
          strategy_id: structured.strategy_id ?? 'no_trade',
          macro_direction: structured.macro_direction ?? 'no_trade',
          macro_reason: structured.macro_reason ?? null,
          analysis_policy_v: structured.analysis_policy_v ?? MANUAL_ANALYSIS_POLICY_VERSION,
          trigger_contract: structured.trigger_contract ?? null,
          trigger_state: structured.trigger_state ?? null,
          record_kind: 'conditional_plan',
          fill_basis: 'hypothetical_zone_touch_not_verified_trigger',
          manual_evidence: manualContext?.evidence ?? null,
          academy_contract_status: structured.academy_contract_status ?? null,
        } : {}),
        // `alignment` (turunan lossy dari conflict + makro_alignment) SUPERSEDED untuk
        // jalur auto sejak AATAS: makro_alignment selalu null di sana, jadi nilainya cuma
        // 'konflik' (kalau ada conflict) atau null. Kriteria Plan U "bandingkan kinerja
        // alignment 'konflik' vs selaras untuk memvalidasi multiplier 0.5" TIDAK BOLEH
        // dihitung lagi dari populasi AATAS — pembandingnya sudah tidak ada. Field-nya
        // dipertahankan apa adanya karena masih dipakai jalur manual & histori lama.
        alignment: (structured.conflict && structured.conflict !== 'none')
          ? 'konflik'
          : (structured.makro_alignment || null),
        // `confidence` di jalur auto sekarang SELALU null (model tidak lagi diminta
        // mengisinya) — digantikan checklist_pct/verdict di bawah. Konsekuensi yang
        // disengaja: _confidenceCalibration ikut kosong untuk populasi AATAS.
        confidence: structured.confidence ?? null,
        // PLAN W (2026-07-24): sinyal mentah sebelum digabung jadi `alignment`
        // (lossy) — murni observasi, tidak dipakai keputusan apa pun di sini.
        conflict: structured.conflict ?? null,
        conflict_note: structured.conflict_note ?? null,
        makro_alignment: structured.makro_alignment ?? null,
        makro_alignment_reason: structured.makro_alignment_reason ?? null,
        // [SISTEM HAKIM] tag pengukuran (2026-07-29) — murni observasi, TIDAK dibaca
        // gate/Flip Guard/kalibrasi manapun yang sudah ada (lihat _sistemHakimCalibration
        // untuk agregat terpisah yang MEMBACA field ini). null = cbDir tidak tersedia
        // saat itu (fail-closed _computeCbDirServerSide, atau manual tanpa cbDir).
        sistem_hakim: sistemHakimEvaluated ? (sistemHakimFired ? 'fired' : (sistemHakimCorrected ? 'corrected' : 'clear')) : null,
        // BUG DITEMUKAN & DIFIX (audit end-to-end 2026-08-16): sebelumnya digerbang
        // `structured.conflict === 'arah'` — tapi Sistem Hakim & guard kontradiksi
        // SENGAJA mempertahankan conflict:'waktu' kalau sudah ada (lihat komentar
        // "jangan ditimpa turun" di kedua blok di atas), bukan menimpanya jadi 'arah'.
        // Akibatnya conflict_source diam-diam jatuh ke null persis saat salah satu
        // guard itu benar-benar aktif pada setup conflict:'waktu' — jejak audit hilang
        // padahal makro_alignment_reason sudah membawa prefix [SISTEM HAKIM]/[CEK
        // KONTRADIKSI]. Sekarang provenance guard diprioritaskan dulu, independen dari
        // nilai akhir conflict (contoh nyata ketahuan: CHFJPY=X:1786436246374).
        conflict_source: (conflictForcedBySistemHakim || contradictionGuardFired)
          ? (conflictForcedBySistemHakim ? 'sistem_hakim' : 'contradiction_guard')
          : (structured.conflict === 'arah' ? 'ai' : null),
        loss_label: null, label_reason: null, label_by: null,
        // PLAN U-5a: manajemen posisi VIRTUAL — null/0 = belum pernah direview.
        intervention: null, managed_status: null, managed_closed_t: null, review_count: 0,
        // Track 1 (Road to Professional LLM Trader, 2026-08-04): trigger invalidasi
        // teknikal terstruktur (nullable) — dicek deterministik oleh _evaluateTechInvalidation,
        // hasil deteksi ditulis ke `tech_invalidated` — field SENGAJA TERPISAH dari
        // `intervention`/`managed_status` (mekanisme AI U-5a) supaya tidak menghalangi
        // AI position review/tighten preventif Jumat menyentuh posisi yang sama.
        invalidation_trigger: structured.invalidation_trigger ?? null,
        tech_invalidated: null,
        // Snapshot makro (2026-08-08, diskusi user, lihat _buildMacroSnapshot) — nullable
        // kalau semua sumber cache kosong saat itu, sama fail-open-nya dengan `regime`.
        ...snapshotRevision(snapshotWithReleases, macroCapturedAt),
        // Penanda versi framing prompt CME-vs-COT (2026-08-08, diskusi user — mitigasi
        // "gimana nanti bedain setup sebelum/sesudah reordering ini"). null = framing
        // lama (manual, atau auto tapi pair tanpa data CME); angka = framing baru
        // COT_CME_PROMPT_VERSION AKTIF saat setup ini dibuat. TIDAK sama dengan
        // macro_snapshot.v (itu versi SKEMA data, ini versi LOGIC prompt) — kalau
        // framing-nya direvisi lagi nanti, naikkan angka ini supaya generasi lama/baru
        // tetap bisa dibedakan tanpa nebak dari tanggal `ts`.
        cme_priority_prompt_v: (rrPairSnapshot && isAutoCall) ? COT_CME_PROMPT_VERSION : null,
        // Track 1b (Road to Professional LLM Trader, 2026-08-04, diskusi user):
        // rekam risk_regime SAAT setup dibuat — `autoGuardRegime` sudah dihitung
        // di atas untuk Gate B (nol fetch/panggilan tambahan), tapi cache
        // `risk_regime` (api/risk-regime.js) TTL 5 menit & selalu ditimpa, TIDAK
        // ada arsip historis. Kalau tidak direkam di sini, regime yang berlaku di
        // tanggal setup ini dibuat SULIT direkonstruksi lagi nanti (VIX/MOVE/HY
        // historis publik masih ada, tapi butuh backfill terpisah) — sementara
        // merekamnya sekarang gratis. Dipakai nanti untuk Plan U item #10
        // (`daun_merah_progress.md`, kondisional pada bukti confluence zone
        // regime-dependent) DAN audit apakah bias yang dipilih AI benar-benar
        // konsisten dengan regime (risk_off -> condong safe haven, dst).
        regime: autoGuardRegime,
        // Stempel versi kebijakan auto-entry (2026-08-18, keputusan user pasca-audit
        // menyeluruh) — lihat POLICY_EPOCHS di api/_auto_entry_guard.js untuk daftar
        // lengkap versi + apa yang berubah di tiap versi. Tanpa ini, sampel n>=100
        // yang sedang dikumpulkan tidak bisa dipisahkan per rezim kebijakan (jalur
        // keputusan sudah berubah ±26 kali sejak deploy Plan U). Distempel juga di
        // jalur refine-in-place di bawah — level yang benar-benar live itu lahir dari
        // kebijakan SAAT refine, bukan saat setup pertama dibuat.
        //
        // DIGERBANG `isAutoCall` (bukan distempel ke semua setup): closure ini dipakai
        // BERSAMA oleh setup_log:v1 (manual, payload PUBLIK) dan setup_log_auto:v1
        // (auto). POLICY_EPOCHS seluruhnya bicara soal kebijakan auto-entry — Gate A/B/D
        // bahkan TIDAK PERNAH jalan untuk manual — jadi menempelkan versinya ke entri
        // manual (a) menyesatkan: seolah aturan itu berlaku di sana, dan (b) menyalahi
        // isolasi senyap U-7: field bernuansa eksperimen auto-entry tidak boleh muncul di
        // payload publik. Sengaja DIHILANGKAN SAMA SEKALI untuk manual (spread kondisional),
        // bukan diisi `null` seperti `cme_priority_prompt_v` di atas — U-7 melarang
        // PERUBAHAN payload publik, dan key baru bernilai null tetap perubahan payload.
        // Beda pola dengan tetangganya itu disengaja, bukan kelalaian.
        ...(isAutoCall ? { policy_v: POLICY_VERSION } : {}),
        // AATAS (2026-08-22): jejak keputusan per-step. Pola spread-kondisional yang SAMA
        // dengan policy_v di atas (bukan diisi null untuk manual) — closure ini dipakai
        // bersama setup_log:v1 (payload PUBLIK), dan key baru bernilai null pun tetap
        // perubahan payload publik yang dilarang isolasi senyap U-7.
        // `reasoning_note` WAJIB ikut disimpan walau sudah ada field terstruktur di
        // atasnya: audit yang menemukan pola fade-tren & conflict='waktu' cuma mungkin
        // karena ada teks bebas yang bisa dibaca ulang manusia/AI lain. Skema terstruktur
        // hanya menangkap pertanyaan yang sudah terpikirkan saat skema dibuat.
        ...(isAutoCall ? {
          academy_slot_id: academySlotId,
          academy_shadow: SHADOW_ENABLED ? buildAcademyShadow({
            setup: { ...structured, symbol, label: data.label }, events: aatasCalendarEvents,
            decisionMs: Date.now(), slotId: academySlotId,
          }) : undefined,
          entry_optimization_shadow: SHADOW_ENABLED ? buildEntryOptimizationShadow({
            setup: { ...structured, symbol, label: data.label, ts: createdAt, level_set_at: createdAt },
            marketData: data._entry_optimization_inputs,
            decisionMs: createdAt,
          }) : undefined,
          entry_execution: operationalEntry.CONTRACT,
          strategy_id: structured.strategy_id,
          operational_contract: structured.operational_contract,
          operational_status: structured.operational_contract?.eligible ? 'waiting_rejection' : 'no_trade',
          selected_sl_id: structured.selected_sl_id ?? null,
          selected_tp_id: structured.selected_tp_id ?? null,
          execution_contract: structured.execution_contract ?? null,
          trigger: structured.trigger ?? null,
          trigger_reported: structured.trigger_reported ?? null,
          entry_wait_until: structured.entry_wait_until ?? null,
          regime_check: structured.regime_check ?? null,
          gate_validitas_driver: structured.gate_validitas_driver ?? null,
          gate_risk_management: structured.gate_risk_management ?? null,
          fundamental_bias: structured.fundamental_bias ?? null,
          technical: structured.technical ?? null,
          final_validation: structured.final_validation ?? null,
          checklist_pct: structured.checklist_pct ?? null,
          verdict: structured.verdict ?? null,
          reasoning_note: structured.reasoning_note ?? null,
          reasoning_note_reported: structured.reasoning_note_reported ?? null,
          reasoning_note_truncated: structured.reasoning_note_truncated === true,
          aatas_v: AATAS_PROMPT_VERSION,
        } : {}),
        };
      };
      let needsGateA = false;
      // Gate A (Kritikus) juga menimbang refine-in-place (2026-08-18, lihat catatan lengkap di
      // blok "Skenario Refinemen" di bawah) — level baru di-stage di sini dulu, diterapkan di
      // Fase 2 SETELAH Gate A, bukan langsung ditulis seperti sebelumnya.
      let refineCandidate = null;
      const gotLock = await _acquireLockWithRetry(lockKey);
      if (!gotLock) {
        console.warn(`setup_log write GAGAL PERMANEN setelah retry: lock ${lockKey} sedang dipegang — sinyal AI hilang, tidak tersimpan`);
      } else { try {
        const rawLog = await redisCmd('GET', setupLogKey);
        let log = rawLog ? JSON.parse(rawLog) : [];
        if (!Array.isArray(log)) log = [];
        const dup = log.find(x => x && x.symbol === symbol
          && isLiveExposure(x) // (2026-09-07) posisi yang sudah ditutup dini (close_early) bukan lagi eksposur hidup
          && x.entry_zone === structured.entry_zone && x.sl === structured.sl && x.tp === structured.tp);
        // PLAN U-3 lanjutan (2026-07-20, diskusi user): auto-entry berjadwal (2 slot/hari)
        // bisa numpuk >1 posisi virtual PENDING di symbol yang sama kalau AI ganti level
        // antar-slot (bukan exact-match `dup` di atas) — mencemari statistik n>=100 dengan
        // sampel yang berkorelasi (satu pergerakan harga dihitung sebagai >1 kejadian).
        // Kebijakan HANYA untuk auto (manual TIDAK diubah — tiap klik manual = keputusan
        // sengaja per klik, bukan hasil jadwal): kalau symbol sudah punya posisi OPEN
        // (harga sudah masuk zona entry), skip total — jangan numpuk risk di atas posisi
        // yang sudah live, itu ranahnya Review Posisi (U-5) via trigger berita, bukan
        // auto-replace buta di sini. Kalau cuma ada PENDING lama (belum kena harga sama
        // sekali), batalkan (status:'canceled', TIDAK masuk win-rate manapun — U-1) lalu
        // tetap catat analisa terbaru — supaya pandangan AI yang lebih baru tetap kepakai
        // (bukan di-skip begitu saja), tapi cuma 1 ide aktif per symbol setiap saat.
        let blockedByOpenPosition = false;
        let shouldSaveLog = false;
        if (isAutoCall && !dup) {
          // CELAH DITEMUKAN & DITUTUP (2026-09-07, POLICY_EPOCHS v46): `status` posisi yang
          // sudah ditutup dini oleh AI position review SENGAJA tetap 'open' (ghost U-5a) —
          // guard ini membacanya sebagai posisi live dan membuang DIAM-DIAM semua kandidat
          // baru pair itu (tanpa canceled/counter) sampai ghost kena TP/SL. Kasus nyata
          // EURUSD=X:1788423350010. Lihat isClosedEarly (_auto_entry_guard.js).
          const openSame = log.find(x => x && x.symbol === symbol && x.status === 'open' && !isClosedEarly(x) && !isManagedResolved(x));
          if (openSame) {
            blockedByOpenPosition = true;
          } else {
            const stalePending = log.find(x => x && x.symbol === symbol && x.status === 'pending');
            if (stalePending) {
              if (stalePending.entry_execution !== operationalEntry.CONTRACT || stalePending.policy_v !== POLICY_VERSION || structured.operational_contract?.eligible === false) {
                // Pending legacy tetap memakai kebijakan saat dibuat.
                blockedByOpenPosition = true;
              } else if (stalePending.bias === structured.bias) {
                // Skenario Refinemen (bias searah): STAGE level baru dulu — JANGAN ditulis
                // langsung. BUG DITEMUKAN & DIFIX (2026-08-18, audit lanjutan investigasi SL
                // AUD/NZD): sebelum ini, refine-in-place LANGSUNG menimpa stalePending +
                // `blockedByOpenPosition = true` dipasang di sini — efek sampingnya,
                // `autoGuardConsidered` (baris ~6018) jadi SELALU false untuk refine, artinya
                // Gate A (Kritikus) TIDAK PERNAH kebagian giliran mengaudit level FINAL yang
                // benar-benar live, cuma sempat lihat generasi PERTAMA (kalau itu pun lolos
                // Gate D/B). Sekarang level baru di-stage ke `refineCandidate`, diterapkan di
                // Fase 2 SETELAH Gate A (pola sama persis `buildNewSetupEntry()` untuk
                // kandidat baru) — kalau Kritikus verdict "batalkan", level lama TETAP
                // dipertahankan apa adanya, refine ini dianggap tidak pernah terjadi.
                refineCandidate = {
                  id: stalePending.id,
                  fields: {
                    ...snapshotRevision(snapshotWithReleases, macroCapturedAt, stalePending),
                    entry_zone: structured.entry_zone,
                    sl: structured.sl,
                    tp: structured.tp,
                    rr: structured.risk_reward != null ? structured.risk_reward : stalePending.rr,
                    horizon_days: structured.time_horizon_days != null ? structured.time_horizon_days : stalePending.horizon_days,
                    confidence: structured.confidence != null ? structured.confidence : stalePending.confidence,
                    // Track 1 (2026-08-04): trigger invalidasi ikut diperbarui ke generasi
                    // terbaru, pola sama field lain di blok refine ini — jangan nyimpen
                    // trigger dari generasi pertama yang mungkin sudah tidak relevan.
                    // `tech_invalidated` di-reset (kalaupun sempat kesentuh sebelum refine
                    // ini, itu milik trigger LAMA — thesis baru butuh evaluasi fresh dari nol).
                    invalidation_trigger: structured.invalidation_trigger ?? null,
                    tech_invalidated: null,
                    // Track 1b (2026-08-04): regime ikut diperbarui ke generasi TERBARU —
                    // pola sama field lain di blok refine ini, thesis baru dievaluasi
                    // dengan konteks rezim SAAT refine ini terjadi, bukan snapshot lama.
                    regime: autoGuardRegime,
                    alignment: (structured.conflict && structured.conflict !== 'none')
                      ? 'konflik'
                      : (structured.makro_alignment || null),
                    // PLAN W: field mentah ikut diperbarui ke generasi TERBARU, jangan
                    // sampai nyimpen snapshot conflict dari generasi pertama (bug diam-diam).
                    conflict: structured.conflict ?? null,
                    conflict_note: structured.conflict_note ?? null,
                    makro_alignment: structured.makro_alignment ?? null,
                    makro_alignment_reason: structured.makro_alignment_reason ?? null,
                    // [SISTEM HAKIM] tag pengukuran ikut diperbarui ke generasi terbaru — pola
                    // sama PLAN W di atas, jangan nyimpen snapshot dari generasi pertama.
                    sistem_hakim: sistemHakimEvaluated ? (sistemHakimFired ? 'fired' : (sistemHakimCorrected ? 'corrected' : 'clear')) : null,
                    // Sama seperti buildNewSetupEntry di atas (bug conflict_source jatuh ke
                    // null saat guard aktif pada conflict:'waktu' yang dipertahankan) — fix
                    // sama diterapkan di jalur refine-in-place ini.
                    conflict_source: (conflictForcedBySistemHakim || contradictionGuardFired)
                      ? (conflictForcedBySistemHakim ? 'sistem_hakim' : 'contradiction_guard')
                      : (structured.conflict === 'arah' ? 'ai' : null),
                    model,
                    // (2026-08-18) `commentary` ikut di-stage bareng field lain — dengan ini
                    // otomatis SELALU dari generasi yang benar-benar diterapkan, tidak bisa
                    // basi lagi seperti bug lama.
                    // AATAS v2: jalur auto tidak lagi memproduksi narasi 5 paragraf, jadi
                    // `commentary` di sana selalu null. Fallback `|| stalePending.commentary`
                    // SENGAJA dilewati untuk auto — kalau tidak, narasi generasi LAMA (era v1)
                    // akan menempel permanen di sebelah level baru, persis jejak audit bohong
                    // yang fix 2026-08-18 ini dibuat untuk mencegah. Naratifnya sekarang ada
                    // di `reasoning_note` yang memang ikut diperbarui di bawah.
                    commentary: isAutoCall ? (commentary || null) : (commentary || stalePending.commentary),
                    // BUG DITEMUKAN & DIFIX (2026-07-25, diskusi user soal filled_t < closed_t):
                    // `ts` SENGAJA TIDAK di-reset di sini (lihat catatan lengkap di
                    // `_evaluateSetups`) — `horizon_days` di atas tetap dihitung dari `ts` ASLI
                    // (waktu ide trade ini lahir), bukan waktu refine terakhir.
                    refined_count: (stalePending.refined_count || 0) + 1,
                    // BUG DITEMUKAN & DIFIX (2026-08-28, kasus XAU/USD false-fill): guard v33
                    // (entrySideOk) cuma mengecek level baru ini di sisi harga yang benar
                    // TERHADAP HARGA SAAT REFINE — tapi `_evaluateSetups` tetap scan mundur dari
                    // `ts` ASLI (bisa berhari-hari sebelum level baru ini bahkan ada) untuk
                    // deteksi fill pertama kali. Kalau harga sempat liar menyentuh level itu
                    // SEBELUM refine ini terjadi (kebetulan, bukan hasil pergerakan nyata
                    // setelah level dipasang), setup langsung dianggap 'open' dengan `filled_t`
                    // yang jauh lebih tua dari kapan level itu sendiri lahir — phantom fill
                    // varian baru, guard v33 tidak menutup jalur ini. `level_set_at` dipisah dari
                    // `ts` (yang tetap dipertahankan apa adanya untuk horizon_days) supaya
                    // _evaluateSetups bisa scan HANYA dari saat level YANG BERLAKU SEKARANG
                    // dipasang, bukan dari lahirnya ide pertama.
                    level_set_at: Date.now(),
                    // (2026-08-18) stempel versi kebijakan ikut diperbarui — pola sama
                    // `regime`/`model` di blok ini: level yang benar-benar dipasang lahir
                    // dari aturan main SAAT refine ini, bukan saat generasi pertama.
                    policy_v: POLICY_VERSION,
                    // AATAS: field checklist ikut diperbarui ke generasi TERBARU — pola sama
                    // regime/model/commentary di blok ini. Level yang benar-benar dipasang
                    // lahir dari penilaian checklist SAAT refine, bukan generasi pertama;
                    // menyimpan skor lama di sebelah level baru itu jejak audit yang bohong.
                    entry_execution: operationalEntry.CONTRACT,
                    strategy_id: structured.strategy_id,
                    operational_contract: structured.operational_contract,
                    operational_status: structured.operational_contract?.eligible ? 'waiting_rejection' : 'no_trade',
                    selected_sl_id: structured.selected_sl_id ?? null,
                    selected_tp_id: structured.selected_tp_id ?? null,
                    execution_contract: structured.execution_contract ?? null,
                    trigger: structured.trigger ?? null,
                    trigger_reported: structured.trigger_reported ?? null,
                    entry_wait_until: structured.entry_wait_until ?? null,
                    regime_check: structured.regime_check ?? null,
                    gate_validitas_driver: structured.gate_validitas_driver ?? null,
                    gate_risk_management: structured.gate_risk_management ?? null,
                    fundamental_bias: structured.fundamental_bias ?? null,
                    technical: structured.technical ?? null,
                    final_validation: structured.final_validation ?? null,
                    checklist_pct: structured.checklist_pct ?? null,
                    verdict: structured.verdict ?? null,
                    reasoning_note: structured.reasoning_note ?? null,
                    reasoning_note_reported: structured.reasoning_note_reported ?? null,
                    reasoning_note_truncated: structured.reasoning_note_truncated === true,
                    aatas_v: AATAS_PROMPT_VERSION,
                    academy_slot_id: academySlotId,
                    academy_shadow: SHADOW_ENABLED ? mergeAcademyShadow(stalePending.academy_shadow, buildAcademyShadow({
                      setup: { ...structured, symbol, label: data.label }, events: aatasCalendarEvents,
                      decisionMs: Date.now(), slotId: academySlotId,
                    })) : stalePending.academy_shadow,
                    entry_optimization_shadow: SHADOW_ENABLED ? mergeEntryOptimizationShadow(stalePending.entry_optimization_shadow, buildEntryOptimizationShadow({
                      setup: { ...structured, symbol, label: data.label, ts: stalePending.ts, level_set_at: Date.now() },
                      marketData: data._entry_optimization_inputs,
                      decisionMs: Date.now(),
                    })) : stalePending.entry_optimization_shadow,
                  },
                };
              } else {
                // Skenario Pembalikan Bias (berlawanan): Flip Guard — jika whipsaw (conflict === 'arah'), tahan pending lama
                const isWhipsaw = structured.conflict === 'arah';
                if (isWhipsaw) {
                  blockedByOpenPosition = true;
                } else {
                  stalePending.status = 'canceled';
                  stalePending.label_reason = `digantikan analisa auto-entry bias ${structured.bias} sebelum kena harga`;
                  stalePending.label_by = 'auto';
                  // PLAN U-3 lanjutan (2026-07-24, diskusi user soal "setup bagus keburu
                  // ditarik karena noise"): begitu status jadi 'canceled', _evaluateSetups
                  // BERHENTI mengevaluasi setup ini selamanya (cuma jalan utk pending/open)
                  // — jadi tidak pernah ketahuan apakah flip ini tepat (harga lanjut ke SL
                  // asli) atau salah (harga lanjut ke TP asli, berarti setup yang dibatalkan
                  // sebenarnya benar). Tandai eksplisit + catat waktu pembatalan supaya
                  // _evaluateCanceledGhost bisa lanjut memantau counterfactual-nya di field
                  // TERPISAH (ghost_status/ghost_*) — data mentah/status TIDAK disentuh,
                  // prinsip sama _evaluateManaged (U-5a).
                  stalePending.canceled_reason = 'bias_flip';
                  stalePending.canceled_t = Date.now();
                  // BUG DITEMUKAN & DIFIX (2026-07-29): dulu `shouldSaveLog` TIDAK diset
                  // true di sini — kalau Gate D/B/A di bawah lalu menahan kandidat BARU,
                  // pembatalan stale pending ini (satu-satunya jejak bahwa AI sudah
                  // membalik bias) ikut hilang tanpa pernah tersimpan (silent, tidak ada
                  // warning). Sekarang disimpan segera, terlepas dari nasib kandidat baru.
                  shouldSaveLog = true;
                  _notifyAutoEntryTelegram(stalePending, 'cancel').catch(() => {});
                }
              }
            }
          }
        }
        // Gate B/D (audit celah "kesalahan trader", 2026-07-28, daun_merah_progress.md)
        // — HANYA auto-entry, HANYA kalau lolos guard existing di atas (bukan dup/
        // blockedByOpenPosition). Dicek SEBELUM Gate A (AI Kritikus, 1 AI call) supaya
        // kandidat yang memang bakal ditahan gate murah tidak buang budget AI sia-sia.
        // Semua ambang di sini ADAPTIF per risk_regime (autoGuardRegime) — bukan cutoff
        // statis — sesuai temuan riset (daun_merah_referensi_riset.md §10): filter yang
        // kaku mengurangi frekuensi trade & bisa merusak performa, filter adaptif tidak.
        // (Gate C/regime confidence bar SEMPAT ada, DIHAPUS sesi yang sama — buta arah,
        // lihat api/_auto_entry_guard.js.)
        // Pencatatan ringan (2026-07-28, diminta user pasca-eksekusi gate): counter
        // Redis INCR polos per alasan — cuma FREKUENSI tiap gate nyala, BUKAN apakah
        // gate itu "benar" (kandidat yang ditahan memang bakal SL) atau "noise" (kandidat
        // yang ditahan sebenarnya bakal TP). Untuk itu butuh pola counterfactual seperti
        // `_evaluateCanceledGhost` (bias_flip) — sengaja belum dibuat di sini, itu kerja
        // lebih besar dari "pencatatan ringan". Baca via `redis-keys?key=auto_guard_stats:*`
        // (sudah didaftarkan di KEY_REGISTRY di bawah). Fire-and-forget, gagal tidak pernah
        // menggagalkan alur auto-entry.
        const autoGuardConsidered = isAutoCall && !dup && !blockedByOpenPosition;
        if (autoGuardConsidered) redisCmd('INCR', 'auto_guard_stats:considered').catch(() => {});
        let autoGuardReason = null;
        // Kalimat siap-baca "kenapa gate ini menyala" untuk entri ghost yang disimpan di
        // bawah (2026-08-31) — supaya user bisa memverifikasi sendiri tanpa membaca kode:
        // sebelum ini penjelasan di UI cuma generik ("pair berkorelasi sudah punya posisi
        // searah") sehingga terlihat salah dari sisi user yang mengecek pair yang
        // dibatalkan dan memang tidak menemukan entri ganda di sana.
        let autoGuardDetail = null;
        if (autoGuardConsidered) {
          // Gate E DILONGGARKAN (diskusi user, 2026-08-04, sesi sama dengan audit S277
          // yang membuatnya hard block) — lihat api/_auto_entry_guard.js untuk alasan
          // lengkap (bukti awal cuma 4-5 sampel + sudah ada tighten_sl reaktif berita
          // untuk posisi open). conflict:'waktu' sekarang cuma counter observasi
          // non-blocking; kandidatnya tetap lanjut ke Gate A (AI Kritikus) di bawah,
          // yang sudah lihat kalender event high-impact sama (calAnalyzeBlock) dan bisa
          // veto sendiri lewat critic_veto kalau memang dianggap terlalu berisiko.
          if (isTimingConflictBlocked(structured.conflict)) {
            redisCmd('INCR', 'auto_guard_stats:conflict_waktu_flagged').catch(() => {});
          }
          // (2026-08-10, dicoba lalu DIREVERT sesi sama — diskusi user) Gate keras
          // "makro_conflict" (auto-reject begitu makro_alignment final = "konflik",
          // sebelum Gate A dipanggil sama sekali) sempat ditambahkan di sini, tapi
          // dibatalkan setelah disadari CRITIC_SYSTEM_PROMPT (Gate A/AI Kritikus, di
          // bawah) SUDAH secara eksplisit diminta "fokus konflik makro" sebagai salah
          // satu dari 4 hal yang WAJIB dia timbang, dan setiap makro_alignment/reason
          // SUDAH dikirim ke Gate A sebagai fakta (lihat criticSetupBlock, Fase 2).
          // Gate keras di sini akan MENIMPA keputusan Gate A yang sudah menimbang
          // info yang sama (bukan mengisi kekosongan) — user khawatir ini memperlambat
          // laju entry (preseden Gate E: hard block pernah bikin nol entry hari pertama,
          // dilonggarkan). Kalau nanti mau data frekuensi nyata dulu sebelum
          // keputusan hard-block, tambahkan counter OBSERVASI non-blocking di sini
          // (pola sama conflict_waktu_flagged di atas) — JANGAN langsung set
          // autoGuardReason tanpa data.
          const corrBlock = correlatedExposureBlock({ symbol, bias: structured.bias, positions: log, liveSign: liveCorrSign, nowMs: Date.now() });
          if (corrBlock) {
            autoGuardReason = 'correlation_cap';
            autoGuardDetail = _formatCorrelationBlockDetail(corrBlock);
          }
          // Gate B (drawdown circuit breaker) dinonaktifkan oleh keputusan user
          // 2026-10-02 selama fase pengumpulan data. Riwayat implementasi terakhir:
          // DIAKTIFKAN ULANG 2026-08-22 (POLICY_EPOCHS
          // v30) — nonaktif sejak 2026-08-20 (v29) karena 2 alasan: (1) ambang masih
          // heuristik awal belum dikalibrasi [MASIH BERLAKU, belum dikalibrasi], (2) gate
          // GLOBAL lintas-pair tanpa katup darurat waktu -> risiko macet total kalau
          // rolling-R jatuh di bawah ambang PERSIS saat nol posisi pending/open tersisa
          // (satu-satunya jalan keluar rolling-R membaik adalah entry baru closed profit,
          // tapi entry baru itu sendiri yang diblokir). Alasan (2) DIPERBAIKI di sesi ini:
          // isDrawdownEmergencyValveOpen (_auto_entry_guard.js) — kalau macet (nol
          // pending/open DAN >=3 hari sejak entri real terakhir), izinkan 1 kandidat lolos
          // supaya siklus bisa jalan lagi. Alasan (1) TETAP diterima sadar (sama seperti
          // sebelum dinonaktifkan) — ambang dikalibrasi ulang setelah n>=100.
          if (GATE_B_DRAWDOWN_ENABLED && !autoGuardReason) {
            // AATAS (2026-08-22): jendela drawdown dibatasi ke POPULASI AATAS saja.
            // Kalau kerugian arsitektur LAMA (teknikal-dulu, 12 SL Agustus) ikut dihitung,
            // Gate B praktis menyala sejak menit pertama arsitektur baru hidup — sistem
            // yang justru dibuat untuk memperbaiki kerugian itu tidak akan pernah dapat
            // kesempatan mengeluarkan satu pun trade untuk membuktikan dirinya, dan satu-
            // satunya jalan keluarnya cuma katup darurat 3 hari. Ini konsekuensi langsung
            // dari keputusan user "statistik direset ke populasi AATAS": rem otomatis pun
            // harus mengukur mobil yang sekarang, bukan mobil sebelumnya. Konsekuensi yang
            // diterima sadar: Gate B tidur sampai DRAWDOWN_MIN_SAMPLE setup AATAS closed
            // (persis kondisi awal Plan U dulu), jadi perlindungan drawdown belum aktif di
            // hari-hari pertama.
            const closedForDrawdown = log
              .filter(s => s && (s.status === 'tp' || s.status === 'sl') && _isAatasEpochSetup(s))
              .sort((a, b) => new Date(a.ts) - new Date(b.ts));
            const drawdownCheck = isDrawdownHalted({ closedSetups: closedForDrawdown, regime: autoGuardRegime });
            if (drawdownCheck.halted && !isDrawdownEmergencyValveOpen({ log, nowMs: Date.now() })) {
              autoGuardReason = `drawdown_circuit_breaker(R=${drawdownCheck.rollingR})`;
            }
          }
        }
        // Gate A (AI Kritikus) butuh Gate D/B lolos dulu. KALAU perlu, JANGAN panggil di
        // sini (masih di bawah lock) — serahkan ke Fase 2 di luar lock (lihat komentar
        // BUG DITEMUKAN & DIFIX dekat deklarasi lockKey di atas). Simpan dulu mutasi yang
        // SUDAH pasti (refine/flip-cancel) sebelum lock dilepas, supaya tidak hilang kalau
        // Fase 2 gagal total (mis. proses berhenti di tengah call AI).
        needsGateA = autoGuardConsidered && !autoGuardReason;
        if (needsGateA) {
          if (shouldSaveLog) await persistSetupLog(setupLogKey, log.slice(0, 200));
        } else {
          if (autoGuardReason) {
            blockedByOpenPosition = true; // reuse flag skip existing — setup baru TIDAK disimpan sebagai live
            console.log(`auto-entry ${symbol} ditahan oleh audit-guard: ${autoGuardReason}`);
            // gateKey = token pertama sebelum '(' atau ':' — 'drawdown_circuit_breaker(R=-3)' -> 'drawdown_circuit_breaker'
            const gateKey = autoGuardReason.split(/[(:]/)[0];
            redisCmd('INCR', `auto_guard_stats:${gateKey}`).catch(() => {});
            // Ghost-tracking (2026-08-08, diskusi user): dulu kandidat yang ditahan gate
            // di sini cuma jadi angka counter, levelnya (entry/sl/tp) sudah dihitung penuh
            // tapi langsung dibuang — tidak pernah ketahuan apakah gate-nya benar menahan
            // atau kebetulan buang kandidat yang sebenarnya menang. Direkam sebagai
            // 'canceled' (BUKAN 'pending'/'open' — tidak pernah live, tidak masuk win-rate
            // manapun) dengan canceled_reason:'gate_<gateKey>' supaya _evaluateCanceledGhost
            // (sekarang digeneralisasi, lihat GHOST_TRACKED_CANCEL_REASONS) bisa memantau
            // counterfactual-nya lewat field ghost_* terpisah, pola sama persis bias_flip.
            log.unshift({ ...buildNewSetupEntry(), status: 'canceled', canceled_reason: `gate_${gateKey}`, canceled_detail: autoGuardDetail, canceled_t: Date.now() });
            shouldSaveLog = true;
          }
          // Jalur ini yang dieksekusi manual (isAutoCall false -> autoGuardConsidered
          // selalu false -> needsGateA selalu false) — Gate A tidak pernah menyentuh
          // manual, TIDAK ada perubahan perilaku/latensi untuk manual sama sekali.
          if (!dup && !blockedByOpenPosition) {
            const newEntry = buildNewSetupEntry();
            log.unshift(newEntry);
            shouldSaveLog = true;
            // isAutoCall: cabang ini JUGA dieksekusi manual (lihat komentar di atas) —
            // notifikasi Telegram HANYA untuk auto (setup_log_auto:v1), isolasi U-7.
            if (isAutoCall && newEntry.operational_contract?.eligible) _notifyAutoEntryTelegram(newEntry, 'pending').catch(() => {});
          }
          if (shouldSaveLog) await persistSetupLog(setupLogKey, log.slice(0, 200));
        }
      } catch (e) { console.warn('setup_log write failed (fase 1):', e.message); }
      finally { redisCmd('DEL', lockKey).catch(() => {}); } }

      // Fase 2: Gate A (AI Kritikus) TANPA lock — hanya kalau Fase 1 bilang perlu (selalu
      // false untuk manual). Fact sheet numpang blok yang SUDAH dibangun sebelumnya
      // (fundBlock/rrBlock/trackBlock/calAnalyzeBlock) — TIDAK fetch Redis baru. verdict
      // "batalkan" -> setup tidak disimpan; "tunda"/"lanjut" -> disimpan (AI Kritikus
      // dirancang skeptis-tapi-tidak-memblokir kecuali keberatan fundamental).
      if (needsGateA) {
        let autoGuardReason = null;
        try {
          const criticSetupBlock = [
            `[SETUP YANG DIUSULKAN]`,
            `Pair: ${data.label} | Bias: ${structured.bias || '—'} | Entry: ${structured.entry_zone} | SL: ${structured.sl} | TP: ${structured.tp}${structured.risk_reward ? ` | RR: ${structured.risk_reward}` : ''}`,
            structured.invalidation_condition ? `Invalidation: ${structured.invalidation_condition}` : null,
            // AATAS (2026-08-22): jalur auto tidak lagi memproduksi makro_alignment —
            // Kritikus sekarang menerima ringkasan checklist per-step (dasar keputusan
            // yang sebenarnya) supaya keberatannya bisa menunjuk step mana yang lemah,
            // bukan label yang sudah tidak ada. Baris lama dipertahankan sebagai fallback
            // (mis. kalau suatu saat jalur non-auto memakai blok ini juga).
            isAutoCall ? _formatAatasCriticLine(structured) : null,
            (!isAutoCall && structured.makro_alignment) ? `Makro alignment: ${structured.makro_alignment}${structured.makro_alignment_reason ? ` (${structured.makro_alignment_reason})` : ''}` : null,
            structured.conflict === 'waktu'
              ? `Catatan timing dari analisa awal: ${structured.conflict_note || 'ada event high-impact dekat, dalam rentang horizon skenario ini'} — nilai apakah risikonya cukup serius untuk verdict "batalkan", atau setup ini cukup kuat untuk tetap lanjut (posisi open tetap dilindungi tighten-SL reaktif berita kalau eventnya benar-benar bergerak melawan).`
              : null,
          ].filter(Boolean).join('\n');
          // PLAN AC Tahap 1: Kritikus menerima blok data rilis domestik yang SAMA dengan
          // Call 1 — kalau tidak, dia menilai setup dengan bahan yang lebih sedikit dari
          // pembuatnya. fundReleaseBlock '' untuk jalur manual (tidak pernah sampai sini).
          const criticFactParts = [criticSetupBlock, fundBlock, fundReleaseBlock, rrBlock, trackBlock, calAnalyzeBlock].filter(Boolean);
          // Pool eksperimental (BUKAN 'ai:deepseek'/'deepseek' milik tombol manual
          // publik) — isolasi U-7, sama pola dengan AI_BUDGET_DEEPSEEK_KEY di ohlcv_analyze.
          const critic = await _runCriticVerdict(criticFactParts.join('\n\n') + CRITIC_JSON_INSTRUCTION, {
            cbKey: 'ai:deepseek:experimental', budgetKey: 'deepseek_experimental',
            descriptiveTrackRecord: true,
          });
          if (critic.verdict === 'batalkan') {
            autoGuardReason = `critic_veto${critic.objections?.[0]?.reason ? ':' + critic.objections[0].reason.slice(0, 80) : ''}`;
          }
        } catch (e) { console.warn('auto-entry Gate A (AI Kritikus) gagal, fail-open (tetap simpan setup):', e.message); }

        // Re-acquire lock BARU + baca ULANG state segar — state bisa berubah selama Gate A
        // mikir (puluhan detik): symbol yang sama bisa sudah dapat posisi open/dup baru
        // dari proses lain. Kalau begitu, buang keputusan ini daripada menimpa buta (pola
        // sama persis positionReviewHandler, lihat komentar `race_detected`).
        const gotLock2 = await _acquireLockWithRetry(lockKey);
        if (!gotLock2) {
          console.warn(`setup_log write (pasca Gate A) GAGAL PERMANEN: lock ${lockKey} sedang dipegang — sinyal AI hilang, tidak tersimpan`);
        } else { try {
          const rawLog2 = await redisCmd('GET', setupLogKey);
          let log2 = rawLog2 ? JSON.parse(rawLog2) : [];
          if (!Array.isArray(log2)) log2 = [];
          const dup2 = log2.find(x => x && x.symbol === symbol
            && isLiveExposure(x)
            && x.entry_zone === structured.entry_zone && x.sl === structured.sl && x.tp === structured.tp);
          const openNow = log2.find(x => x && x.symbol === symbol && x.status === 'open' && !isClosedEarly(x) && !isManagedResolved(x));
          // Refine-in-place (2026-08-18) — cabang TERPISAH dari alur buildNewSetupEntry() di
          // bawah, karena target-nya entry LAMA (dicari via id), bukan entry baru. Race guard
          // sama semangatnya dengan dup2/openNow: kalau di antara Gate A mikir posisi ini sudah
          // berubah status (terisi/di-cancel proses lain), buang staged fields daripada menimpa
          // buta. Verdict "batalkan" -> level lama dipertahankan APA ADANYA, refine dianggap
          // tidak pernah terjadi (BUKAN membatalkan posisi pending-nya sendiri).
          if (refineCandidate) {
            const target = log2.find(x => x && x.id === refineCandidate.id && x.status === 'pending');
            if (!target) {
              console.log(`auto-entry ${symbol}: state berubah selama Gate A berjalan (race_detected, refine) — staged fields dibuang`);
            } else if (autoGuardReason) {
              console.log(`auto-entry ${symbol} refine ditahan oleh Gate A (Kritikus): ${autoGuardReason} — level lama dipertahankan`);
              const gateKey = autoGuardReason.split(/[(:]/)[0];
              redisCmd('INCR', `auto_guard_stats:${gateKey}_refine`).catch(() => {});
            } else {
              Object.assign(target, refineCandidate.fields);
              redisCmd('INCR', 'auto_guard_stats:saved_refine').catch(() => {});
              await persistSetupLog(setupLogKey, log2.slice(0, 200));
              if (target.operational_contract?.eligible) _notifyAutoEntryTelegram(target, 'pending', { refined: true }).catch(() => {});
            }
          } else if (dup2 || openNow) {
            console.log(`auto-entry ${symbol}: state berubah selama Gate A berjalan (race_detected) — dibuang, tidak ditulis dobel`);
          } else if (autoGuardReason) {
            console.log(`auto-entry ${symbol} ditahan oleh audit-guard: ${autoGuardReason}`);
            const gateKey = autoGuardReason.split(/[(:]/)[0];
            redisCmd('INCR', `auto_guard_stats:${gateKey}`).catch(() => {});
            // Ghost-tracking critic_veto (2026-08-08) — pola sama Gate D/B di Fase 1 di
            // atas, lihat komentar lengkap di sana. log2 di sini sudah dibaca ULANG segar
            // pasca Gate A (bukan `log` Fase 1 yang mungkin sudah basi).
            log2.unshift({ ...buildNewSetupEntry(), status: 'canceled', canceled_reason: `gate_${gateKey}`, canceled_t: Date.now() });
            await persistSetupLog(setupLogKey, log2.slice(0, 200));
          } else {
            redisCmd('INCR', 'auto_guard_stats:saved').catch(() => {});
            const newEntry2 = buildNewSetupEntry();
            log2.unshift(newEntry2);
            await persistSetupLog(setupLogKey, log2.slice(0, 200));
            if (newEntry2.operational_contract?.eligible) _notifyAutoEntryTelegram(newEntry2, 'pending').catch(() => {});
          }
        } catch (e) { console.warn('setup_log write failed (fase 2):', e.message); }
        finally { redisCmd('DEL', lockKey).catch(() => {}); } }
      }
    }
    return res.status(200).json({
      ...resultPayload,
      test_deepseek: testDeepseekOnly || undefined,
      deepseek_error: testDeepseekOnly ? deepseekError : undefined,
      deepseek_elapsed_ms: testDeepseekOnly ? deepseekElapsedMs : undefined,
    });
  } catch(e) {
    return res.status(500).json({ error: e.message });
  }
}

// ── AI Kritikus — tombol "UJI KELEMAHAN" (Plan I item 3, session 180) ─────────
// Decision Critic hemat: BUKAN otomatis tiap analisa (beda dari Plan H penuh),
// tombol terpisah yang user tekan saat serius mau entry. Numpang admin.js
// (?action=ohlcv_critic), BUKAN function baru (Vercel Hobby 12/12 penuh).
// Fact sheet 100% deterministik dari Redis yang sudah ada (cb_bias, cot_cache_v2,
// risk_regime, retail_sentiment_cache, rr_cache_v2, calendar_v1, setup_log:v1) —
// TIDAK ada fetch eksternal baru, cuma 1 AI call (DeepSeek v4-flash — SambaNova akun 1,
// primary lama di sini, diputus kontrak 2026-08-12; Groq diputus lebih dulu 2026-07-25).
//
// [2026-07-28] Diekstrak jadi _runCriticVerdict (audit celah "kesalahan trader"
// Plan U — daun_merah_progress.md): sebelumnya AI Kritikus HANYA dipanggil manual
// via tombol ini, TIDAK PERNAH menyentuh jalur auto-entry (`isAutoCall`) — padahal
// ini satu-satunya alat anti-confirmation-bias yang sudah ada. Fungsi ini sekarang
// dipakai DUA jalur: handler manual di bawah (fact sheet dari Redis) DAN Gate A
// auto-entry di ohlcvAnalyzeHandler (fact sheet dari data yang SUDAH ada di memori
// saat itu, tanpa fetch Redis tambahan — lihat pemanggilnya).
const CRITIC_SYSTEM_PROMPT = 'Kamu auditor risiko trading yang skeptis. Setup yang diusulkan Senior Trader + fakta pasar terlampir adalah FAKTA, bukan tebakan. Tugasmu SATU-SATUNYA: cari alasan kenapa trade ini TIDAK layak diambil SEKARANG — fokus konflik makro, ancaman rilis kalender terdekat, crowded positioning (retail/COT), dan win-rate historis kalau tersedia. Maksimal 3 keberatan, masing-masing WAJIB mengutip angka/fakta KONKRET dari data terlampir — keberatan generik tanpa angka DILARANG. Kalau memang tidak ada keberatan berarti (data mendukung, tidak ada event dekat, positioning tidak ekstrem), verdict WAJIB "lanjut" dengan objections kosong — JANGAN mengarang risiko yang tidak ada di data. verdict: "lanjut" (tidak ada keberatan berarti) / "tunda" (ada keberatan tapi bisa dilewati dengan menunggu) / "batalkan" (keberatan fundamental terhadap tesis itu sendiri). Bahasa Indonesia.';
const CRITIC_JSON_INSTRUCTION = '\n\nBalas HANYA satu objek JSON valid (tanpa markdown fence, tanpa teks lain) persis format ini: {"objections":[{"severity":"tinggi","reason":"..."}],"verdict":"lanjut"}. Maksimal 3 objections. Kalau tidak ada keberatan berarti, objections HARUS array kosong [] dan verdict "lanjut".';

// cbKey/budgetKey berbeda untuk pemanggil auto-entry (Gate A, isExperimental) vs
// manual (tombol "UJI KELEMAHAN") — BUG POLA SAMA yang sudah pernah ditemukan &
// difix untuk deepseek_experimental (S218 audit, lihat komentar DEFAULT_LIMITS
// _ai_guard.js): kalau dua pool dibiarkan sama, auto-entry & manual rebutan kuota
// harian yang sama, dan outage/limit salah satu bisa mentrip circuit yang satunya.
// SambaNova akun 1 (primary lama di sini) diputus kontrak 2026-08-12 — DeepSeek
// v4-flash sekarang satu-satunya provider (lihat daun_merah_vendor.md).
async function _runCriticVerdict(userMsg, {
  cbKey = 'ai:deepseek', budgetKey = 'deepseek',
  descriptiveTrackRecord = false,
} = {}) {
  const criticSystemPrompt = descriptiveTrackRecord
    ? `${CRITIC_SYSTEM_PROMPT.replace('Setup yang diusulkan Senior Trader + fakta pasar terlampir adalah FAKTA, bukan tebakan.', 'Setup analis harus diuji terhadap bukti pasar terlampir; keputusan analis bukan fakta yang kebal koreksi.')} ${professionalPrompt('critic')} Khusus track record gabungan yang terlampir: perlakukan sebagai statistik deskriptif mentah lintas sumber, versi kebijakan, dan arah. DILARANG memberi verdict tunda/batalkan atau meminta trigger/skor/gate diperketat maupun dilonggarkan hanya karena win rate tersebut; keberatan harus ditopang fakta setup sekarang atau data risiko lain.`
    : CRITIC_SYSTEM_PROMPT;
  const messages = [
    { role: 'system', content: criticSystemPrompt },
    { role: 'user', content: userMsg },
  ];
  const DEEPSEEK_KEY = getDeepSeekApiKey();
  let rawText = null, model = null;

  if (DEEPSEEK_KEY && await cb.canCall(cbKey)) {
    try {
      if (!await allowAiCall(budgetKey)) throw new Error('AI daily budget exceeded');
      const r = await fetch(getDeepSeekUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${DEEPSEEK_KEY}` },
        body: JSON.stringify({ model: 'deepseek-v4-flash', messages, max_tokens: 600, temperature: 0, thinking: { type: 'disabled' } }),
        signal: AbortSignal.timeout(25000),
      });
      if (r.ok) {
        const j = await r.json(); rawText = j.choices?.[0]?.message?.content?.trim() || null; model = 'deepseek-v4-flash';
        if (rawText) await cb.onSuccess(cbKey);
        else throw new Error('Empty response');
      } else {
        const errJ = await r.json().catch(() => ({}));
        throw new Error(r.status === 402 ? 'HTTP402_insufficient_balance' : (errJ?.error?.message || `HTTP ${r.status}`));
      }
    } catch(e) { console.warn('_runCriticVerdict DeepSeek failed:', e.message); await cb.onFailure(cbKey); }
  } else if (!rawText && DEEPSEEK_KEY) { console.log('_runCriticVerdict: DeepSeek circuit OPEN/budget habis'); }

  if (!rawText) {
    return { verdict: null, objections: null, model: null, raw: null, error: 'AI Kritikus tidak tersedia (DeepSeek gagal/limit habis) — coba lagi nanti.' };
  }

  let objections = null, verdict = null;
  try {
    const jsonStart = rawText.indexOf('{');
    const jsonEnd   = rawText.lastIndexOf('}');
    const cleaned   = jsonStart !== -1 && jsonEnd !== -1 ? rawText.slice(jsonStart, jsonEnd + 1) : rawText;
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed.objections)) {
      objections = parsed.objections
        .filter(o => o && typeof o.reason === 'string' && o.reason.trim())
        .slice(0, 3)
        .map(o => ({ severity: o.severity === 'tinggi' ? 'tinggi' : 'sedang', reason: o.reason.trim() }));
    }
    verdict = ['lanjut', 'tunda', 'batalkan'].includes(parsed.verdict) ? parsed.verdict : (objections?.length ? 'tunda' : 'lanjut');
  } catch (e) {
    console.warn('_runCriticVerdict: JSON parse gagal, fallback raw text:', e.message);
  }

  return { verdict, objections, model, raw: objections === null ? rawText : undefined, error: null };
}

async function ohlcvCriticHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const symbol = req.query.symbol || req.body?.symbol;
  if (!symbol) return res.status(400).json({ error: 'symbol required' });
  const label = req.query.label || req.body?.label
    || Object.entries(OHLCV_PAIR_SYMBOL_MAP).find(([, s]) => s === symbol)?.[0]
    || symbol;

  // WAJIB sudah ada analisa dengan setup lengkap — JANGAN analisa ulang di sini,
  // kritikus cuma mengaudit keputusan yang SUDAH ada, bukan bikin keputusan baru.
  let analysis = null;
  try {
    const raw = await redisCmd('GET', `ohlcv_analysis:${symbol}`);
    if (raw) analysis = JSON.parse(raw);
  } catch (e) { /* treat as missing — fall through ke pesan error di bawah */ }

  const st = analysis?.structured;
  if (!st || !st.entry_zone || !st.sl || !st.tp) {
    return res.status(200).json({ error: 'Belum ada setup untuk dikritik — jalankan Analisa AI dulu.' });
  }

  const isXau = symbol === 'GC=F';

  // Fact sheet ringkas — tiap blok independen try/catch (kegagalan satu cache
  // tidak boleh mengosongkan blok lain), sama pola dengan ohlcvAnalyzeHandler.
  let fundBlock = '', rrBlock = '', trackBlock = '', calBlock = '';
  const [rawBias, rawCot, rawRisk, rawRetail, rawRR, rawCal, rawLog, rawSnap, rawRY] = await Promise.all([
    redisCmd('GET', 'cb_bias').catch(() => null),
    redisCmd('GET', 'cot_cache_v2').catch(() => null),
    redisCmd('GET', 'risk_regime').catch(() => null),
    redisCmd('GET', 'retail_sentiment_cache').catch(() => null),
    redisCmd('GET', 'rr_cache_v2').catch(() => null),
    redisCmd('GET', 'calendar_v1').catch(() => null),
    redisCmd('GET', 'setup_log:v1').catch(() => null),
    redisCmd('GET', 'daily_snapshot').catch(() => null),
    redisCmd('GET', 'real_yields').catch(() => null),
  ]);
  // (2026-08-08) rawRR sudah di-fetch paralel di atas — parse sekali di sini. Handler
  // ini ("UJI KELEMAHAN") 100% manual/publik, TIDAK PERNAH dipanggil dari pipeline
  // auto-entry (Gate A auto-entry pakai _runCriticVerdict langsung di dalam
  // ohlcvAnalyzeHandler, bukan lewat endpoint ini) — jadi framing CME-diprioritaskan
  // SENGAJA tidak diaktifkan di sini (hasCmeData/prioritized tidak di-set, default
  // false), konsisten dengan karantina isolasi Plan U/U-7 di ohlcvAnalyzeHandler.
  let rrPairForCritic = null;
  try { rrPairForCritic = rawRR ? JSON.parse(rawRR)?.pairs?.[label] || null : null; } catch (e) { /* opsional */ }
  try {
    fundBlock = _formatFundamentalBlock({
      label, isXau,
      cbBias: rawBias ? JSON.parse(rawBias) : null,
      cot:    rawCot  ? JSON.parse(rawCot)  : null,
      risk:   rawRisk ? JSON.parse(rawRisk) : null,
      retail: rawRetail ? JSON.parse(rawRetail) : null,
      drivers: _extractMacroDrivers(rawSnap, rawRY),
      nowMs:  Date.now(),
    });
  } catch (e) { /* opsional */ }
  try {
    if (rrPairForCritic) rrBlock = _formatOptionsSentimentBlock(rrPairForCritic);
  } catch (e) { /* opsional */ }
  try {
    if (rawLog) {
      const log = JSON.parse(rawLog);
      trackBlock = _formatTrackRecordBlock(Array.isArray(log) ? log : [], symbol);
    }
  } catch (e) { /* opsional */ }
  try {
    if (rawCal) {
      const cal = JSON.parse(rawCal);
      const legs = String(label).toUpperCase().split('/').map(s => s.trim()).filter(Boolean);
      const now = Date.now();
      const upcoming = (cal.events || [])
        .filter(e => legs.includes(e.currency))
        .map(e => ({ ...e, _ms: _calEventMsWib(e.date, e.time_wib) }))
        .filter(e => e._ms != null && e._ms > now && e._ms - now <= 24 * 3600 * 1000)
        .sort((a, b) => a._ms - b._ms);
      if (upcoming.length > 0) {
        calBlock = '[KALENDER <24 JAM untuk pair ini]\n' + upcoming
          .map(e => `- ${e.event} (${e.currency}, impact ${e.impact}) dalam ${((e._ms - now) / 3600000).toFixed(1)} jam`)
          .join('\n');
      }
    }
  } catch (e) { /* opsional */ }

  const ageMin = analysis.loaded_at ? Math.round((Date.now() - new Date(analysis.loaded_at).getTime()) / 60000) : null;
  const setupBlock = [
    `[SETUP YANG DIUSULKAN]`,
    `Pair: ${label} | Bias: ${st.bias || '—'} | Entry: ${st.entry_zone} | SL: ${st.sl} | TP: ${st.tp}${st.risk_reward ? ` | RR: ${st.risk_reward}` : ''}`,
    `Trigger: ${st.trigger || '—'}`,
    st.invalidation_condition ? `Invalidation: ${st.invalidation_condition}` : null,
    st.makro_alignment ? `Makro alignment: ${st.makro_alignment}${st.makro_alignment_reason ? ` (${st.makro_alignment_reason})` : ''}` : null,
    ageMin != null ? `Analisa ini dibuat ${ageMin} menit lalu — kalau sudah lama, harga bisa sudah bergerak jauh dari saat analisa dibuat.` : null,
  ].filter(Boolean).join('\n');

  const factParts = [setupBlock, fundBlock, rrBlock, trackBlock, calBlock].filter(Boolean);
  const userMsg = factParts.join('\n\n') + CRITIC_JSON_INSTRUCTION;

  const { verdict, objections, model, raw, error } = await _runCriticVerdict(userMsg);
  if (error) return res.status(200).json({ error });

  return res.status(200).json({
    objections, verdict, model,
    raw, // fallback tampilan mentah kalau parse gagal
    symbol, label,
    generated_at: new Date().toISOString(),
  });
}

// ── Pre-Entry Check — tombol "Pre-Entry Check" (Plan R, session 186 lanjutan) ────
// Auto-tick semua item deterministik sudah selesai CLIENT-SIDE (ckAutoTick/
// ckAutoTickFromAnalisa di index.html, lihat R-0/R-1) — endpoint ini HANYA menilai
// sisa item discretionary + mencari kontradiksi antar item yang sudah FAKTA (auto-tick).
// Pola SAMA dengan ohlcv_critic (AI Kritikus) di atas: SATU AI call, fact sheet
// deterministik dikirim client (bukan fetch ulang dari Redis — checklist state cuma
// hidup di localStorage per-device, lihat catatan "tidak ikut ter-sync" di PETUNJUK).
// DeepSeek v4-flash primary/satu-satunya (Plan O sudah promosi jadi primary produksi;
// SambaNova akun 1, fallback lama di sini, diputus kontrak 2026-08-12). GARIS KERAS
// (Plan R): verdict = konteks keputusan, BUKAN auto-entry — user
// tetap yang menekan tombol entry sendiri, tidak ada eksekusi otomatis apa pun di sini.
async function preEntryCheckHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const pair = req.body?.pair;
  const playbook = req.body?.playbook;
  let items = req.body?.items;
  if (!pair || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'pair dan items diperlukan' });
  }

  // Input klien di-cap defensif (sama pola dengan ohlcvAnalyzeHandler.ringkasanContext):
  // body adalah input publik, jangan biarkan array/string raksasa menggelembungkan prompt.
  items = items.slice(0, 80).map(it => ({
    label: String(it?.label || '').slice(0, 200),
    status: it?.status === 'tick' ? 'tick' : it?.status === 'block' ? 'block' : it?.checked ? 'checked' : 'unchecked',
    evidence: it?.evidence ? String(it.evidence).slice(0, 300) : null,
  }));

  const STATUS_TAG = { tick: '[FAKTA-TERPENUHI]', block: '[FAKTA-TIDAK TERPENUHI]', checked: '[MANUAL-DICENTANG]', unchecked: '[MANUAL-KOSONG]' };
  const factLines = items.map(it => `${STATUS_TAG[it.status]} ${it.label}${it.evidence ? ` — ${it.evidence}` : ''}`);
  const userMsg = `Playbook: ${String(playbook || '-').slice(0, 60)} | Pair: ${String(pair).slice(0, 20)}\n\n` +
    factLines.join('\n') +
    '\n\nBalas HANYA satu objek JSON valid (tanpa markdown fence, tanpa teks lain) persis format ini: {"verdict":"LAYAK","failed_items":[{"item":"...","alasan":"..."}],"catatan":"..."}. verdict HARUS persis "LAYAK" atau "TIDAK_LAYAK". failed_items maksimal 5, HANYA untuk item [MANUAL-KOSONG] yang menurutmu genuinely belum terpenuhi ATAU kontradiksi nyata yang kamu temukan antar item [FAKTA-*] — JANGAN mengarang alasan untuk item yang sudah [FAKTA-TERPENUHI]. catatan maksimal 2 kalimat.';

  const messages = [
    { role: 'system', content: 'Kamu auditor pre-entry checklist trading yang skeptis dan teliti. Item bertag [FAKTA-*] SUDAH diverifikasi deterministik dari data pasar real-time — JANGAN meragukan atau membantahnya, tugasmu HANYA: (1) menilai item [MANUAL-KOSONG] apakah genuinely masih kosong atau sebenarnya bisa disimpulkan dari fakta lain di atas, (2) mencari KONTRADIKSI LOGIS antar item [FAKTA-*] (misal satu bilang market trending, satu lagi bilang ranging — dua-duanya tidak boleh benar sekaligus). verdict "LAYAK" HANYA kalau tidak ada gate/section wajib yang gagal dan tidak ada kontradiksi berarti; "TIDAK_LAYAK" kalau ada. JANGAN sycophant — setup dengan banyak item [MANUAL-KOSONG] penting atau kontradiksi jelas HARUS dinilai TIDAK_LAYAK meski user berharap sebaliknya. Bahasa Indonesia.' },
    { role: 'user', content: userMsg },
  ];

  const DEEPSEEK_KEY  = getDeepSeekApiKey();
  let rawText = null, model = null;

  // Primary/satu-satunya: DeepSeek v4-flash — 1 call/klik masuk pool 'deepseek' di _ai_guard.js
  // (limit harian 50, dibagi bersama Ringkasan/Analisa — lihat CB_DEEPSEEK market-digest.js).
  if (DEEPSEEK_KEY && await cb.canCall('ai:deepseek')) {
    try {
      if (!await allowAiCall('deepseek')) throw new Error('AI daily budget exceeded');
      const r = await fetch(getDeepSeekUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${DEEPSEEK_KEY}` },
        body: JSON.stringify({ model: 'deepseek-v4-flash', messages, max_tokens: 700, temperature: 0, response_format: { type: 'json_object' }, thinking: { type: 'disabled' } }),
        signal: AbortSignal.timeout(20000),
      });
      if (r.ok) {
        const j = await r.json(); rawText = j.choices?.[0]?.message?.content?.trim() || null; model = 'deepseek-v4-flash';
        if (rawText) await cb.onSuccess('ai:deepseek');
        else throw new Error('Empty response');
      } else {
        const errJ = await r.json().catch(() => ({}));
        throw new Error(r.status === 402 ? 'HTTP402_insufficient_balance' : (errJ?.error?.message || `HTTP ${r.status}`));
      }
    } catch(e) { console.warn('pre_entry_check DeepSeek failed:', e.message); await cb.onFailure('ai:deepseek'); }
  } else if (DEEPSEEK_KEY) { console.log('pre_entry_check: DeepSeek circuit OPEN'); }

  if (!rawText) {
    // R-3 fallback (Plan R): AI tidak tersedia → client tampilkan hasil deterministik
    // saja (skor + item tercentang), fitur tetap berguna tanpa AI — bukan fitur mati.
    return res.status(200).json({ error: 'ai_unavailable', verdict: null, failed_items: null, catatan: null });
  }

  let verdict = null, failedItems = null, catatan = null;
  try {
    const jsonStart = rawText.indexOf('{');
    const jsonEnd   = rawText.lastIndexOf('}');
    const cleaned   = jsonStart !== -1 && jsonEnd !== -1 ? rawText.slice(jsonStart, jsonEnd + 1) : rawText;
    const parsed = JSON.parse(cleaned);
    verdict = ['LAYAK', 'TIDAK_LAYAK'].includes(parsed.verdict) ? parsed.verdict : null;
    if (Array.isArray(parsed.failed_items)) {
      failedItems = parsed.failed_items
        .filter(f => f && typeof f.alasan === 'string' && f.alasan.trim())
        .slice(0, 5)
        .map(f => ({ item: String(f.item || '').slice(0, 200), alasan: String(f.alasan).trim().slice(0, 300) }));
    }
    catatan = typeof parsed.catatan === 'string' ? parsed.catatan.trim().slice(0, 400) : null;
    if (!verdict) verdict = (failedItems && failedItems.length > 0) ? 'TIDAK_LAYAK' : 'LAYAK';
  } catch(e) {
    console.warn('pre_entry_check: JSON parse gagal:', e.message);
    return res.status(200).json({ error: 'parse_failed', verdict: null, failed_items: null, catatan: null, raw: rawText, model });
  }

  return res.status(200).json({
    verdict, failed_items: failedItems, catatan, model,
    pair, generated_at: new Date().toISOString(),
  });
}

async function ohlcvDashboardHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const pairs = await Promise.all(
      OHLCV_DASHBOARD_PAIRS.map(async ({ symbol, label }) => {
        try {
          const [raw, rawSource] = await Promise.all([
            redisCmd('GET', `ohlcv:${symbol}:1h`),
            redisCmd('GET', `ohlcv:${symbol}:source`),
          ]);
          let c = parseOhlcvCache(raw, `ohlcv:${symbol}:1h`, true);
          let displayOnly = false;
          // Konsumen dashboard adalah tampilan publik yang sama dengan kartu
          // Analisa. Saat snapshot Deriv kosong, pakai cache display-only yang
          // terpisah; hasil ini tidak pernah ditulis ke cache evaluator.
          if (!Array.isArray(c) || c.length < 6) {
            try {
              const fallback = await getDisplayFallbackCandles(symbol, '1h');
              if (Array.isArray(fallback) && fallback.length >= 6) {
                c = fallback;
                displayOnly = true;
              }
            } catch (e) { /* chip tetap unavailable bila display fallback gagal */ }
          }
          if (!Array.isArray(c) || c.length < 6) return { symbol, label, available: false };
          const isXau = symbol === 'GC=F';
          const isJpy = symbol.includes('JPY');
          const dec   = isXau ? 2 : isJpy ? 3 : 5;
          const c120  = c.slice(-120);
          const c24   = c.slice(-24);
          const curr  = +c120[c120.length - 1].c.toFixed(dec);
          const chg   = +((c120[c120.length - 1].c - c120[0].o) / c120[0].o * 100).toFixed(2);
          const older = c120.slice(0, Math.max(1, c120.length - 24));
          const avgO  = older.reduce((s, x) => s + x.c, 0) / older.length;
          const avgN  = c24.reduce((s, x) => s + x.c, 0) / c24.length;
          const t     = (avgN - avgO) / avgO * 100;
          const trend = t > 0.08 ? 'Uptrend' : t < -0.08 ? 'Downtrend' : 'Sideways';
          // M1: source diagnostik — 'yahoo' (default) atau 'twelvedata' (fallback aktif).
          let source1h = 'yahoo';
          try { source1h = (rawSource && JSON.parse(rawSource)['1h']) || 'yahoo'; } catch(e) {}
          if (displayOnly) source1h = 'Twelve Data (tampilan)';
          return { symbol, label, available: true, trend, current: curr, change_pct: chg, dec, source: source1h, display_only: displayOnly };
        } catch(e) {
          return { symbol, label, available: false };
        }
      })
    );
    return res.status(200).json({ pairs, fetched_at: new Date().toISOString() });
  } catch(e) {
    return res.status(500).json({ error: e.message });
  }
}

const SMART_BIAS_CACHE_KEY = 'smart_bias:v9';
const SMART_BIAS_TTL_SECS = 15 * 60;

function _parseJsonValue(raw, fallback) {
  if (raw == null) return fallback;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (e) { return fallback; }
}

function _parseNewsHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(item => _parseJsonValue(item, null)).filter(Boolean);
}

function _parseModelJson(rawText) {
  const text = String(rawText || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('model_json_missing');
  return JSON.parse(text.slice(start, end + 1));
}

async function statsNzCoreHandler(req,res) {
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Cache-Control','no-cache');
  if(req.method==='OPTIONS')return res.status(204).end();
  if(req.query.mode!=='sync')return res.status(200).json({snapshot:await statsNzCore.getSnapshot(redisCmd)});
  const secret=req.headers['x-cron-secret']||req.headers['x-admin-secret']||'';
  if(!process.env.CRON_SECRET||!safeEqual(secret,process.env.CRON_SECRET))return res.status(401).json({error:'Unauthorized'});
  try {
    const result=await statsNzCore.sync(redisCmd);
    if(result.updated)await redisCmd('DEL',SMART_BIAS_CACHE_KEY);
    return res.status(200).json(result);
  }catch(error){console.warn('statsnz core:',error.message);return res.status(502).json({error:error.message});}
}

async function fsoCoreHandler(req,res) {
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Cache-Control','no-cache');
  if(req.method==='OPTIONS')return res.status(204).end();
  if(req.query.mode!=='sync')return res.status(200).json({snapshot:await fsoCore.getSnapshot(redisCmd)});
  const secret=req.headers['x-cron-secret']||req.headers['x-admin-secret']||'';
  if(!process.env.CRON_SECRET||!safeEqual(secret,process.env.CRON_SECRET))return res.status(401).json({error:'Unauthorized'});
  try{const result=await fsoCore.sync(redisCmd);if(result.updated)await redisCmd('DEL',SMART_BIAS_CACHE_KEY);return res.status(200).json(result);}
  catch(error){console.warn('fso core:',error.message);return res.status(502).json({error:error.message});}
}

async function institutionViewsHandler(req,res) {
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Cache-Control','no-cache');
  if(req.method==='OPTIONS')return res.status(204).end();
  let snapshots=_parseJsonValue(await redisCmd('GET',institutionViews.KEY).catch(()=>null),[]);
  if(!Array.isArray(snapshots))snapshots=[];
  const report=()=>({schema_version:3,sources:institutionViews.SOURCES.map(s=>s.institution),
    attribution:institutionViews.ATTRIBUTION,processed_reports:snapshots.length,
    columns:institutionViews.CURRENCIES.map(currency=>({currency,...institutionViews.buildInstitutionColumn(currency,snapshots)}))});
  if(req.query.mode!=='sync')return res.status(200).json(report());
  // Only the authenticated scheduler can cause a model call. Dashboard reads
  // never fetch a bank article or trigger paid extraction.
  const secret=req.headers['x-cron-secret']||req.headers['x-admin-secret']||'';
  if(!process.env.CRON_SECRET || !safeEqual(secret,process.env.CRON_SECRET))return res.status(401).json({error:'Unauthorized'});
  const source=req.query.source||'ING';
  if(!institutionViews.SOURCES.some(s=>s.institution===source))return res.status(400).json({error:'institution_not_enabled'});
  const lockToken=require('node:crypto').randomUUID();
  const lock=await redisCmd('SET','lock:institution_views',lockToken,'NX','EX',58);
  if(lock!=='OK')return res.status(200).json({...report(),skipped:'sync_locked'});
  let attemptKey=null;
  try {
    // Re-read under the shared lock: concurrent bank syncs must not overwrite
    // snapshots written since this request's initial cache read.
    snapshots=_parseJsonValue(await redisCmd('GET',institutionViews.KEY).catch(()=>null),[]);
    if(!Array.isArray(snapshots))snapshots=[];
    const articles=await institutionViews.fetchRecent(fetch,Date.now(),source);
    const pending=articles.filter(a=>!snapshots.some(s=>s.url===a.url&&s.content_hash===a.content_hash&&s.extractor_version===institutionViews.VERSION));
    if(!pending.length)return res.status(200).json({...report(),skipped:'unchanged'});
    const modelPending=pending.filter(institutionViews.hasWeeklyContext);
    let parsed=[],ai={model:null};
    if(modelPending.length){
      const batchHash=require('node:crypto').createHash('sha256').update(JSON.stringify(modelPending.map(a=>[a.url,a.content_hash]))).digest('hex');
      const cooldown='institution_views:attempt:'+institutionViews.VERSION+':'+source+':'+batchHash;
      attemptKey=cooldown;
      if(await redisCmd('GET',cooldown))return res.status(200).json({...report(),skipped:'retry_cooldown'});
      await redisCmd('SET',cooldown,'1','EX',21600);
      ai=await _callDeepSeekAnalyze(institutionViews.extractionBatchPrompt(modelPending),{
        maxTokens:5000,timeoutMs:25000,cbKey:resolveDeepSeekCircuit('ai:deepseek:institutions'),
        budgetKey:'deepseek_institutions',modelName:'deepseek-v4-flash',tag:'institution_views',
      });
      if(!ai.rawText || ai.truncated)throw Error(ai.error||'extraction_incomplete');
      parsed=institutionViews.validateBatch(_parseModelJson(ai.rawText),modelPending);
    }
    parsed.push(...pending.filter(a=>!institutionViews.hasWeeklyContext(a)).map(article=>({article,claims:[]})));
    const fresh=parsed.map(({article,claims})=>({institution:article.institution,title:article.title,url:article.url,published_at:article.published_at,
      content_hash:article.content_hash,extractor_version:institutionViews.VERSION,claims,
      model:institutionViews.hasWeeklyContext(article)?ai.model:null,extraction_method:institutionViews.hasWeeklyContext(article)?'validated_model':'no_weekly_time_cue',
      extracted_at:new Date().toISOString()}));
    snapshots=[...fresh,...snapshots.filter(s=>!fresh.some(f=>f.url===s.url))].sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at)).slice(0,40);
    await redisCmd('SET',institutionViews.KEY,JSON.stringify(snapshots));
    await redisCmd('DEL',SMART_BIAS_CACHE_KEY);
    return res.status(200).json({...report(),synced:true,updated_reports:fresh.length,ai_requests:modelPending.length?1:0,accepted_claims:parsed.reduce((n,r)=>n+r.claims.length,0)});
  } catch(error) {
    if(attemptKey&&/internal server error|timed?\s*out|fetch failed|429|50[0234]|rate limit/i.test(error.message)){
      await redisCmd('EXPIRE',attemptKey,60).catch(()=>null);
    }
    console.warn('institution_views sync failed:',error.message);
    return res.status(502).json({...report(),error:error.message});
  } finally {await redisCmd('EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end",1,'lock:institution_views',lockToken).catch(()=>null);}
}

// Tabel Smart Bias adalah ringkasan deterministik per currency. Tiga kolom inti
// (growth, inflation, central bank) menentukan arah; banks dan positioning hanya
// mengonfirmasi atau menandai konflik, sehingga data sekunder tidak dapat membalikkan
// fondasi makro. Nilai kosong tetap kosong — endpoint ini tidak mengarang substitusi.
async function smartBiasHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const force = req.query.force === '1';
  let cached = null;
  try {
    cached = _parseJsonValue(await redisCmd('GET', SMART_BIAS_CACHE_KEY), null);
    if (!force && cached?.schema_version === 12) return res.status(200).json(cached);
  } catch (e) { /* lanjut hitung fresh */ }

  try {
    const nowMs=Date.now();
    const [rawBias, rawCot, observations, rawInstitutions, coreSnapshot, chfCoreSnapshot] = await Promise.all([
      redisCmd('GET', 'cb_bias').catch(() => null),
      redisCmd('GET', 'cot_cache_v2').catch(() => null),
      loadMacroConditions(redisCmd,{asOfMs:nowMs}).catch(error => {
        console.warn('smart_bias conditions unavailable:', error.message);
        return [];
      }),
      redisCmd('GET',institutionViews.KEY).catch(()=>null),
      statsNzCore.getSnapshot(redisCmd),
      fsoCore.getSnapshot(redisCmd),
    ]);
    const biasMap = _parseJsonValue(rawBias, {});
    // Tabel Dashboard hanya membaca tone dari `cb_bias`; buildPanelTone membuang
    // rate/meeting, jadi nilai hasil scrape BIS/FRED tidak pernah sampai ke pengguna.
    // Karena itu handler ini TIDAK memanggil getLiveCbRates(): saat cache 6 jam
    // kedaluwarsa fungsi itu memindai 8 situs bank sentral di dalam request, sementara
    // klien berhenti di 20 detik. Pola sama dengan fundLegs di handler Analisa.
    const cbBanks = CURRENCIES.map(currency => ({
      currency,
      bias: biasMap[currency]?.bias || null,
      confidence: biasMap[currency]?.confidence || null,
      bias_updated: biasMap[currency]?.updated_at || null,
      source_headlines: biasMap[currency]?.source_headlines || [],
    }));
    // Existing adapters supply only policy and positioning.
    // Growth/inflation come from reported conditions, never a surprise fallback.
    const contextRows = buildSmartBiasRows({
      cbBanks,
      cot: _parseJsonValue(rawCot, {}),
      bankItems: [],
      bankStances: [],
      macroFoundation:{scores:null,stability:null,release_count:0},
      nowMs,
    });
    const officialCore=statsNzCore.observation(coreSnapshot,nowMs);
    if(officialCore)observations.push(officialCore);
    const chfCore=fsoCore.observation(chfCoreSnapshot,nowMs);
    if(chfCore)observations.push(chfCore);
    const conditions=buildMacroConditions(observations,{asOfMs:nowMs,integrated:true});
    const snapshots=_parseJsonValue(rawInstitutions,[]);
    for(const row of contextRows) {
      row.central_bank=buildPanelTone(cbBanks.find(bank=>bank.currency===row.currency),nowMs);
      row.banks=institutionViews.buildInstitutionColumn(row.currency,snapshots,nowMs);
    }
    const rows=buildQualitativeBiasRows(conditions,contextRows);
    const payload = {
      schema_version: 12,
      methodology: 'academy_qualitative_core_first',
      rows,
      computed_at: new Date(nowMs).toISOString(),
      macro_conditions: {
        available: observations.length>0,
        observation_count: observations.length,
        sources: ['tradingview',...(officialCore?['statsnz']:[]),...(chfCore?['fso']:[])],
        version:conditions.version,
        interpretation:'Qualitative fundamental support; not a price target, probability or entry signal.',
        surprises:'Consensus comparisons are context only and never determine core conditions.',
        estimation_policy:'Latest known estimate per period, including revisions; previous from the same release.',
        max_release_age_days: { weekly:21, monthly:75, quarterly:150 },
        numeric_formula:'Local conservative adaptation; Academy does not disclose complete numerical weights.',
      },
      banks_mode: 'institution_research_weekly_section_context',
      institution_scope: 'weekly_only',
      bank_source: { name:'Institution research',enabled_institutions:institutionViews.SOURCES.map(s=>s.institution),
        attribution:institutionViews.ATTRIBUTION },
    };
    await redisCmd('SET', SMART_BIAS_CACHE_KEY, JSON.stringify(payload), 'EX', SMART_BIAS_TTL_SECS).catch(() => null);
    return res.status(200).json(payload);
  } catch (e) {
    console.warn('smart_bias failed:', e.message);
    if (cached) return res.status(200).json({ ...cached, stale: true, stale_reason: 'refresh_failed' });
    return res.status(200).json({ schema_version: 1, rows: [], error: 'data_unavailable', computed_at: new Date().toISOString() });
  }
}

const PRIME_EXEC_TTL_SECS = 30 * 60;

// Pemeriksaan tren deterministik: close D1 terhadap EMA200 untuk arah, kemudian
// relasi EMA21/EMA100 H4 dan gap-nya dibanding ATR14 H6. Ketiga hasil dihitung
// server; klien tidak meminta konfirmasi visual subjektif dari pengguna.
async function primeExecutionHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const symbol = String(req.query.symbol || '').trim();
  const label = String(req.query.label || symbol).trim().slice(0, 40);
  if (!symbol) return res.status(400).json({ error: 'symbol_required' });
  const cacheKey = `prime_exec:v2:${symbol}`;
  let cached = null;
  try {
    cached = _parseJsonValue(await redisCmd('GET', cacheKey), null);
    if (cached && req.query.force !== '1') return res.status(200).json(cached);
  } catch (e) { /* lanjut fetch */ }

  if (!mapYahooSymbolToTwelveData(symbol)) {
    return res.status(200).json({ schema_version: 1, symbol, label, available: false, unavailable_reason: 'provider_native_timeframes_unavailable', computed_at: new Date().toISOString() });
  }
  try {
    const [d1, h4, h1] = await Promise.all([
      fetchFallbackCandles(symbol, '1d'),
      fetchFallbackCandles(symbol, '4h'),
      fetchFallbackCandles(symbol, '1h'),
    ]);
    // Provider tidak menyediakan granularity 6H. Bentuk H6 dari H1 sumber yang sama,
    // anchor UTC 00:00 (bucket 00/06/12/18), sehingga tidak ada campur-provider
    // dan alignment dapat direproduksi/test.
    const h6 = resampleCandles(h1, 6, 0);
    const nowMs = Date.now();
    const latestH4 = Array.isArray(h4) && h4.length ? Number(h4[h4.length - 1].t) * 1000 : null;
    const latestD1 = Array.isArray(d1) && d1.length ? Number(d1[d1.length - 1].t) * 1000 : null;
    const stale = marketHours.isFxMarketOpen(new Date(nowMs)) && (
      !Number.isFinite(latestH4) || !Number.isFinite(latestD1)
      || nowMs - latestH4 > 12 * 3600000 || nowMs - latestD1 > 72 * 3600000
    );
    const payload = computePrimeExecution({
      symbol, label, d1, h4, h6, source: 'provider_single', alignment: 'derived_h1_utc_00', stale, computedAt: nowMs,
    });
    await redisCmd('SET', cacheKey, JSON.stringify(payload), 'EX', PRIME_EXEC_TTL_SECS).catch(() => null);
    return res.status(200).json(payload);
  } catch (e) {
    console.warn(`prime_execution ${symbol} failed:`, e.message);
    if (cached) return res.status(200).json({ ...cached, stale: true, stale_reason: 'refresh_failed', verdict: 'WAIT' });
    return res.status(200).json({ schema_version: 1, symbol, label, available: false, unavailable_reason: 'data_fetch_failed', computed_at: new Date().toISOString() });
  }
}

async function circuitResetHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const secret = req.headers['x-admin-secret'];
  if (!secret || !safeEqual(secret || '', process.env.CRON_SECRET || '')) return res.status(401).json({ error: 'Unauthorized' });

  const source = req.query.source;
  const targets = source ? [source] : KNOWN_CIRCUITS;
  const reset = [], skipped = [];

  for (const src of targets) {
    try {
      await redisCmd('DEL', `circuit:${resolveDeepSeekCircuit(src)}`);
      reset.push(src);
    } catch(e) {
      skipped.push({ src, error: e.message });
    }
  }
  return res.status(200).json({ ok: true, reset, skipped });
}

// ── Polymarket — prediction market probabilities untuk macro events ───────────
// Gamma API: public, no auth, no API key. Rate limit: 300 req/10s.
// outcomePrices[i] = implied probability (0–1) for outcomes[i]

// Category-weighted scoring — pure forex signal, no sports/crypto/entertainment
const POLY_SIGNAL_CATS = [
  { name: 'CB Policy',    w: 3, terms: ['fed cut','fed raise','rate cut','rate hike','rate decision','fomc','federal reserve','ecb rate','boe rate','boj rate','rba rate','rbnz rate','boc rate','snb rate','interest rate','monetary policy','powell','warsh','lagarde','bailey','ueda','waller','jefferson','basis point','central bank'] },
  { name: 'Macro Data',   w: 2, terms: ['cpi','inflation','nfp','jobs report','unemployment','gdp','recession','stagflation','soft landing','hard landing','pce','payroll','core cpi','consumer price','producer price','retail sales'] },
  { name: 'USD/Yields',   w: 2, terms: ['dollar index','dxy','treasury','yield curve','10-year','2-year','debt ceiling','us default','dollar fall','dollar rise','dollar strength'] },
  { name: 'Trade/Tariff', w: 2, terms: ['tariff','trade war','trade deal','trade agreement','import tax','export ban','trade deficit','trade surplus'] },
  { name: 'Geopolitical', w: 1, terms: ['ukraine','ceasefire','taiwan','iran','sanctions','nato','military conflict','missile','war end'] },
  { name: 'Commodity',    w: 1, terms: ['oil price','crude oil','opec','gold price','wti','brent','barrel','gold above','oil above'] },
  { name: 'Political',    w: 1, terms: ['trump','government shutdown','congress','senate','fiscal','debt limit'] },
];

function _polyScore(question) {
  const q = question.toLowerCase();
  let score = 0, topCat = null, topW = 0;
  for (const cat of POLY_SIGNAL_CATS) {
    for (const t of cat.terms) {
      if (q.includes(t)) {
        score += cat.w;
        if (cat.w > topW) { topW = cat.w; topCat = cat.name; }
        break; // each category counts once
      }
    }
  }
  return { score, category: topCat };
}

async function polymarketHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const CACHE_KEY = 'polymarket_signal_v3'; // v3: score≥1, 50 results with categories
  const CACHE_TTL = 1800; // 30 min — prediction markets shift fast

  // Serve from cache if fresh
  try {
    const cached = await redisCmd('GET', CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      return res.status(200).json({ ...parsed, cached: true });
    }
  } catch(e) {}

  try {
    // Fetch top 200 active markets by volume — wide net, then score filter for signal
    const r = await fetch(
      'https://gamma-api.polymarket.com/markets?active=true&order=volume24hr&ascending=false&limit=200',
      { headers: { 'Accept': 'application/json' }, signal: AbortSignal.timeout(12000) }
    );
    if (!r.ok) throw new Error(`Gamma API ${r.status}`);
    const markets = await r.json();

    // Score & filter: keep all categorized markets (score ≥1 = matched at least one category)
    const scored = markets
      .filter(m => m.outcomePrices && m.outcomes)
      .map(m => ({ m, ...(_polyScore(m.question || '')) }))
      .filter(x => x.score >= 1)
      .sort((a, b) => b.score - a.score || (b.m.volume24hr || 0) - (a.m.volume24hr || 0));

    const macro = scored.slice(0, 50).map(({ m, category }) => {
        const prices   = Array.isArray(m.outcomePrices) ? m.outcomePrices : JSON.parse(m.outcomePrices || '[]');
        const outcomes = Array.isArray(m.outcomes)      ? m.outcomes      : JSON.parse(m.outcomes      || '[]');
        const yesIdx = outcomes.findIndex(o => o.toLowerCase() === 'yes');
        const prob   = yesIdx >= 0 ? Math.round(parseFloat(prices[yesIdx] || 0) * 100) : null;
        // Audit vendor 2026-07-12: oneDayPriceChange & liquidity SUDAH ada di response
        // yang sama (0 call tambahan, diverifikasi live). Momentum = pergeseran
        // probabilitas 24 jam dalam poin persen — "prob turun 62→48 semalam" adalah
        // sinyal yang tidak terlihat dari level saja. change_1d mengikuti outcome YA
        // (positif = pasar makin yakin YA).
        const rawChg = parseFloat(m.oneDayPriceChange);
        const change1d = (!isNaN(rawChg) && prob !== null) ? Math.round(rawChg * 100) : null;
        const liqRaw = parseFloat(m.liquidityNum ?? m.liquidity);
        return {
          question:  m.question,
          slug:      m.slug,
          category:  category || 'Macro',
          outcomes,
          prices:    prices.map(p => Math.round(parseFloat(p) * 100)),
          yes_prob:  prob,
          change_1d: change1d,
          liquidity: !isNaN(liqRaw) ? Math.round(liqRaw) : null,
          volume24h: Math.round(m.volume24hr || 0),
          end_date:  m.endDate,
        };
      });

    const payload = { markets: macro, fetched_at: new Date().toISOString(), cached: false };
    await redisCmd('SETEX', CACHE_KEY, CACHE_TTL, JSON.stringify(payload)).catch(() => {});
    return res.status(200).json(payload);
  } catch(e) {
    // Fallback: stale cache
    try {
      const stale = await redisCmd('GET', CACHE_KEY);
      if (stale) return res.status(200).json({ ...JSON.parse(stale), cached: true, stale: true });
    } catch(_) {}
    return res.status(200).json({ markets: [], error: e.message, fetched_at: new Date().toISOString() });
  }
}

// Ekspor helper murni untuk unit test (module.exports = handler function; properti
// tambahan tidak mengganggu Vercel yang hanya memanggil function-nya).
module.exports.detectPushCat = detectPushCat;
module.exports._fundAgeDays = _fundAgeDays;
module.exports._fundSeedAgeDays = _fundSeedAgeDays;
module.exports._formatFundDataLine = _formatFundDataLine;
module.exports._selectFundPromptRows = _selectFundPromptRows;
module.exports._stripMarkdown = _stripMarkdown;
module.exports._parseFundRankingOrder = _parseFundRankingOrder;
module.exports._formatFundRankingDelta = _formatFundRankingDelta;
module.exports._pickExpiryLevels = _pickExpiryLevels;
module.exports._confluenceZones = _confluenceZones;
module.exports._formatConfluenceBlock = _formatConfluenceBlock;
module.exports._formatLevelCandidatesBlock = _formatLevelCandidatesBlock;
module.exports._evaluateSetups = _evaluateSetups;
module.exports._evaluateTechInvalidation = _evaluateTechInvalidation;
module.exports._evaluateCanceledGhost = _evaluateCanceledGhost;
module.exports._aggCancelFlipGhostStats = _aggCancelFlipGhostStats;
module.exports._aggGateRejectGhostStats = _aggGateRejectGhostStats;
module.exports.GHOST_TRACKED_CANCEL_REASONS = GHOST_TRACKED_CANCEL_REASONS;
module.exports._aggSetupStats = _aggSetupStats;
module.exports._statsPayloadFromLog = _statsPayloadFromLog;
module.exports._costAdjustedR = _costAdjustedR;
module.exports._aggCostExpectancy = _aggCostExpectancy;
module.exports._confidenceCalibration = _confidenceCalibration;
module.exports._sistemHakimCalibration = _sistemHakimCalibration;
module.exports._computeCbDirServerSide = _computeCbDirServerSide;
module.exports._computePrimeManualDirection = _computePrimeManualDirection;
module.exports._enforceManualAcademyContract = _enforceManualAcademyContract;
module.exports.MANUAL_ANALYSIS_POLICY_VERSION = MANUAL_ANALYSIS_POLICY_VERSION;
module.exports.MANUAL_MIN_RR = MANUAL_MIN_RR;
module.exports._detectAlignmentReasonContradiction = _detectAlignmentReasonContradiction;
module.exports._enforceAatasRrGate = _enforceAatasRrGate;
module.exports._normalizeFundamentalCase = _normalizeFundamentalCase;
module.exports._summarizeLatency = _summarizeLatency;
module.exports.SPREAD_PRICE_ESTIMATE = SPREAD_PRICE_ESTIMATE;
module.exports.probeCalendarCache = probeCalendarCache;
module.exports.probeYahooMove = probeYahooMove;
module.exports._detectLossLabel = _detectLossLabel;
module.exports.LOSS_LABEL_CRITERIA_V = LOSS_LABEL_CRITERIA_V;
module.exports._detectTpLabel = _detectTpLabel;
module.exports._newsMatchesLegs = _newsMatchesLegs;
module.exports.LOSS_LABEL_CURRENCY_KEYWORDS = LOSS_LABEL_CURRENCY_KEYWORDS;
module.exports._corroborateLevel = _corroborateLevel;
module.exports._breachDirection = _breachDirection;
module.exports._corroborateGoldTransitions = _corroborateGoldTransitions;
module.exports._finalizeSetupTransitions = _finalizeSetupTransitions;
module.exports._buildAutoSetupWatchlist = _buildAutoSetupWatchlist;
module.exports.AUTO_SETUP_WATCH_KEY = AUTO_SETUP_WATCH_KEY;
module.exports.GOLD_BASIS_TOLERANCE_USD = GOLD_BASIS_TOLERANCE_USD;
module.exports._autoEntryDirectionLabel = _autoEntryDirectionLabel;
module.exports._resolveFundamentalPct = _resolveFundamentalPct;
module.exports._autoEntryStatusLabel = _autoEntryStatusLabel;
module.exports._formatAutoEntrySignalMessage = _formatAutoEntrySignalMessage;
module.exports._notifyAutoEntryTelegram = _notifyAutoEntryTelegram;
module.exports._describeAatasAiFailure = _describeAatasAiFailure;
module.exports._formatAatasAiHealthNotification = _formatAatasAiHealthNotification;
module.exports._findSwings = _findSwings;
module.exports._classifyStructure = _classifyStructure;
module.exports._clusterSrLevels = _clusterSrLevels;
module.exports._fibLevels = _fibLevels;
module.exports._dailyPivots = _dailyPivots;
module.exports._prevWeekHighLow = _prevWeekHighLow;
module.exports._detectCandlePatterns = _detectCandlePatterns;
module.exports._rsi14 = _rsi14;
module.exports.buildOhlcvText = buildOhlcvText;
module.exports.computeOhlcvMetrics = computeOhlcvMetrics;
module.exports.resampleTo4h = resampleTo4h;
module.exports._extractRingkasanExcerpt = _extractRingkasanExcerpt;
module.exports._formatFundamentalBlock = _formatFundamentalBlock;
module.exports._extractMacroDrivers = _extractMacroDrivers;
module.exports._buildMacroSnapshot = _buildMacroSnapshot;
module.exports._formatOptionsSentimentBlock = _formatOptionsSentimentBlock;
module.exports.COT_CME_PROMPT_VERSION = COT_CME_PROMPT_VERSION;
module.exports._formatTrackRecordBlock = _formatTrackRecordBlock;
module.exports._calEventMsWib = _calEventMsWib;
module.exports._buildAnalyzeCalBlock = _buildAnalyzeCalBlock;
module.exports._buildLiveCorrSign = _buildLiveCorrSign;
module.exports._goldYieldCorrAnomaly = _goldYieldCorrAnomaly;
module.exports._countGoldRegimeAligned = _countGoldRegimeAligned;
module.exports._isAatasEpochSetup = _isAatasEpochSetup;
module.exports._formatRatePathBlock = _formatRatePathBlock;
module.exports._hgetallToObj = _hgetallToObj;
module.exports._formatFundIndicatorLines = _formatFundIndicatorLines;
module.exports._formatFundReleaseBlock = _formatFundReleaseBlock;
module.exports._consistencySummary = _consistencySummary;
module.exports._buildAatasMacroChecklistBlock = _buildAatasMacroChecklistBlock;
module.exports._buildAatasTechnicalChecklistBlock = _buildAatasTechnicalChecklistBlock;
module.exports._stripIndicatorLines = _stripIndicatorLines;
module.exports._evaluateAatasGate1 = _evaluateAatasGate1;
module.exports._detectAatasDirectionMismatch = _detectAatasDirectionMismatch;
module.exports._splitJsonCommentary = _splitJsonCommentary;
module.exports._normalizeAatasFields = _normalizeAatasFields;
module.exports._aatasRejectReason = _aatasRejectReason;
module.exports._deriveAatasVerdict = _deriveAatasVerdict;
module.exports._isStructureOpposingBias = _isStructureOpposingBias;
module.exports.AATAS_STEP8_UNAVAILABLE = AATAS_STEP8_UNAVAILABLE;
module.exports._formatAatasCriticLine = _formatAatasCriticLine;
module.exports.AATAS_PROMPT_VERSION = AATAS_PROMPT_VERSION;
module.exports.parseRSSHeadlines = parseRSSHeadlines;
module.exports.parsePushRSS = parsePushRSS;
module.exports.BLOCKED_HEADLINE_RE = BLOCKED_HEADLINE_RE;

module.exports._aatasEventWait = _aatasEventWait;

module.exports._finalizeAatasDataNotes = _finalizeAatasDataNotes;

module.exports._detectSqueezeInversion = _detectSqueezeInversion;

// Export internal untuk uji kontrak prompt tanpa membuat setup/entry produksi.
module.exports._runAatasTwoCall = _runAatasTwoCall;

// ── PLAN AJ: alert harga manual tab Teknikal ────────────────────────────────
// Endpoint ini PUBLIK untuk aplikasi (dipanggil frontend tab Teknikal), jadi
// pengamannya APP_KEY (requireAppKey di awal handler) + rate limit
// PUBLIC_ACTION_LIMITS. Tanpa userId karena aplikasi ini single-operator: satu
// daftar alert global. Read-modify-write dibungkus lock yang sama dengan daemon
// supaya POST tidak bertabrakan dengan daemon yang menghapus alert setelah bunyi.
async function priceAlertsHandler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const lockKey = priceAlerts.PRICE_ALERTS_LOCK_KEY;

  try {
    if (req.method === 'GET') {
      const alerts = await priceAlerts.getActiveAlerts(redisCmd);
      const pair = req.query.pair ? priceAlerts.sanitizePair(req.query.pair) : null;
      return res.status(200).json({ ok: true, alerts: pair ? alerts.filter(a => a.pair === pair) : alerts });
    }

    if (req.method === 'DELETE') {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: 'id wajib diisi' });
      const gotLock = await _acquireLockWithRetry(lockKey);
      if (!gotLock) return res.status(409).json({ error: 'daftar alert sedang ditulis proses lain, coba lagi sesaat lagi' });
      try {
        const result = await priceAlerts.removeActiveAlert(redisCmd, id);
        if (!result.ok) return res.status(404).json({ error: result.error });
        return res.status(200).json({ ok: true, removed: result.removed });
      } finally { redisCmd('DEL', lockKey).catch(() => {}); }
    }

    if (req.method === 'POST') {
      let body = '';
      await new Promise(r => { req.on('data', c => body += c); req.on('end', r); });
      let parsed;
      try { parsed = JSON.parse(body || '{}'); } catch (e) { return res.status(400).json({ error: 'Invalid JSON' }); }
      const gotLock = await _acquireLockWithRetry(lockKey);
      if (!gotLock) return res.status(409).json({ error: 'daftar alert sedang ditulis proses lain, coba lagi sesaat lagi' });
      try {
        const result = await priceAlerts.addActiveAlert(redisCmd, parsed, { now: Date.now() });
        if (!result.ok) return res.status(400).json({ error: result.error });
        return res.status(200).json({ ok: true, alert: result.alert });
      } finally { redisCmd('DEL', lockKey).catch(() => {}); }
    }

    return res.status(405).json({ error: 'GET, POST, atau DELETE' });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

// ── Goldie v3.1 Signal-Only XAU/USD (GET ?action=goldie_tick) ───────────────
// Dipicu tiap jam (menit :01) oleh cron-job.org dengan header x-cron-secret.
// 100% signal-only (tanpa koneksi broker), terisolasi dari AATAS/auto-entry,
// dan langsung skip saat pasar FX/XAU akhir pekan tutup (nol call Deriv/Redis).
async function goldieTickHandler(req, res, isCron) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isCron) {
    return res.status(401).json({ error: 'Unauthorized — x-cron-secret header required' });
  }

  const nowDate = new Date();
  const nowSec = Math.floor(nowDate.getTime() / 1000);
  const op = String(req.query.op || '').trim().toLowerCase();
  const dryRun = req.query.dry_run === '1';
  const testNotify = req.query.test_notify === '1';

  // Read-only status untuk dashboard dev-auto-entry.html (Mesin 3 — Goldie)
  if (op === 'status') {
    try {
      const [rawState, rawLedger] = await Promise.all([
        redisCmd('GET', goldie.GOLDIE_STATE_KEY),
        redisCmd('GET', goldie.GOLDIE_LEDGER_KEY),
      ]);
      const st = goldie.parseState(rawState);
      const ledger = goldie.parseLedger(rawLedger);
      const stats = goldie.computeGoldieLedgerStats(ledger);
      const activeSignals = Object.values(st.slots)
        .filter(Boolean)
        .map(s => ({
          key: s.key,
          engine: s.name,
          pair: 'XAUUSD',
          action: s.side > 0 ? 'BUY' : 'SELL',
          dir: s.side,
          open_px: s.openPx,
          sl: s.sl,
          sl_init: s.initSl != null ? s.initSl : s.sl,
          tp: s.tp || null,
          sl_dist: s.slDist,
          open_utc: s.openEpoch ? new Date(s.openEpoch * 1000).toISOString() : null,
          max_hold_h: s.maxHoldH || 0,
          exit_plan: s.exitPlan || '-',
        }));
      return res.status(200).json({
        ok: true,
        enabled: true,
        mode: 'SIGNAL_ONLY',
        version: st.version || '3.11',
        guard: 'G1 Anti-BOS 24j (Close)',
        last_evaluated_h1_utc: st.lastEvaluatedH1 ? new Date(st.lastEvaluatedH1 * 1000).toISOString() : null,
        last_summary: st.lastSummary || null,
        updated_at: st.updatedAt || null,
        active_signals: activeSignals,
        stats,
        entries: ledger.entries,
      });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (testNotify) {
    const wib = new Date((nowSec + 7 * 3600) * 1000).toISOString().slice(11, 16);
    await _sendTelegramRaw(
      `*[EMAS | GOLDIE v3.1 TEST - XAU/USD]*\nKoneksi cron-job.org ke Vercel dan Telegram aktif.\nWaktu: ${wib} WIB`,
      { logPrefix: 'goldie' }
    );
    return res.status(200).json({ ok: true, mode: 'test_notify', sent: true });
  }

  if (!dryRun && !marketHours.isFxMarketOpen(nowDate)) {
    return res.status(200).json({ ok: true, skipped: 'market_closed' });
  }

  const lockKey = goldie.GOLDIE_LOCK_KEY;
  let lockToken = null;
  if (!dryRun) {
    lockToken = require('node:crypto').randomUUID();
    const gotLock = await redisCmd('SET', lockKey, lockToken, 'NX', 'EX', '45').catch(() => null);
    if (gotLock !== 'OK') {
      return res.status(200).json({ ok: true, skipped: 'lock_busy' });
    }
  }

  try {
    const [rawState, h1Candles, h4Candles, d1Candles] = await Promise.all([
      redisCmd('GET', goldie.GOLDIE_STATE_KEY),
      fetchDerivCandles('GC=F', '1h', 500),
      fetchDerivCandles('GC=F', '4h', 450),
      fetchDerivCandles('GC=F', '1d', 160),
    ]);

    const result = goldie.evaluateGoldieTick({
      h1Candles,
      h4Candles,
      d1Candles,
      state: dryRun ? null : rawState,
      nowSec,
    });

    if (!result.ok) {
      return res.status(502).json({ ok: false, error: result.error });
    }

    if (result.skipped) {
      return res.status(200).json({
        ok: true,
        skipped: result.skipped,
        evalBarUtc: new Date(result.evalBarEpoch * 1000).toISOString(),
        activeSlots: Object.keys(result.state.slots).filter(k => Boolean(result.state.slots[k])),
      });
    }

    if (!dryRun) {
      await redisCmd('SET', goldie.GOLDIE_STATE_KEY, JSON.stringify(result.state));
      if (Array.isArray(result.closedTrades) && result.closedTrades.length > 0) {
        const rawLedger = await redisCmd('GET', goldie.GOLDIE_LEDGER_KEY);
        const nextLedger = goldie.appendLedgerEntries(rawLedger, result.closedTrades, nowSec);
        await redisCmd('SET', goldie.GOLDIE_LEDGER_KEY, JSON.stringify(nextLedger));
      }
      for (const msg of result.messages) {
        await _sendTelegramRaw(msg, { logPrefix: 'goldie' });
      }
    }

    return res.status(200).json({
      ok: true,
      dryRun,
      version: '3.11',
      evalBarUtc: new Date(result.evalBarEpoch * 1000).toISOString(),
      replayedBars: result.replayedBars || 0,
      entryPx: result.entryPx,
      atr14: result.atr14,
      trend: result.trend,
      rolloverSkipped: result.rolloverSkipped,
      newSignals: result.newSignals.map(s => ({ engine: s.name, dir: s.side > 0 ? 'BUY' : 'SELL', openPx: s.openPx, sl: s.sl, tp: s.tp })),
      closedTrades: (result.closedTrades || []).map(t => ({ engine: t.engine, dir: t.action, reason: t.exit_reason, gap_sl: t.gap_sl, swap_usd: t.swap_usd, r_net_2x: t.r_net_2x })),
      blockedByG1: result.blockedByG1,
      messagesSent: dryRun ? 0 : result.messages.length,
      activeSlots: Object.keys(result.state.slots).filter(k => Boolean(result.state.slots[k])),
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  } finally {
    if (!dryRun && lockToken) {
      await redisCmd(
        'EVAL',
        "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end",
        1,
        lockKey,
        lockToken
      ).catch(() => {});
    }
  }
}
