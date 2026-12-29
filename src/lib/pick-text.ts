/**
 * How a pick reads as one line of text.
 *
 * A player prop stores the player and the line in two columns: `playerName` is
 * "Caleb Williams" and `selection` is "Over 22.5 Rushing Yards". The cards
 * render them together through PlayerTag, but every text channel — the new-pick
 * notification, the settled notification, the public Telegram post, the daily
 * digest, the share text — was composing `${matchup} — ${selection}`, which
 * drops the player entirely.
 *
 * What that produced was not merely incomplete, it was wrong: "Barcelona @
 * Real Madrid — Under 4.5 rebounds" reads as a claim about the fixture rather
 * than about a person in it, and a subscriber cannot act on it.
 *
 * One function rather than the same conditional in six files. PlayerTag's own
 * comment records what happens otherwise — the headshot went into one card and
 * not the other, and the feature appeared to do nothing in the place its author
 * looked.
 */

export interface PickTextFields {
  /** Null on anything that is not a player prop, which is most picks. */
  playerName?: string | null;
  selection: string;
}

/**
 * "Caleb Williams Over 22.5 Rushing Yards", or just the line when the pick is
 * not on a player.
 *
 * Does not prefix when the selection already opens with the name: a
 * handicapper typing "Caleb Williams Over 22.5" into a free-text selection is
 * a thing that happens, and "Caleb Williams Caleb Williams Over 22.5" would be
 * a worse bug than the one this fixes.
 */
export function selectionText(pick: PickTextFields): string {
  const name = pick.playerName?.trim();
  if (!name) return pick.selection;

  const selection = pick.selection.trim();
  if (selection.toLowerCase().startsWith(name.toLowerCase())) return selection;

  return `${name} ${selection}`;
}
