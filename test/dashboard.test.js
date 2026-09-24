import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { handle } from '../src/index.js';
import { clearMemoryCache } from '../src/util.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url)));
const TZ = 'America/Los_Angeles';

// Routes upstream URLs to fixtures. `overrides` swaps in modified payloads.
function stubFetch(overrides = {}) {
  const routes = [
    [/football\/nfl\/teams\/sea$/, 'nfl-team'],
    [/football\/nfl\/teams\/26\/schedule/, 'nfl-schedule'],
    [/football\/nfl\/summary\?event=401872955/, 'nfl-summary-pre'],
    [/football\/nfl\/summary\?event=401872943/, 'nfl-summary-post'],
    [/football\/nfl\/news/, 'nfl-news'],
    [/college-football\/teams\/wash$/, 'cfb-team'],
    [/college-football\/teams\/264\/schedule/, 'cfb-schedule'],
    [/college-football\/summary/, 'cfb-summary-pre'],
    [/college-football\/news/, 'cfb-news'],
    [/statsapi.*\/teams\?sportId=1/, 'mlb-teams'],
    [/statsapi.*\/schedule\?sportId=1&teamId=136/, 'mlb-schedule'],
    [/statsapi.*\/schedule\?sportId=1&teamId=118/, 'mlb-schedule-live'],
    [/statsapi.*\/standings/, 'mlb-standings'],
    [/statsapi.*\/roster/, 'mlb-roster'],
    [/statsapi.*\/leaders/, 'mlb-leaders'],
    [/statsapi.*\/people/, { people: [] }],
    [/baseball\/mlb\/news/, 'mlb-news'],
  ];
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const hit = routes.find(([re]) => re.test(String(url)));
    if (!hit) return new Response('not found', { status: 404 });
    const name = hit[1];
    const body = overrides[name] ?? (typeof name === 'string' ? fixture(name) : name);
    return Response.json(typeof body === 'function' ? body(fixture(name)) : body);
  };
  return calls;
}

async function get(path, now) {
  const realNow = Date.now;
  if (now) Date.now = () => Date.parse(now);
  try {
    const res = await handle(new Request(`https://x.test${path}`), { TIMEZONE: TZ });
    return { status: res.status, body: await res.json() };
  } finally {
    Date.now = realNow;
  }
}

beforeEach(() => clearMemoryCache());

test('NFL, days before kickoff: pregame card with odds, weather and injuries', async () => {
  stubFetch();
  const { status, body } = await get('/team?league=nfl&team=sea', '2026-09-24T20:00:00Z');
  assert.equal(status, 200);
  assert.equal(body.mode, 'upcoming');
  assert.equal(body.team.abbr, 'SEA');
  assert.equal(body.team.standing, '1st in NFC West');
  assert.equal(body.game.opp_label, '@ WSH');
  assert.equal(body.game.when, 'Sun 10:00 AM');
  assert.equal(body.game.countdown, '2d 21h');
  assert.equal(body.game.odds, 'SEA -7.5 · O/U 40.5');
  assert.equal(body.game.win_pct, 66);
  assert.match(body.game.weather, /^67°/);
  assert.equal(body.game.tv, 'FOX');
  assert.deepEqual(body.last_game, { result: 'W', score: '31-7', opp_label: '@ ARI', date: '9/20' });
  assert.ok(body.injuries.some((i) => i.name === 'S. Darnold' && i.status === 'Q'));
  assert.ok(body.opp_injuries.length > 0);
  assert.deepEqual(body.standings.rows.map((r) => r.team), ['SEA', 'SF', 'LAR', 'ARI']);
  assert.equal(body.form, 'WW');
  const bye = body.schedule.find((r) => r.is_bye);
  assert.equal(bye.week, 11);
  assert.equal(body.schedule.find((r) => r.is_focus).opp, 'WSH');
  assert.ok(body.news.length >= 2);
  // Near-duplicate stories are collapsed.
  assert.equal(body.news.filter((n) => /apologizes/.test(n.headline)).length, 1);
});

test('NFL, the evening after a game: final score with leaders', async () => {
  stubFetch();
  const { body } = await get('/team?league=nfl&team=sea', '2026-09-21T03:00:00Z');
  assert.equal(body.mode, 'final');
  assert.equal(body.game.result, 'W');
  assert.equal(body.headline, 'Won 31-7 @ ARI');
  assert.deepEqual(body.game.linescore.headers, ['1', '2', '3', '4', 'T']);
  assert.equal(body.game.linescore.us.at(-1), 31);
  assert.ok(body.game.leaders.find((l) => l.label === 'PASS'));
  assert.equal(body.next_game.opp_label, '@ WSH');
});

test('NFL, live: clock, possession and win probability', async () => {
  const live = (s) => {
    const comp = s.header.competitions[0];
    comp.status = { period: 3, displayClock: '4:12', type: { state: 'in', completed: false, shortDetail: '4:12 - 3rd' } };
    comp.competitors.forEach((c, i) => {
      c.score = i === 0 ? '10' : '17';
      c.linescores = [{ displayValue: '0' }, { displayValue: i === 0 ? '10' : '7' }, { displayValue: i === 0 ? '0' : '10' }];
    });
    s.situation = { downDistanceText: '3rd & 7 at WSH 35', possession: '26', lastPlay: { text: 'K. Walker run for 4 yards' }, isRedZone: false };
    s.winprobability = [{ homeWinPercentage: 0.28 }];
    return s;
  };
  const schedule = (s) => {
    const e = s.events.find((x) => x.id === '401872955');
    e.competitions[0].status.type = { state: 'in', completed: false, shortDetail: '4:12 - 3rd' };
    return s;
  };
  stubFetch({ 'nfl-summary-pre': live, 'nfl-schedule': schedule });
  const { body } = await get('/team?league=nfl&team=sea', '2026-09-27T19:00:00Z');
  assert.equal(body.mode, 'live');
  assert.equal(body.is_live, true);
  assert.equal(body.game.status, 'Q3 4:12');
  assert.equal(body.game.us.score, 17);
  assert.equal(body.game.win_pct, 72);
  assert.deepEqual(body.game.situation, {
    text: '3rd & 7 at WSH 35', possession: 'SEA', possession_us: true, last_play: 'K. Walker run for 4 yards', red_zone: false,
  });
  assert.equal(body.headline, 'SEA 17, WSH 10 · Q3 4:12');
});

test('college football: conference standings and ranked opponents', async () => {
  stubFetch();
  const { body } = await get('/team?league=cfb&team=wash', '2026-09-24T20:00:00Z');
  assert.equal(body.mode, 'upcoming');
  assert.equal(body.league, 'CFB');
  assert.equal(body.team.name, 'Washington Huskies');
  assert.equal(body.game.opp_label, 'vs MINN');
  assert.equal(body.standings.name, 'Big Ten Conference');
  assert.ok(body.standings.rows.length <= 8);
  assert.ok(body.standings.rows.some((r) => r.is_us));
  assert.equal(body.schedule.find((r) => r.opp === 'USC').opp_rank, 12);
  assert.ok(body.stats.find((s) => s.label === 'Conf'));
});

test('MLB, game day: probable pitchers, division and wild card', async () => {
  stubFetch({
    'mlb-probables': null,
  });
  globalThis.fetch = ((inner) => async (url) => {
    if (/\/people\?/.test(url)) {
      return Response.json({ people: [
        { id: 693433, pitchHand: { code: 'R' }, stats: [{ splits: [{ stat: { wins: 12, losses: 9, era: '3.92' } }] }] },
      ] });
    }
    return inner(url);
  })(globalThis.fetch);
  const { body } = await get('/team?league=mlb&team=sea', '2026-09-24T20:00:00Z');
  assert.equal(body.mode, 'upcoming');
  assert.equal(body.team.standing, '3rd in AL West');
  assert.equal(body.game.opp_label, 'vs LAA');
  assert.equal(body.game.when, 'Today 6:40 PM');
  assert.equal(body.game.label, 'Game 1 of 4');
  assert.deepEqual(body.game.us.probable, { name: 'B. Woo', line: '12-9, 3.92 ERA', hand: 'R' });
  assert.equal(body.standings.name, 'AL West');
  assert.ok(body.wild_card.some((r) => r.is_us));
  assert.ok(body.injuries.every((i) => i.status.startsWith('IL')));
  assert.ok(body.leaders.find((l) => l.label === 'HR'));
  assert.equal(body.last_game.result, 'W');
});

test('MLB, live: inning, count and base runners', async () => {
  stubFetch();
  const { body } = await get('/team?league=mlb&team=kc', '2026-09-24T20:30:00Z');
  assert.equal(body.mode, 'live');
  assert.match(body.game.status, /^(Top|Bot|Mid|End) \d+(st|nd|rd|th)$/);
  assert.equal(typeof body.game.bases.first, 'boolean');
  assert.equal(body.game.linescore.headers.at(-3), 'R');
  assert.equal(body.game.linescore.us.length, body.game.linescore.headers.length);
});

test('errors come back as readable JSON', async () => {
  stubFetch();
  assert.equal((await get('/team?league=nba&team=sea')).status, 400);
  assert.equal((await get('/team?league=nfl')).status, 400);
  const missing = await get('/team?league=nfl&team=zzz');
  assert.equal(missing.status, 404);
  assert.match(missing.body.error, /404|Unknown/);
});

test('ACCESS_KEY protects the endpoint', async () => {
  stubFetch();
  const res = await handle(new Request('https://x.test/team?league=nfl&team=sea'), { ACCESS_KEY: 'k' });
  assert.equal(res.status, 401);
});
