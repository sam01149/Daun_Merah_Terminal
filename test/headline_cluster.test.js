'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  canPairMerge,
  isForexRelevant,
  mergeAndClusterHeadlines,
  parseGenericFeedXml,
  fetchExtraFeeds,
  _internals: { featurize },
} = require('../api/_headline_cluster');

const T0 = Date.parse('2026-12-24T14:00:00Z');
const H = 3600000;

test('headline_cluster: 20/20 adversarial must-merge and must-not-merge regression', () => {
  const cases = [
    // MUST MERGE (9)
    [true,  'Core PCE INV_LIVE vs AF',
      { source: 'INV_LIVE', title: 'US November core PCE price index 3.4% y/y vs 3.4% expected', ts: T0 },
      { source: 'AF', title: 'US Core PCE Inflation Rises to 3.4% as Consumer Spending Regains Momentum', ts: T0 + 2 * H }],
    [true,  'Tokyo Core CPI FJ vs AF (low Jaccard)',
      { source: 'FJ', title: 'FinancialJuice: Tokyo Core CPI YoY Actual 3.1% (Forecast 3.2%, Previous 2.9%)', ts: T0 },
      { source: 'AF', title: 'Tokyo Core CPI Hits 18-Month High of 3.1% as Underlying Inflation Firms Too', ts: T0 + 3 * H }],
    [true,  'US 5Y TIPS Auction 2.712%',
      { source: 'INV_LIVE', title: 'US Treasury sells $24 billion of 5-year TIPS at a high yield of 2.712%', ts: T0 },
      { source: 'SCMP', title: 'US Treasury’s $24 billion 5-year TIPS auction grades average, with 2.712% high yield - Bloomberg', ts: T0 + H }],
    [true,  'US-China trade truce extended',
      { source: 'INV_LIVE', title: 'U.S., China extend trade truce by six months as Trump weighs AI chip export bill', ts: T0 },
      { source: 'SCMP', title: 'US and China agree to extend trade truce until July 10', ts: T0 + 4 * H }],
    [true,  'Finland Russian cruise missile',
      { source: 'AF', title: 'Finland says object it shot down earlier this week was likely a Russian cruise missile', ts: T0 },
      { source: 'INV_FX', title: 'Finland says downed object was probably a Russian cruise missile', ts: T0 + 2 * H }],
    [true,  'UAE Trump crypto stake',
      { source: 'AF', title: 'UAE ‘Spy Sheikh’ gives up 49% stake in Trump family’s proposed crypto bank, source says', ts: T0 },
      { source: 'INV_FX', title: "Why is UAE's ‘Spy Sheikh’ giving up 49% stake in Trump's proposed crypto bank?", ts: T0 + 5 * H }],
    [true,  'Japan Services PPI 3.7%',
      { source: 'INV_LIVE', title: 'Japan services PPI misses at 3.7%, but blame shipping', ts: T0 },
      { source: 'AF', title: 'Japan Services PPI Slows to 3.7% as Freight Inflation Eases', ts: T0 + 2 * H }],
    [true,  'Canada October GDP +0.2%',
      { source: 'INV_LIVE', title: 'Canada October GDP +0.2% vs +0.2% expected', ts: T0 },
      { source: 'AF', title: 'Canada GDP Rebounds 0.2% in October but Contracts Again in November Estimate', ts: T0 + H }],
    [true,  'Exact mirror cross-feed',
      { source: 'INV_ECON', title: "China's economy shows continued weakness in November as key indicators disappoint", ts: T0 },
      { source: 'SCMP', title: "China's economy shows continued weakness in November as key indicators disappoint", ts: T0 + H }],

    // MUST NOT MERGE (11)
    [false, 'FOMC Jul vs Dec same exact title',
      { source: 'FED', title: 'Federal Reserve issues FOMC statement', ts: Date.parse('2026-07-29T18:00:00Z') },
      { source: 'FED', title: 'Federal Reserve issues FOMC statement', ts: Date.parse('2026-12-09T19:00:00Z') }],
    [false, 'Tokyo Overall CPI vs Core CPI',
      { source: 'FJ', title: 'FinancialJuice: Tokyo CPI Overall Actual 3.1% (Forecast 3.1%, Previous 2.8%)', ts: T0 },
      { source: 'FJ', title: 'FinancialJuice: Tokyo Core CPI YoY Actual 3.1% (Forecast 3.2%, Previous 2.9%)', ts: T0 + 60000 }],
    [false, 'Tokyo ex-food-energy vs Core CPI',
      { source: 'FJ', title: 'FinancialJuice: Tokyo area December CPI excluding fresh food, energy prices rises 2.6% yr/yr: govt', ts: T0 },
      { source: 'FJ', title: 'FinancialJuice: Tokyo area December core CPI rises 3.1% yr/yr, govt: Poll forecast 3.2%', ts: T0 + 60000 }],
    [false, 'Japan Unemployment vs Jobs/Applicants Ratio',
      { source: 'FJ', title: 'FinancialJuice: Japanese Unemployment Rate Actual 2.5% (Forecast 2.4%)', ts: T0 },
      { source: 'FJ', title: 'FinancialJuice: Japanese Jobs/Applicants Ratio Actual 1.2 (Forecast 1.2)', ts: T0 + 60000 }],
    [false, 'NYMEX Diesel vs Gasoline',
      { source: 'FJ', title: 'FinancialJuice: NYMEX diesel January futures settle at $3.1600 a gallon', ts: T0 },
      { source: 'FJ', title: 'FinancialJuice: NYMEX gasoline January futures settle at $2.4180 a gallon', ts: T0 + 60000 }],
    [false, 'Eco Data 12/25/26 vs 12/24/26',
      { source: 'AF', title: 'Eco Data 12/25/26', ts: T0 },
      { source: 'AF', title: 'Eco Data 12/24/26', ts: T0 + 18 * H }],
    [false, 'EIA Crude stocks RISE vs FALL',
      { source: 'OILPRICE', title: 'EIA: US crude oil inventories up 800,000 bbl', ts: T0 },
      { source: 'INV_COMM', title: 'US Crude Stocks Fall as Refiners Step Up Processing, EIA Says', ts: T0 + 2 * H }],
    [false, 'Fed rate hike vs 2027 dot plot',
      { source: 'FJ', title: 'FinancialJuice: Fed raises rates 25 bps to 4.00%-4.25%', ts: T0 },
      { source: 'FJ', title: 'FinancialJuice: Fed 2027 median dot plot rises to 4.6%', ts: T0 + 60000 }],
    [false, 'NFP -6K vs Unemployment Rate 4.0%',
      { source: 'FJ', title: 'FinancialJuice: US Nonfarm Payrolls Actual -6K (Forecast 90K)', ts: T0 },
      { source: 'FJ', title: 'FinancialJuice: US Unemployment Rate Actual 4.0% (Forecast 4.1%)', ts: T0 + 60000 }],
    [false, 'BoC hike vs Fed hike same day',
      { source: 'FJ', title: 'FinancialJuice: Bank of Canada raises rates 25 bps to 2.75%', ts: T0 },
      { source: 'FJ', title: 'FinancialJuice: Federal Reserve raises rates 25 bps to 4.25%', ts: T0 + 4 * H }],
    [false, 'US Oct GDP vs Nov GDP',
      { source: 'INV_LIVE', title: 'US October GDP +2.5% vs +2.5% expected', ts: T0 },
      { source: 'INV_LIVE', title: 'US November GDP +2.5% vs +2.5% expected', ts: T0 + 2 * H }],
  ];

  for (const [expected, label, a, b] of cases) {
    assert.equal(canPairMerge(featurize(a), featurize(b)), expected, label);
  }
});

test('headline_cluster: mergeAndClusterHeadlines tags cross-source clusters cleanly and prevents chaining', () => {
  const primary = [
    { guid: 'fj1', title: 'FinancialJuice: Tokyo Core CPI YoY Actual 3.1% (Forecast 3.2%, Previous 2.9%)', pubDate: new Date(T0).toUTCString() },
    { guid: 'fj2', title: 'FinancialJuice: Tokyo CPI Overall Actual 3.1% (Forecast 3.1%, Previous 2.8%)', pubDate: new Date(T0 + 60000).toUTCString() },
  ];
  const extra = [
    { guid: 'af1', source: 'AF', title: 'Tokyo Core CPI Hits 18-Month High of 3.1% as Underlying Inflation Firms Too', pubDate: new Date(T0 + 2 * H).toUTCString() },
    { guid: 'spam', source: 'INV_COMM', title: 'Gold Price History and Stock Forecast 2030', pubDate: new Date(T0 + H).toUTCString() },
  ];
  const res = mergeAndClusterHeadlines(primary, extra);
  assert.equal(res.stats.clusters, 2, 'Core CPI and Overall CPI must stay separate while SEO spam is dropped');
  assert.equal(res.stats.cross_source, 1);
  const core = res.items.find(x => x.cluster_meta.sources_count === 2);
  assert.ok(core);
  assert.match(core.title, /^\[2 sumber: /);
  assert.deepEqual(core.cluster_meta.sources.sort(), ['AF', 'FJ']);
});

test('headline_cluster: fetchExtraFeeds fails open and respects kill switch', async () => {
  const prev = process.env.EXTRA_NEWS_FEEDS_DISABLED;
  try {
    process.env.EXTRA_NEWS_FEEDS_DISABLED = '1';
    const disabled = await fetchExtraFeeds();
    assert.equal(disabled.stats.disabled, true);
    assert.equal(disabled.items.length, 0);

    delete process.env.EXTRA_NEWS_FEEDS_DISABLED;
    const mockFetch = async (url) => {
      if (url.includes('fail')) throw new Error('timeout');
      return {
        ok: true,
        text: async () => `<rss><channel><item><title>US Core PCE 3.4%</title><pubDate>${new Date().toUTCString()}</pubDate><link>https://example.com/1</link></item></channel></rss>`,
      };
    };
    const res = await fetchExtraFeeds({
      feeds: [
        { key: 'FAIL', url: 'https://fail.example.com/rss' },
        { key: 'GOOD', url: 'https://good.example.com/rss' },
      ],
      fetchFn: mockFetch,
    });
    assert.equal(res.stats.ok, 1);
    assert.equal(res.stats.failed, 1);
    assert.equal(res.items.length, 1);
  } finally {
    if (prev === undefined) delete process.env.EXTRA_NEWS_FEEDS_DISABLED;
    else process.env.EXTRA_NEWS_FEEDS_DISABLED = prev;
  }
});

test('headline_cluster: parseGenericFeedXml skips stale items and SEO noise', () => {
  const now = Date.parse('2026-12-26T05:00:00Z');
  const xml = `<rss><channel>
    <item><title>Fresh Macro Headline</title><pubDate>2026-12-25T20:00:00Z</pubDate><link>https://a/1</link></item>
    <item><title>Old Macro Headline</title><pubDate>2026-12-20T00:00:00Z</pubDate><link>https://a/2</link></item>
    <item><title>Gold Price History Chart</title><pubDate>2026-12-25T20:00:00Z</pubDate><link>https://a/3</link></item>
  </channel></rss>`;
  const items = parseGenericFeedXml(xml, 'TEST', { cutoffMs: now - 36 * H });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Fresh Macro Headline');
});

test('headline_cluster: isForexRelevant keeps FX/macro drivers and blocks off-topic noise', () => {
  assert.equal(isForexRelevant('Tokyo Core CPI Hits 18-Month High of 3.1%'), true);
  assert.equal(isForexRelevant('US-China trade truce extended to July 10'), true);
  assert.equal(isForexRelevant('Anglo American extends Los Bronces copper mine halt'), true);
  assert.equal(isForexRelevant('EIA: US crude oil inventories up 828,000 bbl'), true);
  assert.equal(isForexRelevant('Tech CEO interview tip: explain how you caught AI mistakes'), false);
  assert.equal(isForexRelevant('Meta ordered to halt sales of smart glasses in the Netherlands'), false);
  assert.equal(isForexRelevant('Gold Price History and Stock Forecast 2030'), false);
  assert.equal(isForexRelevant('Can Nigeria Become an Oil Powerhouse and a Clean Energy Leader?'), false);
  assert.equal(isForexRelevant('Where will the S&P 500 end 2027? We put the wisdom of the crowd to the test'), false);
});
