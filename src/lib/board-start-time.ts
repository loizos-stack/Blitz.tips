import "server-only";
import { prisma } from "@/lib/prisma";
import { sameTeam } from "@/lib/board-match";
import { parseMatchupSides } from "@/lib/utils";
import type { PickSport } from "@prisma/client";

/**
 * The real kick-off for a hand-typed matchup, taken from the odds board.
 *
 * ## Why a typed time is not trusted
 *
 * Posting from the board carries the fixture's own start time. Typing the
 * matchup by hand does not: the handicapper picks a date and a time from a
 * control, and a control that accepts "12:00" as readily as "00:00" will
 * eventually be given the wrong one. That is not hypothetical — an NBA tip
 * went out timed 12:00 UTC for a game that started at 00:00 UTC, which put a
 * 7pm game at 7am and twelve hours late.
 *
 * A wrong start time is not cosmetic. It decides when a premium pick unlocks,
 * whether the pick is still "pending" after the game has finished, whether it
 * appears in a roundup for tonight, and when the settler goes looking for a
 * score. One slip quietly breaks all four.
 *
 * The board already knows. If the two teams match a fixture, that fixture's
 * commenceTime is the truth and the typed value is discarded — the form
 * already tells the handicapper this game is on the board, and this is the
 * same rule enforced where it cannot be skipped.
 *
 * ## What is NOT changed
 *
 * Only the time. The pick stays a manual one: no event id, no sport key, no
 * structured market, so it still grades from its own wording. Attaching the
 * fixture would change how it settles, which is a bigger decision than fixing
 * a clock.
 *
 * Returns null when nothing matches, which is the common case for a league the
 * board does not carry — then the typed time stands, as before.
 */

/**
 * How far around the typed time to look.
 *
 * Wide, because the typed time is the thing suspected of being wrong: a window
 * of an hour or two would miss exactly the twelve-hour slip this exists to
 * catch. Two days either side still cannot confuse two different fixtures,
 * because both team names have to match and a pair of teams does not meet
 * twice in that span.
 */
const WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

export interface BoardStartTime {
  /** The fixture's own start time. */
  commenceTime: Date;
  /** The board's spelling, for the log line and the admin note. */
  matchup: string;
}

export async function boardStartTimeFor(
  sport: PickSport,
  matchup: string,
  typedStartsAt: Date
): Promise<BoardStartTime | null> {
  const sides = parseMatchupSides(matchup);
  if (!sides) return null;

  const fixtures = await prisma.oddsFixture.findMany({
    where: {
      sport,
      commenceTime: {
        gte: new Date(typedStartsAt.getTime() - WINDOW_MS),
        lte: new Date(typedStartsAt.getTime() + WINDOW_MS),
      },
    },
    select: { matchup: true, commenceTime: true },
  });

  for (const fixture of fixtures) {
    const boardSides = parseMatchupSides(fixture.matchup);
    if (!boardSides) continue;

    // Either orientation. Writing the teams the other way round is a typing
    // habit, not a different game — the same rule findBoardMatch uses.
    const straight =
      sameTeam(sides.awayTeam, boardSides.awayTeam) && sameTeam(sides.homeTeam, boardSides.homeTeam);
    const reversed =
      sameTeam(sides.awayTeam, boardSides.homeTeam) && sameTeam(sides.homeTeam, boardSides.awayTeam);

    if (straight || reversed) {
      return { commenceTime: fixture.commenceTime, matchup: fixture.matchup };
    }
  }

  return null;
}

/**
 * The start time to store: the board's when it knows the fixture, otherwise
 * the typed one.
 *
 * Logs whenever it overrides something materially different, because a
 * handicapper who sees their time changed should be able to find out why, and
 * because a run of these is a sign the form's date control needs work rather
 * than that five people were careless.
 */
export async function resolveStartTime(
  sport: PickSport,
  matchup: string,
  typedStartsAt: Date
): Promise<Date> {
  try {
    const board = await boardStartTimeFor(sport, matchup, typedStartsAt);
    if (!board) return typedStartsAt;

    // A minute of slop is the board and the form disagreeing about rounding,
    // not an error worth a log line.
    if (Math.abs(board.commenceTime.getTime() - typedStartsAt.getTime()) < 60_000) {
      return typedStartsAt;
    }

    console.log(
      `[picks] start time corrected from the board: "${matchup}" ` +
        `typed=${typedStartsAt.toISOString()} board=${board.commenceTime.toISOString()} ` +
        `(${board.matchup})`
    );
    return board.commenceTime;
  } catch (e) {
    // Never block a pick on this. A typed time that stands is the old
    // behaviour; a failed post is worse than a wrong clock.
    console.error("resolveStartTime failed:", e);
    return typedStartsAt;
  }
}
