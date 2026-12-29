import type { AdCreative } from "@/lib/ads";

/**
 * One pasted ad creative, rendered between cards.
 *
 * The code goes into a sandboxed iframe rather than into the page, for three
 * reasons that all point the same way:
 *
 *  1. Ad tags are usually `<script>`. React's dangerouslySetInnerHTML does not
 *     execute script tags at all, so injecting the markup would silently render
 *     nothing for most of what a network hands you — the failure mode being a
 *     blank space nobody notices.
 *  2. The sandbox has no `allow-same-origin`, so the frame gets an opaque
 *     origin: the network's script cannot read this site's cookies or session,
 *     touch the DOM around it, or interfere with hydration. Pasted third-party
 *     code is code somebody else wrote and can change whenever they like.
 *  3. Links inside a frame are not part of this page's link graph, so affiliate
 *     and gambling URLs cannot leak PageRank or trip a paid-link penalty.
 *
 * The cost is that the height has to be declared — a frame cannot size itself
 * from the outside, and reading its content to measure it is exactly what the
 * opaque origin forbids. Ad creatives come in fixed sizes, so the admin types
 * the one the network specifies.
 */
export function AdSlot({ ad, className = "" }: { ad: AdCreative; className?: string }) {
  // `base target=_blank` so a click opens a new tab rather than navigating the
  // frame in place, which would leave the visitor staring at an advert where a
  // banner used to be. The reset keeps a plain `<a><img>` banner — the common
  // shape of an affiliate creative — centred and inside its width instead of
  // pinned to the top left and overflowing.
  const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_blank"><style>
html,body{margin:0;padding:0;height:100%;overflow:hidden}
body{display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif}
img,video,iframe{max-width:100%;max-height:100%;border:0;display:block}
</style></head><body>${ad.html}</body></html>`;

  return (
    <div className={className} data-ad-slot>
      <iframe
        srcDoc={doc}
        title={ad.label.trim() || "Advertisement"}
        height={ad.height}
        /* No allow-same-origin: see the note above. allow-popups plus
           allow-popups-to-escape-sandbox is what lets a click-through actually
           open, since the new tab must not inherit this sandbox. */
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms"
        loading="lazy"
        scrolling="no"
        className="block w-full rounded-xl border border-border bg-surface/40"
      />
      {/* Named for the reader, not the advertiser. Visitors are entitled to
          know which box is paid for, and some gambling-ad rules require it. */}
      <p className="mt-1 text-center text-[10px] uppercase tracking-wider text-muted">
        Advertisement
      </p>
    </div>
  );
}
