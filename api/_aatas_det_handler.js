// api/_aatas_det_handler.js — Handler endpoint ?action=aatas_det untuk api/admin.js
// Underscore prefix = modul internal, tidak memakan slot Vercel Serverless Function.
//
// Operasi (auth wajib CRON_SECRET / x-admin-secret / x-cron-secret / x-vercel-cron):
//   GET  ?action=aatas_det&op=status
//   POST ?action=aatas_det&op=seed_yields
//   POST ?action=aatas_det&op=signal[&week=YYYY-MM-DD][&dry_run=1]
//   POST ?action=aatas_det&op=settle[&week=YYYY-MM-DD]

const dataMod = require('./_aatas_det_data');
const engine = require('./_aatas_det_engine');

const AJ_LEDGER_KEY = 'aatas_aj:ledger:v1';

function safeJsonParse(raw, fallback = null) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

async function readLedger(redisCmd) {
  const raw = await redisCmd('GET', dataMod.LEDGER_KEY);
  const parsed = safeJsonParse(raw, null);
  if (parsed && Array.isArray(parsed.entries)) {
    const weeks = new Set();
    for (const row of parsed.entries) {
      if (row.engine !== engine.ENGINE_ID || weeks.has(row.week) || !engine.verifySignalHash(row)) throw new Error('Ledger V2 tidak valid');
      weeks.add(row.week);
    }
    return {
      engine: parsed.engine || engine.ENGINE_ID,
      mode: engine.ENGINE_MODE,
      entries: parsed.entries,
    };
  }
  if (raw != null) throw new Error('Format ledger tidak valid');
  return engine.createEmptyLedger();
}

// Ledger Habel (AJ) dibaca terpisah untuk statistik gabungan dan deteksi tabrakan pair.
// Ledger rusak atau belum ada tidak boleh menggagalkan endpoint Kain.
async function readAjEntries(redisCmd) {
  const raw = await redisCmd('GET', AJ_LEDGER_KEY);
  const parsed = safeJsonParse(raw, null);
  return parsed && Array.isArray(parsed.entries) ? parsed.entries : [];
}

async function readPortfolioStats(redisCmd, entries) {
  const ajEntries = await readAjEntries(redisCmd);
  return engine.computePortfolioStats(entries, ajEntries);
}

async function readYieldCache(redisCmd) {
  const raw = await redisCmd('GET', dataMod.YIELD_CACHE_KEY);
  const parsed = safeJsonParse(raw, null);
  if (parsed && parsed.yields && typeof parsed.yields === 'object') return parsed;
  return { updated_utc: null, yields: { USD: {}, EUR: {}, JPY: {}, CAD: {}, GBP: {} } };
}

function summarizeYieldHealth(yieldCache, refDateIso = new Date().toISOString().slice(0, 10)) {
  const health = {};
  const yields = (yieldCache && yieldCache.yields) || {};
  for (const c of dataMod.YLD_CCYS) {
    const dates = Object.keys(yields[c] || {}).sort();
    const latest = dates.length ? dates[dates.length - 1] : null;
    const ageDays = latest ? dataMod.diffCalendarDays(refDateIso, latest) : null;
    health[c] = {
      count: dates.length,
      latest,
      age_days: ageDays,
      ok: dates.length >= 61 && ageDays != null && ageDays <= dataMod.STALENESS_MAX_DAYS,
    };
  }
  return {
    updated_utc: (yieldCache && yieldCache.updated_utc) || null,
    currencies: health,
    all_ok: Object.values(health).every((h) => h.ok),
  };
}

async function acquireLock(redisCmd, lockKey, ttlSec) {
  const token = require('node:crypto').randomUUID();
  return await redisCmd('SET', lockKey, token, 'NX', 'EX', String(ttlSec)) === 'OK' ? token : null;
}

async function releaseLock(redisCmd, key, token) {
  await redisCmd('EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end", 1, key, token);
}

async function commitLedger(redisCmd, key, token, ledger) {
  const script = "if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end redis.call('SET',KEYS[2],ARGV[2]) return 1";
  const ok = await redisCmd('EVAL', script, 2, key, dataMod.LEDGER_KEY, token, JSON.stringify(ledger));
  if (Number(ok) !== 1) throw new Error('Kunci ledger kedaluwarsa');
}

async function handleAatasDet(req, res, {
  isCron,
  redisCmd,
  fetchImpl = fetch,
  now = () => new Date(),
} = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!isCron) {
    return res.status(401).json({ error: 'Unauthorized — kunci admin/cron wajib untuk aatas_det' });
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
    const [ledger, yieldCache, ajEntries] = await Promise.all([
      readLedger(redisCmd),
      readYieldCache(redisCmd),
      readAjEntries(redisCmd),
    ]);
    const stats = engine.computePortfolioStats(ledger.entries, ajEntries);
    const lastCompletedMonday = engine.getLastCompletedMondayUtc(currentNow);
    const openEntries = ledger.entries
      .filter((e) => e && e.status !== 'SETTLED')
      .sort((a, b) => String(b.week || '').localeCompare(String(a.week || '')));
    const overdueSignals = openEntries.filter((e) => e.week && e.week <= lastCompletedMonday);
    const activeSignals = openEntries.filter((e) => !e.week || e.week > lastCompletedMonday);
    const yieldHealth = summarizeYieldHealth(yieldCache, currentNow.toISOString().slice(0, 10));
    return res.status(200).json({
      ok: true,
      engine: engine.ENGINE_ID,
      mode: engine.ENGINE_MODE,
      min_score_spread: engine.MIN_SCORE_SPREAD,
      enabled: !detDisabled,
      target_monday_utc: engine.getTargetMondayUtc(currentNow),
      last_completed_monday_utc: lastCompletedMonday,
      yield_health: yieldHealth,
      active_signals: activeSignals,
      overdue_signals: overdueSignals,
      stats,
      entries: [...ledger.entries].sort((a, b) => String(b.week || '').localeCompare(String(a.week || ''))),
    });
  }

  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: `Method Not Allowed — op=${op} wajib POST` });
  }

  if (op === 'seed_yields') {
    const existingCache = await readYieldCache(redisCmd);
    const { cache, sourceStatus } = await dataMod.fetchOfficialYields({
      yearNow: currentNow.getUTCFullYear(),
      seedMode: true,
      existingCache,
      fetchImpl,
      nowIso: currentNow.toISOString(),
    });
    await redisCmd('SET', dataMod.YIELD_CACHE_KEY, JSON.stringify(cache));
    const yieldHealth = summarizeYieldHealth(cache, currentNow.toISOString().slice(0, 10));
    return res.status(200).json({
      ok: true,
      op: 'seed_yields',
      updated_utc: cache.updated_utc,
      sources: sourceStatus,
      yield_health: yieldHealth,
    });
  }

  if (detDisabled) {
    return res.status(503).json({
      ok: false,
      disabled: true,
      error: 'AATAS Deterministik dinonaktifkan (AATAS_DET_ENABLED=0)',
    });
  }

  if (op === 'signal') {
    const weekMonday = String(req.query?.week || engine.getTargetMondayUtc(currentNow)).trim();
    const dryRun = req.query?.dry_run === '1' || req.query?.dry_run === 'true';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekMonday) || engine.utcDayOfWeek(weekMonday) !== 1) {
      return res.status(400).json({ ok: false, error: `Parameter week harus hari Senin YYYY-MM-DD, diterima: ${weekMonday}` });
    }
    const cutoffFriday = engine.addDaysIso(weekMonday, -3);

    const ledger = await readLedger(redisCmd);
    const existing = ledger.entries.find((e) => e && e.week === weekMonday);
    if (existing && !dryRun) {
      return res.status(200).json({
        ok: true,
        op: 'signal',
        skipped: true,
        reason: 'already_frozen',
        signal: existing,
        stats: await readPortfolioStats(redisCmd, ledger.entries),
      });
    }

    const start = Date.parse(weekMonday+'T00:00:00Z');
    const inWindow = at => at >= start-2*86400000 && at < start;
    if (!dryRun && !inWindow(currentNow)) return res.status(422).json({ok:false,code:'OUTSIDE_SIGNAL_WINDOW'});
    const lockKey = 'aatas_det:lock:v2';
    let locked;
    if (!dryRun) {
      locked = await acquireLock(redisCmd, lockKey, 55);
      if (!locked) {
        return res.status(200).json({
          ok: true,
          op: 'signal',
          skipped: true,
          reason: 'lock_busy',
          week: weekMonday,
        });
      }
    }

    try {
      const existingCache = await readYieldCache(redisCmd);
      const { cache, sourceStatus } = await dataMod.fetchOfficialYields({
        yearNow: Number(weekMonday.slice(0, 4)),
        seedMode: false,
        existingCache,
        fetchImpl,
        nowIso: currentNow.toISOString(),
      });
      if (!dryRun) {
        await redisCmd('SET', dataMod.YIELD_CACHE_KEY, JSON.stringify(cache));
      }

      const { fx, sources: fxSources, errors: fxErrors, timestamps } = await dataMod.fetchFxDailyAll({
        fetchImpl,
        redisCmd,
      });

      const freshness = dataMod.validateDataFreshness({
        yields: cache.yields,
        fx,
        cutoffFriday,
      });
      if (dataMod.PAIRS_5C.some(p => fxSources[p] !== 'yahoo')) {
        freshness.ok = false;
        freshness.issues.push('unverified_fx_calendar');
      }
      if (!freshness.ok) {
        return res.status(422).json({
          ok: false,
          op: 'signal',
          code: 'DATA_STALE',
          week: weekMonday,
          cutoff_friday: cutoffFriday,
          freshness,
          yield_sources: sourceStatus,
          fx_sources: fxSources,
          fx_errors: fxErrors,
        });
      }

      const generated = now();
      if (!dryRun && !inWindow(generated)) return res.status(422).json({ok:false,code:'OUTSIDE_SIGNAL_WINDOW'});
      const signal = engine.computeSignal({
        weekMonday,
        yields: cache.yields,
        fx,
        generatedUtc: generated.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      });

      if (!signal.terms) {
        const skipReason = signal.pair === 'CADJPY' ? 'cost_unverified_cadjpy' : 'cost_unverified';
        return res.status(200).json({
          ok: true,
          op: 'signal',
          skipped: true,
          reason: skipReason,
          ...(dryRun ? { dry_run: true } : {}),
          week: weekMonday,
          pair: signal.pair,
          action: signal.action,
        });
      }
      const scoreSpread = engine.computeScoreSpread(signal);
      if (scoreSpread < engine.MIN_SCORE_SPREAD) {
        return res.status(200).json({
          ok: true,
          op: 'signal',
          skipped: true,
          reason: 'weak_signal_spread',
          ...(dryRun ? { dry_run: true } : {}),
          week: weekMonday,
          score_spread: scoreSpread,
          min_score_spread: engine.MIN_SCORE_SPREAD,
          pair: signal.pair,
          action: signal.action,
        });
      }
      const subset = obj => Object.fromEntries(Object.keys(obj).filter(k=>k<=cutoffFriday).sort().slice(-61).map(k=>[k,obj[k]]));
      const snapshot = obj => Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,subset(v)]));
      const inputs = { fx:snapshot(fx), timestamps:snapshot(timestamps), yields:snapshot(cache.yields) };
      signal.input_hash = engine.computeSignalHash(inputs);
      signal.hash = engine.computeSignalHash(signal);
      if (dryRun) {
        return res.status(200).json({
          ok: true,
          op: 'signal',
          dry_run: true,
          signal,
          freshness,
          yield_sources: sourceStatus,
          fx_sources: fxSources,
        });
      }

      // Re-read sekali sebelum tulis untuk mencegah race
      const latestLedger = await readLedger(redisCmd);
      const already = latestLedger.entries.find((e) => e && e.week === weekMonday);
      if (already) {
        return res.status(200).json({
          ok: true,
          op: 'signal',
          skipped: true,
          reason: 'already_frozen',
          signal: already,
          stats: await readPortfolioStats(redisCmd, latestLedger.entries),
        });
      }

      if (!inWindow(now())) return res.status(422).json({ok:false,code:'OUTSIDE_SIGNAL_WINDOW'});
      const saved = await redisCmd('SET', 'aatas_det:inputs:v2:'+signal.input_hash, JSON.stringify(inputs), 'NX');
      if (saved !== 'OK' && engine.computeSignalHash(JSON.parse(await redisCmd('GET','aatas_det:inputs:v2:'+signal.input_hash))) !== signal.input_hash) throw new Error('Snapshot tidak valid');
      if (!inWindow(now())) return res.status(422).json({ok:false,code:'OUTSIDE_SIGNAL_WINDOW'});
      latestLedger.entries.push(signal);
      latestLedger.entries.sort((a, b) => String(a.week || '').localeCompare(String(b.week || '')));
      await commitLedger(redisCmd, lockKey, locked, latestLedger);

      return res.status(200).json({
        ok: true,
        op: 'signal',
        skipped: false,
        signal,
        stats: await readPortfolioStats(redisCmd, latestLedger.entries),
        freshness,
        yield_sources: sourceStatus,
        fx_sources: fxSources,
      });
    } finally {
      if (!dryRun) await releaseLock(redisCmd, lockKey, locked);
    }
  }

  if (op === 'settle') {
    const defaultWeek = engine.getLastCompletedMondayUtc(currentNow);
    const reqWeek = req.query?.week ? String(req.query.week).trim() : null;
    if (reqWeek && (!/^\d{4}-\d{2}-\d{2}$/.test(reqWeek) || engine.utcDayOfWeek(reqWeek) !== 1)) {
      return res.status(400).json({ ok: false, error: `Parameter week harus hari Senin YYYY-MM-DD, diterima: ${reqWeek}` });
    }

    const ledger = await readLedger(redisCmd);
    const targetWeek = reqWeek || defaultWeek;
    let entry = ledger.entries.find((e) => e && e.week === targetWeek);
    if (!entry && !reqWeek) {
      // Cari entri OPEN tertua yang pekan-nya sudah lewat (<= defaultWeek)
      entry = ledger.entries
        .filter((e) => e && e.status !== 'SETTLED' && e.week <= defaultWeek)
        .sort((a, b) => String(a.week).localeCompare(String(b.week)))[0];
    }

    if (!entry) {
      return res.status(200).json({
        ok: true,
        op: 'settle',
        skipped: true,
        reason: 'no_open_entry',
        week: targetWeek,
        stats: await readPortfolioStats(redisCmd, ledger.entries),
      });
    }
    if (entry.status === 'SETTLED') {
      return res.status(200).json({
        ok: true,
        op: 'settle',
        skipped: true,
        reason: 'already_settled',
        entry,
        stats: await readPortfolioStats(redisCmd, ledger.entries),
      });
    }

    if (entry.week > defaultWeek) return res.status(422).json({ ok:false,code:'WEEK_INCOMPLETE' });
    const lockKey = 'aatas_det:lock:v2';
    const locked = await acquireLock(redisCmd, lockKey, 55);
    if (!locked) {
      return res.status(200).json({ ok: true, op: 'settle', skipped: true, reason: 'lock_busy', week: entry.week });
    }

    try {
      const savedInputs = safeJsonParse(await redisCmd('GET', 'aatas_det:inputs:v2:' + entry.input_hash));
      if (!savedInputs || engine.computeSignalHash(savedInputs) !== entry.input_hash) {
        return res.status(409).json({ok:false,code:'INPUT_INTEGRITY'});
      }
      const pairs = [...new Set([entry.pair,engine.conversionPair(entry.pair)].filter(Boolean))];
      let extrema = null;
      const quotes = Object.fromEntries(await Promise.all(pairs.map(async (p) => {
        if (p === entry.pair && typeof dataMod.fetchWeeklyH1Window === 'function') {
          const win = await dataMod.fetchWeeklyH1Window(p, entry.week, fetchImpl);
          if (win && Array.isArray(win.openClose)) {
            extrema = { high: win.high, low: win.low };
            return [p, win.openClose];
          }
        }
        return [p, await dataMod.fetchExactHours(p, entry.week, fetchImpl)];
      })));
      const settledRes = engine.computeSettlement({
        entry,
        quotes,
        extrema,
        settledUtc: currentNow.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      });
      if (!settledRes.ok) {
        return res.status(200).json({
          ok: false,
          op: 'settle',
          skipped: true,
          reason: settledRes.reason,
          available_days: settledRes.available_days,
          week: entry.week,
        });
      }

      const latestLedger = await readLedger(redisCmd);
      const idx = latestLedger.entries.findIndex((e) => e && e.week === entry.week);
      if (idx < 0 || latestLedger.entries[idx].status === 'SETTLED') {
        return res.status(200).json({
          ok: true,
          op: 'settle',
          skipped: true,
          reason: 'already_settled',
          entry: idx >= 0 ? latestLedger.entries[idx] : entry,
          stats: await readPortfolioStats(redisCmd, latestLedger.entries),
        });
      }

      latestLedger.entries[idx] = {
        ...latestLedger.entries[idx],
        signal_hash: entry.hash,
        status: 'SETTLED',
        settled: settledRes.settled,
      };
      latestLedger.entries[idx].hash = engine.computeSignalHash(latestLedger.entries[idx]);
      await commitLedger(redisCmd, lockKey, locked, latestLedger);

      return res.status(200).json({
        ok: true,
        op: 'settle',
        skipped: false,
        entry: latestLedger.entries[idx],
        fx_source: 'yahoo_h1_utc',
        stats: await readPortfolioStats(redisCmd, latestLedger.entries),
      });
    } finally {
      await releaseLock(redisCmd, lockKey, locked);
    }
  }

  return res.status(400).json({ error: `op tidak dikenal: ${op} — gunakan status, seed_yields, signal, atau settle` });
}

module.exports = {
  handleAatasDet,
  summarizeYieldHealth,
};
