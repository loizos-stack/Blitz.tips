"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Zap, Lock } from "lucide-react";
import { fetchJson } from "@/lib/fetch-json";

/**
 * Posting every new tip to X, and the two dials that keep it safe.
 *
 * The cap is here rather than in a constant because the thing it protects
 * against is a person: a handicapper posting a dozen tips in an afternoon,
 * each one a billed post with a link in it. Whoever notices the bill should be
 * able to pull the brake without waiting for a deploy.
 *
 * The premium switch does not control whether paid picks are revealed — they
 * never are. It controls whether a premium tip is announced at all.
 */
export function XAutopostCard({
  enabled: initialEnabled,
  premium: initialPremium,
  dailyCap: initialCap,
  postedToday,
}: {
  enabled: boolean;
  premium: boolean;
  dailyCap: number;
  postedToday: number;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [premium, setPremium] = useState(initialPremium);
  const [dailyCap, setDailyCap] = useState(String(initialCap));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save(next: { enabled?: boolean; premium?: boolean; dailyCap?: number }) {
    setBusy(true);
    setError(null);
    setSaved(false);
    const payload = {
      enabled: next.enabled ?? enabled,
      premium: next.premium ?? premium,
      dailyCap: next.dailyCap ?? (Number(dailyCap) || initialCap),
    };
    const res = await fetchJson<{ ok?: boolean; enabled?: boolean; premium?: boolean; dailyCap?: number }>(
      "/api/admin/x/autopost",
      { method: "POST", body: JSON.stringify(payload) }
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setEnabled(Boolean(res.data?.enabled));
    setPremium(Boolean(res.data?.premium));
    setDailyCap(String(res.data?.dailyCap ?? payload.dailyCap));
    setSaved(true);
    router.refresh();
  }

  return (
    <div className="card p-5">
      <p className="flex items-center gap-2 font-semibold">
        <Zap className="h-4 w-4 text-accent" /> Post every tip
      </p>
      <p className="mt-1 text-xs text-muted">
        Each new tip goes out as its own post, linking to the pick, and every tip that{" "}
        <strong>wins</strong> gets a second post as it is graded. A free tip is published in full.
        A premium tip says only that it exists and who posted it &mdash; never the fixture, the
        market or the line &mdash; until it settles, at which point it is public anyway and the
        win names the play. Only Silver and Gold handicappers are posted, and they are tagged by
        the X link on their profile.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => save({ enabled: !enabled })}
          className={`rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-60 ${
            enabled
              ? "bg-accent text-accent-foreground hover:opacity-90"
              : "border border-border hover:bg-surface-raised"
          }`}
        >
          {busy ? "Saving…" : enabled ? "On" : "Off"}
        </button>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={premium}
            disabled={busy}
            onChange={(e) => save({ premium: e.target.checked })}
          />
          <Lock className="h-3.5 w-3.5 text-muted" />
          Announce premium tips too
        </label>

        <label className="flex items-center gap-2 text-sm">
          Cap
          <input
            type="number"
            min={1}
            max={100}
            value={dailyCap}
            disabled={busy}
            onChange={(e) => setDailyCap(e.target.value)}
            onBlur={() => save({ dailyCap: Number(dailyCap) })}
            className="w-20 rounded-lg border border-border bg-surface-raised px-2 py-1.5 text-sm outline-none focus:border-accent"
          />
          <span className="text-muted">a day</span>
        </label>
      </div>

      <p className="mt-3 text-xs text-muted">
        {postedToday} posted today{postedToday >= initialCap ? " — the cap has been reached" : ""}.
        X bills per post, and more when a post carries a link, so the cap is what stops a busy
        afternoon becoming a bill. Tips and wins share it, so a day of heavy posting can use the
        cap up before the evening&rsquo;s results land.
      </p>

      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      {saved && !error && <p className="mt-2 text-sm text-accent">Saved.</p>}
    </div>
  );
}
