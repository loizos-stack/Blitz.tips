import { guardAdminPage } from "@/lib/permissions";
import { getIntegrityOverview } from "@/lib/integrity";
import { getHandicapperIntegrity } from "@/lib/handicapper-integrity";
import { IntegrityViewer } from "@/components/admin/integrity-viewer";
import { HandicapperIntegrityPanel } from "@/components/admin/handicapper-integrity-panel";

export const dynamic = "force-dynamic";

export default async function AdminIntegrityPage() {
  await guardAdminPage("integrity");
  // Two populations, one page: contest entrants (the supercapper contest) and
  // handicapper accounts (the monthly cash prize). They were never the same
  // people and only the first was being watched.
  const [overview, handicappers] = await Promise.all([
    getIntegrityOverview(),
    getHandicapperIntegrity(),
  ]);
  return (
    <div className="flex flex-col gap-8">
      <HandicapperIntegrityPanel data={handicappers} />
      <IntegrityViewer overview={overview} />
    </div>
  );
}
