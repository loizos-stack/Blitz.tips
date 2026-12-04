import "server-only";
import { prisma } from "@/lib/prisma";
import { sendEmailBatch, type BatchFailure } from "@/lib/email";
import { emailWrapper } from "@/lib/email-template";
import { unsubscribeUrl, unsubscribePostUrl } from "@/lib/unsubscribe";
import { trackLinks } from "@/lib/email-links";

/**
 * Sending one email to a list of people.
 *
 * Extracted from the admin email route so the scheduled sends share its
 * behaviour rather than reimplementing it. Batching, the unsubscribe headers
 * and the delivery bookkeeping were all tuned against a real rate limit and a
 * real half-failed send; a second copy of that logic in a cron would drift from
 * this one and only be found out by a send going wrong.
 */

export const BROADCAST_AUDIENCES = ["ALL", "HANDICAPPERS", "CUSTOMERS", "CONTEST_ENTRANTS"] as const;
export type BroadcastAudience = (typeof BROADCAST_AUDIENCES)[number];

export interface Recipient {
  id: string;
  email: string;
}

/** Admin-authored content, but strip the obviously dangerous bits anyway. */
export function sanitizeHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");
}

export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * How recently someone must have received this subject to be skipped.
 *
 * A day, because the case this serves is "that send half failed, let me run it
 * again" — which happens within minutes, not weeks. A deliberate re-run of the
 * same subject next week is a different message to the same people, and
 * blocking it would be the guard overreaching.
 */
export const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** What counts as "the same email" — case and stray spacing shouldn't matter. */
export const subjectKeyOf = (subject: string) => subject.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Everyone a broadcast to this audience would reach.
 *
 * A broadcast is non-operational, so it only goes to users who haven't
 * unsubscribed (notifyEmail), and each one carries a per-user unsubscribe link.
 */
export async function broadcastRecipients(audience: BroadcastAudience): Promise<Recipient[]> {
  const where =
    audience === "HANDICAPPERS"
      ? { handicapper: { isNot: null } }
      : audience === "CUSTOMERS"
        ? { handicapper: { is: null } }
        : audience === "CONTEST_ENTRANTS"
          ? { contestEntries: { some: {} } }
          : {};

  return prisma.user.findMany({
    where: { ...where, notifyEmail: true },
    select: { id: true, email: true },
  });
}

/**
 * Split a recipient list into who still needs this and who already has it.
 *
 * Matches on arrival, not on attempt: EmailDelivery only holds successes, so
 * the eighteen people a rate limit refused are still in `send` while the ten
 * who got it are not. That is the entire behaviour anyone wants from a resend.
 */
export async function partitionByRecentDelivery(
  recipients: Recipient[],
  subject: string,
  now: Date
): Promise<{ send: Recipient[]; skipped: Recipient[] }> {
  if (recipients.length === 0) return { send: [], skipped: [] };

  const already = await prisma.emailDelivery.findMany({
    where: {
      subjectKey: subjectKeyOf(subject),
      email: { in: recipients.map((r) => r.email) },
      sentAt: { gte: new Date(now.getTime() - DEDUPE_WINDOW_MS) },
    },
    select: { email: true },
  });
  const seen = new Set(already.map((a) => a.email));
  return {
    send: recipients.filter((r) => !seen.has(r.email)),
    skipped: recipients.filter((r) => seen.has(r.email)),
  };
}

export interface DeliveryResult {
  sent: number;
  failed: number;
  failures: BatchFailure[];
}

/**
 * Send one message to many, in batches, recording who received it.
 *
 * `isBroadcast` is what decides whether an unsubscribe footer and header go on
 * and whether deliveries are recorded — a message to one named person is
 * correspondence, not a list, and has neither.
 */
export async function deliver({
  recipients,
  subject,
  bodyHtml,
  text,
  audience,
  isBroadcast,
  now = new Date(),
}: {
  recipients: Recipient[];
  subject: string;
  bodyHtml: string;
  text: string;
  audience: string;
  isBroadcast: boolean;
  now?: Date;
}): Promise<DeliveryResult> {
  let sent = 0;
  const failures: BatchFailure[] = [];

  // One request per 100 recipients, not one per recipient.
  //
  // This used to fire ten concurrent sends per chunk, which is ten requests
  // against a limit counted in requests per second. A 28-person send delivered
  // the first ten and failed the remaining eighteen — the shape of a burst
  // going through a token bucket, not of a bad mailing list. The batch
  // endpoint carries up to 100 messages in a single call, so the limit stops
  // deciding who gets the email.
  const BATCH = 100;
  for (let i = 0; i < recipients.length; i += BATCH) {
    const chunk = recipients.slice(i, i + BATCH);
    const result = await sendEmailBatch(
      chunk.map((r) => ({
        to: r.email,
        subject,
        // Links are rewritten per recipient, so a click is attributable to
        // the person it was sent to rather than to the campaign alone. Only on
        // a broadcast: correspondence with one named person is a letter, and
        // putting a tracker in a letter is a different thing entirely.
        html: (() => {
          const wrapped = emailWrapper({
            bodyHtml,
            ...(isBroadcast ? { unsubscribeUrl: unsubscribeUrl(r.id) } : {}),
          });
          return isBroadcast
            ? trackLinks(wrapped, { campaign: subjectKeyOf(subject), userId: r.id })
            : wrapped;
        })(),
        text,
        ...(isBroadcast ? { listUnsubscribeUrl: unsubscribePostUrl(r.id) } : {}),
      }))
    );
    sent += result.sent;
    failures.push(...result.failures);

    // Record arrivals, not attempts. Everyone in this chunk the provider did
    // not name as a failure got the message, so a resend must skip them —
    // and everyone it did name must stay eligible for the retry.
    if (isBroadcast) {
      const rejected = new Set(result.failures.map((f) => f.email));
      const delivered = chunk.filter((r) => !rejected.has(r.email));
      if (delivered.length > 0) {
        await prisma.emailDelivery
          .createMany({
            data: delivered.map((r) => ({
              userId: r.id,
              email: r.email,
              subjectKey: subjectKeyOf(subject),
              subject,
              audience,
              sentAt: now,
            })),
          })
          // A lost delivery record costs a duplicate on the next resend. Losing
          // the send itself because bookkeeping failed would cost more.
          .catch((e) => console.error("[email] recording deliveries failed:", e));
      }
    }
  }

  return { sent, failed: failures.length, failures };
}
