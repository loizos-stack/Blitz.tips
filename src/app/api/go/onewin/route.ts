import { NextResponse } from "next/server";
import { oneWinUrl } from "@/lib/onewin";

export const dynamic = "force-dynamic";

/**
 * Outbound affiliate redirect to 1win.
 *
 * Everything that leaves for 1win goes through here, so the partner id lives in
 * one place, clicks are countable, and the destination can change without
 * touching a call site — which matters because the affiliate host is a numbered
 * mirror that rotates (see lib/onewin).
 *
 * There is no geo check. 1win is shown to every visitor; when that stops being
 * true, the gate goes back in lib/sportsbooks and is re-checked here, so a
 * crawled or bookmarked link cannot outlive it.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const sport = params.get("sport");
  const league = params.get("league");
  console.info(
    `[affiliate] 1win click sport=${sport ?? "-"} league=${league ?? "-"} event=${params.get("event") ?? "-"}`
  );

  // The destination is resolved here, not in the page: an unmapped league
  // quietly falls back to the sport section, so the link in the markup is the
  // same either way and the table can gain entries without a redeploy of
  // anything that renders it.
  const res = NextResponse.redirect(oneWinUrl({ sport, league }), 302);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
