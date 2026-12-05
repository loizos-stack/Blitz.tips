"use client";

import { useCallback, useRef, useState } from "react";
import { normalizeTeam } from "@/lib/board-match";

/**
 * The "did you mean…?" check behind every hand-typed team field.
 *
 * Both posting forms take a matchup as free text, and both can therefore ship
 * a club that does not exist — no crest, no player photo, and the misspelling
 * repeated in every notification the pick goes out in. One hook rather than
 * the same fetch-and-remember logic in two files: they would drift, and the
 * half that drifted would be the half nobody was looking at.
 *
 * The caller decides what a "field" is. The pick form has two (away, home);
 * the parlay form has two per leg and passes the leg index in the key.
 */

export interface TeamSuggestionPrompt<Field extends string> {
  field: Field;
  typed: string;
  suggestion: { name: string; logoUrl: string | null };
}

export function useTeamSpellcheck<Field extends string>() {
  const [prompt, setPrompt] = useState<TeamSuggestionPrompt<Field> | null>(null);

  // Spellings already answered, so blurring the same field twice does not ask
  // twice. "No, keep mine" has to stick, or the prompt turns into something to
  // click past rather than read.
  const answered = useRef<Set<string>>(new Set());
  const inFlight = useRef<AbortController | null>(null);
  // The open prompt, readable without putting `resolve` in a closure over it —
  // applying the correction inside a state updater would run it twice under
  // StrictMode, which is exactly the kind of thing that works until it doesn't.
  const open = useRef<TeamSuggestionPrompt<Field> | null>(null);

  const show = useCallback((next: TeamSuggestionPrompt<Field> | null) => {
    open.current = next;
    setPrompt(next);
  }, []);

  const check = useCallback(async (sport: string, field: Field, value: string) => {
    const typed = value.trim();
    const key = `${sport}:${normalizeTeam(typed)}`;
    if (!sport || !typed || answered.current.has(key)) return;

    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    try {
      const res = await fetch(
        `/api/teams/suggest?sport=${encodeURIComponent(sport)}&name=${encodeURIComponent(typed)}`,
        { signal: controller.signal }
      );
      if (!res.ok) return;
      const body = (await res.json()) as {
        known?: boolean;
        suggestion?: { name: string; logoUrl: string | null } | null;
      };
      if (body.known || !body.suggestion) return;
      show({ field, typed, suggestion: body.suggestion });
    } catch {
      // Aborted, offline, or the endpoint is unhappy. A spell-check that
      // cannot run must never stop a pick being posted, so it says nothing.
    }
  }, [show]);

  /**
   * Answer the open prompt. `apply` is called only when the handicapper
   * accepts — the hook does not know which field it is writing to.
   */
  const resolve = useCallback(
    (sport: string, accept: boolean, apply: (field: Field, name: string) => void) => {
      const current = open.current;
      if (!current) return;
      answered.current.add(`${sport}:${normalizeTeam(current.typed)}`);
      if (accept) apply(current.field, current.suggestion.name);
      show(null);
    },
    [show]
  );

  return { prompt, check, resolve };
}
