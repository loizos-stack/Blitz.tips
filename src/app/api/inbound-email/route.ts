import { NextResponse, after } from "next/server";
import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { emailWrapper, escapeHtml } from "@/lib/email-template";
import { ticketIdFromAddresses, ticketRefFromText, parseEmailAddress, stripQuotedReply, htmlToText, ticketReplyAddress } from "@/lib/tickets";
import { notifyAdmins } from "@/lib/admin-alerts";

export const dynamic = "force-dynamic";

const CONTACT_TO = process.env.CONTACT_EMAIL?.trim() || "support@blitz.tips";

/**
 * Inbound-email webhook — threads a customer's email reply back into its ticket
 * so the whole conversation lives in the admin Tickets tab.
 *
 * Flow: check the shared secret → read the JSON the inbound source posts → find
 * the ticket from the per-ticket reply address (or the #REF in the subject) →
 * append the reply as a CUSTOMER message, reopen the ticket, and email the team.
 *
 * Setup (Cloudflare Email Routing): enable Email Routing on a dedicated
 * subdomain (INBOUND_EMAIL_DOMAIN, e.g. "parse.blitz.tips") so your root MX /
 * Google Workspace inbox is untouched, then route that subdomain to the Email
 * Worker in `workers/inbound-email/`. The Worker parses the message and POSTs
 * `{ from, to, subject, text, html }` here with an `Authorization: Bearer
 * <INBOUND_WEBHOOK_SECRET>` header. (A `?token=` query param is also accepted,
 * so any inbound service that can't send headers still works.)
 */
function secretOk(request: Request): boolean {
  const expected = process.env.INBOUND_WEBHOOK_SECRET;
  if (!expected) return false;
  const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const query = new URL(request.url).searchParams.get("token") ?? "";
  const given = bearer || query;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  if (!secretOk(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: {
    from?: string;
    to?: string | string[];
    subject?: string;
    text?: string;
    html?: string;
    // Full raw MIME — sent by the dependency-free Cloudflare Worker so parsing
    // happens here (lets the Worker be pasted straight into the dashboard).
    raw?: string;
  };
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad payload" }, { status: 400 });
  }

  let fromHeader = typeof payload.from === "string" ? payload.from : "";
  let subject = typeof payload.subject === "string" ? payload.subject : "";
  let text = typeof payload.text === "string" ? payload.text : "";
  let html = typeof payload.html === "string" ? payload.html : "";
  /** The `From:` HEADER, which is the human who wrote it. See below. */
  let headerFrom = "";
  let headerName = "";
  /** Headers that mark a message as machine-generated. */
  let autoSubmitted = "";
  let precedence = "";

  // If the source forwarded the raw message, parse it for the body (and fill any
  // missing envelope bits). Envelope from/to already provided by the Worker win.
  if (typeof payload.raw === "string" && payload.raw.length > 0) {
    try {
      const { default: PostalMime } = await import("postal-mime");
      const parsed = await PostalMime.parse(payload.raw);
      text = text || parsed.text || "";
      html = html || parsed.html || "";
      subject = subject || parsed.subject || "";
      if (!fromHeader && parsed.from?.address) fromHeader = parsed.from.address;
      // Kept separately from the envelope sender on purpose. The Worker sends
      // `message.from`, which is the ENVELOPE sender — and a mailbox that
      // auto-forwards into here rewrites that to itself. The `From:` header
      // survives forwarding, so it is the one that names the actual author.
      headerFrom = parsed.from?.address ?? "";
      headerName = parsed.from?.name ?? "";
      const header = (name: string) =>
        parsed.headers?.find((h) => h.key.toLowerCase() === name)?.value ?? "";
      autoSubmitted = header("auto-submitted");
      precedence = header("precedence");
    } catch (err) {
      console.error("[inbound-email] raw MIME parse failed:", err);
    }
  }

  // The recipient carries the per-ticket reply token (reply+<id>@domain).
  const recipients: string[] = Array.isArray(payload.to)
    ? payload.to
    : typeof payload.to === "string"
      ? payload.to.split(",")
      : [];

  // Which ticket? A per-ticket plus address carries the id (if the inbound
  // setup can route one); otherwise match on the #REF that every ticket email
  // carries — first the subject, then the quoted body of the reply.
  let ticket = null;
  const tokenId = ticketIdFromAddresses(recipients);
  if (tokenId) ticket = await prisma.ticket.findUnique({ where: { id: tokenId } });
  if (!ticket) {
    const ref = ticketRefFromText(subject, text, htmlToText(html));
    if (ref) ticket = await prisma.ticket.findFirst({ where: { id: { endsWith: ref } } });
  }
  // Nothing matched, so this is not a reply — it is somebody writing in for the
  // first time. That used to be dropped on the floor with a console warning,
  // which meant mail to support@ or info@ reached nobody unless it happened to
  // quote a ticket reference. It opens a ticket now, which is the whole point
  // of pointing those addresses here.
  if (!ticket) {
    return openTicketFromEmail({
      headerFrom,
      headerName,
      envelopeFrom: fromHeader,
      subject,
      text,
      html,
      autoSubmitted,
      precedence,
      recipients,
    });
  }

  // Only the ticket's own customer can add to its thread. Either address will
  // do: the envelope names the sender when mail arrives directly, the header
  // names them when it was forwarded in.
  const sender = parseEmailAddress(fromHeader);
  const authorAddr = parseEmailAddress(headerFrom || fromHeader);
  const ticketEmail = ticket.email.toLowerCase();
  if (sender !== ticketEmail && authorAddr !== ticketEmail) {
    console.warn(`[inbound-email] sender ${sender}/${authorAddr} != ticket ${ticket.email}; dropping`);
    return NextResponse.json({ ok: true });
  }

  let body = stripQuotedReply(text || htmlToText(html) || "");
  if (!body) body = "(the customer replied, but the message body was empty)";
  if (body.length > 8000) body = body.slice(0, 8000);

  await prisma.ticketMessage.create({ data: { ticketId: ticket.id, author: "CUSTOMER", body } });
  await prisma.ticket.update({ where: { id: ticket.id }, data: { status: "OPEN", updatedAt: new Date() } });

  const ref = ticket.id.slice(-8).toUpperCase();
  after(async () => {
    const htmlBody = emailWrapper({
      preheader: `Customer reply on ticket #${ref}`,
      bodyHtml: `
        <h1 style="font-size:20px;margin:0 0 4px;color:#13161c;">New customer reply</h1>
        <p style="margin:0 0 16px;color:#9ca3af;font-size:13px;">Ticket #${ref}${ticket.subject ? ` &middot; ${escapeHtml(ticket.subject)}` : ""}</p>
        <p style="margin:0 0 12px;color:#13161c;"><strong>${escapeHtml(ticket.name)}</strong> &lt;${escapeHtml(ticket.email)}&gt; wrote:</p>
        <div style="white-space:pre-wrap;line-height:1.6;border-top:1px solid #e5e7eb;padding-top:16px;color:#374151;">${escapeHtml(body)}</div>
        <p style="margin:20px 0 0;color:#9ca3af;font-size:12px;">Open the Tickets tab in the admin panel to reply.</p>
      `,
    });
    await sendEmail({
      to: CONTACT_TO,
      subject: `Re: ${ticket.subject || "support ticket"} — customer reply (#${ref})`,
      html: htmlBody,
      text: `New customer reply on ticket #${ref} from ${ticket.email}:\n\n${body}\n\nOpen the admin Tickets tab to reply.`,
    });
  });

  return NextResponse.json({ ok: true });
}

/**
 * Someone wrote in for the first time — open a ticket for it.
 *
 * What this will NOT open a ticket for, because a catch-all address receives
 * more than customers: a bounce (null envelope sender), anything marked
 * `Auto-Submitted` (out-of-office, vacation responders, delivery reports) and
 * anything sent `Precedence: bulk|junk|list`. Those are machine noise, and a
 * queue full of them is a queue nobody reads.
 *
 * The author is taken from the `From:` HEADER first and the envelope second.
 * That order matters: the safe way to feed real mail in here is to leave the
 * support@ mailbox where it is and auto-forward a copy, and forwarding rewrites
 * the envelope sender to the forwarding mailbox. Trusting the envelope would
 * file every forwarded ticket under support@blitz.tips itself.
 */
async function openTicketFromEmail(input: {
  headerFrom: string;
  headerName: string;
  envelopeFrom: string;
  subject: string;
  text: string;
  html: string;
  autoSubmitted: string;
  precedence: string;
  recipients: string[];
}) {
  const { headerFrom, headerName, envelopeFrom, subject, text, html } = input;

  if (input.autoSubmitted && !/^no$/i.test(input.autoSubmitted.trim())) {
    console.warn("[inbound-email] auto-submitted; not opening a ticket:", subject);
    return NextResponse.json({ ok: true, skipped: "auto-submitted" });
  }
  if (/^(bulk|junk|list)$/i.test(input.precedence.trim())) {
    console.warn("[inbound-email] bulk precedence; not opening a ticket:", subject);
    return NextResponse.json({ ok: true, skipped: "bulk" });
  }

  const email = parseEmailAddress(headerFrom || envelopeFrom);
  // A bounce carries a null envelope sender and no usable From.
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.warn("[inbound-email] no usable sender; not opening a ticket:", envelopeFrom);
    return NextResponse.json({ ok: true, skipped: "no-sender" });
  }
  // Our own outbound mail landing back here would otherwise talk to itself.
  if (email === CONTACT_TO.toLowerCase()) {
    console.warn("[inbound-email] message from our own support address; ignoring");
    return NextResponse.json({ ok: true, skipped: "self" });
  }

  let body = stripQuotedReply(text || htmlToText(html) || "");
  if (!body) body = "(the email arrived with an empty body)";
  if (body.length > 8000) body = body.slice(0, 8000);

  const name = headerName.trim() || email.split("@")[0];
  const cleanSubject = subject.trim().slice(0, 150) || null;

  const ticket = await prisma.ticket.create({
    data: {
      name,
      email,
      // The address it was sent to, so support@ and info@ stay tellable apart
      // in the admin list without a second column.
      category: inboxCategory(input.recipients),
      subject: cleanSubject,
      messages: { create: { author: "CUSTOMER", body } },
    },
  });

  const ref = ticket.id.slice(-8).toUpperCase();
  const heading = cleanSubject ? `New ticket: ${cleanSubject}` : "New support ticket (by email)";

  after(async () => {
    const adminHtml = emailWrapper({
      preheader: heading,
      bodyHtml: `
        <h1 style="font-size:20px;margin:0 0 4px;color:#13161c;">${escapeHtml(heading)}</h1>
        <p style="margin:0 0 16px;color:#9ca3af;font-size:13px;">Ticket #${ref} &middot; arrived by email</p>
        <p style="margin:0 0 16px;color:#13161c;"><strong>From:</strong> ${escapeHtml(name)} &lt;${escapeHtml(email)}&gt;</p>
        <div style="white-space:pre-wrap;line-height:1.6;border-top:1px solid #e5e7eb;padding-top:16px;color:#374151;">${escapeHtml(body)}</div>
        <p style="margin:20px 0 0;color:#9ca3af;font-size:12px;">Open the Tickets tab in the admin panel to reply.</p>
      `,
    });

    // The same acknowledgement the contact form sends, so a customer who
    // emailed in gets the same reply-to-this-and-it-threads behaviour as one
    // who used the website form.
    const customerHtml = emailWrapper({
      preheader: "We received your message and opened a support ticket.",
      bodyHtml: `
        <h1 style="font-size:20px;margin:0 0 12px;color:#13161c;">Thanks, ${escapeHtml(name)} &mdash; we got your message</h1>
        <p style="margin:0 0 16px;color:#4b5563;">We&rsquo;ve opened support ticket <strong>#${ref}</strong> and will reply to this address as soon as we can.</p>
        <div style="white-space:pre-wrap;line-height:1.6;border-top:1px solid #e5e7eb;padding-top:16px;color:#374151;">${escapeHtml(body)}</div>
      `,
    });

    await Promise.allSettled([
      sendEmail({
        to: CONTACT_TO,
        subject: `${heading} (#${ref})`,
        html: adminHtml,
        text: `New support ticket #${ref} (by email)\nFrom: ${name} <${email}>\n\n${body}`,
        replyTo: email,
      }),
      sendEmail({
        to: email,
        subject: `We received your message — Blitz.tips (#${ref})`,
        html: customerHtml,
        text: `Thanks, ${name} — we got your message.\nWe've opened support ticket #${ref} and will reply to ${email}.\n\nYour message:\n${body}`,
        replyTo: ticketReplyAddress(),
      }),
      notifyAdmins({
        kind: "ticket.opened",
        title: `Support ticket #${ref} (by email)`,
        details: [
          ["From", `${name} <${email}>`],
          ["Subject", cleanSubject ?? "—"],
        ],
        path: "/admin/tickets",
      }),
    ]);
  });

  return NextResponse.json({ ok: true, ticketId: ticket.id });
}

/** Which inbox it came to, so support@ and info@ stay distinguishable. */
function inboxCategory(recipients: string[]): string {
  const addrs = recipients.map((r) => parseEmailAddress(r));
  if (addrs.some((a) => a.startsWith("info@"))) return "info@";
  if (addrs.some((a) => a.startsWith("support@"))) return "support@";
  return "email";
}
