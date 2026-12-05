import "server-only";
import { prisma } from "@/lib/prisma";
import { normalizeTeam } from "@/lib/board-match";
import { getTeamNames, getTeamLogoUrl } from "@/lib/team-logos";
import { resolveTeamLogo } from "@/lib/sportsdb";
import { parseMatchupSides } from "@/lib/utils";
import type { KnownTeam } from "@/lib/team-suggest";
import type { PickSport, Prisma } from "@prisma/client";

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
 * "unresolved" is the odd one: a name that appeared only on a pick and matched
 * nothing anywhere. It is recorded so it is not looked up again, and it is
 * excluded from every suggestion, because with no other provenance it is most
 * likely the typo itself.
 *
 * A name that came from the board or a league table and simply has no crest is
 * NOT this. It keeps its own source and stays suggestible; that it has been
 * asked about is recorded in `crestCheckedAt`.
 */
export type TeamSource = "espn" | "board" | "crest" | "unresolved";

/**
 * How many lookups run at once, and how long the whole sweep may take.
 *
 * Eight is chosen against TheSportsDB rather than against the clock. It is a
 * free API doing us a favour; this is fast enough to finish a league in a few
 * seconds and slow enough not to look like an attack.
 *
 * The budget is what keeps the run inside the function's 60-second ceiling. It
 * is checked between every batch of every phase, not just the lookups, because
 * a phase with no check in it cannot stop early — it can only be killed, and a
 * killed run reports nothing at all about where its minute went.
 */
const CONCURRENCY = 8;

/**
 * Wall-clock budget for the whole sweep.
 *
 * The route allows 60s. A batch may overrun the budget by at most one lookup
 * timeout (6s), so this leaves roughly 15s of headroom for the final writes
 * and the response. Erring low costs an extra press of the button; erring
 * high costs the entire run and its report.
 */
const DEFAULT_BUDGET_MS = 38_000;

/** Rows per `createMany`. Large enough to be one round trip in practice. */
const INSERT_CHUNK = 500;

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
 *
 * One upsert per name, so this is for the handful a single pick contributes.
 * The sweep does its writing in bulk; see `syncTeams`.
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
 * Rows recorded as "unresolved" are names that appeared on a pick and matched
 * nothing anywhere — typos included. They are bookkeeping, never candidates.
 * A crestless name from the board or a league table is a candidate: it shows
 * as bare text instead of a badge, which is worth far more than silence.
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

/** Which phase was running when the budget ran out. */
export type TeamSyncPhase = "static" | "board" | "lookups";

export interface TeamSyncReport {
  /** Names taken from the static ESPN tables, which need no lookup. */
  fromStaticTables: number;
  /** Names taken from fixtures the odds board has already stored. */
  fromBoard: number;
  /** Distinct matchup sides a crest was asked for this run. */
  pickSidesSeen: number;
  /** Of those, the ones that resolved a crest. */
  pickSidesRecorded: number;
  /** Sides that resolved nothing — the misspellings already in the data. */
  unresolved: string[];
  /** True when the time budget ran out first. Run it again to continue. */
  truncated: boolean;
  /** Names still waiting for a lookup when it stopped. */
  remaining: number;
  /** Where it stopped, when it stopped. */
  stoppedIn: TeamSyncPhase | null;
  /**
   * Milliseconds spent per phase.
   *
   * Here because two attempts at this bug were spent reasoning about where the
   * minute went instead of knowing. A killed run reports nothing; a run that
   * stops itself reports this.
   */
  timings: Record<string, number>;
  /** The sizes behind those timings, which is the other half of the answer. */
  counts: { teamRows: number; picks: number; fixtures: number; todo: number };
}

/**
 * Fill the table from what the site already has.
 *
 * Run once to seed it, and again whenever a new league starts appearing in
 * picks. Three sources:
 *
 *  1. The static ESPN tables — the five US leagues, free and instant.
 *  2. The fixtures the odds poller has already stored, which is the board's
 *     own spelling of every team with a game coming up.
 *  3. Every distinct matchup side on an existing pick, looked up once.
 *
 * (3) is what makes the feature useful on day one: a handicapper's correct
 * spellings are already in his own back catalogue, so the table knows
 * "Maccabi Tel Aviv" before anyone types "Maccai".
 *
 * ## Why this converges
 *
 * Every name the sweep asks about ends the run settled: with a crest, or with
 * `crestCheckedAt` set saying it was asked and there wasn't one. The next run
 * skips both. Before, a miss was written with an upsert whose update branch
 * was empty, so for any name that already had a row — which is every board
 * name, and most pick sides — recording the miss did nothing at all. The sweep
 * re-asked for the same hundred names every time and never reached the end, no
 * matter how many times the button was pressed.
 *
 * ## Why the writes are bulk
 *
 * The first two phases are pure bookkeeping against data already in the
 * database, and they used to spend one round trip per name to discover there
 * was nothing to do. Now the table is read once, the comparison happens in
 * memory, and only genuinely new rows are written — a couple of statements
 * instead of several hundred.
 */
export async function syncTeams(
  limitSport?: PickSport,
  { budgetMs = DEFAULT_BUDGET_MS }: { budgetMs?: number } = {}
): Promise<TeamSyncReport> {
  const startedAt = Date.now();
  const outOfTime = () => Date.now() - startedAt > budgetMs;

  const timings: Record<string, number> = {};
  const timed = async <T>(phase: string, work: () => Promise<T>): Promise<T> => {
    const from = Date.now();
    try {
      return await work();
    } finally {
      timings[phase] = Date.now() - from;
    }
  };

  const report: TeamSyncReport = {
    fromStaticTables: 0,
    fromBoard: 0,
    pickSidesSeen: 0,
    pickSidesRecorded: 0,
    unresolved: [],
    truncated: false,
    remaining: 0,
    stoppedIn: null,
    timings,
    counts: { teamRows: 0, picks: 0, fixtures: 0, todo: 0 },
  };

  const sportWhere = limitSport ? { sport: limitSport } : {};

  // Everything needed to decide what to do, in three queries at once. The
  // decisions themselves are then made in memory.
  const [existing, picks, fixtures] = await timed("load", () =>
    Promise.all([
      prisma.team.findMany({
        where: sportWhere,
        select: { sport: true, normalizedName: true, logoUrl: true, crestCheckedAt: true },
      }),
      prisma.pick.findMany({
        where: sportWhere,
        select: { sport: true, matchup: true },
        distinct: ["sport", "matchup"],
      }),
      prisma.oddsFixture.findMany({
        where: sportWhere,
        select: { sport: true, matchup: true },
        distinct: ["sport", "matchup"],
      }),
    ])
  );

  report.counts = {
    teamRows: existing.length,
    picks: picks.length,
    fixtures: fixtures.length,
    todo: 0,
  };

  const keyOf = (sport: PickSport, normalizedName: string) => `${sport}:${normalizedName}`;

  /** What the table already holds, so nothing is written or asked for twice. */
  const have = new Map<string, { logoUrl: string | null; checked: boolean }>();
  for (const row of existing) {
    have.set(keyOf(row.sport, row.normalizedName), {
      logoUrl: row.logoUrl,
      checked: row.crestCheckedAt !== null,
    });
  }

  const insertMany = async (rows: readonly Prisma.TeamCreateManyInput[]): Promise<number> => {
    let written = 0;
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      const { count } = await prisma.team.createMany({
        data: rows.slice(i, i + INSERT_CHUNK),
        skipDuplicates: true,
      });
      written += count;
    }
    return written;
  };

  const sports = new Set<PickSport>(picks.map((p) => p.sport));
  for (const fixture of fixtures) sports.add(fixture.sport);
  if (limitSport) sports.add(limitSport);

  // 1. The static tables, for whichever sports are in play. Their crests are
  //    built from the name itself, so there is nothing to look up.
  await timed("static", async () => {
    const newRows: Prisma.TeamCreateManyInput[] = [];
    const backfill: { sport: PickSport; normalizedName: string; logoUrl: string }[] = [];

    for (const sport of sports) {
      for (const name of getTeamNames(sport)) {
        const normalizedName = normalizeTeam(name);
        if (!normalizedName) continue;

        const key = keyOf(sport, normalizedName);
        const logoUrl = getTeamLogoUrl(sport, name);
        const row = have.get(key);

        if (!row) {
          newRows.push({ sport, name, normalizedName, source: "espn", logoUrl });
          // Claim it now so the board phase does not queue it a second time.
          have.set(key, { logoUrl, checked: false });
        } else if (!row.logoUrl && logoUrl) {
          // A board row for a US league, now that a free crest is known for it.
          backfill.push({ sport, normalizedName, logoUrl });
          row.logoUrl = logoUrl;
        }
      }
    }

    report.fromStaticTables = await insertMany(newRows);

    for (let i = 0; i < backfill.length; i += CONCURRENCY) {
      if (outOfTime()) {
        report.truncated = true;
        report.stoppedIn = "static";
        return;
      }
      await mapWithLimit(backfill.slice(i, i + CONCURRENCY), CONCURRENCY, (entry) =>
        prisma.team.update({
          where: {
            sport_normalizedName: {
              sport: entry.sport,
              normalizedName: entry.normalizedName,
            },
          },
          data: { logoUrl: entry.logoUrl },
        })
      );
    }
  });

  if (report.truncated) return report;

  // 2. The board's own fixtures. Already in the database, already spelled the
  //    way the odds feed spells them — no network call for any of it.
  await timed("board", async () => {
    const newRows: Prisma.TeamCreateManyInput[] = [];

    for (const fixture of fixtures) {
      const sides = parseMatchupSides(fixture.matchup);
      if (!sides) continue;

      for (const raw of [sides.awayTeam, sides.homeTeam]) {
        const name = raw.trim();
        const normalizedName = normalizeTeam(name);
        if (!name || !normalizedName) continue;

        const key = keyOf(fixture.sport, normalizedName);
        if (have.has(key)) continue;
        have.set(key, { logoUrl: null, checked: false });
        newRows.push({
          sport: fixture.sport,
          name,
          normalizedName,
          source: "board",
          logoUrl: null,
        });
      }
    }

    report.fromBoard = await insertMany(newRows);
  });

  // 3. The sides of every distinct matchup, deduped so a club posted thirty
  //    times costs one lookup. Runs over board names too rather than skipping
  //    them: the board gives a spelling but no crest, and a row without one
  //    shows the suggestion as bare text.
  //
  //    This is the only phase that touches the network. A name is skipped once
  //    it has a crest, or once it has been asked about and hasn't one.
  const todo: { sport: PickSport; name: string; normalizedName: string }[] = [];
  const queued = new Set<string>();
  for (const pick of picks) {
    const sides = parseMatchupSides(pick.matchup);
    if (!sides) continue;
    for (const raw of [sides.awayTeam, sides.homeTeam]) {
      const name = raw.trim();
      const normalizedName = normalizeTeam(name);
      if (!name || !normalizedName) continue;

      const key = keyOf(pick.sport, normalizedName);
      if (queued.has(key)) continue;
      queued.add(key);

      const row = have.get(key);
      if (row?.logoUrl || row?.checked) continue;
      todo.push({ sport: pick.sport, name, normalizedName });
    }
  }
  report.counts.todo = todo.length;

  await timed("lookups", async () => {
    for (let i = 0; i < todo.length; i += CONCURRENCY) {
      if (outOfTime()) {
        report.truncated = true;
        report.stoppedIn = "lookups";
        report.remaining = todo.length - i;
        return;
      }

      const batch = todo.slice(i, i + CONCURRENCY);
      // "direct": the sweep asks for each name exactly once, so the data cache
      // can only cost it round trips, never save any.
      const resolved = await mapWithLimit(batch, CONCURRENCY, async (entry) => ({
        entry,
        logoUrl: await resolveTeamLogo(entry.sport, entry.name, "direct"),
      }));

      const hits = resolved.filter((r) => r.logoUrl);
      const misses = resolved.filter((r) => !r.logoUrl).map((r) => r.entry);
      report.pickSidesSeen += resolved.length;

      // A hit must fill the crest on an existing row as well as create a new
      // one, so it stays an upsert — but only for the few names that hit.
      for (const hit of hits) {
        report.pickSidesRecorded += await recordTeams(hit.entry.sport, [
          { name: hit.entry.name, logoUrl: hit.logoUrl, source: "crest" },
        ]);
      }

      if (misses.length === 0) continue;

      for (const miss of misses) report.unresolved.push(`${miss.sport}: ${miss.name}`);

      // Write the misses down, in two statements rather than one per name.
      //
      // A name that already has a row keeps its source and stays suggestible;
      // only the fact that it was asked about is recorded. A name with no row
      // matched nothing anywhere, so it goes in as "unresolved" and is never
      // offered as a correction.
      const checkedAt = new Date();
      const known = misses.filter((m) => have.has(keyOf(m.sport, m.normalizedName)));
      const unknown = misses.filter((m) => !have.has(keyOf(m.sport, m.normalizedName)));

      if (known.length > 0) {
        await prisma.team.updateMany({
          where: {
            OR: known.map((m) => ({ sport: m.sport, normalizedName: m.normalizedName })),
          },
          data: { crestCheckedAt: checkedAt },
        });
      }

      if (unknown.length > 0) {
        await insertMany(
          unknown.map((m) => ({
            sport: m.sport,
            name: m.name,
            normalizedName: m.normalizedName,
            source: "unresolved",
            logoUrl: null,
            crestCheckedAt: checkedAt,
          }))
        );
      }

      for (const miss of misses) {
        const key = keyOf(miss.sport, miss.normalizedName);
        have.set(key, { logoUrl: have.get(key)?.logoUrl ?? null, checked: true });
      }
    }
  });

  return report;
}
