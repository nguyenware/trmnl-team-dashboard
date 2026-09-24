# TRMNL Team Dashboard

A [TRMNL](https://trmnl.com) plugin backend for following one team: **any NFL, college football or MLB team**. It runs as a free Cloudflare Worker and follows the team through the season:

- **Before a game:** countdown to kickoff or first pitch, opponent and both records, TV, betting line and win probability, stadium weather, probable pitchers with W-L and ERA (MLB), the opponent's injury report, and each team's season leaders.
- **During a game:** live score, quarter and clock (or inning), who has the ball and the down and distance, last play, win probability, linescore. For MLB it shows a **base-runner diamond** with the count and outs.
- **After a game:** final score, linescore, the ESPN recap headline, game leaders, W/L/S pitchers (MLB), and what's next.
- **All the time:** a schedule strip (W/L results, then upcoming dates, with bye weeks and ranked opponents), division or conference standings, the wild-card race and magic or elimination number (MLB), the injury report or IL, team leaders, recent form, streak, and the latest team news with league-wide roundups and duplicate stories filtered out.

| League | `league=` | `team=` examples | Data |
| --- | --- | --- | --- |
| NFL | `nfl` | `sea`, `kc`, `26` | ESPN site API |
| College football | `cfb` | `wash`, `ore`, `264` | ESPN site API |
| MLB | `mlb` | `sea`, `mariners`, `136` | MLB Stats API (+ ESPN news) |

None of these need an API key. The ESPN endpoints are unofficial; everything ESPN-specific lives in [`src/espn.js`](src/espn.js), so it's easy to repair if ESPN changes its format.

## Deploy (Cloudflare Workers, free plan)

**Option A: the dashboard (no local tools).** In Cloudflare, go to **Workers & Pages → Create → Import a repository**, pick this repo and deploy. Workers Builds redeploys on every push to `main`.

**Option B: the CLI.**

```bash
npm install
npx wrangler login
npm run deploy        # prints https://trmnl-team-dashboard.<you>.workers.dev
```

Optional settings (in `wrangler.jsonc` → `vars`, or the dashboard):

| Variable | Default | Notes |
| --- | --- | --- |
| `TIMEZONE` | `America/Los_Angeles` | For kickoff times and "Today/Tomorrow". Override per request with `&tz=` |
| `ACCESS_KEY` | unset | Set it as a secret (`npx wrangler secret put ACCESS_KEY`) to require `&key=…` |

## Set up the TRMNL plugins

Create one **Private Plugin** per team:

1. **Strategy:** Polling
2. **Polling URL:** for example
   - `https://trmnl-team-dashboard.<you>.workers.dev/team?league=nfl&team=sea`
   - `https://trmnl-team-dashboard.<you>.workers.dev/team?league=cfb&team=wash`
   - `https://trmnl-team-dashboard.<you>.workers.dev/team?league=mlb&team=sea`
3. **Refresh rate:** 15 minutes normally. On game days, the fastest rate your TRMNL plan allows (the Worker caches live games for 30-60 seconds, so faster polling is fine).
4. **Markup:** paste the templates from [`trmnl/`](trmnl) into the matching layout tabs: `full`, `half_horizontal`, `half_vertical`, `quadrant`. Team logos appear in the full layout only.

## How it works

- `GET /team?league=&team=` returns one JSON payload with the same shape for all three sports, so all three share the same four templates.
- The game in focus is picked automatically:
  - **live** while a game is on;
  - **final** for a while after it ends (the next morning for MLB, about 1.5 days for football), unless the next game is close;
  - **upcoming** otherwise;
  - **offseason** once the schedule runs out.
- Each upstream response is trimmed before it's cached with the Workers Cache API. The cache time depends on the data: live games 45-60 s, schedules 2 min around game time and 1 h otherwise, pregame summaries 15 min, news 30 min, pitcher stats and team leaders 6 h. A cache miss makes 4 upstream calls for football and 7 for MLB, well under the free plan's limit of 50 per request. The worst case measured here was about 3.5 ms of JSON parsing, against the free plan's 10 ms CPU limit. Waiting on the network doesn't count toward that limit.

## Development

```bash
npm install
npm test                                  # offline tests against recorded API fixtures
npm run dev                               # wrangler dev → http://localhost:8787/team?league=nfl&team=sea
npm run preview -- http://localhost:8787/team?league=mlb\&team=sea
npm run preview -- --screenshot payload.json   # also writes PNGs (needs playwright)
npm run fixtures                          # re-record test/fixtures from the live APIs
```

`scripts/preview.mjs` renders the four layouts with the real TRMNL Framework CSS into `preview/`, so you can check a layout without pasting it into trmnl.com.
