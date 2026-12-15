import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  verifyResendSignature,
  parseResendEvent,
  isRetryableWriteFailure,
} from "@/lib/resend-webhook";

export const dynamic = "force-dynamic";

/**
 * Resend's delivery events: sent, delivered, opened, clicked, bounced,
 * complained, delayed.
 *
 * Point Resend at https://blitz.tips/api/webhooks/resend and put the signing
 * secret it gives you in RESEND_WEBHOOK_SECRET. That variable already existed
 * and was read by nothing, which is the same as not having it.
 *
 * ## Why this is worth having even before anything reads it
 *
 * None of this is retrievable afterwards. Resend's contacts API returns an
 * address, a name and whether it is unsubscribed — there is no open count, no
 * bounce history, nothing to query later. The only record of a bounce is the
 * webhook that fired at the time, so every day without this endpoint is a day
 * of list health that cannot be reconstructed.
 *
 * ## 200 for a payload we cannot read, 503 for a database that is busy
 *
 * A non-2xx makes Resend retry, so a payload this code cannot read must not
 * fail: an unknown event type or a missing field would otherwise have Resend
 * redelivering the same broken event for a day to no benefit.
 *
 * "A database hiccup" used to be lumped in with those, and that was wrong. It
 * is the one failure where retrying is the entire remedy, and swallowing it
 * loses the event for good — which this endpoint exists to prevent. A send
 * fires dozens of events at once, each its own lambda, and they can exhaust
 * the connection pool; those come back as 503 so Resend sends them again on
 * its own backoff. See isRetryableWriteFailure for why that is safe here.
 *
 * A bad signature is refused loudly, and that one is never retried into
 * working.
 */
export async function POST(request: Request) {
  // The exact bytes that were signed. Parsing and re-serialising changes key
  // order and whitespace, and the signature is over the bytes.
  const rawBody = await request.text();

  const check = verifyResendSignature(
    rawBody,
    {
      id: request.headers.get("svix-id"),
      timestamp: request.headers.get("svix-timestamp"),
      signature: request.headers.get("svix-signature"),
    },
    process.env.RESEND_WEBHOOK_SECRET
  );

  if (!check.ok) {
    // Named, not silent. A webhook that answers 401 with no reason looks
    // exactly like one that was never configured.
    console.error(`[resend-webhook] rejected: ${check.reason}`);
    return NextResponse.json({ error: check.reason }, { status: 401 });
  }

  const svixId = request.headers.get("svix-id")!;

  try {
    const event = parseResendEvent(JSON.parse(rawBody));
    if (!event) {
      console.warn(`[resend-webhook] ${svixId}: no recipient or type in payload; ignored`);
      return NextResponse.json({ ok: true, ignored: true });
    }

    // One row per recipient. A single event can name several, and a bounce for
    // one of them is not a bounce for the others.
    //
    // skipDuplicates makes a retry a no-op: svixId is unique, and Resend
    // redelivers anything it did not get a 2xx for.
    const { count } = await prisma.emailEvent.createMany({
      data: event.emails.map((email, i) => ({
        // The unique key is the delivery, so a multi-recipient event needs a
        // distinct one per row.
        svixId: event.emails.length === 1 ? svixId : `${svixId}:${i}`,
        type: event.type,
        email,
        resendEmailId: event.resendEmailId,
        subject: event.subject,
        bounceType: event.bounceType,
        detail: event.detail,
        occurredAt: event.occurredAt,
      })),
      skipDuplicates: true,
    });

    if (count > 0 && (event.type === "email.bounced" || event.type === "email.complained")) {
      // The two that mean "stop sending here". Logged so a spike is visible
      // without opening the admin panel.
      console.log(
        `[resend-webhook] ${event.type} ${event.bounceType ?? ""} ${event.emails.join(", ")}` +
          (event.detail ? ` — ${event.detail}` : "")
      );
    }

    return NextResponse.json({ ok: true, stored: count });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);

    if (isRetryableWriteFailure(e)) {
      // Hand it back. The event is real and readable; only our side was
      // momentarily unable to store it, and Resend keeps trying for about a
      // day. Retry-After keeps a burst from coming straight back at a pool
      // that has not recovered yet.
      console.error(`[resend-webhook] ${svixId}: ${message} — returning 503 so Resend retries`);
      return NextResponse.json(
        { error: "could not store the event; please retry" },
        { status: 503, headers: { "Retry-After": "30" } }
      );
    }

    // 200. Resend has done its job and this payload will fail identically
    // however many times it is sent.
    console.error(`[resend-webhook] ${svixId}: ${message}`);
    return NextResponse.json({ ok: true, stored: 0 });
  }
}
