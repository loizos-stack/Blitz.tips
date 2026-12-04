import "server-only";
import { prisma } from "@/lib/prisma";
import { normalizeTeam } from "@/lib/board-match";
import { getTeamNames, getTeamLogoUrl } from "@/lib/team-logos";
import { resolveTeamLogo } from "@/lib/sportsdb";
import { parseMatchupSides } from "@/lib/utils";
import type { KnownTeam } from "@/lib/team-suggest";
import type { PickSport } from "@prisma/client";

/**
 * Keeping the Team table filled, and reading it back for "did you mean…?".
 *
 * The one rule this file exists to enforce: a name only gets in once something
 * has genuinely matched it. A static ESPN table knows it, the odds board is
 * showing a fixture with it, or a crest actually resolved for it. A typo
 * resolves nothing, so a typo cannot get in — which is what makes it safe to
 * offer a row back to a handicapper as a correction.
 *
 * The alternative, filling it from every matchup anyone has ever posted, would
 * have put "Maccai Tel Aviv" in the table the moment it was first typed and
 * then offered it as the fix for itself.
 */

/**
 * Where a row came from.
 *
 * "unresolved" is the odd one: a name the sweep looked up and found nothing
 * for. It is recorded so the next run does not pay for the same miss again —
 * without that, a site with more unmatchable names than matchable ones spends
 * every run re-checking the failures and never reaches the rest, which is
 * precisely what happened. It is excluded from every suggestion, so recording
 * it cannot put a typo in front of anyone.
 */
export type TeamSource = "espn" | "board" | "crest" | "unresolved";

/**
 * How many lookups run at once, and how long the whole sweep may take.
 *
 * The sweep is a crest lookup per distinct team name, and run one at a time
 * across every sport it outlasted the function's 60-second limit and died with
 * nothing to show — the admin panel reported only "Run failed", which is
 * exactly as useful as it sounds. So: lookups go out in parallel, and the
 * sweep stops itself before the platform does and says what is left.
 *
 * Eight is chosen against TheSportsDB rather than against the clock. It is a
 * free API doing us a favour; this is fast enough to finish a league in a few
 * seconds and slow enough not to look like an attack.
 */
const CONCURRENCY = 8;

/** Under the route's 60s ceiling, with room to write the response. */
const DEFAULT_BUDGET_MS = 45_000;

/** Run `work` over `items`, `limit` at a time, keeping input order. */
async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await work(items[index]!);
    }
  });
  await Promise.all(runners);
  return out;
}

export interface TeamInput {
  name: string;
  logoUrl?: string | null;
  source: TeamSource;
}

/**
 * Write names into the table, keeping the first spelling seen.
 *
 * `update` deliberately only fills in a missing crest and never rewrites
 * `name`. Two sources spell the same club differently — "Crvena Zvezda" and
 * "Crvena zvezda" normalize alike — and letting the later writer win would
 * make the suggested correction change depending on which job ran last.
 */
export async function recordTeams(sport: PickSport, entries: readonly TeamInput[]): Promise<number> {
  let written = 0;

  for (const entry of entries) {
    const name = entry.name.trim();
    const normalizedName = normalizeTeam(name);
    if (!name || !normalizedName) continue;

    await prisma.team.upsert({
      where: { sport_normalizedName: { sport, normalizedName } },
      create: { sport, name, normalizedName, source: entry.source, logoUrl: entry.logoUrl ?? null },
      update: entry.logoUrl ? { logoUrl: entry.logoUrl } : {},
    });
    written++;
  }

  return written;
}

/**
 * Every name the site knows for one sport, for the suggester to score.
 *
 * Rows recorded as "unresolved" are names the sweep could not match — typos
 * included. They are bookkeeping, never candidates.
 */
export async function knownTeams(sport: PickSport): Promise<KnownTeam[]> {
  return prisma.team.findMany({
    where: { sport, source: { not: "unresolved" } },
    select: { name: true, normalizedName: true, logoUrl: true },
    orderBy: { name: "asc" },
  });
}

/**
 * Record the two sides of a matchup that was just posted — but only the sides
 * that resolve a crest.
 *
 * Called after a pick is written, so the table learns the leagues this site
 * actually covers rather than the ones a static table happens to carry. The
 * EuroLeague clubs are all here and in none of the ESPN tables.
 *
 * Never throws: a pick is already saved by the time this runs, and failing to
 * learn a team name is not a reason to fail the request that posted it.
 */
export async function rememberMatchupTeams(sport: PickSport, matchup: string): Promise<void> {
  try {
    const sides = parseMatchupSides(matchup);
    if (!sides) return;

    const entries: TeamInput[] = [];
    for (const name of [sides.awayTeam, sides.homeTeam]) {
      if (!name.trim()) continue;
      const logoUrl = await resolveTeamLogo(sport, name);
      // No crest, no record. This is the gate that keeps typos out.
      if (!logoUrl) continue;
      entries.push({ name: name.trim(), logoUrl, source: "crest" });
    }

    await recordTeams(sport, entries);
  } catch {
    // Best-effort enrichment behind an already-successful write.
  }
}

export interface TeamSyncReport {
  /** Names taken from the static ESPN tables, which need no lookup. */
  fromStaticTables: number;
  /** Names taken from fixtures the odds board has already stored. */
  fromBoard: number;
  /** Distinct matchup sides read out of existing picks. */
  pickSidesSeen: number;
  /** Of those, the ones that resolved a crest and were recorded. */
  pickSidesRecorded: number;
  /** Sides that resolved nothing — the misspellings already in the data. */
  unresolved: string[];
  /** True when the time budget ran out first. Run it again to continue. */
  truncated: boolean;
  /** Names still waiting for a lookup when it stopped. */
  remaining: number;
}

/**
 * Fill the table from what the site already has.
 *
 * Run once to seed it, and again whenever a new league starts appearing in
 * picks. Two sources:
 *
 *  1. The static ESPN tables — the five US leagues, free and instant.
 *  2. The fixtures the odds poller has already stored, which is the board's
 *     own spelling of every team with a game coming up.
 *  3. Every distinct matchup side on an existing pick, kept only if it
 *     resolves a crest.
 *
 * (3) is what makes the feature useful on day one: a handicapper's correct
 * spellings are already in his own back catalogue, so the table knows
 * "Maccabi Tel Aviv" before anyone types "Maccai".
 *
 * `unresolved` is returned rather than dropped — it is the list of team names
 * already live on the site that resolve nothing, which is the same list as
 * "picks showing no crest". Worth looking at.
 */
export async function syncTeams(
  limitSport?: PickSport,
  { budgetMs = DEFAULT_BUDGET_MS }: { budgetMs?: number } = {}
): Promise<TeamSyncReport> {
  const startedAt = Date.now();
  const outOfTime = () => Date.now() - startedAt > budgetMs;

  const report: TeamSyncReport = {
    fromStaticTables: 0,
    fromBoard: 0,
    pickSidesSeen: 0,
    pickSidesRecorded: 0,
    unresolved: [],
    truncated: false,
    remaining: 0,
  };

  const picks = await prisma.pick.findMany({
    where: limitSport ? { sport: limitSport } : {},
    select: { sport: true, matchup: true },
    distinct: ["sport", "matchup"],
  });

  const sports = new Set<PickSport>(picks.map((p) => p.sport));
  if (limitSport) sports.add(limitSport);

  // 1. The static tables, for whichever sports are in play. Their crests are
  //    built from the name itself, so there is nothing to look up.
  for (const sport of sports) {
    const names = getTeamNames(sport);
    if (names.length === 0) continue;
    const written = await mapWithLimit(names, CONCURRENCY, (name) =>
      recordTeams(sport, [{ name, logoUrl: getTeamLogoUrl(sport, name), source: "espn" }])
    );
    report.fromStaticTables += written.reduce((a, b) => a + b, 0);
  }

  // 2. The board's own fixtures. Already in the database, already spelled the
  //    way the odds feed spells them — no network call for any of it.
  const fixtures = await prisma.oddsFixture.findMany({
    where: limitSport ? { sport: limitSport } : {},
    select: { sport: true, matchup: true },
    distinct: ["sport", "matchup"],
  });
  const fromBoard = new Set<string>();
  const boardNames: { sport: PickSport; name: string }[] = [];
  for (const fixture of fixtures) {
    const sides = parseMatchupSides(fixture.matchup);
    if (!sides) continue;
    for (const name of [sides.awayTeam, sides.homeTeam]) {
      const trimmed = name.trim();
      const key = `${fixture.sport}:${normalizeTeam(trimmed)}`;
      if (!trimmed || fromBoard.has(key)) continue;
      fromBoard.add(key);
      boardNames.push({ sport: fixture.sport, name: trimmed });
    }
  }
  const boardWritten = await mapWithLimit(boardNames, CONCURRENCY, (entry) =>
    recordTeams(entry.sport, [{ name: entry.name, source: "board" }])
  );
  report.fromBoard += boardWritten.reduce((a, b) => a + b, 0);

  // 3. The sides of every distinct matchup, deduped so a club posted thirty
  //    times costs one lookup. Runs over board names too rather than skipping
  //    them: the board gives a spelling but no crest, and a row without one
  //    shows the suggestion as bare text.
  //
  //    This is the only phase that touches the network, and the only one that
  //    can run long. Names already carrying a crest are skipped, so a second
  //    run continues where a truncated one stopped rather than starting over.
  const settled = new Set(
    (
      await prisma.team.findMany({
        where: {
          ...(limitSport ? { sport: limitSport } : {}),
          // Already has a crest, or already been looked up and found nothing.
          // Both are done; neither is worth another HTTP call this run.
          OR: [{ logoUrl: { not: null } }, { source: "unresolved" }],
        },
        select: { sport: true, normalizedName: true },
      })
    ).map((t) => `${t.sport}:${t.normalizedName}`)
  );

  const seen = new Set<string>();
  const todo: { sport: PickSport; name: string }[] = [];
  for (const pick of picks) {
    const sides = parseMatchupSides(pick.matchup);
    if (!sides) continue;
    for (const name of [sides.awayTeam, sides.homeTeam]) {
      const trimmed = name.trim();
      const key = `${pick.sport}:${normalizeTeam(trimmed)}`;
      if (!trimmed || seen.has(key)) continue;
      seen.add(key);
      if (settled.has(key)) continue;
      todo.push({ sport: pick.sport, name: trimmed });
    }
  }

  // In batches, so the budget can be checked between them. A batch is a
  // handful of seconds at worst, which is a fine granularity to stop at.
  for (let i = 0; i < todo.length; i += CONCURRENCY) {
    if (outOfTime()) {
      report.truncated = true;
      report.remaining = todo.length - i;
      break;
    }

    const batch = todo.slice(i, i + CONCURRENCY);
    const resolved = await mapWithLimit(batch, CONCURRENCY, async (entry) => ({
      entry,
      logoUrl: await resolveTeamLogo(entry.sport, entry.name),
    }));

    for (const { entry, logoUrl } of resolved) {
      report.pickSidesSeen++;
      if (!logoUrl) {
        report.unresolved.push(`${entry.sport}: ${entry.name}`);
        // Write the miss down. Without this the next run looks it up again,
        // and a site whose names mostly do not match spends every run on the
        // same failures and never gets to the ones that would have worked.
        await recordTeams(entry.sport, [{ name: entry.name, source: "unresolved" }]);
        continue;
      }
      report.pickSidesRecorded += await recordTeams(entry.sport, [
        { name: entry.name, logoUrl, source: "crest" },
      ]);
    }
  }

  return report;
}
