import "server-only";
import { siteUrl } from "@/lib/site";

/**
 * Meta Graph API client for ORGANIC posting — the Facebook Page and the
 * Instagram account, not advertising.
 *
 * Separate from lib/meta-ads on purpose. That file talks to the Marketing API
 * about campaigns and spend; this one publishes posts. They share a vendor and
 * nothing else: different endpoints, different permissions, different failure
 * modes, and one of them can spend money.
 *
 * ## What Meta requires, which is more than it looks
 *
 * **Facebook** needs a PAGE access token (not a user token) carrying
 * `pages_manage_posts` and `pages_read_engagement`. A page token is obtained by
 * a page admin and does not expire if derived from a long-lived user token.
 *
 * **Instagram** needs more: the account must be a BUSINESS or CREATOR account,
 * linked to that Facebook Page, and the token needs
 * `instagram_content_publish`. A personal Instagram account cannot be posted to
 * by any API at any price.
 *
 * **Instagram cannot post text.** Every post is an image or a video with a
 * caption — there is no caption-only post, so this rejects one rather than
 * letting Meta return something cryptic. Facebook is happy with text alone.
 *
 * **Instagram publishes from a URL, not an upload.** You hand Meta a publicly
 * reachable image URL, it fetches it, and you then publish the container it
 * returns. That is why attachments here are restricted to the marketing assets
 * that ship with the deployment: they are already served publicly at a stable
 * absolute URL, which is exactly the shape Meta wants. A local file or a
 * signed URL would not work.
 *
 * ## Tokens
 *
 * META_PAGE_ACCESS_TOKEN is read first and falls back to META_ADS_ACCESS_TOKEN,
 * because an existing token may already carry page permissions and asking for a
 * second one it does not need would be busywork. If the fallback lacks
 * `pages_manage_posts`, Meta says so plainly and that message is surfaced
 * rather than swallowed.
 */

const API_VERSION = process.env.META_API_VERSION?.trim() || "v21.0";
const API_BASE = (process.env.META_API_BASE?.trim() || "https://graph.facebook.com").replace(/\/+$/, "");
const API = `${API_BASE}/${API_VERSION}`;

const PAGE_TOKEN =
  process.env.META_PAGE_ACCESS_TOKEN?.trim() || process.env.META_ADS_ACCESS_TOKEN?.trim() || "";
const PAGE_ID = process.env.META_PAGE_ID?.trim() ?? "";
/** The Instagram BUSINESS account id — not the @handle, and not the user id. */
const IG_USER_ID = process.env.META_IG_USER_ID?.trim() ?? "";

export type MetaTarget = "facebook" | "instagram";

export function metaPagesConfigured(): boolean {
  return Boolean(PAGE_TOKEN && PAGE_ID);
}

/** Instagram is independently optional: a Page can be connected without one. */
export function metaInstagramConfigured(): boolean {
  return Boolean(PAGE_TOKEN && IG_USER_ID);
}

export function metaTargetsAvailable(): MetaTarget[] {
  const out: MetaTarget[] = [];
  if (metaPagesConfigured()) out.push("facebook");
  if (metaInstagramConfigured()) out.push("instagram");
  return out;
}

/** Instagram's own cap: 50 published posts per rolling 24 hours, per account. */
export const IG_DAILY_PUBLISH_LIMIT = 50;

/** Facebook's limit on a post body. Generous, but not infinite. */
export const FB_MAX_CHARS = 63_206;
/** Instagram's caption limit. */
export const IG_MAX_CHARS = 2_200;

export class MetaPagesError extends Error {
  readonly status: number;
  readonly code: number | null;
  constructor(message: string, status: number, code: number | null) {
    super(message);
    this.name = "MetaPagesError";
    this.status = status;
    this.code = code;
  }
}

interface GraphErrorBody {
  error?: { message?: string; code?: number; error_user_title?: string; error_user_msg?: string };
}

async function graphError(res: Response): Promise<MetaPagesError> {
  const body = (await res.json().catch(() => null)) as GraphErrorBody | null;
  const err = body?.error;
  const detail = err?.error_user_msg || err?.message || `Meta returned ${res.status}`;
  const title = err?.error_user_title ? `${err.error_user_title}: ` : "";
  return new MetaPagesError(`${title}${detail}`, res.status, err?.code ?? null);
}

async function graphGet<T>(path: string, params: Record<string, string>, revalidate = 300): Promise<T> {
  const qs = new URLSearchParams({ ...params, access_token: PAGE_TOKEN });
  const res = await fetch(`${API}/${path}?${qs}`, { next: { revalidate } });
  if (!res.ok) throw await graphError(res);
  return (await res.json()) as T;
}

async function graphPost<T>(path: string, body: Record<string, string>): Promise<T> {
  const form = new URLSearchParams({ ...body, access_token: PAGE_TOKEN });
  const res = await fetch(`${API}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
    cache: "no-store",
  });
  if (!res.ok) throw await graphError(res);
  return (await res.json()) as T;
}

export interface MetaProfile {
  facebook: { id: string; name: string; followers: number | null } | null;
  instagram: { id: string; username: string; followers: number | null } | null;
}

/**
 * Who we are posting as, for the panel's header.
 *
 * Each side is fetched independently and a failure on one is reported as
 * absent rather than thrown: a broken Instagram link should not stop the page
 * telling you the Facebook side is fine.
 */
export async function metaProfile(): Promise<MetaProfile> {
  const [facebook, instagram] = await Promise.all([
    metaPagesConfigured()
      ? graphGet<{ id: string; name: string; followers_count?: number }>(PAGE_ID, {
          fields: "id,name,followers_count",
        })
          .then((p) => ({ id: p.id, name: p.name, followers: p.followers_count ?? null }))
          .catch(() => null)
      : Promise.resolve(null),
    metaInstagramConfigured()
      ? graphGet<{ id: string; username: string; followers_count?: number }>(IG_USER_ID, {
          fields: "id,username,followers_count",
        })
          .then((p) => ({ id: p.id, username: p.username, followers: p.followers_count ?? null }))
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  return { facebook, instagram };
}

/** An absolute, publicly reachable URL for a marketing asset — what Instagram needs. */
export function assetUrl(asset: string): string {
  return `${siteUrl()}/marketing/${asset}`;
}

export interface PostResult {
  target: MetaTarget;
  ok: boolean;
  /** Meta's own id for the post, for finding or deleting it later. */
  postId: string | null;
  error: string | null;
}

/**
 * Publish to the Facebook Page.
 *
 * An image goes to /photos (which creates a photo post), everything else to
 * /feed. They are different endpoints returning differently-shaped ids, which
 * is why this is not one call with an optional field.
 */
export async function postToFacebook(input: {
  message: string;
  imageUrl?: string | null;
  link?: string | null;
}): Promise<PostResult> {
  try {
    if (input.imageUrl) {
      const r = await graphPost<{ id: string; post_id?: string }>(`${PAGE_ID}/photos`, {
        url: input.imageUrl,
        caption: input.message,
      });
      return { target: "facebook", ok: true, postId: r.post_id ?? r.id, error: null };
    }
    const r = await graphPost<{ id: string }>(`${PAGE_ID}/feed`, {
      message: input.message,
      ...(input.link ? { link: input.link } : {}),
    });
    return { target: "facebook", ok: true, postId: r.id, error: null };
  } catch (err) {
    return {
      target: "facebook",
      ok: false,
      postId: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Publish to Instagram. Two calls, always.
 *
 * Meta builds a "container" from a URL it fetches itself, then publishes it.
 * The split matters for error reporting: a container that fails is usually the
 * image (unreachable, wrong aspect ratio, too large), while a publish that
 * fails after a good container is usually the rate limit or permissions. The
 * two are reported differently so the message points at the real cause.
 */
export async function postToInstagram(input: {
  caption: string;
  imageUrl: string;
  isVideo?: boolean;
}): Promise<PostResult> {
  try {
    const container = await graphPost<{ id: string }>(`${IG_USER_ID}/media`, {
      ...(input.isVideo
        ? { media_type: "REELS", video_url: input.imageUrl }
        : { image_url: input.imageUrl }),
      caption: input.caption,
    });
    try {
      const published = await graphPost<{ id: string }>(`${IG_USER_ID}/media_publish`, {
        creation_id: container.id,
      });
      return { target: "instagram", ok: true, postId: published.id, error: null };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        target: "instagram",
        ok: false,
        postId: null,
        error: `Instagram accepted the media but would not publish it: ${detail}`,
      };
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      target: "instagram",
      ok: false,
      postId: null,
      // Named, because "it failed" sends you to the wrong place: this step is
      // Meta fetching the URL, so it is nearly always the image, not the token.
      error: `Instagram could not take the media (it fetches the URL itself — check it is public, under 8MB and a supported aspect ratio): ${detail}`,
    };
  }
}
