import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { requirePermission } from "@/lib/permissions";
import { logAdmin } from "@/lib/audit";
import { AD_CACHE_TAG, saveAdConfig } from "@/lib/ad-slots";
import { MAX_AD_HTML, clampHeight, type AdCreative } from "@/lib/ads";

/** Hard ceiling on how many creatives one site can hold, so a bad paste cannot grow unbounded. */
const MAX_CREATIVES = 20;

/**
 * Replace the whole ad-slot list.
 *
 * A PUT of the entire array rather than per-row writes: the list is short,
 * order is part of its meaning (creatives rotate in order), and reordering via
 * individual edits would need a position column for no gain.
 */
export async function PUT(request: Request) {
  const ctx = await requirePermission("adSlots");
  if (!ctx) return NextResponse.json({ error: "Not permitted" }, { status: 403 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !Array.isArray((body as { creatives?: unknown }).creatives)) {
    return NextResponse.json({ error: "Expected a list of creatives" }, { status: 400 });
  }

  const incoming = (body as { creatives: unknown[] }).creatives;
  if (incoming.length > MAX_CREATIVES) {
    return NextResponse.json(
      { error: `That is more than ${MAX_CREATIVES} creatives. Delete some first.` },
      { status: 400 }
    );
  }

  // Each field is rebuilt from scratch rather than trusted as sent: this body
  // comes from a browser, and the value is read back out on every public page.
  const creatives: AdCreative[] = [];
  for (const [i, raw] of incoming.entries()) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Partial<AdCreative>;
    const html = typeof row.html === "string" ? row.html : "";
    if (html.length > MAX_AD_HTML) {
      return NextResponse.json(
        { error: `Slot ${i + 1}'s code is longer than ${MAX_AD_HTML.toLocaleString()} characters.` },
        { status: 400 }
      );
    }
    creatives.push({
      id: typeof row.id === "string" && row.id ? row.id.slice(0, 64) : `ad-${Date.now()}-${i}`,
      label: typeof row.label === "string" ? row.label.slice(0, 120) : "",
      html,
      height: clampHeight(row.height),
      enabled: row.enabled !== false,
    });
  }

  const rawMax = (body as { maxPerList?: unknown }).maxPerList;
  const maxPerList =
    typeof rawMax === "number" && Number.isFinite(rawMax)
      ? Math.max(0, Math.min(50, Math.trunc(rawMax)))
      : 0;

  await saveAdConfig({ creatives, maxPerList });

  const live = creatives.filter((c) => c.enabled && c.html.trim()).length;

  // The ad code itself is deliberately NOT written to the audit log — a creative
  // runs to thousands of characters of third-party markup, and the log is read
  // as prose. What matters for an audit is who changed the lineup and to what
  // size, which the labels give.
  await logAdmin(
    ctx.session,
    "adSlots.update",
    "SiteSetting",
    "ad_slots",
    `${creatives.length} creatives, ${live} live, cap ${maxPerList || "none"}${
      creatives.length ? `: ${creatives.map((c) => c.label || "untitled").join(", ").slice(0, 300)}` : ""
    }`
  );

  // expire: 0 rather than the "max" profile, for the same reason the pick
  // correction route uses it: this is read-your-own-writes. The admin saves a
  // creative and goes straight to the homepage to look at it, and
  // stale-while-revalidate would serve the previous lineup one more time.
  revalidateTag(AD_CACHE_TAG, { expire: 0 });

  return NextResponse.json({
    ok: true,
    message: live > 0 ? `Saved — ${live} live.` : "Saved. Nothing is live.",
  });
}
