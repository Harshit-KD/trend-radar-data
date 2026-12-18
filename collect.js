// Run: node collect.js
// Takes one snapshot of every source for each region in config.json, saves it as
// data/raw/YYYY/MM/DD/HHMM.json.gz (never rewritten), then rebuilds that day's summary in
// summary/YYYY-MM-DD.md and summary/recent.md (last 7 days, for the Claude project).
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const s = require('./sources.js');

const RAW = path.join(__dirname, 'data', 'raw');
const SUM = path.join(__dirname, 'summary');

async function collect(cfg) {
  const run = { at: new Date().toISOString(), regions: {}, errors: [] };
  for (const code of cfg.regions) { // one region at a time: polite to the sites
    const errors = [];
    run.regions[code] = await s.refreshRegion(s.REGIONS.find(r => r.code === code), errors);
    run.errors.push(...errors.map(e => `${code} ${e}`));
  }
  run.global = await s.refreshGlobal(cfg.keywords, run.errors);
  return run;
}

const count = v => Array.isArray(v) ? v.length : Object.values(v).reduce((n, x) => n + count(x), 0);

// ---------- summary (pure, tested in test.js) ----------

const cell = v => String(v ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
// Google News links are 300+ char opaque redirects: they'd triple the summary's size (and the project's token use). Title + outlet is enough.
const md = (title, url) => url && !url.startsWith('https://news.google.com/') ? `[${cell(title).replace(/[[\]]/g, '')}](${url})` : cell(title);
const hhmm = iso => iso.slice(11, 16);
const regionName = code => s.REGIONS.find(r => r.code === code)?.name || code;
const latest = (runs, key) => [...runs].reverse().find(r => r.global[key]?.length)?.global[key] || [];

function summarize(day, allRuns, keywords) {
  const runs = allRuns.filter(r => r.global); // skip snapshots from older formats
  const terms = [...new Set([...keywords, ...s.AI_TERMS])];
  const out = [`# Trends for ${day} (UTC)`, '',
    `${runs.length} snapshot${runs.length === 1 ? '' : 's'}, ${hhmm(runs[0].at)} to ${hhmm(runs.at(-1).at)} UTC. ` +
    '"Hours" = how many hourly snapshots the topic appeared in. Platforms: x, google, baidu, news, reddit, wiki, hn.'];

  const fails = {};
  for (const r of runs) for (const src of new Set(r.errors.map(e => e.split(':')[0]))) fails[src] = (fails[src] || 0) + 1;
  if (Object.keys(fails).length) {
    out.push('', 'Source problems: ' + Object.entries(fails).map(([k, n]) => `${k} failed ${n}/${runs.length}`).join('; ') + '.');
  }

  // Topics per region, counted across the day's snapshots.
  const aiTopics = [];
  for (const code of Object.keys(runs.at(-1).regions)) {
    const seen = new Map();
    for (const r of runs) {
      if (!r.regions[code]) continue;
      for (const t of s.buildTopics({ ...r.global, ...r.regions[code], region: code }, terms)) {
        const key = s.compact(t.name);
        const a = seen.get(key) || { name: t.name, region: code, first: r.at, hours: 0, best: 0, platforms: new Set(), geos: new Set(), niche: new Set() };
        a.hours++;
        a.best = Math.max(a.best, t.score);
        Object.keys(t.sources).forEach(p => a.platforms.add(p));
        t.geos.forEach(g => a.geos.add(g));
        t.niche.forEach(k => a.niche.add(k));
        a.context ??= t.news[0] || t.reddit[0] || t.hn[0];
        // AI topic: the name itself is AI, or 2+ of its headlines/posts are (one stray headline isn't enough)
        a.ai ||= s.isAI(t.name) || [...t.news, ...t.reddit, ...t.hn].filter(n => s.isAI(n.title)).length >= 2;
        seen.set(key, a);
      }
    }
    const ranked = [...seen.values()].sort((a, b) => (b.best + b.hours * 10) - (a.best + a.hours * 10));
    aiTopics.push(...ranked.filter(a => a.ai));
    out.push('', `## Top 5: ${regionName(code)}`, '', '| # | Topic | Hours | First seen | Platforms | Countries | Context |', '|---|---|---|---|---|---|---|',
      ...ranked.slice(0, 5).map((a, i) => `| ${i + 1} | ${cell(a.name)} | ${a.hours} | ${hhmm(a.first)} | ${[...a.platforms].join(', ')} | ${[...a.geos].join(', ')} | ${a.context ? md(a.context.title, a.context.url) : ''} |`));
    if (!ranked.length) out.push('| | No trend data today (see source problems). | | | | | |');
  }

  out.push('', '# AI focus');

  out.push('', '## AI topics in the trend lists (any region, any rank)', '', ...(aiTopics.length
    ? aiTopics.sort((a, b) => b.hours - a.hours).slice(0, 15)
      .map(a => `- ${cell(a.name)} (${regionName(a.region)}, ${a.hours}h${a.niche.size ? ', matched: ' + [...a.niche].slice(0, 3).join(', ') : ''})${a.context ? ': ' + md(a.context.title, a.context.url) : ''}`)
    : ['- None today.']));

  const news = new Map();
  for (const r of runs) for (const [k, list] of Object.entries(r.global.niche)) for (const n of list) {
    const key = s.compact(n.title);
    if (n.date && new Date(n.date).toISOString().startsWith(day) && !news.has(key)) news.set(key, { ...n, keyword: k });
  }
  out.push('', `## AI news today (searches: ${keywords.join(', ')})`, '', ...(news.size
    ? [...news.values()].sort((a, b) => b.date - a.date).slice(0, 20)
      .map(n => `- ${md(n.title, n.url)} (${cell(n.source)}, ${hhmm(new Date(n.date).toISOString())})`)
    : ['- Nothing published today.']));

  const section = (title, items, line) => items.length && out.push('', `## ${title}`, '', ...items.slice(0, 10).map(line));
  section('New AI methods: most upvoted papers on Hugging Face', latest(runs, 'papers'),
    p => `- ${md(p.title, p.url)} (${p.upvotes} upvotes)`);
  section('New AI tools and skills: GitHub repos created this week, most starred', latest(runs, 'repos'),
    r => `- ${md(r.title, r.url)}: ${cell(r.about)} (${r.stars} stars)`);
  section('Trending AI models on Hugging Face', latest(runs, 'models'),
    m => `- ${md(m.title, m.url)} (${m.task || 'model'}, ${m.likes} likes)`);
  const hn = new Map();
  for (const r of runs) for (const p of r.global.hn) if (s.isAI(p.title) && !(hn.get(p.discuss)?.points >= p.points)) hn.set(p.discuss, p);
  section('AI on Hacker News (last 24h)', [...hn.values()].sort((a, b) => b.points - a.points),
    p => `- ${md(p.title, p.url)} (${p.points} points, ${p.comments} comments, [discussion](${p.discuss}))`);

  return out.join('\n') + '\n';
}

// ---------- run ----------

async function main() {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
  const bad = cfg.regions.filter(c => !s.REGIONS.some(r => r.code === c));
  if (bad.length) throw new Error(`config.json: unknown region ${bad.join(', ')}. Use: ${s.REGIONS.map(r => r.code).join(', ')}`);

  const run = await collect(cfg);
  run.errors.forEach(e => console.warn('warn:', e));
  const items = count(run.regions) + count(run.global);
  // Total failure (e.g. no network) fails the job, so GitHub emails you; partial failures are recorded and shown in the summary.
  if (!items) throw new Error('every source failed');

  // ponytail: raw snapshots live in git (~50KB each, ~0.5GB/year hourly); move data/raw to object storage (R2/S3) when clones get slow
  const day = run.at.slice(0, 10), dir = path.join(RAW, ...day.split('-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, hhmm(run.at).replace(':', '') + '.json.gz'), zlib.gzipSync(JSON.stringify(run)));

  const runs = fs.readdirSync(dir).filter(f => f.endsWith('.json.gz')).sort()
    .map(f => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f)))));
  fs.mkdirSync(SUM, { recursive: true });
  fs.writeFileSync(path.join(SUM, day + '.md'), summarize(day, runs, cfg.keywords));

  const days = fs.readdirSync(SUM).filter(f => /^\d{4}-\d\d-\d\d\.md$/.test(f)).sort().reverse().slice(0, 7);
  fs.writeFileSync(path.join(SUM, 'recent.md'),
    `Trend summaries for the last ${days.length} day(s), newest first.\n\n` +
    days.map(f => fs.readFileSync(path.join(SUM, f), 'utf8')).join('\n---\n\n'));
  console.log(`saved ${items} items from ${cfg.regions.join(', ')} + global (${run.errors.length} source errors); day ${day} has ${runs.length} snapshots`);
}

if (require.main === module) main().catch(e => { console.error('error:', e.message); process.exit(1); });
module.exports = { summarize };
