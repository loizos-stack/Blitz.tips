import { guardAdminPage } from "@/lib/permissions";
import { loadAdConfig } from "@/lib/ad-slots";
import { AdSlotsManager } from "@/components/admin/ad-slots-manager";

export const dynamic = "force-dynamic";

/**
 * House ad slots: the code shown between cards on the public pages.
 *
 * Not to be confused with /admin/ads, which buys Meta campaigns pointing at
 * this site. This page is the revenue side — other people's creatives here.
 */
export default async function AdminAdSlotsPage() {
  await guardAdminPage("adSlots");

  // Deliberately the uncached read: an admin who has just saved must see what
  // they saved, not a cache entry up to a minute old.
  const config = await loadAdConfig();

  return (
    <div>
      <h2 className="text-xl font-bold">Ad slots</h2>
      <p className="mt-1 text-sm text-muted">
        Paste ad code to show between the handicapper and tip cards on the public pages.
      </p>
      <div className="mt-6">
        <AdSlotsManager initial={config} />
      </div>
    </div>
  );
}
