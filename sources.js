// Shared by background.js (importScripts), newtab.js (<script>) and test.js (require).
// Fetches public pages/feeds only: no logins, no tabs, nothing touches your accounts.

// countries: [Google Trends geo, trends24 slug]. Europe merges 5 countries: a topic trending in several ranks higher.
// China: X and Google are blocked there, so its list is Baidu's hot search. top: the region's Google News feed (English).
const REGIONS = [
  { code: 'US', name: 'United States', countries: [['US', 'united-states']], reddit: 'US',
    top: 'rss?hl=en-US&gl=US&ceid=US:en' },
  { code: 'EU', name: 'Europe', countries: [['GB', 'united-kingdom'], ['DE', 'germany'], ['FR', 'france'], ['IT', 'italy'], ['ES', 'spain']],
    top: 'rss/search?q=Europe+OR+EU+when:1d&hl=en-GB&gl=GB&ceid=GB:en' },
  { code: 'CN', name: 'China', countries: [], baidu: true,
    top: 'rss/search?q=China+when:1d&hl=en-US&gl=US&ceid=US:en' },
  // Global = what the world reads (Wikipedia most-read) + world headlines. trends24 "worldwide" is mostly Japanese hashtags.
  { code: 'WW', name: 'Global', countries: [], reddit: 'GLOBAL', wiki: true,
    top: 'rss/topics/CAAqKggKIiRDQkFTRlFvSUwyMHZNRGx1YlY4U0JXVnVMVlZUR2dKVlV5Z0FQAQ?hl=en-US&gl=US&ceid=US:en' }, // World section
];
const NEWS = 'hl=en-US&gl=US&ceid=US:en'; // keyword searches: one English edition for all regions

const DEFAULTS = { region: 'WW', keywords: ['ai', 'artificial intelligence', 'superintelligence'], interval: 30 };

// What counts as AI when filtering trends, HN and GitHub. Ambiguous words ("agent", "model") are left out on purpose.
const AI_TERMS = ['ai', 'artificial intelligence', 'superintelligence', 'agi', 'genai', 'llm', 'llms', 'gpt', 'chatgpt', 'openai',
  'anthropic', 'claude', 'gemini', 'deepmind', 'deepseek', 'qwen', 'mistral', 'llama', 'grok', 'xai', 'copilot', 'agentic',
  'ai agent', 'ai agents', 'mcp', 'rag', 'fine tuning', 'diffusion', 'transformer', 'neural network', 'machine learning',
  'deep learning', '人工智能', '大模型', '智能体', '超级智能'];

// ---------- text helpers ----------

function decode(s = '') {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}

// "#GTA6Trailer" -> "gta 6 trailer", "AI眼镜" -> "ai 眼镜"; keeps non-Latin scripts intact.
function normalize(s = '') {
  return s.replace(/#/g, ' ')
    .replace(/(\p{Script=Han})([\p{Script=Latin}\p{N}])/gu, '$1 $2').replace(/([\p{Script=Latin}\p{N}])(\p{Script=Han})/gu, '$1 $2')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{L})(\p{N})/gu, '$1 $2').replace(/(\p{N})(\p{L})/gu, '$1 $2')
    .toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}
const compact = s => normalize(s).replace(/ /g, '');

// Does `text` mention `phrase` as whole words? ("war" matches "war in X", not "award")
function mentions(text, phrase) {
  const p = normalize(phrase);
  if (!p) return false;
  if ((' ' + normalize(text) + ' ').includes(' ' + p + ' ')) return true;
  const cp = p.replace(/ /g, '');
  if (/\p{Script=Han}/u.test(cp)) return compact(text).includes(cp); // Chinese has no spaces between words
  return cp.length >= 6 && compact(text).includes(cp);
}

// ponytail: name-similarity matching; misses synonyms ("Ukraine war" vs "Kyiv strike"), AI clustering if needed
function sameTopic(a, b) {
  const [ca, cb] = [compact(a), compact(b)];
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  const [short, long] = ca.length < cb.length ? [ca, cb] : [cb, ca];
  return short.length >= 5 && long.includes(short);
}

const tag = (xml, name) => decode((xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)) || [])[1]);

// ---------- parsers (pure, tested in test.js) ----------

// trends24: 24 hourly snapshots, newest first.
function parseTrends24(html) {
  const cards = html.split('<ol class=trend-card__list>').slice(1)
    .map(c => [...c.split('</ol>')[0].matchAll(/class=trend-link>([^<]+)<\/a><span class=tweet-count data-count="?(\d*)"?/g)]
      .map(m => ({ name: decode(m[1]), count: +m[2] || 0 })));
  if (!cards.length) throw new Error('page layout changed');
  const rankIn = (card, name) => card.findIndex(t => t.name === name) + 1; // 0 = absent
  return cards[0].map((t, i) => ({
    ...t,
    rank: i + 1,
    prevRank: cards[1] ? rankIn(cards[1], t.name) : 0,
    hours: cards.filter(c => rankIn(c, t.name)).length,
  }));
}

function parseGoogleTrends(xml) {
  return xml.split('<item>').slice(1).map(item => ({
    name: tag(item, 'title'),
    traffic: tag(item, 'ht:approx_traffic'),
    started: Date.parse(tag(item, 'pubDate')) || 0,
    news: item.split('<ht:news_item>').slice(1).map(n => ({
      title: tag(n, 'ht:news_item_title'), url: tag(n, 'ht:news_item_url'), source: tag(n, 'ht:news_item_source'),
    })),
  }));
}

function parseNews(xml) {
  return xml.split('<item>').slice(1).map(item => {
    const source = tag(item, 'source');
    return {
      title: tag(item, 'title').replace(new RegExp(` - ${source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), ''),
      url: tag(item, 'link'), source, date: Date.parse(tag(item, 'pubDate')) || 0,
    };
  }).sort((a, b) => b.date - a.date);
}

function parseReddit(json) {
  return json.data.children.map(({ data: d }) => ({
    title: decode(d.title), url: 'https://www.reddit.com' + d.permalink,
    score: d.score, comments: d.num_comments, sub: d.subreddit_name_prefixed,
  }));
}

// Wikipedia most-read (English, global). growth = today's views / yesterday's.
function parseWiki(json) {
  return (json.mostread?.articles || []).map(a => {
    const h = a.view_history || [];
    const prev = h.length > 1 ? h[h.length - 2].views : 0;
    return { name: a.normalizedtitle, views: a.views, about: a.description || '', url: a.content_urls?.desktop?.page, growth: prev ? a.views / prev : 0 };
  });
}

// Baidu hot search (China). Pinned entries (isTop) are editorial picks, not trends: skipped.
function parseBaidu(json) {
  const items = (json.data?.cards?.[0]?.content || []).flatMap(c => c.content || [c]).filter(i => i.word && !i.isTop);
  if (!items.length) throw new Error('page layout changed');
  return items.map((i, n) => ({ name: i.word, rank: n + 1, url: i.url }));
}

const isAI = text => AI_TERMS.some(t => mentions(text, t));

// Hugging Face daily papers: new AI methods, most upvoted first.
function parsePapers(json) {
  return json.map(p => ({ title: p.title || p.paper.title, url: 'https://huggingface.co/papers/' + p.paper.id,
    upvotes: p.paper.upvotes || 0, comments: p.numComments || 0 })).sort((a, b) => b.upvotes - a.upvotes);
}

function parseModels(json) {
  return json.map(m => ({ title: m.id, url: 'https://huggingface.co/' + m.id, likes: m.likes || 0, task: m.pipeline_tag || '' }));
}

// GitHub repos created this week, most starred first, AI-related only: new tools, agent skills, techniques.
function parseRepos(json) {
  return json.items.filter(r => isAI([r.full_name, r.description, ...(r.topics || [])].join(' ')))
    .map(r => ({ title: r.full_name, url: r.html_url, stars: r.stargazers_count, about: r.description || '' }));
}

// Hacker News stories (global, tech). Text posts have no url: link to the discussion.
function parseHN(json) {
  return json.hits.map(h => {
    const discuss = 'https://news.ycombinator.com/item?id=' + h.objectID;
    return { title: h.title, url: h.url || discuss, discuss, points: h.points || 0, comments: h.num_comments || 0 };
  });
}

// ---------- fetching ----------

// 20s timeout so a hung site can't stall a refresh. One retry on network errors / 5xx, and on 429 after a
// longer pause; other 4xx won't fix themselves.
async function get(url, tries = 2) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(20e3) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.text();
    } catch (e) {
      if (i >= tries || /^HTTP 4(?!29)/.test(e.message)) throw e;
      await new Promise(r => setTimeout(r, e.message === 'HTTP 429' ? 15e3 : 2e3));
    }
  }
}

const fetchX = slug => get(`https://trends24.in/${slug}${slug ? '/' : ''}`).then(parseTrends24);
const fetchGoogle = geo => get(`https://trends.google.com/trending/rss?geo=${geo}`).then(parseGoogleTrends);
const fetchBaidu = () => get('https://top.baidu.com/api/board?platform=wise&tab=realtime').then(t => parseBaidu(JSON.parse(t)));
const fetchReddit = r => get(`https://www.reddit.com/r/popular/hot.json?limit=100&geo_filter=${r.reddit}`)
  .then(t => parseReddit(JSON.parse(t)))
  .catch(e => { throw e.message === 'HTTP 403' ? new Error('blocked on this network (works again on another connection)') : e; });
const fetchTop = r => get('https://news.google.com/' + r.top).then(x => parseNews(x).slice(0, 25));
const fetchNews = q => get(`https://news.google.com/rss/search?q=${encodeURIComponent(q + ' when:2d')}&${NEWS}`)
  .then(x => parseNews(x).slice(0, 25));
const fetchPapers = () => get('https://huggingface.co/api/daily_papers?limit=50').then(t => parsePapers(JSON.parse(t)));
const fetchModels = () => get('https://huggingface.co/api/models?sort=trendingScore&limit=20').then(t => parseModels(JSON.parse(t)));
const fetchRepos = () => {
  const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  return get(`https://api.github.com/search/repositories?q=${encodeURIComponent(`created:>${since} stars:>50`)}&sort=stars&order=desc&per_page=100`)
    .then(t => parseRepos(JSON.parse(t)).slice(0, 30));
};
const ymd = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '/');
// Today's feed has no most-read list until a few hours into the UTC day: fall back to yesterday's.
async function fetchWiki() {
  for (const t of [Date.now(), Date.now() - 864e5]) {
    const items = parseWiki(JSON.parse(await get(`https://en.wikipedia.org/api/rest_v1/feed/featured/${ymd(t)}`)));
    if (items.length) return items;
  }
  return [];
}
// Stories from the last 24h with 40+ points, best first.
const fetchHN = () => get(`https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=100&numericFilters=${encodeURIComponent(
  `created_at_i>${Math.floor(Date.now() / 1000) - 86400},points>40`)}`).then(t => parseHN(JSON.parse(t)).sort((a, b) => b.points - a.points));

// A failed source becomes [] plus a line in `errors`, so one broken site never blocks the rest.
const safeWith = errors => (label, fn) => Promise.resolve().then(fn).catch(e => (errors.push(`${label}: ${e.message}`), []));
const tagGeo = geo => items => items.map(i => ({ ...i, geo }));

// One region's trend lists. Items carry `geo` (country) so Europe can tell countries apart.
async function refreshRegion(r, errors) {
  const safe = safeWith(errors);
  const per = await Promise.all(r.countries.map(([geo, slug]) => Promise.all([
    safe(`X (trends24)${geo ? ' ' + geo : ''}`, () => fetchX(slug).then(tagGeo(geo))),
    geo ? safe(`Google Trends ${geo}`, () => fetchGoogle(geo).then(tagGeo(geo))) : [],
  ])));
  const [baidu, reddit, top] = await Promise.all([
    r.baidu ? safe('Baidu', fetchBaidu) : [],
    r.reddit ? safe('Reddit', () => fetchReddit(r)) : [],
    safe('Top news', () => fetchTop(r)),
  ]);
  return { x: per.flatMap(p => p[0]), google: per.flatMap(p => p[1]), baidu, reddit, top };
}

// Sources that are the same everywhere: fetched once, not per region.
async function refreshGlobal(keywords, errors) {
  const safe = safeWith(errors);
  const [wiki, hn, papers, models, repos, ...niche] = await Promise.all([
    safe('Wikipedia', fetchWiki),
    safe('Hacker News', fetchHN),
    safe('Hugging Face papers', fetchPapers),
    safe('Hugging Face models', fetchModels),
    safe('GitHub', fetchRepos),
    ...keywords.map(k => safe(`News "${k}"`, () => fetchNews(k))),
  ]);
  return { wiki, hn, papers, models, repos, niche: Object.fromEntries(keywords.map((k, i) => [k, niche[i]])) };
}

// Everything for one region, as one snapshot (used by the extension).
async function refresh(settings) {
  const r = REGIONS.find(r => r.code === settings.region) || REGIONS[0];
  const errors = [];
  const [reg, glob] = await Promise.all([refreshRegion(r, errors), refreshGlobal(settings.keywords, errors)]);
  return { region: r.code, at: Date.now(), ...reg, ...glob, errors };
}

// ---------- combining ----------

// Topic list from X, Google and Baidu trends (plus Wikipedia for Global), with news and posts attached, best first.
function buildTopics(snap, keywords) {
  const topics = [];
  const add = (src, item) => {
    let t = topics.find(t => sameTopic(t.name, item.name));
    if (!t) topics.push(t = { name: item.name, sources: {}, geos: new Set() });
    const had = t.sources[src];
    if (!had || (item.rank && item.rank < had.rank)) t.sources[src] = item; // best rank across countries
    if (item.geo) t.geos.add(item.geo);
  };
  (snap.x || []).filter(i => i.rank <= 30).forEach(i => add('x', i)); // top 30 per country
  (snap.google || []).forEach(i => add('google', i));
  (snap.baidu || []).slice(0, 30).forEach(i => add('baidu', i));
  if (REGIONS.find(r => r.code === snap.region)?.wiki) (snap.wiki || []).slice(0, 15).forEach(i => add('wiki', i));

  for (const t of topics) {
    const headlines = (snap.top || []).filter(n => mentions(n.title, t.name));
    if (headlines.length) t.sources.news = headlines.length;
    t.news = [...(t.sources.google?.news || []), ...headlines];
    t.reddit = (snap.reddit || []).filter(p => mentions(p.title, t.name) || (t.name.length > 3 && sameTopic(p.title, t.name)));
    if (t.reddit.length) t.sources.reddit = true;
    t.sources.wiki ??= (snap.wiki || []).find(w => sameTopic(w.name, t.name));
    if (!t.sources.wiki) delete t.sources.wiki;
    t.hn = (snap.hn || []).filter(p => mentions(p.title, t.name));
    if (t.hn.length) t.sources.hn = true;
    t.platforms = Object.keys(t.sources).length;
    t.niche = keywords.filter(k => [t.name, ...t.news.map(n => n.title), ...t.reddit.map(p => p.title), ...t.hn.map(p => p.title)].some(s => mentions(s, k)));
    const { x, baidu: b, wiki: w } = t.sources;
    t.rising = x ? (!x.prevRank ? 'new' : x.prevRank > x.rank ? 'up' : x.prevRank < x.rank ? 'down' : 'flat')
      : t.sources.google ? 'new' : w?.growth >= 1.5 ? 'up' : 'flat';
    t.score = t.platforms * 100 + t.niche.length * 60
      + Math.max(0, t.geos.size - 1) * 80 // trending in several countries
      + (x ? 31 - x.rank + Math.min(x.hours, 12) : 0)
      + (b ? 31 - b.rank : 0)
      + (t.rising === 'up' || t.rising === 'new' ? 10 : 0);
  }
  return topics.sort((a, b) => b.score - a.score);
}

// Keyword articles not seen before. A keyword's first successful fetch only seeds `seen` (no flood);
// a failed fetch keeps the old list so the next good one isn't all "new". Removed keywords drop out.
function newArticles(snap, keywords, seen = {}) {
  const fresh = [], next = {};
  for (const k of keywords) {
    const news = snap.niche[k] || [];
    if (snap.errors.some(e => e.startsWith(`News "${k}"`))) { if (seen[k]) next[k] = seen[k]; continue; }
    if (seen[k]) fresh.push(...news.filter(n => !seen[k].includes(n.url)).map(n => ({ ...n, keyword: k })));
    next[k] = [...new Set([...news.map(n => n.url), ...(seen[k] || [])])].slice(0, 100);
  }
  return { fresh, seen: next };
}

if (typeof module !== 'undefined') {
  module.exports = { REGIONS, AI_TERMS, refresh, refreshRegion, refreshGlobal, isAI, compact, normalize, mentions, sameTopic,
    parseTrends24, parseGoogleTrends, parseNews, parseReddit, parseWiki, parseHN, parseBaidu, parsePapers, parseModels, parseRepos,
    buildTopics, newArticles };
}
