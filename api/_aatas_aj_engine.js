// api/_aatas_aj_engine.js — Mesin Matematis Murni Mesin 2: PLAN AJ (Pekan Tenang)
// Underscore prefix = modul internal, tidak memakan slot Vercel Serverless Function.
//
// ATURAN BEKU PLAN AJ (JANGAN DIOPTIMASI):
//   - 7 mode berurutan prioritas: naive-730, naive-913, naive-rolling (1095d),
//     naive-1278, naive-1460, consensus-730, consensus-rolling (1095d).
//   - Driver makro jelas (|z| >= 0.75, searah, strength >= 1.5 atau >= 2 keluarga
//     atau kejutan suku bunga >= 0.125%) pada 3 sesi terakhir pekan lalu.
//   - Lawan strict_neutral (|growth| <= 0.15 dan |inflation| <= 0.15).
//   - Filter pekan tenang: driver bebas event High-Impact FF pada pekan sasaran.
//   - Filter teknikal Senin lalu Selasa 08:00 New York: bebas berita High-Impact
//     +-60 menit, tren H4 selesai searah, ATR14 Wilder harian.
//   - Pemicu utama (naive-730): gerak searah 0.05 ATR (08:00-09:00 NY) atau masuk 09:00 NY.
//   - Pemicu tambahan (6 mode lain): tunggu 09:00 NY, gerak searah < 0.025 ATR.
//   - SL 1.0 ATR, TP 1.5 ATR, keluar paksa 15:55 NY hari kerja berikutnya.
//   - Mode terkunci PAPER_ONLY (saran entry simulasi, tanpa order broker).

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { buildMacroPillarScores, standardizeMacroHistory } = require('./_macro_surprise');

const ENGINE_ID = 'PLAN_AJ_QUIET_V1';
const ENGINE_MODE = 'PAPER_ONLY';
const MODES = [
  'naive-730',
  'naive-913',
  'naive-rolling',
  'naive-1278',
  'naive-1460',
  'consensus-730',
  'consensus-rolling',
];

const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD'];
const PAIRS_28 = [
  'AUDCAD', 'AUDCHF', 'AUDJPY', 'AUDNZD', 'AUDUSD',
  'CADCHF', 'CADJPY', 'CHFJPY',
  'EURAUD', 'EURCAD', 'EURCHF', 'EURGBP', 'EURJPY', 'EURNZD', 'EURUSD',
  'GBPAUD', 'GBPCAD', 'GBPCHF', 'GBPJPY', 'GBPNZD', 'GBPUSD',
  'NZDCAD', 'NZDCHF', 'NZDJPY', 'NZDUSD',
  'USDCAD', 'USDCHF', 'USDJPY',
];

const RATE_NAMES = {
  USD: 'Federal Funds Rate',
  EUR: 'Main Refinancing Rate',
  GBP: 'Official Bank Rate',
  AUD: 'Cash Rate',
  NZD: 'Official Cash Rate',
  CAD: 'Overnight Rate',
  CHF: 'SNB Policy Rate',
  JPY: 'BOJ Policy Rate',
};

const TV_RATE_TITLES = new Set([
  'Interest Rate',
  'RBNZ Interest Rate Decision',
  'SNB Interest Rate Decision',
  'RBA Interest Rate Decision',
  'ECB Interest Rate Decision',
  'BoJ Interest Rate Decision',
  'BoE Interest Rate Decision',
]);

// Spread tipikal (pip) untuk perhitungan estimasi biaya 1x & 2x (selaras MIFX/Exness)
const TYPICAL_SPREAD_PIPS = {
  EURUSD: 0.2, GBPUSD: 0.8, USDJPY: 1.1, USDCAD: 1.0, AUDUSD: 0.5, NZDUSD: 0.9, USDCHF: 0.8,
  EURJPY: 1.0, EURGBP: 0.6, EURCAD: 1.1, EURAUD: 1.2, EURCHF: 0.9, EURNZD: 1.8,
  GBPJPY: 2.4, GBPCAD: 1.3, GBPAUD: 1.6, GBPCHF: 1.5, GBPNZD: 2.2,
  AUDJPY: 1.3, AUDCAD: 1.1, AUDCHF: 0.8, AUDNZD: 1.3,
  CADJPY: 1.3, CADCHF: 1.2, CHFJPY: 1.5,
  NZDJPY: 1.4, NZDCAD: 1.5, NZDCHF: 1.4,
};

function pipSize(pair) {
  return String(pair || '').endsWith('JPY') ? 0.01 : 0.0001;
}

function roundN(x, digits) {
  const f = 10 ** digits;
  return Math.round((Number(x) + Number.EPSILON) * f) / f;
}

function addDaysIso(dateIso, days) {
  const t = Date.parse(`${dateIso}T00:00:00Z`);
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

function utcDayOfWeek(dateIso) {
  return new Date(Date.parse(`${dateIso}T00:00:00Z`)).getUTCDay();
}

function advanceBusinessDays(dateIso, count) {
  let cur = dateIso;
  let rem = count;
  while (rem > 0) {
    cur = addDaysIso(cur, 1);
    const dow = utcDayOfWeek(cur);
    if (dow >= 1 && dow <= 5) rem--;
  }
  return cur;
}

// Konversi waktu lokal America/New_York (DST otomatis EST/EDT) ke epoch ms UTC.
const NY_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function getNyParts(utcMs) {
  const parts = NY_FMT.formatToParts(new Date(utcMs));
  const m = {};
  for (const p of parts) {
    if (p.type !== 'literal') m[p.type] = Number(p.value);
  }
  return {
    dateIso: `${String(m.year).padStart(4, '0')}-${String(m.month).padStart(2, '0')}-${String(m.day).padStart(2, '0')}`,
    hour: m.hour,
    minute: m.minute,
  };
}

function nyLocalToUtcMs(dateIso, hour, minute = 0) {
  const [y, mo, d] = dateIso.split('-').map(Number);
  // Tebakan awal EST (UTC-5), lalu koreksi 1 langkah bila EDT (UTC-4)
  let guess = Date.UTC(y, mo - 1, d, hour + 5, minute, 0);
  for (let i = 0; i < 2; i++) {
    const got = getNyParts(guess);
    const gotMs = Date.UTC(
      Number(got.dateIso.slice(0, 4)),
      Number(got.dateIso.slice(5, 7)) - 1,
      Number(got.dateIso.slice(8, 10)),
      got.hour,
      got.minute
    );
    const wantMs = Date.UTC(y, mo - 1, d, hour, minute);
    const diff = wantMs - gotMs;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

// Settlement NY (17:00 America/New_York)
function settlementUtcMs(dateIso) {
  return nyLocalToUtcMs(dateIso, 17, 0);
}

// Session day NY: jam >= 17:00 NY masuk hari kerja berikutnya
function nySessionDay(utcMs) {
  const p = getNyParts(utcMs);
  return p.hour >= 17 ? addDaysIso(p.dateIso, 1) : p.dateIso;
}

function canonicalStringify(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(canonicalStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(val[k])).join(',') + '}';
}

function computeHash(obj) {
  const clone = { ...obj };
  delete clone.hash;
  return crypto.createHash('sha256').update(canonicalStringify(clone), 'utf8').digest('hex');
}

// Kompresi compact histori makro (hanya field inti yang dibutuhkan _macro_surprise.js)
function compactMacroRow(r) {
  return {
    id: r.id,
    currency: r.currency,
    title: r.title || '',
    time_ms: Number(r.time_ms),
    actual: r.actual == null ? null : Number(r.actual),
    forecast: r.forecast == null ? null : Number(r.forecast),
    pillar: r.pillar,
    family: r.family,
    series: r.series,
    inverse: Boolean(r.inverse),
    cadence: r.cadence || 'monthly',
    observed_at: r.observed_at || new Date(Number(r.time_ms)).toISOString(),
  };
}

function packMacroRows(rows, { keepDays = 1520, nowMs = Date.now() } = {}) {
  const floorMs = nowMs - keepDays * 86400000;
  const dedup = new Map();
  for (const r of rows || []) {
    if (!r || !r.id || !Number.isFinite(Number(r.time_ms))) continue;
    if (Number(r.time_ms) < floorMs) continue;
    dedup.set(r.id, compactMacroRow(r));
  }
  const sorted = [...dedup.values()].sort((a, b) => a.time_ms - b.time_ms);
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(sorted), 'utf8'));
  return {
    count: sorted.length,
    updated_utc: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    data_gz_b64: gz.toString('base64'),
  };
}

function unpackMacroRows(packed) {
  if (!packed || !packed.data_gz_b64) return [];
  const raw = zlib.gunzipSync(Buffer.from(packed.data_gz_b64, 'base64')).toString('utf8');
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

// ── Logika inti clear_driver & strict_neutral (paritas scripts/backtest_quiet_transition.py) ──

function clearDriver(releases) {
  const material = (releases || []).filter((r) => Math.abs(r.score) >= 0.75);
  if (!material.length) return null;
  const signs = new Set(material.map((r) => (r.score > 0 ? 1 : -1)));
  if (signs.size !== 1) return null;
  const families = new Set(material.map((r) => r.family));
  const strength = Math.max(...material.map((r) => Math.abs(r.score)));
  const explicitRate = families.has('policy_rate');
  if (strength < 1.5 && families.size < 2 && !explicitRate) return null;
  const lastReleaseMs = Math.max(...material.map((r) => r.atMs));
  const titles = [...new Set(material.map((r) => r.title))];
  return {
    direction: [...signs][0],
    strength: roundN(strength, 4),
    families: families.size,
    lastReleaseMs,
    titles,
  };
}

function isStrictlyNeutral(scoresObj) {
  if (!scoresObj) return false;
  return (
    scoresObj.growth != null &&
    scoresObj.inflation != null &&
    Math.abs(scoresObj.growth) <= 0.15 &&
    Math.abs(scoresObj.inflation) <= 0.15
  );
}

// Hitung skor pilar makro dan kandidat strict_neutral untuk 1 mode PLAN AJ
function screenSingleMode({ mode, weekMonday, macroRows, ffWeekHighCounts, policyReleases, asOfMs }) {
  const [method, durStr] = mode.split('-');
  const days = durStr === 'rolling' ? 1095 : Number(durStr);
  const openAtMs = settlementUtcMs(addDaysIso(weekMonday, -1)); // Minggu 17:00 NY
  const startMs = settlementUtcMs(addDaysIso(weekMonday, -6));  // Selasa 17:00 NY pekan lalu (3 sesi terakhir)
  const endMs = settlementUtcMs(addDaysIso(weekMonday, -3));    // Jumat 17:00 NY pekan lalu
  const floorMs = openAtMs - days * 86400000;

  const sorted = [...(macroRows || [])]
    .filter((r) => r && Number.isFinite(r.time_ms) && r.time_ms < asOfMs)
    .sort((a, b) => a.time_ms - b.time_ms);

  const memory = new Map();
  const matched = [];
  for (const r of sorted) {
    const key = `${r.currency}|${r.series}`;
    const prev = memory.get(key);
    if (prev && prev.time_ms < r.time_ms && r.time_ms >= floorMs && r.forecast != null) {
      matched.push({
        ...r,
        forecast: method !== 'consensus' ? prev.actual : r.forecast,
      });
    }
    if (r.actual != null) memory.set(key, r);
  }

  // Skor pilar per mata uang (buildMacroPillarScores)
  const { currencies } = buildMacroPillarScores(matched, { asOfMs: openAtMs - 1 });
  const scores = {};
  for (const c of CURRENCIES) {
    const row = currencies[c] || { growth: {}, inflation: {} };
    const g = row.growth && row.growth.family_count >= 2 ? row.growth.score : null;
    const inf = row.inflation && row.inflation.family_count >= 1 ? row.inflation.score : null;
    const valid = [g, inf].filter((v) => v != null);
    const data = valid.length === 2 ? (g + inf) / 2 : (valid.length === 1 ? valid[0] : null);
    scores[c] = { growth: g, inflation: inf, data };
  }

  // Standardized surprise rilis pada 3 sesi terakhir pekan lalu
  const stdRows = standardizeMacroHistory(matched);
  const releases = [];
  for (const r of stdRows) {
    if (!Number.isFinite(r.standardized_surprise)) continue;
    if (/^(final|revised|revision)\b/i.test(String(r.title || ''))) continue;
    if (r.time_ms >= startMs && r.time_ms < endMs) {
      releases.push({
        atMs: r.time_ms,
        currency: r.currency,
        family: r.family,
        title: r.title,
        score: r.standardized_surprise,
      });
    }
  }
  for (const pr of policyReleases || []) {
    if (pr.atMs >= startMs && pr.atMs < endMs) releases.push(pr);
  }

  const byCcy = {};
  for (const r of releases) {
    (byCcy[r.currency] = byCcy[r.currency] || []).push(r);
  }
  const drivers = {};
  for (const c of CURRENCIES) {
    drivers[c] = clearDriver(byCcy[c] || []);
  }

  const candidates = [];
  for (const pair of PAIRS_28) {
    const base = pair.slice(0, 3);
    const quote = pair.slice(3);
    const choices = [];
    for (const [src, rival] of [[base, quote], [quote, base]]) {
      const drv = drivers[src];
      if (!drv) continue;
      if (drivers[rival]) continue; // lawan tidak boleh punya driver aktif
      const rivalObj = scores[rival];
      if (!rivalObj || rivalObj.data == null || Math.abs(rivalObj.data) > 0.15) continue;
      if (!isStrictlyNeutral(rivalObj)) continue;
      // Filter pekan tenang: driver bebas berita High-Impact pada pekan target
      if ((ffWeekHighCounts[src] || 0) > 0) continue;
      choices.push({ drv, src, rival, rivalObj });
    }
    if (!choices.length) continue;
    choices.sort((a, b) =>
      (b.drv.strength - a.drv.strength) ||
      (b.drv.families - a.drv.families) ||
      (b.drv.lastReleaseMs - a.drv.lastReleaseMs) ||
      a.src.localeCompare(b.src)
    );
    const pick = choices[0];
    const tradeDir = pick.src === base ? pick.drv.direction : -pick.drv.direction;
    candidates.push({
      mode,
      is_primary: mode === 'naive-730',
      week: weekMonday,
      pair,
      driver: pick.src,
      opponent: pick.rival,
      trade_direction: tradeDir,
      action: tradeDir > 0 ? 'BUY' : 'SELL',
      driver_strength: pick.drv.strength,
      driver_families: pick.drv.families,
      driver_releases: pick.drv.titles.slice(0, 4).join(' | '),
      opponent_growth: roundN(pick.rivalObj.growth, 4),
      opponent_inflation: roundN(pick.rivalObj.inflation, 4),
    });
  }

  // Urutkan kandidat terkuat dulu (konsisten dengan urutan seleksi PLAN AJ)
  candidates.sort((a, b) =>
    (b.driver_strength - a.driver_strength) ||
    (b.driver_families - a.driver_families) ||
    a.pair.localeCompare(b.pair)
  );

  return {
    mode,
    matched_count: matched.length,
    drivers: CURRENCIES.filter((c) => Boolean(drivers[c])),
    candidates,
  };
}

// Jalankan saringan 7 mode PLAN AJ untuk pekan Monday target
function screenWeekAllModes({ weekMonday, macroRows, ffEvents = [], tvRows = [], asOfMs = Date.now() }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(weekMonday || '')) || utcDayOfWeek(weekMonday) !== 1) {
    throw new Error(`weekMonday harus hari Senin YYYY-MM-DD, diterima: ${weekMonday}`);
  }
  const openAtMs = settlementUtcMs(addDaysIso(weekMonday, -1));
  const closeWeekMs = settlementUtcMs(addDaysIso(weekMonday, 4));
  const startMs = settlementUtcMs(addDaysIso(weekMonday, -6));
  const endMs = settlementUtcMs(addDaysIso(weekMonday, -3));

  // Hitung jumlah event High-Impact FF per mata uang di pekan sasaran
  const ffWeekHighCounts = {};
  const ffHighTimesByCcy = {};
  for (const ev of ffEvents || []) {
    if (!ev || ev.impact !== 'High') continue;
    const ms = Number(ev.time_ms);
    if (!Number.isFinite(ms)) continue;
    const c = String(ev.currency || '').toUpperCase();
    if (!CURRENCIES.includes(c)) continue;
    (ffHighTimesByCcy[c] = ffHighTimesByCcy[c] || []).push(ms);
    if (ms >= openAtMs && ms < closeWeekMs) {
      ffWeekHighCounts[c] = (ffWeekHighCounts[c] || 0) + 1;
    }
  }

  // Deteksi kejutan keputusan suku bunga bank sentral pada pekan lalu (>= 0.125%)
  const policyReleases = [];
  for (const ev of ffEvents || []) {
    const c = String(ev.currency || '').toUpperCase();
    if (!RATE_NAMES[c] || ev.title !== RATE_NAMES[c]) continue;
    const ms = Number(ev.time_ms);
    if (!(ms >= startMs && ms < endMs)) continue;
    const fcStr = String(ev.forecast || '').trim();
    if (!fcStr.endsWith('%')) continue;
    const fc = Number(fcStr.slice(0, -1));
    if (!Number.isFinite(fc)) continue;
    const matches = (tvRows || []).filter((r) =>
      String(r.currency || '').toUpperCase() === c &&
      TV_RATE_TITLES.has(r.title) &&
      Math.abs(Date.parse(r.date) - ms) < 60000
    );
    if (matches.length === 1 && Number.isFinite(Number(matches[0].actualRaw))) {
      const diff = Number(matches[0].actualRaw) - fc;
      if (Math.abs(diff) >= 0.125) {
        policyReleases.push({ atMs: ms, currency: c, family: 'policy_rate', title: ev.title, score: 8 * diff });
      }
    }
  }

  const screens = {};
  const orderedCandidates = [];
  const seenPairs = new Set();
  for (const mode of MODES) {
    const res = screenSingleMode({ mode, weekMonday, macroRows, ffWeekHighCounts, policyReleases, asOfMs });
    screens[mode] = res;
    for (const cand of res.candidates) {
      const key = `${cand.pair}|${cand.trade_direction}`;
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        orderedCandidates.push(cand);
      }
    }
  }

  return {
    engine: ENGINE_ID,
    mode: ENGINE_MODE,
    week: weekMonday,
    as_of_utc: new Date(asOfMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ff_week_high_counts: ffWeekHighCounts,
    ff_high_times_by_ccy: ffHighTimesByCcy,
    ordered_candidates: orderedCandidates,
    decision: orderedCandidates.length ? 'candidate_found' : 'no_macro_candidate',
    screens_summary: Object.fromEntries(
      MODES.map((m) => [m, { drivers: screens[m].drivers, pairs: screens[m].candidates.map((x) => x.pair) }])
    ),
  };
}

// ── Teknikal PLAN AJ: Tren H4 (paritas backtest_quiet_calendar.py) & Wilder ATR14 ──

function computeH4Trend(h1Bars, h4CloseUtcMs) {
  // h1Bars: array [{ t_ms, o, h, l, c }] terurut menaik
  const byTs = new Map();
  for (const b of h1Bars || []) byTs.set(b.t_ms, b);
  const h4Map = new Map();
  for (const b of h1Bars || []) {
    const closeMs = b.t_ms + 3600000;
    const hr = new Date(closeMs).getUTCHours();
    if (hr % 4 !== 0) continue;
    const b1 = byTs.get(closeMs - 1 * 3600000);
    const b2 = byTs.get(closeMs - 2 * 3600000);
    const b3 = byTs.get(closeMs - 3 * 3600000);
    const b4 = byTs.get(closeMs - 4 * 3600000);
    if (b1 && b2 && b3 && b4) {
      h4Map.set(closeMs, b1.c);
    }
  }
  const closes = [...h4Map.keys()].filter((t) => t <= h4CloseUtcMs).sort((a, b) => a - b);
  if (closes.length < 7) return 0;
  const idx = closes.length - 1;
  const at = closes[idx];
  if (at - closes[idx - 6] > 5 * 86400000) return 0;
  const priorMean = closes.slice(idx - 6, idx).reduce((acc, t) => acc + h4Map.get(t), 0) / 6;
  const curClose = h4Map.get(at);
  return curClose > priorMean ? 1 : (curClose < priorMean ? -1 : 0);
}

function computeWilderAtr14(h1Bars, beforeDayIso) {
  const bySess = new Map();
  for (const b of h1Bars || []) {
    const sDay = nySessionDay(b.t_ms);
    if (sDay >= beforeDayIso) continue;
    if (!bySess.has(sDay)) bySess.set(sDay, []);
    bySess.get(sDay).push(b);
  }
  const days = [...bySess.keys()].sort();
  const trs = [];
  let prevClose = null;
  let atr = null;
  for (const d of days) {
    const bars = bySess.get(d);
    if (bars.length < 12) continue;
    const hi = Math.max(...bars.map((x) => x.h));
    const lo = Math.min(...bars.map((x) => x.l));
    const cl = bars[bars.length - 1].c;
    const tr = prevClose == null ? (hi - lo) : Math.max(hi - lo, Math.abs(hi - prevClose), Math.abs(lo - prevClose));
    prevClose = cl;
    trs.push(tr);
    if (trs.length === 14) {
      atr = trs.reduce((a, b) => a + b, 0) / 14;
    } else if (atr != null) {
      atr = (atr * 13 + tr) / 14;
    }
  }
  return atr;
}

function isNearHighImpact(ffHighTimesByCcy, pair, targetMs, bufferMs = 3600000) {
  const base = pair.slice(0, 3);
  const quote = pair.slice(3);
  const times = [...(ffHighTimesByCcy[base] || []), ...(ffHighTimesByCcy[quote] || [])];
  return times.some((t) => Math.abs(t - targetMs) <= bufferMs);
}

// Evaluasi kandidat pada 08:00 NY (Senin atau Selasa) -> hasilkan saran entry lengkap (Entry, Trigger, SL, TP, Expiry)
function evaluateAjEntry({ candidate, h1Bars, ffHighTimesByCcy, entryDayIso, generatedUtc = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }) {
  const entryUtcMs = nyLocalToUtcMs(entryDayIso, 8, 0);
  const fallback09UtcMs = nyLocalToUtcMs(entryDayIso, 9, 0);
  if (isNearHighImpact(ffHighTimesByCcy || {}, candidate.pair, entryUtcMs)) {
    return { ok: false, reason: 'near_high_impact_08ny' };
  }
  const entryHr = new Date(entryUtcMs).getUTCHours();
  const h4CloseUtcMs = entryUtcMs - (entryHr % 4) * 3600000;
  const h4Trend = computeH4Trend(h1Bars, h4CloseUtcMs);
  if (h4Trend !== candidate.trade_direction) {
    return { ok: false, reason: 'h4_trend_mismatch', h4_trend: h4Trend };
  }
  const atr14 = computeWilderAtr14(h1Bars, entryDayIso);
  if (!Number.isFinite(atr14) || atr14 <= 0) {
    return { ok: false, reason: 'insufficient_atr14' };
  }
  // Harga acuan: bar H1 08:00 NY atau penutupan bar terakhir sebelum 08:00 NY
  const sorted = [...(h1Bars || [])].sort((a, b) => a.t_ms - b.t_ms);
  const bar08 = sorted.find((b) => b.t_ms === entryUtcMs) || sorted.filter((b) => b.t_ms <= entryUtcMs).pop();
  if (!bar08) return { ok: false, reason: 'missing_08ny_price' };
  const entryRef = bar08.t_ms === entryUtcMs ? bar08.o : bar08.c;
  const dir = candidate.trade_direction;
  const digits = candidate.pair.endsWith('JPY') ? 3 : 5;
  const triggerRatio = candidate.is_primary ? 0.05 : 0.025;
  const triggerPrice = roundN(entryRef + dir * triggerRatio * atr14, digits);
  const slPrice = roundN(entryRef - dir * 1.0 * atr14, digits);
  const tpPrice = roundN(entryRef + dir * 1.5 * atr14, digits);
  const nextBizDay = advanceBusinessDays(entryDayIso, 1);
  const expiryUtcMs = nyLocalToUtcMs(nextBizDay, 15, 55);

  const signal = {
    engine: ENGINE_ID,
    mode: ENGINE_MODE,
    week: candidate.week,
    entry_day: entryDayIso,
    entry_window_start_utc: new Date(entryUtcMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    fallback_09ny_utc: new Date(fallback09UtcMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    expiry_utc: new Date(expiryUtcMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    generated_utc: generatedUtc,
    pair: candidate.pair,
    action: candidate.action,
    dir,
    driver: candidate.driver,
    opponent: candidate.opponent,
    source_mode: candidate.mode,
    is_primary: candidate.is_primary,
    driver_strength: candidate.driver_strength,
    driver_releases: candidate.driver_releases,
    entry_ref: roundN(entryRef, digits),
    trigger_ratio_atr: triggerRatio,
    trigger_price: triggerPrice,
    sl: slPrice,
    tp: tpPrice,
    atr14: roundN(atr14, digits + 1),
    h4_trend: h4Trend,
    status: 'OPEN_PROSPECTIVE',
    settled: null,
  };
  signal.hash = computeHash(signal);
  return { ok: true, signal };
}

// Hitung hasil tutup PLAN AJ pada bar H1 dengan paritas penuh:
//   - Cek trigger_price (0.05 ATR primary naive-730, 0.025 ATR 6 mode tambahan) di jendela 08:00..09:00 NY
//   - Jika tidak terpicu: 6 mode tambahan -> BATAL (cancelled_09ny_no_trigger); primary -> fallback harga 09:00 NY
//   - Konservatif: cek SL dulu sebelum TP pada bar sama, gap-through SL realistis (fill di Open jika gap)
//   - Estimasi swap inap dicatat (nights, swap_r) dan dibebankan di r_net_2x (konservatif seperti Goldie v3.11)
const AJ_SWAP_PIPS_NIGHT = 2.0;

function settleAjTrade({ entry, h1Bars, settledUtc = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }) {
  const startMs = Date.parse(entry.entry_window_start_utc);
  const fallback09Ms = entry.fallback_09ny_utc ? Date.parse(entry.fallback_09ny_utc) : (startMs + 3600000);
  const expiryMs = Date.parse(entry.expiry_utc);
  const dir = entry.dir;
  const atr = Number(entry.atr14);
  const digits = entry.pair.endsWith('JPY') ? 3 : 5;
  const isPrimary = Boolean(entry.is_primary);
  const triggerRatio = Number.isFinite(Number(entry.trigger_ratio_atr))
    ? Number(entry.trigger_ratio_atr)
    : (isPrimary ? 0.05 : 0.025);
  const triggerPx = Number.isFinite(Number(entry.trigger_price))
    ? Number(entry.trigger_price)
    : roundN(entry.entry_ref + dir * triggerRatio * atr, digits);

  const relevant = [...(h1Bars || [])]
    .filter((b) => b.t_ms >= startMs && b.t_ms <= expiryMs)
    .sort((a, b) => a.t_ms - b.t_ms);
  if (!relevant.length) throw new Error(`Bar H1 tidak tersedia untuk settle ${entry.pair}`);

  // 1. Cek jendela trigger 08:00..09:00 NY
  const trigBars = relevant.filter((b) => b.t_ms < fallback09Ms);
  const trigHitBar = trigBars.find((b) => (dir > 0 ? b.h >= triggerPx : b.l <= triggerPx));

  let entryPx;
  let entryMs;
  let entryReason;
  if (trigHitBar) {
    entryPx = triggerPx;
    entryMs = trigHitBar.t_ms;
    entryReason = 'triggered';
  } else if (!isPrimary) {
    return {
      settled_utc: settledUtc,
      exit_utc: new Date(fallback09Ms).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      entry_reason: 'cancelled_09ny_no_trigger',
      exit_reason: 'cancelled_09ny_no_trigger',
      cancelled: true,
      px_in: null,
      px_out: null,
      trigger_price: triggerPx,
      gap_sl: false,
      nights: 0,
      swap_r: 0,
      r_gross: 0,
      r_net_1x: 0,
      r_net_2x: 0,
    };
  } else {
    const bar09 = relevant.find((b) => b.t_ms === fallback09Ms)
      || relevant.find((b) => b.t_ms > fallback09Ms)
      || trigBars[trigBars.length - 1];
    entryPx = bar09 ? (bar09.t_ms === fallback09Ms ? bar09.o : bar09.c) : entry.entry_ref;
    entryMs = bar09 ? bar09.t_ms : fallback09Ms;
    entryReason = 'fallback_09ny';
  }

  // SL/TP mengikuti jarak 1.0 ATR / 1.5 ATR dari harga masuk aktual
  const slPx = roundN(entryPx - dir * 1.0 * atr, digits);
  const tpPx = roundN(entryPx + dir * 1.5 * atr, digits);

  const postEntryBars = relevant.filter((b) => (entryReason === 'triggered' ? b.t_ms > entryMs : b.t_ms >= entryMs));
  const scanBars = postEntryBars.length ? postEntryBars : [relevant[relevant.length - 1]];

  let exitPx = scanBars[scanBars.length - 1].c;
  let exitReason = 'time_exit';
  let exitMs = scanBars[scanBars.length - 1].t_ms + 3600000;
  let gapSl = false;

  for (const b of scanBars) {
    const hitSl = dir > 0 ? b.l <= slPx : b.h >= slPx;
    const hitTp = dir > 0 ? b.h >= tpPx : b.l <= tpPx;
    if (hitSl) {
      // Gap-through SL realistis: jika open sudah melewati SL, isi di open
      if (dir > 0 && b.o < slPx) {
        exitPx = b.o;
        gapSl = true;
      } else if (dir < 0 && b.o > slPx) {
        exitPx = b.o;
        gapSl = true;
      } else {
        exitPx = slPx;
      }
      exitReason = 'stop_loss';
      exitMs = b.t_ms;
      break;
    }
    if (hitTp) {
      exitPx = tpPx;
      exitReason = 'take_profit';
      exitMs = b.t_ms;
      break;
    }
  }

  const rawMove = (exitPx - entryPx) * dir;
  const ps = pipSize(entry.pair);
  const spPips = TYPICAL_SPREAD_PIPS[entry.pair] || 1.5;
  const cost1x = (spPips + 1.0) * ps; // spread + 1 pip slippage PP
  const cost2x = 2.0 * cost1x;
  const nights = Math.max(0, Math.floor(exitMs / 86400000) - Math.floor(entryMs / 86400000));
  const swapPx = nights * AJ_SWAP_PIPS_NIGHT * ps;
  return {
    settled_utc: settledUtc,
    exit_utc: new Date(exitMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    entry_reason: entryReason,
    exit_reason: exitReason,
    cancelled: false,
    px_in: roundN(entryPx, digits),
    px_out: roundN(exitPx, digits),
    trigger_price: triggerPx,
    sl_used: slPx,
    tp_used: tpPx,
    gap_sl: gapSl,
    nights,
    swap_r: roundN(swapPx / atr, 4),
    r_gross: roundN(rawMove / atr, 4),
    r_net_1x: roundN((rawMove - cost1x) / atr, 4),
    r_net_2x: roundN((rawMove - cost2x - swapPx) / atr, 4),
  };
}

function createEmptyAjLedger() {
  return {
    engine: ENGINE_ID,
    mode: ENGINE_MODE,
    screens: [],
    entries: [],
  };
}

module.exports = {
  ENGINE_ID,
  ENGINE_MODE,
  MODES,
  CURRENCIES,
  PAIRS_28,
  RATE_NAMES,
  TYPICAL_SPREAD_PIPS,
  pipSize,
  roundN,
  addDaysIso,
  utcDayOfWeek,
  advanceBusinessDays,
  getNyParts,
  nyLocalToUtcMs,
  settlementUtcMs,
  nySessionDay,
  computeHash,
  compactMacroRow,
  packMacroRows,
  unpackMacroRows,
  clearDriver,
  isStrictlyNeutral,
  screenSingleMode,
  screenWeekAllModes,
  computeH4Trend,
  computeWilderAtr14,
  isNearHighImpact,
  evaluateAjEntry,
  settleAjTrade,
  createEmptyAjLedger,
};
