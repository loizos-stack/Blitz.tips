import Link from "next/link";
import { ShieldAlert, Users } from "lucide-react";
import { formatDateTime } from "@/lib/date-format";
import { monthLabel, MIN_SETTLED_PICKS } from "@/lib/monthly-prizes";
import type { HandicapperIntegrity } from "@/lib/handicapper-integrity";

/**
 * Handicapper accounts sharing an address, for the monthly prize.
 *
 * Ordered so the ones competing for money come first — a cluster where two
 * members both clear the prize floor is the only kind that costs anything.
 */
export function HandicapperIntegrityPanel({ data }: { data: HandicapperIntegrity }) {
  const { totals, clusters, month } = data;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="font-semibold">Handicapper accounts sharing an address</h2>
        <p className="mt-1 text-sm text-muted">
          The leaderboard prize pays cash, and the cheap way to win one is to run several
          accounts and post opposite sides. Records shown are for {monthLabel(month)}, the
          month currently being played for.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Events logged" value={totals.events} />
        <Tile label="Distinct addresses" value={totals.distinctIps} />
        <Tile label="Shared addresses" value={totals.sharedIps} />
        <Tile
          label="Contending for cash"
          value={totals.clustersContending}
          tone={totals.clustersContending > 0 ? "danger" : undefined}
        />
      </div>

      {clusters.length === 0 ? (
        <p className="card p-5 text-sm text-muted">
          No handicapper account has shared an address with another. Logging began when this
          shipped, so this only covers picks posted since.
        </p>
      ) : (
        clusters.map((c) => (
          <div
            key={c.ip}
            className={`card p-5 ${c.contending ? "border-danger/40" : ""}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <span className="inline-flex items-center gap-2 font-mono text-sm font-semibold">
                {c.contending ? (
                  <ShieldAlert className="h-4 w-4 text-danger" />
                ) : (
                  <Users className="h-4 w-4 text-muted" />
                )}
                {c.ip}
              </span>
              <span className="text-xs text-muted">
                {c.members.length} accounts · last seen {formatDateTime(c.lastSeen)}
              </span>
            </div>

            {c.contending && (
              <p className="mt-3 text-xs font-semibold text-danger">
                Two or more of these have {MIN_SETTLED_PICKS}+ settled picks this month, so
                they are both in the running for the prize.
              </p>
            )}

            <table className="mt-3 w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2">Handicapper</th>
                  <th className="py-2">Events</th>
                  <th className="py-2">Settled</th>
                  <th className="py-2">Units</th>
                  <th className="py-2">First seen</th>
                </tr>
              </thead>
              <tbody>
                {c.members.map((m) => (
                  <tr key={m.handicapperId} className="border-t border-border">
                    <td className="py-2">
                      <Link
                        href={`/handicappers/${m.handle}`}
                        className="font-medium text-accent hover:underline"
                      >
                        @{m.handle}
                      </Link>
                      {m.suspended && <span className="ml-2 text-xs text-muted">suspended</span>}
                    </td>
                    <td className="py-2 tabular-nums text-muted">{m.hits}</td>
                    <td className="py-2 tabular-nums">
                      <span className={m.eligible ? "font-semibold" : "text-muted"}>
                        {m.settledThisMonth}
                      </span>
                    </td>
                    <td
                      className={`py-2 tabular-nums font-semibold ${
                        m.unitsThisMonth > 0 ? "text-accent" : m.unitsThisMonth < 0 ? "text-danger" : "text-muted"
                      }`}
                    >
                      {m.unitsThisMonth > 0 ? "+" : ""}
                      {m.unitsThisMonth.toFixed(2)}u
                    </td>
                    <td className="py-2 text-xs text-muted">{formatDateTime(m.firstSeen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))
      )}

      <p className="text-xs text-muted">
        A shared address is a signal, not a verdict — a household, an office and a mobile
        carrier&apos;s NAT all put different people on one address. Look before acting.
      </p>
    </div>
  );
}

function Tile({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "danger";
}) {
  return (
    <div className="card p-4">
      <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
      <p
        className={`mt-1 font-display text-2xl font-bold tabular-nums ${
          tone === "danger" ? "text-danger" : ""
        }`}
      >
        {value}
      </p>
    </div>
  );
}
