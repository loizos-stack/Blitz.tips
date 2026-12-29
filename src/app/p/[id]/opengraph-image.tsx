import { ImageResponse } from "next/og";
import { pickShareCard } from "@/lib/pick-share-card";
import { SHARE_CARD_SIZE } from "@/lib/share-cards";

// The social-share image for a single pick — what X, Facebook, WhatsApp and
// the rest show when someone posts a tip's link.
//
// This exists as a route-segment convention rather than as the `/api/share`
// endpoint the page used to point at, for one reason: robots.txt disallows
// `/api/`, and Twitterbot obeys robots.txt. Every autoposted tip rendered as a
// card with a title and an empty grey box, and the image route logged nothing
// at all, because the crawler read the metadata and then declined to fetch an
// image it had been told to stay away from.
// A static string: `alt` cannot be computed per pick from this export, and
// the page's own og:title already carries the fixture and the selection.
export const alt = "Pick on Blitz.tips";
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

// Cache the generated card (ISR) rather than regenerating on every request:
// social crawlers have short fetch timeouts, so a fast, pre-cached image is
// far more reliable than a per-request dynamic render. A pick's card changes
// when it settles, and an hour behind on a result is a fair trade for a card
// that actually appears.
export const revalidate = 3600;

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const card = await pickShareCard(id);

  // A missing pick, or one whose handicapper is suspended: the page itself
  // 404s in that case, so there is no preview to complete and nothing worth
  // rendering a branded image for.
  if (!card) return new Response("Not found", { status: 404 });

  return new ImageResponse(card, SHARE_CARD_SIZE);
}
