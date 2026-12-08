"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  CURRENCY_COOKIE,
  CURRENCY_COOKIE_MAX_AGE,
  DEFAULT_CURRENCY,
  formatConverted,
  knownCurrencies,
  currencyName,
} from "@/lib/currency";
import type { BaseCurrency, CurrencyCode } from "@/lib/currency";

/**
 * The visitor's display currency, shared by every price on the page.
 *
 * Seeded server-side — from the cookie if they have chosen, otherwise from the
 * edge's country header — so the first paint is already right. Switching
 * re-renders the prices in place through context, with no router.refresh() and
 * no round trip, exactly as the odds-format picker does.
 *
 * `rates` is sent down with the page (~160 numbers, a few KB) because the
 * conversion has to happen on the client for the switch to be instant.
 */
interface CurrencyState {
  currency: CurrencyCode;
  rates: Record<string, number>;
  /** Null when the rate feed is unreachable — prices then stay in their charge currency. */
  available: boolean;
}

const CurrencyContext = createContext<CurrencyState>({
  currency: DEFAULT_CURRENCY,
  rates: {},
  available: false,
});
const SetCurrencyContext = createContext<(next: CurrencyCode) => void>(() => {});

export function CurrencyProvider({
  initial,
  rates,
  children,
}: {
  initial: CurrencyCode;
  rates: Record<string, number> | null;
  children: ReactNode;
}) {
  const [currency, setCurrency] = useState<CurrencyCode>(initial);

  const update = useCallback((next: CurrencyCode) => {
    setCurrency(next);
    // Written from the browser, like the odds format: it is a display
    // preference, and a round trip would only delay a repaint that has
    // already happened.
    const secure = window.location.protocol === "https:" ? "; secure" : "";
    document.cookie =
      `${CURRENCY_COOKIE}=${next}; path=/; max-age=${CURRENCY_COOKIE_MAX_AGE}; samesite=lax${secure}`;
  }, []);

  const value = useMemo<CurrencyState>(
    () => ({ currency, rates: rates ?? {}, available: rates !== null }),
    [currency, rates]
  );

  return (
    <CurrencyContext.Provider value={value}>
      <SetCurrencyContext.Provider value={update}>{children}</SetCurrencyContext.Provider>
    </CurrencyContext.Provider>
  );
}

export function useCurrency(): CurrencyState {
  return useContext(CurrencyContext);
}

export function useSetCurrency(): (next: CurrencyCode) => void {
  return useContext(SetCurrencyContext);
}

/** The currencies we hold a rate for, named and sorted — what the picker offers. */
export function useAvailableCurrencies(): { code: CurrencyCode; name: string }[] {
  const { rates } = useCurrency();
  return useMemo(() => {
    const have = new Set(Object.keys(rates));
    return knownCurrencies()
      .filter((code) => have.has(code))
      .map((code) => ({ code, name: currencyName(code) }))
      .sort((a, b) => a.name.localeCompare(b.name, "en"));
  }, [rates]);
}

/**
 * One stored price, written in whichever currency the visitor picked.
 *
 * `cents` is always minor units of `currency`, the currency the price is
 * charged in. Rendering every price through one component — rather than each
 * caller converting for itself — is what lets a server component show a
 * client-side preference at all, and keeps the two from drifting apart.
 *
 * A converted amount is always prefixed "≈". That mark is not decoration: the
 * card is debited in `currency`, and a converted figure presented as exact
 * would be a different number from the one on the statement.
 */
export function Money({
  cents,
  currency,
  suffix,
}: {
  cents: number;
  currency: BaseCurrency;
  /** Rendered inside the same element, e.g. "/mo", so it cannot be split off the price. */
  suffix?: string;
}) {
  const { currency: display, rates } = useCurrency();
  const { text } = useMemo(
    () => formatConverted(cents, currency, display, rates),
    [cents, currency, display, rates]
  );
  return (
    <>
      {text}
      {suffix}
    </>
  );
}

/**
 * Says what the card is actually debited, for the places where money moves.
 *
 * Renders nothing when the visitor is already looking at the charge currency,
 * because then the price above it is the whole truth.
 */
export function ChargeNote({
  currency,
  className = "text-[11px] text-muted",
}: {
  currency: BaseCurrency;
  className?: string;
}) {
  const { currency: display } = useCurrency();
  if (display === currency) return null;
  return <span className={className}>Billed in {currency}</span>;
}
