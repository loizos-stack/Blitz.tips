import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { knownTeams } from "@/lib/teams";
import { isKnownTeam, suggestTeam } from "@/lib/team-suggest";
import { SPORT_LABELS } from "@/lib/utils";
import { rateLimit, tooManyRequests } from "@/lib/rate-limit";
import type { PickSport } from "@prisma/client";

/**
 * "Can't find X — did you mean Y?" for the manual pick form.
 *
 * A hand-typed matchup is the only way a team name gets onto this site
 * misspelled, and a misspelling is silent: no crest, no player photo, and a
 * pick that goes out to email and Telegram naming a club that does not exist.
 * The form asks here when a team field is finished, and shows the answer.
 *
 * Gated like the board feed, for the same reason: only people who post picks
 * have any use for it, and an open endpoint that answers "is this a real team"
 * for anyone is a free scraping surface onto the table.
 */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  const limit = await rateLimit(`team-suggest:${session.user.id}`, 240, 300);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  const [handicapper, contestEntry] = await Promise.all([
    prisma.handicapperProfile.findUnique({ where: { userId: session.user.id }, select: { id: true } }),
    prisma.contestEntry.findFirst({ where: { userId: session.user.id }, select: { id: true } }),
  ]);
  if (!handicapper && !contestEntry) {
    return NextResponse.json({ error: "Handicapper profile or contest entry required" }, { status: 403 });
  }

  const params = request.nextUrl.searchParams;
  const sport = params.get("sport") ?? "";
  const name = (params.get("name") ?? "").trim();

  if (!(sport in SPORT_LABELS)) {
    return NextResponse.json({ error: "Unknown sport" }, { status: 400 });
  }
  if (!name) {
    return NextResponse.json({ error: "Missing name" }, { status: 400 });
  }

  const teams = await knownTeams(sport as PickSport);

  // An empty table means the sync has never run for this sport. Saying "not
  // known" then would question every name a handicapper types, which is worse
  // than saying nothing — so it reports known and offers nothing.
  if (teams.length === 0) {
    return NextResponse.json({ known: true, suggestion: null, teamsKnown: 0 });
  }

  const known = isKnownTeam(name, teams);
  return NextResponse.json({
    known,
    suggestion: known ? null : suggestTeam(name, teams),
    teamsKnown: teams.length,
  });
}
