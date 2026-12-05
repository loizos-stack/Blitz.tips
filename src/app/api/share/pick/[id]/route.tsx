import { ImageResponse } from "next/og";
import { pickShareCard } from "@/lib/pick-share-card";
import { SHARE_CARD_SIZE } from "@/lib/share-cards";

export const dynamic = "force-dynamic";

// Branded PNG for a single pick, used by the dashboard Share tab and the share
// buttons on the public profile. Publicly shareable. A still-locked premium
// pick (pending, premium, before its unlock time) renders a teaser that
// reveals nothing about the play — settled and free picks render in full.
//
// Social crawlers do NOT use this route: robots.txt disallows /api/, and they
// obey it. Their copy is the route-segment convention at
// /p/<id>/opengraph-image, which renders the same card from the same builder.
// This endpoint stays because it is already referenced by the dashboard and by
// links that have been sent out, and because signed-in humans are not bound by
// robots.txt.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const card = await pickShareCard(id);

  if (!card) return new Response("Not found", { status: 404 });

  return new ImageResponse(card, SHARE_CARD_SIZE);
}
