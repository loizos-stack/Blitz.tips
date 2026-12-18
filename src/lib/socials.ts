import type { HandicapperProfile } from "@prisma/client";

export type SocialKey = "x" | "instagram" | "youtube" | "tiktok" | "discord" | "telegram" | "website";

export type SocialField =
  | "xUrl"
  | "instagramUrl"
  | "youtubeUrl"
  | "tiktokUrl"
  | "discordUrl"
  | "telegramUrl"
  | "websiteUrl";

export interface SocialPlatform {
  key: SocialKey;
  field: SocialField;
  label: string;
  placeholder: string;
}

export const SOCIAL_PLATFORMS: SocialPlatform[] = [
  { key: "x", field: "xUrl", label: "X (Twitter)", placeholder: "https://x.com/yourhandle" },
  { key: "instagram", field: "instagramUrl", label: "Instagram", placeholder: "https://instagram.com/yourhandle" },
  { key: "youtube", field: "youtubeUrl", label: "YouTube", placeholder: "https://youtube.com/@yourchannel" },
  { key: "tiktok", field: "tiktokUrl", label: "TikTok", placeholder: "https://tiktok.com/@yourhandle" },
  { key: "discord", field: "discordUrl", label: "Discord", placeholder: "https://discord.gg/yourinvite" },
  { key: "telegram", field: "telegramUrl", label: "Telegram", placeholder: "https://t.me/yourchannel" },
  { key: "website", field: "websiteUrl", label: "Website", placeholder: "https://yoursite.com" },
];

export interface SocialLink {
  key: SocialKey;
  label: string;
  url: string;
}

/** The non-empty social links on a profile, in display order. */
export function socialLinksFor(profile: Pick<HandicapperProfile, SocialField>): SocialLink[] {
  return SOCIAL_PLATFORMS.flatMap((p) => {
    const url = profile[p.field];
    return url ? [{ key: p.key, label: p.label, url }] : [];
  });
}

/**
 * Normalize a user-entered social URL: trims, adds https:// if missing, and
 * validates it's an http(s) URL. Returns null for blank input, throws on junk.
 */
export function normalizeSocialUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withProto);
  } catch {
    throw new Error(`"${input}" isn't a valid link`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`"${input}" isn't a valid link`);
  }
  if (!url.hostname.includes(".")) {
    throw new Error(`"${input}" isn't a valid link`);
  }
  return url.toString();
}

/**
 * Reserved first path segments on x.com that are not someone's profile.
 *
 * A profile URL and a link to a tweet, a search or the login page all have the
 * same shape, so without this "https://x.com/i/status/123" would be read as
 * the handle "i".
 */
const X_RESERVED = new Set([
  "i", "home", "explore", "search", "settings", "messages", "notifications",
  "compose", "intent", "share", "login", "signup", "about", "tos", "privacy",
  "hashtag", "status", "statuses",
]);

/**
 * The X username from a profile URL, without the leading "@", or null.
 *
 * This exists so a post can tag a handicapper, and the reason it is strict is
 * that the alternative is worse than not tagging at all. The Blitz handle and
 * the X handle are different things — nothing makes a handicapper register the
 * same name on both — so deriving "@someone" from the site handle would, often
 * enough, tag a stranger who has nothing to do with the tip and cannot make it
 * stop. Null here means the post names them without an @, which is merely less
 * useful.
 *
 * Accepts the shapes people actually paste: x.com and twitter.com, with or
 * without www or a scheme, a trailing slash, a query string, or a stray "@".
 */
export function xHandleFromUrl(url: string | null | undefined): string | null {
  const raw = url?.trim();
  if (!raw) return null;

  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "x.com" && host !== "twitter.com") return null;

  const [first, ...rest] = parsed.pathname.split("/").filter(Boolean);
  // A profile URL has exactly one segment. Anything deeper is a tweet, a list
  // or a settings page, and its first segment is not a username.
  if (!first || rest.length > 0) return null;

  const handle = first.replace(/^@/, "");
  // X's own rule: letters, digits and underscore, at most 15 characters.
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) return null;
  if (X_RESERVED.has(handle.toLowerCase())) return null;

  return handle;
}
