import { NextResponse } from "next/server";
import Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { prisma } from "@/lib/prisma";
import { logActivity } from "@/lib/audit";
import { notifyAdmins } from "@/lib/admin-alerts";
import { notifyNewSubscriber } from "@/lib/notifications";
import type { BillingInterval, BillingIntervalPass, HandicapperPlan, SubscriptionStatus } from "@prisma/client";
import { priceCurrencyOf, splitCents, subscriptionIdFromInvoice } from "@/lib/platform-collect";
import { formatDateTime } from "@/lib/date-format";

// Two Stripe endpoints post to this route and each signs with its own secret:
// the platform endpoint, which carries checkout and subscription events, and
// the Connect application endpoint, which is the only one that can carry
// account.updated for connected accounts. A single secret can only ever verify
// one of them; the other's deliveries then fail signature verification for
// good, silently apart from this route's own rejection log. So every secret
// that is configured gets tried, and a payload is refused only when none of
// them matches.
const webhookSecrets: string[] = [
  process.env.STRIPE_WEBHOOK_SECRET,
  process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
].filter((secret): secret is string => Boolean(secret));

/**
 * Verify against each configured secret in turn. Stripe gives no way to tell
 * which endpoint a delivery came from before the signature is checked, so the
 * only way to serve both endpoints on one URL is to try them all. Throws the
 * last verification error, so the caller still logs a real Stripe message.
 */
function constructEventFromAnySecret(payload: string, signature: string): Stripe.Event {
  let lastError: unknown = new Error("no webhook secret is configured");
  for (const secret of webhookSecrets) {
    try {
      return stripe.webhooks.constructEvent(payload, signature, secret);
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

function mapStatus(status: Stripe.Subscription.Status): SubscriptionStatus {
  switch (status) {
    case "active":
    case "trialing":
      return "ACTIVE";
    case "past_due":
      return "PAST_DUE";
    case "canceled":
    case "incomplete_expired":
    case "unpaid":
      return "CANCELED";
    case "incomplete":
    case "paused":
    default:
      return "INCOMPLETE";
  }
}

async function syncSubscription(subscription: Stripe.Subscription) {
  const subscriberId = subscription.metadata?.subscriberId;
  const handicapperId = subscription.metadata?.handicapperId;
  if (!subscriberId || !handicapperId) {
    // A live Stripe subscription that cannot be bound to an account here. The
    // customer is being billed and has no access, so this is the opposite of
    // routine — but it returns 200 either way, because retrying will not add
    // the metadata back.
    console.error(
      `[stripe-webhook] ${subscription.id}: no subscriberId/handicapperId in metadata; nothing recorded`
    );
    return;
  }

  const periodEndUnix = subscription.items.data[0]?.current_period_end;

  // Stripe clears trial_end once the trial converts, so this column tracks it
  // rather than remembering a trial that has already become a paying month.
  const trialEndsAt =
    subscription.status === "trialing" && subscription.trial_end
      ? new Date(subscription.trial_end * 1000)
      : null;

  // Read before the write so the alert can tell a NEW subscription from the
  // stream of updates Stripe sends for the same one. Without this every
  // renewal, card update and cancellation would announce itself as a sale.
  const before = await prisma.subscription.findUnique({
    where: { subscriberId_handicapperId: { subscriberId, handicapperId } },
    select: { status: true, stripeSubscriptionId: true },
  });

  // The row is keyed on (subscriber, handicapper) and the upsert below replaces
  // its stripeSubscriptionId. So when a SECOND live Stripe subscription arrives
  // for a pair we already hold, the first one is not merged and not closed — it
  // is simply forgotten here while staying live and billing in Stripe.
  //
  // That is how one customer came to hold two trials of the same handicapper
  // with the panel showing one, and nobody would have known until two debits
  // left the same account on the same day. Checkout now asks Stripe before
  // selling, which should stop it happening at all; this is the net under it,
  // because a silent one is the version that costs a refund and an apology.
  //
  // It says so rather than acting: cancelling someone's live subscription from
  // inside a webhook, on an inference, is not a thing to do unattended.
  const displaced =
    before?.stripeSubscriptionId && before.stripeSubscriptionId !== subscription.id
      ? before.stripeSubscriptionId
      : null;

  await prisma.subscription.upsert({
    where: { subscriberId_handicapperId: { subscriberId, handicapperId } },
    create: {
      subscriberId,
      handicapperId,
      stripeSubscriptionId: subscription.id,
      stripeCustomerId:
        typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id,
      status: mapStatus(subscription.status),
      currentPeriodEnd: periodEndUnix ? new Date(periodEndUnix * 1000) : null,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      trialEndsAt,
      hadTrial: Boolean(subscription.trial_start),
    },
    update: {
      stripeSubscriptionId: subscription.id,
      status: mapStatus(subscription.status),
      currentPeriodEnd: periodEndUnix ? new Date(periodEndUnix * 1000) : null,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      trialEndsAt,
      // Set once and never unset — `trial_start` survives the trial
      // converting, which is exactly why it, and not trialEndsAt, answers
      // "has this account taken a free trial".
      ...(subscription.trial_start ? { hadTrial: true } : {}),
    },
  });

  if (displaced && mapStatus(subscription.status) === "ACTIVE" && before?.status === "ACTIVE") {
    await notifyAdmins({
      kind: "subscription.duplicate",
      title: `DUPLICATE subscription for @${handicapperId}`,
      details: [
        ["Subscriber", subscriberId],
        ["Handicapper", handicapperId],
        ["Now tracked", subscription.id],
        ["Displaced (still live in Stripe)", displaced],
        ["Action", "Cancel one in Stripe — both will bill otherwise"],
      ],
      path: "/admin/subscriptions",
    });
  }

  await logActivity({
    actorId: subscriberId,
    action: `subscription.${mapStatus(subscription.status).toLowerCase()}`,
    targetType: "Subscription",
    targetId: subscription.id,
    detail: `subscriber ${subscriberId} → handicapper ${handicapperId}`,
  });

  // A sale is the first time this pair becomes ACTIVE. Coming back from
  // past_due counts as one too — the money arrived either way — but a renewal
  // of an already-active subscription does not.
  if (mapStatus(subscription.status) === "ACTIVE" && before?.status !== "ACTIVE") {
    const [subscriber, handicapper] = await Promise.all([
      prisma.user.findUnique({ where: { id: subscriberId }, select: { email: true, name: true } }),
      prisma.handicapperProfile.findUnique({
        where: { id: handicapperId },
        // userId and displayName are for the handicapper's own notification;
        // the rest is for the admin alert.
        select: {
          id: true,
          userId: true,
          handle: true,
          displayName: true,
          monthlyPriceCents: true,
          priceCurrency: true,
        },
      }),
    ]);
    await notifyAdmins({
      kind: "subscription.new",
      // A trial says so in the title. It used to read "New subscription" and
      // nothing else, so a free trial and a paid sale arrived on the Telegram
      // channel looking identical — and a trial is the one you want to see
      // coming, because it converts or lapses on a date.
      title: trialEndsAt
        ? `New TRIAL of @${handicapper?.handle ?? handicapperId}`
        : `New subscription to @${handicapper?.handle ?? handicapperId}`,
      details: [
        ["Customer", subscriber?.email ?? subscriberId],
        ["Handicapper", `@${handicapper?.handle ?? handicapperId}`],
        ...(handicapper
          ? ([
              [
                "Price",
                `${(handicapper.monthlyPriceCents / 100).toFixed(2)} ${handicapper.priceCurrency}/mo`,
              ],
            ] as [string, string][])
          : []),
        ["Paid with", "Stripe"],
        ...(trialEndsAt
          ? ([["Trial ends", `${formatDateTime(trialEndsAt)} UTC`]] as [string, string][])
          : []),
        ...(before ? ([["Previously", before.status]] as [string, string][]) : []),
      ],
      path: "/admin/subscriptions",
    });

    // The same news to the person who earned it. Admins have been told about
    // every sale since this shipped; the handicapper was not told about any.
    if (handicapper) {
      await notifyNewSubscriber({
        handicapper: {
          id: handicapper.id,
          userId: handicapper.userId,
          handle: handicapper.handle,
          displayName: handicapper.displayName,
        },
        subscriberId,
        trialEndsAt,
        periodEnd: periodEndUnix ? new Date(periodEndUnix * 1000) : null,
      });
    }
  }
}

/** A handicapper's own plan subscription with the platform — separate revenue stream from syncSubscription above. */
async function syncHandicapperPlanSubscription(subscription: Stripe.Subscription) {
  const handicapperProfileId = subscription.metadata?.handicapperProfileId;
  const plan = subscription.metadata?.plan as HandicapperPlan | undefined;
  const interval = subscription.metadata?.interval as BillingInterval | undefined;
  if (!handicapperProfileId || !plan || !interval) return;

  const status = mapStatus(subscription.status);
  const periodEndUnix = subscription.items.data[0]?.current_period_end;

  // Mark the one-time free trial consumed the moment a trialing subscription
  // exists (or the checkout flagged one), so it can't be claimed twice.
  const trialConsumed =
    subscription.status === "trialing" ||
    Boolean(subscription.trial_end) ||
    subscription.metadata?.trial === "1";

  await prisma.handicapperProfile
    .update({
      where: { id: handicapperProfileId },
      data: {
        // A canceled/expired plan subscription reverts the handicapper to
        // Free rather than leaving them stuck on a paid tier's lower
        // commission rate with nothing actually being billed.
        plan: status === "CANCELED" ? "FREE" : plan,
        planInterval: status === "CANCELED" ? null : interval,
        planStatus: status,
        planStripeSubscriptionId: status === "CANCELED" ? null : subscription.id,
        planCurrentPeriodEnd: periodEndUnix ? new Date(periodEndUnix * 1000) : null,
        planCancelAtPeriodEnd: subscription.cancel_at_period_end,
        ...(trialConsumed ? { planTrialUsed: true } : {}),
      },
    })
    .catch(() => undefined);
}


/**
 * Record one month (or week, or year) of a platform-collected subscription.
 *
 * Only for subscriptions the platform collects itself — a Connect destination
 * charge needs no ledger entry, because Stripe has already moved the
 * handicapper's share and there is nothing left to settle. The marker is
 * `collect: "platform"` in the subscription's metadata, written at checkout.
 *
 * Driven by the invoice rather than the subscription because the subscription
 * fires `updated` for all sorts of reasons that are not money arriving — a
 * card change, a cancellation scheduled, a trial ending. An invoice that is
 * paid is money, once, and `stripeInvoiceId` is unique on the row, so a
 * webhook redelivery (Stripe guarantees at least once, not exactly once)
 * cannot record the same month twice.
 *
 * `amount_paid` rather than the subscription's price: it is what Stripe
 * actually collected, which is what a proration, a coupon, or a partially
 * credited period leaves behind. Owing the handicapper a share of a number
 * nobody paid would be a slow, quiet accounting error.
 */
async function recordPlatformEarning(invoice: Stripe.Invoice) {
  if (invoice.amount_paid <= 0) return;

  const subId = subscriptionIdFromInvoice(invoice);
  if (!subId) return;

  const subscription = await stripe.subscriptions.retrieve(subId);
  const meta = subscription.metadata ?? {};
  if (meta.collect !== "platform") return;

  const subscriberId = meta.subscriberId;
  const handicapperId = meta.handicapperId;
  if (!subscriberId || !handicapperId) return;

  const handicapper = await prisma.handicapperProfile.findUnique({
    where: { id: handicapperId },
    select: { plan: true, handle: true },
  });
  if (!handicapper) return;

  const { commissionCents, netCents } = splitCents(invoice.amount_paid, handicapper.plan);
  const interval: BillingIntervalPass =
    meta.interval === "WEEKLY" || meta.interval === "ANNUAL"
      ? (meta.interval as BillingIntervalPass)
      : "MONTHLY";

  // createMany + skipDuplicates rather than create: a redelivered webhook
  // should be a no-op, not a unique-constraint error that makes Stripe retry
  // it forever.
  const { count } = await prisma.platformEarning.createMany({
    data: [
      {
        stripeInvoiceId: invoice.id!,
        stripeSubscriptionId: subId,
        subscriberId,
        handicapperId,
        interval,
        amountCents: invoice.amount_paid,
        currency: priceCurrencyOf(invoice.currency),
        commissionCents,
        netCents,
        paidAt: new Date((invoice.status_transitions?.paid_at ?? invoice.created) * 1000),
      },
    ],
    skipDuplicates: true,
  });
  if (count === 0) return;

  await logActivity({
    actorId: subscriberId,
    action: "subscription.platform_collected",
    targetType: "PlatformEarning",
    targetId: invoice.id ?? subId,
    detail:
      `@${handicapper.handle}: collected ${(invoice.amount_paid / 100).toFixed(2)} ` +
      `${invoice.currency.toUpperCase()}, ${(netCents / 100).toFixed(2)} owed to the handicapper`,
  });
}

export async function POST(request: Request) {
  if (webhookSecrets.length === 0) {
    // Named, not silent. This route used to refuse requests without saying so
    // anywhere, which meant a misconfiguration looked exactly like no traffic.
    console.error("[stripe-webhook] rejected: STRIPE_WEBHOOK_SECRET is not set");
    return NextResponse.json({ error: "Webhook secret not configured" }, { status: 500 });
  }

  const signature = request.headers.get("stripe-signature");
  const payload = await request.text();

  let event: Stripe.Event;
  try {
    if (!signature) throw new Error("no stripe-signature header");
    event = constructEventFromAnySecret(payload, signature);
  } catch (e) {
    // The reason matters, because the two causes need opposite fixes. No header
    // at all means something other than Stripe is posting here; a signature
    // that will not verify after every configured secret has been tried means
    // Stripe is sending from an endpoint whose secret this environment does not
    // hold. The count is logged because "1 secret tried" on a Connect delivery
    // is the whole diagnosis.
    console.error(
      `[stripe-webhook] rejected: ${e instanceof Error ? e.message : e}` +
        ` (signature header ${signature ? "present" : "absent"},` +
        ` ${webhookSecrets.length} secret${webhookSecrets.length === 1 ? "" : "s"} tried)`
    );
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  // One line per accepted event. On 2026-12-16 a customer's paid subscription
  // never reached the database and there was no way to tell, from this side,
  // whether the event had arrived and done nothing or had never been sent at
  // all — the destinations were listening to connected accounts rather than
  // the platform, so nothing was ever delivered. Both look like silence
  // without this.
  console.log(`[stripe-webhook] ${event.type} ${event.id}`);

  switch (event.type) {
    case "checkout.session.completed": {
      const checkoutSession = event.data.object;
      if (checkoutSession.mode === "subscription" && typeof checkoutSession.subscription === "string") {
        const subscription = await stripe.subscriptions.retrieve(checkoutSession.subscription);
        if (subscription.metadata?.kind === "handicapper_plan") {
          await syncHandicapperPlanSubscription(subscription);
        } else {
          await syncSubscription(subscription);
        }
      }
      break;
    }
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const subscription = event.data.object;
      if (subscription.metadata?.kind === "handicapper_plan") {
        await syncHandicapperPlanSubscription(subscription);
      } else {
        await syncSubscription(subscription);
      }
      break;
    }
    // Money actually arriving on a platform-collected subscription. Both the
    // first payment and every renewal, which is why it is here and not folded
    // into checkout.session.completed — that one fires once, a subscription
    // bills forever.
    case "invoice.payment_succeeded":
    case "invoice.paid": {
      await recordPlatformEarning(event.data.object);
      break;
    }
    case "account.updated": {
      const account = event.data.object;
      const ready = Boolean(account.charges_enabled && account.details_submitted);
      await prisma.handicapperProfile
        .updateMany({ where: { stripeAccountId: account.id }, data: { stripeAccountReady: ready } })
        .catch(() => undefined);
      break;
    }
    default:
      break;
  }

  return NextResponse.json({ received: true });
}
