const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.CRON_SECRET = 'test-secret';
process.env.AATAS_PAUSED = '1';
process.env.REDIS_ACTIVE_ACCOUNT = '2';
process.env.UPSTASH_REDIS_REST_URL = 'https://history.test';
process.env.UPSTASH_REDIS_REST_TOKEN = 'history-token';
process.env.UPSTASH_REDIS_REST_URL_2 = 'https://active.test';
process.env.UPSTASH_REDIS_REST_TOKEN_2 = 'active-token';
const handler = require('../../api/admin');

function response() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('pause AATAS menghentikan jalur otomatis sebelum akses Redis', async () => {
  const oldFetch = global.fetch;
  global.fetch = () => { throw new Error('pause must not reach Redis'); };
  try {
    for (const query of [
      {action:'setup_stats', scope:'auto', source:'cron5'},
      {action:'setup_stats', scope:'auto', source:'academy_finalize'},
      {action:'setup_stats', scope:'auto'},
      {action:'ohlcv_analyze', auto:'1'},
      {action:'position_review'}, {action:'friday_tighten'}, {action:'setup_log_archive'},
    ]) {
      const req = {query, headers:{'x-cron-secret':'test-secret'}, method:'GET'};
      const res = response();
      await handler(req,res);
      assert.equal(res.code,503);
      assert.equal(res.body.paused,true);
    }
  } finally { global.fetch = oldFetch; }
});

test('dashboard AATAS meminta kunci admin dan hanya menerima GET, termasuk saat dijeda', async () => {
  const query = { action: 'setup_stats', scope: 'auto', source: 'dashboard' };
  const oldFetch = global.fetch;
  global.fetch = () => { assert.fail('request ini tidak boleh mencapai Redis'); };
  try {
    const missing = response();
    await handler({ query, headers: { 'x-vercel-cron': '1' }, method: 'GET' }, missing);
    assert.equal(missing.code, 401);
    const post = response();
    await handler({ query, headers: { 'x-admin-secret': 'test-secret' }, method: 'POST' }, post);
    assert.equal(post.code, 405);
    assert.equal(post.headers.Allow, 'GET');
    const override = response();
    const body = JSON.stringify({ id: 'setup-1', scope: 'auto' });
    await handler({
      query: { action: 'setup_override' },
      headers: { 'x-admin-secret': 'test-secret' },
      method: 'POST',
      on(event, cb) { event === 'data' ? cb(body) : cb(); },
    }, override);
    assert.equal(override.code, 503);
  } finally { global.fetch = oldFetch; }
});

test('dashboard AATAS membaca log lebih baru saat dijeda dan tidak menjalankan evaluasi', async () => {
  const query = { action: 'setup_stats', scope: 'auto', source: 'dashboard' };
  const request = { query, headers: { 'x-admin-secret': 'test-secret' }, method: 'GET' };
  const activeSetup = { id: 'active', symbol: 'EURUSD=X', status: 'sl', policy_v: 67, ts: Date.UTC(2026, 10, 10) };
  const historySetup = { ...activeSetup, id: 'history', status: 'pending', ts: Date.UTC(2026, 10, 16) };
  const calls = [];
  const oldFetch = global.fetch;
  let historyAvailable = true;
  global.fetch = async (url, options) => {
    const [command, key] = JSON.parse(options.body);
    calls.push({ url, command, key });
    if (url === 'https://history.test' && !historyAvailable) return Response.json({ error: 'offline' });
    if (command === 'GET' && key === 'setup_log_auto:v1') {
      const entries = url === 'https://history.test' ? [historySetup, activeSetup] : [activeSetup];
      return Response.json({ result: JSON.stringify(entries) });
    }
    return Response.json({ result: [] });
  };
  try {
    const archived = response();
    await handler(request, archived);
    assert.equal(archived.code, 200);
    assert.equal(archived.headers['Cache-Control'], 'private, no-store');
    assert.equal(archived.body.paused, true);
    assert.deepEqual(archived.body.recent.map(row => [row.id, row.status]), [['history', 'pending'], ['active', 'sl']]);
    assert.equal(archived.body.history_latest_at, historySetup.ts);
    assert.deepEqual(calls.slice(2), [
      { url: 'https://history.test', command: 'LRANGE', key: 'consistency_log:v1' },
      { url: 'https://history.test', command: 'LRANGE', key: 'calendar_actual_latency_log:v1' },
    ]);
    assert.ok(calls.every(({ command }) => ['GET', 'LRANGE'].includes(command)));

    historyAvailable = false;
    const fallback = response();
    await handler(request, fallback);
    assert.equal(fallback.code, 200);
    assert.deepEqual(fallback.body.recent.map(row => row.id), ['active']);
  } finally { global.fetch = oldFetch; }
});
