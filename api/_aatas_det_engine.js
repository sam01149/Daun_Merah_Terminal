// api/_aatas_det_engine.js — Mesin Matematis Murni PLAN AK (E2_20_60_V2)
// Underscore prefix = modul internal, tidak memakan slot Vercel Serverless Function.
//
// ATURAN BEKU (JANGAN DIOPTIMASI):
//   - Universe: 5 mata uang yield harian {USD, EUR, JPY, CAD, GBP} -> 10 pair FX.
//   - Cutoff ketat: hanya data <= Jumat sebelum Senin target (nol look-ahead).
//   - Rumus: Score(c) = Z(0.5*Z(-ret20d) + 0.5*Z(-ret60d)) + 0.5*Z(y2_level) + 0.5*Z(y2_chg60d)
//   - Posisi: Long mata uang skor tertinggi vs Short skor terendah (1 pair/pekan).
//   - Unit risiko: 1R = sqrt(5) * Daily ATR20 (0.5R saat digabung Mesin 1 PLAN AJ 1.0R).
//   - Biaya: spread MIFX + 1.0 pip selip PP + swap 4 hari (1x dan stres 2x paralel).
//   - Mode terkunci PAPER_ONLY sampai n >= 100, CI95 > 0 (biaya 2x), DSR >= 0.95.

const crypto = require('node:crypto');
const { YLD_CCYS, PAIRS_5C } = require('./_aatas_det_data');

const ENGINE_ID = 'E2_20_60_V2';
const ENGINE_MODE = 'PAPER_ONLY';
const DEFAULT_N_TRIALS = 42;
const TARGET_FORWARD_N = 100;
const MIN_SCORE_SPREAD = 2.0;

// Disinkronkan dengan .cache/aatas-mifx-terms-20261212.json
// Format: [spread_pip, swap_long_pct_yr, swap_short_pct_yr]
// CADJPY tidak ada di file MIFX 2026-12-12, jangan beri biaya buatan.
const MIFX_TERMS = {
  EURUSD: [0.2, -3.07, 0.07],
  GBPUSD: [0.8, -1.73, -1.27],
  USDJPY: [1.1, 1.67, -4.67],
  USDCAD: [1.0, 0.79, -2.79],
  EURJPY: [1.0, 0.4, -2.4],
  EURGBP: [0.6, -2.85, -0.15],
  EURCAD: [1.1, -0.92, -1.08],
  GBPJPY: [2.4, 1.65, -3.65],
  GBPCAD: [1.3, -0.07, -2.93],
};

const PAIR_MAP = {};
for (const p of PAIRS_5C) {
  PAIR_MAP[`${p.slice(0, 3)}|${p.slice(3)}`] = [p, 1];
  PAIR_MAP[`${p.slice(3)}|${p.slice(0, 3)}`] = [p, -1];
}

function pipSize(pair) {
  return String(pair || '').endsWith('JPY') ? 0.01 : 0.0001;
}

function roundN(x, digits) {
  const f = 10 ** digits;
  return Math.round((Number(x) + Number.EPSILON) * f) / f;
}

function addDaysIso(dateIso, days) {
  const t = Date.parse(`${dateIso}T00:00:00Z`);
  if (!Number.isFinite(t)) throw new Error(`Tanggal tidak valid: ${dateIso}`);
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

function utcDayOfWeek(dateIso) {
  const t = Date.parse(`${dateIso}T00:00:00Z`);
  if (!Number.isFinite(t)) return -1;
  return new Date(t).getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
}

// Menentukan Senin target untuk op=signal:
// Minggu (0) -> besok (+1); Senin (1) -> hari ini; Selasa..Sabtu -> Senin pekan berjalan atau berikutnya.
function getTargetMondayUtc(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dow = d.getUTCDay();
  if (dow === 0) d.setUTCDate(d.getUTCDate() + 1);       // Minggu -> Senin besok
  else if (dow === 6) d.setUTCDate(d.getUTCDate() + 2);  // Sabtu -> Senin lusa
  else d.setUTCDate(d.getUTCDate() - (dow - 1));         // Senin..Jumat -> Senin pekan ini
  return d.toISOString().slice(0, 10);
}

// Menentukan Senin pekan yang baru selesai (setelah Jumat 20:00 UTC) untuk op=settle.
function getLastCompletedMondayUtc(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dow = d.getUTCDay();
  if (dow === 6) {
    d.setUTCDate(d.getUTCDate() - 5); // Sabtu -> Senin 5 hari lalu
  } else if (dow === 0) {
    d.setUTCDate(d.getUTCDate() - 6); // Minggu -> Senin 6 hari lalu
  } else if (dow === 5 && now.getUTCHours() >= 21) {
    d.setUTCDate(d.getUTCDate() - 4); // Jumat >= 20:00 UTC -> Senin 4 hari lalu
  } else {
    // Pekan berjalan belum selesai -> mundur ke Senin pekan sebelumnya
    d.setUTCDate(d.getUTCDate() - (dow - 1) - 7);
  }
  return d.toISOString().slice(0, 10);
}

function bisectRight(sortedArr, target) {
  let lo = 0;
  let hi = sortedArr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedArr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function getLast(seriesMap, sortedDates, target) {
  const idx = bisectRight(sortedDates, target) - 1;
  return idx >= 0 ? [sortedDates[idx], seriesMap[sortedDates[idx]]] : [null, null];
}

function getChg(seriesMap, sortedDates, target, lb) {
  const idx = bisectRight(sortedDates, target) - 1;
  return idx >= lb ? seriesMap[sortedDates[idx]] - seriesMap[sortedDates[idx - lb]] : null;
}

// Population Z-score (ddof=0) — paritas persis dengan numpy.mean / numpy.std di Python.
function zscoreDict(dict) {
  const keys = Object.keys(dict);
  const vals = keys.map((k) => Number(dict[k]));
  const n = vals.length;
  const mu = vals.reduce((a, b) => a + b, 0) / n;
  const variance = vals.reduce((a, v) => a + (v - mu) ** 2, 0) / n;
  const sd = Math.sqrt(variance);
  const out = {};
  for (let i = 0; i < n; i++) {
    out[keys[i]] = sd > 1e-12 ? (vals[i] - mu) / sd : 0.0;
  }
  return out;
}

// Terima baik schema Redis { USD: { "YYYY-MM-DD": val } } maupun schema Python { USD: { y2: { ... } } }.
function normalizeYieldsInput(yields) {
  const out = {};
  for (const c of YLD_CCYS) {
    const raw = yields && yields[c];
    if (raw && typeof raw === 'object' && raw.y2 && typeof raw.y2 === 'object') {
      out[c] = raw.y2;
    } else if (raw && typeof raw === 'object') {
      out[c] = raw;
    } else {
      out[c] = {};
    }
  }
  return out;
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

// Hitung sinyal mingguan beku E2_20_60 (fungsi murni, nol efek samping).
function computeSignal({ weekMonday, yields, fx, generatedUtc = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(weekMonday || '')) || utcDayOfWeek(weekMonday) !== 1) {
    throw new Error(`weekMonday harus hari Senin YYYY-MM-DD, diterima: ${weekMonday}`);
  }
  const cutoffFriday = addDaysIso(weekMonday, -3);
  const normYields = normalizeYieldsInput(yields);

  const pairDates = {};
  for (const p of PAIRS_5C) {
    if (!fx || !fx[p] || typeof fx[p] !== 'object') {
      throw new Error(`Data FX tidak ditemukan untuk ${p}`);
    }
    pairDates[p] = Object.keys(fx[p]).sort();
  }
  const y2Dates = {};
  for (const c of YLD_CCYS) {
    y2Dates[c] = Object.keys(normYields[c]).sort();
  }

  function basketMom(lb) {
    const rets = { USD: [], EUR: [], JPY: [], CAD: [], GBP: [] };
    for (const p of PAIRS_5C) {
      const ds = pairDates[p];
      const idx = bisectRight(ds, cutoffFriday) - 1;
      if (idx < lb) throw new Error(`Histori FX tidak cukup untuk ${p} (butuh ${lb + 1}, ada ${idx + 1})`);
      const cNow = fx[p][ds[idx]][3];
      const cPrev = fx[p][ds[idx - lb]][3];
      const r = Math.log(cNow / cPrev);
      rets[p.slice(0, 3)].push(r);
      rets[p.slice(3)].push(-r);
    }
    const meanMap = {};
    for (const c of YLD_CCYS) {
      meanMap[c] = rets[c].reduce((a, b) => a + b, 0) / rets[c].length;
    }
    return meanMap;
  }

  const m20 = basketMom(20);
  const m60 = basketMom(60);

  const neg20 = {};
  const neg60 = {};
  for (const c of YLD_CCYS) {
    neg20[c] = -m20[c];
    neg60[c] = -m60[c];
  }
  const z20 = zscoreDict(neg20);
  const z60 = zscoreDict(neg60);
  const revBlend = {};
  for (const c of YLD_CCYS) revBlend[c] = 0.5 * z20[c] + 0.5 * z60[c];
  const zr = zscoreDict(revBlend);

  const y2Lvl = {};
  const y2Chg = {};
  const y2Asof = {};
  for (const c of YLD_CCYS) {
    const [dtL, vl] = getLast(normYields[c], y2Dates[c], cutoffFriday);
    const vc = getChg(normYields[c], y2Dates[c], cutoffFriday, 60);
    if (vl == null || vc == null) {
      throw new Error(`Histori yield 2Y tidak cukup untuk ${c} pada cutoff ${cutoffFriday}`);
    }
    y2Lvl[c] = vl;
    y2Chg[c] = vc;
    y2Asof[c] = dtL;
  }

  const zc = zscoreDict(y2Lvl);
  const zm = zscoreDict(y2Chg);

  const scores = {};
  for (const c of YLD_CCYS) {
    scores[c] = zr[c] + 0.5 * zc[c] + 0.5 * zm[c];
  }

  const ranked = Object.entries(scores).sort((a, b) => (b[1] - a[1]));
  const longCcy = ranked[0][0];
  const shortCcy = ranked[ranked.length - 1][0];
  const [pair, dir] = PAIR_MAP[`${longCcy}|${shortCcy}`];

  // Daily ATR20 per Jumat cutoff
  const dsP = pairDates[pair];
  const idxP = bisectRight(dsP, cutoffFriday) - 1;
  if (idxP < 20) throw new Error(`Histori ATR20 tidak cukup untuk ${pair}`);
  let trSum = 0;
  for (let k = idxP - 19; k <= idxP; k++) {
    const [, h, l] = fx[pair][dsP[k]];
    const pc = fx[pair][dsP[k - 1]][3];
    trSum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  const atr20Daily = trSum / 20.0;
  const atr20Weekly = atr20Daily * Math.sqrt(5.0);
  const friCloseRef = fx[pair][dsP[idxP]][3];

  const y2LvlRounded = {};
  const y2ChgRounded = {};
  for (const c of YLD_CCYS) {
    y2LvlRounded[c] = roundN(y2Lvl[c], 4);
    y2ChgRounded[c] = roundN(y2Chg[c], 4);
  }

  const rec = {
    engine: ENGINE_ID,
    week: weekMonday,
    cutoff_friday: cutoffFriday,
    generated_utc: generatedUtc,
    pair,
    dir,
    action: dir > 0 ? 'BUY' : 'SELL',
    long_ccy: longCcy,
    short_ccy: shortCcy,
    scores,
    y2_asof: y2Asof,
    y2_lvl: y2LvlRounded,
    y2_chg60: y2ChgRounded,
    fri_close_ref: roundN(friCloseRef, 5),
    atr20_daily: roundN(atr20Daily, 6),
    atr20_weekly_1R: atr20Weekly,
    terms: MIFX_TERMS[pair] || null,
    status: 'OPEN_PROSPECTIVE',
    settled: null,
  };
  rec.hash = computeSignalHash(rec);
  return rec;
}

function conversionPair(pair) {
  return { USD: null, CAD: 'USDCAD', JPY: 'USDJPY', GBP: 'GBPUSD' }[pair.slice(3)];
}

// Harga pembukaan H1 tepat Senin 00 UTC dan Jumat 20 UTC. Komisi USD 10 per lot.
function computeSettlement({ entry, quotes, extrema = null, settledUtc = new Date().toISOString() }) {
  const p = entry.pair;
  const t = Date.parse(entry.week + 'T00:00:00Z');
  if (!(Date.parse(settledUtc) >= t + 117 * 3600000)) return { ok:false, reason:'week_incomplete' };
  if (!entry.terms || !MIFX_TERMS[p]) return { ok:false, reason:'cost_unverified' };
  const conversion = conversionPair(p);
  const prices = quotes?.[p];
  const fx = conversion ? quotes?.[conversion] : [1,1];
  if (![prices, fx].every(a => Array.isArray(a) && a.length === 2 && a.every(x => Number.isFinite(x) && x>0))) {
    return { ok:false, reason:'missing_exact_price' };
  }
  const [op,cl] = prices;
  const [start,end] = fx.map(x => p.endsWith('CAD') || p.endsWith('JPY') ? 1/x : x);
  const risk = entry.atr20_weekly_1R * start;
  const [spread,long,short] = entry.terms;
  if (![spread,long,short,risk].every(Number.isFinite) || spread<0 || risk<=0 || ![1,-1].includes(entry.dir)) {
    return { ok:false, reason:'invalid_terms' };
  }
  const raw = (cl-op)*entry.dir;
  const cost = (spread+1)*pipSize(p);
  const swap = op*(entry.dir > 0 ? long : short)*4/36500;
  // Komisi USD 10/lot (0.0001 USD per unit base) ikut dikali mult pada stres 2x.
  const net = mult => ((raw - mult*cost + swap)*end - mult*0.0001)/risk;
  let mfeR = null;
  let maeR = null;
  const hi = Number(extrema?.high);
  const lo = Number(extrema?.low);
  if (Number.isFinite(hi) && hi > 0 && Number.isFinite(lo) && lo > 0) {
    const favPx = entry.dir > 0 ? Math.max(0, hi - op) : Math.max(0, op - lo);
    const advPx = entry.dir > 0 ? Math.max(0, op - lo) : Math.max(0, hi - op);
    mfeR = roundN(favPx * end / risk, 4);
    maeR = roundN(advPx * end / risk, 4);
  }
  // Field shadow paralel (tidak menimpa aturan beku utama E2_20_60_V2):
  // - Gap Senin searah > +0.20R terhadap fri_close_ref
  // - Simulasi SL 0.45R ATR (proksi dari mae_r pekanan)
  const friRef = Number(entry.fri_close_ref);
  const mondayGapR = (Number.isFinite(friRef) && friRef > 0)
    ? roundN(((op - friRef) * entry.dir * end) / risk, 4)
    : null;
  const shadowSkipGap020 = mondayGapR !== null && mondayGapR > 0.20;
  const costDrag2xR = ((2 * cost - swap) * end + 2 * 0.0001) / risk;
  const shadowSl045Hit = maeR !== null ? maeR >= 0.45 : null;
  const rNet2x = net(2);
  const shadowRSl0452x = shadowSl045Hit === null
    ? null
    : roundN(shadowSl045Hit ? (-0.45 - costDrag2xR) : rNet2x, 4);
  const shadowRSl045Gap0202x = shadowRSl0452x === null
    ? null
    : (shadowSkipGap020 ? 0 : shadowRSl0452x);

  return { ok:true, settled:{
    settled_utc:settledUtc, entry_day:entry.week, exit_day:addDaysIso(entry.week,4),
    entry_utc:new Date(t).toISOString(), exit_utc:new Date(t+116*3600000).toISOString(),
    px_in:op, px_out:cl, conversion:fx, commission_usd_lot:10,
    r_gross:raw*end/risk, r_net_1x:net(1), r_net_2x:rNet2x,
    mfe_r: mfeR, mae_r: maeR,
    monday_gap_r: mondayGapR,
    shadow_skip_gap_020: shadowSkipGap020,
    shadow_sl_045_hit: shadowSl045Hit,
    shadow_r_sl_045_2x: shadowRSl0452x,
    shadow_r_sl_045_gap_020_2x: shadowRSl045Gap0202x,
  }};
}

// Fungsi error (Abramowitz & Stegun 7.1.26, akurasi < 1.5e-7) untuk normCdf.
function erfApprox(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1.0 / (1.0 + 0.3275911 * ax);
  const y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
}

function normCdf(x) {
  return 0.5 * (1.0 + erfApprox(x / Math.SQRT2));
}

// Acklam approximation untuk inverse standard normal CDF (paritas persis scratch/j2_stage3_full_audit_dsr_pbo.py).
function normPpf(p) {
  if (p <= 0.0) return -10.0;
  if (p >= 1.0) return 10.0;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239e0];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838e0, -2.549732539343734e0, 4.374664141464968e0, 2.938163982698783e0];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996e0, 3.754408661907416e0];
  const plow = 0.02425;
  const phigh = 1.0 - plow;
  if (p < plow) {
    const q = Math.sqrt(-2.0 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0);
  }
  if (p <= phigh) {
    const q = p - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0);
  }
  const q = Math.sqrt(-2.0 * Math.log(1.0 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0);
}

// Bailey & Lopez de Prado (2014) Deflated Sharpe Ratio & MinTRL.
function computeDsrMinTrl(returns, nTrials = DEFAULT_N_TRIALS, srVarTrials = null) {
  const arr = (Array.isArray(returns) ? returns : []).map(Number).filter(Number.isFinite);
  const T = arr.length;
  if (T < 2) {
    return {
      T, sr_wk: null, sr_ann: null, skew: null, kurt: null,
      sr0_null: null, psr_vs_0: null, dsr: null, mintrl_wks: null,
    };
  }
  const mu = arr.reduce((a, b) => a + b, 0) / T;
  const varSample = arr.reduce((a, v) => a + (v - mu) ** 2, 0) / (T - 1);
  const sd = Math.sqrt(varSample);
  const sr = sd > 1e-12 ? mu / sd : 0.0;
  const srAnn = sr * Math.sqrt(52.0);

  let skew = 0.0;
  let kurt = 0.0;
  if (sd > 1e-12) {
    for (const v of arr) {
      const z = (v - mu) / sd;
      skew += z ** 3;
      kurt += z ** 4;
    }
    skew /= T;
    kurt /= T;
  }

  const gamma = 0.5772156649;
  const srStd = srVarTrials ? Math.sqrt(srVarTrials) : 1.0 / Math.sqrt(T);
  const sr0 = nTrials > 1
    ? srStd * ((1.0 - gamma) * normPpf(1.0 - 1.0 / nTrials) + gamma * normPpf(1.0 - 1.0 / (nTrials * Math.E)))
    : 0.0;
  const denomInner = Math.max(1e-9, 1.0 - skew * sr + ((kurt - 1.0) / 4.0) * (sr ** 2));
  const denom = Math.sqrt(denomInner);
  const dsrZ = ((sr - sr0) * Math.sqrt(T - 1.0)) / denom;
  const dsr = normCdf(dsrZ);
  const psr0 = normCdf((sr * Math.sqrt(T - 1.0)) / denom);
  const z95 = 1.6448536;
  const mintrl = sr > 0 ? 1.0 + denomInner * ((z95 / sr) ** 2) : null;

  return {
    T,
    sr_wk: roundN(sr, 4),
    sr_ann: roundN(srAnn, 3),
    skew: roundN(skew, 3),
    kurt: roundN(kurt, 3),
    sr0_null: roundN(sr0, 4),
    psr_vs_0: roundN(psr0, 4),
    dsr: roundN(dsr, 4),
    mintrl_wks: mintrl != null && Number.isFinite(mintrl) ? roundN(mintrl, 1) : null,
  };
}

function computeSeriesSummary(returns, nTrials = DEFAULT_N_TRIALS) {
  const arr = (Array.isArray(returns) ? returns : []).map(Number).filter(Number.isFinite);
  const n = arr.length;
  if (n === 0) {
    return {
      n: 0, net_r: 0, mean_r: null, win_rate: null, max_dd: 0,
      ci95_low: null, ci95_high: null,
      sr_ann: null, psr_vs_0: null, dsr: null, mintrl_wks: null,
    };
  }
  let cum = 0;
  let peak = 0;
  let maxDd = 0;
  let wins = 0;
  for (const r of arr) {
    cum += r;
    if (cum > peak) peak = cum;
    if (peak - cum > maxDd) maxDd = peak - cum;
    if (r > 0) wins++;
  }
  const mean = cum / n;
  let ci95Low = null;
  let ci95High = null;
  if (n >= 2) {
    const sd = Math.sqrt(arr.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1));
    const margin = 1.96 * (sd / Math.sqrt(n));
    ci95Low = roundN(mean - margin, 4);
    ci95High = roundN(mean + margin, 4);
  }
  const dsrInfo = computeDsrMinTrl(arr, nTrials);
  return {
    n,
    net_r: roundN(cum, 4),
    mean_r: roundN(mean, 4),
    win_rate: roundN((wins / n) * 100, 1),
    max_dd: roundN(maxDd, 4),
    ci95_low: ci95Low,
    ci95_high: ci95High,
    sr_ann: dsrInfo.sr_ann,
    psr_vs_0: dsrInfo.psr_vs_0,
    dsr: dsrInfo.dsr,
    mintrl_wks: dsrInfo.mintrl_wks,
  };
}

// Agregasi statistik Mesin 2 + portofolio gabungan (Mesin 1 PLAN AJ 1.0R + Mesin 2 E2_20_60 0.5R)
// serta deteksi tabrakan pair aktif.
function computePortfolioStats(ledgerEntries = [], engine1Entries = [], nTrials = DEFAULT_N_TRIALS) {
  const e2Sorted = [...(Array.isArray(ledgerEntries) ? ledgerEntries : [])]
    .sort((a, b) => String(a.week || '').localeCompare(String(b.week || '')));
  const e2Settled = e2Sorted.filter((e) => e.status === 'SETTLED' && e.settled);
  const e2Open = e2Sorted.filter((e) => e.status !== 'SETTLED');

  const r1x = e2Settled.map((e) => e.settled.r_net_1x);
  const r2x = e2Settled.map((e) => e.settled.r_net_2x);
  const m2Cost1x = computeSeriesSummary(r1x, nTrials);
  const m2Cost2x = computeSeriesSummary(r2x, nTrials);

  // Portofolio gabungan: Mesin 1 (1.0R) + Mesin 2 (0.5R) per pekan
  const e1List = Array.isArray(engine1Entries) ? engine1Entries : [];
  const byWeek1x = new Map();
  const byWeek2x = new Map();
  for (const e of e2Settled) {
    byWeek1x.set(e.week, (byWeek1x.get(e.week) || 0) + 0.5 * Number(e.settled.r_net_1x || 0));
    byWeek2x.set(e.week, (byWeek2x.get(e.week) || 0) + 0.5 * Number(e.settled.r_net_2x || 0));
  }
  const e1Settled = e1List.filter((e) => e && e.status === 'SETTLED' && e.settled);
  for (const e of e1Settled) {
    const w = e.week;
    const v1 = Number(e.settled.r_net_1x ?? e.settled.r_net ?? 0);
    const v2 = Number(e.settled.r_net_2x ?? e.settled.r_net_1x ?? e.settled.r_net ?? 0);
    byWeek1x.set(w, (byWeek1x.get(w) || 0) + 1.0 * v1);
    byWeek2x.set(w, (byWeek2x.get(w) || 0) + 1.0 * v2);
  }
  const combinedWeeks = [...byWeek1x.keys()].sort();
  const comb1x = computeSeriesSummary(combinedWeeks.map((w) => byWeek1x.get(w)), nTrials);
  const comb2x = computeSeriesSummary(combinedWeeks.map((w) => byWeek2x.get(w)), nTrials);

  // Deteksi tabrakan pair aktif antara Mesin 2 dan Mesin 1
  const e1Open = e1List.filter((e) => e && e.status !== 'SETTLED' && e.pair);
  const collisions = [];
  for (const o2 of e2Open) {
    for (const o1 of e1Open) {
      if (o1.pair === o2.pair) {
        collisions.push({
          week: o2.week,
          pair: o2.pair,
          engine2_action: o2.action,
          engine1_action: o1.action || (o1.dir > 0 ? 'BUY' : 'SELL'),
          same_direction: o1.dir === o2.dir,
        });
      }
    }
  }

  const totalSettled = e2Settled.length + e1Settled.length;
  const gatePassed = e2Settled.length >= TARGET_FORWARD_N &&
    m2Cost2x.ci95_low != null && m2Cost2x.ci95_low > 0 &&
    m2Cost2x.dsr != null && m2Cost2x.dsr >= 0.95;

  return {
    target_n: TARGET_FORWARD_N,
    total_entries: e2Sorted.length,
    open_count: e2Open.length,
    settled_count: e2Settled.length,
    engine1_settled_count: e1Settled.length,
    combined_settled_count: totalSettled,
    progress_pct: roundN(Math.min(100, (e2Settled.length / TARGET_FORWARD_N) * 100), 1),
    gate_passed: gatePassed,
    engine2_1x: m2Cost1x,
    engine2_2x: m2Cost2x,
    combined_1x: comb1x,
    combined_2x: comb2x,
    active_pair_collisions: collisions,
  };
}

function computeScoreSpread(signal) {
  if (!signal || !signal.scores || !signal.long_ccy || !signal.short_ccy) return 0;
  const hi = Number(signal.scores[signal.long_ccy]);
  const lo = Number(signal.scores[signal.short_ccy]);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return 0;
  return roundN(hi - lo, 5);
}

function createEmptyLedger() {
  return {
    engine: ENGINE_ID,
    mode: ENGINE_MODE,
    entries: [],
  };
}

module.exports = {
  ENGINE_ID,
  ENGINE_MODE,
  DEFAULT_N_TRIALS,
  TARGET_FORWARD_N,
  MIN_SCORE_SPREAD,
  MIFX_TERMS,
  PAIR_MAP,
  pipSize,
  roundN,
  addDaysIso,
  utcDayOfWeek,
  getTargetMondayUtc,
  getLastCompletedMondayUtc,
  bisectRight,
  getLast,
  getChg,
  zscoreDict,
  normalizeYieldsInput,
  canonicalStringify,
  computeSignalHash,
  verifySignalHash,
  computeScoreSpread,
  computeSignal,
  computeSettlement, conversionPair,
  normCdf,
  normPpf,
  computeDsrMinTrl,
  computeSeriesSummary,
  computePortfolioStats,
  createEmptyLedger,
};
