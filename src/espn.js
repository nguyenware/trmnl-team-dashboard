// NFL and college football, from ESPN's public site API. Each loader trims
// ESPN's (large) payloads down to what the dashboard uses before caching.
import { cached, fetchJson, HOUR, MINUTE } from './util.js';

const BASE = 'https://site.api.espn.com/apis/site/v2/sports';

export const FOOTBALL_LEAGUES = {
  nfl: { key: 'nfl', path: 'football/nfl', label: 'NFL', ranked: false },
  cfb: { key: 'cfb', path: 'football/college-football', label: 'CFB', ranked: true },
};

const scoreOf = (competitor) => {
  const s = competitor?.score;
  if (s == null) return null;
  const raw = typeof s === 'object' ? (s.displayValue ?? s.value) : s;
  return raw === '' || raw == null ? null : Number(raw);
};

const rankOf = (competitor) => {
  const r = competitor?.curatedRank?.current ?? competitor?.rank;
  return r && r <= 25 ? Number(r) : null;
};

const logoOf = (team) => team?.logos?.find((l) => l.rel?.includes('default'))?.href ?? team?.logos?.[0]?.href ?? team?.logo ?? null;

function side(competitor) {
  const t = competitor.team ?? {};
  return {
    id: String(competitor.id ?? t.id),
    abbr: t.abbreviation ?? '',
    name: t.displayName ?? '',
    short: t.shortDisplayName ?? t.nickname ?? t.name ?? '',
    location: t.location ?? '',
    home_away: competitor.homeAway,
    score: scoreOf(competitor),
    winner: competitor.winner ?? null,
    rank: rankOf(competitor),
    logo: logoOf(t),
    record: competitor.record?.find?.((r) => r.type === 'total')?.summary
      ?? competitor.records?.find?.((r) => r.type === 'total')?.summary ?? null,
  };
}

// A schedule event (or team.nextEvent) reduced to what the dashboard needs.
export function trimEvent(event) {
  const comp = event.competitions?.[0] ?? {};
  const status = comp.status ?? event.status ?? {};
  const tv = comp.broadcasts?.map((b) => b.media?.shortName ?? b.names?.[0]).filter(Boolean) ?? [];
  return {
    id: String(event.id),
    date: event.date,
    week: event.week?.text ?? (event.week?.number ? `Week ${event.week.number}` : ''),
    week_number: event.week?.number ?? null,
    season_type: event.seasonType?.abbreviation ?? event.seasonType?.type ?? '',
    note: comp.notes?.[0]?.headline ?? '',
    state: status.type?.state ?? 'pre',
    completed: Boolean(status.type?.completed),
    detail: status.type?.shortDetail ?? '',
    status_name: status.type?.name ?? '',
    time_tbd: event.timeValid === false || Boolean(status.isTBDFlex),
    neutral: Boolean(comp.neutralSite),
    venue: comp.venue?.fullName ?? '',
    city: [comp.venue?.address?.city, comp.venue?.address?.state].filter(Boolean).join(', '),
    tv: [...new Set(tv)].join('/'),
    competitors: (comp.competitors ?? []).map(side),
  };
}

export async function loadTeam(league, team) {
  const cfg = FOOTBALL_LEAGUES[league];
  return cached(`espn:${league}:team:${team}`, 10 * 60, async () => {
    const { team: t } = await fetchJson(`${BASE}/${cfg.path}/teams/${encodeURIComponent(team)}`);
    if (!t?.id) throw Object.assign(new Error(`Unknown ${cfg.label} team "${team}"`), { status: 404 });
    const total = t.record?.items?.find((i) => i.type === 'total');
    const stat = (name) => total?.stats?.find((s) => s.name === name)?.value;
    return {
      id: String(t.id),
      abbr: t.abbreviation,
      name: t.displayName,
      short: t.shortDisplayName ?? t.nickname,
      location: t.location,
      nickname: t.name ?? t.nickname,
      logo: logoOf(t),
      record: total?.summary ?? '0-0',
      home_record: t.record?.items?.find((i) => i.type === 'home')?.summary ?? null,
      road_record: t.record?.items?.find((i) => i.type === 'road')?.summary ?? null,
      standing: t.standingSummary ?? '',
      streak: stat('streak') ?? null,
      playoff_seed: stat('playoffSeed') ?? null,
      point_diff: stat('pointDifferential') ?? stat('differential') ?? null,
      points_for: stat('pointsFor') ?? null,
      points_against: stat('pointsAgainst') ?? null,
      rank: t.rank && t.rank <= 25 ? t.rank : null,
      next_event: t.nextEvent?.[0] ? trimEvent(t.nextEvent[0]) : null,
    };
  });
}

// Refresh the schedule every couple of minutes around game time, hourly otherwise.
export function scheduleTtl(events, now = Date.now()) {
  const busy = events.some((e) => {
    const start = Date.parse(e.date);
    return e.state === 'in' || (now > start - 30 * MINUTE && now < start + 5 * HOUR);
  });
  return busy ? 120 : 3600;
}

export async function loadSchedule(league, teamId) {
  const cfg = FOOTBALL_LEAGUES[league];
  return cached(`espn:${league}:schedule:${teamId}`, (v) => scheduleTtl(v.events), async () => {
    const data = await fetchJson(`${BASE}/${cfg.path}/teams/${teamId}/schedule`);
    return {
      season: data.requestedSeason?.year ?? data.season?.year ?? null,
      bye_week: data.byeWeek ?? null,
      events: (data.events ?? []).map(trimEvent),
    };
  });
}

function trimInjuries(list) {
  return (list ?? [])
    .map((i) => ({
      name: i.athlete?.shortName ?? i.athlete?.displayName ?? '',
      pos: i.athlete?.position?.abbreviation ?? '',
      status: i.type?.abbreviation && i.type.abbreviation !== 'A' ? i.type.abbreviation : (i.status ?? ''),
      status_full: i.status ?? '',
      detail: [i.details?.type, i.details?.detail].filter((s) => s && s !== 'Not Specified').join(' '),
    }))
    .filter((i) => i.name && i.status && !/^active$/i.test(i.status_full));
}

const LEADER_LABELS = { passingYards: 'PASS', rushingYards: 'RUSH', receivingYards: 'REC' };

function trimLeaders(list) {
  return (list ?? [])
    .filter((l) => LEADER_LABELS[l.name])
    .map((l) => {
      const top = l.leaders?.[0];
      return top && { label: LEADER_LABELS[l.name], name: top.athlete?.shortName ?? '', line: top.displayValue ?? '' };
    })
    .filter(Boolean);
}

function trimStandings(standings, teamId) {
  const group = standings?.groups?.find((g) => g.standings?.entries?.some((e) => String(e.id) === String(teamId)));
  if (!group) return null;
  const stat = (e, type) => e.stats?.find((s) => s.type === type || s.name === type);
  return {
    name: (group.header ?? '').replace(/^\d{4}\s+/, '').replace(/\s+Standings$/, ''),
    rows: group.standings.entries.map((e) => ({
      id: String(e.id),
      team: e.link?.match(/\/name\/([a-z0-9]+)\//i)?.[1]?.toUpperCase() ?? e.team,
      record: stat(e, 'total')?.summary ?? stat(e, 'overall')?.displayValue ?? '',
      conf: stat(e, 'vsconf')?.summary ?? null,
      pct: stat(e, 'winpercent')?.displayValue ?? null,
      is_us: String(e.id) === String(teamId),
    })),
  };
}

function trimSituation(summary, comp) {
  const s = summary.situation ?? comp?.situation;
  const plays = summary.drives?.current?.plays ?? [];
  const lastPlay = plays[plays.length - 1];
  const possession = s?.possession ?? comp?.competitors?.find((c) => c.possession)?.id ?? lastPlay?.end?.team?.id ?? null;
  const text = s?.downDistanceText ?? lastPlay?.end?.downDistanceText ?? null;
  if (!text && !s?.lastPlay?.text && !lastPlay?.text) return null;
  return {
    down_distance: text ?? '',
    short_down_distance: s?.shortDownDistanceText ?? lastPlay?.end?.shortDownDistanceText ?? text ?? '',
    possession: possession ? String(possession) : null,
    last_play: s?.lastPlay?.text ?? lastPlay?.text ?? '',
    red_zone: Boolean(s?.isRedZone),
  };
}

// Summary TTL follows the game: live 1 min, pregame 15 min, final 1 hour.
const summaryTtl = (v) => (v.state === 'in' ? 60 : v.state === 'pre' ? 15 * 60 : 60 * 60);

export async function loadSummary(league, eventId, teamId) {
  const cfg = FOOTBALL_LEAGUES[league];
  return cached(`espn:${league}:summary:${eventId}:${teamId}`, summaryTtl, async () => {
    const s = await fetchJson(`${BASE}/${cfg.path}/summary?event=${eventId}`);
    const comp = s.header?.competitions?.[0] ?? {};
    const status = comp.status ?? {};
    const pick = s.pickcenter?.[0];
    const wpLast = s.winprobability?.[s.winprobability.length - 1];
    const weather = s.gameInfo?.weather;
    const injuries = Object.fromEntries((s.injuries ?? []).map((t) => [String(t.team?.id), trimInjuries(t.injuries)]));
    const leaders = Object.fromEntries((s.leaders ?? []).map((t) => [String(t.team?.id), trimLeaders(t.leaders)]));
    const predictor = s.predictor;
    const projection = (id) => {
      if (predictor?.homeTeam?.id === String(id)) return Number(predictor.homeTeam.gameProjection);
      if (predictor?.awayTeam?.id === String(id)) return Number(predictor.awayTeam.gameProjection);
      return null;
    };
    const competitors = (comp.competitors ?? []).map((c) => ({
      ...side(c),
      linescores: (c.linescores ?? []).map((l) => l.displayValue ?? String(l.value ?? '')),
      possession: Boolean(c.possession),
      pregame_win_pct: projection(c.id),
    }));
    return {
      id: String(eventId),
      state: status.type?.state ?? 'pre',
      detail: status.type?.shortDetail ?? status.type?.detail ?? '',
      period: status.period ?? 0,
      clock: status.displayClock ?? '',
      competitors,
      home_win_pct: wpLast?.homeWinPercentage != null ? Math.round(wpLast.homeWinPercentage * 1000) / 10 : null,
      odds: pick ? { details: pick.details ?? '', over_under: pick.overUnder ?? null, provider: pick.provider?.name ?? '' } : null,
      weather: weather ? {
        temp: weather.temperature ?? null,
        precip: weather.precipitation ?? null,
        gust: weather.gust ?? null,
      } : null,
      tv: [...new Set((comp.broadcasts ?? s.broadcasts ?? []).map((b) => b.media?.shortName).filter(Boolean))].join('/'),
      injuries,
      leaders,
      situation: status.type?.state === 'in' ? trimSituation(s, comp) : null,
      standings: trimStandings(s.standings, teamId),
      article: s.article?.headline ?? null,
    };
  });
}

export async function loadNews(league, teamId) {
  const cfg = FOOTBALL_LEAGUES[league];
  return cached(`espn:${league}:news:${teamId}`, 30 * 60, async () => {
    const data = await fetchJson(`${BASE}/${cfg.path}/news?team=${teamId}&limit=15`);
    return pickTeamNews(data.articles, teamId);
  });
}

// ESPN's team news mixes in league-wide pieces (power rankings, uniform
// roundups). Prefer articles tagged with this team and few others.
export function pickTeamNews(articles = [], teamId) {
  const scored = articles
    .filter((a) => a.headline && a.type !== 'Media')
    .map((a) => {
      const teams = (a.categories ?? []).filter((c) => c.type === 'team').map((c) => String(c.teamId ?? c.team?.id));
      const tagged = teams.includes(String(teamId));
      return { a, tagged, teams: teams.length, focused: tagged && teams.length <= 3 };
    });
  // Stories about this team first; then roundups that mention it; only if
  // there is nothing at all, whatever the feed has.
  const focused = scored.filter((x) => x.focused);
  const roundups = scored.filter((x) => !x.focused && x.tagged && x.teams <= 8);
  const list = (focused.length >= 2 ? focused : [...focused, ...roundups]).map((x) => x.a);
  if (!list.length) list.push(...scored.map((x) => x.a));
  const kept = [];
  for (const a of list) {
    if (!kept.some((k) => similar(k.headline, a.headline))) kept.push(a);
  }
  return kept
    .slice(0, 5)
    .map((a) => ({ headline: a.headline, published: a.published ?? a.lastModified ?? null }));
}

// Two headlines about the same story ("Macdonald apologizes to Payton for
// comments" vs "Seahawks' Macdonald apologizes to Broncos' Payton...").
const STOP = new Set(['the', 'a', 'an', 'to', 'for', 'of', 'in', 'on', 'at', 'vs', 'and', 'with', 'as', 'is', 'from', 'by']);
const words = (s) => new Set(s.toLowerCase().replace(/'s\b/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)));

export function similar(a, b) {
  const x = words(a);
  const y = words(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / Math.min(x.size, y.size) >= 0.6;
}
