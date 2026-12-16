// api/_aatas_det_data.js — Lapisan data PLAN AK (AATAS Deterministik Dua Mesin)
// Underscore prefix = modul internal, tidak memakan slot Vercel Serverless Function.
//
// Sumber yield 2Y harian resmi (CSV publik, nol API key):
//   USD: US Treasury Daily Yield Curve (2 Yr)
//   EUR: ECB Data API (SR_2Y)
//   JPY: MOF Japan (jgbcme_all.csv untuk seed + jgbcme.csv live harian)
//   CAD: Bank of Canada Valet (BD.CDN.2YR.DQ.YLD)
//   GBP: Bank of England nominal spot curve 2 tahun
//
// Harga FX harian 10 pair (5C):
//   Primary: Yahoo Finance (staggered 2 batch x 5 pair)
//   Fallback: Redis cache ohlcv:<PAIR>=X:1d -> Twelve Data -> Deriv (api/_ohlcv_fetch.js)

const ohlcvFetch = require('./_ohlcv_fetch');

const YLD_CCYS = ['USD', 'EUR', 'JPY', 'CAD', 'GBP'];
const PAIRS_5C = [
  'EURUSD', 'GBPUSD', 'USDJPY', 'USDCAD', 'EURJPY',
  'EURGBP', 'EURCAD', 'GBPJPY', 'GBPCAD', 'CADJPY',
];

const YIELD_CACHE_KEY = 'aatas_det:yield_cache:v2';
const LEDGER_KEY = 'aatas_det:ledger:v2';
const MAX_YIELD_DAYS = 140;
const STALENESS_MAX_DAYS = 4;
const MIN_FX_DAYS = 61;

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  'Accept': 'text/csv,application/json,text/plain,*/*',
};

const MONTHS_EN = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

function stripBom(text) {
  if (!text) return '';
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// Parse satu baris CSV sederhana dengan dukungan tanda kutip ganda (RFC 4180).
function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCsvRows(text, headerPredicate) {
  const lines = stripBom(String(text || '')).split(/\r?\n/);
  let hi = 0;
  if (typeof headerPredicate === 'function') {
    hi = lines.findIndex((l) => headerPredicate(l.trim()));
    if (hi < 0) return [];
  } else {
    hi = lines.findIndex((l) => l.trim().length > 0);
    if (hi < 0) return [];
  }
  const headers = parseCsvLine(lines[hi]).map((h) => h.trim());
  const rows = [];
  for (let i = hi + 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const vals = parseCsvLine(raw);
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = vals[j] !== undefined ? vals[j] : '';
    }
    rows.push(obj);
  }
  return rows;
}

// 1. USD: US Treasury CSV — Date (MM/DD/YYYY), "2 Yr"
function parseUsdTreasuryCsv(csvText) {
  const out = {};
  const rows = parseCsvRows(csvText, (l) => l.startsWith('Date,') || l.startsWith('"Date",'));
  for (const row of rows) {
    const ds = (row.Date || '').trim();
    const rawVal = (row['2 Yr'] || '').trim();
    if (!ds || !rawVal) continue;
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(ds);
    if (!m) continue;
    const val = parseFloat(rawVal);
    if (!Number.isFinite(val)) continue;
    const iso = `${m[3]}-${pad2(m[1])}-${pad2(m[2])}`;
    out[iso] = val;
  }
  return out;
}

// 2. EUR: ECB CSV — TIME_PERIOD (YYYY-MM-DD), OBS_VALUE
function parseEcbYieldCsv(csvText) {
  const out = {};
  const rows = parseCsvRows(csvText, (l) => l.includes('TIME_PERIOD') && l.includes('OBS_VALUE'));
  for (const row of rows) {
    const dt = (row.TIME_PERIOD || '').trim();
    const rawVal = (row.OBS_VALUE || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt) || !rawVal) continue;
    const val = parseFloat(rawVal);
    if (!Number.isFinite(val)) continue;
    out[dt] = val;
  }
  return out;
}

// 3. JPY: MOF Japan CSV (jgbcme.csv & jgbcme_all.csv) — header "Date,", kolom Date (YYYY/M/D), 2Y
function parseMofJgbCsv(csvText, minDate = null) {
  const out = {};
  const rows = parseCsvRows(csvText, (l) => l.startsWith('Date,'));
  for (const row of rows) {
    const ds = (row.Date || '').trim();
    const rawVal = (row['2Y'] || '').trim();
    if (!ds || !rawVal || rawVal === '-') continue;
    const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(ds);
    if (!m) continue;
    const val = parseFloat(rawVal);
    if (!Number.isFinite(val)) continue;
    const iso = `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
    if (minDate && iso < minDate) continue;
    out[iso] = val;
  }
  return out;
}

// 4. CAD: Bank of Canada Valet CSV — header "date" / date, kolom BD.CDN.2YR.DQ.YLD
function parseBocValetCsv(csvText) {
  const out = {};
  const rows = parseCsvRows(
    csvText,
    (l) => l.startsWith('"date",') || l.startsWith('date,')
  );
  for (const row of rows) {
    const dt = (row.date || '').trim();
    const rawVal = (row['BD.CDN.2YR.DQ.YLD'] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt) || !rawVal) continue;
    const val = parseFloat(rawVal);
    if (!Number.isFinite(val)) continue;
    out[dt] = val;
  }
  return out;
}

// 5. GBP: Bank of England IADB CSV — DATE (DD Mon YYYY), IUDSNPY
function parseBoeGiltCsv(csvText) {
  const out = {};
  const rows = parseCsvRows(csvText, (l) => l.startsWith('DATE,') || l.startsWith('"DATE",'));
  for (const row of rows) {
    const ds = (row.DATE || '').trim();
    const rawVal = (row.IUDSNPY || '').trim();
    if (!ds || !rawVal) continue;
    const m = /^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/.exec(ds);
    if (!m) continue;
    const mm = MONTHS_EN[m[2].toLowerCase()];
    if (!mm) continue;
    const val = parseFloat(rawVal);
    if (!Number.isFinite(val)) continue;
    const iso = `${m[3]}-${mm}-${pad2(m[1])}`;
    out[iso] = val;
  }
  return out;
}

function trimSeries(seriesMap, maxDays = MAX_YIELD_DAYS) {
  const clean = {};
  const keys = Object.keys(seriesMap || {})
    .filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && Number.isFinite(Number(seriesMap[k])))
    .sort();
  const slice = keys.length > maxDays ? keys.slice(keys.length - maxDays) : keys;
  for (const k of slice) clean[k] = Number(seriesMap[k]);
  return clean;
}

function mergeYieldCache(existingCache, incomingYields, nowIso = new Date().toISOString(), maxDays = MAX_YIELD_DAYS) {
  const base = (existingCache && existingCache.yields) || {};
  const merged = {};
  for (const c of YLD_CCYS) {
    const prev = (base[c] && typeof base[c] === 'object') ? base[c] : {};
    const next = (incomingYields && incomingYields[c] && typeof incomingYields[c] === 'object') ? incomingYields[c] : {};
    merged[c] = trimSeries({ ...prev, ...next }, maxDays);
  }
  return {
    updated_utc: nowIso,
    yields: merged,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchTextWithRetry(url, { timeoutMs = 15000, retries = 2, fetchImpl = fetch, retryDelayMs = 400 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetchImpl(url, {
        headers: DEFAULT_HEADERS,
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
      });
      if (!r.ok) {
        const err = new Error(`HTTP ${r.status} for ${url}`);
        err.status = r.status;
        if (attempt < retries && (r.status >= 500 || r.status === 429)) {
          lastErr = err;
          await sleep(retryDelayMs * (attempt + 1));
          continue;
        }
        throw err;
      }
      return await r.text();
    } catch (e) {
      lastErr = e;
      if (attempt < retries) {
        await sleep(retryDelayMs * (attempt + 1));
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || new Error(`Fetch failed for ${url}`);
}

async function fetchOfficialYields({
  yearNow = new Date().getUTCFullYear(),
  seedMode = false,
  existingCache = null,
  fetchImpl = fetch,
  timeoutMs = 15000,
  retries = 2,
  retryDelayMs = 400,
  nowIso = new Date().toISOString(),
} = {}) {
  const startStr = `${yearNow - 1}-01-01`;
  const existingYields = (existingCache && existingCache.yields) || {};
  const incoming = { USD: {}, EUR: {}, JPY: {}, CAD: {}, GBP: {} };
  const sourceStatus = {};

  const fetchOpts = { timeoutMs, retries, fetchImpl, retryDelayMs };

  const tasks = [
    // USD
    (async () => {
      const needPrevYear = seedMode || Object.keys(existingYields.USD || {}).length < 80;
      const years = needPrevYear ? [yearNow - 1, yearNow] : [yearNow];
      let count = 0;
      const errors = [];
      for (const yr of years) {
        const url = `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${yr}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${yr}&page&_format=csv`;
        try {
          const txt = await fetchTextWithRetry(url, fetchOpts);
          const parsed = parseUsdTreasuryCsv(txt);
          Object.assign(incoming.USD, parsed);
          count += Object.keys(parsed).length;
        } catch (e) {
          errors.push(`${yr}: ${e.message}`);
        }
      }
      if (count === 0 && errors.length) throw new Error(errors.join('; '));
      return { ccy: 'USD', fetched: count, warning: errors.length ? errors.join('; ') : null };
    })(),

    // EUR
    (async () => {
      const url = `https://data-api.ecb.europa.eu/service/data/YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_2Y?startPeriod=${startStr}&format=csvdata`;
      const txt = await fetchTextWithRetry(url, fetchOpts);
      const parsed = parseEcbYieldCsv(txt);
      Object.assign(incoming.EUR, parsed);
      return { ccy: 'EUR', fetched: Object.keys(parsed).length };
    })(),

    // JPY — seed pakai jgbcme_all.csv + jgbcme.csv; rutin mingguan cukup jgbcme.csv (<5KB live harian)
    (async () => {
      const needAll = seedMode || Object.keys(existingYields.JPY || {}).length < 70;
      let count = 0;
      const errors = [];
      if (needAll) {
        try {
          const allTxt = await fetchTextWithRetry(
            'https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/historical/jgbcme_all.csv',
            fetchOpts
          );
          const parsedAll = parseMofJgbCsv(allTxt, startStr);
          Object.assign(incoming.JPY, parsedAll);
          count += Object.keys(parsedAll).length;
        } catch (e) {
          errors.push(`all: ${e.message}`);
        }
      }
      try {
        const curTxt = await fetchTextWithRetry(
          'https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/jgbcme.csv',
          fetchOpts
        );
        const parsedCur = parseMofJgbCsv(curTxt, startStr);
        Object.assign(incoming.JPY, parsedCur);
        count += Object.keys(parsedCur).length;
      } catch (e) {
        errors.push(`current: ${e.message}`);
      }
      if (count === 0 && errors.length) throw new Error(errors.join('; '));
      return { ccy: 'JPY', fetched: count, warning: errors.length ? errors.join('; ') : null };
    })(),

    // CAD
    (async () => {
      const url = `https://www.bankofcanada.ca/valet/observations/BD.CDN.2YR.DQ.YLD/csv?start_date=${startStr}`;
      const txt = await fetchTextWithRetry(url, fetchOpts);
      const parsed = parseBocValetCsv(txt);
      Object.assign(incoming.CAD, parsed);
      return { ccy: 'CAD', fetched: Object.keys(parsed).length };
    })(),

    // Cache V2 terpisah agar tenor lima tahun lama tidak tercampur.
    (async () => {
      const parsed = await fetchGilt2Y(fetchImpl, existingYields.GBP || {}, nowIso);
      Object.assign(incoming.GBP, parsed);
      return { ccy: 'GBP', fetched: Object.keys(parsed).length };
    })(),
  ];

  const settled = await Promise.allSettled(tasks);
  for (let i = 0; i < YLD_CCYS.length; i++) {
    const ccy = YLD_CCYS[i];
    const r = settled[i];
    if (r.status === 'fulfilled') {
      sourceStatus[ccy] = { ok: true, fetched: r.value.fetched, warning: r.value.warning || null };
    } else {
      sourceStatus[ccy] = { ok: false, fetched: 0, error: r.reason?.message || String(r.reason) };
    }
  }

  const cache = mergeYieldCache(existingCache, incoming, nowIso, MAX_YIELD_DAYS);
  for (const ccy of YLD_CCYS) {
    const dates = Object.keys(cache.yields[ccy]).sort();
    sourceStatus[ccy].total = dates.length;
    sourceStatus[ccy].latest = dates.length ? dates[dates.length - 1] : null;
  }

  return { cache, sourceStatus };
}

async function parseGiltZip(bytes, archive) {
  const { unzipSync } = require('fflate');
  const { readSheet } = require('read-excel-file/node');
  const sheets = unzipSync(bytes, { filter: file =>
    file.originalSize < 30000000 && (archive
      ? /^GLC Nominal daily data_\d{4} to present[.]xlsx$/i.test(file.name)
      : file.name === 'GLC Nominal daily data current month.xlsx') });
  const files = Object.values(sheets);
  if (files.length !== 1) throw new Error('Arsip kurva nominal tidak dikenal');
  const rows = await readSheet(Buffer.from(files[0]), '4. spot curve');
  const header = rows.find(row => String(row[0]).trim() === 'years:');
  if (!header || header[4] !== 2) throw new Error('Tenor GBP 2 tahun tidak tersedia');
  const series = {};
  for (const row of rows) {
    if (row[0] instanceof Date && Number.isFinite(row[4])) series[row[0].toISOString().slice(0,10)] = row[4];
  }
  if (!Object.keys(series).length) throw new Error('Data GBP kosong');
  return series;
}

async function fetchGilt2Y(fetchImpl, prior, nowIso) {
  async function load(archive) {
    const file = archive ? 'glcnominalddata' : 'latest-yield-curve-data';
    const url = 'https://www.bankofengland.co.uk/-/media/boe/files/statistics/yield-curves/' + file + '.zip';
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(25000), headers: DEFAULT_HEADERS });
    if (!r.ok) throw new Error('BoE HTTP ' + r.status);
    return parseGiltZip(new Uint8Array(await r.arrayBuffer()), archive);
  }
  const dates = Object.keys(prior).sort();
  const needHistory = dates.length < 70 || diffCalendarDays(nowIso.slice(0,10), dates.at(-1)) > 9;
  const [past, latest] = await Promise.all([needHistory ? load(true) : {}, load(false)]);
  return { ...past, ...latest };
}

function checkSymbol(meta, pair) {
  if (meta?.symbol !== pair + '=X' && !(pair === 'USDJPY' && meta?.symbol === 'JPY=X')) {
    throw new Error('Simbol Yahoo tidak cocok ' + pair);
  }
}

async function fetchWeeklyH1Window(pair, week, fetchImpl = fetch) {
  const start = Date.parse(week + 'T00:00:00Z') / 1000;
  const end = start + 116 * 3600;
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + pair + '%3DX?period1=' + start + '&period2=' + (end + 3600) + '&interval=1h';
  const raw = await fetchTextWithRetry(url, { fetchImpl, retries: 1, timeoutMs: 12000 });
  const r = JSON.parse(raw)?.chart?.result?.[0];
  checkSymbol(r?.meta, pair);
  if (!['1h', '60m'].includes(r.meta.dataGranularity)) throw new Error('Interval harga bukan H1');
  const q = r.indicators?.quote?.[0] || {};
  const openClose = [start, end].map((ts) => {
    const i = r.timestamp.indexOf(ts);
    const px = q.open?.[i];
    if (i < 0 || r.timestamp.lastIndexOf(ts) !== i || !Number.isFinite(px) || px <= 0) {
      throw new Error('Harga tepat UTC tidak tersedia untuk ' + pair);
    }
    return px;
  });
  let high = -Infinity;
  let low = Infinity;
  for (let i = 0; i < r.timestamp.length; i++) {
    const ts = r.timestamp[i];
    if (ts < start || ts >= end) continue;
    const h = Number(q.high?.[i]);
    const l = Number(q.low?.[i]);
    if (Number.isFinite(h) && h > 0 && h > high) high = h;
    if (Number.isFinite(l) && l > 0 && l < low) low = l;
  }
  return {
    openClose,
    high: Number.isFinite(high) && high > 0 ? high : null,
    low: Number.isFinite(low) && low < Infinity ? low : null,
  };
}

async function fetchExactHours(pair, week, fetchImpl = fetch) {
  const win = await fetchWeeklyH1Window(pair, week, fetchImpl);
  return win.openClose;
}

function epochToUtcDate(epochSec) {
  return new Date(Number(epochSec) * 1000).toISOString().slice(0, 10);
}

function parseYahooChartJson(obj, pair, timestamps = {}) {
  const r0 = obj?.chart?.result?.[0];
  if (!r0) return {};
  if (pair) checkSymbol(r0.meta, pair);
  if (r0.meta?.exchangeTimezoneName !== 'Europe/London') throw new Error('Zona waktu FX tidak dikenal');
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/London', dateStyle:'short', timeStyle:'medium' });
  const ts = Array.isArray(r0.timestamp) ? r0.timestamp : [];
  const q = r0.indicators?.quote?.[0] || {};
  const opens = q.open || [];
  const highs = q.high || [];
  const lows = q.low || [];
  const closes = q.close || [];
  const bars = {};
  for (let i = 0; i < ts.length; i++) {
    const o = opens[i];
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    if (o == null || h == null || l == null || c == null) continue;
    const no = Number(o), nh = Number(h), nl = Number(l), nc = Number(c);
    if (!Number.isFinite(no) || !Number.isFinite(nh) || !Number.isFinite(nl) || !Number.isFinite(nc)) continue;
    if (no <= 0 || nc <= 0 || !Number.isSafeInteger(ts[i])) continue;
    const [dt, time] = formatter.format(new Date(ts[i]*1000)).split(' ');
    if (time !== '00:00:00' || [0,6].includes(new Date(dt).getUTCDay()) || nl <= 0 || nh < nl) continue;
    if (bars[dt]) throw new Error('Tanggal FX duplikat ' + dt);
    timestamps[dt] = ts[i];
    bars[dt] = [no, Math.max(nh,no,nc), Math.min(nl,no,nc), nc];
  }
  return bars;
}

function candlesArrayToDailyMap(candles) {
  const bars = {};
  if (!Array.isArray(candles)) return bars;
  for (const c of candles) {
    if (!c || c.t == null) continue;
    const no = Number(c.o), nh = Number(c.h), nl = Number(c.l), nc = Number(c.c);
    if (!Number.isFinite(no) || !Number.isFinite(nh) || !Number.isFinite(nl) || !Number.isFinite(nc)) continue;
    if (no <= 0 || nc <= 0) continue;
    const dt = epochToUtcDate(c.t);
    bars[dt] = [no, nh, nl, nc];
  }
  return bars;
}

async function fetchSingleFxDaily(pair, {
  fetchImpl = fetch,
  redisCmd = null,
  fallbackFetchers = ohlcvFetch,
  timeoutMs = 15000,
  retries = 2,
  retryDelayMs = 400,
} = {}) {
  const yahooSym = `${pair}=X`;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?range=1y&interval=1d`;
  let yahooErr = null;
  try {
    const txt = await fetchTextWithRetry(url, { timeoutMs, retries, fetchImpl, retryDelayMs });
    const timestamps = {};
    const parsed = parseYahooChartJson(JSON.parse(txt), pair, timestamps);
    if (Object.keys(parsed).length >= MIN_FX_DAYS) {
      return { bars: parsed, source: 'yahoo', timestamps };
    }
    yahooErr = new Error(`Yahoo ${pair} hanya ${Object.keys(parsed).length} hari`);
  } catch (e) {
    yahooErr = e;
  }

  // Fallback 1: cache OHLCV internal di Redis (ohlcv:<PAIR>=X:1d)
  if (typeof redisCmd === 'function') {
    try {
      const raw = await redisCmd('GET', `ohlcv:${yahooSym}:1d`);
      if (raw) {
        const parsedCache = typeof raw === 'string' ? JSON.parse(raw) : raw;
        const candles = Array.isArray(parsedCache) ? parsedCache : parsedCache?.candles;
        const bars = candlesArrayToDailyMap(candles);
        if (Object.keys(bars).length >= MIN_FX_DAYS) {
          return { bars, source: 'redis_ohlcv_cache', yahooError: yahooErr?.message };
        }
      }
    } catch (_) { /* lanjut ke fallback berikutnya */ }
  }

  // Fallback 2: Twelve Data (api/_ohlcv_fetch.js)
  if (fallbackFetchers && typeof fallbackFetchers.fetchFallbackCandles === 'function' && process.env.TWELVEDATA_API_KEY) {
    try {
      const candles = await fallbackFetchers.fetchFallbackCandles(yahooSym, '1d');
      const bars = candlesArrayToDailyMap(candles);
      if (Object.keys(bars).length >= MIN_FX_DAYS) {
        return { bars, source: 'twelvedata', yahooError: yahooErr?.message };
      }
    } catch (_) { /* lanjut ke fallback Deriv */ }
  }

  // Fallback 3: Deriv WebSocket (api/_ohlcv_fetch.js)
  if (fallbackFetchers && typeof fallbackFetchers.fetchDerivCandles === 'function') {
    try {
      const candles = await fallbackFetchers.fetchDerivCandles(yahooSym, '1d', 220);
      const bars = candlesArrayToDailyMap(candles);
      if (Object.keys(bars).length >= MIN_FX_DAYS) {
        return { bars, source: 'deriv', yahooError: yahooErr?.message };
      }
    } catch (_) { /* habis fallback */ }
  }

  throw yahooErr || new Error(`Gagal mengambil data FX harian untuk ${pair}`);
}

// Fetch 10 pair FX secara staggered (2 batch x 5 pair) agar ramah rate-limit Yahoo.
async function fetchFxDailyAll({
  pairs = PAIRS_5C,
  fetchImpl = fetch,
  redisCmd = null,
  fallbackFetchers = ohlcvFetch,
  timeoutMs = 15000,
  retries = 2,
  retryDelayMs = 400,
  batchDelayMs = 200,
} = {}) {
  const fx = {};
  const timestamps = {};
  const sources = {};
  const errors = {};
  const batches = [pairs.slice(0, 5), pairs.slice(5)];

  for (let bi = 0; bi < batches.length; bi++) {
    const batch = batches[bi];
    if (!batch.length) continue;
    if (bi > 0 && batchDelayMs > 0) await sleep(batchDelayMs);
    const results = await Promise.allSettled(
      batch.map((p) => fetchSingleFxDaily(p, { fetchImpl, redisCmd, fallbackFetchers, timeoutMs, retries, retryDelayMs }))
    );
    for (let i = 0; i < batch.length; i++) {
      const pair = batch[i];
      const r = results[i];
      if (r.status === 'fulfilled') {
        fx[pair] = r.value.bars;
        sources[pair] = r.value.source;
        timestamps[pair] = r.value.timestamps;
      } else {
        fx[pair] = {};
        sources[pair] = 'error';
        errors[pair] = r.reason?.message || String(r.reason);
      }
    }
  }
  return { fx, sources, errors, timestamps };
}

function diffCalendarDays(dateIsoA, dateIsoB) {
  const ta = Date.parse(`${dateIsoA}T00:00:00Z`);
  const tb = Date.parse(`${dateIsoB}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return Infinity;
  return Math.round((ta - tb) / 86400000);
}

// Guard kesegaran data sebelum membekukan sinyal:
// - Setiap yield 2Y harus punya data <= cutoffFriday, umur <= 4 hari kalender, dan >= 61 observasi (untuk chg60d).
// - Setiap 10 pair FX harus punya >= 61 hari kerja <= cutoffFriday dan tanggal terakhir <= 2 hari kalender.
function validateDataFreshness({
  yields,
  fx,
  cutoffFriday,
  maxStaleDays = STALENESS_MAX_DAYS,
  minFxDays = MIN_FX_DAYS,
}) {
  const issues = [];
  function hasGap(dates) {
    return dates.slice(-61).some((d,i,a) => i && diffCalendarDays(d,a[i-1]) > 10);
  }
  const yieldAgeDays = {};
  const fxCounts = {};

  for (const c of YLD_CCYS) {
    const series = (yields && yields[c]) || {};
    const dates = Object.keys(series).filter((d) => d <= cutoffFriday).sort();
    if (dates.length < 61) {
      issues.push(`yield_${c}_insufficient_history:${dates.length}<61`);
      yieldAgeDays[c] = null;
      continue;
    }
    if (hasGap(dates) || dates.slice(-61).some(d => !Number.isFinite(series[d]))) issues.push('yield_gap_' + c);
    const latest = dates[dates.length - 1];
    const age = diffCalendarDays(cutoffFriday, latest);
    yieldAgeDays[c] = age;
    if (age > maxStaleDays) {
      issues.push(`yield_${c}_stale:${latest}(${age}d>${maxStaleDays}d)`);
    }
  }

  if (fx) {
    for (const p of PAIRS_5C) {
      const bars = (fx && fx[p]) || {};
      const dates = Object.keys(bars).filter((d) => d <= cutoffFriday).sort();
      fxCounts[p] = dates.length;
      if (dates.length < minFxDays) {
        issues.push(`fx_${p}_insufficient_history:${dates.length}<${minFxDays}`);
        continue;
      }
      const latest = dates[dates.length - 1];
      const age = diffCalendarDays(cutoffFriday, latest);
      if (hasGap(dates)) issues.push('fx_gap_' + p);
      if (age > Math.min(2, maxStaleDays)) {
        issues.push(`fx_${p}_stale:${latest}(${age}d>${Math.min(2,maxStaleDays)}d)`);
      }
    }
  }

  return {
    ok: issues.length === 0,
    code: issues.length === 0 ? 'OK' : 'DATA_STALE',
    issues,
    yieldAgeDays,
    fxCounts,
  };
}

module.exports = {
  parseGiltZip, fetchExactHours, fetchWeeklyH1Window,
  YLD_CCYS,
  PAIRS_5C,
  YIELD_CACHE_KEY,
  LEDGER_KEY,
  MAX_YIELD_DAYS,
  STALENESS_MAX_DAYS,
  MIN_FX_DAYS,
  parseCsvLine,
  parseUsdTreasuryCsv,
  parseEcbYieldCsv,
  parseMofJgbCsv,
  parseBocValetCsv,
  parseBoeGiltCsv,
  trimSeries,
  mergeYieldCache,
  fetchTextWithRetry,
  fetchOfficialYields,
  parseYahooChartJson,
  candlesArrayToDailyMap,
  fetchSingleFxDaily,
  fetchFxDailyAll,
  diffCalendarDays,
  validateDataFreshness,
};
