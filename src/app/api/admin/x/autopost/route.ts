import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { logAdmin } from "@/lib/audit";
import { setSetting } from "@/lib/settings";
import { xConfigured, getConnectedAccount } from "@/lib/x-api";
import {
  X_AUTOPOST_ENABLED_KEY,
  X_AUTOPOST_PREMIUM_KEY,
  X_AUTOPOST_CAP_KEY,
  DEFAULT_DAILY_CAP,
} from "@/lib/x-autopost";

export const dynamic = "force-dynamic";

/** Nobody needs a thousand posts a day, and each one is billed. */
const MAX_CAP = 100;

/**
 * Configure posting every new tip to X.
 *
 * Turning it ON checks an account is actually connected first — the same
 * reasoning as the Telegram panel. Otherwise the failure surfaces when the
 * next handicapper posts a tip, which is a moment when nobody is looking at
 * this screen.
 */
export async function POST(request: Request) {
  const ctx = await requirePermission("x");
  if (!ctx) return NextResponse.json({ error: "Not permitted" }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const enabled = body.enabled === true;
  const premium = body.premium !== false;
  const rawCap = Number(body.dailyCap);
  const dailyCap =
    Number.isFinite(rawCap) && rawCap > 0 ? Math.min(Math.floor(rawCap), MAX_CAP) : DEFAULT_DAILY_CAP;

  if (enabled) {
    if (!xConfigured()) {
      return NextResponse.json(
        { error: "Set X_CLIENT_ID and X_CLIENT_SECRET before enabling auto-post." },
        { status: 503 }
      );
    }
    const account = await getConnectedAccount();
    if (!account) {
      return NextResponse.json(
        { error: "Connect an X account on this page before enabling auto-post." },
        { status: 400 }
      );
    }
  }

  await Promise.all([
    setSetting(X_AUTOPOST_ENABLED_KEY, enabled ? "1" : "0"),
    setSetting(X_AUTOPOST_PREMIUM_KEY, premium ? "1" : "0"),
    setSetting(X_AUTOPOST_CAP_KEY, String(dailyCap)),
  ]);

  await logAdmin(
    ctx.session,
    enabled ? "x.autopost.enable" : "x.autopost.disable",
    "SiteSetting",
    X_AUTOPOST_ENABLED_KEY,
    enabled ? `tips → X, ${premium ? "with" : "without"} premium teasers, cap ${dailyCap}/day` : "off"
  );

  return NextResponse.json({ ok: true, enabled, premium, dailyCap });
}
