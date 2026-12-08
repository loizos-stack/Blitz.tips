import type { Subscription } from "@prisma/client";

/**
 * Whether a subscription row currently grants access. Stripe-billed
 * subscriptions are ACTIVE until Stripe's webhooks say otherwise. Crypto
 * passes (no stripeSubscriptionId) additionally require their period end to be
 * in the future, so access cuts off on time even between daily cron sweeps.
 */
export function isSubscriptionActive(
  sub: Pick<Subscription, "status" | "stripeSubscriptionId" | "currentPeriodEnd"> | null | undefined
): boolean {
  if (!sub || sub.status !== "ACTIVE") return false;
  if (sub.stripeSubscriptionId) return true;
  return Boolean(sub.currentPeriodEnd && sub.currentPeriodEnd > new Date());
}

/**
 * Stripe statuses that mean "this customer already has this subscription".
 *
 * `trialing` is in here and that is the point: the duplicate that prompted
 * this was two trials of the same handicapper, five minutes apart, neither of
 * which had taken a penny yet.
 */
export const LIVE_STRIPE_STATUSES = ["trialing", "active", "past_due", "unpaid"] as const;
