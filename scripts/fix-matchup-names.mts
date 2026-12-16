/**
 * Repairs misspelled team names in `Pick.matchup`.
 *
 *   npx tsx scripts/fix-matchup-names.mts                  # report only
 *   npx tsx scripts/fix-matchup-names.mts --apply          # write the fixes
 *   npx tsx scripts/fix-matchup-names.mts --include-prefixes
 *
 * Needs DATABASE_URL pointing at the database you mean to change. Safe to
 * re-run: a name it has already corrected is a known name on the next pass.
 *
 * Why this exists
 * ---------------
 * A matchup typed by hand is the only way a club name reaches this site
 * misspelled, and the damage is silent — no crest, no player photo, and the
 * pick ships to email and Telegram naming a club that does not exist. The
 * manual form already asks /api/teams/suggest and shows "did you mean…?", but
 * that prompt is advisory: it can be clicked past, and it did not exist when
 * the oldest picks were posted. This is the sweep for what got through.
 *
 * It reuses `suggestTeam` rather than carrying its own spelling rules. That is
 * deliberate — the form and this script must agree on what counts as a
 * misspelling, or the sweep "fixes" names the form would have accepted and the
 * two drift apart silently. It also means every replacement is a name that
 * already resolved a crest, because that is the only way into the Team table.
 *
 * What it will not touch
 * ----------------------
 *  - Board-sourced picks (`oddsApiEventId` set). Those names came from the
 *    odds feed, so a disagreement with our table is our table's problem.
 *  - Names that differ only by case or accents. `normalizeTeam` folds both, so
 *    "Olimpia milano" already resolves exactly like "Olimpia Milano" — the
 *    crest and the photo are fine and only the display differs. Rewriting them
 *    would be a cosmetic mass-edit of other people's records for no functional
 *    gain, so it is left alone.
 *  - Anything where two clubs are equally close, which `suggestTeam` reports
 *    as no suggestion at all.
 *  - Prefix expansions such as "Baskonia" to "Baskonia Vitoria-Gasteiz" unless
 *    --include-prefixes is passed. The short form is not wrong, it just
 *    resolves nothing, and lengthening it is a judgement call about what
 *    someone meant rather than a spelling correction.
 */
import { PrismaClient } from "@prisma/client";
import { parseMatchupSides } from "../src/lib/utils";
import { normalizeTeam } from "../src/lib/board-match";
import { distanceBudget, isKnownTeam, suggestTeam, type KnownTeam } from "../src/lib/team-suggest";
import type { PickSport } from "@prisma/client";

const apply = process.argv.includes("--apply");
const includePrefixes = process.argv.includes("--include-prefixes");

const prisma = new PrismaClient();

/**
 * Split a matchup keeping the separator exactly as written.
 *
 * `parseMatchupSides` gives the two sides but not the text between them, and
 * rebuilding with `formatMatchup` would impose this sport's house separator on
 * a record that may legitimately use the other one — turning a repair of one
 * letter into a rewrite of the whole string. Precedence matches
 * parseMatchupSides: "vs" first, then "@"/"at".
 */
function splitKeepingSeparator(matchup: string): { left: string; sep: string; right: string } | null {
  const vs = matchup.match(/^(.*?)(\s+vs\.?\s+)(.*)$/i);
  if (vs) return { left: vs[1]!.trim(), sep: vs[2]!, right: vs[3]!.trim() };
  const at = matchup.match(/^(.*?)(\s+(?:@|at)\s+)(.*)$/i);
  if (at) return { left: at[1]!.trim(), sep: at[2]!, right: at[3]!.trim() };
  return null;
}

/**
 * Names a matcher should not resolve on its own, decided by hand.
 *
 * Each of these is a real name in the data that `suggestTeam` correctly
 * refuses: an abbreviation is not a misspelling, and no edit budget tight
 * enough to be safe will ever carry "Fener" to "Fenerbahçe" — under one loose
 * enough to try, half the league becomes a candidate for the other half. The
 * answer comes from knowing the competition, so it is written down here rather
 * than inferred, and it is in the diff where it can be argued with.
 *
 * Keyed by sport and by the normalized form, so case and punctuation variants
 * land on the same entry. The sport matters more than it looks: "Milano" is
 * unambiguous in a EuroLeague basketball fixture and anything but in a soccer
 * one, where it could be either Milan club.
 */
const HAND_REVIEWED: Partial<Record<PickSport, Record<string, string>>> = {
  NBA: {
    // EuroLeague fixtures are filed under NBA — the odds feed has no key for
    // them, so every one of these was typed by hand.
    fener: "Fenerbahçe",
    "fenerbache istambul": "Fenerbahçe",
    milano: "Olimpia Milano",
    // "vs. " typed into the away-team field, so it became part of the name.
    "vs paris basketball": "Paris Basketball",
  },
};

type Verdict =
  | { kind: "known" }
  | { kind: "fix"; to: string; distance: number }
  | { kind: "prefix"; to: string; distance: number }
  | { kind: "stuck" };

function judge(side: string, teams: readonly KnownTeam[], sport: PickSport): Verdict {
  if (!side.trim()) return { kind: "stuck" };

  // Before the matcher, not after: these are names it is right to refuse, so
  // asking it first would only ever return nothing.
  const reviewed = HAND_REVIEWED[sport]?.[normalizeTeam(side)];
  if (reviewed && reviewed !== side) return { kind: "fix", to: reviewed, distance: 0 };

  if (isKnownTeam(side, teams)) return { kind: "known" };

  const suggestion = suggestTeam(side, teams);
  if (!suggestion) return { kind: "stuck" };

  // suggestTeam returns both misspellings and whole-word prefix expansions.
  // The budget is what separates them: a prefix match reports the number of
  // characters it would add, which is routinely far outside it.
  const budget = distanceBudget(normalizeTeam(side));
  return suggestion.distance <= budget
    ? { kind: "fix", to: suggestion.name, distance: suggestion.distance }
    : { kind: "prefix", to: suggestion.name, distance: suggestion.distance };
}

const teamRows = await prisma.team.findMany({
  where: { source: { not: "unresolved" } },
  select: { sport: true, name: true, normalizedName: true, logoUrl: true },
});

const bySport = new Map<PickSport, KnownTeam[]>();
for (const row of teamRows) {
  const list = bySport.get(row.sport) ?? [];
  list.push({ name: row.name, normalizedName: row.normalizedName, logoUrl: row.logoUrl });
  bySport.set(row.sport, list);
}

if (teamRows.length === 0) {
  console.error("Team table is empty — run the team sync first, or every name looks wrong.");
  await prisma.$disconnect();
  process.exit(1);
}

const picks = await prisma.pick.findMany({
  where: { oddsApiEventId: null },
  select: { id: true, sport: true, league: true, matchup: true },
  orderBy: { createdAt: "asc" },
});

let changed = 0;
const stuck: string[] = [];
const prefixes: string[] = [];
let unparsed = 0;

for (const pick of picks) {
  const teams = bySport.get(pick.sport);
  // No table for this sport means no opinion about its names, not that they
  // are all wrong.
  if (!teams || teams.length === 0) continue;

  const parts = splitKeepingSeparator(pick.matchup);
  if (!parts || !parseMatchupSides(pick.matchup)) {
    // Parlay placeholders ("3-leg parlay") land here and are not matchups.
    if (!/parlay/i.test(pick.matchup)) unparsed++;
    continue;
  }

  const sides = [parts.left, parts.right] as const;
  const verdicts = sides.map((s) => judge(s, teams, pick.sport));
  const next = sides.map((side, i) => {
    const v = verdicts[i]!;
    if (v.kind === "fix") return v.to;
    if (v.kind === "prefix" && includePrefixes) return v.to;
    return side;
  });

  for (let i = 0; i < 2; i++) {
    const v = verdicts[i]!;
    const label = `${sides[i]}  [${pick.sport}${pick.league ? ` · ${pick.league}` : ""}]`;
    if (v.kind === "stuck") stuck.push(label);
    if (v.kind === "prefix" && !includePrefixes) prefixes.push(`${label} -> ${v.to}`);
  }

  const rebuilt = `${next[0]}${parts.sep}${next[1]}`;
  if (rebuilt === pick.matchup) continue;

  changed++;
  console.log(`${pick.id}  ${pick.matchup}\n${" ".repeat(pick.id.length)}  -> ${rebuilt}`);
  if (apply) {
    await prisma.pick.update({ where: { id: pick.id }, data: { matchup: rebuilt } });
  }
}

console.log(`\n${picks.length} hand-typed picks checked against ${teamRows.length} known names.`);
console.log(`${changed} ${apply ? "corrected" : "would be corrected (re-run with --apply)"}.`);
if (unparsed) console.log(`${unparsed} had no recognizable separator and were skipped.`);

const summarize = (title: string, items: string[]) => {
  if (items.length === 0) return;
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i, (counts.get(i) ?? 0) + 1);
  console.log(`\n${title}`);
  for (const [name, n] of [...counts].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(n).padStart(3)}x  ${name}`);
  }
};

summarize("Not in the Team table and too far from anything to guess — fix these by hand:", stuck);
summarize("Incomplete names (pass --include-prefixes to lengthen them):", prefixes);

await prisma.$disconnect();
