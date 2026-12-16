import "server-only";
import { prisma } from "@/lib/prisma";
import { selectionText } from "@/lib/pick-text";
import { siteUrl } from "@/lib/site";
import { getSetting } from "@/lib/settings";
import { formatOdds } from "@/lib/odds";
import { SPORT_LABELS } from "@/lib/utils";
import { postTweet, xConfigured, X_MAX_CHARS, xLength } from "@/lib/x-api";
import { verifiedBadgePlan } from "@/lib/plans";
import { xHandleFromUrl } from "@/lib/socials";
import { unitProfit } from "@/lib/odds";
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

/**
 * The `source` written on XPost.
 *
 * Split because the two kinds dedupe separately: a tip and the win it later
 * becomes both carry the same /p/<id> link, so a single "has this pick been
 * posted?" check would let the tip suppress the win. They share the daily cap,
 * because the cap is about the bill and both are billed.
 */
const TIP_SOURCES = ["pick-free", "pick-premium"] as const;
const WIN_SOURCE = "pick-win";

/** Everything the daily cap counts. */
export const AUTOPOST_SOURCES = [...TIP_SOURCES, WIN_SOURCE] as const;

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

/** A graded pick worth announcing. Only wins get here; see announceWinToX. */
export interface WinAnnouncement {
  id: string;
  matchup: string;
  selection: string;
  playerName?: string | null;
  odds: number;
  units: number;
  handicapper: { id: string; userId: string; handle: string; displayName: string };
}

/**
 * How a handicapper is named in a post.
 *
 * With an X handle they are tagged, so the post reaches their own followers
 * and they can retweet it from a notification. Without one they are named
 * plainly — see xHandleFromUrl for why a handle is never guessed.
 */
export function creditFor(
  handicapper: { displayName: string },
  xHandle: string | null
): string {
  return xHandle ? `${handicapper.displayName} (@${xHandle})` : handicapper.displayName;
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
export function composePickPost(
  pick: PickAnnouncement,
  allowPremium: boolean,
  xHandle: string | null = null
): string | null {
  const link = pickUrl(pick.id);
  const who = creditFor(pick.handicapper, xHandle);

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

export interface AnnounceContext {
  /** Whether this handicapper's posts go to the brand account at all. */
  allowed: boolean;
  /** Their X username for tagging, or null when none is on the profile. */
  xHandle: string | null;
}

/**
 * Whether to post for this handicapper, and how to name them.
 *
 * Both answers come from one row because they are needed together and are
 * both about the same profile as it is now, not as some caller remembered it.
 *
 * Silver and Gold only, and only while the plan is actually active. Read from
 * the database on purpose — see the note at the top. A profile that has gone
 * missing answers no, which is the safe direction: the cost of not posting is
 * one post.
 *
 * Exported for the tests: which handicappers reach the brand account is the
 * other thing in this file worth checking on every change.
 */
export async function announceContextFor(handicapperId: string): Promise<AnnounceContext> {
  const profile = await prisma.handicapperProfile.findUnique({
    where: { id: handicapperId },
    select: { plan: true, planStatus: true, xUrl: true },
  });
  if (!profile) return { allowed: false, xHandle: null };
  return {
    allowed: verifiedBadgePlan(profile.plan, profile.planStatus) !== null,
    xHandle: xHandleFromUrl(profile.xUrl),
  };
}


/**
 * Why a post did not happen.
 *
 * Every gate below used to return in silence, so "the autoposter is on and
 * nothing is tweeting" had no evidence behind it at all — six reasons, one
 * symptom, nothing in the logs. Worse, a tweet that was ATTEMPTED and refused
 * by X is recorded in XPost with ok:false and also logged nothing, because
 * postTweet returns its failures rather than throwing.
 *
 * Deliberately one line each and deliberately not warnings: a Free
 * handicapper's tip being skipped is the gate working, not a fault. The point
 * is that the next person asking "why didn't that post" can answer it.
 */
function skipped(kind: "pick" | "win", id: string, reason: string): void {
  console.log(`[x] ${kind} ${id} not posted: ${reason}`);
}

export async function announcePickToX(pick: PickAnnouncement): Promise<void> {
  try {
    if (!xConfigured()) return skipped("pick", pick.id, "X_CLIENT_ID / X_CLIENT_SECRET are not set");

    const config = await getXAutopostConfig();
    if (!config.enabled) return skipped("pick", pick.id, "autoposting is switched off in Admin -> X");

    const ctx = await announceContextFor(pick.handicapper.id);
    if (!ctx.allowed) {
      return skipped("pick", pick.id, `@${pick.handicapper.handle} is not on an active Silver or Gold plan`);
    }

    const text = composePickPost(pick, config.premium, ctx.xHandle);
    if (!text) {
      return skipped(
        "pick",
        pick.id,
        pick.isPremium && !config.premium
          ? "it is premium and premium autoposting is off"
          : "there was nothing publishable within the character limit"
      );
    }

    // Already posted. The fan-out that calls this runs after the response and
    // can be retried; a duplicate on a brand account is the one mistake here
    // that cannot be quietly undone.
    const already = await prisma.xPost.count({
      where: { source: { in: [...TIP_SOURCES] }, text: { contains: `/p/${pick.id}` } },
    });
    if (already > 0) return skipped("pick", pick.id, "it has already been posted");

    if ((await postedToday()) >= config.dailyCap) {
      console.warn(`[x] autopost daily cap of ${config.dailyCap} reached; skipping pick ${pick.id}`);
      return;
    }

    const result = await postTweet({ text });

    // postTweet reports failure by returning it, never by throwing, so the
    // catch below has never once seen a refused tweet. Every one was filed in
    // XPost with ok:false and announced nowhere — which is how "X stopped
    // posting" came to look identical to "X was never asked to post".
    if (!result.ok) {
      console.error(`[x] post failed: ${result.error ?? "no reason given"}`);
    }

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

/**
 * The post for a pick that just won, or null when it will not fit.
 *
 * A graded pick is public whatever it cost: `isPickLocked` stops locking a
 * premium pick the moment it has a result, because the thing a subscriber paid
 * for was knowing it before kickoff, not knowing it afterwards. So this names
 * the play in full for free and premium alike, and nothing here leaks anything
 * the pick's own page does not already show to a stranger.
 *
 * Exported for the tests alongside composePickPost.
 */
export function composeWinPost(pick: WinAnnouncement, xHandle: string | null = null): string | null {
  const link = pickUrl(pick.id);
  const who = creditFor(pick.handicapper, xHandle);
  const profit = unitProfit(pick.odds, pick.units, "WIN");
  const units = `+${profit.toFixed(2)}u`;
  const line = `${selectionText(pick)} @ ${formatOdds(pick.odds)}`;

  const full = [`✅ WINNER — ${who}`, "", pick.matchup, line, units, "", link].join("\n");
  if (xLength(full) <= X_MAX_CHARS) return full;

  // Same order of sacrifice as a tip post: the result, the play and the link
  // are the post; the fixture is context, so the fixture is what goes.
  const short = [`✅ WINNER — ${who}`, "", line, units, "", link].join("\n");
  return xLength(short) <= X_MAX_CHARS ? short : null;
}

/**
 * Post a winning pick to X as it is graded.
 *
 * Wins only. A losing tip is already on the handicapper's public record, which
 * is the honest place for it; broadcasting it from the brand account is not
 * transparency, it is just noise nobody asked for, and every post is billed.
 *
 * Shares the enable switch, the plan gate and the daily cap with tip posting,
 * because it shares the account and the bill. Note that this means wins and
 * tips compete for the same cap.
 *
 * Best-effort in every direction, exactly like announcePickToX: it never
 * throws, and an X failure must not affect the grade that was just committed.
 */
export async function announceWinToX(pick: WinAnnouncement): Promise<void> {
  try {
    if (!xConfigured()) return skipped("win", pick.id, "X_CLIENT_ID / X_CLIENT_SECRET are not set");

    const config = await getXAutopostConfig();
    if (!config.enabled) return skipped("win", pick.id, "autoposting is switched off in Admin -> X");

    const ctx = await announceContextFor(pick.handicapper.id);
    if (!ctx.allowed) {
      return skipped("win", pick.id, "the handicapper is not on an active Silver or Gold plan");
    }

    const text = composeWinPost(pick, ctx.xHandle);
    if (!text) return skipped("win", pick.id, "there was nothing publishable within the character limit");

    // Scoped to the win source: the tip post for this same pick carries the
    // same link, and counting it here would mean a tip that was announced can
    // never have its win announced.
    const already = await prisma.xPost.count({
      where: { source: WIN_SOURCE, text: { contains: `/p/${pick.id}` } },
    });
    if (already > 0) return skipped("win", pick.id, "it has already been posted");

    if ((await postedToday()) >= config.dailyCap) {
      console.warn(`[x] autopost daily cap of ${config.dailyCap} reached; skipping win ${pick.id}`);
      return;
    }

    const result = await postTweet({ text });

    // postTweet reports failure by returning it, never by throwing, so the
    // catch below has never once seen a refused tweet. Every one was filed in
    // XPost with ok:false and announced nowhere — which is how "X stopped
    // posting" came to look identical to "X was never asked to post".
    if (!result.ok) {
      console.error(`[x] post failed: ${result.error ?? "no reason given"}`);
    }

    await prisma.xPost
      .create({
        data: {
          username: pick.handicapper.handle,
          text,
          asset: null,
          tweetId: result.tweetId,
          ok: result.ok,
          error: result.error,
          source: WIN_SOURCE,
          sentById: pick.handicapper.userId,
          sentByEmail: `@${pick.handicapper.handle}`,
        },
      })
      .catch(() => null);
  } catch (e) {
    console.error("announceWinToX failed:", e);
  }
}
