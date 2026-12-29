import "server-only";
import { unstable_cache } from "next/cache";
import { getSetting, setSetting } from "@/lib/settings";
import {
  DEFAULT_MAX_PER_LIST,
  MAX_AD_HTML,
  clampHeight,
  type AdConfig,
  type AdCreative,
} from "@/lib/ads";

/**
 * House ad slots — the server half: reading and writing the creatives.
 *
 * The types, the spacing rule and the interleave helper live in `@/lib/ads`,
 * which is importable from the browser; this module is the store and must not
 * be. See that file for what the feature is and how the cadence works.
 *
 * The creatives live in one SiteSetting row as JSON rather than a table of
 * their own. There are a handful of them, they are edited by hand a few times a
 * month, and nothing joins against them — a migration would buy nothing. The
 * trade-off is that the whole list is rewritten on every save, which is why the
 * editor sends the entire array back.
 */

export const AD_SETTING_KEY = "ad_slots";
export const AD_CACHE_TAG = "ad-slots";

const EMPTY: AdConfig = { creatives: [], maxPerList: DEFAULT_MAX_PER_LIST };

function parse(raw: string | null): AdConfig {
  if (!raw) return EMPTY;
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object") return EMPTY;
    const obj = data as { creatives?: unknown; maxPerList?: unknown };
    const creatives = Array.isArray(obj.creatives)
      ? obj.creatives.flatMap((c): AdCreative[] => {
          if (!c || typeof c !== "object") return [];
          const row = c as Partial<AdCreative>;
          if (typeof row.id !== "string" || typeof row.html !== "string") return [];
          return [
            {
              id: row.id,
              label: typeof row.label === "string" ? row.label : "",
              html: row.html.slice(0, MAX_AD_HTML),
              height: clampHeight(row.height),
              enabled: row.enabled !== false,
            },
          ];
        })
      : [];
    return {
      creatives,
      maxPerList:
        typeof obj.maxPerList === "number" && Number.isFinite(obj.maxPerList)
          ? Math.max(0, Math.min(50, Math.trunc(obj.maxPerList)))
          : DEFAULT_MAX_PER_LIST,
    };
  } catch {
    // A hand-edited row that no longer parses must not take the homepage down
    // with it. No ads is always a safe answer.
    return EMPTY;
  }
}

/**
 * Every creative, enabled or not — for the admin editor.
 *
 * Uncached: the editor must show what was just saved, and it is one indexed
 * read behind an admin guard.
 */
export async function loadAdConfig(): Promise<AdConfig> {
  return parse(await getSetting(AD_SETTING_KEY));
}

/**
 * The enabled creatives, cached, for public pages.
 *
 * Tagged so a save can drop it immediately; the short revalidate is the
 * backstop for a save whose revalidation never ran.
 */
export const getActiveAds = unstable_cache(
  async (): Promise<AdConfig> => {
    const config = parse(await getSetting(AD_SETTING_KEY));
    return { ...config, creatives: config.creatives.filter((c) => c.enabled && c.html.trim()) };
  },
  ["ad-slots-v1"],
  { revalidate: 60, tags: [AD_CACHE_TAG] }
);

export async function saveAdConfig(config: AdConfig): Promise<void> {
  await setSetting(AD_SETTING_KEY, JSON.stringify(config));
}
