import { NextResponse } from "next/server";
import { access } from "fs/promises";
import { join, basename } from "path";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/permissions";
import { logAdmin } from "@/lib/audit";
import {
  FB_MAX_CHARS,
  IG_MAX_CHARS,
  assetUrl,
  metaInstagramConfigured,
  metaPagesConfigured,
  metaProfile,
  postToFacebook,
  postToInstagram,
  type MetaTarget,
  type PostResult,
} from "@/lib/meta-pages";

export const dynamic = "force-dynamic";
// Instagram publishes in two round trips and Meta fetches the image itself
// between them, which is not instant on a large asset.
export const maxDuration = 60;

const VIDEO = /\.mp4$/i;

/**
 * Publish to the Facebook Page and/or Instagram.
 *
 * Posting is public and effectively irreversible, so everything that can be
 * checked is checked before anything is sent, and every attempt is recorded
 * including the failures — a post that didn't land is the row you most want in
 * the history. Same discipline as the X and Telegram routes.
 *
 * Targets are attempted independently and one failing does not stop the other.
 * They are different APIs with different rules: Instagram rejecting an image
 * while Facebook takes the text is an ordinary Tuesday, and pretending the
 * compose was atomic would mean reporting a success as a failure or the
 * reverse.
 */
export async function POST(request: Request) {
  const ctx = await requirePermission("meta");
  if (!ctx) return NextResponse.json({ error: "Not permitted" }, { status: 403 });

  if (!metaPagesConfigured() && !metaInstagramConfigured()) {
    return NextResponse.json(
      { error: "Set META_PAGE_ID and META_PAGE_ACCESS_TOKEN to post." },
      { status: 503 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return NextResponse.json({ error: "Post text is required" }, { status: 400 });

  const requested: MetaTarget[] = Array.isArray(body.targets) ? body.targets : [];
  const targets = requested.filter((t): t is MetaTarget => t === "facebook" || t === "instagram");
  if (targets.length === 0) {
    return NextResponse.json({ error: "Pick at least one of Facebook or Instagram" }, { status: 400 });
  }
  if (targets.includes("facebook") && !metaPagesConfigured()) {
    return NextResponse.json({ error: "The Facebook Page isn't configured." }, { status: 400 });
  }
  if (targets.includes("instagram") && !metaInstagramConfigured()) {
    return NextResponse.json(
      { error: "Instagram isn't configured — META_IG_USER_ID is unset." },
      { status: 400 }
    );
  }

  // basename() so a path can't climb out of the marketing directory.
  const asset = body.asset ? basename(String(body.asset)) : null;
  if (asset && !/\.(png|jpg|jpeg|mp4)$/i.test(asset)) {
    return NextResponse.json(
      { error: "Attachment must be a .png, .jpg or .mp4 from the marketing set" },
      { status: 400 }
    );
  }
  if (asset) {
    // Meta fetches this URL itself, so a missing file fails over there with a
    // message about our server rather than about the file. Check it here.
    try {
      await access(join(process.cwd(), "public/marketing", asset));
    } catch {
      return NextResponse.json(
        {
          error: `Couldn't find ${asset} on the server. The marketing assets ship with the deployment, so this means it was renamed or removed since the page listed it — reload and pick again.`,
        },
        { status: 400 }
      );
    }
  }

  // Instagram has no text-only post. Said here, plainly, rather than letting
  // Meta reject it with something about a missing media parameter.
  if (targets.includes("instagram") && !asset) {
    return NextResponse.json(
      { error: "Instagram needs an image or video — there is no text-only Instagram post. Attach one, or post to Facebook only." },
      { status: 400 }
    );
  }
  if (targets.includes("instagram") && text.length > IG_MAX_CHARS) {
    return NextResponse.json(
      { error: `Caption is ${text.length} characters; Instagram's limit is ${IG_MAX_CHARS}.` },
      { status: 400 }
    );
  }
  if (targets.includes("facebook") && text.length > FB_MAX_CHARS) {
    return NextResponse.json(
      { error: `Post is ${text.length} characters; Facebook's limit is ${FB_MAX_CHARS}.` },
      { status: 400 }
    );
  }

  const profile = await metaProfile();
  const url = asset ? assetUrl(asset) : null;
  const results: PostResult[] = [];

  if (targets.includes("facebook")) {
    results.push(await postToFacebook({ message: text, imageUrl: url }));
  }
  if (targets.includes("instagram") && url) {
    results.push(await postToInstagram({ caption: text, imageUrl: url, isVideo: VIDEO.test(asset!) }));
  }

  const accountFor = (t: MetaTarget) =>
    t === "facebook"
      ? profile.facebook?.name ?? "Facebook Page"
      : profile.instagram?.username
        ? `@${profile.instagram.username}`
        : "Instagram";

  await prisma.metaPost.createMany({
    data: results.map((r) => ({
      target: r.target,
      account: accountFor(r.target),
      text,
      asset,
      postId: r.postId,
      ok: r.ok,
      error: r.error,
      sentById: ctx.userId,
      sentByEmail: ctx.email ?? "",
    })),
  });

  const posted = results.filter((r) => r.ok).map((r) => r.target);
  const failed = results.filter((r) => !r.ok).map((r) => r.target);
  await logAdmin(
    ctx.session,
    "meta.post",
    "MetaPost",
    results.find((r) => r.ok)?.postId ?? "",
    `${posted.length ? `Posted to ${posted.join(", ")}` : "Posted to nothing"}` +
      `${failed.length ? `; failed on ${failed.join(", ")}` : ""}` +
      `${asset ? ` with ${asset}` : ""}`
  );

  // 200 with per-target detail rather than an error status: a compose where
  // one of two landed is neither a success nor a failure, and the caller needs
  // to show both.
  return NextResponse.json({ results });
}
