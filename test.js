// Run: node test.js   (checks the parsers and matching logic; no network)
const assert = require('assert');
const s = require('./sources.js');

// Keyword matching: whole words, hashtag-aware
assert(s.mentions('#GTA6Trailer drops', 'gta 6'));
assert(s.mentions('GTA 6 release date', 'gta 6'));
assert(s.mentions('Trade war heats up', 'war'));
assert(!s.mentions('Oscar award show', 'war'));
assert(!s.mentions('Warner Bros deal', 'war'));

// Cross-platform topic matching
assert(s.sameTopic('#IPL2026', 'ipl 2026'));
assert(s.sameTopic('iPhone 17', 'iphone 17 pro max'));
assert(!s.sameTopic('war', 'warriors'));

// trends24: rank, previous-hour rank, hours trending
const card = names => '<ol class=trend-card__list>' + names.map(([n, c]) =>
  `<li><span class=trend-name><a href="#" class=trend-link>${n}</a><span class=tweet-count data-count=${c}>x</span></span></li>`).join('') + '</ol>';
const x = s.parseTrends24(card([['#GTA6', 52000], ['Tom &amp; Jerry', '""']]) + card([['Other', 1], ['#GTA6', 9]]) + card([['#GTA6', 1]]));
assert.deepStrictEqual(x[0], { name: '#GTA6', count: 52000, rank: 1, prevRank: 2, hours: 3 });
assert.deepStrictEqual(x[1], { name: 'Tom & Jerry', count: 0, rank: 2, prevRank: 0, hours: 1 });
assert.throws(() => s.parseTrends24('<html>new layout</html>'), /layout changed/);

// Google Trends + News RSS
const g = s.parseGoogleTrends(`<item><title>gta 6</title><ht:approx_traffic>50K+</ht:approx_traffic><pubDate>Thu, 3 Dec 2026 02:50:00 -0800</pubDate>
  <ht:news_item><ht:news_item_title>GTA 6 trailer 3</ht:news_item_title><ht:news_item_url>https://a.com</ht:news_item_url><ht:news_item_source>IGN</ht:news_item_source></ht:news_item></item>`);
assert.deepStrictEqual(g[0].news[0], { title: 'GTA 6 trailer 3', url: 'https://a.com', source: 'IGN' });
const n = s.parseNews('<item><title>War talks resume - BBC News</title><link>https://b.com</link><pubDate>Wed, 02 Dec 2026 16:47:00 GMT</pubDate><source url="x">BBC News</source></item>');
assert.strictEqual(n[0].title, 'War talks resume');

// Combining: X + Google merge into one multi-platform topic with niche tag
const topics = s.buildTopics({ x, google: g, reddit: [{ title: 'GTA 6 leak megathread', score: 9000 }] }, ['gta 6', 'war']);
assert.strictEqual(topics[0].name, '#GTA6');
assert.strictEqual(topics[0].platforms, 3);
assert.deepStrictEqual(topics[0].niche, ['gta 6']);

// Top-news headlines count as a platform
const t2 = s.buildTopics({ x: [{ name: 'Rajya Sabha', count: 1, rank: 1, prevRank: 1, hours: 2 }], google: [], reddit: [],
  top: [{ title: 'Rajya Sabha passes new bill', url: 'https://c.com', source: 'NDTV' }] }, []);
assert.strictEqual(t2[0].platforms, 2);
assert.strictEqual(t2[0].news[0].source, 'NDTV');

// Wikipedia most-read + Hacker News, attached to matching topics as extra platforms
const w = s.parseWiki({ mostread: { articles: [{ normalizedtitle: 'GTA 6', views: 300, description: 'Video game',
  content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/GTA_6' } }, view_history: [{ views: 100 }, { views: 300 }] }] } });
assert.deepStrictEqual(w[0], { name: 'GTA 6', views: 300, about: 'Video game', url: 'https://en.wikipedia.org/wiki/GTA_6', growth: 3 });
assert.deepStrictEqual(s.parseWiki({}), []);
const hn = s.parseHN({ hits: [{ title: 'Ask HN: GTA 6 engine?', url: null, points: 50, num_comments: 9, objectID: '7' }] });
assert.strictEqual(hn[0].url, 'https://news.ycombinator.com/item?id=7');
const t3 = s.buildTopics({ x, google: g, reddit: [], wiki: w, hn }, []);
assert.strictEqual(t3[0].platforms, 4); // x, google, wiki, hn
assert.strictEqual(t3[0].hn.length, 1);

// New keyword articles: first fetch seeds silently, later fetches report only unseen URLs, errors keep state
const art = url => ({ title: url, url });
let r = s.newArticles({ niche: { war: [art('a')] }, errors: [] }, ['war']);
assert.deepStrictEqual([r.fresh, r.seen], [[], { war: ['a'] }]);
r = s.newArticles({ niche: { war: [art('b'), art('a')] }, errors: [] }, ['war'], r.seen);
assert.deepStrictEqual(r.fresh.map(n => [n.url, n.keyword]), [['b', 'war']]);
r = s.newArticles({ niche: { war: [] }, errors: ['News "war": HTTP 503'] }, ['war'], r.seen);
assert.deepStrictEqual([r.fresh, r.seen], [[], { war: ['b', 'a'] }]);
assert.deepStrictEqual(s.newArticles({ niche: {}, errors: [] }, [], { war: ['a'] }).seen, {});

// Chinese text: "AI" glued to Chinese words, and Chinese keywords without spaces
assert(s.mentions('AI眼镜爆火', 'ai'));
assert(s.mentions('人工智能大会开幕', '人工智能'));
assert(!s.mentions('Aid package passes', 'ai'));

// Baidu: pinned entries skipped, ranks renumbered; layout change is an error, not silent emptiness
const bd = s.parseBaidu({ data: { cards: [{ content: [{ content: [{ word: 'pinned', isTop: true }, { word: '人工智能新突破', url: 'u' }, { word: 'b', url: 'v' }] }] }] } });
assert.deepStrictEqual(bd[0], { name: '人工智能新突破', rank: 1, url: 'u' });
assert.throws(() => s.parseBaidu({}), /layout changed/);
assert.deepStrictEqual(s.buildTopics({ region: 'CN', baidu: bd }, s.AI_TERMS)[0].niche, ['人工智能']);

// Europe: a topic trending in two countries beats a #1 in one country; best rank kept
const xi = (name, rank, geo) => ({ name, rank, geo, prevRank: rank, hours: 1, count: 0 });
const eu = s.buildTopics({ region: 'EU', x: [xi('Euro Cup', 5, 'DE'), xi('Local thing', 1, 'FR'), xi('Euro Cup', 9, 'FR')], google: [] }, []);
assert.strictEqual(eu[0].name, 'Euro Cup');
assert.deepStrictEqual([eu[0].sources.x.rank, eu[0].geos.size], [5, 2]);

// Global: Wikipedia most-read become topics even when X is unavailable
assert.strictEqual(s.buildTopics({ region: 'WW', x: [], google: [], wiki: w }, [])[0].name, 'GTA 6');

// AI sources: papers by upvotes, repos filtered to AI
const papers = s.parsePapers([{ title: 'Small', paper: { id: '1', upvotes: 2 } }, { title: 'Big', paper: { id: '2', upvotes: 90 } }]);
assert.deepStrictEqual(papers.map(p => p.title), ['Big', 'Small']);
const repos = s.parseRepos({ items: [
  { full_name: 'a/skills', description: 'Agent skills for Claude Code', topics: [], stargazers_count: 900, html_url: 'https://github.com/a/skills' },
  { full_name: 'b/game', description: 'A pixel game', topics: ['godot'], stargazers_count: 999, html_url: 'https://github.com/b/game' }] });
assert.deepStrictEqual(repos.map(r => r.title), ['a/skills']);

// Daily summary: top 5 per region counted across snapshots, AI section, today's news only, failures reported
const { summarize } = require('./collect.js');
const day = '2026-12-03', at = h => `${day}T${h}:07:00.000Z`;
const hnAll = [...hn, ...s.parseHN({ hits: [{ title: 'Show HN: a tiny LLM that runs on a watch', url: 'https://f.com', points: 300, num_comments: 40, objectID: '8' }] })];
const glob = { wiki: w, hn: hnAll, papers, models: [], repos,
  niche: { ai: [{ title: 'OpenAI ships | thing', url: 'https://d.com', source: 'Verge', date: Date.parse(at('10')) },
    { title: 'Old AI story', url: 'https://e.com', source: 'Verge', date: Date.parse('2026-12-01T10:00:00Z') }] } };
const md = summarize(day, [
  { at: at('09'), regions: { IN: {} }, wiki: [], hn: [], errors: [] }, // old-format snapshot: ignored
  { at: at('10'), regions: { US: { x, google: g, reddit: [], top: [] } }, global: glob, errors: ['US Reddit: HTTP 403'] },
  { at: at('11'), regions: { US: { x, google: g, reddit: [], top: [] } }, global: glob, errors: [] },
], ['ai']);
assert.match(md, /2 snapshots/);
assert.match(md, /## Top 5: United States/);
assert.match(md, /\| 1 \| #GTA6 \| 2 \| 10:07 \| x, google, wiki, hn \| {2}\|/);
assert.match(md, /US Reddit failed 1\/2/);
assert.match(md, /\[OpenAI ships \/ thing\]\(https:\/\/d\.com\)/); // pipes can't break the markdown
assert.doesNotMatch(md, /Old AI story/);
assert.match(md, /\[Big\]\(https:\/\/huggingface\.co\/papers\/2\) \(90 upvotes\)/);
assert.match(md, /\[a\/skills\]/);
assert.match(md, /tiny LLM/);
assert.doesNotMatch(md, /GTA 6 engine/); // non-AI HN story left out of the AI section

console.log('all tests passed');
