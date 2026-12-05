import "server-only";
import { prisma } from "@/lib/prisma";
import { selectionText } from "@/lib/pick-text";
import { siteUrl } from "@/lib/site";
import { getSetting } from "@/lib/settings";
import { formatOdds } from "@/lib/odds";
import { SPORT_LABELS } from "@/lib/utils";
import { postTweet, xConfigured, X_MAX_CHARS, xLength } from "@/lib/x-api";
import { verifiedBadgePlan } from "@/lib/plans";
import type { PickSport } from "@prisma/client";

/**
 * Post every new tip to X as it is published.
 *
 * ## A free tip and a premium tip are not the same post
 *
 * A free tip is published in full: the fixture, the selection, the price. A
 * premium tip is the thing a subscriber paid for, so this says that one exists
 * and who posted it, and nothing else — not the fixture, not the market, not
 * the line. Naming the game is already most of a tip to anyone watching the
 * card, and the subscription is worth exactly what cannot be got for free.
 *
 * That split is enforced here, in the function that composes the post, rather
 * than at the call site. The call site is one line in a notification fan-out
 * that will be edited by someone who is not thinking about paywalls.
 *
 * ## Only Silver and Gold are announced
 *
 * A Free handicapper's tips are not posted to the brand account. The account
 * is a finite, billed channel, and pointing it at everyone turns the paid
 * plans' most visible benefit into something nobody needs to pay for.
 *
 * The check is `verifiedBadgePlan`, the same function that decides whether a
 * handicapper shows a plan badge beside their name. Reusing it is the point:
 * what the site presents as a paying handicapper and what the X account
 * promotes should never be able to drift apart. It is false for a lapsed
 * subscription as well as for Free, so a plan that stops being paid for stops
 * being posted, with no sweep required.
 *
 * Like the premium split, this is enforced here rather than at the call site,
 * and it reads the plan from the database rather than trusting the caller —
 * the caller is a notification fan-out, and a field it forgets to pass must
 * not be able to turn the gate off.
 *
 * ## Every post costs money
 *
 * X bills per post, and more when a post carries a link — and every post here
 * carries one. So this has a daily cap as well as an on/off switch, and both
 * are site settings rather than constants: a handicapper posting a dozen tips
 * in an afternoon must not be able to run up a bill before anyone notices.
 *
 * Best-effort in every direction. It never throws, and an X failure must not
 * affect the pick that was just created. Each attempt is recorded in XPost so
 * failures show up in the admin history.
 */

/** SiteSetting keys, editable from Admin → X without a redeploy. */
export const X_AUTOPOST_ENABLED_KEY = "x.autopost.enabled";
export const X_AUTOPOST_PREMIUM_KEY = "x.autopost.premium";
export const X_AUTOPOST_CAP_KEY = "x.autopost.dailyCap";

/** Posts a day before this stops, counting failures — a loop still costs. */
export const DEFAULT_DAILY_CAP = 20;

/** The `source` written on XPost, which is also what the cap counts. */
export const AUTOPOST_SOURCES = ["pick-free", "pick-premium"] as const;

export interface AutopostConfig {
  enabled: boolean;
  /** Whether a premium tip gets a "this exists" post at all. */
  premium: boolean;
  dailyCap: number;
}

export async function getXAutopostConfig(): Promise<AutopostConfig> {
  const [enabled, premium, cap] = await Promise.all([
    getSetting(X_AUTOPOST_ENABLED_KEY),
    getSetting(X_AUTOPOST_PREMIUM_KEY),
    getSetting(X_AUTOPOST_CAP_KEY),
  ]);
  const parsed = Number(cap);
  return {
    enabled: enabled === "1",
    // Defaults ON once autoposting is on at all: the teaser is the half that
    // sells subscriptions, and it reveals nothing.
    premium: premium !== "0",
    dailyCap: Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_DAILY_CAP,
  };
}

export interface PickAnnouncement {
  id: string;
  sport: PickSport;
  matchup: string;
  selection: string;
  /** Set on player props; the post reads wrong without it. See lib/pick-text. */
  playerName?: string | null;
  odds: number;
  isPremium: boolean;
  handicapper: { id: string; userId: string; handle: string; displayName: string };
}

/** The pick's own page — what every one of these posts links to. */
export function pickUrl(id: string): string {
  return `${siteUrl().replace(/^https?:\/\//, "")}/p/${id}`;
}

/**
 * The post for one pick, or null when there is nothing publishable.
 *
 * Exported for the tests: what this returns for a premium pick is the one
 * thing in this file worth checking on every change.
 */
export function composePickPost(pick: PickAnnouncement, allowPremium: boolean): string | null {
  const link = pickUrl(pick.id);
  const who = pick.handicapper.displayName;

  if (pick.isPremium) {
    if (!allowPremium) return null;
    const sport = SPORT_LABELS[pick.sport] ?? pick.sport;
    // Deliberately no matchup and no selection. See the note at the top.
    return [`🔒 New premium ${sport} tip from ${who}.`, "", "Subscribers get it before tip-off.", "", link].join(
      "\n"
    );
  }

  const line = `${selectionText(pick)} @ ${formatOdds(pick.odds)}`;
  const full = [`🆓 New free tip from ${who}`, "", pick.matchup, line, "", link].join("\n");
  if (xLength(full) <= X_MAX_CHARS) return full;

  // A long fixture plus a long prop can overrun. The selection and the link are
  // the post; the fixture is context, so it is what goes.
  const short = [`🆓 New free tip from ${who}`, "", line, "", link].join("\n");
  return xLength(short) <= X_MAX_CHARS ? short : null;
}

/** Posts already made today under the autopost sources. */
async function postedToday(): Promise<number> {
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  return prisma.xPost.count({
    where: { source: { in: [...AUTOPOST_SOURCES] }, createdAt: { gte: since } },
  });
}

/**
 * Whether this handicapper's tips go to the brand account at all.
 *
 * Silver and Gold, and only while the plan is actually active. Read from the
 * database on purpose — see the note at the top. A profile that has gone
 * missing answers no, which is the safe direction: the cost of not posting a
 * tip is one tip.
 *
 * Exported for the tests: which handicappers reach the brand account is the
 * other thing in this file worth checking on every change.
 */
export async function isAnnouncablePlan(handicapperId: string): Promise<boolean> {
  const profile = await prisma.handicapperProfile.findUnique({
    where: { id: handicapperId },
    select: { plan: true, planStatus: true },
  });
  if (!profile) return false;
  return verifiedBadgePlan(profile.plan, profile.planStatus) !== null;
}

export async function announcePickToX(pick: PickAnnouncement): Promise<void> {
  try {
    if (!xConfigured()) return;

    const config = await getXAutopostConfig();
    if (!config.enabled) return;

    if (!(await isAnnouncablePlan(pick.handicapper.id))) return;

    const text = composePickPost(pick, config.premium);
    if (!text) return;

    // Already posted. The fan-out that calls this runs after the response and
    // can be retried; a duplicate on a brand account is the one mistake here
    // that cannot be quietly undone.
    const already = await prisma.xPost.count({
      where: { source: { in: [...AUTOPOST_SOURCES] }, text: { contains: `/p/${pick.id}` } },
    });
    if (already > 0) return;

    if ((await postedToday()) >= config.dailyCap) {
      console.warn(`[x] autopost daily cap of ${config.dailyCap} reached; skipping pick ${pick.id}`);
      return;
    }

    const result = await postTweet({ text });

    await prisma.xPost
      .create({
        data: {
          username: pick.handicapper.handle,
          text,
          asset: null,
          tweetId: result.tweetId,
          ok: result.ok,
          error: result.error,
          source: pick.isPremium ? "pick-premium" : "pick-free",
          // Attributed to the handicapper who triggered it, so the history
          // answers "who caused this post" rather than naming a system user.
          sentById: pick.handicapper.userId,
          sentByEmail: `@${pick.handicapper.handle}`,
        },
      })
      .catch(() => null);
  } catch (e) {
    console.error("announcePickToX failed:", e);
  }
}
