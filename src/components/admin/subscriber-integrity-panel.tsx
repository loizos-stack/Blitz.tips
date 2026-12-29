import { Users, TicketPercent } from "lucide-react";
import { formatDate, formatDateTime } from "@/lib/date-format";
import type { SubscriberIntegrity } from "@/lib/subscriber-integrity";

/**
 * Accounts sharing an address, ordered by free trials claimed.
 *
 * Trials are what this costs, so they lead: the cluster at the top is the one
 * that has taken the most for nothing.
 */
export function SubscriberIntegrityPanel({ data }: { data: SubscriberIntegrity }) {
  const { totals, clusters } = data;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="font-semibold">Accounts sharing an address</h2>
        <p className="mt-1 text-sm text-muted">
          A handicapper&apos;s free trial is applied on every checkout and asks no questions, so
          a fresh email is a fresh trial. A farm looks like several accounts opened from one
          address, each with one trial.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Events logged" value={totals.events} />
        <Tile label="Distinct addresses" value={totals.distinctIps} />
        <Tile label="Shared addresses" value={totals.sharedIps} />
        <Tile
          label="Trials on those"
          value={totals.trialsOnSharedIps}
          tone={totals.trialsOnSharedIps > 0 ? "gold" : undefined}
        />
      </div>

      {clusters.length === 0 ? (
        <p className="card p-5 text-sm text-muted">
          No address has been used by more than one account. Logging began when this shipped,
          so this only covers accounts opened since.
        </p>
      ) : (
        clusters.map((c) => (
          <div key={c.ip} className="card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <span className="inline-flex items-center gap-2 font-mono text-sm font-semibold">
                {c.trials > 1 ? (
                  <TicketPercent className="h-4 w-4 text-gold" />
                ) : (
                  <Users className="h-4 w-4 text-muted" />
                )}
                {c.ip}
              </span>
              <span className="text-xs text-muted">
                {c.accounts} accounts · {c.trials} {c.trials === 1 ? "trial" : "trials"} · last
                seen {formatDateTime(c.lastSeen)}
              </span>
            </div>

            <table className="mt-3 w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2">Account</th>
                  <th className="whitespace-nowrap py-2">Registered</th>
                  <th className="py-2">Events</th>
                  <th className="py-2">Subs</th>
                  <th className="py-2">Trials</th>
                </tr>
              </thead>
              <tbody>
                {c.members.map((m) => (
                  <tr key={m.userId} className="border-t border-border">
                    <td className="py-2">
                      <span className="break-all">{m.email}</span>
                      {m.suspended && <span className="ml-2 text-xs text-muted">suspended</span>}
                    </td>
                    <td className="whitespace-nowrap py-2 text-xs text-muted">
                      {formatDate(m.createdAt)}
                    </td>
                    <td className="py-2 tabular-nums text-muted">{m.hits}</td>
                    <td className="py-2 tabular-nums text-muted">{m.subscriptions}</td>
                    <td
                      className={`py-2 tabular-nums font-semibold ${
                        m.trials > 0 ? "text-gold" : "text-muted"
                      }`}
                    >
                      {m.trials}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))
      )}

      <p className="text-xs text-muted">
        Two accounts with one trial between them is a couple. Nine is a farm. A shared address
        is a signal, not a verdict — look before acting.
      </p>
    </div>
  );
}

function Tile({ label, value, tone }: { label: string; value: number; tone?: "gold" }) {
  return (
    <div className="card p-4">
      <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
      <p
        className={`mt-1 font-display text-2xl font-bold tabular-nums ${
          tone === "gold" ? "text-gold" : ""
        }`}
      >
        {value}
      </p>
    </div>
  );
}
