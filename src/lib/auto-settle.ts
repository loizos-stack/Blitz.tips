import "server-only";
import { prisma } from "@/lib/prisma";
import { notifyPickSettled } from "@/lib/notifications";
import { oddsApiKey } from "@/lib/odds-api";
import { ESPN_PREFIX, getEspnFinals, isEspnSourced } from "@/lib/espn-odds";
import { parseMatchupSides } from "@/lib/utils";
import { mapWithConcurrency } from "@/lib/concurrency";
import {
  getFinalPeriodScores,
  getPlayerStats,
  livePairKey,
  fighterKey,
  type PeriodScores,
  type StatLine,
} from "@/lib/espn-scores";
import type { PickResult, PickSport } from "@prisma/client";

const API_BASE = process.env.ODDS_API_BASE ?? "https://api.the-odds-api.com/v4";

// The Odds API's /scores endpoint covers at most the last 3 days; older
// unsettled picks stay for manual grading.
const DAYS_FROM = 3;

/** How many league score requests are in flight at once. See the fetch loop. */
const SCORES_CONCURRENCY = 6;

/** How many ESPN requests are in flight at once. Free endpoint, same courtesy. */
const ESPN_CONCURRENCY = 6;

/**
 * How many picks are announced at once, and for how long in total.
 *
 * Each announcement is several database reads plus a push, Telegram and
 * Discord send, and they used to run one pick at a time BETWEEN the grades.
 * Six at a time, after every grade is committed, and abandoned at the budget:
 * a dropped notification is recoverable and a dropped grade is not, so when
 * there is not enough time for both, this is the half that gives way.
 */
const NOTIFY_CONCURRENCY = 6;
const NOTIFY_BUDGET_MS = 12_000;

/**
 * How long any one upstream request may take before it is abandoned.
 *
 * None of these fetches had a deadline, which is how a single unresponsive
 * league took the whole sweep down on 2026-11-29: the route's own 60s cap
 * fired first, so the function was killed and NOTHING was graded — not even
 * the dozens of picks whose scores had already come back. A request that hangs
 * should cost its own league's picks a run, not every pick's.
 *
 * Eight seconds is far outside normal: a healthy sweep finishes end to end in
 * six to eleven. It only bites on a request that is already lost.
 *
 * In a route handler a signal costs nothing. Next's fetch memoization is what
 * a signal opts out of, and memoization does not apply here — route handlers
 * are not part of the component tree. The `next: { revalidate }` Data Cache on
 * the ESPN helpers is a separate mechanism and is unaffected.
 */
const FETCH_TIMEOUT_MS = 8_000;

/**
 * The wall-clock budget for all upstream fetching, under the route's 60s cap.
 *
 * Per-request timeouts alone do not bound the total: forty leagues six at a
 * time is seven waves, and seven waves of eight seconds is still over the cap.
 * So the phases also share a deadline, and work not started by then is
 * abandoned with an error on the report rather than started and killed.
 *
 * The point is that the sweep RETURNS. A 200 saying "three leagues timed out"
 * grades everything else and tells you what it missed; a 504 grades nothing
 * and tells you nothing. The sweep is idempotent, so whatever is missed is
 * picked up by the next run.
 */
const FETCH_BUDGET_MS = 40_000;

/** Request init shared by every upstream call in the sweep. */
function withTimeout(init: RequestInit = {}): RequestInit {
  return { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) };
}

interface ScoreEntry {
  id: string;
  completed: boolean;
  home_team: string;
  away_team: string;
  scores: { name: string; score: string }[] | null;
}

interface FinalScore {
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
}

/**
 * Grade one pick against a final score. Returns null when the selection can't
 * be interpreted confidently — never guess a result on the record.
 */
export function gradePick(
  pick: { betType: string; selection: string; sport?: PickSport },
  score: FinalScore
): PickResult | null {
  const { homeTeam, awayTeam, homeScore, awayScore } = score;

  // Soccer's moneyline is three-way: home, draw, away are three separate
  // selections at three prices. That changes what a level score means, in two
  // ways the two-way logic below gets wrong — see both notes.
  const threeWay = pick.sport === "SOCCER";

  // "Draw ML" — a real selection in a three-way market, and one the team-name
  // matching below can never resolve, so it used to stay pending forever.
  if (pick.betType === "MONEYLINE" && /^draw\b/i.test(pick.selection.trim())) {
    return homeScore === awayScore ? "WIN" : "LOSS";
  }

  if (pick.betType === "TOTAL") {
    const m = pick.selection.match(/^(Over|Under)\s+(\d+(?:\.\d+)?)/i);
    if (!m) return null;
    const line = parseFloat(m[2]);
    const total = homeScore + awayScore;
    if (total === line) return "PUSH";
    const overHit = total > line;
    return m[1].toLowerCase() === "over" ? (overHit ? "WIN" : "LOSS") : overHit ? "LOSS" : "WIN";
  }

  // MONEYLINE ("Team ML") and SPREAD ("Team +/-X") both start with a team name.
  const side = pick.selection.startsWith(homeTeam)
    ? "home"
    : pick.selection.startsWith(awayTeam)
      ? "away"
      : null;
  if (!side) return null;
  const own = side === "home" ? homeScore : awayScore;
  const opp = side === "home" ? awayScore : homeScore;

  if (pick.betType === "MONEYLINE") {
    // A level score pushes a two-way moneyline — there was no third option to
    // take. In soccer there was: backing a team and watching it draw is a
    // LOSS, and grading it a push silently refunded a losing bet on the record
    // of every handicapper who had one.
    if (own === opp) return threeWay ? "LOSS" : "PUSH";
    return own > opp ? "WIN" : "LOSS";
  }

  if (pick.betType === "SPREAD") {
    const m = pick.selection.match(/([+-]\d+(?:\.\d+)?)\s*$/);
    if (!m) return null;
    const margin = own + parseFloat(m[1]) - opp;
    if (margin === 0) return "PUSH";
    return margin > 0 ? "WIN" : "LOSS";
  }

  return null;
}

// --- Period / half market grading -------------------------------------------

// Which periods (0-indexed) each market key covers. Undefined = not a period
// market. Halves are derived from quarters for the 4-quarter sports.
const PERIOD_SPANS: Record<string, number[]> = {
  h2h_q1: [0], spreads_q1: [0], totals_q1: [0],
  h2h_p1: [0], spreads_p1: [0], totals_p1: [0],
  h2h_h1: [0, 1], spreads_h1: [0, 1], totals_h1: [0, 1],
  h2h_1st_5_innings: [0, 1, 2, 3, 4],
  spreads_1st_5_innings: [0, 1, 2, 3, 4],
  totals_1st_5_innings: [0, 1, 2, 3, 4],
};

/** True when this market is graded from period scores rather than the final. */
export function isPeriodMarket(marketKey: string | null | undefined): boolean {
  return Boolean(marketKey && marketKey in PERIOD_SPANS);
}

function sumPeriods(line: number[], span: number[]): number | null {
  // Every period in the span must exist, or we can't grade it confidently.
  if (span.some((i) => i >= line.length)) return null;
  return span.reduce((total, i) => total + line[i], 0);
}

/**
 * Grade a period/half pick from ESPN's per-period linescores. Uses the pick's
 * structured fields (marketKey / side / linePoint) rather than parsing the
 * display string. Returns null whenever the result isn't certain — a pick we
 * can't grade confidently is left for manual settlement.
 */
export function gradePeriodPick(
  pick: { marketKey: string | null; side: string | null; linePoint: number | null },
  scores: { home: number[]; away: number[] },
  homeTeam: string,
  awayTeam: string
): PickResult | null {
  const { marketKey, side, linePoint } = pick;
  const span = marketKey ? PERIOD_SPANS[marketKey] : undefined;
  if (!marketKey || !span || !side) return null;

  const home = sumPeriods(scores.home, span);
  const away = sumPeriods(scores.away, span);
  if (home === null || away === null) return null;

  // Totals: side is Over/Under, linePoint is the number.
  if (marketKey.startsWith("totals")) {
    if (linePoint == null) return null;
    const total = home + away;
    if (total === linePoint) return "PUSH";
    const over = total > linePoint;
    if (/^over$/i.test(side)) return over ? "WIN" : "LOSS";
    if (/^under$/i.test(side)) return over ? "LOSS" : "WIN";
    return null;
  }

  // Moneyline / spread: side is a team name.
  const isHome = teamMatches(side, homeTeam);
  const isAway = teamMatches(side, awayTeam);
  if (isHome === isAway) return null; // ambiguous or unmatched
  const own = isHome ? home : away;
  const opp = isHome ? away : home;

  if (marketKey.startsWith("h2h")) {
    if (own === opp) return "PUSH";
    return own > opp ? "WIN" : "LOSS";
  }
  if (marketKey.startsWith("spreads")) {
    if (linePoint == null) return null;
    const margin = own + linePoint - opp;
    if (margin === 0) return "PUSH";
    return margin > 0 ? "WIN" : "LOSS";
  }
  return null;
}

function teamMatches(side: string, team: string): boolean {
  const a = side.toLowerCase().replace(/[^a-z0-9]/g, "");
  const b = team.toLowerCase().replace(/[^a-z0-9]/g, "");
  return a === b || a.includes(b) || b.includes(a);
}

// --- Player prop grading ----------------------------------------------------

// Our market key -> the canonical stat(s) to sum from ESPN's box score.
// Combination props (Pts+Reb+Ast) list every component. Markets that need
// play-by-play ordering rather than a box-score total (first/last scorer) are
// deliberately absent, so they stay manual.
const PROP_STATS: Record<string, string[]> = {
  // Basketball
  player_points: ["points"],
  player_rebounds: ["rebounds"],
  player_assists: ["assists"],
  player_threes: ["threes"],
  player_blocks: ["blocks"],
  player_steals: ["steals"],
  player_points_rebounds: ["points", "rebounds"],
  player_points_assists: ["points", "assists"],
  player_rebounds_assists: ["rebounds", "assists"],
  player_points_rebounds_assists: ["points", "rebounds", "assists"],
  // Football
  player_pass_yds: ["passYards"],
  player_pass_tds: ["passTds"],
  player_pass_completions: ["passCompletions"],
  player_pass_interceptions: ["interceptions"],
  player_rush_yds: ["rushYards"],
  player_rush_attempts: ["rushAttempts"],
  player_receptions: ["receptions"],
  player_reception_yds: ["recYards"],
  player_anytime_td: ["rushTds", "recTds"],
  // Hockey
  player_goals: ["goals"],
  player_shots_on_goal: ["shots"],
  player_total_saves: ["saves"],
  player_goal_scorer_anytime: ["goals"],
  // Baseball
  batter_hits: ["hits"],
  batter_home_runs: ["homeRuns"],
  batter_rbis: ["rbis"],
  batter_runs_scored: ["runs"],
  pitcher_strikeouts: ["strikeouts"],
  pitcher_walks: ["walks"],
  pitcher_earned_runs: ["earnedRuns"],
};

/** True when this market can be graded from a box score. */
export function isGradableProp(marketKey: string | null | undefined): boolean {
  return Boolean(marketKey && marketKey in PROP_STATS);
}

/**
 * Grade a player prop from ESPN box-score stats. Uses the structured fields
 * captured at submission (playerName / marketKey / linePoint / side) rather
 * than parsing the display string.
 *
 * Returns null — leaving the pick for manual settlement — whenever the answer
 * isn't certain: unknown market, player not found in the box score, or a stat
 * the box score didn't report. A player who appears with no relevant stat is
 * NOT treated as a zero, because "didn't play" and "played and recorded none"
 * are indistinguishable here and only one of them should settle an Over as a
 * loss.
 */
export function gradePropPick(
  pick: { marketKey: string | null; playerName: string | null; linePoint: number | null; side: string | null },
  stats: Map<string, StatLine>
): PickResult | null {
  const { marketKey, playerName, linePoint, side } = pick;
  if (!marketKey || !playerName || !side) return null;

  const components = PROP_STATS[marketKey];
  if (!components) return null;

  const line = stats.get(fighterKey(playerName));
  if (!line) return null; // player not in the box score — grade by hand

  // Every component must be present; a missing one means we can't total it.
  let total = 0;
  for (const stat of components) {
    const value = line[stat];
    if (value === undefined) {
      // Anytime-scorer markets sum optional components (a WR has no rushing
      // TDs), so treat missing as 0 only when at least one component exists.
      if (components.some((c) => line[c] !== undefined)) continue;
      return null;
    }
    total += value;
  }

  // Yes/No markets (anytime TD, anytime goal) have no line — they hit on 1+.
  if (linePoint == null) {
    if (/^(yes|over)$/i.test(side)) return total >= 1 ? "WIN" : "LOSS";
    if (/^no$/i.test(side)) return total >= 1 ? "LOSS" : "WIN";
    return null;
  }

  if (total === linePoint) return "PUSH";
  const over = total > linePoint;
  if (/^over$/i.test(side)) return over ? "WIN" : "LOSS";
  if (/^under$/i.test(side)) return over ? "LOSS" : "WIN";
  return null;
}

export interface AutoSettleReport {
  candidates: number;
  settled: number;
  skipped: number;
  errors: string[];
  /** Contest picks graded in the same sweep (they share the score lookups). */
  contest?: { candidates: number; settled: number; skipped: number };
  /**
   * Followers told about a graded pick, and how many were not.
   *
   * Notifications are the part this sweep is allowed to drop: a missed alert
   * is recoverable, a missed GRADE is the public record being wrong.
   */
  notified?: number;
  notifySkipped?: number;
  /**
   * Milliseconds per phase.
   *
   * Here because the run that prompted all of this timed out at sixty seconds
   * having logged nothing at all, so there was no way to tell which phase had
   * spent them — and the first guess at the answer was wrong. A report that
   * says `fetch 3100, grade 240, notify 51000` ends that argument in one run.
   */
  ms?: { query: number; fetch: number; grade: number; notify: number; total: number };
}

/**
 * Grade every pending schedule-created pick whose game has finished, using
 * final scores from The Odds API. Manual picks (no event id) and selections
 * that can't be parsed are left untouched.
 */
export async function runAutoSettle(): Promise<AutoSettleReport> {
  // Absent — or switched off — the paid feed, this run still does almost all of
  // its job: ESPN publishes the finals, the linescores and the box scores, and
  // all three are free. This used to return here instead, which meant turning
  // the paid feed off stopped grading altogether, including for picks that
  // never needed it. Grading is what the public record and the monthly prize
  // are built on, so it degrades rather than stops.
  const apiKey = oddsApiKey();
  const report: AutoSettleReport = { candidates: 0, settled: 0, skipped: 0, errors: [] };

  // Shared by every fetch phase below. Set once, from the top of the run, so
  // slow database reads count against it too.
  const runStart = Date.now();
  const deadline = runStart + FETCH_BUDGET_MS;
  const outOfTime = () => Date.now() > deadline;

  const cutoff = new Date(Date.now() - DAYS_FROM * 24 * 60 * 60 * 1000);
  const started = { lt: new Date(), gt: cutoff };
  const [picks, contestPicks] = await Promise.all([
    prisma.pick.findMany({
      where: {
        result: "PENDING",
        oddsApiEventId: { not: null },
        oddsApiSportKey: { not: null },
        eventStartsAt: started,
      },
      // The handicapper comes along so a graded pick can be announced without a
      // second query per pick.
      include: {
        handicapper: { select: { id: true, userId: true, handle: true, displayName: true } },
      },
    }),
    // Contest picks are always board-sourced, so every pending one is gradable.
    prisma.contestPick.findMany({
      where: {
        result: "PENDING",
        oddsApiEventId: { not: null },
        oddsApiSportKey: { not: null },
        eventStartsAt: started,
      },
    }),
  ]);
  report.candidates = picks.length;
  report.contest = { candidates: contestPicks.length, settled: 0, skipped: 0 };
  const queryMs = Date.now() - runStart;
  if (picks.length === 0 && contestPicks.length === 0) {
    report.ms = { query: queryMs, fetch: 0, grade: 0, notify: 0, total: Date.now() - runStart };
    return report;
  }
  const fetchStart = Date.now();

  // One scores request per distinct league (2 credits each with daysFrom), and
  // both pick types share the results — grading contest picks adds no extra
  // upstream calls when the leagues overlap.
  const allPicks = [...picks, ...contestPicks];
  // ESPN-sourced keys are filtered out rather than requested: they are not Odds
  // API league keys, so each one would be a guaranteed 404 on a billed
  // endpoint. Their finals come free from ESPN, below.
  // Without a key there is nothing to ask, and every one of these would be an
  // unauthenticated request to a billed endpoint. Their games are graded from
  // ESPN by name below instead.
  const feedPicks = allPicks.filter((p) => !isEspnSourced(p.oddsApiSportKey!));
  const sportKeys = apiKey ? [...new Set(feedPicks.map((p) => p.oddsApiSportKey!))] : [];
  const finals = new Map<string, FinalScore>();

  // Picks made from the free board carry ESPN's own event id, so they are
  // graded from ESPN's own finals — no name matching, no billed call. Without
  // this they would be selected for settlement (their id is non-null), match
  // nothing, and sit PENDING forever while appearing to be handled.
  const espnSports = [
    ...new Set(allPicks.filter((p) => isEspnSourced(p.oddsApiEventId)).map((p) => p.sport)),
  ];
  const espnFinals = await mapWithConcurrency(espnSports, ESPN_CONCURRENCY, async (sport) =>
    outOfTime() ? null : getEspnFinals(sport)
  );
  espnSports.forEach((sport, i) => {
    if (espnFinals[i] === null) report.errors.push(`ESPN finals skipped for ${sport}: out of time`);
  });
  for (const perSport of espnFinals) {
    for (const [espnId, final] of perSport ?? []) {
      finals.set(`${ESPN_PREFIX}${espnId}`, {
        homeTeam: final.homeTeam,
        awayTeam: final.awayTeam,
        homeScore: final.homeScore,
        awayScore: final.awayScore,
      });
    }
  }

  /**
   * ESPN finals indexed by the two team names, for picks taken off the paid
   * board while it was on.
   *
   * Their ids are Odds API ids, so with the feed off there is nothing to look
   * them up by — they would be selected for settlement every run, match
   * nothing, and sit PENDING forever. The two providers name the same game, so
   * the names are the join: `parseMatchupSides` is the documented inverse of
   * the label the pick was stored with, and `livePairKey` is the same
   * normalisation the period-score matching already relies on.
   *
   * Only built when there is no key. With the feed on, nothing about grading
   * changes — a pick's own event id remains an exact match, and a name match is
   * a weaker claim that should not quietly take over from one.
   */
  const espnFinalsByPair = new Map<PickSport, Map<string, FinalScore>>();
  if (!apiKey && feedPicks.length > 0) {
    for (const sport of new Set(feedPicks.map((p) => p.sport))) {
      const byPair = new Map<string, FinalScore>();
      for (const final of (await getEspnFinals(sport)).values()) {
        byPair.set(livePairKey(final.awayTeam, final.homeTeam), {
          homeTeam: final.homeTeam,
          awayTeam: final.awayTeam,
          homeScore: final.homeScore,
          awayScore: final.awayScore,
        });
      }
      espnFinalsByPair.set(sport, byPair);
    }
  }

  // Fetched with a small amount of concurrency rather than one at a time.
  //
  // Sequentially, this loop's wall time was the league count times upstream
  // latency, and the league count is not a constant — it is however many
  // distinct competitions have a pending pick, which grew when the board went
  // from 30 soccer leagues to 45. It crossed the route's 60s maxDuration on the
  // evening slate of 2026-08-11 and the run 504'd, after 29 consecutive
  // successes. The work was always parallelisable: one independent request per
  // league, all of them read-only.
  //
  // Bounded rather than a bare Promise.all over every key: these are billed API
  // calls to one upstream, and firing forty at once is how you find out what
  // their rate limit is. Six keeps the wall time flat in the range that matters
  // while staying polite.
  //
  // Errors are collected per key and appended in the original order afterwards,
  // so a parallel run still produces the same report a sequential one did.
  const errorsByKey = await mapWithConcurrency(sportKeys, SCORES_CONCURRENCY, async (sportKey) => {
    if (outOfTime()) return `scores fetch skipped for ${sportKey}: out of time`;
    try {
      const res = await fetch(
        `${API_BASE}/sports/${sportKey}/scores/?apiKey=${apiKey}&daysFrom=${DAYS_FROM}`,
        withTimeout({ cache: "no-store" })
      );
      if (!res.ok) return `scores fetch failed for ${sportKey}: ${res.status}`;
      const data = (await res.json()) as ScoreEntry[];
      // Safe to write into the shared map from several tasks: each league
      // returns its own events, and nothing here yields mid-write.
      for (const entry of data) {
        if (!entry.completed || !entry.scores) continue;
        const home = entry.scores.find((s) => s.name === entry.home_team);
        const away = entry.scores.find((s) => s.name === entry.away_team);
        if (!home || !away) continue;
        finals.set(entry.id, {
          homeTeam: entry.home_team,
          awayTeam: entry.away_team,
          homeScore: Number(home.score),
          awayScore: Number(away.score),
        });
      }
      return null;
    } catch (error) {
      return `scores fetch failed for ${sportKey}: ${String(error)}`;
    }
  });
  for (const message of errorsByKey) {
    if (message !== null) report.errors.push(message);
  }

  // Period/half picks need ESPN's per-period linescores (the odds feed only
  // returns a final total). Fetch once per sport, and only if such a pick is
  // actually waiting — it's a free endpoint but there's no reason to call it
  // otherwise.
  // Both handicapper and contest picks carry the structured line when they were
  // taken off the board, so both can use period/box-score grading.
  const needsEspn = [...picks, ...contestPicks].filter(
    (p) => isPeriodMarket(p.marketKey) || isGradableProp(p.marketKey)
  );
  //
  // Pooled, like the league scores above. These two loops were sequential —
  // one `await` per sport, then one `await` per game — which the odds feed's
  // loop stopped being in August for exactly this reason. The box-score loop
  // is the one that bites: it is a request per GAME carrying a prop, so its
  // wall time grows with the slate, and on a busy night that is the difference
  // between a sweep that finishes and one the route kills at sixty seconds.
  const periodSports = [...new Set(needsEspn.map((p) => p.sport))];
  const periodScores = new Map<PickSport, Map<string, PeriodScores>>();
  const periodResults = await mapWithConcurrency(periodSports, ESPN_CONCURRENCY, async (sport) =>
    outOfTime() ? null : getFinalPeriodScores(sport)
  );
  periodSports.forEach((sport, i) => {
    const scores = periodResults[i];
    if (scores) periodScores.set(sport, scores);
    else report.errors.push(`period scores skipped for ${sport}: out of time`);
  });

  // Box scores are one request per game, so fetch them only for games that
  // actually have a gradable prop waiting, and only once each. The ids are
  // collected first so "once each" still holds once these run in parallel —
  // the sequential loop deduplicated by checking the map it was filling, which
  // a pool cannot do.
  const boxScoreIds = new Map<string, PickSport>();
  for (const pick of needsEspn) {
    if (!isGradableProp(pick.marketKey)) continue;
    const final = finals.get(pick.oddsApiEventId!);
    if (!final) continue;
    const espnEventId = periodScores
      .get(pick.sport)
      ?.get(livePairKey(final.awayTeam, final.homeTeam))?.eventId;
    if (!espnEventId || boxScoreIds.has(espnEventId)) continue;
    boxScoreIds.set(espnEventId, pick.sport);
  }

  const boxScores = new Map<string, Map<string, StatLine>>();
  const boxEntries = [...boxScoreIds];
  const boxResults = await mapWithConcurrency(boxEntries, ESPN_CONCURRENCY, async ([id, sport]) =>
    outOfTime() ? null : getPlayerStats(sport, id)
  );
  boxEntries.forEach(([id], i) => {
    const stats = boxResults[i];
    if (stats) boxScores.set(id, stats);
    else report.errors.push(`box score skipped for event ${id}: out of time`);
  });


  /**
   * Grade one pick (either kind) against everything we fetched: the feed's final
   * score, ESPN's period linescores, and ESPN's box score. Returns null to leave
   * it pending for manual settlement.
   */
  function resolveResult(pick: {
    betType: string;
    selection: string;
    matchup: string;
    marketKey: string | null;
    side: string | null;
    linePoint: number | null;
    playerName: string | null;
    sport: PickSport;
    oddsApiEventId: string | null;
  }): PickResult | null {
    const sides = espnFinalsByPair.size > 0 ? parseMatchupSides(pick.matchup) : null;
    const score =
      finals.get(pick.oddsApiEventId!) ??
      (sides
        ? espnFinalsByPair.get(pick.sport)?.get(livePairKey(sides.awayTeam, sides.homeTeam))
        : undefined);
    if (!score) return null; // game not finished, or no score available yet

    const espnGame = periodScores.get(pick.sport)?.get(livePairKey(score.awayTeam, score.homeTeam));

    if (isPeriodMarket(pick.marketKey)) {
      return espnGame ? gradePeriodPick(pick, espnGame, score.homeTeam, score.awayTeam) : null;
    }
    if (isGradableProp(pick.marketKey)) {
      const stats = espnGame?.eventId ? boxScores.get(espnGame.eventId) : undefined;
      return stats ? gradePropPick(pick, stats) : null;
    }
    // Full-game team markets grade off the final score. Props we have no stat
    // mapping for (first/last scorer) stay manual.
    return pick.playerName ? null : gradePick(pick, score);
  }

  // ----------------------------------------------------------------- grading
  //
  // Deciding is pure, so every result is worked out before anything is
  // written, and the writes then go out GROUPED BY RESULT: one updateMany per
  // distinct outcome, at most five, instead of one round trip per pick. The
  // old loop did `prisma.pick.update` per pick and then awaited that pick's
  // whole notification fan-out before looking at the next one, so a Sunday
  // slate's grading time was (picks x round trip) + (picks x Telegram), in
  // series, inside a function capped at sixty seconds. That is what was
  // spending them.
  //
  // settledAt is one timestamp for the sweep rather than one per pick. They
  // were all graded by the same run; a few milliseconds of drift between them
  // never meant anything.
  const settledAt = new Date();
  const gradeStart = Date.now();

  const graded: { pick: (typeof picks)[number]; result: PickResult }[] = [];
  for (const pick of picks) {
    const result = resolveResult(pick);
    if (!result) {
      report.skipped += 1;
      continue;
    }
    graded.push({ pick, result });
  }

  const gradedContest: { id: string; result: PickResult }[] = [];
  for (const pick of contestPicks) {
    const result = resolveResult(pick);
    if (!result) {
      report.contest!.skipped += 1;
      continue;
    }
    gradedContest.push({ id: pick.id, result });
  }

  const byResult = <T>(rows: T[], resultOf: (row: T) => PickResult, idOf: (row: T) => string) => {
    const groups = new Map<PickResult, string[]>();
    for (const row of rows) {
      const key = resultOf(row);
      const ids = groups.get(key);
      if (ids) ids.push(idOf(row));
      else groups.set(key, [idOf(row)]);
    }
    return groups;
  };

  for (const [result, ids] of byResult(graded, (g) => g.result, (g) => g.pick.id)) {
    await prisma.pick.updateMany({
      where: { id: { in: ids } },
      data: { result, settledAt, settledBy: "auto" },
    });
    report.settled += ids.length;
  }

  for (const [result, ids] of byResult(gradedContest, (g) => g.result, (g) => g.id)) {
    await prisma.contestPick.updateMany({
      where: { id: { in: ids } },
      data: { result, settledAt, settledBy: "auto" },
    });
    report.contest!.settled += ids.length;
  }

  const gradeMs = Date.now() - gradeStart;

  // ----------------------------------------------------------- notifications
  //
  // Only now, with every grade already committed. Each one reads the
  // handicapper's followers and subscribers and then sends to push, Telegram
  // and Discord — external calls that previously ran in series between grades,
  // so a slow Telegram could cost a handicapper their graded record.
  //
  // Pooled, and stopped when the budget runs out. What is dropped is counted
  // and reported rather than silently lost; the grades it would have announced
  // are already on the record either way.
  const notifyStart = Date.now();
  const notifyDeadline = notifyStart + NOTIFY_BUDGET_MS;
  const notifyOutcomes = await mapWithConcurrency(graded, NOTIFY_CONCURRENCY, async ({ pick, result }) => {
    if (Date.now() > notifyDeadline) return false;
    await notifyPickSettled({
      id: pick.id,
      matchup: pick.matchup,
      selection: pick.selection,
      playerName: pick.playerName,
      odds: pick.odds,
      units: pick.units,
      result,
      handicapper: pick.handicapper,
    });
    return true;
  });
  report.notified = notifyOutcomes.filter(Boolean).length;
  report.notifySkipped = notifyOutcomes.length - report.notified;
  if (report.notifySkipped > 0) {
    report.errors.push(
      `${report.notifySkipped} notification(s) skipped: out of time (grades are committed)`
    );
  }

  report.ms = {
    query: queryMs,
    fetch: gradeStart - fetchStart,
    grade: gradeMs,
    notify: Date.now() - notifyStart,
    total: Date.now() - runStart,
  };
  return report;
}
