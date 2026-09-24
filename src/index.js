// Cloudflare Worker entry point.
//   GET /team?league=nfl&team=sea   -> dashboard JSON for TRMNL polling
//   GET /health                      -> "ok"
import { FOOTBALL_LEAGUES } from './espn.js';
import { buildFootball } from './football.js';
import { buildMlb } from './mlb.js';
import { formatTime } from './util.js';

const LEAGUES = ['nfl', 'cfb', 'mlb'];

export async function buildDashboard({ league, team, tz, now = Date.now() }) {
  const payload = league === 'mlb'
    ? await buildMlb({ team, tz, now })
    : await buildFootball({ league, team, tz, now });
  return {
    ...payload,
    schedule_window: scheduleWindow(payload.schedule, 7),
    title: `${payload.team.name}`,
    updated_at: formatTime(new Date(now), tz),
    tz,
  };
}

// A slice of the schedule centred on the game in focus (results before it,
// fixtures after), for layouts that cannot fit the whole season.
export function scheduleWindow(rows, n) {
  if (rows.length <= n) return rows;
  let i = rows.findIndex((r) => r.is_focus);
  if (i === -1) i = rows.findLastIndex((r) => r.outcome);
  const start = Math.min(rows.length - n, Math.max(0, i - Math.floor(n / 2)));
  return rows.slice(start, start + n);
}

const json = (body, status = 200, cacheSeconds = 0) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': cacheSeconds ? `public, max-age=${cacheSeconds}` : 'no-store',
    'access-control-allow-origin': '*',
  },
});

function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function handle(request, env = {}) {
  const url = new URL(request.url);
  if (url.pathname === '/health') return new Response('ok');
  if (url.pathname === '/' ) {
    return json({
      usage: '/team?league=nfl|cfb|mlb&team=<abbreviation or id>[&tz=America/Los_Angeles]',
      examples: ['/team?league=nfl&team=sea', '/team?league=cfb&team=wash', '/team?league=mlb&team=sea'],
    });
  }
  if (url.pathname !== '/team') return json({ error: 'Not found' }, 404);

  if (env.ACCESS_KEY && url.searchParams.get('key') !== env.ACCESS_KEY) {
    return json({ error: 'Missing or wrong ?key=' }, 401);
  }

  const league = (url.searchParams.get('league') ?? env.DEFAULT_LEAGUE ?? 'nfl').toLowerCase();
  const team = (url.searchParams.get('team') ?? env.DEFAULT_TEAM ?? '').trim();
  const tz = url.searchParams.get('tz') ?? env.TIMEZONE ?? 'America/Los_Angeles';
  if (!LEAGUES.includes(league)) return json({ error: `league must be one of ${LEAGUES.join(', ')}` }, 400);
  if (!team) return json({ error: 'Missing ?team= (e.g. sea, wash, 136)' }, 400);
  if (!validTimeZone(tz)) return json({ error: `Unknown time zone "${tz}"` }, 400);

  try {
    const body = await buildDashboard({ league, team, tz });
    // A short edge cache absorbs repeated previews; live games refresh fast.
    return json(body, 200, body.is_live ? 30 : 120);
  } catch (err) {
    console.error('dashboard failed', league, team, err);
    const status = err.status && err.status < 600 ? err.status : 500;
    const label = league === 'mlb' ? 'MLB' : FOOTBALL_LEAGUES[league].label;
    // TRMNL renders whatever JSON it gets, so errors carry a readable message.
    return json({ error: err.message ?? 'Could not load team data', league: label, title: `${label} ${team}` }, status);
  }
}

export default {
  fetch: (request, env) => handle(request, env),
};
