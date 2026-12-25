// api/_goldie.js — Goldie v3.11 (Tri-Engine H1 OnNewBar + Guard G1 Anti-BOS 24j Close)
// Mode: 100% SIGNAL-ONLY (tanpa auto-entry / tanpa koneksi broker).
// Sumber data: Deriv Spot XAU/USD (frxXAUUSD) via fetchDerivCandles (H1/H4/D1).
// State virtual & dedup per-bar disimpan di 1 key Redis (goldie:state:v1) + ledger
// di goldie:ledger:v1. Mendukung replay bar terlewat (maks 6 bar H1) untuk settlement
// SL/TP/Trail/Waktu, gap-through SL realistis, dan pencatatan estimasi swap inap.
// Underscore prefix = bukan route Vercel tersendiri (slot 12/12 Hobby penuh).

const GOLDIE_STATE_KEY   = 'goldie:state:v1';
const GOLDIE_LEDGER_KEY  = 'goldie:ledger:v1';
const GOLDIE_LOCK_KEY    = 'lock:goldie_tick';
const MAX_CONCURRENT     = 3;
const MAX_LEDGER_ENTRIES = 500;
const MAX_REPLAY_BARS    = 6;
// Biaya round-trip Emas per oz:
//   Net 1x = Exness Raw/Swap-Free ($0.03 spread + $0.07 komisi = $0.10/oz)
//   Net 2x = Stress ($0.40/oz + estimasi swap inap $0.15/oz per malam UTC)
const GOLD_COST_1X_USD    = 0.10;
const GOLD_COST_2X_USD    = 0.40;
const GOLD_SWAP_NIGHT_USD = 0.15;

const DEFAULT_CFG = {
  atrPeriod: 14,
  rsiPeriod: 2,
  rsiThreshold: 10.0,
  rsiSlAtrMult: 2.0,
  rsiRr: 2.0,
  rsiMaxHoldH: 96,
  emaPullbackPeriod: 20,
  emaSlAtrMult: 2.0,
  emaTrailAtrMult: 3.0, // V2 C5_KEEP_RSI: naik dari 2.5 ke 3.0 ATR
  emaTrailActR: 1.0,
  emaMaxHoldH: 72,
  nyEntryHourUtc: 12, // 12:00 UTC = 19:00 WIB (07:00/08:00 ET, pra-COMEX/NY)
  nyMaxHoldH: 16,     // V2 C5_KEEP_RSI: naik dari 8 ke 16 jam
  nySlAtrMult: 2.0,
  skipRollover: true,
  enableG1Bos24: true, // Guard G1 Close: blokir entry melawan break Close 24j dalam 6j terakhir
  emaOnlySolo: true,   // V2 C5_KEEP_RSI: hanya EMA20 boleh entry solo; RSI2/Pra-NY wajib konfirmasi EMA aktif searah
};

// ===== INDIKATOR MURNI (PARITAS MT5 iMA / iRSI / iATR) =====

function computeEma(closes, period) {
  const n = closes.length;
  const out = new Array(n).fill(NaN);
  if (n < period || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += closes[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const alpha = 2 / (period + 1);
  for (let i = period; i < n; i++) {
    prev = closes[i] * alpha + prev * (1 - alpha);
    out[i] = prev;
  }
  return out;
}

function computeWilderRsi(closes, period = 2) {
  const n = closes.length;
  const out = new Array(n).fill(NaN);
  if (n <= period) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) avgGain += d;
    else avgLoss -= d;
  }
  avgGain /= period;
  avgLoss /= period;
  out[period] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function computeWilderAtr(candles, period = 14) {
  const n = candles.length;
  const out = new Array(n).fill(NaN);
  if (n <= period) return out;
  const tr = new Array(n).fill(0);
  tr[0] = candles[0].h - candles[0].l;
  for (let i = 1; i < n; i++) {
    const hl = candles[i].h - candles[i].l;
    const hc = Math.abs(candles[i].h - candles[i - 1].c);
    const lc = Math.abs(candles[i].l - candles[i - 1].c);
    tr[i] = Math.max(hl, hc, lc);
  }
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i];
  let prev = sum / period;
  out[period] = prev;
  for (let i = period + 1; i < n; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

// ===== HELPER WAKTU, LEDGER & FORMAT TELEGRAM (TANPA EMOJI, AMAN MARKDOWN) =====

function wibClockFromSec(epochSec) {
  const d = new Date((epochSec + 7 * 3600) * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function utcDayKey(epochSec) {
  const d = new Date(epochSec * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function round2(v) {
  return Math.round(Number(v) * 100) / 100;
}

function round3(v) {
  return Math.round(Number(v) * 1000) / 1000;
}

function defaultLedger() {
  return { version: '3.11', entries: [], updatedAt: null };
}

function parseLedger(raw) {
  if (!raw) return defaultLedger();
  try {
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!p || !Array.isArray(p.entries)) return defaultLedger();
    return { version: '3.11', entries: p.entries.filter(Boolean), updatedAt: p.updatedAt || null };
  } catch (_) {
    return defaultLedger();
  }
}

function buildSettledEntry(slot, exitPx, exitEpoch, reason, { gapSl = false } = {}) {
  const slDist = Math.max(Number(slot.slDist) || 0.50, 0.50);
  const pnlUsd = slot.side > 0 ? (exitPx - slot.openPx) : (slot.openPx - exitPx);
  const nights = Math.max(0, Math.floor(exitEpoch / 86400) - Math.floor(slot.openEpoch / 86400));
  const swapUsd = round2(nights * GOLD_SWAP_NIGHT_USD);
  const rGross = pnlUsd / slDist;
  const rNet1x = rGross - (GOLD_COST_1X_USD / slDist);
  const rNet2x = rGross - ((GOLD_COST_2X_USD + swapUsd) / slDist);
  return {
    id: `g_${slot.openEpoch}_${slot.key}`,
    pair: 'XAUUSD',
    key: slot.key,
    engine: slot.name,
    action: slot.side > 0 ? 'BUY' : 'SELL',
    dir: slot.side,
    open_utc: new Date(slot.openEpoch * 1000).toISOString(),
    close_utc: new Date(exitEpoch * 1000).toISOString(),
    entry_px: round2(slot.openPx),
    exit_px: round2(exitPx),
    sl_init: round2(slot.initSl != null ? slot.initSl : slot.sl),
    sl_final: round2(slot.sl),
    tp: slot.tp ? round2(slot.tp) : null,
    sl_dist: round2(slDist),
    exit_reason: reason,
    gap_sl: Boolean(gapSl),
    nights,
    swap_usd: swapUsd,
    pnl_usd: round2(pnlUsd),
    r_gross: round3(rGross),
    r_net_1x: round3(rNet1x),
    r_net_2x: round3(rNet2x),
    status: 'settled',
  };
}

function appendLedgerEntries(ledger, closedTrades, nowSec = Math.floor(Date.now() / 1000)) {
  const cur = parseLedger(ledger);
  if (!Array.isArray(closedTrades) || closedTrades.length === 0) return cur;
  const seen = new Set(cur.entries.map(e => e.id));
  const added = [];
  for (const t of closedTrades) {
    if (!t || !t.id || seen.has(t.id)) continue;
    seen.add(t.id);
    added.push(t);
  }
  const merged = [...added.reverse(), ...cur.entries].slice(0, MAX_LEDGER_ENTRIES);
  return {
    version: '3.11',
    entries: merged,
    updatedAt: new Date(nowSec * 1000).toISOString(),
  };
}

function computeGoldieLedgerStats(ledger) {
  const parsed = parseLedger(ledger);
  const entries = parsed.entries;
  let rGross = 0, r1x = 0, r2x = 0;
  let wins1x = 0, wins2x = 0;
  let eq = 0, peak = 0, maxDdR = 0;
  const chrono = entries.slice().reverse();
  const byEngine = {};
  for (const e of chrono) {
    const rg = Number(e.r_gross) || 0;
    const r1 = Number(e.r_net_1x) || 0;
    const r2 = Number(e.r_net_2x) || 0;
    rGross += rg;
    r1x += r1;
    r2x += r2;
    if (r1 > 0) wins1x++;
    if (r2 > 0) wins2x++;
    eq += r2;
    if (eq > peak) peak = eq;
    const dd = peak - eq;
    if (dd > maxDdR) maxDdR = dd;
    const ek = e.key || e.engine || 'OTHER';
    if (!byEngine[ek]) byEngine[ek] = { count: 0, wins_2x: 0, net_r_2x: 0 };
    byEngine[ek].count++;
    if (r2 > 0) byEngine[ek].wins_2x++;
    byEngine[ek].net_r_2x = round3(byEngine[ek].net_r_2x + r2);
  }
  const n = entries.length;
  return {
    settled_count: n,
    wins_1x: wins1x,
    wins_2x: wins2x,
    win_rate_2x: n > 0 ? round2((wins2x / n) * 100) : 0,
    net_r_gross: round3(rGross),
    net_r_1x: round3(r1x),
    net_r_2x: round3(r2x),
    max_dd_r_2x: round3(maxDdR),
    cost_model: {
      net_1x_usd: GOLD_COST_1X_USD,
      net_2x_usd: GOLD_COST_2X_USD,
      swap_night_usd: GOLD_SWAP_NIGHT_USD,
    },
    by_engine: byEngine,
  };
}

function filterClosedBars(candles, barSec, nowSec) {
  if (!Array.isArray(candles)) return [];
  return candles.filter(c => c && Number.isFinite(c.t) && (c.t + barSec) <= (nowSec + 5));
}

function defaultState() {
  return {
    version: '3.11',
    lastEvaluatedH1: 0,
    lastNyDayUtc: '',
    slots: { RSI: null, EMA: null, NY: null },
    lastSummary: null,
    updatedAt: null,
  };
}

function parseState(raw) {
  if (!raw) return defaultState();
  try {
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!p || typeof p !== 'object') return defaultState();
    return {
      version: '3.11',
      lastEvaluatedH1: Number(p.lastEvaluatedH1) || 0,
      lastNyDayUtc: String(p.lastNyDayUtc || ''),
      slots: {
        RSI: p.slots && p.slots.RSI ? p.slots.RSI : null,
        EMA: p.slots && p.slots.EMA ? p.slots.EMA : null,
        NY:  p.slots && p.slots.NY  ? p.slots.NY  : null,
      },
      lastSummary: p.lastSummary || null,
      updatedAt: p.updatedAt || null,
    };
  } catch (_) {
    return defaultState();
  }
}

// ===== GUARD G1 CLOSE: ANTI-JEBOL 24 JAM (TERBUKTI UNGGUL DI 5/5 SUMBER DATA) =====
// Memblokir SELL jika max Close 6 candle H1 terakhir menembus max Close 24 jam sebelumnya.
// Memblokir BUY jika min Close 6 candle H1 terakhir menembus min Close 24 jam sebelumnya.
function checkG1Bos24(closedH1, side) {
  const n = closedH1.length;
  if (n < 30) return { pass: true, reason: 'insufficient_bars' };
  let hi6 = -Infinity, lo6 = Infinity;
  for (let i = n - 6; i < n; i++) {
    if (closedH1[i].c > hi6) hi6 = closedH1[i].c;
    if (closedH1[i].c < lo6) lo6 = closedH1[i].c;
  }
  let hi24 = -Infinity, lo24 = Infinity;
  for (let i = n - 30; i < n - 6; i++) {
    if (closedH1[i].c > hi24) hi24 = closedH1[i].c;
    if (closedH1[i].c < lo24) lo24 = closedH1[i].c;
  }
  if (side === -1 && hi6 > hi24) {
    return { pass: false, reason: `BOS24 close naik (${hi6.toFixed(2)} > ${hi24.toFixed(2)})` };
  }
  if (side === 1 && lo6 < lo24) {
    return { pass: false, reason: `BOS24 close turun (${lo6.toFixed(2)} < ${lo24.toFixed(2)})` };
  }
  return { pass: true, reason: 'ok' };
}

function formatSignalTelegram(sig, trend, nowSec, activeCount = 1) {
  const dir = sig.side > 0 ? 'BUY' : 'SELL';
  const slPips = Math.round(sig.slDist * 10);
  const oneR = sig.side > 0 ? round2(sig.openPx + sig.slDist) : round2(sig.openPx - sig.slDist);
  const targetLine = sig.tp
    ? `${sig.tp.toFixed(2)} (RR 1:${sig.rr.toFixed(1)} | 1:1 di ${oneR.toFixed(2)})`
    : `${sig.exitPlan} (1:1 di ${oneR.toFixed(2)})`;
  return [
    '*[EMAS | GOLDIE v3.11 SINYAL - XAU/USD]*',
    `Arah: *${dir}* | Mesin: ${sig.name}`,
    `Harga: ${sig.openPx.toFixed(2)}`,
    `SL: ${sig.sl.toFixed(2)} ($${sig.slDist.toFixed(1)} / ${slPips} pips)`,
    `Target: ${targetLine}`,
    `Slot aktif: ${activeCount}/${MAX_CONCURRENT} (${activeCount.toFixed(1)}R terbuka)`,
    `Tren: D1 ${trend.d1} | H4 ${trend.h4} | H1 ${trend.h1}`,
    `Guard G1 (Anti-BOS 24j Close): LOLOS`,
    `Waktu: ${wibClockFromSec(nowSec)} WIB`,
    `Catatan: Cek makro, struktur dan tembok S/R terdekat sebelum entry manual.`,
  ].join('\n');
}

// Evaluasi exit (SL + gap-through SL, TP, Time-Exit) dan Trailing Stop untuk 1 bar H1 tertutup
function processBarExitsAndTrail(nextSlots, bar1, nextBarOpenPx, evalBarEpoch, atr14, nowSec, closedTrades, messages) {
  for (const key of ['RSI', 'EMA', 'NY']) {
    const slot = nextSlots[key];
    if (!slot) continue;
    // Hanya evaluasi bar yang terjadi SETELAH sinyal dibuka
    if (bar1.t < slot.openEpoch) continue;

    const dir = slot.side > 0 ? 'BUY' : 'SELL';
    const isTrailedSl = slot.trailMult > 0 && slot.initSl != null && (
      (slot.side > 0 && slot.sl > slot.initSl + 0.01) ||
      (slot.side < 0 && slot.sl < slot.initSl - 0.01)
    );

    // 1a. Cek SL/TP tersentuh pada bar1 (konservatif SL dulu + gap-through SL realistis)
    if (slot.side > 0) {
      if (bar1.l <= slot.sl) {
        const reason = isTrailedSl ? 'TRAIL' : 'SL';
        const gapSl = bar1.o < slot.sl;
        const fillPx = gapSl ? round2(bar1.o) : slot.sl;
        closedTrades.push(buildSettledEntry(slot, fillPx, evalBarEpoch, reason, { gapSl }));
        const gapTag = gapSl ? ' (gap-SL)' : '';
        messages.push(`*[EMAS | GOLDIE INFO - XAU/USD]*\nBUY (${slot.name}) menyentuh batas ${reason} virtual ${fillPx.toFixed(2)}${gapTag}. Sinyal selesai.\nWaktu: ${wibClockFromSec(nowSec)} WIB`);
        nextSlots[key] = null;
        continue;
      }
      if (slot.tp && bar1.h >= slot.tp) {
        closedTrades.push(buildSettledEntry(slot, slot.tp, evalBarEpoch, 'TP'));
        messages.push(`*[EMAS | GOLDIE INFO - XAU/USD]*\nBUY (${slot.name}) mencapai target TP ${slot.tp.toFixed(2)}. Sinyal selesai.\nWaktu: ${wibClockFromSec(nowSec)} WIB`);
        nextSlots[key] = null;
        continue;
      }
    } else {
      if (bar1.h >= slot.sl) {
        const reason = isTrailedSl ? 'TRAIL' : 'SL';
        const gapSl = bar1.o > slot.sl;
        const fillPx = gapSl ? round2(bar1.o) : slot.sl;
        closedTrades.push(buildSettledEntry(slot, fillPx, evalBarEpoch, reason, { gapSl }));
        const gapTag = gapSl ? ' (gap-SL)' : '';
        messages.push(`*[EMAS | GOLDIE INFO - XAU/USD]*\nSELL (${slot.name}) menyentuh batas ${reason} virtual ${fillPx.toFixed(2)}${gapTag}. Sinyal selesai.\nWaktu: ${wibClockFromSec(nowSec)} WIB`);
        nextSlots[key] = null;
        continue;
      }
      if (slot.tp && bar1.l <= slot.tp) {
        closedTrades.push(buildSettledEntry(slot, slot.tp, evalBarEpoch, 'TP'));
        messages.push(`*[EMAS | GOLDIE INFO - XAU/USD]*\nSELL (${slot.name}) mencapai target TP ${slot.tp.toFixed(2)}. Sinyal selesai.\nWaktu: ${wibClockFromSec(nowSec)} WIB`);
        nextSlots[key] = null;
        continue;
      }
    }

    // 1b. Cek batas waktu tahan (Time-Exit)
    if (slot.maxHoldH > 0 && (evalBarEpoch - slot.openEpoch) >= slot.maxHoldH * 3600) {
      closedTrades.push(buildSettledEntry(slot, nextBarOpenPx, evalBarEpoch, 'TIME'));
      messages.push(`*[EMAS | GOLDIE KELUAR - XAU/USD]*\n${dir} (${slot.name}) sudah ${slot.maxHoldH} jam (harga ~${nextBarOpenPx.toFixed(2)}). Pertimbangkan tutup posisi.\nWaktu: ${wibClockFromSec(nowSec)} WIB`);
      nextSlots[key] = null;
      continue;
    }

    // 1c. Update Trailing Stop virtual (Mesin EMA20)
    if (slot.trailMult > 0 && Number.isFinite(atr14) && atr14 > 0) {
      const trailDist = Math.max(slot.trailMult * atr14, 0.50);
      if (slot.side > 0) {
        if (bar1.h > slot.peakPx) slot.peakPx = round2(bar1.h);
        if ((slot.peakPx - slot.openPx) >= slot.trailActR * slot.slDist) {
          const newSl = round2(slot.peakPx - trailDist);
          if (newSl > slot.sl + 0.50) {
            slot.sl = newSl;
            messages.push(`*[EMAS | GOLDIE TRAIL - XAU/USD]*\nBUY (${slot.name}) saran geser SL ke ${newSl.toFixed(2)}.\nWaktu: ${wibClockFromSec(nowSec)} WIB`);
          }
        }
      } else {
        if (bar1.l < slot.peakPx) slot.peakPx = round2(bar1.l);
        if ((slot.openPx - slot.peakPx) >= slot.trailActR * slot.slDist) {
          const newSl = round2(slot.peakPx + trailDist);
          if (newSl < slot.sl - 0.50) {
            slot.sl = newSl;
            messages.push(`*[EMAS | GOLDIE TRAIL - XAU/USD]*\nSELL (${slot.name}) saran geser SL ke ${newSl.toFixed(2)}.\nWaktu: ${wibClockFromSec(nowSec)} WIB`);
          }
        }
      }
    }
  }
}

// ===== EVALUASI INTI MURNI (100% TESTABLE TANPA I/O) =====
function evaluateGoldieTick({ h1Candles, h4Candles, d1Candles, state, nowSec = Math.floor(Date.now() / 1000), cfg = DEFAULT_CFG }) {
  const st = parseState(state);
  const closedH1 = filterClosedBars(h1Candles, 3600, nowSec);
  const closedH4 = filterClosedBars(h4Candles, 14400, nowSec);
  const closedD1 = filterClosedBars(d1Candles, 86400, nowSec);

  if (closedH1.length < 210 || closedH4.length < 205 || closedD1.length < 55) {
    return {
      ok: false,
      error: `Data candle kurang (H1=${closedH1.length}, H4=${closedH4.length}, D1=${closedD1.length})`,
      state: st,
      messages: [],
      closedTrades: [],
    };
  }

  const lastIdx = closedH1.length - 1;
  const bar1 = closedH1[lastIdx];
  const evalBarEpoch = bar1.t + 3600;

  // Dedup ketat per bar H1: jangan evaluasi ulang jam yang sama
  if (st.lastEvaluatedH1 >= evalBarEpoch) {
    return {
      ok: true,
      skipped: 'already_evaluated_bar',
      evalBarEpoch,
      replayedBars: 0,
      state: st,
      messages: [],
      blockedByG1: [],
      newSignals: [],
      closedTrades: [],
    };
  }

  const formingH1 = h1Candles.find(c => c.t === evalBarEpoch);
  const entryPx = formingH1 ? round2(formingH1.o) : round2(bar1.c);

  const h1Closes = closedH1.map(c => c.c);
  const h4Closes = closedH4.map(c => c.c);
  const d1Closes = closedD1.map(c => c.c);

  const e20H1Arr  = computeEma(h1Closes, cfg.emaPullbackPeriod);
  const e50H1Arr  = computeEma(h1Closes, 50);
  const e200H1Arr = computeEma(h1Closes, 200);
  const rsi2Arr   = computeWilderRsi(h1Closes, cfg.rsiPeriod);
  const atr14Arr  = computeWilderAtr(closedH1, cfg.atrPeriod);

  const e50H4Arr  = computeEma(h4Closes, 50);
  const e200H4Arr = computeEma(h4Closes, 200);
  const e50D1Arr  = computeEma(d1Closes, 50);

  const e20H1  = e20H1Arr[lastIdx];
  const e50H1  = e50H1Arr[lastIdx];
  const e200H1 = e200H1Arr[lastIdx];
  const rsi2_2 = rsi2Arr[lastIdx - 1];
  const atr14  = atr14Arr[lastIdx];

  const h4i = closedH4.length - 1;
  const e50H4  = e50H4Arr[h4i];
  const e200H4 = e200H4Arr[h4i];

  const d1i = closedD1.length - 1;
  const d1Close1 = closedD1[d1i].c;
  const e50D1    = e50D1Arr[d1i];

  if (![e20H1, e50H1, e200H1, rsi2_2, atr14, e50H4, e200H4, e50D1].every(Number.isFinite) || atr14 <= 0) {
    return { ok: false, error: 'Indikator belum valid (NaN/0)', state: st, messages: [], closedTrades: [] };
  }

  const d1Up = d1Close1 > e50D1;
  const d1Dn = d1Close1 < e50D1;
  const h4Up = e50H4 > e200H4;
  const h4Dn = e50H4 < e200H4;
  const h1Up = e50H1 > e200H1;
  const h1Dn = e50H1 < e200H1;

  const trend = {
    d1: d1Up ? 'NAIK' : (d1Dn ? 'TURUN' : 'NETRAL'),
    h4: h4Up ? 'NAIK' : (h4Dn ? 'TURUN' : 'NETRAL'),
    h1: h1Up ? 'NAIK' : (h1Dn ? 'TURUN' : 'NETRAL'),
  };

  const messages = [];
  const newSignals = [];
  const closedTrades = [];
  const blockedByG1 = [];
  const nextSlots = {
    RSI: st.slots.RSI ? { ...st.slots.RSI } : null,
    EMA: st.slots.EMA ? { ...st.slots.EMA } : null,
    NY:  st.slots.NY  ? { ...st.slots.NY  } : null,
  };

  // 1a. Replay bar H1 yang sempat terlewat (maks 6 bar) agar SL/TP/Trail/Waktu tidak pernah luput saat cron bolong
  let replayedBars = 0;
  if (st.lastEvaluatedH1 > 0 && st.lastEvaluatedH1 < evalBarEpoch - 3600) {
    const missedIndices = [];
    for (let idx = Math.max(0, lastIdx - MAX_REPLAY_BARS); idx < lastIdx; idx++) {
      const evEp = closedH1[idx].t + 3600;
      if (evEp > st.lastEvaluatedH1 && evEp < evalBarEpoch) {
        missedIndices.push(idx);
      }
    }
    for (const idx of missedIndices) {
      const mBar = closedH1[idx];
      const nextPx = idx + 1 < closedH1.length ? round2(closedH1[idx + 1].o) : round2(mBar.c);
      processBarExitsAndTrail(nextSlots, mBar, nextPx, mBar.t + 3600, atr14Arr[idx], nowSec, closedTrades, messages);
      replayedBars++;
    }
  }

  // 1b. Update pelacak sinyal virtual pada bar terbaru (bar1)
  processBarExitsAndTrail(nextSlots, bar1, entryPx, evalBarEpoch, atr14, nowSec, closedTrades, messages);

  // 2. Cek jam rollover (21-22 UTC = 04:00-06:00 WIB)
  const utcHr = new Date(evalBarEpoch * 1000).getUTCHours();
  const rolloverSkipped = cfg.skipRollover && (utcHr === 21 || utcHr === 22);
  let lastNyDayUtc = st.lastNyDayUtc;

  const activeSlots = Object.values(nextSlots).filter(Boolean);
  let activeCount = activeSlots.length;
  let openDir = activeCount > 0 ? activeSlots[0].side : 0;

  if (!rolloverSkipped && activeCount < MAX_CONCURRENT) {
    const candidates = [];

    // Engine 2: EMA20 Dynamic Pullback + Trailing (dievaluasi lebih dulu agar solo-EMA aktif bisa dikonfirmasi RSI/NY di bar yang sama)
    if (!nextSlots.EMA) {
      let side = 0;
      if (d1Up && h4Up && h1Up && bar1.l <= e20H1 && bar1.c > e20H1 && bar1.c > bar1.o) side = 1;
      else if (d1Dn && h4Dn && h1Dn && bar1.h >= e20H1 && bar1.c < e20H1 && bar1.c < bar1.o) side = -1;
      if (side !== 0) {
        candidates.push({
          key: 'EMA', name: 'EMA20 Pullback', side, slMult: cfg.emaSlAtrMult, rr: 0,
          trailMult: cfg.emaTrailAtrMult, trailActR: cfg.emaTrailActR, maxHoldH: cfg.emaMaxHoldH,
          exitPlan: `Trail ${cfg.emaTrailAtrMult.toFixed(1)}x ATR / Max ${cfg.emaMaxHoldH}j`,
        });
      }
    }

    // Engine 1: RSI(2) Pullback + Candle Turn (tetap aktif — V2 C5_KEEP_RSI; hanya konfirmasi jika emaOnlySolo=true)
    if (!nextSlots.RSI) {
      let side = 0;
      if (d1Up && h4Up && bar1.c > e200H1 && rsi2_2 <= cfg.rsiThreshold && bar1.c > bar1.o) side = 1;
      else if (d1Dn && h4Dn && bar1.c < e200H1 && rsi2_2 >= (100 - cfg.rsiThreshold) && bar1.c < bar1.o) side = -1;
      if (side !== 0) {
        candidates.push({
          key: 'RSI', name: 'RSI2 Turn', side, slMult: cfg.rsiSlAtrMult, rr: cfg.rsiRr,
          trailMult: 0, trailActR: 1.0, maxHoldH: cfg.rsiMaxHoldH, exitPlan: `Max ${cfg.rsiMaxHoldH}j`,
        });
      }
    }

    // Engine 3: Pra-NY Momentum (12:00 UTC = 19:00 WIB = 07:00/08:00 ET)
    const todayKey = utcDayKey(evalBarEpoch);
    if (!nextSlots.NY && utcHr === cfg.nyEntryHourUtc && todayKey !== lastNyDayUtc) {
      let side = 0;
      if (d1Up && h4Up) side = 1;
      else if (d1Dn && h4Dn) side = -1;
      if (side !== 0) {
        candidates.push({
          key: 'NY', name: 'Pra-NY 19WIB (12UTC)', side, slMult: cfg.nySlAtrMult, rr: 0,
          trailMult: 0, trailActR: 1.0, maxHoldH: cfg.nyMaxHoldH, exitPlan: `Tahan ${cfg.nyMaxHoldH} jam`,
          nyDayKey: todayKey,
        });
      }
    }

    for (const c of candidates) {
      if (activeCount >= MAX_CONCURRENT) break;
      if (cfg.emaOnlySolo && c.key !== 'EMA' && !nextSlots.EMA) continue;
      if (openDir !== 0 && openDir !== c.side) continue;

      if (cfg.enableG1Bos24) {
        const g1 = checkG1Bos24(closedH1, c.side);
        if (!g1.pass) {
          blockedByG1.push({ engine: c.name, dir: c.side > 0 ? 'BUY' : 'SELL', reason: g1.reason });
          continue;
        }
      }

      const slDist = Math.max(round2(c.slMult * atr14), 0.50);
      const sl = c.side > 0 ? round2(entryPx - slDist) : round2(entryPx + slDist);
      const tp = c.rr > 0 ? (c.side > 0 ? round2(entryPx + slDist * c.rr) : round2(entryPx - slDist * c.rr)) : 0;

      const slotObj = {
        key: c.key,
        name: c.name,
        side: c.side,
        openPx: entryPx,
        initSl: sl,
        sl,
        tp,
        rr: c.rr,
        slDist,
        peakPx: entryPx,
        openEpoch: evalBarEpoch,
        maxHoldH: c.maxHoldH,
        trailMult: c.trailMult,
        trailActR: c.trailActR,
        exitPlan: c.exitPlan,
      };
      nextSlots[c.key] = slotObj;
      if (c.nyDayKey) lastNyDayUtc = c.nyDayKey;
      activeCount++;
      openDir = c.side;
      newSignals.push(slotObj);
      messages.push(formatSignalTelegram(slotObj, trend, nowSec, activeCount));
    }
  }

  const nextState = {
    version: '3.11',
    lastEvaluatedH1: evalBarEpoch,
    lastNyDayUtc,
    slots: nextSlots,
    lastSummary: {
      evalBarUtc: new Date(evalBarEpoch * 1000).toISOString(),
      entryPx,
      atr14: round2(atr14),
      rsi2Prev: round2(rsi2_2),
      trend,
      rolloverSkipped,
      replayedBars,
      newSignals: newSignals.length,
      blockedByG1,
    },
    updatedAt: new Date(nowSec * 1000).toISOString(),
  };

  return {
    ok: true,
    evalBarEpoch,
    entryPx,
    atr14: round2(atr14),
    trend,
    rolloverSkipped,
    replayedBars,
    newSignals,
    closedTrades,
    blockedByG1,
    messages,
    state: nextState,
  };
}

module.exports = {
  GOLDIE_STATE_KEY,
  GOLDIE_LEDGER_KEY,
  GOLDIE_LOCK_KEY,
  GOLD_COST_1X_USD,
  GOLD_COST_2X_USD,
  GOLD_SWAP_NIGHT_USD,
  MAX_REPLAY_BARS,
  DEFAULT_CFG,
  computeEma,
  computeWilderRsi,
  computeWilderAtr,
  checkG1Bos24,
  filterClosedBars,
  parseState,
  defaultState,
  parseLedger,
  defaultLedger,
  buildSettledEntry,
  appendLedgerEntries,
  computeGoldieLedgerStats,
  evaluateGoldieTick,
};
