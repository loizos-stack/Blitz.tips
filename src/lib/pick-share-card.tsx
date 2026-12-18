import "server-only";
import { prisma } from "@/lib/prisma";
import { SPORT_LABELS, BET_TYPE_LABELS } from "@/lib/utils";
import { isPickLocked } from "@/lib/pick-visibility";
import { getTeamLogoUrl } from "@/lib/team-logos";
import { toDataUris } from "@/lib/og-image";
import { pickCard } from "@/lib/share-cards";
import type { ReactElement } from "react";
import type { PickSport } from "@prisma/client";

/**
 * The share card for one pick, built once and rendered from two places.
 *
 * Two routes serve this same image, for two different audiences:
 *
 *  - `/p/<id>/opengraph-image` is what social crawlers read. It has to live
 *    outside `/api/`, because robots.txt disallows that whole prefix and
 *    Twitterbot obeys it — which is why every tip posted to X showed a blank
 *    grey card. The crawler read the metadata, declined to fetch an image it
 *    had been told to stay away from, and the image route was never called at
 *    all.
 *  - `/api/share/pick/<id>` is what the dashboard Share tab and the profile
 *    share buttons fetch. Those are signed-in humans, not crawlers, so the
 *    robots rule is no obstacle, and the URL is already out in old links and
 *    emails.
 *
 * Keeping the two one function means the card a handicapper previews is the
 * card the world sees.
 */

/**
 * Kickoff, written out for the card.
 *
 * Fixed to UTC on purpose. The card is a PNG baked on a server and then looked
 * at by people in other time zones, possibly weeks later — there is no "the
 * viewer's clock" to use, so the only honest thing is to name the zone shown.
 */
function formatKickoff(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`
  );
}

/**
 * A crest for each side of the matchup, in the order the text names them.
 *
 * No home/away reordering here, unlike the on-site card: that one places the
 * crests around a fixture it lays out itself, while this prints the matchup
 * string verbatim. Following the text is what keeps crest and name together
 * for both "Away @ Home" and "Home vs Away" sports.
 */
function crestUrls(sport: PickSport, matchup: string): [string | null, string | null] {
  const [first, second] = matchup.split(/\s+(?:@|vs\.?|at)\s+/i);
  return [
    getTeamLogoUrl(sport, (first ?? "").trim()),
    getTeamLogoUrl(sport, (second ?? "").trim()),
  ];
}

/**
 * The card's element tree, or null when there is no pick to draw.
 *
 * Null covers a missing pick and a suspended handicapper alike: the card is
 * public, so a suspended account's work does not get a branded image.
 *
 * Always renders the anonymous view — a still-locked premium pick becomes a
 * teaser that reveals nothing. This image is seen by people who are not signed
 * in by definition, so there is no session to consult and nothing to leak.
 */
export async function pickShareCard(id: string): Promise<ReactElement | null> {
  const pick = await prisma.pick.findUnique({
    where: { id },
    include: { handicapper: { select: { displayName: true, handle: true, suspendedAt: true } } },
  });

  if (!pick || !pick.handicapper || pick.handicapper.suspendedAt) return null;

  const locked = isPickLocked(pick, false);

  // A locked card shows none of this, so there is no reason to fetch any of it.
  const [awayLogo, homeLogo] = locked ? [null, null] : crestUrls(pick.sport, pick.matchup);
  const [playerPhotoDataUri, awayLogoDataUri, homeLogoDataUri] = await toDataUris([
    locked ? null : pick.playerPhotoUrl,
    awayLogo,
    homeLogo,
  ]);

  return pickCard({
    displayName: pick.handicapper.displayName,
    handle: pick.handicapper.handle,
    sportLabel: SPORT_LABELS[pick.sport] ?? pick.sport,
    league: pick.league,
    kickoff: formatKickoff(pick.eventStartsAt),
    betTypeLabel: BET_TYPE_LABELS[pick.betType] ?? null,
    matchup: pick.matchup,
    selection: pick.selection,
    odds: pick.odds,
    units: pick.units,
    result: pick.result,
    playerName: pick.playerName,
    playerTeam: pick.playerTeam,
    playerPhotoDataUri,
    awayLogoDataUri,
    homeLogoDataUri,
    locked,
  });
}
