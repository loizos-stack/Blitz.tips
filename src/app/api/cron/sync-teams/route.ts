import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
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
 * ?sport=NBA limits the sweep. The crest lookups are one HTTP call per team
 * name not already known, so a first run across every sport can outlast the
 * 60s budget — and a timeout mid-sweep leaves some leagues seeded and others
 * not, with nothing in the response to say which.
 */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const isCron = cronSecret && request.headers.get("authorization") === `Bearer ${cronSecret}`;
  const isAdmin = !isCron && (await requirePermission("system"));
  if (!isCron && !isAdmin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sport = new URL(request.url).searchParams.get("sport");
  if (sport && !(sport in SPORT_LABELS)) {
    return NextResponse.json({ error: "Unknown sport" }, { status: 400 });
  }

  const report = await syncTeams((sport as PickSport) ?? undefined);
  return NextResponse.json({ ok: true, ...report });
}
