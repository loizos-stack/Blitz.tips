import Image from "next/image";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { oneWinGoHref } from "@/lib/onewin";
import { CtaMatchupLogos, matchupLabel, type CtaMatchup } from "@/components/cta-matchup";
import type { Sportsbook } from "@/lib/sportsbooks";
import type { PickSport } from "@prisma/client";

/**
 * Renders the sportsbook CTA.
 *
 * Callers pass the result of `sportsbookForVisitor()` rather than deciding for
 * themselves, which keeps the choice in one server-side place. There is only
 * one book now — 1win, for every visitor — but the prop stays so that putting a
 * gate or a second book back is a change to lib/sportsbooks and nothing else.
 *
 * `rel="sponsored"` is required by Google for affiliate links; `noopener` is
 * standard for target=_blank. The paid-partnership disclosure lives once in the
 * footer rather than on every link.
 */

/**
 * 1win's official wordmark. Two files: the full mark for light surfaces and a
 * white version for dark ones.
 *
 * Both are cut from docs/brand/1win-logo-source.png by
 * scripts/build-sportsbook-logos.mjs. They share one crop box, so the single
 * ratio below sizes both correctly — regenerate them together, never by hand.
 *
 * Height drives the size and width follows the ratio; setting height alone via
 * a class would distort it.
 */
// The trimmed artwork's own proportions, printed by the render script. It is
// wider than a plain wordmark because 1win's mark carries an outline and a drop
// shadow, so a given height buys noticeably more width.
const LOGO_RATIO = 2.3832;

function OneWinWordmark({ height, onDark }: { height: number; onDark?: boolean }) {
  return (
    <Image
      src={onDark ? "/1win-logo-white.png" : "/1win-logo.png"}
      alt="1win"
      width={Math.round(height * LOGO_RATIO)}
      height={height}
      className="inline-block w-auto"
      style={{ height }}
    />
  );
}

/**
 * The "BET" wordmark, drawn to sit beside 1win's: same monoline-with-round-caps
 * construction, white fill, dark outline and drop shadow.
 *
 * A plain <img> rather than next/image because the asset is SVG, and next/image
 * refuses SVG unless `images.dangerouslyAllowSVG` is turned on — which widens
 * what the optimizer will serve for every remote source, a poor trade for one
 * 1.2 KB file it could not usefully optimize anyway. Width follows the height
 * via `w-auto`, so there is no ratio constant to keep in sync.
 */
function BetWordmark({ height, onDark }: { height: number; onDark?: boolean }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static SVG wordmark
    <img
      src={onDark ? "/bet-logo-white.svg" : "/bet-logo.svg"}
      alt="Bet"
      className="inline-block w-auto"
      style={{ height }}
    />
  );
}

interface Props {
  /** From sportsbookForVisitor(). Null renders nothing at all. */
  book: Sportsbook | null;
  sport?: PickSport | string | null;
  /**
   * Odds-API league key (e.g. "soccer_epl"). Deep-links where the competition
   * is mapped, and falls back to the sport section where it is not.
   */
  league?: string | null;
  /** Carried for click analytics only — 1win has no per-match URL we can build. */
  event?: string | null;
  /**
   * When given, the button names the game by its crests: "Bet on [crest] vs
   * [crest] at 1win".
   */
  matchup?: CtaMatchup | null;
  variant?: "inline" | "button";
  onDark?: boolean;
  className?: string;
}

export function SportsbookCta({ book, sport, league, event, matchup, variant = "inline", onDark = false, className }: Props) {
  if (book === null) return null;

  const href = oneWinGoHref({ sport, league, event });
  const label = matchup ? `Bet on ${matchupLabel(matchup)} at 1win` : undefined;

  if (variant === "button") {
    return (
      <a
        href={href}
        target="_blank"
        rel="sponsored noopener noreferrer"
        aria-label={label}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:border-accent hover:text-accent",
          className
        )}
      >
        <BetWordmark height={19} onDark={onDark} />
        {matchup && <CtaMatchupLogos matchup={matchup} />}
        on <OneWinWordmark height={24} onDark={onDark} />{" "}
        <ArrowUpRight className="h-3.5 w-3.5" />
      </a>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="sponsored noopener noreferrer"
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-accent",
        className
      )}
    >
      <BetWordmark height={16} onDark={onDark} /> on{" "}
      <OneWinWordmark height={20} onDark={onDark} /> <ArrowUpRight className="h-3.5 w-3.5" />
    </a>
  );
}
