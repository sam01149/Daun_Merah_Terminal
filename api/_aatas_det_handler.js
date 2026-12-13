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
    return {
      engine: parsed.engine || engine.ENGINE_ID,
      mode: engine.ENGINE_MODE,
      entries: parsed.entries,
    };
  }
  return engine.createEmptyLedger();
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

async function acquireLock(redisCmd, lockKey, ttlSec = 55) {
  try {
    const res = await redisCmd('SET', lockKey, '1', 'NX', 'EX', String(ttlSec));
    return res === 'OK';
  } catch (_) {
    return true; // fail-open bila Redis tidak dukung argumen, tetap terlindungi cek idempoten
  }
}

async function releaseLock(redisCmd, lockKey) {
  try {
    await redisCmd('DEL', lockKey);
  } catch (_) { /* abaikan */ }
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
    const [ledger, yieldCache] = await Promise.all([
      readLedger(redisCmd),
      readYieldCache(redisCmd),
    ]);
    const stats = engine.computePortfolioStats(ledger.entries);
    const activeSignals = ledger.entries
      .filter((e) => e && e.status !== 'SETTLED')
      .sort((a, b) => String(b.week || '').localeCompare(String(a.week || '')));
    const yieldHealth = summarizeYieldHealth(yieldCache, currentNow.toISOString().slice(0, 10));
    return res.status(200).json({
      ok: true,
      engine: engine.ENGINE_ID,
      mode: engine.ENGINE_MODE,
      enabled: !detDisabled,
      target_monday_utc: engine.getTargetMondayUtc(currentNow),
      yield_health: yieldHealth,
      active_signals: activeSignals,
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
        stats: engine.computePortfolioStats(ledger.entries),
      });
    }

    const lockKey = `aatas_det:lock:signal:${weekMonday}`;
    if (!dryRun) {
      const locked = await acquireLock(redisCmd, lockKey, 55);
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

      const { fx, sources: fxSources, errors: fxErrors } = await dataMod.fetchFxDailyAll({
        fetchImpl,
        redisCmd,
      });

      const freshness = dataMod.validateDataFreshness({
        yields: cache.yields,
        fx,
        cutoffFriday,
      });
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

      const signal = engine.computeSignal({
        weekMonday,
        yields: cache.yields,
        fx,
        generatedUtc: currentNow.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      });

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
          stats: engine.computePortfolioStats(latestLedger.entries),
        });
      }

      latestLedger.entries.push(signal);
      latestLedger.entries.sort((a, b) => String(a.week || '').localeCompare(String(b.week || '')));
      await redisCmd('SET', dataMod.LEDGER_KEY, JSON.stringify(latestLedger));

      return res.status(200).json({
        ok: true,
        op: 'signal',
        skipped: false,
        signal,
        stats: engine.computePortfolioStats(latestLedger.entries),
        freshness,
        yield_sources: sourceStatus,
        fx_sources: fxSources,
      });
    } finally {
      if (!dryRun) await releaseLock(redisCmd, lockKey);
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
        stats: engine.computePortfolioStats(ledger.entries),
      });
    }
    if (entry.status === 'SETTLED') {
      return res.status(200).json({
        ok: true,
        op: 'settle',
        skipped: true,
        reason: 'already_settled',
        entry,
        stats: engine.computePortfolioStats(ledger.entries),
      });
    }

    const lockKey = `aatas_det:lock:settle:${entry.week}`;
    const locked = await acquireLock(redisCmd, lockKey, 55);
    if (!locked) {
      return res.status(200).json({ ok: true, op: 'settle', skipped: true, reason: 'lock_busy', week: entry.week });
    }

    try {
      const fxSingle = await dataMod.fetchSingleFxDaily(entry.pair, { fetchImpl, redisCmd });
      const settledRes = engine.computeSettlement({
        entry,
        fx: { [entry.pair]: fxSingle.bars },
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
          stats: engine.computePortfolioStats(latestLedger.entries),
        });
      }

      latestLedger.entries[idx] = {
        ...latestLedger.entries[idx],
        status: 'SETTLED',
        settled: settledRes.settled,
      };
      await redisCmd('SET', dataMod.LEDGER_KEY, JSON.stringify(latestLedger));

      return res.status(200).json({
        ok: true,
        op: 'settle',
        skipped: false,
        entry: latestLedger.entries[idx],
        fx_source: fxSingle.source,
        stats: engine.computePortfolioStats(latestLedger.entries),
      });
    } finally {
      await releaseLock(redisCmd, lockKey);
    }
  }

  return res.status(400).json({ error: `op tidak dikenal: ${op} — gunakan status, seed_yields, signal, atau settle` });
}

module.exports = {
  handleAatasDet,
  summarizeYieldHealth,
};
