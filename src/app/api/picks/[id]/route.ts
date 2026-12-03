import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { settlePickSchema } from "@/lib/validations";
import { logActivity } from "@/lib/audit";
import { notifyPickSettled } from "@/lib/notifications";
import { isGradableByHandicapper } from "@/lib/pick-visibility";
import { formatDateTime } from "@/lib/date-format";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  const { id } = await params;

  const pick = await prisma.pick.findUnique({ where: { id }, include: { handicapper: true } });
  if (!pick) return NextResponse.json({ error: "Pick not found" }, { status: 404 });
  if (pick.handicapper.userId !== session.user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // A grade is final: once a pick has been settled it can't be re-graded or
  // reverted by the handicapper — that's the integrity promise (no editing
  // records after the fact). Corrections go through an admin.
  if (pick.result !== "PENDING") {
    return NextResponse.json(
      { error: "This tip has already been graded and can't be changed. Contact support if it needs correcting." },
      { status: 409 }
    );
  }

  // A game that has not kicked off has no result to report. Checked here, on
  // the server, because the dashboard's buttons are only a courtesy — this
  // endpoint is reachable directly, and a grade written from it is permanent
  // and counts towards a public record.
  if (!isGradableByHandicapper(pick)) {
    return NextResponse.json(
      {
        error: `This game hasn't started yet, so it can't be graded. It kicks off at ${formatDateTime(
          pick.eventStartsAt
        )} — you can grade it after that, or leave it for automatic settlement.`,
      },
      { status: 409 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = settlePickSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }

  const updated = await prisma.pick.update({
    where: { id },
    data: {
      result: parsed.data.result,
      settledAt: parsed.data.result === "PENDING" ? null : new Date(),
      // Audit who graded it — self-settled picks are flagged in the admin
      // panel so suspicious grading can be spot-checked.
      settledBy: parsed.data.result === "PENDING" ? null : session.user.id,
    },
  });

  // Same announcement a graded pick gets from the auto-settler, so a
  // hand-graded record behaves identically to a machine-graded one.
  await notifyPickSettled({
    id: updated.id,
    matchup: updated.matchup,
    selection: updated.selection,
    playerName: updated.playerName,
    odds: updated.odds,
    units: updated.units,
    result: updated.result,
    handicapper: {
      id: pick.handicapper.id,
      userId: pick.handicapper.userId,
      handle: pick.handicapper.handle,
      displayName: pick.handicapper.displayName,
    },
  });

  await logActivity({
    actorId: session.user.id,
    actorEmail: session.user.email,
    action: "pick.settle",
    targetType: "Pick",
    targetId: updated.id,
    detail: `${updated.matchup} → ${parsed.data.result}`,
  });

  return NextResponse.json({ pick: updated });
}
