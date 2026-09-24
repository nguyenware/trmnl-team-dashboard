// Refreshes test/fixtures from the live APIs, dropping the bulky parts of
// each payload the dashboard never reads.
//   node scripts/capture-fixtures.js
// (behind a proxy: NODE_USE_ENV_PROXY=1 node scripts/capture-fixtures.js)
import { writeFileSync } from 'node:fs';

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const MLB = 'https://statsapi.mlb.com/api/v1';
const DROP = new Set([
  'links', 'images', 'boxscore', 'videos', 'ticketsInfo', 'meta', 'lastFiveGames', 'againstTheSpread', 'headshot',
  'tickets', 'franchise', 'groups_', 'geoBroadcasts', 'highlights', 'officials', 'odds', 'wallclockAvailable',
  'springLeague', 'springVenue', 'videoResolution', 'mediaState', 'colorSpace', 'copyright', 'story', 'related',
  'uid', 'guid', 'fantasy', 'plays_',
]);

const strip = (value) => JSON.parse(JSON.stringify(value, (key, v) => {
  if (DROP.has(key)) return undefined;
  if ((key === 'logos' || key === 'logo') && Array.isArray(v)) return v.slice(0, 1);
  if (key === 'winprobability' && Array.isArray(v)) return v.slice(-1);
  if (key === 'previous' && Array.isArray(v)) return v.slice(-1);
  return v;
}));

async function save(name, url, transform = (x) => x) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  const data = transform(strip(await res.json()));
  writeFileSync(new URL(`../test/fixtures/${name}.json`, import.meta.url), JSON.stringify(data));
  console.log(name, JSON.stringify(data).length);
  return data;
}

const nflTeam = await save('nfl-team', `${ESPN}/football/nfl/teams/sea`);
const nflSchedule = await save('nfl-schedule', `${ESPN}/football/nfl/teams/26/schedule`);
await save('nfl-summary-pre', `${ESPN}/football/nfl/summary?event=${nflTeam.team.nextEvent[0].id}`);
const lastNfl = nflSchedule.events.filter((e) => e.competitions[0].status.type.completed).at(-1);
await save('nfl-summary-post', `${ESPN}/football/nfl/summary?event=${lastNfl.id}`);
await save('nfl-news', `${ESPN}/football/nfl/news?team=26&limit=15`);

const cfbTeam = await save('cfb-team', `${ESPN}/football/college-football/teams/wash`);
await save('cfb-schedule', `${ESPN}/football/college-football/teams/264/schedule`);
await save('cfb-summary-pre', `${ESPN}/football/college-football/summary?event=${cfbTeam.team.nextEvent[0].id}`);
await save('cfb-news', `${ESPN}/football/college-football/news?team=264&limit=15`);

const season = new Date().getUTCFullYear();
await save('mlb-teams', `${MLB}/teams?sportId=1&season=${season}`);
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const hydrate = 'probablePitcher,linescore,team,broadcasts(all),decisions,weather,seriesStatus';
await save('mlb-schedule', `${MLB}/schedule?sportId=1&teamId=136&startDate=${day(-12)}&endDate=${day(12)}&hydrate=${hydrate}`);
await save('mlb-standings', `${MLB}/standings?leagueId=103&season=${season}&standingsTypes=regularSeason&hydrate=team`);
await save('mlb-roster', `${MLB}/teams/136/roster?rosterType=40Man`);
await save('mlb-leaders', `${MLB}/teams/136/leaders?leaderCategories=homeRuns,battingAverage,runsBattedIn,earnedRunAverage,strikeouts,saves&season=${season}&limit=1`);
await save('mlb-news', `${ESPN}/baseball/mlb/news?team=sea&limit=15`);

// Any game in progress right now, for the live-game tests.
const today = await (await fetch(`${MLB}/schedule?sportId=1&date=${day(0)}`)).json();
const live = today.dates?.[0]?.games.find((g) => g.status.abstractGameState === 'Live');
if (live) {
  await save('mlb-schedule-live', `${MLB}/schedule?sportId=1&teamId=${live.teams.home.team.id}&startDate=${day(-3)}&endDate=${day(3)}&hydrate=${hydrate}`);
} else {
  console.log('no live MLB game right now; kept the existing mlb-schedule-live fixture');
}
