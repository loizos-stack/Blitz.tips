import { NextResponse, after } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { resolveStartTime } from "@/lib/board-start-time";
import { resolvePlayer } from "@/lib/player-lookup";
import { createPickSchema, createParlaySchema, firstValidationError } from "@/lib/validations";
import { isEmailVerified } from "@/lib/verification";
import { logActivity } from "@/lib/audit";
import { notifyNewPick } from "@/lib/notifications";
import { logHandicapperIp } from "@/lib/handicapper-ip";
import { rememberMatchupTeams } from "@/lib/teams";
import { combineParlayOdds } from "@/lib/odds";
import type { BetType, PickSport } from "@prisma/client";

// There is no longer a profile `sports` column to keep in step: the sports a
// handicapper covers are read straight off their picks at render time (see
// lib/handicappers → sportsFromPicks). This used to push each new sport onto
// the profile, which only ever added — a sport posted once and abandoned, or a
// pick later deleted, stayed on the profile and in the filters forever.

export async function POST(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  if (!(await isEmailVerified(session.user.id))) {
    return NextResponse.json({ error: "Please verify your email before posting picks." }, { status: 403 });
  }

  const handicapper = await prisma.handicapperProfile.findUnique({ where: { userId: session.user.id } });
  if (!handicapper) {
    return NextResponse.json({ error: "You need a handicapper profile first" }, { status: 403 });
  }
  if (handicapper.suspendedAt) {
    return NextResponse.json({ error: "Your profile is suspended — contact support." }, { status: 403 });
  }

  const body = await request.json().catch(() => null);

  // Parlays carry a `legs` array; combined odds are computed server-side.
  if (body && Array.isArray(body.legs)) {
    return createParlay(request, body, handicapper, session.user.email);
  }

  const parsed = createPickSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: firstValidationError(parsed.error) }, { status: 400 });
  }

  const typedStartsAt = new Date(parsed.data.eventStartsAt);
  if (Number.isNaN(typedStartsAt.getTime())) {
    return NextResponse.json({ error: "Invalid event start time" }, { status: 400 });
  }

  // A pick taken off the board already carries the fixture's own start time.
  // A hand-typed one carries whatever the date control was given, so the board
  // gets the last word when it knows the game. See lib/board-start-time.
  const eventStartsAt = parsed.data.oddsApiEventId
    ? typedStartsAt
    : await resolveStartTime(parsed.data.sport as PickSport, parsed.data.matchup, typedStartsAt);

  // After the correction, not before: a game the board says has already
  // started should be refused even when the typed time claimed otherwise.
  if (eventStartsAt.getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "This game has already started — you can't post a tip on it." },
      { status: 400 }
    );
  }

  // The player's face, decided once, here. A name match on every render is the
  // shape of per-request work that put this site over its CPU allowance, and
  // freezing the answer also means a pick keeps the photo it was posted with.
  // Null is the ordinary outcome — most sports have no photos, and an ambiguous
  // name deliberately resolves to nothing rather than a guess.
  const resolvedPlayer = await resolvePlayer(
    parsed.data.sport as PickSport,
    parsed.data.playerName
  );

  const pick = await prisma.pick.create({
    data: {
      handicapperId: handicapper.id,
      sport: parsed.data.sport as PickSport,
      league: parsed.data.league,
      matchup: parsed.data.matchup,
      betType: parsed.data.betType as BetType,
      selection: parsed.data.selection,
      odds: parsed.data.odds,
      units: parsed.data.units,
      analysis: parsed.data.analysis,
      isPremium: parsed.data.isPremium,
      eventStartsAt,
      oddsApiEventId: parsed.data.oddsApiEventId,
      oddsApiSportKey: parsed.data.oddsApiSportKey,
      // Structured line from the board (null for manual entry) — what lets the
      // settler grade period markets and player props.
      marketKey: parsed.data.marketKey,
      side: parsed.data.side,
      linePoint: parsed.data.linePoint,
      playerName: parsed.data.playerName,
      playerEspnId: resolvedPlayer?.espnId ?? null,
      playerPhotoUrl: resolvedPlayer?.photoUrl ?? null,
      playerTeam: resolvedPlayer?.team ?? null,
    },
  });

  await logActivity({
    actorId: session.user.id,
    actorEmail: session.user.email,
    action: "pick.create",
    targetType: "Pick",
    targetId: pick.id,
    detail: `${pick.matchup} — ${pick.selection} @ ${pick.odds}`,
  });

  // Where this was posted from, for the monthly-prize integrity view. After
  // the response, and swallowed inside, so it can never cost someone a pick.
  after(() => logHandicapperIp(request, handicapper.id, handicapper.userId, "pick.create"));

  // Teach the team directory the names on this matchup, so the next person to
  // type one gets spell-checked against it. Only sides that actually resolve a
  // crest are kept, which is what stops a typo being learned and then offered
  // back as the correction for itself.
  after(() => rememberMatchupTeams(pick.sport, pick.matchup));

  // Notify the handicapper's followers and subscribers after the response.
  after(() =>
    notifyNewPick({
      id: pick.id,
      sport: pick.sport,
      matchup: pick.matchup,
      selection: pick.selection,
      playerName: pick.playerName,
      odds: pick.odds,
      isPremium: pick.isPremium,
      handicapper: {
        id: handicapper.id,
        userId: handicapper.userId,
        handle: handicapper.handle,
        displayName: handicapper.displayName,
      },
    })
  );

  return NextResponse.json({ pick }, { status: 201 });
}

// Create a PARLAY pick: store each leg and set the parent Pick's odds to the
// combined (multiplied) American odds.
async function createParlay(
  request: Request,
  body: unknown,
  handicapper: { id: string; userId: string; handle: string; displayName: string },
  actorEmail: string | null | undefined
) {
  const handicapperId = handicapper.id;
  const actorId = handicapper.userId;
  const parsed = createParlaySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: firstValidationError(parsed.error, "Check the parlay and try again.") },
      { status: 400 }
    );
  }

  const eventStartsAt = new Date(parsed.data.eventStartsAt);
  if (Number.isNaN(eventStartsAt.getTime())) {
    return NextResponse.json({ error: "Invalid event start time" }, { status: 400 });
  }
  if (eventStartsAt.getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "This game has already started — you can't post a tip on it." },
      { status: 400 }
    );
  }

  const { legs, sport, units, analysis, isPremium } = parsed.data;
  const combinedOdds = combineParlayOdds(legs.map((l) => l.odds));

  const pick = await prisma.pick.create({
    data: {
      handicapperId,
      sport: sport as PickSport,
      matchup: `${legs.length}-leg parlay`,
      betType: "PARLAY",
      selection: legs.map((l) => l.selection).join(" + "),
      odds: combinedOdds,
      units,
      analysis,
      isPremium,
      eventStartsAt,
      parlayLegs: {
        create: legs.map((l, i) => ({
          sport: (l.sport as PickSport | undefined) ?? null,
          league: l.league ?? null,
          matchup: l.matchup,
          selection: l.selection,
          odds: l.odds,
          order: i,
        })),
      },
    },
    include: { parlayLegs: { orderBy: { order: "asc" } } },
  });

  await logActivity({
    actorId,
    actorEmail,
    action: "pick.create",
    targetType: "Pick",
    targetId: pick.id,
    detail: `${legs.length}-leg parlay @ ${combinedOdds}`,
  });

  after(() => logHandicapperIp(request, handicapper.id, handicapper.userId, "pick.create"));

  after(() =>
    notifyNewPick({
      id: pick.id,
      sport: pick.sport,
      matchup: pick.matchup,
      selection: `${legs.length}-leg parlay`,
      odds: pick.odds,
      isPremium: pick.isPremium,
      handicapper: {
        id: handicapper.id,
        userId: handicapper.userId,
        handle: handicapper.handle,
        displayName: handicapper.displayName,
      },
    })
  );

  return NextResponse.json({ pick }, { status: 201 });
}
