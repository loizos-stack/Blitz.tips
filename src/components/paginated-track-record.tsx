"use client";

import { useState } from "react";
import { PickCard } from "@/components/pick-card";
import { AdSlot } from "@/components/ad-slot";
import { isPickLocked } from "@/lib/pick-visibility";
import { interleaveAds, type AdCreative } from "@/lib/ads";

type CardPick = React.ComponentProps<typeof PickCard>["pick"];

// Track record with client-side "Load more" pagination — shows `pageSize` picks
// at a time so a long history doesn't render (or scroll) all at once.
export function PaginatedTrackRecord({
  picks,
  unlocked,
  pageSize = 6,
  ads = [],
  maxAds = 0,
}: {
  picks: CardPick[];
  unlocked: boolean;
  pageSize?: number;
  /**
   * House ad creatives for the slots between cards. Passed down as data rather
   * than read here: the store is server-only and this list paginates in the
   * browser.
   */
  ads?: AdCreative[];
  maxAds?: number;
}) {
  const [count, setCount] = useState(pageSize);
  const visible = picks.slice(0, count);
  const remaining = picks.length - count;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {/* Interleaved over what is actually on screen, not the whole history,
            so revealing another page adds ads at the same spacing instead of
            re-flowing the ones already there. */}
        {interleaveAds(
          visible.map((pick) => (
            <PickCard key={pick.id} pick={pick} locked={isPickLocked(pick, unlocked)} />
          )),
          ads,
          (ad, key) => <AdSlot key={key} ad={ad} className="col-span-full" />,
          maxAds
        )}
      </div>
      {remaining > 0 && (
        <div className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={() => setCount((c) => c + pageSize)}
            className="rounded-lg border border-border px-5 py-2.5 text-sm font-semibold hover:border-accent hover:text-accent"
          >
            Load more ({remaining} more)
          </button>
        </div>
      )}
    </>
  );
}
