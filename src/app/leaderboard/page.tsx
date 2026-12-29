import Link from "next/link";
import type { Metadata } from "next";
import {
  Crown,
  Medal,
  Coins,
  Percent,
  TrendingUp,
  Flame,
  History,
  ListChecks,
  CalendarRange,
  Crosshair,
  Infinity,
  type LucideIcon,
} from "lucide-react";
import {
  listHandicapperSummaries,
  listHandicapperSummariesInWindow,
  type HandicapperSummary,
} from "@/lib/handicappers";
import { Avatar } from "@/components/avatar";
import { SportFilterSelect } from "@/components/sport-filter-select";
import { PlanBadge } from "@/components/plan-badge";
import { formatStreak } from "@/lib/analytics";
import { MIN_CLV_SAMPLE } from "@/lib/clv";
import { SPORT_LABELS } from "@/lib/utils";
import { cn } from "@/lib/utils";
import { siteUrl } from "@/lib/site";
import { ShareButtons } from "@/components/share-buttons";
import { MonthlyPrizeBoard } from "@/components/monthly-prize-board";
import {
  PRIZE_CENTS,
  PRIZE_POOL_CENTS,
  boardMonth,
  monthlyStandings,
  prizePhase,
  startsOnLabel,
} from "@/lib/monthly-prizes";
import { formatCents } from "@/lib/utils";
import {
  LEADERBOARD_PERIODS,
  isPeriodKey,
  periodLabel,
  periodWindow,
  type PeriodKey,
} from "@/lib/stat-periods";
import type { PickSport } from "@prisma/client";

// Built from the prize constants rather than typed out. These strings are the
// ones nobody looks at when the amounts change — they sit in <head> and in
// link previews, so a stale figure here is the version that gets shared.
const POOL = formatCents(PRIZE_POOL_CENTS);
const SPLIT = `${formatCents(PRIZE_CENTS[0])}, ${formatCents(PRIZE_CENTS[1])} and ${formatCents(PRIZE_CENTS[2])}`;
const SOCIAL_TITLE = `Handicapper Leaderboard — ${POOL} monthly prizes — Blitz.tips`;
const SOCIAL_DESCRIPTION = `${SPLIT} every month to the handicappers with the best settled record. Verified, unedited, ranked.`;

export const metadata: Metadata = {
  title: "Leaderboard",
  description: `${POOL} in cash prizes every month for the best verified handicappers. The Blitz.tips leaderboard ranks them by net units, ROI, win rate, and current streak across the NFL, NBA, MLB, NHL, and soccer.`,
  alternates: { canonical: "/leaderboard" },
  openGraph: {
    title: SOCIAL_TITLE,
    description: SOCIAL_DESCRIPTION,
    url: "/leaderboard",
  },
  twitter: {
    card: "summary_large_image",
    title: SOCIAL_TITLE,
    description: SOCIAL_DESCRIPTION,
  },
};
export const dynamic = "force-dynamic";

// Leaderboard "views" — one active at a time. `gold` and `silver` restrict the
// population to that plan tier (ranked by net units); the rest rank everyone by
// the chosen metric. No view pins featured cappers first — every row is at its
// true rank for the active view.
type View = {
  label: string;
  Icon: LucideIcon;
  iconClass: string;
  value: (h: HandicapperSummary) => number;
  filter?: (h: HandicapperSummary) => boolean;
  /**
   * Rate-based views only: how many decided picks before the rate is ranked at
   * face value. Rows below it keep their real numbers but sort beneath every
   * qualified row, so a 3-0 start cannot outrank a long winning record.
   */
  minSample?: number;
  /** Shown under the pills when the view is active, to explain its rule. */
  note?: string;
};

/**
 * How many decided picks a rate needs before it ranks at face value.
 *
 * A win rate or ROI off a handful of picks is not a measurement, and this board
 * is the first thing a buyer sees. Ten is deliberately lower than the twenty
 * CLV asks for: CLV is a claim the site makes about skill, whereas win rate is
 * a fact about a record that only needs enough sample not to be noise — and a
 * threshold high enough to empty the seven-day board would just hide the
 * question rather than answer it.
 *
 * The codebase already works this way elsewhere: hotHandicappers requires
 * settled picks before ranking by ROI, and the contest marks entries below
 * `minPicks` as not yet qualified rather than ranking them.
 */
const MIN_RATE_SAMPLE = 10;

/** Decided picks (wins + losses) — pushes are not evidence either way. */
const decidedCount = (h: HandicapperSummary) => h.stats.wins + h.stats.losses;

const VIEWS: Record<string, View> = {
  units: { label: "Net units", Icon: Coins, iconClass: "text-accent", value: (h) => h.stats.unitsNet },
  winRate: {
    label: "Win rate",
    Icon: Percent,
    iconClass: "text-sky-500",
    value: (h) => h.stats.winRate ?? -Infinity,
    minSample: MIN_RATE_SAMPLE,
    note: `Ranked on win rate. Handicappers with fewer than ${MIN_RATE_SAMPLE} decided picks are listed below the ranked rows — a rate off a handful of picks is not a measurement.`,
  },
  roi: {
    label: "ROI",
    Icon: TrendingUp,
    iconClass: "text-teal-500",
    value: (h) => h.stats.roi ?? -Infinity,
    minSample: MIN_RATE_SAMPLE,
    note: `Ranked on ROI. Handicappers with fewer than ${MIN_RATE_SAMPLE} decided picks are listed below the ranked rows — a return off a handful of picks is not a measurement.`,
  },
  // Closing line value: the one metric a capper cannot produce by choosing
  // which results to show, because the closing price is not theirs to choose.
  // Everyone sits below the sample threshold until the clv-capture job runs —
  // the empty state below says so rather than reading as "nobody qualifies".
  clv: {
    label: "Beat the close",
    Icon: Crosshair,
    iconClass: "text-emerald-500",
    value: (h) => h.clv.averageClv ?? -Infinity,
    filter: (h) => h.clv.measured >= MIN_CLV_SAMPLE,
    note: `Average closing line value, over handicappers with at least ${MIN_CLV_SAMPLE} picks whose closing price was captured. Taking a better number than the market's final price is evidence of an edge whether the pick won or lost.`,
  },
  streak: { label: "Streak", Icon: Flame, iconClass: "text-orange-500", value: (h) => h.currentStreak },
  l10: { label: "L10", Icon: History, iconClass: "text-violet-500", value: (h) => h.last10Stats.unitsNet },
  picks: { label: "Picks made", Icon: ListChecks, iconClass: "text-muted", value: (h) => h.stats.totalPicks },
  // The plan tiers are filters, not the headline. They live at the end of the
  // row because a visitor arriving at a leaderboard wants the leaderboard —
  // opening on "Gold" showed a paid subset and read as a ranking of everyone.
  gold: {
    label: "Gold",
    Icon: Crown,
    iconClass: "text-yellow-500",
    value: (h) => h.stats.unitsNet,
    filter: (h) => h.plan === "GOLD" && h.planStatus === "ACTIVE",
  },
  silver: {
    label: "Silver",
    Icon: Medal,
    iconClass: "text-zinc-400",
    value: (h) => h.stats.unitsNet,
    filter: (h) => h.plan === "SILVER" && h.planStatus === "ACTIVE",
  },
};

/**
 * The row grid, with and without the CLV column.
 *
 * Written out in full rather than composed, because Tailwind only ships classes
 * it can see as literal text — an interpolated track list compiles to nothing
 * and the table silently loses its columns. The CLV column is added only on the
 * CLV view: ten tracks is tight even at `lg`, and a column that reads "—" for
 * everyone is worse than no column on the eight views that don't rank by it.
 */
const GRID_LG = "lg:grid-cols-[3rem_1fr_5rem_5rem_5rem_5rem_4.5rem_4.5rem_4.5rem]";
const GRID_LG_CLV = "lg:grid-cols-[3rem_1fr_5rem_5rem_5rem_5rem_4.5rem_4.5rem_4.5rem_5rem]";

const VIEW_KEYS = Object.keys(VIEWS);
// Everyone, best net units first. Net units rather than ROI for the same
// reason the monthly prize uses it: ROI rewards a tiny lucky sample.
const DEFAULT_VIEW = "units";

export default async function LeaderboardPage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; sport?: string; period?: string }>;
}) {
  const params = await searchParams;
  const viewKey = params.sort && params.sort in VIEWS ? params.sort : DEFAULT_VIEW;
  const view = VIEWS[viewKey];
  const sportFilter =
    params.sport && params.sport in SPORT_LABELS ? (params.sport as PickSport) : undefined;
  const period: PeriodKey = isPeriodKey(params.period) ? params.period : "all";
  const window = periodWindow(period);

  /** Every filter link carries the other two, so choosing one never clears them. */
  const hrefFor = (next: { sort?: string; sport?: string | null; period?: PeriodKey }) => {
    const q = new URLSearchParams();
    const sort = next.sort ?? viewKey;
    const sp = next.sport === undefined ? sportFilter : next.sport;
    const pe = next.period ?? period;
    if (sort !== DEFAULT_VIEW) q.set("sort", sort);
    if (sp) q.set("sport", sp);
    if (pe !== "all") q.set("period", pe);
    const qs = q.toString();
    return `/leaderboard${qs ? `?${qs}` : ""}`;
  };

  // The prize race is its own query — a month's settled picks, not the
  // all-time figures the table below is built from. Before the first month
  // opens there is nothing to rank, so the query is skipped entirely.
  const phase = prizePhase();
  const month = boardMonth();
  const [handicappers, standings] = await Promise.all([
    window
      ? listHandicapperSummariesInWindow(window.start, window.end)
      : listHandicapperSummaries(),
    phase === "live" ? monthlyStandings(month) : Promise.resolve([]),
  ]);

  let list = sportFilter ? handicappers.filter((h) => h.sports.includes(sportFilter)) : handicappers;
  // A leaderboard ranks records, and no record is not a good one. Without this
  // the all-time board put every profile that had never settled a pick at
  // +0.00 — above everyone actually down units, which is both wrong and a
  // standing insult to the cappers who posted and got graded. The period views
  // drop them at the query, so this only has to cover all time.
  list = list.filter((h) => h.stats.wins + h.stats.losses + h.stats.pushes > 0);
  if (view.filter) list = list.filter(view.filter);

  // Rank strictly by the active view's metric — no featured-first pinning.
  //
  // On a rate view, qualified rows come first as a block and unqualified ones
  // follow, each block sorted by the metric. Demoting rather than hiding is the
  // same choice the contest makes for entries under `minPicks`: a capper five
  // picks into a good run still appears, just not above a settled record.
  const min = view.minSample;
  const qualifies = (h: HandicapperSummary) => min === undefined || decidedCount(h) >= min;
  const sorted = [...list].sort(
    (a, b) => Number(qualifies(b)) - Number(qualifies(a)) || view.value(b) - view.value(a)
  );
  const unrankedCount = min === undefined ? 0 : sorted.filter((h) => !qualifies(h)).length;
  const showClv = viewKey === "clv";

  return (
    <div className="relative overflow-hidden">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[url('/auth-bg.svg')] bg-cover bg-center"
      />
      <div className="container-page relative py-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">
            Leaderboard{" "}
            <span className="whitespace-nowrap text-gold">
              — {formatCents(PRIZE_POOL_CENTS)}/month
            </span>
          </h1>
          <p className="mt-2 text-muted">
            {period === "all"
              ? "Every verified handicapper, ranked by their full, unedited pick history."
              : `Ranked on picks settled in ${periodLabel(period).toLowerCase()} — ${
                  period === "7d" || period === "30d" ? "a rolling window" : "calendar month"
                }.`}{" "}
            {phase === "upcoming"
              ? `From ${startsOnLabel()}, the top three by net units each month win ${formatCents(PRIZE_POOL_CENTS)} between them.`
              : `Every month the top three by net units win ${formatCents(PRIZE_POOL_CENTS)} between them.`}
          </p>
        </div>
        <ShareButtons
          url={`${siteUrl()}/leaderboard`}
          text={`The sharpest verified sports handicappers on Blitz.tips, ranked by net units, ROI and win rate — and ${formatCents(PRIZE_POOL_CENTS)} in prizes every month 📈`}
        />
      </div>

      <div className="mb-8">
        <MonthlyPrizeBoard month={month} standings={standings} phase={phase} />
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-2">
        {VIEW_KEYS.map((key) => {
          const v = VIEWS[key];
          const active = key === viewKey;
          return (
            <Link
              key={key}
              href={hrefFor({ sort: key })}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium",
                active ? "border-accent bg-accent/10 text-accent" : "border-border text-muted hover:text-foreground"
              )}
            >
              <v.Icon className={cn("h-4 w-4", v.iconClass)} />
              {v.label}
            </Link>
          );
        })}
      </div>

      {/* The active view's rule, where it has one. A board that quietly demotes
          or excludes rows owes the reader the reason — without this the CLV
          view in particular reads as broken rather than as waiting for data. */}
      {view.note && (
        <p className="mb-6 -mt-3 max-w-3xl text-xs text-muted">
          {view.note}
          {unrankedCount > 0 && ` ${unrankedCount} listed below the ranked rows.`}
        </p>
      )}

      {/* Period on its own row: it answers a different question from the metric
          pills above it, and reading them as one list suggested they were
          alternatives rather than combinable. */}
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <span className="mr-1 text-xs font-medium uppercase tracking-wide text-muted">Period</span>
        {LEADERBOARD_PERIODS.map((p) => {
          const active = p.key === period;
          return (
            <Link
              key={p.key}
              href={hrefFor({ period: p.key })}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium",
                active
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-border text-muted hover:text-foreground"
              )}
            >
              {p.key === "all" ? <Infinity className="h-4 w-4" /> : <CalendarRange className="h-4 w-4" />}
              {p.label}
            </Link>
          );
        })}
        <SportFilterSelect
          basePath="/leaderboard"
          sort={viewKey}
          sport={sportFilter}
          period={period === "all" ? undefined : period}
        />
      </div>

      <div className="card overflow-hidden">
        <div
          className={cn(
            "hidden gap-4 border-b border-border px-5 py-3 text-xs font-medium uppercase tracking-wide text-muted md:grid md:grid-cols-[3rem_1fr_6rem_6rem_6rem_6rem]",
            showClv ? GRID_LG_CLV : GRID_LG
          )}
        >
          <span>#</span>
          <span>Handicapper</span>
          <span className="text-right">Record</span>
          <span className="text-right">Win %</span>
          <span className="text-right">Units</span>
          <span className="text-right">ROI</span>
          <span className="hidden text-right lg:block">Streak</span>
          <span className="hidden text-right lg:block">L10</span>
          <span className="hidden text-right lg:block">Picks</span>
          {showClv && <span className="hidden text-right lg:block">CLV</span>}
        </div>
        {sorted.length === 0 ? (
          <p className="p-8 text-center text-muted">
            {/* The CLV board is empty for a different reason from every other
                filter: the closing prices are not being collected. Saying so
                keeps it from reading as "no handicapper beats the close". */}
            {showClv
              ? `Nobody has ${MIN_CLV_SAMPLE} picks with a recorded closing price yet, so there is nothing to rank here. This board fills in as closing prices are collected.`
              : period === "all"
                ? "No handicappers match this filter yet."
                : `Nobody has a settled pick in ${periodLabel(period).toLowerCase()} matching this filter.`}
          </p>
        ) : (
          sorted.map((h, i) => {
            return (
            <Link
              key={h.id}
              href={`/handicappers/${h.handle}`}
              className={cn(
                "grid grid-cols-[2rem_1fr_auto] items-center gap-3 border-b border-border px-5 py-4 last:border-b-0 hover:bg-surface-raised/60 md:grid-cols-[3rem_1fr_6rem_6rem_6rem_6rem] md:gap-4",
                showClv ? GRID_LG_CLV : GRID_LG
              )}
            >
              <span className="text-sm font-bold text-muted">#{i + 1}</span>
              <div className="flex min-w-0 items-center gap-3">
                <Avatar
                  src={h.avatarUrl}
                  name={h.displayName}
                  fallback="logo"
                  className="h-10 w-10 shrink-0 rounded-full text-sm"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate font-semibold">{h.displayName}</p>
                    <PlanBadge plan={h.plan} planStatus={h.planStatus} />
                  </div>
                  <p className="truncate text-sm text-muted">@{h.handle}</p>
                </div>
              </div>
              <span className="hidden text-right tabular-nums md:block">{h.stats.record}</span>
              <span className="hidden text-right tabular-nums md:block">
                {h.stats.winRate ? `${h.stats.winRate.toFixed(1)}%` : "—"}
              </span>
              <span
                className={cn(
                  "hidden text-right font-semibold tabular-nums md:block",
                  h.stats.unitsNet >= 0 ? "text-accent" : "text-danger"
                )}
              >
                {h.stats.unitsNet >= 0 ? "+" : ""}
                {h.stats.unitsNet.toFixed(1)}
              </span>
              <span className="hidden text-right tabular-nums text-muted md:block">
                {h.stats.roi !== null ? `${h.stats.roi.toFixed(1)}%` : "—"}
              </span>
              <span
                className={cn(
                  "hidden text-right font-semibold tabular-nums lg:block",
                  h.currentStreak > 0 ? "text-accent" : h.currentStreak < 0 ? "text-danger" : "text-muted"
                )}
              >
                {formatStreak(h.currentStreak)}
              </span>
              <span className="hidden text-right tabular-nums text-muted lg:block">
                {h.last10Stats.totalPicks > 0 ? h.last10Stats.record : "—"}
              </span>
              <span className="hidden text-right tabular-nums text-muted lg:block">{h.stats.totalPicks}</span>
              {showClv && (
                <span
                  className={cn(
                    "hidden text-right font-semibold tabular-nums lg:block",
                    (h.clv.averageClv ?? 0) > 0 ? "text-accent" : "text-muted"
                  )}
                >
                  {h.clv.averageClv === null
                    ? "—"
                    : `${h.clv.averageClv > 0 ? "+" : ""}${h.clv.averageClv.toFixed(2)}%`}
                </span>
              )}
            </Link>
          );
          })
        )}
      </div>
      </div>
    </div>
  );
}
