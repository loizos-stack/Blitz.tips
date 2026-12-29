"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

// Collapsed height is four lines — enough to judge whether the argument is
// worth reading. Written as a literal class, never interpolated: Tailwind
// generates utilities by scanning source for literal strings, so a
// `line-clamp-${n}` built at runtime compiles to a class that does not exist
// and the text silently renders unclamped.
const CLAMP_CLASS = "line-clamp-4";

/**
 * A pick's analysis, clamped until asked for.
 *
 * Handicappers write anything from one line to a dozen paragraphs, and a long
 * one pushed the price, the units and the affiliate button so far down the card
 * that a reader scrolling a feed never reached them. Clamping keeps every card
 * roughly the same height whatever is written in it.
 *
 * Its own client component because the two cards that show analysis sit on
 * opposite sides of the server/client line — pick-card is a server component,
 * handicapper-pick-row is not — and neither can own the toggle state.
 *
 * The toggle appears only when the text is ACTUALLY clipped, which is a
 * measurement rather than a guess: the same analysis clips on a phone and not
 * on a desktop, and a character count cannot know that. "Read more" on a
 * paragraph that is already fully visible is a button that does nothing.
 */
export function PickAnalysis({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    // Only meaningful while collapsed: expanded, scrollHeight equals
    // clientHeight and this would clear the flag, taking "Show less" away with
    // it and stranding the reader in an expanded card with no way back.
    const measure = () => {
      if (!expanded) setClipped(el.scrollHeight - el.clientHeight > 1);
    };
    measure();

    // Re-measured on resize because the number of lines depends on the width:
    // rotating a phone or dragging a window can clip text that fitted before.
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <span className="block">
      <span
        ref={ref}
        // `block` is applied only when expanded. line-clamp works by setting
        // display:-webkit-box, and a `block` utility alongside it wins or loses
        // on stylesheet order rather than on the order written here — which
        // silently left the text unclamped with the class present and the rule
        // in the CSS.
        className={cn(
          "whitespace-pre-line text-muted",
          expanded ? "block" : CLAMP_CLASS
        )}
      >
        {text}
      </span>
      {clipped && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          // aria-expanded rather than relying on the label: the control's text
          // changes, and a screen reader should hear the state, not infer it.
          aria-expanded={expanded}
          className="mt-1 text-xs font-semibold text-accent hover:underline"
        >
          {expanded ? "Show less" : "Read more"}
        </button>
      )}
    </span>
  );
}
