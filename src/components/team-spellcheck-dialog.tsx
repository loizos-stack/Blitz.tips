"use client";

import { TeamLogo } from "@/components/team-logo";
import type { PickSport } from "@prisma/client";

/**
 * "Can't find X — did you mean Y?", asked the moment a team field is finished.
 *
 * A misspelled team is the quietest mistake on this site: the pick saves, the
 * crest never resolves, the player photo never resolves, and it goes out to
 * email and Telegram naming a club that does not exist. Nothing downstream can
 * recover it, because by then there is nothing to say it was wrong.
 *
 * It asks rather than corrects. Name matching is genuinely ambiguous across
 * leagues, and silently moving a pick onto a team nobody chose would be a
 * worse bug than the typo. The crest is shown beside the suggestion so the
 * answer is confirmed against a badge rather than against a string.
 */
export function TeamSpellcheckDialog({
  sport,
  typed,
  suggestion,
  onAccept,
  onDismiss,
}: {
  sport: PickSport;
  typed: string;
  suggestion: { name: string; logoUrl: string | null };
  onAccept: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"
      onClick={onDismiss}
      role="dialog"
      aria-modal="true"
      aria-labelledby="team-spellcheck-title"
    >
      <div className="card w-full max-w-sm p-6" onClick={(e) => e.stopPropagation()}>
        <h2 id="team-spellcheck-title" className="text-base font-bold">
          Can&rsquo;t find &ldquo;{typed}&rdquo; in the teams database
        </h2>

        <p className="mt-2 text-sm text-muted">Did you mean:</p>

        <div className="mt-2 flex items-center gap-2 rounded-lg border border-border bg-surface-raised px-3 py-2.5">
          <TeamLogo sport={sport} logoUrl={suggestion.logoUrl} className="h-6 w-6 shrink-0 rounded-full" />
          <span className="min-w-0 truncate font-display text-sm font-semibold">{suggestion.name}</span>
        </div>

        <p className="mt-3 text-xs text-muted">
          A team we don&rsquo;t recognise gets no crest and no player photo, on the card and in
          everything the pick goes out in.
        </p>

        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onAccept}
            className="flex-1 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:opacity-90"
          >
            Yes, use it
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="flex-1 rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:bg-surface-raised"
          >
            No, keep mine
          </button>
        </div>
      </div>
    </div>
  );
}
