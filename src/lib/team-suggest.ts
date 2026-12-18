import { normalizeTeam } from "@/lib/board-match";

/**
 * "Can't find X — did you mean Y?" for a hand-typed team name.
 *
 * The manual pick form takes free text, so a slip goes in silently: the crest
 * never resolves, the player photo never resolves, and the pick ships naming a
 * club that does not exist. This scores what was typed against the names the
 * site actually knows and offers the one plausible correction, if there is
 * exactly one.
 *
 * Nothing here corrects anything on its own. It returns a candidate; the
 * handicapper is asked. That is not timidity — name matching across leagues is
 * genuinely ambiguous ("Inter" is two clubs on two continents), and a silent
 * substitution would move a pick onto a team nobody chose, which is worse than
 * the typo it fixed.
 */

/** A name the site knows, as stored in the Team table. */
export interface KnownTeam {
  name: string;
  normalizedName: string;
  logoUrl?: string | null;
}

export interface TeamSuggestion {
  /** The correctly-spelled name, exactly as it should be inserted. */
  name: string;
  logoUrl: string | null;
  /** Edit distance between the normalized forms, for logging a bad call. */
  distance: number;
}

/**
 * Edit distance, bounded, counting an adjacent transposition as one edit.
 *
 * Plain Levenshtein charges two for a swap, which is wrong for this job:
 * swapping neighbouring letters is the commonest typing slip there is, and it
 * is how "Fenerbahce" becomes "Fenerbache". Under Levenshtein that scores the
 * same as two unrelated substitutions and falls outside any budget tight
 * enough to be safe. (Optimal string alignment, not full Damerau — it does not
 * allow a transposed pair to be edited again, which no real typo needs.)
 *
 * `max` is not an optimization alone, it is the cutoff. Anything further apart
 * is reported as `max + 1` and never compared in detail, which stops a
 * 20-character difference being ranked against a 2.
 */
export function editDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;

  // Three rows: a transposition looks back two.
  let prevPrev = new Array<number>(b.length + 1);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr = new Array<number>(b.length + 1);

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0]!;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, prevPrev[j - 2]! + 1);
      }
      curr[j] = best;
      if (best < rowMin) rowMin = best;
    }
    // Every remaining row can only grow, so once a whole row is past the
    // cutoff the final answer is too.
    if (rowMin > max) return max + 1;
    [prevPrev, prev, curr] = [prev, curr, prevPrev];
  }

  return prev[b.length]!;
}

/**
 * How much misspelling to forgive, by length of what was typed.
 *
 * Short names get almost none: "Jets" and "Nets" are one edit apart and are
 * different teams in different leagues. Long names get more, because a long
 * name is where a slip actually hides — "Baskonia Vitoria-Gasteiz" has room
 * for two typos and still cannot be confused with anything else.
 */
export function distanceBudget(typed: string): number {
  if (typed.length <= 6) return 0;
  if (typed.length <= 12) return 1;
  if (typed.length <= 20) return 2;
  return 3;
}

/**
 * Whether the typed name is one the site already knows.
 *
 * Exact on the normalized form only. A near-match is explicitly not "known" —
 * that is the whole point: it is what gets questioned.
 */
export function isKnownTeam(typed: string, teams: readonly KnownTeam[]): boolean {
  const normalized = normalizeTeam(typed);
  if (!normalized) return false;
  return teams.some((t) => t.normalizedName === normalized);
}

/** Whether `full` begins with `typed` on a word boundary: "Baskonia Vitoria". */
function isWordPrefix(typed: string, full: string): boolean {
  return full.length > typed.length && full.startsWith(`${typed} `);
}

/**
 * The one correction worth offering, or null.
 *
 * Two passes, in order of confidence:
 *
 *  1. A misspelling — within the length-scaled edit budget. "Maccai Tel Aviv".
 *  2. An incomplete name — a whole-word prefix of exactly one known team.
 *     "Baskonia Vitoria" for "Baskonia Vitoria-Gasteiz". Worth offering
 *     because the short form is not wrong, it just resolves no crest, and the
 *     handicapper has no way to know that from the form.
 *
 * Returns null when the name is already known, when nothing is close enough,
 * and — importantly — when two teams are equally good candidates. A tie means
 * the evidence does not pick a winner, and showing an arbitrary one of two
 * real clubs is how a prompt teaches people to click "No" without reading.
 */
export function suggestTeam(typed: string, teams: readonly KnownTeam[]): TeamSuggestion | null {
  const normalized = normalizeTeam(typed);
  if (!normalized) return null;

  const budget = distanceBudget(normalized);

  let best: { team: KnownTeam; distance: number } | null = null;
  let runnerUp = Infinity;
  const prefixes: KnownTeam[] = [];

  for (const team of teams) {
    if (team.normalizedName === normalized) return null; // already correct

    if (isWordPrefix(normalized, team.normalizedName)) prefixes.push(team);

    if (budget === 0) continue;
    const distance = editDistance(normalized, team.normalizedName, budget);
    if (distance > budget) continue;

    if (!best || distance < best.distance) {
      if (best) runnerUp = best.distance;
      best = { team, distance };
    } else if (distance < runnerUp) {
      runnerUp = distance;
    }
  }

  // A tie on distance is a coin toss, not a correction.
  if (best && runnerUp !== best.distance) {
    return { name: best.team.name, logoUrl: best.team.logoUrl ?? null, distance: best.distance };
  }

  // Only when it is unambiguous: "Real" prefixes both Madrid and Sociedad, and
  // neither is the answer.
  if (prefixes.length === 1) {
    const team = prefixes[0]!;
    return {
      name: team.name,
      logoUrl: team.logoUrl ?? null,
      distance: team.normalizedName.length - normalized.length,
    };
  }

  return null;
}
