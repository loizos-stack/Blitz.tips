import { campaignClicks, linkClicks } from "@/lib/email-clicks";

/**
 * What the click tracking is for: seeing it.
 *
 * Sends and clicks are joined on the campaign key, so "sent 412, clicked 38"
 * reads straight across. The click-through rate is deliberately computed from
 * unique people against sends rather than from raw clicks — one reader opening
 * four links is one person who was interested, and a rate that counted it as
 * four would read as 4x better than the campaign was.
 */
export async function EmailClicksPanel() {
  const campaigns = await campaignClicks(8);

  if (campaigns.length === 0) {
    return (
      <div className="card p-5">
        <p className="font-semibold">Clicks</p>
        <p className="mt-1 text-xs text-muted">
          Links in broadcasts and in the daily digest are tracked. Nothing has been sent or clicked
          in the last 90 days yet.
        </p>
      </div>
    );
  }

  const top = campaigns.find((c) => c.clicks > 0);
  const links = top ? await linkClicks(top.campaign, 5) : [];

  return (
    <div className="card p-5">
      <p className="font-semibold">Clicks</p>
      <p className="mt-1 text-xs text-muted">
        The last 90 days. Rate is unique people who clicked, against the number sent — a reader who
        opens four links is one interested person, not four.
      </p>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-border text-[11px] uppercase tracking-wide text-muted">
              <th className="pb-2 pr-3 font-semibold">Campaign</th>
              <th className="pb-2 pr-3 text-right font-semibold">Sent</th>
              <th className="pb-2 pr-3 text-right font-semibold">Clicks</th>
              <th className="pb-2 pr-3 text-right font-semibold">People</th>
              <th className="pb-2 pr-3 text-right font-semibold">Rate</th>
              <th className="pb-2 text-right font-semibold">Bots</th>
            </tr>
          </thead>
          <tbody>
            {campaigns.map((c) => (
              <tr key={c.campaign} className="border-b border-border/60 last:border-0">
                <td className="max-w-[22rem] truncate py-2 pr-3" title={c.subject}>
                  {c.subject}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums text-muted">
                  {c.sent > 0 ? c.sent.toLocaleString("en-US") : "—"}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums font-semibold">{c.clicks}</td>
                <td className="py-2 pr-3 text-right tabular-nums text-muted">{c.clickers}</td>
                <td className="py-2 pr-3 text-right tabular-nums">
                  {c.sent > 0 ? `${((c.clickers / c.sent) * 100).toFixed(1)}%` : "—"}
                </td>
                <td className="py-2 text-right tabular-nums text-muted">{c.automated || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {top && links.length > 0 && (
        <div className="mt-5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">
            Top links — {top.subject}
          </p>
          <ul className="mt-2 flex flex-col gap-1.5">
            {links.map((l) => (
              <li key={l.url} className="flex items-baseline gap-3 text-sm">
                <span className="w-10 shrink-0 text-right tabular-nums font-semibold">
                  {l.clicks}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted" title={l.url}>
                  {l.url}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="mt-4 text-[11px] text-muted">
        Unsubscribe links are never tracked, and neither is transactional mail — verification,
        password resets and ticket replies go out with their real links. Clicks from the plain-text
        part of an email are not counted.
      </p>
    </div>
  );
}
