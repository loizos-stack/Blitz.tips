"use client";

import { useEffect, useState } from "react";
import { Gauge, Megaphone, CheckCheck, Trophy, SpellCheck } from "lucide-react";

export function OddsQuotaCard() {
  const [data, setData] = useState<{ remaining?: string | null; used?: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function check() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/admin/odds-quota");
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(body.error ?? "Check failed");
      return;
    }
    setData(body);
  }

  useEffect(() => {
    // Deferred so the effect itself doesn't set state synchronously.
    const t = setTimeout(() => void check(), 0);
    return () => clearTimeout(t);
  }, []);

  const remaining = data?.remaining != null ? Number(data.remaining) : null;

  return (
    <div className="card p-5">
      <p className="flex items-center gap-2 font-semibold">
        <Gauge className="h-4 w-4 text-accent" /> Odds API credits
      </p>
      <div className="mt-3 flex items-end gap-6">
        <div>
          <p className={`text-3xl font-bold tabular-nums ${remaining !== null && remaining < 50 ? "text-danger" : ""}`}>
            {data?.remaining ?? "—"}
          </p>
          <p className="text-xs text-muted">remaining this period</p>
        </div>
        <div>
          <p className="text-3xl font-bold tabular-nums">{data?.used ?? "—"}</p>
          <p className="text-xs text-muted">used</p>
        </div>
      </div>
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      <button
        type="button"
        onClick={check}
        disabled={busy}
        className="mt-3 rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-muted hover:text-foreground disabled:opacity-50"
      >
        {busy ? "Checking…" : "Refresh"}
      </button>
    </div>
  );
}

export function AnnouncementCard({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  async function save() {
    setState("saving");
    const res = await fetch("/api/admin/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "announcement", value }),
    });
    setState(res.ok ? "saved" : "error");
  }

  return (
    <div className="card p-5">
      <p className="flex items-center gap-2 font-semibold">
        <Megaphone className="h-4 w-4 text-accent" /> Site announcement
      </p>
      <p className="mt-1 text-xs text-muted">
        Shown as a banner at the top of every page. Leave empty to hide it.
      </p>
      <textarea
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setState("idle");
        }}
        rows={2}
        placeholder="e.g. 🎉 Launch week: 20% off every subscription with code LAUNCH20"
        className="mt-3 w-full rounded-lg border border-border bg-surface-raised px-3 py-2 text-sm outline-none focus:border-accent"
      />
      <div className="mt-2 flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={state === "saving"}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-60"
        >
          {state === "saving" ? "Saving…" : "Save"}
        </button>
        {state === "saved" && <span className="text-sm font-medium text-accent">Saved ✓</span>}
        {state === "error" && <span className="text-sm text-danger">Save failed</span>}
      </div>
    </div>
  );
}

export function AutoSettleCard() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setResult(null);
    const res = await fetch("/api/cron/auto-settle");
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setResult(body.error ?? "Run failed");
      return;
    }
    setResult(
      `${body.settled} settled, ${body.skipped} skipped of ${body.candidates} candidates` +
        (body.errors?.length ? ` — ${body.errors.join("; ")}` : "")
    );
  }

  return (
    <div className="card p-5">
      <p className="flex items-center gap-2 font-semibold">
        <CheckCheck className="h-4 w-4 text-accent" /> Auto-settle picks
      </p>
      <p className="mt-1 text-xs text-muted">
        Grades pending schedule-created picks from final scores. Runs automatically every morning;
        run it now for games that just finished.
      </p>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={run}
          disabled={busy}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-60"
        >
          {busy ? "Running…" : "Run now"}
        </button>
        {result && <span className="text-sm text-muted">{result}</span>}
      </div>
    </div>
  );
}


/**
 * The monthly leaderboard email, run by hand.
 *
 * It sends itself on the 2nd of each month; this is for the first one, for a
 * month the schedule missed, and for reading the copy against real winners
 * before it goes out.
 *
 * Preview and send are separate buttons on purpose. The send freezes the
 * month's winners and mails the whole list in one action, and neither of those
 * is undoable — so the destructive one is never a click away from the safe one
 * by accident, and it asks first.
 */
export function LeaderboardEmailCard() {
  const [busy, setBusy] = useState<"idle" | "preview" | "send">("idle");
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(send: boolean) {
    if (send && !confirm("Freeze last month's winners and email every subscriber? This cannot be undone.")) {
      return;
    }
    setBusy(send ? "send" : "preview");
    setResult(null);
    setError(null);
    const res = await fetch(`/api/cron/leaderboard-email${send ? "" : "?dryRun=1"}`);
    const body = await res.json().catch(() => ({}));
    setBusy("idle");
    if (!res.ok) {
      setError(body.error ?? "Run failed");
      return;
    }
    setResult(
      send
        ? `Sent ${body.sent} · ${body.failed} failed · ${body.skipped} already had it · ${body.winners} winners named`
        : `"${body.subject}" → ${body.wouldSend} of ${body.recipients} recipients` +
            (body.recordedAlready
              ? ""
              : body.wouldRecord
                ? ` — ${body.previous} is not recorded yet, so sending is what names the winners`
                : "")
    );
  }

  return (
    <div className="card p-5">
      <p className="flex items-center gap-2 font-semibold">
        <Trophy className="h-4 w-4 text-gold" /> Monthly leaderboard email
      </p>
      <p className="mt-1 text-xs text-muted">
        Last month&rsquo;s winners and the new board, to everyone who hasn&rsquo;t unsubscribed.
        Sends itself on the 2nd of each month. Preview first &mdash; it writes nothing.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => run(false)}
          disabled={busy !== "idle"}
          className="rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:border-accent hover:text-accent disabled:opacity-60"
        >
          {busy === "preview" ? "Checking…" : "Preview"}
        </button>
        <button
          type="button"
          onClick={() => run(true)}
          disabled={busy !== "idle"}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-60"
        >
          {busy === "send" ? "Sending…" : "Send now"}
        </button>
      </div>
      {result && <p className="mt-2 text-sm text-muted">{result}</p>}
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
    </div>
  );
}


/**
 * Fills the team directory that the posting forms spell-check against.
 *
 * Needed once, after deploy, and again when a new league starts showing up in
 * picks. Until it has run the table is empty, and an empty table deliberately
 * questions nothing — so the feature is silent rather than wrong.
 */
export function SyncTeamsCard() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setResult(null);
    const res = await fetch("/api/cron/sync-teams");
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      // A timeout is killed by the platform and answers with HTML, so there is
      // no `error` field to read — saying only "Run failed" is what made the
      // last one impossible to act on.
      setResult(
        body.error ??
          (res.status === 504
            ? "Timed out — the run was killed before it could report. Tell Claude: this should no longer happen."
            : `Run failed (HTTP ${res.status})`)
      );
      return;
    }
    setResult(
      `${body.fromStaticTables} from the league tables, ${body.fromBoard} from the board, ` +
        `${body.pickSidesRecorded} of ${body.pickSidesSeen} looked up on existing picks` +
        // A run that looks up nothing is the finished state, not a broken one:
        // every name is either recorded or already known to resolve nothing.
        (body.pickSidesSeen === 0 ? " — nothing new to look up, the directory is up to date" : "") +
        (body.unresolved?.length
          ? `. ${body.unresolved.length} resolved nothing and won't be retried: ${body.unresolved.slice(0, 6).join(", ")}`
          : "") +
        // Say it plainly rather than reporting a partial sweep as a finished
        // one. The button is safe to press again; the names already done are
        // skipped.
        (body.truncated
          ? `. Stopped at the time limit in the ${body.stoppedIn} phase` +
            (body.remaining ? ` with ${body.remaining} left` : "") +
            " — press again to continue."
          : "") +
        // Where the time went, in the panel rather than only in the logs. A
        // run that has to be pressed twice is tolerable; not knowing which
        // phase is eating the budget is what made this take three attempts.
        (body.timings
          ? ` (${Object.entries(body.timings)
              .map(([phase, ms]) => `${phase} ${Math.round(Number(ms) / 100) / 10}s`)
              .join(", ")})`
          : "")
    );
  }

  return (
    <div className="card p-5">
      <p className="flex items-center gap-2 font-semibold">
        <SpellCheck className="h-4 w-4 text-accent" /> Team directory
      </p>
      <p className="mt-1 text-xs text-muted">
        The list of real team names that a hand-typed matchup is checked against — a misspelling
        gets a &ldquo;did you mean&hellip;?&rdquo; before the tip is posted. Built from the league
        tables, the odds board, and the teams on existing picks whose crest resolves. Each new pick
        adds its own teams, so this is for seeding it and for a new league.
      </p>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={run}
          disabled={busy}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-60"
        >
          {busy ? "Building…" : "Rebuild directory"}
        </button>
        {result && <span className="text-sm text-muted">{result}</span>}
      </div>
      <p className="mt-2 text-[11px] text-muted">
        Names that resolve nothing are the ones already live with no crest — worth a look, they are
        usually the typos. They are written down so later runs skip them; to look them up again
        after fixing one, open{" "}
        <code className="rounded bg-surface-raised px-1">/api/cron/sync-teams?retryUnresolved=1</code>.
      </p>
    </div>
  );
}
