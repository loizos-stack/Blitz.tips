import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { syncTeams } from "@/lib/teams";
import { SPORT_LABELS } from "@/lib/utils";
import type { PickSport } from "@prisma/client";

export const maxDuration = 60;

/**
 * Fills the Team table, which is what "did you mean…?" checks a hand-typed
 * matchup against.
 *
 * Authorized exactly like sync-players and auto-settle: the CRON_SECRET bearer
 * token, or an admin with the `system` permission.
 *
 * Not on a schedule, for the same reason sync-players isn't. The table only
 * grows, every pick already adds its own teams as it is posted, and a nightly
 * job quietly half-failing would show up as the spell-check going quiet rather
 * than as an alert. Run it once to seed, and again when a new league starts
 * appearing in picks.
 *
 * The sweep stops itself before the function's 60s limit and reports
 * `truncated` with how many names are left; running it again continues from
 * there, because a name that already has a crest is skipped. It used to simply
 * run until the platform killed it, which surfaced in the admin panel as "Run
 * failed" and left some leagues seeded and others not with no way to tell.
 *
 * ?sport=NBA narrows it to one league, which is still the quickest way to seed
 * a specific one.
 *
 * ?retryUnresolved=1 forgets every name the sweep previously found nothing
 * for, so they are looked up again. Those misses are recorded precisely so
 * they are not retried on every run; this is the escape hatch for when a club
 * has since gained a crest upstream, or a handicapper has fixed a typo.
 */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const isCron = cronSecret && request.headers.get("authorization") === `Bearer ${cronSecret}`;
  const isAdmin = !isCron && (await requirePermission("system"));
  if (!isCron && !isAdmin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const sport = params.get("sport");
  if (sport && !(sport in SPORT_LABELS)) {
    return NextResponse.json({ error: "Unknown sport" }, { status: 400 });
  }

  let forgotten = 0;
  if (params.get("retryUnresolved") === "1") {
    const { count } = await prisma.team.deleteMany({
      where: { source: "unresolved", ...(sport ? { sport: sport as PickSport } : {}) },
    });
    forgotten = count;
  }

  const report = await syncTeams((sport as PickSport) ?? undefined);
  return NextResponse.json({ ok: true, forgotten, ...report });
}
