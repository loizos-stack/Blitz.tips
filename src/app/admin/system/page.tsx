import { getSetting } from "@/lib/settings";
import {
  OddsQuotaCard,
  AnnouncementCard,
  AutoSettleCard,
  LeaderboardEmailCard,
  SyncTeamsCard,
} from "@/components/admin/system-tools";
import { IntegrationsCard } from "@/components/admin/integrations-card";
import { SoccerFeedCard } from "@/components/admin/soccer-feed-card";
import { guardAdminPage } from "@/lib/permissions";

export const dynamic = "force-dynamic";

export default async function AdminSystemPage() {
  await guardAdminPage("system");
  const announcement = (await getSetting("announcement")) ?? "";

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <OddsQuotaCard />
      <AutoSettleCard />
      <LeaderboardEmailCard />
      <SyncTeamsCard />
      <div className="lg:col-span-2">
        <AnnouncementCard initial={announcement} />
      </div>
      <div className="lg:col-span-2">
        <IntegrationsCard />
      </div>
      <div className="lg:col-span-2">
        <SoccerFeedCard />
      </div>
    </div>
  );
}
