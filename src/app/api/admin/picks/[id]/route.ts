import { NextResponse, after } from "next/server";
import { revalidateTag } from "next/cache";
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { resolveStartTime } from "@/lib/board-start-time";
import { formatOdds, unitProfit } from "@/lib/odds";
import { requirePermission } from "@/lib/permissions";
import { logAdmin } from "@/lib/audit";
import { notifyPickSettled } from "@/lib/notifications";
import { correctPickSchema, settlePickSchema } from "@/lib/validations";
import { resolvePlayer } from "@/lib/player-lookup";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePermission("picks");
  if (!ctx) return NextResponse.json({ error: "Not permitted" }, { status: 403 });
  const session = ctx.session;

  const { id } = await params;
  const body = await request.json().catch(() => ({}));

  // Two different edits arrive here: grading a pick, and correcting what it
  // says. They are told apart by the payload rather than by separate routes so
  // the row controls all stay pointed at one URL.
  if (!(body && typeof body === "object" && "result" in body)) {
    return correctPick(session, id, body);
  }

  const parsed = settlePickSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid result" }, { status: 400 });
  }

  // Who the pick belongs to, and whether this grade is its first. Read before
  // the write because the announcement below must fire only on a PENDING →
  // decided move: this is also the route corrections come through, and a pick
  // re-graded days later must not be announced twice — a LOSS corrected to a
  // WIN would otherwise be posted as though it had just won.
  const before = await prisma.pick.findUnique({
    where: { id },
    select: {
      result: true,
      handicapper: { select: { id: true, userId: true, handle: true, displayName: true } },
    },
  });
  if (!before) return NextResponse.json({ error: "Pick not found" }, { status: 404 });

  const updated = await prisma.pick.update({
    where: { id },
    data: {
      result: parsed.data.result,
      settledAt: parsed.data.result === "PENDING" ? null : new Date(),
      settledBy: parsed.data.result === "PENDING" ? null : session.user.id,
    },
  });
  await logAdmin(session, "pick.settle", "Pick", id, `result=${parsed.data.result}`);

  // The announcement a graded pick gets from its handicapper's own grading and
  // from the auto-settler. Without it, a pick graded here settled in silence —
  // no push, no Telegram, no Discord, no win posted to X — while the identical
  // pick graded by its handicapper told everyone, and grading from Admin is how
  // a whole slate gets cleared. Sent after the response, like the new-pick
  // fan-out, so one slow channel cannot hold up the next grade in a sweep.
  if (before.result === "PENDING") {
    after(() =>
      notifyPickSettled({
        id: updated.id,
        matchup: updated.matchup,
        selection: updated.selection,
        playerName: updated.playerName,
        odds: updated.odds,
        units: updated.units,
        result: updated.result,
        handicapper: before.handicapper,
      })
    );
  }

  return NextResponse.json({ ok: true });
}

/** "—" for an absent value, so an audit line reads as a change either way. */
function shown(v: string | number | null | undefined): string {
  return v === null || v === undefined || v === "" ? "—" : String(v);
}

/** Signed units, the way the site writes them everywhere else. */
const signed = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}u`;

/**
 * Correct the wording of a pick.
 *
 * A handicapper cannot do this at all: `/api/picks/[id]` refuses to touch a
 * graded pick and tells them to contact support, which is what this is. The
 * correction is deliberately loud rather than silent — the before and after of
 * every field that moved goes into the admin log, because "nothing editable
 * after" is the site's central claim and an edit that leaves no trace would
 * quietly make it untrue.
 */
async function correctPick(session: Session, id: string, body: unknown) {
  const parsed = correctPickSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid correction" },
      { status: 400 }
    );
  }

  const before = await prisma.pick.findUnique({
    where: { id },
    select: {
      matchup: true,
      selection: true,
      playerName: true,
      // Needed to re-resolve a corrected player against the right league.
      sport: true,
      linePoint: true,
      odds: true,
      // Not editable here, but both feed the profit this correction moves.
      units: true,
      result: true,
      eventStartsAt: true,
    },
  });
  if (!before) return NextResponse.json({ error: "Pick not found" }, { status: 404 });

  const data = parsed.data;
  const after = { ...before, ...data };

  // The trap this guard exists for: swapping the player in `selection` while
  // leaving `playerName` behind would display the new player's bet and grade
  // the old player's stat line. Only checked when the text actually moved, so
  // fixing a matchup typo on a prop stays a one-field edit.
  if (
    data.selection !== undefined &&
    data.selection !== before.selection &&
    after.playerName &&
    !after.selection.toLowerCase().includes(after.playerName.toLowerCase())
  ) {
    return NextResponse.json(
      {
        error: `This pick is graded against "${after.playerName}", who the new selection no longer names. Correct the Player field too, or clear it to fall back to grading from the selection text.`,
      },
      { status: 409 }
    );
  }

  // The kick-off is a string on the way in and a Date in the row, so it is
  // resolved and compared separately from the plain scalar fields below.
  //
  // The board still gets the last word, exactly as it does when a pick is
  // posted: if this fixture is on the board, a typed time that disagrees with
  // it is the same mistake whoever types it. For a game the board does not
  // carry, the typed value stands and the admin has full control.
  let startsAt: Date | null = null;
  if (data.eventStartsAt !== undefined) {
    const typed = new Date(data.eventStartsAt);
    if (Number.isNaN(typed.getTime())) {
      return NextResponse.json({ error: "Invalid event start time" }, { status: 400 });
    }
    startsAt = await resolveStartTime(before.sport, after.matchup, typed);
  }
  const startsAtChanged =
    startsAt !== null && startsAt.getTime() !== before.eventStartsAt.getTime();

  const { eventStartsAt: _typedStart, ...scalars } = data;
  const changed = (Object.keys(scalars) as (keyof typeof scalars)[]).filter(
    (k) => scalars[k] !== before[k]
  );
  if (startsAtChanged) changed.push("eventStartsAt" as never);
  if (changed.length === 0) return NextResponse.json({ ok: true, unchanged: true });

  // Correcting WHO the prop is on has to re-resolve the photo and the club.
  // The pick froze both when it was written, which is right until the name
  // itself turns out to be wrong — and then the frozen answer belongs to a
  // different person. Leaving it would put the previous player's face above
  // the new player's bet, which is the exact failure the resolver's refusal to
  // guess exists to prevent, arriving through the back door.
  //
  // An unmatched new name clears both rather than keeping the old ones: no
  // photo is always better than someone else's.
  const playerChanged = changed.includes("playerName");
  const resolved = playerChanged ? await resolvePlayer(before.sport, after.playerName) : null;

  await prisma.pick.update({
    where: { id },
    data: {
      ...scalars,
      ...(startsAtChanged ? { eventStartsAt: startsAt! } : {}),
      ...(playerChanged
        ? {
            playerEspnId: resolved?.espnId ?? null,
            playerPhotoUrl: resolved?.photoUrl ?? null,
            playerTeam: resolved?.team ?? null,
          }
        : {}),
    },
  });

  // What the price change actually did to the record. Units won is computed
  // from odds on every read, so this is not a second write — it is the same
  // arithmetic the leaderboard is about to do, said out loud in the audit log
  // and handed back to the admin who made the change.
  const repricedFrom = unitProfit(before.odds, before.units, before.result);
  const repricedTo = unitProfit(after.odds, before.units, before.result);
  const profitMoved = changed.includes("odds") && repricedTo !== repricedFrom;

  const detail = changed
    .map((k) =>
      k === "odds"
        ? `odds: ${formatOdds(before.odds)} → ${formatOdds(after.odds)}`
        : `${k}: ${shown(before[k])} → ${shown(data[k])}`
    )
    .join("; ");

  await logAdmin(
    session,
    "pick.correct",
    "Pick",
    id,
    profitMoved
      ? `${detail}; units won: ${signed(repricedFrom)} → ${signed(repricedTo)}`
      : detail
  );

  // The figures are cached for a minute and tagged "handicappers". Without
  // this the leaderboard, the directory and the profile would keep serving the
  // old price's profit for up to 60 seconds after the correction was saved,
  // which is exactly the window in which someone checks whether it worked.
  //
  // `expire: 0` rather than the "max" profile the docs suggest: "max" is
  // stale-while-revalidate, which would serve the old number once more before
  // refreshing. This is a read-your-own-writes case — the admin saves a price
  // and looks straight at the board — so the next read waits for fresh data.
  // updateTag(), which is built for exactly this, is Server-Actions-only and
  // cannot be called from a route handler.
  if (changed.includes("odds")) revalidateTag("handicappers", { expire: 0 });

  return NextResponse.json({
    ok: true,
    ...(profitMoved
      ? { unitsWon: { from: repricedFrom, to: repricedTo } }
      : {}),
  });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePermission("picks");
  if (!ctx) return NextResponse.json({ error: "Not permitted" }, { status: 403 });
  const session = ctx.session;

  const { id } = await params;
  const pick = await prisma.pick.delete({ where: { id } });
  await logAdmin(session, "pick.delete", "Pick", id, `${pick.matchup} — ${pick.selection}`);
  return NextResponse.json({ ok: true });
}
