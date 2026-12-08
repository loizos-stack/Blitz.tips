"use client";

import { useState } from "react";
import { Plus, Minus } from "lucide-react";
import type { ReactNode } from "react";
import { formatOdds } from "@/lib/odds";
import { AdminSelect, AdminButton } from "@/components/admin/admin-actions";
import { PickCorrection } from "@/components/admin/pick-correction";
import { LocalTime } from "@/components/local-time";
import { BET_TYPE_LABELS, SPORT_LABELS } from "@/lib/utils";

const RESULT_OPTIONS = [
  { value: "PENDING", label: "Pending" },
  { value: "WIN", label: "Win" },
  { value: "LOSS", label: "Loss" },
  { value: "PUSH", label: "Push" },
  { value: "VOID", label: "Void" },
];

/** Everything the table and the expanded panel need, already serialised. */
export interface AdminPickRowData {
  id: string;
  handle: string;
  matchup: string;
  selection: string;
  sport: string;
  league: string | null;
  betType: string;
  linePoint: number | null;
  playerName: string | null;
  playerTeam: string | null;
  analysis: string | null;
  isPremium: boolean;
  odds: number;
  units: number;
  result: string;
  createdAt: string;
  eventStartsAt: string;
  oddsApiEventId: string | null;
  oddsApiSportKey: string | null;
  marketKey: string | null;
}

/**
 * One pick in the admin table, with the rest of it a click away.
 *
 * The matchup and selection columns used to be `max-w-44 truncate`, which on a
 * soccer fixture meant "FC Viktoria Köln vs F…" and "FC Viktoria Köln to …" —
 * the two fields you actually grade from, both cut off mid-word. Grading a
 * hand-typed pick means reading its exact wording, so a truncated selection is
 * the one thing this page must never do.
 *
 * So both columns now wrap instead of clipping, and the "+" opens everything
 * that was never in the table at all: the bet type and line, the player, the
 * handicapper's own analysis, and the feed ids a score is looked up by.
 */
export function AdminPickRow({
  pick,
  settledBy,
  source,
}: {
  pick: AdminPickRowData;
  settledBy: ReactNode;
  source: ReactNode;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <tr className="border-b border-border last:border-b-0">
        <td className="px-2 py-2.5 align-top">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={open ? "Hide pick details" : "Show pick details"}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border text-muted transition-colors hover:border-muted hover:text-foreground"
          >
            {open ? <Minus className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          </button>
        </td>
        <td className="px-4 py-2.5 align-top font-medium">@{pick.handle}</td>
        {/* Wrapping, not clipping. The column still has a width so the table
            keeps its shape; a long fixture takes two lines instead of losing
            its second half. */}
        <td className="min-w-52 px-4 py-2.5 align-top font-display">{pick.matchup}</td>
        <td className="min-w-52 px-4 py-2.5 align-top font-display text-muted">{pick.selection}</td>
        <td className="whitespace-nowrap px-4 py-2.5 align-top text-xs">{source}</td>
        <td className="px-4 py-2.5 align-top tabular-nums">{formatOdds(pick.odds)}</td>
        <td className="px-4 py-2.5 align-top tabular-nums">{pick.units}u</td>
        <td className="whitespace-nowrap px-4 py-2.5 align-top text-muted">
          <LocalTime iso={pick.createdAt} />
        </td>
        <td className="whitespace-nowrap px-4 py-2.5 align-top text-muted">
          <LocalTime iso={pick.eventStartsAt} />
        </td>
        <td className="px-4 py-2.5 align-top">
          <AdminSelect
            endpoint={`/api/admin/picks/${pick.id}`}
            field="result"
            value={pick.result}
            options={RESULT_OPTIONS}
          />
        </td>
        <td className="whitespace-nowrap px-4 py-2.5 align-top text-xs">{settledBy}</td>
        <td className="whitespace-nowrap px-4 py-2.5 align-top text-right">
          <div className="flex justify-end gap-1.5">
            <PickCorrection
              id={pick.id}
              matchup={pick.matchup}
              selection={pick.selection}
              playerName={pick.playerName}
              linePoint={pick.linePoint}
              odds={pick.odds}
              units={pick.units}
              result={pick.result as never}
              eventStartsAt={pick.eventStartsAt}
            />
            <AdminButton
              endpoint={`/api/admin/picks/${pick.id}`}
              method="DELETE"
              label="Delete"
              tone="danger"
              confirmText="Delete this pick from the record? This cannot be undone."
            />
          </div>
        </td>
      </tr>

      {open && (
        <tr className="border-b border-border bg-surface-2/40">
          <td />
          <td colSpan={11} className="px-4 pb-4 pt-1">
            <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
              <Field label="Matchup" value={pick.matchup} />
              <Field label="Selection" value={pick.selection} />
              <Field
                label="Bet type"
                value={`${BET_TYPE_LABELS[pick.betType] ?? pick.betType}${
                  pick.linePoint !== null ? ` · line ${pick.linePoint}` : ""
                }`}
              />
              <Field
                label="Sport"
                value={`${SPORT_LABELS[pick.sport] ?? pick.sport}${
                  pick.league && pick.league.toLowerCase() !== (SPORT_LABELS[pick.sport] ?? "").toLowerCase()
                    ? ` · ${pick.league}`
                    : ""
                }`}
              />
              {pick.playerName && (
                <Field
                  label="Player"
                  value={pick.playerTeam ? `${pick.playerName} (${pick.playerTeam})` : pick.playerName}
                />
              )}
              <Field label="Access" value={pick.isPremium ? "Premium" : "Free"} />
              {/* The ids auto-settle grades by. A pick without them can only be
                  graded by hand, which is why this page flags it as such. */}
              <Field label="Event id" value={pick.oddsApiEventId ?? "— typed by hand"} mono />
              <Field label="Sport key" value={pick.oddsApiSportKey ?? "—"} mono />
              {pick.marketKey && <Field label="Market" value={pick.marketKey} mono />}
              {pick.analysis && (
                <div className="sm:col-span-2">
                  <dt className="text-xs uppercase tracking-wide text-muted">Analysis</dt>
                  <dd className="mt-0.5 whitespace-pre-line text-sm">{pick.analysis}</dd>
                </div>
              )}
            </dl>
          </td>
        </tr>
      )}
    </>
  );
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className={`mt-0.5 break-words text-sm ${mono ? "font-mono text-xs" : ""}`}>{value}</dd>
    </div>
  );
}
