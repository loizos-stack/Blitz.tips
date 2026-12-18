import "server-only";
import { createHmac, timingSafeEqual } from "crypto";
import { siteUrl } from "@/lib/site";

/**
 * Click tracking for outbound email.
 *
 * Every link in a tracked email is rewritten to blitz.tips/c/<token>, which
 * records the click and redirects on. The token carries the destination, the
 * campaign and who it was sent to, signed with the same key the unsubscribe
 * links use.
 *
 * SIGNED, NOT STORED. The alternative — a row per link per recipient, minted
 * at send time — costs a table write for every link in every copy of every
 * broadcast, most of which nobody ever clicks. Signing means nothing is
 * written until someone actually clicks, and the redirect needs one lookup
 * fewer. The signature is what makes that safe: /c/ will only forward to a URL
 * this server itself signed, so it cannot be turned into an open redirect and
 * used to lend blitz.tips' name to someone else's phishing page.
 *
 * First-party on purpose. The numbers live in our own database next to the
 * delivery records rather than in a provider's dashboard, so they survive
 * changing provider and can be queried alongside everything else.
 */

const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || "";

/** Campaign labels are a subject line; this keeps one out of a 400-char URL. */
const MAX_CAMPAIGN = 120;

export interface ClickTarget {
  url: string;
  campaign: string;
  /** The recipient, when the sender knows it. Null for a one-off send. */
  userId: string | null;
}

function sign(payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function clickToken({ url, campaign, userId }: ClickTarget): string {
  const payload = Buffer.from(
    JSON.stringify([url, campaign.slice(0, MAX_CAMPAIGN), userId ?? ""])
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** The destination and context behind a token, or null if it was tampered with. */
export function verifyClickToken(token: string | null | undefined): ClickTarget | null {
  if (!token || !secret) return null;

  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;

  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(sign(payload));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return null;
    const url = parsed[0];
    // Belt and braces behind the signature: even a correctly signed token only
    // ever redirects to http(s), never to javascript: or data:.
    if (!/^https?:\/\//i.test(url)) return null;
    return {
      url,
      campaign: typeof parsed[1] === "string" ? parsed[1] : "",
      userId: typeof parsed[2] === "string" && parsed[2] ? parsed[2] : null,
    };
  } catch {
    return null;
  }
}

export function clickUrl(target: ClickTarget): string {
  return `${siteUrl()}/c/${clickToken(target)}`;
}

/**
 * Links that must reach their destination unchanged.
 *
 * The unsubscribe link above all. If tracking were ever broken or slow, a
 * wrapped unsubscribe link would mean someone who wants out cannot get out,
 * which is both the rudest possible failure and the one with legal weight. It
 * goes direct, always.
 *
 * `{{{RESEND_UNSUBSCRIBE_URL}}}` is a merge tag the provider substitutes after
 * we hand the message over, so there is no URL here to sign in the first place.
 */
function mustNotRewrite(href: string): boolean {
  if (href.includes("{{")) return true;
  if (!/^https?:\/\//i.test(href)) return true; // mailto:, tel:, #anchor, cid:
  return /\/unsubscribe(\?|$)|\/api\/unsubscribe(\?|$)/i.test(href);
}

/**
 * Rewrite every trackable href in an email body to a /c/ link.
 *
 * HTML only. The plain-text alternative keeps its real URLs: a tracking link
 * in text is an unreadable 300-character string that a person is expected to
 * copy by hand, and the handful of clicks it would attribute are not worth
 * what it does to the message. Text-part clicks therefore go uncounted, which
 * is a known undercount rather than a silent one.
 */
export function trackLinks(
  html: string,
  context: { campaign: string; userId: string | null }
): string {
  if (!secret) return html;

  return html.replace(/href\s*=\s*(["'])(.*?)\1/gi, (match, quote: string, href: string) => {
    const target = href.trim();
    if (mustNotRewrite(target)) return match;
    return `href=${quote}${clickUrl({ url: target, campaign: context.campaign, userId: context.userId })}${quote}`;
  });
}

/**
 * Whether a click looks like a machine rather than a person.
 *
 * Corporate mail scanners and link-preview bots fetch every URL in a message
 * the moment it arrives, so a tracked broadcast records a burst of clicks
 * nobody made. Recording the flag rather than dropping the row keeps the
 * evidence: a campaign whose clicks are 90% automated is worth knowing about,
 * and the admin view can show real clicks and still account for the rest.
 *
 * Matched on the user agent alone — no address, no device, nothing stored that
 * identifies a person beyond the recipient we already knew we had emailed.
 */
const AUTOMATED = [
  "bot",
  "crawler",
  "spider",
  "preview",
  "scanner",
  "slackbot",
  "proofpoint",
  "mimecast",
  "barracuda",
  "symantec",
  "microsoft office",
  "ms-office",
  "bingpreview",
  "google-apps-script",
  "curl/",
  "wget/",
  "python-requests",
  "headlesschrome",
];

export function looksAutomated(userAgent: string | null | undefined): boolean {
  if (!userAgent) return true; // a real mail client sends one
  const ua = userAgent.toLowerCase();
  return AUTOMATED.some((needle) => ua.includes(needle));
}
