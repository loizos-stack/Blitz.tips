import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import {
  broadcastRecipients,
  deliver,
  htmlToText,
  partitionByRecentDelivery,
} from "@/lib/broadcast";
import { leaderboardEmail } from "@/lib/email-leaderboard";
import {
  isPrizeMonth,
  prizeMonth,
  previousMonth,
  recordMonth,
  recordedAwards,
} from "@/lib/monthly-prizes";

export const maxDuration = 60;

/**
 * The monthly leaderboard email: last month's winners and the new board.
 *
 * Authorized by CRON_SECRET (Vercel sends it automatically once the env var
 * exists) or by an admin from the panel — the same gate as the auto-settler
 * and the subscriber digest.
 *
 * Scheduled for the 2nd rather than the 1st. The auto-settler runs at 04:00
 * UTC, so a game that finished late on the last evening of the month in the
 * Americas is still ungraded when the 1st's run starts, and settles on the
 * 2nd's. Announcing winners before those land would publish a table that then
 * changed, which is the one thing this site promises never happens.
 *
 * `?dryRun=1` renders the email and counts the audience without sending, which
 * is how to check the copy against real winners before it goes to the list.
 * `?board=YYYY-MM` sends for a specific month, for a send that was missed.
 */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const isCron = cronSecret && request.headers.get("authorization") === `Bearer ${cronSecret}`;
  const isAdmin = !isCron && (await requirePermission("system"));
  if (!isCron && !isAdmin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const dryRun = params.get("dryRun") === "1";
  const board = params.get("board")?.trim() || prizeMonth();
  if (!/^\d{4}-\d{2}$/.test(board)) {
    return NextResponse.json({ error: `Not a month: ${board}` }, { status: 400 });
  }
  const previous = previousMonth(board);

  // Freeze last month before naming anyone. recordMonth refuses a month that
  // has not ended, so this cannot publish a result that is still moving, and
  // it is idempotent — a month already recorded stays as recorded.
  //
  // Skipped entirely on a dry run, because recordMonth WRITES. A dry run that
  // froze a month's winners would be a preview with a permanent side effect,
  // and the one thing someone checking their copy does not expect is to have
  // published the result by looking at it.
  let recorded: { recorded: number; error?: string } | null = null;
  if (isPrizeMonth(previous) && !dryRun) {
    recorded = await recordMonth(previous);
  }

  const winners = isPrizeMonth(previous) ? await recordedAwards(previous) : [];
  const { subject, preheader, bodyHtml } = leaderboardEmail({ board, previous, winners });

  const audience = "ALL" as const;
  const all = await broadcastRecipients(audience);
  const now = new Date();
  const { send, skipped } = await partitionByRecentDelivery(all, subject, now);

  if (dryRun) {
    return NextResponse.json({
      dryRun: true,
      board,
      previous,
      // Nothing was written. If the month is not frozen yet, `winners` is
      // empty here and the real run is what records it — so an empty podium in
      // a dry run means "not recorded yet", not "nobody qualified".
      recordedAlready: winners.length > 0,
      wouldRecord: isPrizeMonth(previous) && winners.length === 0,
      winners: winners.map((w) => ({ rank: w.rank, handle: w.handle, prizeCents: w.prizeCents })),
      subject,
      preheader,
      recipients: all.length,
      wouldSend: send.length,
      skippedAsAlreadyDelivered: skipped.length,
      bodyHtml,
    });
  }

  if (send.length === 0) {
    return NextResponse.json({ board, previous, sent: 0, failed: 0, skipped: skipped.length });
  }

  const { sent, failed, failures } = await deliver({
    recipients: send,
    subject,
    bodyHtml,
    text: htmlToText(bodyHtml),
    audience,
    isBroadcast: true,
    now,
  });

  console.info(
    `[leaderboard-email] ${board} (winners from ${previous}): ${sent} sent, ${failed} failed, ${skipped.length} skipped`
  );

  return NextResponse.json({
    board,
    previous,
    // What freezing the month did, so a run that could not record it (a month
    // still open, a database error) says so rather than quietly mailing a
    // board with no winners on it.
    recorded,
    winners: winners.length,
    sent,
    failed,
    skipped: skipped.length,
    reasons: [...new Set(failures.map((f) => f.reason))].slice(0, 5),
  });
}
