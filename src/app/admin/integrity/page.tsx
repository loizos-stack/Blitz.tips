import { guardAdminPage } from "@/lib/permissions";
import { getIntegrityOverview } from "@/lib/integrity";
import { getHandicapperIntegrity } from "@/lib/handicapper-integrity";
import { getSubscriberIntegrity } from "@/lib/subscriber-integrity";
import { IntegrityViewer } from "@/components/admin/integrity-viewer";
import { HandicapperIntegrityPanel } from "@/components/admin/handicapper-integrity-panel";
import { SubscriberIntegrityPanel } from "@/components/admin/subscriber-integrity-panel";

export const dynamic = "force-dynamic";

export default async function AdminIntegrityPage() {
  await guardAdminPage("integrity");
  // Three populations, one page, each with its own thing worth stealing:
  // handicapper accounts (the monthly cash prize), subscriber accounts (free
  // trials), and contest entrants (the supercapper contest). Only the last was
  // being watched.
  const [overview, handicappers, subscribers] = await Promise.all([
    getIntegrityOverview(),
    getHandicapperIntegrity(),
    getSubscriberIntegrity(),
  ]);
  return (
    <div className="flex flex-col gap-8">
      <HandicapperIntegrityPanel data={handicappers} />
      <SubscriberIntegrityPanel data={subscribers} />
      <IntegrityViewer overview={overview} />
    </div>
  );
}
