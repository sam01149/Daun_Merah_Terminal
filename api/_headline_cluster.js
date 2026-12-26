'use strict';

// api/_headline_cluster.js — Multi-source free macro RSS fetcher + B4_3LAYER_FIXED
// deterministic headline deduplication (0 AI tokens, 0 Vercel Hobby slots).
//
// Safety guardrails:
//   - Feature flag kill-switch: process.env.EXTRA_NEWS_FEEDS_DISABLED === '1'
//   - Promise.allSettled + strict 4.5s timeout per feed (fail-open to primary FJ)
//   - Hard cap 12 items/extra feed + SEO/spam filter + 36h freshness cutoff
//   - Cluster-level conflict validation (anti union-find chaining)
//   - Hard time gate (<=18h econ releases, <=24h general news) on ALL rules
//   - Mutually exclusive sub-indicators + explicit date/month + direction guards

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const DEFAULT_FEED_TIMEOUT_MS = 4500;
const MAX_ITEMS_PER_EXTRA_FEED = 12;
const CUTOFF_36H_MS = 36 * 60 * 60 * 1000;

// Verified live HTTP 200 free feeds (audit 2026-12-26, Daun_Merah riset.md).
const EXTRA_MACRO_FEEDS = [
  { key: 'INV_LIVE', url: 'https://investinglive.com/feed/' },
  { key: 'AF',       url: 'https://www.actionforex.com/feed/' },
  { key: 'INV_FX',   url: 'https://www.investing.com/rss/news_1.rss' },
  { key: 'INV_ECON', url: 'https://www.investing.com/rss/news_95.rss' },
  { key: 'INV_COMM', url: 'https://www.investing.com/rss/news_11.rss' },
  { key: 'SCMP',     url: 'https://www.scmp.com/rss/92/feed' },
  { key: 'MINING',   url: 'https://www.mining.com/feed/' },
  { key: 'OILPRICE', url: 'https://oilprice.com/rss/main' },
];

const SRC_PRIORITY = {
  FOMC: 100, FED_FOMC: 100, FED: 98, ECB: 98, BOE: 98, BOC: 98, RBA: 98, SNB: 98,
  BLS: 95, BEA: 95, ONS: 95, EIA: 92,
  ING: 85,
  AF: 76, INV_LIVE: 75,
  FJ: 72,
  SCMP: 66,
  INV_FX: 62, INV_ECON: 62, INV_COMM: 62,
  OILPRICE: 55, MINING: 55,
};

const STOP = new Set([
  'the','a','an','and','or','but','in','on','at','to','for','of','with','by','from','as','is','are','was','were','be',
  'been','being','has','have','had','it','its','that','this','these','those','will','would','could','should','may',
  'might','can','over','under','after','before','into','out','up','down','more','less','than','about','new','says',
  'said','say','report','reports','reported','amid','while','set','near','vs','pct','percent','points','bps',
  'week','day','days','month','months','year','years','today','tonight','tomorrow','yesterday','still','just','now',
  'actual','forecast','previous','expected','consensus','prior','est','estimate','yoy','mom','qoq','yr',
]);

const CCY_RULES = [
  ['USD', /\b(u\.s\.|us\b|united states|american|fed\b|fomc|powell|warsh|treasury|us\s+dollar|dxy|wall street|dollar\b)\b/i],
  ['EUR', /\b(eurozone|euro\s+area|ecb|lagarde|stournaras|eur\/usd|germany|german|france|french|italy|spain|eu\b)\b/i],
  ['GBP', /\b(uk\b|u\.k\.|britain|british|boe|bank of england|sterling|gbp)\b/i],
  ['JPY', /\b(japan|japanese|tokyo|boj|bank of japan|ueda|yen|jpy)\b/i],
  ['CAD', /\b(canada|canadian|boc|bank of canada|macklem|loonie|cad)\b/i],
  ['AUD', /\b(australia|australian|rba|bullock|aussie|aud)\b/i],
  ['NZD', /\b(new zealand|rbnz|kiwi|nzd)\b/i],
  ['CHF', /\b(swiss|switzerland|snb|chf)\b/i],
  ['CNY', /\b(china|chinese|pboc|yuan|cnh|cny|beijing)\b/i],
  ['OIL', /\b(crude oil|oil inventor|crude\s+stocks?|eia\b|wti|brent|opec|petroleum|oil price|oil steady|oil falls|oil rises)\b/i],
  ['GOLD', /\b(gold\b|xau|bullion)\b/i],
  ['COPPER', /\b(copper|los bronces|yangshan)\b/i],
  ['BTC', /\b(bitcoin|btc\b|ethereum|eth\b|crypto\b)\b/i],
  ['GEO_FIN_RU', /\b(finland|finnish|stubb|nato|russian|russia|ukraine|ukrainian|kyiv|putin|zelensky|kremlin)\b/i],
  ['GEO_ME', /\b(iran|iranian|israel|israeli|gaza|hamas|hezbollah|kuwait|iraq|houthi|saudi|ukmto|hormuz|al jubail)\b/i],
  ['TRUMP', /\b(trump|donald trump|spy sheikh|uae)\b/i],
];

const INDICATOR_RULES = [
  ['core_pce', /\bcore\s+pce\b|\bpce\s+ex\b/i],
  ['headline_pce', /\b(headline\s+pce|pce\s+price\s+index|pce\s+inflation|favored\s+inflation\s+gauge|closely\s+watched\s+by\s+fed)\b/i],
  ['core_cpi', /\bcore\s+cpi\b|\bcpi\s+ex\b/i],
  ['ex_food_energy_cpi', /\bcpi\s+excluding\s+fresh\s+food,?\s*energy\b|\bcore[- ]core\s+cpi\b/i],
  ['overall_cpi', /\b(overall\s+cpi|cpi\s+overall|headline\s+cpi|overall\s+consumer\s+prices|tokyo\s+area\s+december\s+overall\s+cpi)\b/i],
  ['services_ppi', /\bservices\s+ppi\b/i],
  ['ppi', /\bppi\b|\bproducer\s+price/i],
  ['nfp', /\bnonfarm\s+payrolls\b|\bnfp\b/i],
  ['unemployment', /\bunemployment\s+rate\b|\bjobless\s+rate\b/i],
  ['jobs_ratio', /\bjobs\/applicants\b|\bjob[- ]to[- ]applicant/i],
  ['initial_claims', /\binitial\s+jobless\s+claims\b|\bweekly\s+jobless\s+claims\b/i],
  ['retail_sales', /\bretail\s+sales\b/i],
  ['new_home_sales', /\bnew\s+home\s+sales\b/i],
  ['existing_home_sales', /\bexisting\s+home\s+sales\b/i],
  ['durable_goods', /\bdurable\s+goods\b/i],
  ['gdp', /\bgdp\b/i],
  ['crude_inventories', /\b(crude|oil)\s+(oil\s+)?(inventories|stockpiles|stocks)\b/i],
  ['fomc_statement', /\b(fomc\s+statement|fed\s+statement|federal\s+reserve\s+issues\s+fomc)\b/i],
  ['dot_plot', /\b(dot\s+plot|median\s+202\d\s+projection|summary\s+of\s+economic\s+projections|terminal\s+rate\s+projection)\b/i],
  ['rate_decision', /\b(rate\s+decision|policy\s+rate|raises\s+rates|hikes\s+rates|cuts\s+rates|holds\s+rates|hikes\s+\d+\s*bps|cuts\s+\d+\s*bps)\b/i],
  ['tariff_truce', /\b(tariff|trade)\s+(truce|extension|pause|deal)\b/i],
  ['tips_auction', /\b\d+[- ]year\s+tips\b|\btips\s+auction\b/i],
  ['diesel', /\bdiesel\b/i],
  ['gasoline', /\bgasoline\b/i],
  ['nat_gas', /\bnat(?:ural)?\s*gas\b|\blng\b/i],
];

const UP_RX = /\b(rises?|rising|rose|gains?|climbs?|jumps?|surges?|rallies?|rebounds?|higher|builds?|hike|hikes|hawkish|beats?|up\s+\d)\b|\binventories\s+up\b|\bup\b(?=\s+\d)/i;
const DN_RX = /\b(falls?|falling|fell|drops?|slides?|slips?|sinks?|tumbles?|plunges?|lower|draws?|cut|cuts|dovish|misses?|down\s+\d)\b|\binventories\s+down\b|\bdown\b(?=\s+\d)/i;
const SEO_NOISE_RX = /\b(price history|stock forecast|price prediction|where to buy|sponsored)\b/i;

// Strict FX/macro relevance filter for live multi-source NEWS tab (keeps SCMP,
// MINING, OILPRICE, and general feeds focused strictly on forex-moving themes).
const NON_FX_NOISE_RX = /\b(sports?|football|soccer|basketball|movie|film|celebrity|k-?pop|fashion|recipe|travel guide|smart glasses|diamond boom|interview tip|pay package|box office|netflix|concert|album|wedding|divorce|olympics|world cup|wisdom of the crowd|top \d+ (?:ways|picks|stocks|reasons)|what (?:it|this) means for)\b/i;
const CLICKBAIT_QUESTION_RX = /\?/;
const FX_RELEVANT_RX = /\b(forex|fx\b|currency|currencies|eur\/?usd|gbp\/?usd|usd\/?jpy|aud\/?usd|nzd\/?usd|usd\/?cad|usd\/?chf|usd\/?cnh|usd\/?cny|dollar|dxy|greenback|euro\b|eurozone|sterling|pound|yen\b|loonie|aussie|kiwi|franc|yuan|renminbi|fed\b|fomc|powell|warsh|ecb|lagarde|stournaras|boe|bailey|boj|ueda|rba|bullock|rbnz|boc|macklem|snb|pboc|central bank|interest rate|policy rate|rate hike|rate cut|rate decision|basis points|\bbps\b|dot plot|monetary policy|inflation|cpi\b|pce\b|ppi\b|core pce|core cpi|nfp\b|nonfarm|payrolls|unemployment|jobless|gdp\b|retail sales|pmi\b|wage|treasury|yield|bond|tips\b|auction|gilt|bund|jgb|tariff|trade truce|trade war|trade deal|sanction|crude|oil\b|wti\b|brent|opec|eia\b|gold\b|xau\b|silver\b|copper|los bronces|yangshan|vix\b|risk[- ]on|risk[- ]off|recession|stagflation|deflation|stimulus|hormuz|iran|israel|ukraine|russia|taiwan|kuwait|iraq|houthi|ukmto|china economy|s&p 500|nasdaq|wall street|bitcoin|btc\b)\b/i;

function isForexRelevant(title) {
  const s = String(title || '').trim();
  if (!s) return false;
  if (CLICKBAIT_QUESTION_RX.test(s) || SEO_NOISE_RX.test(s) || NON_FX_NOISE_RX.test(s)) return false;
  return FX_RELEVANT_RX.test(s);
}

const FUEL_CONFLICT = new Set(['diesel', 'gasoline', 'nat_gas']);
const LABOR_CONFLICT = new Set(['unemployment', 'jobs_ratio', 'nfp', 'initial_claims']);
const FED_CONFLICT = new Set(['dot_plot', 'rate_decision']);

function stripSourceNoise(title) {
  return String(title || '')
    .replace(/^(financialjuice|fx|breaking|update|just in|exclusive|watch|live)\s*:\s*/i, '')
    .replace(/\s+-\s+[A-Za-z0-9.&' ]{2,40}$/, '')
    .trim();
}

function exactNorm(title) {
  return stripSourceNoise(title).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function rawTokens(title) {
  return new Set(exactNorm(title).split(' ').filter(t => t.length >= 2 && !STOP.has(t)));
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function extractDates(title) {
  const out = new Set();
  const s = stripSourceNoise(title);
  for (const m of s.matchAll(/\b(\d{1,2}\/\d{1,2}\/\d{2,4})\b/g)) out.add(m[1]);
  for (const m of s.matchAll(/\b(20\d{2}-\d{2}-\d{2})\b/g)) out.add(m[1]);
  for (const m of s.matchAll(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi)) {
    out.add(m[1] + '_' + m[2].slice(0, 3).toLowerCase());
  }
  return out;
}

function extractMonths(title) {
  const out = new Set();
  const s = stripSourceNoise(title).replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}\b/gi, '');
  for (const m of s.matchAll(/\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/gi)) {
    out.add(m[1].slice(0, 3).toLowerCase());
  }
  return out;
}

function extractPrimaryNumbers(title) {
  const cleaned = stripSourceNoise(title).replace(/\((?:forecast|previous|prior|est)[^)]*\)/gi, '');
  return new Set(cleaned.match(/\d+(?:\.\d+)?%?/g) || []);
}

function getEntities(title) {
  const out = new Set();
  for (const [k, rx] of CCY_RULES) if (rx.test(title)) out.add(k);
  return out;
}

function getIndicator(title) {
  for (const [k, rx] of INDICATOR_RULES) if (rx.test(title)) return k;
  return null;
}

function getDir(title) {
  const u = UP_RX.test(title);
  const d = DN_RX.test(title);
  if (u && !d) return 'UP';
  if (d && !u) return 'DN';
  return 'N';
}

function indicatorConflict(a, b) {
  if (!a || !b || a === b) return false;
  if (/cpi/.test(a) && /cpi/.test(b)) return true;
  if ((a === 'core_pce' && b === 'headline_pce') || (a === 'headline_pce' && b === 'core_pce')) return false;
  if (FUEL_CONFLICT.has(a) && FUEL_CONFLICT.has(b)) return true;
  if (LABOR_CONFLICT.has(a) && LABOR_CONFLICT.has(b)) return true;
  if (FED_CONFLICT.has(a) && FED_CONFLICT.has(b)) return true;
  return false;
}

function dateConflict(datesA, datesB) {
  if (!datesA.size || !datesB.size) return false;
  for (const d of datesA) if (datesB.has(d)) return false;
  return true;
}

function dirConflict(dirA, dirB) {
  return (dirA === 'UP' && dirB === 'DN') || (dirA === 'DN' && dirB === 'UP');
}

function overlap(a, b) {
  let c = 0;
  for (const x of a) if (b.has(x)) c++;
  return c;
}

function itemTimestamp(it) {
  if (Number.isFinite(it.ts)) return it.ts;
  const parsed = Date.parse(it.pubDate || '');
  return Number.isFinite(parsed) ? parsed : NaN;
}

function dtHours(a, b) {
  if (!Number.isFinite(a.ts) || !Number.isFinite(b.ts)) return 999;
  return Math.abs(a.ts - b.ts) / 3600000;
}

function featurize(it) {
  const source = it.source || 'FJ';
  const stripped = stripSourceNoise(it.title);
  return {
    orig: it,
    source,
    title: String(it.title || '').trim(),
    stripped,
    ts: itemTimestamp(it),
    en: exactNorm(it.title),
    rt: rawTokens(it.title),
    ents: getEntities(stripped),
    ind: getIndicator(stripped),
    nums: extractPrimaryNumbers(stripped),
    dates: extractDates(stripped),
    months: extractMonths(stripped),
    dir: getDir(stripped),
    prio: SRC_PRIORITY[source] || 40,
  };
}

function canPairMerge(a, b) {
  const dt = dtHours(a, b);
  if (dt > 24) return false;
  if (dateConflict(a.dates, b.dates)) return false;
  if (indicatorConflict(a.ind, b.ind)) return false;

  if (a.ind === 'crude_inventories' && b.ind === 'crude_inventories' && dirConflict(a.dir, b.dir)) {
    return false;
  }

  if (a.en && a.en === b.en) return true;
  const jr = jaccard(a.rt, b.rt);
  if (jr >= 0.70 && !dirConflict(a.dir, b.dir)) return true;

  if (a.ind && b.ind && dt <= 18) {
    const sameInd = a.ind === b.ind ||
      ((a.ind === 'core_pce' && b.ind === 'headline_pce') || (a.ind === 'headline_pce' && b.ind === 'core_pce'));
    if (sameInd && overlap(a.ents, b.ents) >= 1) {
      if (a.months.size && b.months.size && overlap(a.months, b.months) === 0 && a.ind !== 'tariff_truce') return false;
      if (a.ind === 'crude_inventories' || a.ind === 'tariff_truce') return !dirConflict(a.dir, b.dir);
      if (overlap(a.nums, b.nums) >= 1) return true;
    }
  }

  if (!dirConflict(a.dir, b.dir) && overlap(a.ents, b.ents) >= 1 && jr >= 0.50) return true;
  return false;
}

function canJoinCluster(x, cl) {
  for (const m of cl) {
    if (dtHours(x, m) > 24) return false;
    if (dateConflict(x.dates, m.dates)) return false;
    if (indicatorConflict(x.ind, m.ind)) return false;
    if ((x.ind === 'crude_inventories' || m.ind === 'crude_inventories') && dirConflict(x.dir, m.dir)) return false;
  }
  return cl.some(m => canPairMerge(x, m));
}

function clusterHeadlines(items) {
  const feats = items
    .filter(it => it && it.title && !SEO_NOISE_RX.test(it.title))
    .map(featurize)
    .sort((a, b) => (b.prio - a.prio) || ((Number.isFinite(b.ts) ? b.ts : 0) - (Number.isFinite(a.ts) ? a.ts : 0)));

  const clusters = [];
  for (const x of feats) {
    let placed = false;
    for (const cl of clusters) {
      if (canJoinCluster(x, cl)) {
        cl.push(x);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push([x]);
  }
  return clusters;
}

function decodeXml(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c >= 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ''; })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { const c = parseInt(h, 16); return c >= 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ''; })
    .replace(/\s+/g, ' ').trim();
}

function getTag(block, tags) {
  for (const tag of tags) {
    const rx = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const m = block.match(rx);
    if (m) return decodeXml(m[1]);
  }
  return '';
}

function parseGenericFeedXml(xml, sourceKey, opts = {}) {
  const maxItems = opts.maxItems || MAX_ITEMS_PER_EXTRA_FEED;
  const cutoffMs = Number.isFinite(opts.cutoffMs) ? opts.cutoffMs : (Date.now() - CUTOFF_36H_MS);
  const items = [];
  const blocks = [
    ...String(xml || '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi),
    ...String(xml || '').matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi),
  ];
  for (const m of blocks) {
    const b = m[1];
    const title = getTag(b, ['title']);
    if (!title || SEO_NOISE_RX.test(title)) continue;
    const pubRaw = getTag(b, ['pubDate', 'dc:date', 'published', 'updated']);
    const ts = Date.parse(pubRaw);
    if (!Number.isFinite(ts) || ts < cutoffMs) continue;
    const linkMatch = b.match(/<link[^>]+href=["']([^"']+)["']/i);
    const link = getTag(b, ['link', 'guid']) || (linkMatch ? linkMatch[1] : '');
    const description = getTag(b, ['description', 'summary', 'content']).slice(0, 240);
    items.push({
      guid: `${sourceKey}:${link || title}`,
      title,
      link,
      description,
      pubDate: new Date(ts).toUTCString(),
      source: sourceKey,
    });
    if (items.length >= maxItems) break;
  }
  return items;
}

async function fetchExtraFeeds(opts = {}) {
  if (process.env.EXTRA_NEWS_FEEDS_DISABLED === '1') {
    return { items: [], stats: { disabled: true, ok: 0, failed: 0, total: 0 } };
  }
  const feeds = opts.feeds || EXTRA_MACRO_FEEDS;
  const timeoutMs = opts.timeoutMs || DEFAULT_FEED_TIMEOUT_MS;
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const cutoffMs = Number.isFinite(opts.cutoffMs) ? opts.cutoffMs : (Date.now() - CUTOFF_36H_MS);

  const settled = await Promise.allSettled(feeds.map(async f => {
    const r = await fetchFn(f.url, {
      headers: {
        'User-Agent': UA,
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
        'Cache-Control': 'no-cache',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const text = await r.text();
    if (!/<(rss|feed|channel|item|entry)\b/i.test(text)) throw new Error('NOT_XML');
    return parseGenericFeedXml(text, f.key, { cutoffMs, maxItems: opts.maxItemsPerFeed || MAX_ITEMS_PER_EXTRA_FEED });
  }));

  const items = [];
  let ok = 0;
  let failed = 0;
  const feedStatus = {};
  settled.forEach((res, idx) => {
    const key = feeds[idx].key;
    if (res.status === 'fulfilled') {
      ok++;
      feedStatus[key] = res.value.length;
      items.push(...res.value);
    } else {
      failed++;
      feedStatus[key] = 'ERR:' + String(res.reason?.message || 'fail').slice(0, 24);
    }
  });

  return { items, stats: { ok, failed, total: items.length, feedStatus } };
}

function mergeAndClusterHeadlines(primaryItems, extraItems = []) {
  const taggedPrimary = (primaryItems || []).map(it => ({ ...it, source: it.source || 'FJ' }));
  const all = [...taggedPrimary, ...(extraItems || [])];
  const clusters = clusterHeadlines(all);

  let crossSourceCount = 0;
  const collapsed = clusters.map(cl => {
    // Representative: prefer FJ/primary news accuracy for numbers, or highest priority source with richest title
    const sorted = [...cl].sort((a, b) => (b.prio - a.prio) || (b.stripped.length - a.stripped.length));
    const rep = sorted[0];
    const sources = [...new Set(cl.map(x => x.source))];
    if (sources.length >= 2) crossSourceCount++;
    const baseTitle = rep.source === 'FJ' ? rep.title : rep.stripped;
    const displayTitle = sources.length >= 2
      ? `[${sources.length} sumber: ${sources.slice(0, 4).join(', ')}] ${baseTitle}`
      : (rep.source !== 'FJ' ? `[${rep.source}] ${baseTitle}` : baseTitle);

    return {
      ...rep.orig,
      title: displayTitle,
      source: rep.source,
      cluster_meta: {
        sources_count: sources.length,
        sources,
        raw_count: cl.length,
      },
    };
  });

  return {
    items: collapsed,
    stats: {
      raw_total: all.length,
      raw_primary: taggedPrimary.length,
      raw_extra: (extraItems || []).length,
      clusters: collapsed.length,
      cross_source: crossSourceCount,
      removed: all.length - collapsed.length,
    },
  };
}

module.exports = {
  EXTRA_MACRO_FEEDS,
  stripSourceNoise,
  isForexRelevant,
  canPairMerge,
  clusterHeadlines,
  parseGenericFeedXml,
  fetchExtraFeeds,
  mergeAndClusterHeadlines,
  _internals: { featurize, indicatorConflict, dateConflict, dirConflict },
};
