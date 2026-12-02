import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import {
  isPrizeMonth,
  monthWindow,
  prizeMonth,
  previousMonth,
  recordMonth,
  recordedAwards,
} from "@/lib/monthly-prizes";

export const maxDuration = 60;

/**
 * Freezes each finished month's winners, so the result is published without
 * anyone having to remember to publish it.
 *
 * Runs daily and does nothing on most days. A month is recorded once, and
 * recordMonth is an upsert, so a repeat is a no-op that corrects figures
 * without clearing a payment already made.
 *
 * Deliberately separate from the leaderboard email, which also records before
 * it sends. That call stays as a safety net — the email must never name an
 * unrecorded month — but recording is the more important of the two jobs and
 * should not depend on a send succeeding. A month frozen here is on the site's
 * prize board whether or not the email ever goes out.
 */

/**
 * How long after a month ends before its winners can be frozen.
 *
 * The auto-settler runs at 04:00 UTC, so a game finishing late on the last
 * evening of the month in the Americas is still ungraded hours into the 1st
 * and only settles on the 2nd's run. Recording before those land would publish
 * a table that then changed, which is the one thing this site promises never
 * happens. A day of grace puts the first attempt safely after that run.
 */
const SETTLE_GRACE_MS = 24 * 60 * 60 * 1000;

/** How far back to look, so a month missed while this was down is still caught. */
const SWEEP_MONTHS = 3;

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const isCron = cronSecret && request.headers.get("authorization") === `Bearer ${cronSecret}`;
  const isAdmin = !isCron && (await requirePermission("system"));
  if (!isCron && !isAdmin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dryRun = new URL(request.url).searchParams.get("dryRun") === "1";
  const now = Date.now();

  // Walk back from the month before this one.
  const months: string[] = [];
  let m = previousMonth(prizeMonth());
  for (let i = 0; i < SWEEP_MONTHS; i++) {
    months.push(m);
    m = previousMonth(m);
  }

  const report: {
    month: string;
    action:
      | "recorded"
      | "already recorded"
      | "no qualifiers"
      | "too soon"
      | "before the prize started"
      | "would record";
    winners?: number;
    error?: string;
  }[] = [];

  for (const month of months) {
    if (!isPrizeMonth(month)) {
      report.push({ month, action: "before the prize started" });
      continue;
    }
    if (now < monthWindow(month).end.getTime() + SETTLE_GRACE_MS) {
      report.push({ month, action: "too soon" });
      continue;
    }
    const existing = await recordedAwards(month);
    if (existing.length > 0) {
      report.push({ month, action: "already recorded", winners: existing.length });
      continue;
    }
    if (dryRun) {
      report.push({ month, action: "would record" });
      continue;
    }
    const res = await recordMonth(month);
    // A month nobody qualified in records nothing, which is indistinguishable
    // from "not recorded yet" on the next run — so it is reported as what it
    // is rather than as work done, and the daily log stops reading as though
    // the same month were being recorded over and over.
    report.push({
      month,
      action: res.recorded > 0 ? "recorded" : "no qualifiers",
      winners: res.recorded,
      ...(res.error ? { error: res.error } : {}),
    });
    console.info(`[record-month] ${month}: recorded ${res.recorded} winners${res.error ? ` (${res.error})` : ""}`);
  }

  return NextResponse.json({ dryRun, report });
}
