// MLB, from the official MLB Stats API (statsapi.mlb.com). News comes from
// ESPN, since the Stats API has none.
import { pickTeamNews } from './espn.js';
import {
  addDays, age, cached, countdown, dayDiff, fetchJson, formatShortDate, formatWeekday, HOUR, isoDate, ordinal, stripWhen, whenLabel,
} from './util.js';

const API = 'https://statsapi.mlb.com/api/v1';
const ESPN_NEWS = 'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/news';

// ESPN abbreviations that differ from MLB's.
const ESPN_ABBR = { AZ: 'ari', CWS: 'chw', ATH: 'oak' };

const DIVISIONS = { 200: 'AL West', 201: 'AL East', 202: 'AL Central', 203: 'NL West', 204: 'NL East', 205: 'NL Central' };

const espnAbbr = (abbr) => ESPN_ABBR[abbr] ?? String(abbr).toLowerCase();

// ESPN's PNG logos: they render reliably on TRMNL (the MLB SVGs are huge).
export const logoUrl = (abbr) => `https://a.espncdn.com/i/teamlogos/mlb/500/${espnAbbr(abbr)}.png`;

export async function resolveTeam(param, season) {
  const teams = await cached(`mlb:teams:${season}`, 24 * 3600, async () => {
    const data = await fetchJson(`${API}/teams?sportId=1&season=${season}`);
    return data.teams.map((t) => ({
      id: t.id,
      abbr: t.abbreviation,
      name: t.name,
      club: t.clubName ?? t.teamName,
      location: t.locationName,
      team_code: t.teamCode,
      league_id: t.league?.id,
      division_id: t.division?.id,
    }));
  });
  const p = String(param).toLowerCase();
  const team = teams.find((t) => String(t.id) === p || t.abbr.toLowerCase() === p || t.team_code === p
    || t.club.toLowerCase() === p || t.name.toLowerCase() === p);
  if (!team) throw Object.assign(new Error(`Unknown MLB team "${param}"`), { status: 404 });
  return team;
}

function tvFor(game, homeAway) {
  const tv = (game.broadcasts ?? []).filter((b) => b.type === 'TV');
  const national = tv.filter((b) => b.isNational);
  const ours = (national.length ? national : tv.filter((b) => b.homeAway === homeAway));
  return [...new Set(ours.map((b) => b.callSign || b.name))].join('/');
}

export function trimGame(g, teamId) {
  const home = g.teams.home;
  const away = g.teams.away;
  const ourSide = home.team.id === teamId ? 'home' : 'away';
  const ls = g.linescore;
  const side = (t, homeAway) => ({
    id: t.team.id,
    abbr: t.team.abbreviation ?? '',
    name: t.team.name,
    short: t.team.clubName ?? t.team.teamName ?? t.team.name,
    home_away: homeAway,
    score: t.score ?? null,
    winner: t.isWinner ?? null,
    record: t.leagueRecord ? `${t.leagueRecord.wins}-${t.leagueRecord.losses}` : null,
    probable: t.probablePitcher ? { id: t.probablePitcher.id, name: t.probablePitcher.fullName } : null,
    logo: logoUrl(t.team.abbreviation),
    hits: ls?.teams?.[homeAway]?.hits ?? null,
    errors: ls?.teams?.[homeAway]?.errors ?? null,
  });
  const coded = g.status.codedGameState;
  return {
    pk: g.gamePk,
    date: g.gameDate,
    official_date: g.officialDate,
    state: g.status.abstractGameState === 'Live' ? 'in' : g.status.abstractGameState === 'Final' ? 'post' : 'pre',
    detailed: g.status.detailedState,
    postponed: coded === 'D' || /postponed|suspended|cancelled/i.test(g.status.detailedState ?? ''),
    time_tbd: Boolean(g.status.startTimeTBD),
    game_type: g.gameType,
    double_header: g.doubleHeader !== 'N' ? g.gameNumber : null,
    series: g.seriesStatus?.description ?? (g.gameType === 'R' ? 'Regular Season' : ''),
    series_status: g.seriesStatus?.result ?? g.seriesStatus?.shortDescription ?? null,
    series_game: g.seriesGameNumber ?? null,
    games_in_series: g.gamesInSeries ?? null,
    venue: g.venue?.name ?? '',
    our_side: ourSide,
    home: side(home, 'home'),
    away: side(away, 'away'),
    tv: tvFor(g, ourSide),
    weather: g.weather?.temp ? { condition: g.weather.condition, temp: g.weather.temp, wind: g.weather.wind } : null,
    decisions: g.decisions ? {
      winner: g.decisions.winner?.fullName ?? null,
      loser: g.decisions.loser?.fullName ?? null,
      save: g.decisions.save?.fullName ?? null,
    } : null,
    linescore: ls ? {
      inning: ls.currentInning ?? null,
      inning_ordinal: ls.currentInningOrdinal ?? null,
      half: ls.inningState ?? ls.inningHalf ?? null,
      scheduled: ls.scheduledInnings ?? 9,
      innings: (ls.innings ?? []).map((i) => ({ num: i.num, home: i.home?.runs ?? null, away: i.away?.runs ?? null })),
      balls: ls.balls ?? 0,
      strikes: ls.strikes ?? 0,
      outs: ls.outs ?? 0,
      first: Boolean(ls.offense?.first),
      second: Boolean(ls.offense?.second),
      third: Boolean(ls.offense?.third),
      batter: ls.offense?.batter?.fullName ?? null,
      pitcher: ls.defense?.pitcher?.fullName ?? null,
      batting_team: ls.offense?.team?.id ?? null,
    } : null,
  };
}

export function mlbScheduleTtl(games, now = Date.now()) {
  if (games.some((g) => g.state === 'in')) return 45;
  const soon = games.some((g) => g.state === 'pre' && Date.parse(g.date) - now < HOUR && Date.parse(g.date) + 5 * HOUR > now);
  return soon ? 120 : 20 * 60;
}

async function loadSchedule(team, now, tz) {
  const start = isoDate(addDays(new Date(now), -12), tz);
  const end = isoDate(addDays(new Date(now), 12), tz);
  return cached(`mlb:schedule:${team.id}:${start}`, (v) => mlbScheduleTtl(v, now), async () => {
    const hydrate = 'probablePitcher,linescore,team,broadcasts(all),decisions,weather,seriesStatus';
    const data = await fetchJson(`${API}/schedule?sportId=1&teamId=${team.id}&startDate=${start}&endDate=${end}&hydrate=${hydrate}`);
    return (data.dates ?? []).flatMap((d) => d.games).map((g) => trimGame(g, team.id));
  });
}

async function loadStandings(team, season) {
  return cached(`mlb:standings:${season}:${team.league_id}`, 20 * 60, async () => {
    const data = await fetchJson(`${API}/standings?leagueId=${team.league_id}&season=${season}&standingsTypes=regularSeason&hydrate=team`);
    return (data.records ?? []).map((div) => ({
      division_id: div.division?.id,
      name: DIVISIONS[div.division?.id] ?? div.division?.nameShort ?? div.division?.name ?? '',
      teams: div.teamRecords.map((t) => ({
        id: t.team.id,
        abbr: t.team.abbreviation ?? t.team.name,
        club: t.team.clubName ?? t.team.teamName ?? t.team.name,
        wins: t.wins,
        losses: t.losses,
        pct: t.winningPercentage,
        gb: t.gamesBack,
        wc_gb: t.wildCardGamesBack ?? null,
        wc_rank: t.wildCardRank ? Number(t.wildCardRank) : null,
        division_rank: Number(t.divisionRank),
        division_leader: Boolean(t.divisionLeader),
        streak: t.streak?.streakCode ?? '',
        last_ten: (t.records?.splitRecords ?? []).find((r) => r.type === 'lastTen'),
        run_diff: t.runDifferential ?? null,
        magic: t.magicNumber ?? null,
        elim: t.eliminationNumber ?? null,
        wc_elim: t.wildCardEliminationNumber ?? null,
        clinched: t.clinched ? (t.clinchIndicator ?? 'x') : null,
        eliminated: t.eliminationNumber === 'E' && (t.wildCardEliminationNumber === 'E' || !t.hasWildcard),
      })),
    }));
  });
}

async function loadPitchers(ids, season) {
  const list = ids.filter(Boolean);
  if (!list.length) return {};
  return cached(`mlb:pitchers:${season}:${list.sort().join(',')}`, 6 * 3600, async () => {
    const data = await fetchJson(`${API}/people?personIds=${list.join(',')}&hydrate=stats(group=[pitching],type=[season],season=${season})`);
    return Object.fromEntries((data.people ?? []).map((p) => {
      const s = p.stats?.[0]?.splits?.[0]?.stat;
      return [p.id, s ? { line: `${s.wins}-${s.losses}, ${s.era} ERA`, hand: p.pitchHand?.code ?? null } : { line: '', hand: p.pitchHand?.code ?? null }];
    }));
  });
}

async function loadInjuries(team) {
  return cached(`mlb:il:${team.id}`, 3 * 3600, async () => {
    const data = await fetchJson(`${API}/teams/${team.id}/roster?rosterType=40Man`);
    return (data.roster ?? [])
      .filter((p) => /^D\d+$/.test(p.status?.code ?? ''))
      .map((p) => ({
        name: shortName(p.person.fullName),
        pos: p.position?.abbreviation ?? '',
        status: `IL${p.status.code.slice(1)}`,
        status_full: p.status.description,
        detail: '',
      }))
      .sort((a, b) => Number(a.status.slice(2)) - Number(b.status.slice(2)));
  });
}

const LEADER_CATS = [
  ['homeRuns', 'hitting', 'HR'],
  ['battingAverage', 'hitting', 'AVG'],
  ['runsBattedIn', 'hitting', 'RBI'],
  ['earnedRunAverage', 'pitching', 'ERA'],
  ['strikeouts', 'pitching', 'K'],
  ['saves', 'pitching', 'SV'],
];

async function loadLeaders(team, season) {
  return cached(`mlb:leaders:${team.id}:${season}`, 6 * 3600, async () => {
    const cats = LEADER_CATS.map((c) => c[0]).join(',');
    const data = await fetchJson(`${API}/teams/${team.id}/leaders?leaderCategories=${cats}&season=${season}&limit=1`);
    return LEADER_CATS.map(([cat, group, label]) => {
      const entry = (data.teamLeaders ?? []).find((l) => l.leaderCategory === cat && l.statGroup === group);
      const top = entry?.leaders?.[0];
      return top && { label, name: shortName(top.person.fullName), value: top.value };
    }).filter(Boolean);
  });
}

async function loadNews(team) {
  return cached(`mlb:news:${team.id}`, 30 * 60, async () => {
    const data = await fetchJson(`${ESPN_NEWS}?team=${espnAbbr(team.abbr)}&limit=15`);
    // ESPN tags MLB teams with its own ids; match on the team name instead.
    const tagged = (data.articles ?? []).map((a) => {
      const cats = (a.categories ?? []).filter((c) => c.type === 'team');
      const ours = cats.find((c) => (c.description ?? '').includes(team.club));
      return { ...a, categories: cats.map((c) => ({ ...c, teamId: c === ours ? 'us' : c.teamId })) };
    });
    return pickTeamNews(tagged, 'us');
  });
}

export const shortName = (full = '') => {
  const parts = full.split(' ');
  if (parts.length < 2) return full;
  const suffix = /^(jr\.?|sr\.?|ii|iii|iv)$/i.test(parts[parts.length - 1]) ? ` ${parts.pop()}` : '';
  return `${parts[0][0]}. ${parts.slice(1).join(' ')}${suffix}`;
};

export function pickMlbFocus(games, now, tz) {
  const live = games.find((g) => g.state === 'in');
  if (live) return { mode: 'live', focus: live };
  const done = games.filter((g) => g.state === 'post' && !g.postponed);
  const last = done[done.length - 1];
  const next = games.find((g) => g.state === 'pre' && !g.postponed && Date.parse(g.date) + 4 * HOUR > now);
  // Show last night's final until the morning of the next game day or
  // two hours before first pitch, whichever comes first.
  if (last) {
    const sinceEnd = now - (Date.parse(last.date) + 3 * HOUR);
    const nextSoon = next && Date.parse(next.date) - now < 2 * HOUR;
    const sameDay = dayDiff(new Date(Date.parse(last.date)), new Date(now), tz) === 0;
    if (!nextSoon && (sameDay || sinceEnd < 12 * HOUR)) return { mode: 'final', focus: last, next, last };
  }
  if (next) return { mode: 'upcoming', focus: next, next, last };
  if (last) return { mode: 'offseason', focus: last, next: null, last };
  return { mode: 'offseason', focus: null, next: null, last: null };
}

const gameUs = (g) => g[g.our_side];
const gameThem = (g) => g[g.our_side === 'home' ? 'away' : 'home'];
const mlbOutcome = (g) => {
  if (g.state !== 'post' || g.postponed) return null;
  const a = gameUs(g).score;
  const b = gameThem(g).score;
  if (a == null || b == null) return null;
  return a > b ? 'W' : a < b ? 'L' : 'T';
};
const vsLabel = (g) => `${g.our_side === 'home' ? 'vs' : '@'} ${gameThem(g).abbr}`;

function inningLabel(ls) {
  if (!ls?.inning) return '';
  const half = /top/i.test(ls.half) ? 'Top' : /bot/i.test(ls.half) ? 'Bot' : /mid/i.test(ls.half) ? 'Mid' : /end/i.test(ls.half) ? 'End' : ls.half;
  return `${half} ${ls.inning_ordinal ?? ordinal(ls.inning)}`;
}

function seriesLabel(g) {
  if (g.game_type === 'R') {
    return g.series_game && g.games_in_series ? `Game ${g.series_game} of ${g.games_in_series}` : '';
  }
  return [g.series, g.series_status].filter(Boolean).join(' · ');
}

export async function buildMlb({ team: teamParam, now = Date.now(), tz }) {
  const season = new Date(now).getUTCFullYear();
  const team = await resolveTeam(teamParam, season);
  const [games, standings, injuries, leaders, news] = await Promise.all([
    loadSchedule(team, now, tz),
    loadStandings(team, season).catch(() => []),
    loadInjuries(team).catch(() => []),
    loadLeaders(team, season).catch(() => []),
    loadNews(team).catch(() => []),
  ]);
  games.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

  const { mode, focus, next, last } = pickMlbFocus(games, now, tz);
  const pitchers = focus?.state === 'pre'
    ? await loadPitchers([focus.home.probable?.id, focus.away.probable?.id], season).catch(() => ({}))
    : {};

  const division = standings.find((d) => d.division_id === team.division_id);
  const me = division?.teams.find((t) => t.id === team.id);

  let game = null;
  if (focus) {
    const a = gameUs(focus);
    const b = gameThem(focus);
    const date = new Date(focus.date);
    const ls = focus.linescore;
    const probable = (s) => s.probable && { name: shortName(s.probable.name), line: pitchers[s.probable.id]?.line ?? '', hand: pitchers[s.probable.id]?.hand ?? null };
    const innings = Math.max(ls?.scheduled ?? 9, ls?.innings?.length ?? 0);
    game = {
      id: String(focus.pk),
      label: seriesLabel(focus) + (focus.double_header ? ` · DH game ${focus.double_header}` : ''),
      when: whenLabel(date, now, tz, { timeTbd: focus.time_tbd }),
      countdown: focus.state === 'pre' ? countdown(date - now) : null,
      home_away: focus.our_side === 'home' ? 'vs' : '@',
      opp_label: vsLabel(focus),
      us: { ...a, rank: null, probable: probable(a) },
      them: { ...b, rank: null, probable: probable(b) },
      state: focus.state,
      status: focus.state === 'in' ? inningLabel(ls) : focus.state === 'post'
        ? (focus.postponed ? focus.detailed : (ls?.innings?.length > (ls?.scheduled ?? 9) ? `Final/${ls.innings.length}` : 'Final'))
        : whenLabel(date, now, tz, { timeTbd: focus.time_tbd }),
      result: mlbOutcome(focus),
      tv: focus.tv,
      venue: focus.venue,
      city: '',
      odds: null,
      win_pct: null,
      weather: focus.weather ? `${focus.weather.temp}° ${focus.weather.condition}${focus.weather.wind ? ` · wind ${focus.weather.wind}` : ''}` : null,
      bases: focus.state === 'in' && ls ? {
        first: ls.first, second: ls.second, third: ls.third,
        balls: ls.balls, strikes: ls.strikes, outs: ls.outs,
        // Between half-innings the count and outs are leftovers; hide them.
        count: /mid|end/i.test(ls.half ?? '') ? null : `${ls.balls}-${ls.strikes}`,
        batter: ls.batter ? shortName(ls.batter) : null,
        pitcher: ls.pitcher ? shortName(ls.pitcher) : null,
        us_batting: ls.batting_team === team.id,
      } : null,
      linescore: ls?.innings?.length && focus.state !== 'pre' ? {
        headers: [...Array.from({ length: innings }, (_, i) => String(i + 1)), 'R', 'H', 'E'],
        us: [...Array.from({ length: innings }, (_, i) => ls.innings[i]?.[focus.our_side] ?? ''), a.score, a.hits, a.errors],
        them: [...Array.from({ length: innings }, (_, i) => ls.innings[i]?.[focus.our_side === 'home' ? 'away' : 'home'] ?? ''), b.score, b.hits, b.errors],
      } : null,
      decisions: focus.state === 'post' && focus.decisions ? [
        focus.decisions.winner && { label: 'W', name: shortName(focus.decisions.winner) },
        focus.decisions.loser && { label: 'L', name: shortName(focus.decisions.loser) },
        focus.decisions.save && { label: 'S', name: shortName(focus.decisions.save) },
      ].filter(Boolean) : [],
      leaders: [],
      opp_leaders: [],
      leader_pairs: [],
      article: null,
    };
  }

  const nextBrief = (g) => g && {
    when: whenLabel(new Date(g.date), now, tz, { timeTbd: g.time_tbd }),
    countdown: countdown(Date.parse(g.date) - now),
    opp_label: vsLabel(g),
    tv: g.tv,
    probables: [gameUs(g).probable?.name, gameThem(g).probable?.name].every(Boolean)
      ? `${shortName(gameUs(g).probable.name)} vs ${shortName(gameThem(g).probable.name)}` : null,
  };
  const lastBrief = (g) => g && {
    result: mlbOutcome(g),
    score: `${gameUs(g).score}-${gameThem(g).score}`,
    opp_label: vsLabel(g),
    date: formatShortDate(new Date(g.date), tz),
  };

  const recent = games.filter((g) => g.state === 'post' && !g.postponed);
  const upcoming = games.filter((g) => g.state !== 'post' || g.postponed);
  const strip = [...recent.slice(-5), ...upcoming.slice(0, 5)].map((g) => {
    const res = mlbOutcome(g);
    return {
      label: formatWeekday(new Date(g.date), tz),
      date: formatShortDate(new Date(g.date), tz),
      opp: gameThem(g).abbr,
      opp_rank: null,
      home_away: g.our_side === 'home' ? 'vs' : '@',
      outcome: res,
      result: g.postponed ? 'PPD' : res ? `${res} ${gameUs(g).score}-${gameThem(g).score}` : g.state === 'in' ? 'LIVE'
        : stripWhen(new Date(g.date), now, tz, g.time_tbd),
      is_focus: focus && g.pk === focus.pk,
      is_bye: false,
    };
  });

  const stats = [];
  const alerts = [];
  if (me) {
    if (me.last_ten) stats.push({ label: 'L10', value: `${me.last_ten.wins}-${me.last_ten.losses}` });
    if (me.run_diff != null) stats.push({ label: 'Run diff', value: me.run_diff > 0 ? `+${me.run_diff}` : String(me.run_diff) });
    if (me.division_leader) {
      if (me.magic && me.magic !== '-' && !me.clinched) stats.push({ label: 'Magic #', value: String(me.magic) });
    } else if (me.wc_gb != null) {
      const wc = me.wc_rank && me.wc_rank <= 3 ? `WC${me.wc_rank}` : me.wc_gb === '-' ? 'WC' : `${me.wc_gb} GB`;
      stats.push({ label: 'Wild card', value: wc });
    }
    // Postseason elimination number: the larger of the division and
    // wild-card numbers still alive (both must hit zero to be out).
    const alive = [me.elim, me.wc_elim].filter((n) => n && /^\d+$/.test(String(n))).map(Number);
    if (!me.clinched && !me.division_leader && alive.length) {
      stats.push({ label: 'Elim #', value: String(Math.max(...alive)) });
    }
    if (me.clinched) alerts.push(me.clinched === 'z' || me.clinched === 'y' ? 'Clinched division' : 'Clinched playoff spot');
    else if (me.eliminated) alerts.push('Eliminated from postseason');
  }

  // Wild-card race in our league: the three spots plus the chasers closest to them.
  const leagueTeams = standings.flatMap((d) => d.teams).filter((t) => t.wc_rank);
  leagueTeams.sort((a, b) => a.wc_rank - b.wc_rank);
  const wildCard = leagueTeams.slice(0, 5).map((t) => ({ team: t.abbr, record: `${t.wins}-${t.losses}`, gb: t.wc_gb, is_us: t.id === team.id }));
  if (me?.wc_rank > 5) wildCard.push({ team: me.abbr, record: `${me.wins}-${me.losses}`, gb: me.wc_gb, is_us: true });

  const results = recent.map(mlbOutcome).filter(Boolean);
  const record = me ? `${me.wins}-${me.losses}` : (focus ? gameUs(focus).record : '');
  const standing = me ? `${ordinal(me.division_rank)} in ${division.name}` : '';

  return {
    sport: 'baseball',
    league: 'MLB',
    league_key: 'mlb',
    mode,
    is_live: mode === 'live',
    is_upcoming: mode === 'upcoming',
    is_final: mode === 'final' || mode === 'offseason',
    is_offseason: mode === 'offseason',
    team: {
      id: String(team.id),
      abbr: team.abbr,
      name: team.name,
      short: team.club,
      logo: logoUrl(team.abbr),
      record,
      standing,
      rank: null,
      streak: me?.streak || null,
    },
    headline: mlbHeadline(mode, game),
    game,
    next_game: mode !== 'upcoming' ? nextBrief(next) : null,
    last_game: mode === 'upcoming' ? lastBrief(last) : null,
    schedule: strip,
    form: results.slice(-5).join(''),
    standings: division ? {
      name: division.name,
      rows: division.teams.map((t) => ({
        id: String(t.id), team: t.abbr, record: `${t.wins}-${t.losses}`, gb: t.gb, is_us: t.id === team.id,
        clinched: t.clinched, conf: null, pct: t.pct,
      })),
    } : null,
    wild_card: wildCard,
    stats,
    leaders,
    injuries: injuries.slice(0, 8),
    opp_injuries: [],
    news: news.map((n) => ({ headline: n.headline, age: n.published ? age(Date.parse(n.published), now) : '' })),
    alerts,
  };
}

function mlbHeadline(mode, game) {
  if (!game) return 'No games scheduled';
  if (mode === 'live') return `${game.us.abbr} ${game.us.score ?? 0}, ${game.them.abbr} ${game.them.score ?? 0} · ${game.status}`;
  if (mode === 'final' || mode === 'offseason') {
    if (game.result == null) return `${game.status} ${game.opp_label}`;
    return `${game.result === 'W' ? 'Won' : 'Lost'} ${game.us.score}-${game.them.score} ${game.opp_label}`;
  }
  return `${game.opp_label} · ${game.when}`;
}

