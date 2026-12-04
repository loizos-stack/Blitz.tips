import "server-only";
import { prisma } from "@/lib/prisma";
import { subjectKeyOf } from "@/lib/broadcast";

/**
 * Reading the click data back.
 *
 * Clicks are joined to sends through the campaign key, which is the same
 * `subjectKeyOf(subject)` that EmailDelivery records — so "412 sent, 38
 * clicked" comes out of two counts rather than a stored join. That keeps the
 * send path free of bookkeeping it would otherwise have to get right under
 * load.
 *
 * Automated clicks are counted separately everywhere rather than filtered out
 * at the source. A corporate scanner fetching every link the moment a
 * broadcast lands is a real thing that happened to the message, and a rate
 * that quietly excluded them would be a number nobody could reconcile against
 * the raw table.
 */

export interface CampaignClicks {
  campaign: string;
  /** The subject as last sent under this key, for display. */
  subject: string;
  sent: number;
  /** Clicks from readers. */
  clicks: number;
  /** People, not clicks — the same reader opening three links counts once. */
  clickers: number;
  /** Clicks attributed to scanners and link-preview bots. */
  automated: number;
  lastClickAt: Date | null;
  lastSentAt: Date | null;
}

export interface LinkClicks {
  url: string;
  clicks: number;
  clickers: number;
}

const WINDOW_DAYS = 90;

/** Recent campaigns with their send and click counts, most recent first. */
export async function campaignClicks(limit = 20): Promise<CampaignClicks[]> {
  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);

  const [deliveries, clicks] = await Promise.all([
    prisma.emailDelivery.groupBy({
      by: ["subjectKey", "subject"],
      where: { sentAt: { gte: since } },
      _count: { _all: true },
      _max: { sentAt: true },
    }),
    prisma.emailClick.findMany({
      where: { clickedAt: { gte: since } },
      select: { campaign: true, userId: true, automated: true, clickedAt: true },
    }),
  ]);

  // Grouping in memory: this is one query's worth of rows over a quarter, and
  // "unique people" is a distinct-count Prisma's groupBy cannot express.
  const byCampaign = new Map<
    string,
    { clicks: number; automated: number; users: Set<string>; last: Date | null }
  >();
  for (const click of clicks) {
    const entry = byCampaign.get(click.campaign) ?? {
      clicks: 0,
      automated: 0,
      users: new Set<string>(),
      last: null,
    };
    if (click.automated) entry.automated++;
    else {
      entry.clicks++;
      if (click.userId) entry.users.add(click.userId);
    }
    if (!entry.last || click.clickedAt > entry.last) entry.last = click.clickedAt;
    byCampaign.set(click.campaign, entry);
  }

  const rows: CampaignClicks[] = [];
  const seen = new Set<string>();

  for (const d of deliveries) {
    const entry = byCampaign.get(d.subjectKey);
    seen.add(d.subjectKey);
    rows.push({
      campaign: d.subjectKey,
      subject: d.subject,
      sent: d._count._all,
      clicks: entry?.clicks ?? 0,
      clickers: entry?.users.size ?? 0,
      automated: entry?.automated ?? 0,
      lastClickAt: entry?.last ?? null,
      lastSentAt: d._max.sentAt,
    });
  }

  // Campaigns that record no deliveries — the daily digest sends one at a time
  // and keeps no EmailDelivery row, so it would otherwise never appear.
  for (const [campaign, entry] of byCampaign) {
    if (seen.has(campaign)) continue;
    rows.push({
      campaign,
      subject: campaign,
      sent: 0,
      clicks: entry.clicks,
      clickers: entry.users.size,
      automated: entry.automated,
      lastClickAt: entry.last,
      lastSentAt: null,
    });
  }

  rows.sort((a, b) => {
    const at = a.lastSentAt ?? a.lastClickAt ?? new Date(0);
    const bt = b.lastSentAt ?? b.lastClickAt ?? new Date(0);
    return bt.getTime() - at.getTime();
  });

  return rows.slice(0, limit);
}

/** The links inside one campaign, best first. */
export async function linkClicks(campaign: string, limit = 10): Promise<LinkClicks[]> {
  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const rows = await prisma.emailClick.findMany({
    where: { campaign, automated: false, clickedAt: { gte: since } },
    select: { url: true, userId: true },
  });

  const byUrl = new Map<string, { clicks: number; users: Set<string> }>();
  for (const row of rows) {
    const entry = byUrl.get(row.url) ?? { clicks: 0, users: new Set<string>() };
    entry.clicks++;
    if (row.userId) entry.users.add(row.userId);
    byUrl.set(row.url, entry);
  }

  return [...byUrl.entries()]
    .map(([url, e]) => ({ url, clicks: e.clicks, clickers: e.users.size }))
    .sort((a, b) => b.clicks - a.clicks)
    .slice(0, limit);
}

/** The campaign key a subject line will be recorded under. */
export { subjectKeyOf };
