# trend-radar-data

Hourly trend snapshots for the US, Europe, China and the world, with an AI focus
(Hugging Face papers and models, new GitHub repos, AI news, Hacker News).

- **Latest summary (last 7 days):** [`summary/recent.md`](summary/recent.md)
  - raw: https://raw.githubusercontent.com/Harshit-KD/trend-radar-data/main/summary/recent.md
- One summary per day: `summary/YYYY-MM-DD.md`
- Raw snapshots: `data/raw/YYYY/MM/DD/HHMM.json.gz`

Collected by `.github/workflows/collect.yml` every hour (`node collect.js`).
Edit `config.json` to change regions or the AI search keywords. `node test.js` runs the checks.
