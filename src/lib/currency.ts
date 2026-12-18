/**
 * What currency a visitor sees prices in.
 *
 * This is a DISPLAY conversion and nothing more. Every price on the site is
 * stored and charged in the handicapper's own currency (USD, EUR or GBP —
 * `PriceCurrency`), Stripe bills in that currency, and payouts are made in it.
 * Showing someone "≈ R$ 160" does not change what their card is debited, which
 * is why converted amounts are always marked approximate and the charge
 * currency is stated wherever money actually moves.
 *
 * Plain module, no `server-only`: the layout picks the initial currency and the
 * menu control changes it, so both sides need this.
 */

/** An ISO 4217 code. Not a union — the supported set comes from the rate feed at runtime. */
export type CurrencyCode = string;

/** What prices are stored in. Mirrors Prisma's PriceCurrency. */
export type BaseCurrency = "USD" | "EUR" | "GBP";

export const DEFAULT_CURRENCY: CurrencyCode = "USD";

/**
 * Cookie rather than localStorage, for the same reason the odds format uses
 * one: prices are rendered on the server, so the choice has to arrive with the
 * request or the first paint shows the wrong currency and then corrects itself.
 *
 * Not httpOnly — the menu control sets it from the browser, and there is
 * nothing sensitive in a display preference.
 */
export const CURRENCY_COOKIE = "blitz_currency";
export const CURRENCY_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** Every currency this runtime can format, which is the ISO 4217 active list. */
export function knownCurrencies(): CurrencyCode[] {
  try {
    return Intl.supportedValuesOf("currency");
  } catch {
    // Intl.supportedValuesOf is ES2022; fall back to the three we charge in.
    return ["USD", "EUR", "GBP"];
  }
}

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

export function parseCurrency(value: string | undefined | null): CurrencyCode | null {
  if (!value) return null;
  const code = value.trim().toUpperCase();
  return isCurrencyCode(code) ? code : null;
}

/** The currency's name in English, e.g. "Japanese Yen". Falls back to the code. */
export function currencyName(code: CurrencyCode): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "currency" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Rates expressed as "units of X per 1 USD", which is what every free feed
 * publishes. USD is always 1.
 */
export interface FxRates {
  base: "USD";
  rates: Record<string, number>;
  /** When the upstream feed last recalculated, ISO 8601. */
  fetchedAt: string;
  /** True when this is the built-in fallback rather than a live fetch. */
  stale: boolean;
}

/**
 * Convert between any two currencies via USD.
 *
 * Returns null rather than guessing when either side has no rate — a missing
 * rate must show the original price, never a wrong one.
 */
export function convert(
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode,
  rates: Record<string, number>
): number | null {
  if (from === to) return amount;
  const fromRate = from === "USD" ? 1 : rates[from];
  const toRate = to === "USD" ? 1 : rates[to];
  if (!fromRate || !toRate || !Number.isFinite(fromRate) || !Number.isFinite(toRate)) return null;
  return (amount / fromRate) * toRate;
}

/**
 * Format a major-unit amount.
 *
 * The locale is pinned to en-US on purpose. Intl output varies by locale, and
 * the server and the browser do not always agree on what the visitor's locale
 * is — a mismatch would be a hydration error on every price on the page. Intl
 * still applies the right number of decimals per currency (¥30, not ¥30.00;
 * KWD 29.990 with three), which is the part that has to be correct.
 */
export function formatMoney(
  amount: number,
  currency: CurrencyCode,
  opts: { approximate?: boolean } = {}
): string {
  let text: string;
  try {
    text = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      // Whole amounts lose the ".00" — matches how prices read across the site.
      ...(Number.isInteger(amount) ? { minimumFractionDigits: 0 } : {}),
    }).format(amount);
  } catch {
    // An unknown code throws rather than formatting; show the number and code.
    text = `${amount.toFixed(2)} ${currency}`;
  }
  return opts.approximate ? `≈ ${text}` : text;
}

/**
 * A stored price, in whichever currency the visitor picked.
 *
 * `cents` is minor units of `from`, which is always a two-decimal currency
 * because that is all we charge in. Converting works in major units because
 * the target may have none (JPY) or three (KWD).
 */
export function formatConverted(
  cents: number,
  from: BaseCurrency,
  to: CurrencyCode,
  rates: Record<string, number>
): { text: string; converted: boolean } {
  const major = cents / 100;
  if (to === from) return { text: formatMoney(major, from), converted: false };

  const value = convert(major, from, to, rates);
  if (value === null) return { text: formatMoney(major, from), converted: false };

  // Zero is zero in every currency. Showing "≈ ¥0" would mark an exact figure
  // as an estimate, and a free tier reading "$0" beside yen prices looks like
  // a bug — so it is written in the viewer's currency, without the mark.
  //
  // Deliberately AFTER the rate lookup: with no rate for `to`, every other
  // price on the page falls back to its charge currency, and a lone "¥0"
  // among them is the same mismatch in reverse.
  if (cents === 0) return { text: formatMoney(0, to), converted: false };

  // Rounded before formatting, so the rounding is visible in one place rather
  // than hidden inside Intl.
  const rounded = roundConverted(value, to);
  return { text: formatMoney(rounded, to, { approximate: true }), converted: true };
}

/**
 * How precisely to show a CONVERTED amount.
 *
 * Minor units are dropped once the figure passes 100, because the decimals on
 * a converted price are false precision: "≈ NGN 47,399.20" claims a kobo of
 * accuracy on a number derived from a daily reference rate, and the twenty
 * kobo will not match whatever the card issuer settles at anyway. Below 100
 * the currency's own precision is kept, where a decimal is the difference
 * between 9.20 and 9.90.
 *
 * Unconverted prices never come through here — they are shown exactly as
 * charged.
 */
export function roundConverted(amount: number, currency: CurrencyCode): number {
  if (Math.abs(amount) >= 100) return Math.round(amount);
  return roundForCurrency(amount, currency);
}

/** Round to the number of decimals the currency actually uses. */
export function roundForCurrency(amount: number, currency: CurrencyCode): number {
  const digits = currencyDigits(currency);
  const factor = 10 ** digits;
  return Math.round(amount * factor) / factor;
}

/** How many decimal places a currency uses — 0 for JPY, 2 for USD, 3 for KWD. */
export function currencyDigits(currency: CurrencyCode): number {
  try {
    const opts = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions();
    return opts.maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}
