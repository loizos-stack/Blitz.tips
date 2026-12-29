/**
 * House ad slots — the shared, pure half: types, the spacing rule, and the
 * helper that drops ads between cards.
 *
 * Deliberately free of `server-only` and of any database import, because the
 * settled track record paginates in the browser and has to interleave its own
 * visible page. The reading and writing of the creatives lives in
 * `@/lib/ad-slots`, which is server-only.
 *
 * This is NOT /admin/ads, which buys Meta campaigns to advertise this site
 * elsewhere. This is the other direction: other people's ads shown here.
 */

/** Longest a single pasted creative may be, so one paste cannot bloat every page. */
export const MAX_AD_HTML = 20_000;
/** Ceiling on the iframe height an admin can ask for. */
export const MAX_AD_HEIGHT = 1200;

export interface AdCreative {
  id: string;
  /** Admin-facing name only — never shown to visitors except as the iframe title. */
  label: string;
  /** The pasted ad code, exactly as the network gave it. */
  html: string;
  /** Rendered iframe height in pixels. Ad creatives are fixed-size, so this is explicit. */
  height: number;
  enabled: boolean;
}

export interface AdConfig {
  creatives: AdCreative[];
  /**
   * Most ads to place in any one list, or 0 for no limit.
   *
   * The cadence below averages one ad per two cards, so an unlimited list is
   * arithmetic with teeth: a handicapper sitting on 70 pending picks would get
   * about 35 banners on one page. The cap is what keeps a long board readable,
   * and it is why the default is not 0.
   */
  maxPerList: number;
}

export const DEFAULT_MAX_PER_LIST = 6;

/**
 * Cards between one ad and the next, cycled.
 *
 * One ad after the first card, the next three cards later, the next two after
 * that, then back to the start. Beginning at 1 is deliberate — the slot right
 * below the first card is the one anybody actually sees.
 */
export const AD_CADENCE = [1, 3, 2] as const;

export function clampHeight(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 250;
  return Math.max(50, Math.min(MAX_AD_HEIGHT, Math.trunc(n)));
}

/**
 * Drop ads between cards on the cadence above.
 *
 * Generic over the node type so the caller renders its own ad element and this
 * stays free of JSX — the same helper serves a handicapper grid and a pick
 * grid, which wrap their ads differently.
 *
 * `renderAd` is handed the creative and a stable key. Creatives cycle
 * independently of the cadence, so one creative repeats down the page and three
 * rotate.
 */
export function interleaveAds<T>(
  items: T[],
  ads: AdCreative[],
  renderAd: (ad: AdCreative, key: string) => T,
  maxPerList = 0
): T[] {
  if (ads.length === 0 || items.length === 0) return items;

  const out: T[] = [];
  let sinceLastAd = 0;
  let cadenceStep = 0;
  let placed = 0;

  for (const [index, item] of items.entries()) {
    out.push(item);
    sinceLastAd += 1;

    if (maxPerList > 0 && placed >= maxPerList) continue;
    // The last card needs no ad under it: the section ends there, so the slot
    // would be a footer banner rather than something between two cards.
    if (index === items.length - 1) continue;

    if (sinceLastAd >= AD_CADENCE[cadenceStep % AD_CADENCE.length]) {
      out.push(renderAd(ads[placed % ads.length], `ad-${index}`));
      placed += 1;
      cadenceStep += 1;
      sinceLastAd = 0;
    }
  }

  return out;
}
