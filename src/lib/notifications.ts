import "server-only";
import { prisma } from "@/lib/prisma";
import { selectionText } from "@/lib/pick-text";
import { sendEmail } from "@/lib/email";
import { sendPush } from "@/lib/push";
import { sendTelegram } from "@/lib/telegram";
import { sendDiscordDM } from "@/lib/discord";
import { formatOdds, unitProfit } from "@/lib/odds";
import { siteUrl } from "@/lib/site";
import { emailWrapper, emailLinkPill, escapeHtml } from "@/lib/email-template";
import { unsubscribeUrl, unsubscribePostUrl } from "@/lib/unsubscribe";
import { announceFreePick } from "@/lib/telegram-autopost";
import { announcePickToX, announceWinToX } from "@/lib/x-autopost";
import type { PickResult , PickSport } from "@prisma/client";

// Resolved via siteUrl() so a stale *.vercel.app value in NEXT_PUBLIC_APP_URL
// never leaks into notification links (same rule as emails/Stripe redirects).
const SITE_URL = siteUrl();

interface NewPickInput {
  id: string;
  /** Named on the X post for a premium tip, which reveals nothing else. */
  sport: PickSport;
  matchup: string;
  selection: string;
  /** Set on player props; the text reads wrong without it. See lib/pick-text. */
  playerName?: string | null;
  odds: number;
  isPremium: boolean;
  handicapper: { id: string; userId: string; handle: string; displayName: string };
}

/**
 * Fan a freshly posted pick out to the handicapper's audience across every
 * channel: an in-app notification for the bell, plus email and web push for
 * those who haven't opted out. Premium picks are teased (not revealed) to
 * followers who aren't paying subscribers. Best-effort — never throws.
 */
export async function notifyNewPick(pick: NewPickInput): Promise<void> {
  try {
    const { handicapper } = pick;

    // Before the early return below. A handicapper with no followers yet is
    // exactly the one the public channel post is worth most to, and bailing on
    // an empty recipient list would silently skip them.
    // Both public channels, from the one place every new pick passes through.
    // Each decides for itself what a premium pick may say — see the note at
    // the top of x-autopost.ts.
    await announcePickToX({
      id: pick.id,
      sport: pick.sport,
      matchup: pick.matchup,
      selection: pick.selection,
      playerName: pick.playerName,
      odds: pick.odds,
      isPremium: pick.isPremium,
      handicapper: {
        // The id is what the plan gate looks up; without it a Free
        // handicapper's tips would reach the brand account.
        id: handicapper.id,
        userId: handicapper.userId,
        handle: handicapper.handle,
        displayName: handicapper.displayName,
      },
    });

    await announceFreePick({
      id: pick.id,
      matchup: pick.matchup,
      selection: pick.selection,
      playerName: pick.playerName,
      odds: pick.odds,
      isPremium: pick.isPremium,
      handicapper: {
        userId: handicapper.userId,
        handle: handicapper.handle,
        displayName: handicapper.displayName,
      },
    });

    const [follows, subs] = await Promise.all([
      prisma.follow.findMany({ where: { handicapperId: handicapper.id }, select: { followerId: true } }),
      prisma.subscription.findMany({
        where: { handicapperId: handicapper.id, status: "ACTIVE" },
        select: { subscriberId: true },
      }),
    ]);

    const subscriberIds = new Set(subs.map((s) => s.subscriberId));
    const recipientIds = new Set<string>([...follows.map((f) => f.followerId), ...subscriberIds]);
    recipientIds.delete(handicapper.userId); // never notify the poster
    if (recipientIds.size === 0) return;

    const users = await prisma.user.findMany({
      where: { id: { in: [...recipientIds] }, suspendedAt: null },
      select: {
        id: true,
        email: true,
        emailVerified: true,
        notifyEmail: true,
        notifyPush: true,
        notifyTelegram: true,
        telegramChatId: true,
        notifyDiscord: true,
        discordUserId: true,
      },
    });

    const url = `/handicappers/${handicapper.handle}`;
    const title = `${handicapper.displayName} posted a new pick`;
    const detail = `${pick.matchup} — ${selectionText(pick)} (${formatOdds(pick.odds)})`;
    const teaser = "New premium pick — subscribe to unlock.";

    const bodyFor = (userId: string) =>
      pick.isPremium && !subscriberIds.has(userId) ? teaser : detail;

    // 1) In-app notifications (the source of truth for the bell).
    await prisma.notification.createMany({
      data: users.map((u) => ({
        userId: u.id,
        type: "pick.new",
        title,
        body: bodyFor(u.id),
        url,
        handicapperId: handicapper.id,
        pickId: pick.id,
      })),
    });

    // 2) Email — for opted-in, verified recipients.
    const emailTargets = users.filter((u) => u.notifyEmail && u.emailVerified && u.email);
    await Promise.allSettled(
      emailTargets.map((u) => {
        const body = bodyFor(u.id);
        return sendEmail({
          to: u.email,
          subject: title,
          text: newPickEmailText(handicapper.displayName, body, url),
          html: newPickEmailHtml(handicapper.displayName, body, url, unsubscribeUrl(u.id)),
          listUnsubscribeUrl: unsubscribePostUrl(u.id),
        });
      })
    );

    // 3) Web push — for opted-in recipients with registered subscriptions.
    const pushUserIds = users.filter((u) => u.notifyPush).map((u) => u.id);
    if (pushUserIds.length > 0) {
      const subscriptions = await prisma.pushSubscription.findMany({
        where: { userId: { in: pushUserIds } },
      });
      const results = await Promise.allSettled(
        subscriptions.map(async (s) => {
          const { gone } = await sendPush(
            { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth },
            { title, body: bodyFor(s.userId), url }
          );
          if (gone) await prisma.pushSubscription.delete({ where: { id: s.id } }).catch(() => null);
        })
      );
      void results;
    }

    // 4) Telegram DMs — for opted-in, linked recipients.
    const chatMessage = (userId: string) => `<b>${escapeHtml(title)}</b>\n${escapeHtml(bodyFor(userId))}\n${SITE_URL}${url}`;
    await Promise.allSettled(
      users
        .filter((u) => u.notifyTelegram && u.telegramChatId)
        .map(async (u) => {
          const { gone } = await sendTelegram(u.telegramChatId!, chatMessage(u.id));
          if (gone) await prisma.user.update({ where: { id: u.id }, data: { telegramChatId: null } }).catch(() => null);
        })
    );

    // 5) Discord DMs — for opted-in, linked recipients.
    const discordMessage = (userId: string) => `**${title}**\n${bodyFor(userId)}\n${SITE_URL}${url}`;
    await Promise.allSettled(
      users
        .filter((u) => u.notifyDiscord && u.discordUserId)
        .map(async (u) => {
          const { gone } = await sendDiscordDM(u.discordUserId!, discordMessage(u.id));
          if (gone) await prisma.user.update({ where: { id: u.id }, data: { discordUserId: null } }).catch(() => null);
        })
    );
  } catch (e) {
    console.error("notifyNewPick failed:", e);
  }
}

export interface SettledPickInput {
  id: string;
  matchup: string;
  selection: string;
  /** Set on player props; the text reads wrong without it. See lib/pick-text. */
  playerName?: string | null;
  odds: number;
  units: number;
  /** Takes the full enum — PENDING and the no-action results return early. */
  result: PickResult;
  handicapper: { id: string; userId: string; handle: string; displayName: string };
}

/**
 * Tell a handicapper's audience how a pick finished.
 *
 * The other half of notifyNewPick, and the half that was missing: a pick went
 * out on four channels and then nothing ever came back. A result landing is the
 * best moment this product gets — it's when a subscriber feels the thing they
 * paid for, and it's the natural moment to prompt a share or a review — and it
 * was passing in silence.
 *
 * Deliberately quieter than a new pick. Only people who could actually see the
 * pick are told (a premium pick's result is part of what subscribers pay for,
 * so it isn't teased to non-subscribers), only wins and losses go out at all —
 * a push or a void is bookkeeping, not news — and it never emails, because a
 * capper posting five a day would otherwise send five result emails a day and
 * train everyone to filter the address. In-app, push and the chat channels
 * only, all of which are glanceable and dismissible.
 *
 * Best-effort, like its sibling: it never throws into the settlement path.
 */
export async function notifyPickSettled(pick: SettledPickInput): Promise<void> {
  try {
    if (pick.result !== "WIN" && pick.result !== "LOSS") return;

    const { handicapper } = pick;

    // Before the recipient lookup and its early return, for the same reason
    // the new-pick fan-out posts first: a handicapper with no followers yet is
    // exactly the one a public post is worth most to, and bailing on an empty
    // recipient list would silently skip them. Wins only — see announceWinToX.
    if (pick.result === "WIN") {
      await announceWinToX({
        id: pick.id,
        matchup: pick.matchup,
        selection: pick.selection,
        playerName: pick.playerName,
        odds: pick.odds,
        units: pick.units,
        handicapper,
      });
    }

    const [follows, subs] = await Promise.all([
      prisma.follow.findMany({ where: { handicapperId: handicapper.id }, select: { followerId: true } }),
      prisma.subscription.findMany({
        where: { handicapperId: handicapper.id, status: "ACTIVE" },
        select: { subscriberId: true },
      }),
    ]);

    const subscriberIds = new Set(subs.map((s) => s.subscriberId));
    const recipientIds = new Set<string>([...follows.map((f) => f.followerId), ...subscriberIds]);
    recipientIds.delete(handicapper.userId);
    if (recipientIds.size === 0) return;

    const users = await prisma.user.findMany({
      where: { id: { in: [...recipientIds] }, suspendedAt: null },
      select: {
        id: true,
        notifyPush: true,
        notifyTelegram: true,
        telegramChatId: true,
        notifyDiscord: true,
        discordUserId: true,
      },
    });

    const won = pick.result === "WIN";
    // The same units math the record itself is computed from, so a notification
    // can never disagree with the profile it links to.
    const delta = unitProfit(pick.odds, pick.units, pick.result);
    const url = `/handicappers/${handicapper.handle}`;
    const title = `${handicapper.displayName} ${won ? "won" : "lost"} — ${selectionText(pick)}`;
    const body = `${pick.matchup} · ${delta > 0 ? "+" : ""}${delta.toFixed(2)}u`;

    await prisma.notification.createMany({
      data: users.map((u) => ({
        userId: u.id,
        type: won ? "pick.won" : "pick.lost",
        title,
        body,
        url,
        handicapperId: handicapper.id,
        pickId: pick.id,
      })),
    });

    const pushUserIds = users.filter((u) => u.notifyPush).map((u) => u.id);
    if (pushUserIds.length > 0) {
      const subscriptions = await prisma.pushSubscription.findMany({
        where: { userId: { in: pushUserIds } },
      });
      await Promise.allSettled(
        subscriptions.map(async (s) => {
          const { gone } = await sendPush(
            { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth },
            { title, body, url }
          );
          if (gone) await prisma.pushSubscription.delete({ where: { id: s.id } }).catch(() => null);
        })
      );
    }

    await Promise.allSettled(
      users
        .filter((u) => u.notifyTelegram && u.telegramChatId)
        .map(async (u) => {
          const { gone } = await sendTelegram(
            u.telegramChatId!,
            `<b>${escapeHtml(title)}</b>\n${escapeHtml(body)}\n${SITE_URL}${url}`
          );
          if (gone) await prisma.user.update({ where: { id: u.id }, data: { telegramChatId: null } }).catch(() => null);
        })
    );

    await Promise.allSettled(
      users
        .filter((u) => u.notifyDiscord && u.discordUserId)
        .map(async (u) => {
          const { gone } = await sendDiscordDM(u.discordUserId!, `**${title}**\n${body}\n${SITE_URL}${url}`);
          if (gone) await prisma.user.update({ where: { id: u.id }, data: { discordUserId: null } }).catch(() => null);
        })
    );
  } catch (e) {
    console.error("notifyPickSettled failed:", e);
  }
}

function newPickEmailText(name: string, body: string, path: string): string {
  return [
    `${name} just posted a new pick on Blitz.tips.`,
    "",
    body,
    "",
    `View it here: ${SITE_URL}${path}`,
    "",
    "Manage your notification settings from your dashboard.",
  ].join("\n");
}

function newPickEmailHtml(name: string, body: string, path: string, unsubscribeHref: string): string {
  const href = `${SITE_URL}${path}`;
  return emailWrapper({
    preheader: `${name} posted a new pick — ${body}`,
    unsubscribeUrl: unsubscribeHref,
    bodyHtml: `
      <h1 style="font-size:20px;margin:0 0 12px;color:#13161c;">${escapeHtml(name)} posted a new pick</h1>
      <p style="color:#4b5563;font-size:15px;margin:0 0 24px;">${escapeHtml(body)}</p>
      <p style="margin:0 0 24px;text-align:center;">${emailLinkPill(href, "View the pick")}</p>
      <p style="color:#9ca3af;font-size:12px;margin:0;">You're receiving this because you follow or subscribe to ${escapeHtml(name)} on Blitz.tips. You can turn these off from your notification settings.</p>
    `,
  });
}

export interface NewSubscriberInput {
  handicapper: { id: string; userId: string; handle: string; displayName: string };
  subscriberId: string;
  /** Set on a trial. It converts or lapses on a date, so it is not a sale yet. */
  trialEndsAt?: Date | null;
  /** Comped access is given, not bought, and must never read as a sale. */
  comped?: boolean;
  /** When the access currently runs to, for the customer's confirmation. */
  periodEnd?: Date | null;
}

/** "15 January 2027" — the only date format either email needs. */
function longDate(d: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}

/**
 * The receipt the customer never got.
 *
 * Someone would pay for a handicapper and hear nothing from us at all. Stripe
 * emails its own receipt, which proves money moved and says nothing about what
 * they bought or where to find it — so the one message that answers "did that
 * work, and what do I do now" did not exist.
 *
 * Transactional, so it goes out regardless of the notifyEmail preference and
 * carries no unsubscribe line. That is the rule email-template.ts already
 * states and the admin mailer already follows: unsubscribing turns off
 * announcements, it is not a request to stop being told what you just bought.
 * It is not gated on a verified address either — they have paid, and a receipt
 * withheld until they click a link is a support ticket waiting to happen.
 *
 * It quotes no price. Interval and currency vary per handicapper and Stripe's
 * own receipt already carries the exact amount; repeating it here is a second
 * place to get it wrong, in the one email where being wrong is worst.
 */
async function emailSubscriptionConfirmation({
  subscriber,
  handicapper,
  trialEndsAt,
  comped,
  periodEnd,
}: {
  subscriber: { email: string | null };
  handicapper: { handle: string; displayName: string };
  trialEndsAt?: Date | null;
  comped?: boolean;
  periodEnd?: Date | null;
}): Promise<void> {
  if (!subscriber.email) return;

  const who = handicapper.displayName;
  const url = `/handicappers/${handicapper.handle}`;
  const subject = comped
    ? `You've been given access to ${who}`
    : trialEndsAt
      ? `Your free trial of ${who} has started`
      : `You're subscribed to ${who}`;

  const ends = trialEndsAt ?? periodEnd ?? null;
  const line = comped
    ? `Blitz.tips has given you access to ${escapeHtml(who)}'s premium tips${ends ? `, until ${longDate(ends)}` : ""}.`
    : trialEndsAt
      ? `Your free trial of ${escapeHtml(who)}'s premium tips runs until ${longDate(trialEndsAt)}, then continues unless you cancel.`
      : `You can now see every premium tip ${escapeHtml(who)} posts${ends ? `. Your access runs until ${longDate(ends)} and renews automatically` : ""}.`;

  await sendEmail({
    to: subscriber.email,
    subject,
    text: `${subject}\n\n${line.replace(/<[^>]+>/g, "")}\n\n${SITE_URL}${url}\n\n` +
      `Manage or cancel any time from your account: ${SITE_URL}/account`,
    html: emailWrapper({
      preheader: `Your access to ${who} is live.`,
      bodyHtml:
        `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#13161c;">${escapeHtml(subject)}</h1>` +
        `<p style="margin:0 0 20px;color:#13161c;font-size:15px;">${line}</p>` +
        emailLinkPill(`${SITE_URL}${url}`, `See ${who}'s tips`) +
        `<p style="margin:22px 0 0;color:#9ca3af;font-size:12px;line-height:1.6;">` +
        `You can manage or cancel this any time from <a href="${SITE_URL}/account" style="color:#9ca3af;">your account</a>.` +
        `${comped ? "" : " A receipt for the payment comes separately from our payment provider."}` +
        `</p>`,
    }),
  });
}

/**
 * Tell a handicapper that someone now has access to their premium picks.
 *
 * The sale was already announced — to the admins. `notifyAdmins` has fired on
 * every new subscription since the feature shipped, so the platform knew and
 * the person who earned it did not: a handicapper's only clue was the
 * Subscribers number on their dashboard quietly going up, with no idea when or
 * who. This is the half that was missing.
 *
 * ## It names a person, not an address
 *
 * The admin alert carries the customer's email because an admin may have to
 * contact them or refund them. A handicapper needs neither, so they get the
 * username or display name and nothing else. Handing every seller their
 * buyers' email addresses is a different product with a different privacy
 * notice, and it cannot be taken back once sent.
 *
 * ## Three kinds of news, worded as three kinds
 *
 * A paid subscription, a free trial and a comped grant all end with a row in
 * the same table, and saying "new subscriber" for all three would tell a
 * handicapper they had earned money when sometimes nobody paid. A trial says
 * it is a trial; a comp says Blitz granted it.
 *
 * Best-effort, like its siblings, and for a sharper reason: this runs inside
 * the Stripe webhook. If it threw, the webhook would 500, Stripe would retry,
 * and a notification failure would turn into a subscription that activates
 * twice-over or not at all. Access is the product; telling someone about it is
 * not worth risking it.
 */
export async function notifyNewSubscriber({
  handicapper,
  subscriberId,
  trialEndsAt,
  comped,
  periodEnd,
}: NewSubscriberInput): Promise<void> {
  try {
    const [owner, subscriber] = await Promise.all([
      prisma.user.findUnique({
        where: { id: handicapper.userId },
        select: {
          id: true, email: true, emailVerified: true,
          notifyEmail: true, notifyPush: true,
          notifyTelegram: true, telegramChatId: true,
          notifyDiscord: true, discordUserId: true,
        },
      }),
      prisma.user.findUnique({
        where: { id: subscriberId },
        select: { name: true, username: true, email: true },
      }),
    ]);

    // The customer's own confirmation, first and in its own try/catch: it is
    // the half they paid for, and a handicapper's push subscription going
    // stale must not be what stops a buyer hearing that their money worked.
    if (subscriber) {
      try {
        await emailSubscriptionConfirmation({
          subscriber,
          handicapper,
          trialEndsAt,
          comped,
          periodEnd,
        });
      } catch (e) {
        console.error("subscription confirmation email failed:", e);
      }
    }

    if (!owner) return;

    // Never the email address. A display name is missing on plenty of accounts
    // and a username on the older ones, so there has to be a last resort that
    // still reads like a person.
    const who = subscriber?.username
      ? `@${subscriber.username}`
      : subscriber?.name?.trim() || "A subscriber";

    const url = "/dashboard/handicapper";
    const title = comped
      ? `${who} was given access to your picks`
      : trialEndsAt
        ? `${who} started a free trial of your picks`
        : `${who} subscribed to your picks`;
    const body = comped
      ? "Blitz.tips granted this access, so there is no payment attached to it."
      : trialEndsAt
        ? `The trial runs until ${trialEndsAt.toISOString().slice(0, 10)}, then converts unless they cancel.`
        : "They can now see your premium picks. Your dashboard has the running total.";

    await prisma.notification.create({
      data: {
        userId: owner.id,
        type: comped ? "subscription.comped" : trialEndsAt ? "subscription.trial" : "subscription.new",
        title,
        body,
        url,
        handicapperId: handicapper.id,
      },
    });

    // Email, unlike a settled pick: one sale is news, and a handicapper gets
    // few enough of these that it will not train them to filter the address.
    if (owner.notifyEmail && owner.emailVerified && owner.email) {
      await sendEmail({
        to: owner.email,
        subject: title,
        text: `${title}\n\n${body}\n\n${SITE_URL}${url}`,
        html: emailWrapper({
          preheader: body,
          bodyHtml:
            `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#13161c;">${escapeHtml(title)}</h1>` +
            `<p style="margin:0 0 22px;color:#6b7280;font-size:14px;">${escapeHtml(body)}</p>` +
            emailLinkPill(`${SITE_URL}${url}`, "Open your dashboard"),
          unsubscribeUrl: unsubscribeUrl(owner.id),
        }),
        listUnsubscribeUrl: unsubscribePostUrl(owner.id),
      });
    }

    if (owner.notifyPush) {
      const subscriptions = await prisma.pushSubscription.findMany({ where: { userId: owner.id } });
      await Promise.allSettled(
        subscriptions.map(async (s) => {
          const { gone } = await sendPush(
            { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth },
            { title, body, url }
          );
          if (gone) await prisma.pushSubscription.delete({ where: { id: s.id } }).catch(() => null);
        })
      );
    }

    if (owner.notifyTelegram && owner.telegramChatId) {
      const { gone } = await sendTelegram(
        owner.telegramChatId,
        `<b>${escapeHtml(title)}</b>\n${escapeHtml(body)}\n${SITE_URL}${url}`
      );
      if (gone) {
        await prisma.user.update({ where: { id: owner.id }, data: { telegramChatId: null } }).catch(() => null);
      }
    }

    if (owner.notifyDiscord && owner.discordUserId) {
      const { gone } = await sendDiscordDM(owner.discordUserId, `**${title}**\n${body}\n${SITE_URL}${url}`);
      if (gone) {
        await prisma.user.update({ where: { id: owner.id }, data: { discordUserId: null } }).catch(() => null);
      }
    }
  } catch (e) {
    console.error("notifyNewSubscriber failed:", e);
  }
}
