import "server-only";

/**
 * Which sportsbook this visitor is shown.
 *
 * One resolver rather than each book gating itself. It used to pick between
 * 1win and Stake.com by country; Stake has been removed and every visitor now
 * gets 1win, everywhere, with no geo gate.
 *
 * The function is kept, rather than deleted and its result inlined at the ten
 * or so call sites, because it is the single place that decides. Re-introducing
 * a gate — a market 1win pulls out of, a second book, a licensing change — is a
 * change to this file alone.
 */
export type Sportsbook = "onewin";

// Still async, and still awaited at every call site, although it no longer
// reads anything: a gate would read request headers again, and changing the
// signature would touch every caller for no gain.
export async function sportsbookForVisitor(): Promise<Sportsbook> {
  return "onewin";
}
