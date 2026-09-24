// Builds the dashboard payload for an NFL or college football team.
import { FOOTBALL_LEAGUES, loadNews, loadSchedule, loadSummary, loadTeam } from './espn.js';
import { age, countdown, formatShortDate, HOUR, standingsWindow, stripWhen, whenLabel } from './util.js';

// A game is "fresh" (show the final) for this long after kickoff, unless the
// next game is close.
const FINAL_WINDOW = 36 * HOUR;
const GAME_LENGTH = 3.5 * HOUR;

export function pickFocus(events, now) {
  const live = events.find((e) => e.state === 'in');
  if (live) return { mode: 'live', focus: live };
  const done = events.filter((e) => e.completed || e.state === 'post');
  const last = done[done.length - 1];
  const next = events.find((e) => e.state === 'pre' && Date.parse(e.date) + GAME_LENGTH > now);
  if (last && now - Date.parse(last.date) < FINAL_WINDOW && !(next && Date.parse(next.date) - now < 12 * HOUR)) {
    return { mode: 'final', focus: last, next, last };
  }
  if (next) return { mode: 'upcoming', focus: next, next, last };
  if (last) return { mode: 'offseason', focus: last, next: null, last };
  return { mode: 'offseason', focus: null, next: null, last: null };
}

export const us = (event, teamId) => event.competitors.find((c) => c.id === String(teamId));
export const them = (event, teamId) => event.competitors.find((c) => c.id !== String(teamId));

export function outcome(event, teamId) {
  const a = us(event, teamId);
  const b = them(event, teamId);
  if (a?.score == null || b?.score == null) return null;
  if (a.score === b.score) return 'T';
  return a.score > b.score ? 'W' : 'L';
}

function periodLabel(period, clock, state, detail) {
  if (state !== 'in') return detail;
  if (/half/i.test(detail)) return 'Halftime';
  if (/end of/i.test(detail)) return detail.replace(/ Quarter$/, '');
  const name = period <= 4 ? `Q${period}` : period === 5 ? 'OT' : `${period - 4}OT`;
  return `${name} ${clock}`.trim();
}

function oppLabel(opp, homeAway, neutral, ranked) {
  const rank = ranked && opp?.rank ? `#${opp.rank} ` : '';
  return `${neutral ? 'vs' : homeAway === 'away' ? '@' : 'vs'} ${rank}${opp?.abbr ?? 'TBD'}`;
}

// Schedule strip: completed games show the result, upcoming ones the date.
function scheduleStrip(events, teamId, focusId, now, tz, byeWeek) {
  const rows = events.map((e) => {
    const a = us(e, teamId);
    const b = them(e, teamId);
    const res = outcome(e, teamId);
    const date = new Date(e.date);
    return {
      week: e.week_number,
      label: e.week_number && e.season_type !== 'post' && e.season_type !== 3 ? `W${e.week_number}` : formatShortDate(date, tz),
      date: formatShortDate(date, tz),
      opp: b?.abbr ?? 'TBD',
      opp_rank: b?.rank ?? null,
      home_away: e.neutral ? 'vs' : a?.home_away === 'away' ? '@' : 'vs',
      outcome: e.completed ? res : null,
      result: e.completed && res ? `${res} ${a.score}-${b.score}` : e.state === 'in' ? 'LIVE' : stripWhen(date, now, tz, e.time_tbd),
      is_focus: e.id === focusId,
      is_bye: false,
    };
  });
  if (byeWeek) {
    const i = rows.findIndex((r) => r.week && r.week > byeWeek);
    const bye = { week: byeWeek, label: `W${byeWeek}`, date: '', opp: 'BYE', opp_rank: null, home_away: '', outcome: null, result: 'Bye', is_focus: false, is_bye: true };
    if (i === -1) rows.push(bye);
    else rows.splice(i, 0, bye);
  }
  return rows;
}

function weatherLine(w) {
  if (!w || w.temp == null) return null;
  const bits = [`${w.temp}°`];
  if (w.precip) bits.push(`${w.precip}% precip`);
  if (w.gust) bits.push(`gusts ${w.gust} mph`);
  return bits.join(' · ');
}

function situationLine(sit, teamId, abbrs) {
  if (!sit) return null;
  const ours = sit.possession === String(teamId);
  const who = sit.possession ? abbrs[sit.possession] : null;
  return {
    text: sit.down_distance || '',
    possession: who,
    possession_us: ours,
    last_play: sit.last_play,
    red_zone: sit.red_zone,
  };
}

export async function buildFootball({ league, team: teamParam, now = Date.now(), tz }) {
  const cfg = FOOTBALL_LEAGUES[league];
  const team = await loadTeam(league, teamParam);
  const [schedule, news] = await Promise.all([
    loadSchedule(league, team.id),
    loadNews(league, team.id).catch(() => []),
  ]);

  const events = [...schedule.events];
  // The regular-season schedule omits postseason games; team.nextEvent has them.
  if (team.next_event && !events.some((e) => e.id === team.next_event.id)) events.push(team.next_event);
  events.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

  const { mode, focus, next, last } = pickFocus(events, now);
  const summary = focus ? await loadSummary(league, focus.id, team.id).catch(() => null) : null;

  let game = null;
  if (focus) {
    const scoreSource = summary?.competitors?.length ? { ...focus, competitors: summary.competitors } : focus;
    const a = us(scoreSource, team.id) ?? us(focus, team.id);
    const b = them(scoreSource, team.id) ?? them(focus, team.id);
    const state = summary?.state ?? focus.state;
    const date = new Date(focus.date);
    const res = state === 'post' ? outcome(scoreSource, team.id) : null;
    const abbrs = Object.fromEntries(scoreSource.competitors.map((c) => [c.id, c.abbr]));
    const homeWin = summary?.home_win_pct;
    let winPct = null;
    if (state === 'in' && homeWin != null) winPct = Math.round(a.home_away === 'home' ? homeWin : 100 - homeWin);
    else if (state === 'pre' && a?.pregame_win_pct != null) winPct = Math.round(a.pregame_win_pct);

    const periods = Math.max(a?.linescores?.length ?? 0, b?.linescores?.length ?? 0);
    game = {
      id: focus.id,
      label: [focus.week, focus.note].filter(Boolean).join(' · '),
      when: whenLabel(date, now, tz, { timeTbd: focus.time_tbd }),
      countdown: state === 'pre' ? countdown(date - now) : null,
      home_away: focus.neutral ? 'vs' : a?.home_away === 'away' ? '@' : 'vs',
      opp_label: oppLabel(b, a?.home_away, focus.neutral, cfg.ranked),
      us: a,
      them: b,
      state,
      status: state === 'in'
        ? periodLabel(summary?.period, summary?.clock, state, summary?.detail ?? focus.detail)
        : state === 'post' ? (summary?.detail || focus.detail || 'Final') : whenLabel(date, now, tz, { timeTbd: focus.time_tbd }),
      result: res,
      tv: summary?.tv || focus.tv,
      venue: focus.venue,
      city: focus.city,
      odds: summary?.odds?.details ? [summary.odds.details, summary.odds.over_under ? `O/U ${summary.odds.over_under}` : null].filter(Boolean).join(' · ') : null,
      win_pct: winPct,
      weather: state === 'pre' ? weatherLine(summary?.weather) : null,
      situation: state === 'in' ? situationLine(summary?.situation, team.id, abbrs) : null,
      linescore: periods > 0 && state !== 'pre' ? {
        headers: [...Array.from({ length: periods }, (_, i) => (i < 4 ? String(i + 1) : 'OT')), 'T'],
        us: [...a.linescores, a.score],
        them: [...b.linescores, b.score],
      } : null,
      leaders: summary?.leaders?.[team.id] ?? [],
      opp_leaders: summary?.leaders?.[b?.id] ?? [],
      leader_pairs: leaderPairs(summary?.leaders?.[team.id], summary?.leaders?.[b?.id]),
      article: summary?.article ?? null,
    };
  }

  const nextBrief = (e) => e && {
    when: whenLabel(new Date(e.date), now, tz, { timeTbd: e.time_tbd }),
    countdown: countdown(Date.parse(e.date) - now),
    opp_label: oppLabel(them(e, team.id), us(e, team.id)?.home_away, e.neutral, cfg.ranked),
    tv: e.tv,
  };
  const lastBrief = (e) => {
    if (!e) return null;
    const res = outcome(e, team.id);
    const a = us(e, team.id);
    const b = them(e, team.id);
    return { result: res, score: `${a?.score ?? ''}-${b?.score ?? ''}`, opp_label: oppLabel(b, a?.home_away, e.neutral, cfg.ranked), date: formatShortDate(new Date(e.date), tz) };
  };

  const results = events.filter((e) => e.completed).map((e) => outcome(e, team.id)).filter(Boolean);
  const injuries = summary?.injuries?.[team.id] ?? [];
  const oppInjuries = game ? summary?.injuries?.[game.them?.id] ?? [] : [];

  const stats = [];
  if (cfg.ranked && (team.rank || game?.us?.rank)) stats.push({ label: 'AP', value: `#${team.rank ?? game.us.rank}` });
  if (team.playoff_seed && !cfg.ranked) stats.push({ label: 'Seed', value: String(team.playoff_seed) });
  if (team.point_diff != null) stats.push({ label: 'Diff', value: team.point_diff > 0 ? `+${team.point_diff}` : String(team.point_diff) });
  if (team.home_record) stats.push({ label: 'Home', value: team.home_record });
  if (team.road_record) stats.push({ label: 'Road', value: team.road_record });
  const conf = summary?.standings?.rows?.find((r) => r.is_us)?.conf;
  if (conf) stats.push({ label: 'Conf', value: conf });

  const byeNow = league === 'nfl' && schedule.bye_week && next?.week_number && next.week_number > schedule.bye_week
    && (!last?.week_number || last.week_number < schedule.bye_week);

  return {
    sport: 'football',
    league: cfg.label,
    league_key: league,
    mode,
    is_live: mode === 'live',
    is_upcoming: mode === 'upcoming',
    is_final: mode === 'final' || mode === 'offseason',
    is_offseason: mode === 'offseason',
    team: {
      id: team.id,
      abbr: team.abbr,
      name: team.name,
      short: team.short,
      logo: team.logo,
      record: team.record,
      standing: team.standing,
      rank: team.rank ?? game?.us?.rank ?? null,
      streak: team.streak ? `${team.streak > 0 ? 'W' : 'L'}${Math.abs(team.streak)}` : null,
    },
    headline: headline(mode, game, team, byeNow),
    game,
    next_game: mode !== 'upcoming' ? nextBrief(next) : null,
    last_game: mode === 'upcoming' ? lastBrief(last) : null,
    schedule: scheduleStrip(events, team.id, focus?.id, now, tz, league === 'nfl' ? schedule.bye_week : null),
    form: results.slice(-5).join(''),
    standings: summary?.standings ? { ...summary.standings, rows: standingsWindow(summary.standings.rows, 5) } : null,
    stats,
    injuries: injuries.slice(0, 8),
    opp_injuries: oppInjuries.slice(0, 5),
    news: news.map((n) => ({ headline: n.headline, age: n.published ? age(Date.parse(n.published), now) : '' })),
    alerts: byeNow ? ['Bye week'] : [],
  };
}

// Our leader and theirs, category by category, for a side-by-side table.
function leaderPairs(ours = [], theirs = []) {
  return ['PASS', 'RUSH', 'REC']
    .map((label) => ({ label, us: ours.find((l) => l.label === label) ?? null, them: theirs.find((l) => l.label === label) ?? null }))
    .filter((p) => p.us || p.them);
}

function headline(mode, game, team, byeNow) {
  if (!game) return `${team.name} · ${team.record}`;
  const score = `${game.us?.abbr} ${game.us?.score ?? 0}, ${game.them?.abbr} ${game.them?.score ?? 0}`;
  if (mode === 'live') return `${score} · ${game.status}`;
  if (mode === 'final' || mode === 'offseason') {
    const verb = game.result === 'W' ? 'Won' : game.result === 'L' ? 'Lost' : 'Tied';
    return `${verb} ${game.us?.score}-${game.them?.score} ${game.opp_label}`;
  }
  return `${byeNow ? 'Bye week · next ' : ''}${game.opp_label} · ${game.when}`;
}
