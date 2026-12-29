import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getHandicapperByHandle } from "@/lib/handicappers";
import { summarizeRatings } from "@/lib/reviews";
import { isPickLocked, redactLockedPick } from "@/lib/pick-visibility";
import { canBypassPickPaywall } from "@/lib/permissions";
import { ClvBanner } from "@/components/clv-banner";
import { ReviewsList, type ReviewItem } from "@/components/reviews-list";
import { Stars } from "@/components/stars";
import { HandicapperJsonLd, BreadcrumbJsonLd } from "@/components/json-ld";
import { StatCard } from "@/components/stat-card";
import { PickCard } from "@/components/pick-card";
import { AdSlot } from "@/components/ad-slot";
import { getActiveAds } from "@/lib/ad-slots";
import { interleaveAds } from "@/lib/ads";
import { sportsbookForVisitor } from "@/lib/sportsbooks";
import { PaginatedTrackRecord } from "@/components/paginated-track-record";
import { SubscribeButton } from "@/components/subscribe-button";
import { PurchaseEvent } from "@/components/purchase-event";
import { FollowButton } from "@/components/follow-button";
import { SocialLinks } from "@/components/social-links";
import { Avatar } from "@/components/avatar";
import { SportIcon } from "@/components/sport-icon";
import { SPORT_LABELS } from "@/lib/utils";
import { computeStats } from "@/lib/odds";
import { ProfileRecordFilters } from "@/components/profile-record-filters";
import { isPeriodKey, periodLabel, periodWindow, type PeriodKey } from "@/lib/stat-periods";
import type { PickSport } from "@prisma/client";
import { PlanBadge } from "@/components/plan-badge";
import { getSetting } from "@/lib/settings";
import { DASHBOARD_ORDER_SETTING, resolveSectionOrder } from "@/lib/dashboard-sections";
import { isSubscriptionActive } from "@/lib/subscription-status";
import { nowPaymentsConfigured } from "@/lib/nowpayments";
import { directPaymentSettings } from "@/lib/direct-payments";
import { collectsOnPlatform, platformCollectEnabled } from "@/lib/platform-collect";
import { enrichPickCrests } from "@/lib/pick-logos";
import { MIN_INDEXABLE_PICKS } from "@/lib/seo";
import type { ReactNode } from "react";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<Metadata> {
  const { handle } = await params;
  const handicapper = await getHandicapperByHandle(handle);
  if (!handicapper) return { title: "Handicapper not found" };

  const units = `${handicapper.stats.unitsNet >= 0 ? "+" : ""}${handicapper.stats.unitsNet.toFixed(1)} units`;
  const roi = handicapper.stats.roi !== null ? `, ${handicapper.stats.roi.toFixed(0)}% ROI` : "";
  const sports = handicapper.sports.map((s) => SPORT_LABELS[s] ?? s).join(", ");
  const description =
    `${handicapper.displayName}'s verified sports betting record on Blitz.tips: ${handicapper.stats.record}, ${units}${roi}` +
    `${sports ? ` across ${sports}` : ""}. Follow their picks and subscribe.`;
  const path = `/handicappers/${handicapper.handle}`;

  return {
    title: `${handicapper.displayName} (@${handicapper.handle})`,
    description,
    alternates: { canonical: path },
    // Thin profiles stay out of the index until they have a record to show
    // (see MIN_INDEXABLE_PICKS). `follow` stays on so their outbound links
    // still count. Counted on *graded* picks — totalPicks includes pending ones,
    // which show no result and are exactly the thin content this is about, and
    // the sitemap filters on graded picks too. The two have to agree.
    ...(handicapper.stats.totalPicks - handicapper.stats.pending < MIN_INDEXABLE_PICKS
      ? { robots: { index: false, follow: true } }
      : {}),
    openGraph: {
      type: "profile",
      title: `${handicapper.displayName} — verified record on Blitz.tips`,
      description,
      url: path,
      // Social preview image comes from the sibling opengraph-image.tsx (the
      // verified-record card), so we intentionally don't set images here.
    },
    twitter: {
      card: "summary_large_image",
      title: `${handicapper.displayName} (@${handicapper.handle})`,
      description,
    },
  };
}

export default async function HandicapperProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<{
    sport?: string;
    period?: string;
    // Receipt params set by Stripe's success_url. Read once, reported to
    // GA4 as a purchase, then stripped from the URL client-side.
    subscribed?: string;
    cs?: string;
    amt?: string;
    cur?: string;
  }>;
}) {
  const { handle } = await params;
  const query = await searchParams;
  const handicapper = await getHandicapperByHandle(handle);
  if (!handicapper) notFound();

  const session = await auth();
  const isOwner = session?.user.id && handicapper.userId === session.user.id;

  // Paying the platform directly, when it is switched on and has details
  // to show. Empty list means the option simply isn't offered.
  const direct = await directPaymentSettings();
  const directMethods = direct.enabled ? direct.methods : [];

  // Card checkout is offered either because the handicapper is connected to
  // Stripe, or because the platform will collect on their behalf. Before this
  // the button appeared only in the first case, so a handicapper who had not
  // finished Connect onboarding had no way to be paid by card at all — which
  // was all but one of them.
  const canTakeCards =
    handicapper.stripeAccountReady ||
    collectsOnPlatform(handicapper, await platformCollectEnabled());

  // Suspended profiles disappear from the public site; the owner and admins
  // can still open them (the owner sees the suspension notice below).
  if (handicapper.suspendedAt && !isOwner && session?.user.role !== "ADMIN") notFound();

  let isSubscribed = false;
  let isFollowing = false;
  if (session?.user.id && !isOwner) {
    const [sub, follow] = await Promise.all([
      prisma.subscription.findUnique({
        where: {
          subscriberId_handicapperId: { subscriberId: session.user.id, handicapperId: handicapper.id },
        },
      }),
      prisma.follow.findUnique({
        where: {
          followerId_handicapperId: { followerId: session.user.id, handicapperId: handicapper.id },
        },
      }),
    ]);
    isSubscribed = isSubscriptionActive(sub);
    isFollowing = Boolean(follow);
  }

  // Admins who manage picks read them unlocked here, so the public profile
  // agrees with what the admin Picks tab already shows them. Evaluated last, so
  // `||` short-circuits it away for an owner or a subscriber; for everyone else
  // it costs a session read, and the database lookup behind it only happens
  // once that session turns out to exist.
  const unlocked = isOwner || isSubscribed || (await canBypassPickPaywall());
    const book = await sportsbookForVisitor();
  const allPicks = await enrichPickCrests(handicapper.picksList);
  const ads = await getActiveAds();

  // --- Sport and period filters over the record.
  //
  // Sport applies to everything on the page. Period applies only to the
  // settled record, because a window is a claim about results and a pending
  // pick has none: filtering "last 3 days" would silently drop tips on games
  // that have not kicked off, which is the opposite of what the pending
  // section is for.
  const sport =
    query.sport && query.sport in SPORT_LABELS ? (query.sport as PickSport) : undefined;
  const period: PeriodKey = isPeriodKey(query.period) ? query.period : "all";
  const window = periodWindow(period);

  const picks = sport ? allPicks.filter((p) => p.sport === sport) : allPicks;
  const pendingPicks = picks.filter((p) => p.result === "PENDING");
  const settledPicks = picks
    .filter((p) => p.result !== "PENDING")
    .filter(
      (p) =>
        !window ||
        (p.settledAt !== null && p.settledAt >= window.start && p.settledAt < window.end)
    );

  // The headline figures describe whatever the filters select, so they are
  // recomputed rather than read off the all-time summary.
  const filtered = sport !== undefined || period !== "all";
  const stats = filtered ? computeStats(settledPicks) : handicapper.stats;

  // Reviews are display-only here (writing happens in the subscriber dashboard).
  // Only APPROVED reviews are loaded, so the summary reflects the public set.
  const ratingSummary = summarizeRatings(handicapper.reviews.map((r) => r.rating));
  const reviewItems: ReviewItem[] = handicapper.reviews.map((r) => ({
    id: r.id,
    rating: r.rating,
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    authorName: r.author.name || r.author.username || "Subscriber",
    authorAvatarUrl: r.author.image,
  }));

  // The stacked sections below the profile header; the cover, identity, and
  // subscribe box stay pinned above them.
  const sections: Record<string, ReactNode> = {
    stats: (
      <div className="flex flex-col gap-4">
      <ProfileRecordFilters
        basePath={`/handicappers/${handicapper.handle}`}
        sports={handicapper.sports}
        sport={sport}
        period={period}
      />
      <ClvBanner picks={settledPicks} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Record" value={stats.record} />
        <StatCard
          label="Win rate"
          value={stats.winRate ? `${stats.winRate.toFixed(1)}%` : "—"}
        />
        <StatCard
          label="Net units"
          value={`${stats.unitsNet >= 0 ? "+" : ""}${stats.unitsNet.toFixed(1)}`}
          tone={stats.unitsNet >= 0 ? "accent" : "danger"}
        />
        <StatCard label="ROI" value={stats.roi !== null ? `${stats.roi.toFixed(1)}%` : "—"} />
        {filtered ? (
          <>
            {/* The sample behind the four figures to the left. A 2-0 over three
                days and a 2-0 over a season read identically without it, and a
                short window is exactly where that matters. */}
            <StatCard
              label="Settled"
              value={String(settledPicks.length)}
              sub={settledPicks.length === 1 ? "pick" : "picks"}
            />
            <StatCard
              label="Showing"
              value={periodLabel(period)}
              sub={sport ? (SPORT_LABELS[sport] ?? sport) : "All sports"}
            />
          </>
        ) : (
          <>
            <StatCard
              label="L10"
              value={handicapper.last10Stats.totalPicks > 0 ? handicapper.last10Stats.record : "—"}
              sub={
                handicapper.last10Stats.totalPicks > 0
                  ? `${handicapper.last10Stats.unitsNet >= 0 ? "+" : ""}${handicapper.last10Stats.unitsNet.toFixed(1)}u`
                  : undefined
              }
              subTone={handicapper.last10Stats.unitsNet >= 0 ? "accent" : "danger"}
            />
            <StatCard
              label="Last 30 days"
              value={handicapper.last30Stats.totalPicks > 0 ? handicapper.last30Stats.record : "—"}
              sub={
                handicapper.last30Stats.totalPicks > 0
                  ? `${handicapper.last30Stats.unitsNet >= 0 ? "+" : ""}${handicapper.last30Stats.unitsNet.toFixed(1)}u`
                  : undefined
              }
              subTone={handicapper.last30Stats.unitsNet >= 0 ? "accent" : "danger"}
            />
          </>
        )}
      </div>
      </div>
    ),
    pendingPlays: pendingPicks.length > 0 && (
      <>
        <h2 className="mb-4 flex items-center gap-2 text-xl font-bold">
          Pending tips
          <span className="rounded-full bg-gold/15 px-2 py-0.5 text-xs font-semibold text-gold">
            {pendingPicks.length} pending
          </span>
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {interleaveAds(
            pendingPicks.map((pick) => {
              // Redacted here, not in the card. A locked pick's real matchup,
              // selection and price must never reach the browser at all — the
              // card used to receive them and merely blur them, which hid
              // nothing from view-source.
              const locked = isPickLocked(pick, unlocked);
              return (
                <PickCard
                  key={pick.id}
                  pick={locked ? redactLockedPick(pick) : pick}
                  locked={locked}
                  book={book}
                />
              );
            }),
            ads.creatives,
            (ad, key) => <AdSlot key={key} ad={ad} className="col-span-full" />,
            ads.maxPerList
          )}
        </div>
      </>
    ),
    // Hide the reviews section entirely until the handicapper has at least one
    // (approved) review — no empty "no reviews yet" placeholder.
    reviews: ratingSummary.count > 0 && (
      <ReviewsList
        displayName={handicapper.displayName}
        average={ratingSummary.average}
        count={ratingSummary.count}
        reviews={reviewItems}
      />
    ),
    trackRecord: (
      <>
        <h2 className="mb-4 text-xl font-bold">Track record</h2>
        {allPicks.length === 0 ? (
          <p className="text-muted">No picks posted yet.</p>
        ) : settledPicks.length === 0 ? (
          <p className="text-muted">
            {filtered
              ? "Nothing settled in this window. Try a longer period, or all sports."
              : "No settled picks yet — see the pending tips above."}
          </p>
        ) : (
          <PaginatedTrackRecord
            picks={settledPicks}
            unlocked={unlocked}
            ads={ads.creatives}
            maxAds={ads.maxPerList}
          />
        )}
      </>
    ),
  };

  const profileOrder = resolveSectionOrder("profile", await getSetting(DASHBOARD_ORDER_SETTING.profile));

  // Just back from a successful card checkout. Needs the amount as well as
  // the session id, so a purchase with no value never reaches GA4.
  const purchase =
    query.subscribed === "1" && query.cs && query.amt && Number.isFinite(Number(query.amt))
      ? {
          transactionId: query.cs,
          valueCents: Number(query.amt),
          currency: query.cur || "USD",
        }
      : null;

  return (
    <div>
      {purchase && (
        <PurchaseEvent
          transactionId={purchase.transactionId}
          valueCents={purchase.valueCents}
          currency={purchase.currency}
          handle={handicapper.handle}
          displayName={handicapper.displayName}
        />
      )}
      {!handicapper.suspendedAt && (
        <>
          <HandicapperJsonLd
            handle={handicapper.handle}
            displayName={handicapper.displayName}
            bio={handicapper.bio}
            avatarUrl={handicapper.avatarUrl}
            ratingValue={ratingSummary.average}
            reviewCount={ratingSummary.count}
            prices={{
              weekly: handicapper.weeklyPriceCents,
              monthly: handicapper.monthlyPriceCents,
              annual: handicapper.annualPriceCents,
            }}
            currency={handicapper.priceCurrency}
          />
          <BreadcrumbJsonLd
            items={[
              { name: "Handicappers", path: "/handicappers" },
              { name: handicapper.displayName, path: `/handicappers/${handicapper.handle}` },
            ]}
          />
        </>
      )}
      <div className="relative h-40 w-full overflow-hidden bg-gradient-to-r from-accent/20 via-surface-raised to-gold/15 sm:h-56">
        {handicapper.coverUrl && (
          <Image src={handicapper.coverUrl} alt="" fill priority sizes="100vw" className="object-cover" />
        )}
      </div>
      <div className="container-page pb-12">
      {handicapper.suspendedAt && (
        <div className="mb-6 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">
          This profile is suspended and hidden from the public site. Contact support if you believe
          this is a mistake.
        </div>
      )}
      <div className="flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
        <div className="flex items-start gap-4">
          <Avatar
            src={handicapper.avatarUrl}
            name={handicapper.displayName}
            fallback="logo"
            className="relative z-10 -mt-12 h-24 w-24 shrink-0 rounded-full border-4 border-surface text-2xl sm:-mt-16"
          />
          <div className="pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold">{handicapper.displayName}</h1>
              <PlanBadge plan={handicapper.plan} planStatus={handicapper.planStatus} size="md" />
              {!isOwner && (
                <FollowButton handicapperId={handicapper.id} initialFollowing={isFollowing} />
              )}
            </div>
            <p className="text-muted">@{handicapper.handle}</p>
            {ratingSummary.average !== null && (
              <div className="mt-2 flex items-center gap-2 text-sm">
                <Stars value={ratingSummary.average} />
                <span className="font-semibold">{ratingSummary.average.toFixed(1)}</span>
                <span className="text-muted">
                  ({ratingSummary.count} review{ratingSummary.count === 1 ? "" : "s"})
                </span>
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {handicapper.sports.map((sport) => (
                <span
                  key={sport}
                  className="flex items-center gap-1.5 rounded-full bg-surface-raised px-2.5 py-1 text-xs text-muted"
                >
                  <SportIcon sport={sport} className="h-3.5 w-3.5" />
                  {SPORT_LABELS[sport]}
                </span>
              ))}
            </div>
            {handicapper.bio && <p className="mt-4 max-w-xl text-sm text-muted">{handicapper.bio}</p>}
            <SocialLinks profile={handicapper} className="mt-4" />
          </div>
        </div>

        <div className="w-full md:w-80">
          {!isOwner && isSubscribed ? (
            <div className="card p-4 text-center text-sm text-accent">You&apos;re subscribed</div>
          ) : (
            <SubscribeButton
              handicapperId={handicapper.id}
              displayName={handicapper.displayName}
              packages={{
                WEEKLY: handicapper.weeklyPriceCents,
                MONTHLY: handicapper.monthlyPriceCents,
                ANNUAL: handicapper.annualPriceCents,
              }}
              isSignedIn={Boolean(session)}
              isReady={canTakeCards}
              isOwner={Boolean(isOwner)}
              cryptoEnabled={nowPaymentsConfigured()}
              directMethods={directMethods}
              trialDays={handicapper.subscriptionTrialDays}
              currency={handicapper.priceCurrency}
            />
          )}
        </div>
      </div>

      {profileOrder.map((key) =>
        sections[key] ? (
          <div key={key} className="mt-8">
            {sections[key]}
          </div>
        ) : null
      )}
      </div>
    </div>
  );
}
