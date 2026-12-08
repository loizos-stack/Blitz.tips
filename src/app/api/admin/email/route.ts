import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/permissions";
import { logAdmin } from "@/lib/audit";
// Both paths go through the batch sender — a message to one person is simply
// a batch of one, and sharing the path means they fail and report the same way.
// The sending itself lives in lib/broadcast, shared with the scheduled sends.
import {
  DEDUPE_WINDOW_MS,
  broadcastRecipients,
  deliver,
  htmlToText,
  partitionByRecentDelivery,
  sanitizeHtml,
  type BroadcastAudience,
  type Recipient,
} from "@/lib/broadcast";

const AUDIENCES = ["ALL", "HANDICAPPERS", "CUSTOMERS", "CONTEST_ENTRANTS", "USER"] as const;
type Audience = (typeof AUDIENCES)[number];

/**
 * "USER" is a message to one named person, and it is deliberately NOT a
 * one-recipient broadcast. Two things differ:
 *
 *  - It ignores the notifyEmail opt-out. Unsubscribing turns off
 *    announcements; it is not a request never to be replied to, and an admin
 *    answering someone who wrote in should not find the reply silently
 *    dropped.
 *  - It carries no unsubscribe footer, because there is no list to leave.
 *    This is the rule email-template.ts already states: an unsubscribe line is
 *    for marketing, transactional mail leaves it undefined.
 *
 * What keeps that from being a hole: one recipient, chosen from a lookup
 * rather than typed, and the audit line names them.
 */

export async function POST(request: Request) {
  const ctx = await requirePermission("emails");
  if (!ctx) return NextResponse.json({ error: "Not permitted" }, { status: 403 });
  const session = ctx.session;

  const body = await request.json().catch(() => ({}));
  const audience: Audience = AUDIENCES.includes(body.audience) ? body.audience : "ALL";
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const rawHtml = typeof body.html === "string" ? body.html.trim() : "";

  if (!subject || !rawHtml) {
    return NextResponse.json({ error: "Subject and message are required" }, { status: 400 });
  }

  let recipients: Recipient[];
  /** The audit line's target — who this actually went to. */
  let auditTarget: string = audience;

  if (audience === "USER") {
    const userId = typeof body.userId === "string" ? body.userId : "";
    const user = userId
      ? await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true } })
      : null;
    if (!user) {
      return NextResponse.json({ error: "Pick someone to send this to." }, { status: 400 });
    }
    recipients = [user];
    auditTarget = user.email;
  } else {
    recipients = await broadcastRecipients(audience as BroadcastAudience);
  }

  const isBroadcast = audience !== "USER";
  const now = new Date();

  // The guard applies to broadcasts only. A message to one named person is
  // correspondence — writing to the same person twice about the same thing is
  // a normal thing to do, and silently refusing it would be baffling.
  // `resend: true` from the composer's "send anyway" overrides it.
  const skipRecent = isBroadcast && body.resend !== true;
  const { send: toSend, skipped } = skipRecent
    ? await partitionByRecentDelivery(recipients, subject, now)
    : { send: recipients, skipped: [] as Recipient[] };

  // Asked before the confirm dialog, so the numbers in it are the real ones.
  if (body.action === "check") {
    return NextResponse.json({
      total: recipients.length,
      skipped: skipped.length,
      willSend: toSend.length,
      windowHours: DEDUPE_WINDOW_MS / 3_600_000,
    });
  }

  if (toSend.length === 0) {
    return NextResponse.json({
      sent: 0,
      failed: 0,
      skipped: skipped.length,
      audience,
      reasons: [],
      failedSample: [],
    });
  }

  recipients = toSend;

  const bodyHtml = sanitizeHtml(rawHtml);
  const text = htmlToText(rawHtml);

  const { sent, failed, failures } = await deliver({
    recipients,
    subject,
    bodyHtml,
    text,
    audience,
    isBroadcast,
  });

  await logAdmin(
    session,
    "email.send",
    isBroadcast ? "Broadcast" : "DirectEmail",
    auditTarget,
    `"${subject}" → ${sent} sent, ${failed} failed` +
      (skipped.length ? `, ${skipped.length} skipped as already delivered` : "") +
      (failed ? ` (${[...new Set(failures.map((f) => f.reason))].slice(0, 3).join("; ")})` : "")
  );

  // The reasons go back to the sender, not just the tally. A bare "18 failed"
  // sends someone to the logs to find out whether their list is wrong or the
  // provider refused them, and until now the logs did not say either.
  return NextResponse.json({
    sent,
    failed,
    skipped: skipped.length,
    audience,
    reasons: [...new Set(failures.map((f) => f.reason))].slice(0, 5),
    failedSample: failures.slice(0, 10),
  });
}
