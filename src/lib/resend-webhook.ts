import "server-only";
import { createHmac, timingSafeEqual } from "crypto";

/**
 * Verifying and reading Resend's webhooks.
 *
 * Resend signs with Svix. The scheme is worth stating because it is easy to
 * get subtly wrong and a subtly wrong verifier either rejects everything or,
 * far worse, accepts everything:
 *
 *   signed content = `${svix-id}.${svix-timestamp}.${raw body}`
 *   signature      = base64( HMAC-SHA256( secret, signed content ) )
 *
 * The secret arrives as "whsec_<base64>" and it is the DECODED base64 that is
 * the HMAC key, not the string. Signing with the literal string verifies
 * nothing and fails every real delivery.
 *
 * The raw body has to be the exact bytes Resend sent. Parsing to JSON and
 * re-stringifying changes key order and whitespace, and the signature is over
 * the bytes — so the route reads text() and this takes that string.
 */

/** How far out of date a delivery may be. Svix's own default. */
const TOLERANCE_SECONDS = 5 * 60;

export interface SvixHeaders {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
}

/**
 * Whether this delivery really came from Resend.
 *
 * Returns a reason rather than a bare false: a webhook that silently 401s is
 * indistinguishable from one that is not configured, and that cost this
 * project a week on the inbound-mail Worker.
 */
export function verifyResendSignature(
  rawBody: string,
  headers: SvixHeaders,
  secret: string | undefined
): { ok: true } | { ok: false; reason: string } {
  if (!secret) return { ok: false, reason: "RESEND_WEBHOOK_SECRET is not set" };
  if (!headers.id || !headers.timestamp || !headers.signature) {
    return { ok: false, reason: "missing svix-id, svix-timestamp or svix-signature" };
  }

  const sent = Number(headers.timestamp);
  if (!Number.isFinite(sent)) return { ok: false, reason: "svix-timestamp is not a number" };
  if (Math.abs(Date.now() / 1000 - sent) > TOLERANCE_SECONDS) {
    return { ok: false, reason: "timestamp outside the replay window" };
  }

  // "whsec_" is a prefix on the printed form, not part of the key.
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key)
    .update(`${headers.id}.${headers.timestamp}.${rawBody}`)
    .digest("base64");

  // The header carries a space-separated list, each "v1,<signature>", because
  // a secret being rotated means two valid signatures for a while.
  for (const part of headers.signature.split(" ")) {
    const [version, value] = part.split(",");
    if (version !== "v1" || !value) continue;
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(value, "utf8");
    if (a.length === b.length && timingSafeEqual(a, b)) return { ok: true };
  }

  return { ok: false, reason: "no signature matched" };
}

export interface ParsedEmailEvent {
  type: string;
  emails: string[];
  resendEmailId: string | null;
  subject: string | null;
  bounceType: string | null;
  detail: string | null;
  occurredAt: Date;
}

/** A value from an unknown payload, when it really is a non-empty string. */
function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * The fields worth keeping out of a Resend webhook body.
 *
 * Defensive about shape on purpose. This runs on someone else's payload, the
 * payload changes without warning, and the right failure for an unexpected
 * field is to store the event without it — not to throw and have Resend retry
 * a broken delivery for a day.
 *
 * `to` is an array: one event can name several recipients, and each needs its
 * own row or a bounce for one address would be attributed to all of them.
 */
export function parseResendEvent(body: unknown): ParsedEmailEvent | null {
  if (!body || typeof body !== "object") return null;
  const root = body as Record<string, unknown>;

  const type = str(root.type);
  if (!type) return null;

  const data = (root.data && typeof root.data === "object" ? root.data : {}) as Record<string, unknown>;

  const to = data.to;
  const emails = (Array.isArray(to) ? to : [to])
    .map((v) => str(v)?.toLowerCase())
    .filter((v): v is string => Boolean(v));
  if (emails.length === 0) return null;

  // Bounce shape: data.bounce = { type, subType, message }. Older payloads put
  // a plain string in data.bounce_type, so both are read.
  const bounce = (data.bounce && typeof data.bounce === "object" ? data.bounce : {}) as Record<string, unknown>;
  const bounceType = str(bounce.type) ?? str(data.bounce_type);
  const detail = str(bounce.message) ?? str(bounce.subType) ?? str(data.reason);

  const createdAt = str(root.created_at) ?? str(data.created_at);
  const occurredAt = createdAt ? new Date(createdAt) : new Date();

  return {
    type,
    emails,
    resendEmailId: str(data.email_id) ?? str(data.id),
    subject: str(data.subject),
    bounceType: bounceType ? bounceType.toLowerCase() : null,
    detail,
    occurredAt: Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt,
  };
}
