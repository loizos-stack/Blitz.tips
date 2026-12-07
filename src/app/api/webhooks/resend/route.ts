import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyResendSignature, parseResendEvent } from "@/lib/resend-webhook";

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
 * ## Always 200 once the signature checks out
 *
 * A non-2xx makes Resend retry, so a payload this code cannot read must not
 * fail: an unknown event type, a missing field or a database hiccup would
 * otherwise have Resend redelivering the same broken event for a day. Only a
 * bad signature is refused, and that one is worth refusing loudly.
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
    // Deliberately 200. Resend has done its job; the failure is ours, and
    // making it retry a payload we cannot read helps nobody.
    console.error(`[resend-webhook] ${svixId}: ${e instanceof Error ? e.message : e}`);
    return NextResponse.json({ ok: true, stored: 0 });
  }
}
