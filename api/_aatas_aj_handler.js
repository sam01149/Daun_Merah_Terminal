// api/_aatas_aj_handler.js — Handler endpoint ?action=aatas_aj untuk api/admin.js
// Mesin 2: PLAN AJ (Pekan Tenang) — terpisah penuh dari E2 V2 (aatas_det) & AATAS LLM lama.
//
// Operasi (auth wajib CRON_SECRET / isCron):
//   GET  ?action=aatas_aj&op=status
//   POST ?action=aatas_aj&op=seed_macro  (body JSON: { rows: [...] } atau { packed: {...} })
//   POST ?action=aatas_aj&op=screen[&week=YYYY-MM-DD]
//   POST ?action=aatas_aj&op=check[&week=YYYY-MM-DD][&day=YYYY-MM-DD]
//   POST ?action=aatas_aj&op=settle[&week=YYYY-MM-DD]

const crypto = require('node:crypto');
const aj = require('./_aatas_aj_engine');
const { normalizeMacroReleases } = require('./_macro_surprise');
const { getTargetMondayUtc } = require('./_aatas_det_engine');

const AJ_MACRO_KEY = 'aatas_aj:macro_history:v1';
const AJ_LEDGER_KEY = 'aatas_aj:ledger:v1';
const AJ_LOCK_KEY = 'aatas_aj:lock:v1';
const AJ_FF_HISTORY_KEY = 'aatas_aj:ff_history:v1';
const FF_HISTORY_KEEP_MS = 21 * 86400000;

function safeJsonParse(raw, fallback = null) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (_) { return fallback; }
}

async function readAjLedger(redisCmd) {
  const raw = await redisCmd('GET', AJ_LEDGER_KEY);
  const parsed = safeJsonParse(raw, null);
  if (parsed && Array.isArray(parsed.entries) && Array.isArray(parsed.screens)) {
    return parsed;
  }
  return aj.createEmptyAjLedger();
}

async function readMacroPacked(redisCmd) {
  const raw = await redisCmd('GET', AJ_MACRO_KEY);
  return safeJsonParse(raw, null);
}

function mergeFfHistory(existingEvents, freshEvents, nowMs) {
  const cutoffMs = nowMs - FF_HISTORY_KEEP_MS;
  const map = new Map();
  for (const ev of [...(existingEvents || []), ...(freshEvents || [])]) {
    if (!ev || !ev.currency || !ev.title || !Number.isFinite(Number(ev.time_ms))) continue;
    const ms = Number(ev.time_ms);
    if (ms < cutoffMs) continue;
    const key = `${String(ev.currency).toUpperCase()}|${ms}|${ev.title}`;
    map.set(key, ev); // event terbaru menimpa jika ada pembaruan forecast/impact
  }
  return [...map.values()].sort((a, b) => Number(a.time_ms) - Number(b.time_ms));
}

async function readFfHistory(redisCmd) {
  const raw = await redisCmd('GET', AJ_FF_HISTORY_KEY);
  const parsed = safeJsonParse(raw, null);
  return Array.isArray(parsed) ? parsed : [];
}

async function saveFfHistory(redisCmd, events, nowMs) {
  const trimmed = mergeFfHistory([], events, nowMs);
  await redisCmd('SET', AJ_FF_HISTORY_KEY, JSON.stringify(trimmed));
  return trimmed;
}

// Parse XML kalender Forex Factory (thisweek / nextweek) -> [{ currency, title, impact, forecast, time_ms }]
function parseFfCalendarXml(xmlText) {
  const events = [];
  if (!xmlText || typeof xmlText !== 'string') return events;
  const blocks = xmlText.match(/<event>[\s\S]*?<\/event>/gi) || [];
  const tagVal = (blk, tag) => {
    const m = blk.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i'));
    return m ? m[1].trim() : '';
  };
  for (const blk of blocks) {
    const title = tagVal(blk, 'title');
    const currency = tagVal(blk, 'country').toUpperCase();
    const dateStr = tagVal(blk, 'date'); // MM-DD-YYYY
    const timeStr = tagVal(blk, 'time'); // e.g. "8:30am" or "1:00pm" (UTC/GMT pada feed faireconomy)
    const impact = tagVal(blk, 'impact');
    const forecast = tagVal(blk, 'forecast');
    const dm = dateStr.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (!dm || !currency) continue;
    const isoDate = `${dm[3]}-${dm[1]}-${dm[2]}`;
    let hr = 0;
    let mn = 0;
    const tm = timeStr.toLowerCase().match(/^(\d{1,2}):(\d{2})(am|pm)$/);
    if (tm) {
      hr = Number(tm[1]) % 12 + (tm[3] === 'pm' ? 12 : 0);
      mn = Number(tm[2]);
    }
    const timeMs = Date.UTC(Number(dm[3]), Number(dm[1]) - 1, Number(dm[2]), hr, mn, 0);
    events.push({ currency, title, impact, forecast, date: isoDate, time_ms: timeMs });
  }
  return events;
}

async function fetchTradingViewEvents({ now = new Date(), fetchImpl = fetch } = {}) {
  const from = new Date(now.getTime() - 10 * 86400000);
  const to = new Date(now.getTime() + 10 * 86400000);
  const params = new URLSearchParams({
    from: from.toISOString(),
    to: to.toISOString(),
    countries: 'US,EU,GB,JP,CA,AU,NZ,CH',
  });
  const url = `https://economic-calendar.tradingview.com/events?${params}`;
  const r = await fetchImpl(url, {
    headers: {
      Origin: 'https://www.tradingview.com',
      Referer: 'https://www.tradingview.com/economic-calendar/',
      'User-Agent': 'Mozilla/5.0',
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`TradingView HTTP ${r.status}`);
  const obj = await r.json();
  const rows = Array.isArray(obj?.result) ? obj.result : [];
  return { rows, fetchedAt: now.toISOString() };
}

async function fetchFfEvents({ fetchImpl = fetch } = {}) {
  const urls = [
    'https://nfs.faireconomy.media/ff_calendar_thisweek.xml',
    'https://nfs.faireconomy.media/ff_calendar_nextweek.xml',
  ];
  const all = [];
  const seen = new Set();
  for (const url of urls) {
    try {
      const r = await fetchImpl(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DaunMerah/1.0)' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) continue;
      const xml = await r.text();
      for (const ev of parseFfCalendarXml(xml)) {
        const key = `${ev.currency}|${ev.time_ms}|${ev.title}`;
        if (!seen.has(key)) {
          seen.add(key);
          all.push(ev);
        }
      }
    } catch (_) { /* best effort per file */ }
  }
  return all;
}

async function fetchYahooH1(pair, { range = '60d', fetchImpl = fetch } = {}) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(pair + '=X')}?range=${range}&interval=1h`;
  const r = await fetchImpl(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`Yahoo H1 ${pair} HTTP ${r.status}`);
  const obj = await r.json();
  const res0 = obj?.chart?.result?.[0];
  const ts = res0?.timestamp || [];
  const q = res0?.indicators?.quote?.[0] || {};
  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if ([o, h, l, c].some((v) => v == null || !Number.isFinite(v) || v <= 0)) continue;
    bars.push({ t_ms: ts[i] * 1000, o: Number(o), h: Number(h), l: Number(l), c: Number(c) });
  }
  return bars;
}

async function acquireLock(redisCmd, ttlSec = 50) {
  const token = crypto.randomUUID();
  const ok = await redisCmd('SET', AJ_LOCK_KEY, token, 'NX', 'EX', String(ttlSec));
  return ok === 'OK' ? token : null;
}

async function releaseLock(redisCmd, token) {
  if (!token) return;
  await redisCmd('EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end", 1, AJ_LOCK_KEY, token).catch(() => {});
}

async function handleAatasAj(req, res, {
  isCron,
  redisCmd,
  fetchImpl = fetch,
  now = () => new Date(),
} = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!isCron) {
    return res.status(401).json({ error: 'Unauthorized — kunci admin/cron wajib untuk aatas_aj' });
  }

  const op = String(req.query?.op || 'status').trim();
  const method = String(req.method || 'GET').toUpperCase();
  const detDisabled = process.env.AATAS_DET_ENABLED === '0';
  const currentNow = now();

  if (op === 'status') {
    if (method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ error: 'Method Not Allowed — op=status hanya menerima GET' });
    }
    const [ledger, packed] = await Promise.all([
      readAjLedger(redisCmd),
      readMacroPacked(redisCmd),
    ]);
    const settled = ledger.entries.filter((e) => e.status === 'SETTLED' && e.settled);
    const active = ledger.entries.filter((e) => e.status !== 'SETTLED' && e.status !== 'CANCELLED');
    const net1x = settled.reduce((a, e) => a + Number(e.settled.r_net_1x || 0), 0);
    const net2x = settled.reduce((a, e) => a + Number(e.settled.r_net_2x || 0), 0);
    const wins = settled.filter((e) => Number(e.settled.r_net_2x || 0) > 0).length;
    return res.status(200).json({
      ok: true,
      engine: aj.ENGINE_ID,
      mode: aj.ENGINE_MODE,
      enabled: !detDisabled,
      target_monday_utc: getTargetMondayUtc(currentNow),
      macro_history: {
        seeded: Boolean(packed && packed.count >= 500),
        count: packed?.count || 0,
        updated_utc: packed?.updated_utc || null,
      },
      latest_screen: ledger.screens.length ? ledger.screens[ledger.screens.length - 1] : null,
      active_signals: active,
      stats: {
        settled_count: settled.length,
        wins_2x: wins,
        net_r_1x: aj.roundN(net1x, 4),
        net_r_2x: aj.roundN(net2x, 4),
      },
      entries: [...ledger.entries].reverse().slice(0, 30),
    });
  }

  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: `Method Not Allowed — op=${op} wajib POST` });
  }

  if (detDisabled && op !== 'seed_macro') {
    return res.status(503).json({ ok: false, disabled: true, error: 'AATAS Deterministik dinonaktifkan (AATAS_DET_ENABLED=0)' });
  }

  // ── op=seed_macro: terima histori makro 4 tahun (packed atau rows) ke Redis ──
  if (op === 'seed_macro') {
    const body = req.body && typeof req.body === 'object' ? req.body : safeJsonParse(req.body, {});
    const existing = aj.unpackMacroRows(await readMacroPacked(redisCmd));
    let incoming = [];
    if (body?.packed?.data_gz_b64) {
      incoming = aj.unpackMacroRows(body.packed);
    } else if (Array.isArray(body?.rows)) {
      incoming = body.rows;
    } else {
      return res.status(400).json({ ok: false, error: 'Body wajib memuat packed atau rows' });
    }
    const mergedPacked = aj.packMacroRows([...existing, ...incoming], { nowMs: currentNow.getTime() });
    await redisCmd('SET', AJ_MACRO_KEY, JSON.stringify(mergedPacked));
    return res.status(200).json({
      ok: true,
      op: 'seed_macro',
      count: mergedPacked.count,
      updated_utc: mergedPacked.updated_utc,
    });
  }

  const token = await acquireLock(redisCmd, 50);
  if (!token) {
    return res.status(200).json({ ok: true, op, skipped: true, reason: 'lock_busy' });
  }

  try {
    // ── op=screen: saring 7 mode PLAN AJ untuk pekan Senin target ──
    if (op === 'screen') {
      const weekMonday = String(req.query?.week || getTargetMondayUtc(currentNow)).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(weekMonday) || aj.utcDayOfWeek(weekMonday) !== 1) {
        return res.status(400).json({ ok: false, error: `Parameter week harus hari Senin YYYY-MM-DD, diterima: ${weekMonday}` });
      }
      const ledger = await readAjLedger(redisCmd);
      const existingScreen = ledger.screens.find((s) => s.week === weekMonday);
      if (existingScreen && req.query?.force !== '1') {
        return res.status(200).json({ ok: true, op: 'screen', skipped: true, reason: 'already_screened', screen: existingScreen });
      }
      const existingPacked = await readMacroPacked(redisCmd);
      const baseRows = aj.unpackMacroRows(existingPacked);
      if (baseRows.length < 500) {
        return res.status(422).json({ ok: false, op: 'screen', code: 'MACRO_HISTORY_NOT_SEEDED', count: baseRows.length });
      }
      // Ambil rilis baru TradingView + kalender FF
      let tvRows = [];
      let tvFetchedAt = currentNow.toISOString();
      try {
        const tv = await fetchTradingViewEvents({ now: currentNow, fetchImpl });
        tvRows = tv.rows;
        tvFetchedAt = tv.fetchedAt;
      } catch (e) {
        return res.status(422).json({ ok: false, op: 'screen', code: 'TV_FETCH_FAILED', error: e.message });
      }
      const normNew = normalizeMacroReleases(tvRows, { observedAt: tvFetchedAt });
      const mergedPacked = aj.packMacroRows([...baseRows, ...normNew], { nowMs: currentNow.getTime() });
      await redisCmd('SET', AJ_MACRO_KEY, JSON.stringify(mergedPacked));

      const ffEventsFresh = await fetchFfEvents({ fetchImpl });
      const ffEventsHistory = await readFfHistory(redisCmd);
      const ffEvents = mergeFfHistory(ffEventsHistory, ffEventsFresh, currentNow.getTime());
      if (!ffEvents.length) {
        return res.status(422).json({ ok: false, op: 'screen', code: 'FF_CALENDAR_EMPTY' });
      }
      if (ffEventsFresh.length) {
        await saveFfHistory(redisCmd, ffEvents, currentNow.getTime());
      }

      const fullRows = aj.unpackMacroRows(mergedPacked);
      const screen = aj.screenWeekAllModes({
        weekMonday,
        macroRows: fullRows,
        ffEvents,
        tvRows,
        asOfMs: currentNow.getTime(),
      });
      ledger.screens = [...ledger.screens.filter((s) => s.week !== weekMonday), screen].slice(-52);
      await redisCmd('SET', AJ_LEDGER_KEY, JSON.stringify(ledger));
      return res.status(200).json({ ok: true, op: 'screen', screen });
    }

    // ── op=check: cek tren H4, ATR14, berita +-60m pada Senin/Selasa 08:00 NY ──
    if (op === 'check') {
      const nyNow = aj.getNyParts(currentNow.getTime());
      const weekMonday = String(req.query?.week || getTargetMondayUtc(currentNow)).trim();
      const entryDayIso = String(req.query?.day || nyNow.dateIso).trim();
      const forceWindow = req.query?.force === '1';

      // DST guard: karena cron berjalan di 12:05 & 13:05 UTC, hanya eksekusi saat jam NY === 8
      if (!forceWindow && nyNow.hour !== 8) {
        return res.status(200).json({ ok: true, op: 'check', skipped: true, reason: 'outside_08ny_hour', ny_hour: nyNow.hour });
      }
      const ledger = await readAjLedger(redisCmd);
      const alreadyEntry = ledger.entries.find((e) => e.week === weekMonday);
      if (alreadyEntry) {
        return res.status(200).json({ ok: true, op: 'check', skipped: true, reason: 'week_already_has_entry', signal: alreadyEntry });
      }
      const screen = ledger.screens.find((s) => s.week === weekMonday);
      if (!screen || !screen.ordered_candidates || !screen.ordered_candidates.length) {
        return res.status(200).json({ ok: true, op: 'check', skipped: true, reason: 'no_macro_candidate', week: weekMonday });
      }

      const checked = [];
      let chosen = null;
      for (const cand of screen.ordered_candidates) {
        try {
          const h1Bars = await fetchYahooH1(cand.pair, { range: '60d', fetchImpl });
          const ev = aj.evaluateAjEntry({
            candidate: cand,
            h1Bars,
            ffHighTimesByCcy: screen.ff_high_times_by_ccy || {},
            entryDayIso,
            generatedUtc: currentNow.toISOString().replace(/\.\d{3}Z$/, 'Z'),
          });
          checked.push({ pair: cand.pair, mode: cand.mode, ok: ev.ok, reason: ev.reason || 'passed' });
          if (ev.ok) {
            chosen = ev.signal;
            break;
          }
        } catch (e) {
          checked.push({ pair: cand.pair, mode: cand.mode, ok: false, reason: `fetch_err:${e.message}` });
        }
      }

      if (!chosen) {
        return res.status(200).json({ ok: true, op: 'check', skipped: true, reason: 'no_candidate_passed_tech', week: weekMonday, entry_day: entryDayIso, checked });
      }

      ledger.entries.push(chosen);
      await redisCmd('SET', AJ_LEDGER_KEY, JSON.stringify(ledger));
      return res.status(200).json({ ok: true, op: 'check', signal: chosen, checked });
    }

    // ── op=settle: hitung hasil sinyal AJ yang sudah lewat expiry_utc ──
    if (op === 'settle') {
      const ledger = await readAjLedger(redisCmd);
      const targetWeek = req.query?.week ? String(req.query.week).trim() : null;
      const openList = ledger.entries.filter((e) =>
        e.status !== 'SETTLED' &&
        (!targetWeek || e.week === targetWeek) &&
        Date.parse(e.expiry_utc) <= currentNow.getTime()
      );
      if (!openList.length) {
        return res.status(200).json({ ok: true, op: 'settle', skipped: true, reason: 'no_expired_open_signal' });
      }
      const settledEntries = [];
      for (const entry of openList) {
        const h1Bars = await fetchYahooH1(entry.pair, { range: '14d', fetchImpl });
        const settledRes = aj.settleAjTrade({
          entry,
          h1Bars,
          settledUtc: currentNow.toISOString().replace(/\.\d{3}Z$/, 'Z'),
        });
        entry.settled = settledRes;
        entry.status = settledRes.cancelled ? 'CANCELLED' : 'SETTLED';
        settledEntries.push(entry);
      }
      await redisCmd('SET', AJ_LEDGER_KEY, JSON.stringify(ledger));
      return res.status(200).json({ ok: true, op: 'settle', settled: settledEntries });
    }

    return res.status(400).json({ ok: false, error: `op tidak dikenal: ${op} — gunakan status, seed_macro, screen, check, atau settle` });
  } finally {
    await releaseLock(redisCmd, token);
  }
}

module.exports = {
  AJ_MACRO_KEY,
  AJ_LEDGER_KEY,
  AJ_LOCK_KEY,
  AJ_FF_HISTORY_KEY,
  parseFfCalendarXml,
  mergeFfHistory,
  fetchTradingViewEvents,
  fetchFfEvents,
  fetchYahooH1,
  handleAatasAj,
};
