import "server-only";
import { prisma } from "@/lib/prisma";
import { unitProfit } from "@/lib/odds";
import { monthWindow, prizeMonth, MIN_SETTLED_PICKS } from "@/lib/monthly-prizes";

/**
 * Handicapper accounts that act from the same address.
 *
 * The monthly prize pays cash for the best settled record, and the cheap way
 * to win a prize like that is not to handicap well — it is to run several
 * accounts, post opposite sides from each, and collect with whichever one was
 * right. One account posting Over and another posting Under is a coin flip
 * bought twice, and against a field it is a real edge.
 *
 * So this groups the handicapper IP log by address and keeps the addresses
 * used by more than one profile. Alongside each it reports what that profile
 * has actually done in the CURRENT prize month — settled picks and net units —
 * because that is the difference between a curiosity and a problem. Two
 * accounts in one house that have never posted are not worth a second look;
 * two sharing an address and both sitting on the money are.
 *
 * None of this is proof and the page says so. Households share a router,
 * offices share a line, and mobile carriers put thousands of strangers behind
 * one NAT address. This is a place to look, not a rule that disqualifies.
 */

export interface HandicapperIpMember {
  handicapperId: string;
  handle: string;
  displayName: string;
  hits: number;
  firstSeen: string;
  lastSeen: string;
  suspended: boolean;
  /** Settled picks this prize month — MIN_SETTLED_PICKS is the prize floor. */
  settledThisMonth: number;
  /** Net units this prize month, the figure the standings rank on. */
  unitsThisMonth: number;
  /** Has enough settled picks to be in the running for this month's cash. */
  eligible: boolean;
}

export interface HandicapperIpCluster {
  ip: string;
  lastSeen: string;
  /** True when two or more members are eligible for this month's prize. */
  contending: boolean;
  members: HandicapperIpMember[];
}

export interface HandicapperIntegrity {
  month: string;
  totals: {
    events: number;
    distinctIps: number;
    sharedIps: number;
    handicappersFlagged: number;
    clustersContending: number;
  };
  clusters: HandicapperIpCluster[];
}

export async function getHandicapperIntegrity(
  now: Date = new Date()
): Promise<HandicapperIntegrity> {
  const month = prizeMonth(now);
  const { start, end } = monthWindow(month);

  const logs = await prisma.handicapperIpLog.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      ip: true,
      createdAt: true,
      handicapperId: true,
      handicapper: { select: { handle: true, displayName: true, suspendedAt: true } },
    },
  });

  // ip -> handicapperId -> running tally
  const byIp = new Map<
    string,
    Map<string, { handle: string; displayName: string; suspended: boolean; hits: number; first: Date; last: Date }>
  >();
  const distinctIps = new Set<string>();

  for (const log of logs) {
    distinctIps.add(log.ip);
    let members = byIp.get(log.ip);
    if (!members) {
      members = new Map();
      byIp.set(log.ip, members);
    }
    const cur = members.get(log.handicapperId);
    if (cur) {
      cur.hits += 1;
      // Rows arrive newest first, so every later one is older.
      if (log.createdAt < cur.first) cur.first = log.createdAt;
    } else {
      members.set(log.handicapperId, {
        handle: log.handicapper.handle,
        displayName: log.handicapper.displayName,
        suspended: Boolean(log.handicapper.suspendedAt),
        hits: 1,
        first: log.createdAt,
        last: log.createdAt,
      });
    }
  }

  // Only shared addresses are interesting, and only their members need the
  // month's record — which is why this is computed after the grouping rather
  // than for every handicapper on the site.
  const sharedIps = [...byIp.entries()].filter(([, members]) => members.size > 1);
  const flagged = new Set<string>();
  for (const [, members] of sharedIps) for (const id of members.keys()) flagged.add(id);

  const monthPicks = flagged.size
    ? await prisma.pick.findMany({
        where: {
          handicapperId: { in: [...flagged] },
          result: { not: "PENDING" },
          settledAt: { gte: start, lt: end },
        },
        select: { handicapperId: true, odds: true, units: true, result: true },
      })
    : [];

  const record = new Map<string, { settled: number; units: number }>();
  for (const pick of monthPicks) {
    const cur = record.get(pick.handicapperId) ?? { settled: 0, units: 0 };
    cur.settled += 1;
    cur.units += unitProfit(pick.odds, pick.units, pick.result);
    record.set(pick.handicapperId, cur);
  }

  const clusters: HandicapperIpCluster[] = sharedIps.map(([ip, members]) => {
    const list: HandicapperIpMember[] = [...members.entries()].map(([handicapperId, m]) => {
      const r = record.get(handicapperId) ?? { settled: 0, units: 0 };
      return {
        handicapperId,
        handle: m.handle,
        displayName: m.displayName,
        hits: m.hits,
        firstSeen: m.first.toISOString(),
        lastSeen: m.last.toISOString(),
        suspended: m.suspended,
        settledThisMonth: r.settled,
        unitsThisMonth: Math.round(r.units * 100) / 100,
        eligible: r.settled >= MIN_SETTLED_PICKS,
      };
    });
    list.sort((a, b) => b.unitsThisMonth - a.unitsThisMonth);
    return {
      ip,
      lastSeen: list.reduce((max, m) => (m.lastSeen > max ? m.lastSeen : max), ""),
      contending: list.filter((m) => m.eligible).length > 1,
      members: list,
    };
  });

  // The ones actually competing for money first, then the most-shared.
  clusters.sort(
    (a, b) =>
      Number(b.contending) - Number(a.contending) ||
      b.members.length - a.members.length ||
      b.lastSeen.localeCompare(a.lastSeen)
  );

  return {
    month,
    totals: {
      events: logs.length,
      distinctIps: distinctIps.size,
      sharedIps: clusters.length,
      handicappersFlagged: flagged.size,
      clustersContending: clusters.filter((c) => c.contending).length,
    },
    clusters,
  };
}
