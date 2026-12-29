"use client";

import { useEffect } from "react";

type GtagWindow = Window & {
  gtag?: (command: string, eventName: string, params: Record<string, unknown>) => void;
};

/**
 * Reports a completed subscription to Google Analytics as a `purchase`.
 *
 * The GA4 property has had a `purchase` key event defined since July and has
 * never recorded one, because nothing in the app ever fired an event — the
 * analytics gate loads gtag and sends page views, nothing more. Every channel
 * therefore showed 0 conversions and $0 revenue, so organic search could not
 * be judged on anything but sessions.
 *
 * This fires client-side rather than from the Stripe webhook on purpose. The
 * webhook knows the amount but not the visitor's GA client id, and without
 * that id the revenue lands with no session and no channel attached — which is
 * the one thing the event is being added for. The browser has the client id,
 * so the browser sends it.
 *
 * Nothing is sent when analytics consent was declined: `gtag` is simply absent
 * then, because AnalyticsGate never rendered the script.
 */
export function PurchaseEvent({
  transactionId,
  valueCents,
  currency,
  handle,
  displayName,
}: {
  transactionId: string;
  valueCents: number;
  currency: string;
  handle: string;
  displayName: string;
}) {
  useEffect(() => {
    // Three things stop a refresh or a shared link counting twice: this key,
    // GA4's own de-duplication on transaction_id, and stripping the params
    // from the URL below.
    const key = `blitz:purchase:${transactionId}`;
    try {
      if (sessionStorage.getItem(key)) return;
    } catch {
      // Private mode or blocked storage. Fall through — GA4 still de-dupes on
      // transaction_id, so the worst case is a duplicate it discards.
    }

    const { gtag } = window as GtagWindow;
    if (typeof gtag === "function") {
      gtag("event", "purchase", {
        transaction_id: transactionId,
        value: valueCents / 100,
        currency: currency.toUpperCase(),
        items: [
          {
            item_id: handle,
            item_name: displayName,
            item_category: "handicapper_subscription",
            price: valueCents / 100,
            quantity: 1,
          },
        ],
      });

      try {
        sessionStorage.setItem(key, "1");
      } catch {
        // See above.
      }
    }

    // Take the receipt params off the URL either way. They have served their
    // purpose, and a copied link should not carry someone else's purchase.
    const url = new URL(window.location.href);
    let touched = false;
    for (const p of ["subscribed", "cs", "amt", "cur"]) {
      if (url.searchParams.has(p)) {
        url.searchParams.delete(p);
        touched = true;
      }
    }
    if (touched) {
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, [transactionId, valueCents, currency, handle, displayName]);

  return null;
}
