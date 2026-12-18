import "server-only";
import { prisma } from "@/lib/prisma";

/**
 * Accounts opened from the same address.
 *
 * The cheat here is free trials. A handicapper's subscriptionTrialDays is
 * applied on every checkout and asks no questions, so a fresh email is a fresh
 * trial, and nothing stops the same person doing it ten times. The only trace
 * that leaves is a row of accounts registered minutes apart from one address.
 *
 * So each member carries the number it has actually claimed — `hadTrial` on
 * the subscription, which is set from Stripe's trial_start and never unset, so
 * a trial that converted still counts. A cluster where five accounts have one
 * trial each is the whole problem in one line.
 *
 * Signal, not verdict, and more so here than for handicappers because
 * subscribers are many: families share a router, student houses share a line,
 * and a mobile carrier puts thousands of strangers on one address. Two
 * accounts with one trial between them is a couple. Nine is a farm.
 */

export interface SubscriberIpMember {
  userId: string;
  email: string;
  name: string | null;
  createdAt: string;
  firstSeen: string;
  lastSeen: string;
  hits: number;
  subscriptions: number;
  trials: number;
  suspended: boolean;
}

export interface SubscriberIpCluster {
  ip: string;
  lastSeen: string;
  accounts: number;
  /** Free trials claimed across every account on this address. */
  trials: number;
  members: SubscriberIpMember[];
}

export interface SubscriberIntegrity {
  totals: {
    events: number;
    distinctIps: number;
    sharedIps: number;
    accountsFlagged: number;
    trialsOnSharedIps: number;
  };
  clusters: SubscriberIpCluster[];
}

/** Below this an address is a household, not a finding. */
const MIN_ACCOUNTS = 2;

export async function getSubscriberIntegrity(): Promise<SubscriberIntegrity> {
  const logs = await prisma.userIpLog.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      ip: true,
      createdAt: true,
      userId: true,
      user: { select: { email: true, name: true, createdAt: true, suspendedAt: true } },
    },
  });

  const byIp = new Map<
    string,
    Map<
      string,
      {
        email: string;
        name: string | null;
        createdAt: Date;
        suspended: boolean;
        hits: number;
        first: Date;
        last: Date;
      }
    >
  >();
  const distinctIps = new Set<string>();

  for (const log of logs) {
    distinctIps.add(log.ip);
    let members = byIp.get(log.ip);
    if (!members) {
      members = new Map();
      byIp.set(log.ip, members);
    }
    const cur = members.get(log.userId);
    if (cur) {
      cur.hits += 1;
      // Newest first, so anything later is older.
      if (log.createdAt < cur.first) cur.first = log.createdAt;
    } else {
      members.set(log.userId, {
        email: log.user.email ?? "—",
        name: log.user.name,
        createdAt: log.user.createdAt,
        suspended: Boolean(log.user.suspendedAt),
        hits: 1,
        first: log.createdAt,
        last: log.createdAt,
      });
    }
  }

  const shared = [...byIp.entries()].filter(([, m]) => m.size >= MIN_ACCOUNTS);
  const flagged = new Set<string>();
  for (const [, m] of shared) for (const id of m.keys()) flagged.add(id);

  // Only the flagged accounts need their subscription history.
  const subs = flagged.size
    ? await prisma.subscription.findMany({
        where: { subscriberId: { in: [...flagged] } },
        select: { subscriberId: true, hadTrial: true },
      })
    : [];
  const tally = new Map<string, { subscriptions: number; trials: number }>();
  for (const s of subs) {
    const cur = tally.get(s.subscriberId) ?? { subscriptions: 0, trials: 0 };
    cur.subscriptions += 1;
    if (s.hadTrial) cur.trials += 1;
    tally.set(s.subscriberId, cur);
  }

  const clusters: SubscriberIpCluster[] = shared.map(([ip, members]) => {
    const list: SubscriberIpMember[] = [...members.entries()].map(([userId, m]) => {
      const t = tally.get(userId) ?? { subscriptions: 0, trials: 0 };
      return {
        userId,
        email: m.email,
        name: m.name,
        createdAt: m.createdAt.toISOString(),
        firstSeen: m.first.toISOString(),
        lastSeen: m.last.toISOString(),
        hits: m.hits,
        subscriptions: t.subscriptions,
        trials: t.trials,
        suspended: m.suspended,
      };
    });
    list.sort((a, b) => b.trials - a.trials || a.createdAt.localeCompare(b.createdAt));
    return {
      ip,
      lastSeen: list.reduce((max, m) => (m.lastSeen > max ? m.lastSeen : max), ""),
      accounts: list.length,
      trials: list.reduce((sum, m) => sum + m.trials, 0),
      members: list,
    };
  });

  // Most free trials first — that is the cost, and the reason to look.
  clusters.sort(
    (a, b) => b.trials - a.trials || b.accounts - a.accounts || b.lastSeen.localeCompare(a.lastSeen)
  );

  return {
    totals: {
      events: logs.length,
      distinctIps: distinctIps.size,
      sharedIps: clusters.length,
      accountsFlagged: flagged.size,
      trialsOnSharedIps: clusters.reduce((sum, c) => sum + c.trials, 0),
    },
    clusters,
  };
}
