import "server-only";
import type { FxRates } from "@/lib/currency";

/**
 * Exchange rates for displaying prices in the visitor's own currency.
 *
 * Default feed is open.er-api.com: no API key, no account, ~160 currencies,
 * recalculated daily. That cadence is right for what this is used for — an
 * indicative price on a subscription page, not a trade. A day of drift on a
 * major pair is a fraction of a percent, and the amount actually charged is in
 * the handicapper's own currency either way.
 *
 * Point FX_API_URL at any feed that returns `{ rates: { CODE: number } }` based
 * on USD to use a keyed, more frequent provider instead; the key rides in the
 * URL, which is how all of them do it.
 */
const FX_URL = process.env.FX_API_URL?.trim() || "https://open.er-api.com/v6/latest/USD";

/** Twelve hours. The upstream recalculates daily, so polling harder buys nothing. */
const FX_REVALIDATE_SECONDS = Number(process.env.FX_REVALIDATE_SECONDS) || 43_200;

const FX_TIMEOUT_MS = 6_000;

/**
 * Deliberately returns null rather than falling back to a baked-in table.
 *
 * A hardcoded snapshot would keep working after the feed died and quietly drift
 * further from reality every month, and nothing in the UI would say so. With
 * null, every price simply renders in the currency it is charged in — which is
 * always correct, just less convenient. The honest failure is the one that
 * shows real numbers.
 */
export async function getRates(): Promise<FxRates | null> {
  try {
    const res = await fetch(FX_URL, {
      next: { revalidate: FX_REVALIDATE_SECONDS },
      signal: AbortSignal.timeout(FX_TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      console.error(`FX feed returned ${res.status}`);
      return null;
    }

    const body: unknown = await res.json();
    return parseRates(body);
  } catch (e) {
    console.error("FX feed failed:", e);
    return null;
  }
}

/**
 * Validates hard because a malformed feed must not become wrong prices.
 *
 * Anything that is not a positive finite number is dropped rather than
 * coerced, and USD is forced to exactly 1 — it is the base, and a feed that
 * disagrees is a feed we should not be doing arithmetic with.
 */
function parseRates(body: unknown): FxRates | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;

  // open.er-api.com says so explicitly; other feeds omit it.
  if (typeof record.result === "string" && record.result !== "success") {
    console.error(`FX feed reported "${record.result}"`);
    return null;
  }

  const base = record.base_code ?? record.base;
  if (typeof base === "string" && base.toUpperCase() !== "USD") {
    console.error(`FX feed is based on ${base}, expected USD`);
    return null;
  }

  const raw = record.rates ?? record.conversion_rates;
  if (typeof raw !== "object" || raw === null) return null;

  const rates: Record<string, number> = {};
  for (const [code, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Z]{3}$/.test(code)) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
    rates[code] = value;
  }
  rates.USD = 1;

  // A feed that returned almost nothing is a broken feed, not a small one.
  if (Object.keys(rates).length < 20) {
    console.error(`FX feed returned only ${Object.keys(rates).length} usable rates`);
    return null;
  }

  const updated =
    typeof record.time_last_update_utc === "string"
      ? new Date(record.time_last_update_utc)
      : typeof record.time_last_update_unix === "number"
        ? new Date(record.time_last_update_unix * 1000)
        : new Date();

  return {
    base: "USD",
    rates,
    fetchedAt: (Number.isNaN(updated.getTime()) ? new Date() : updated).toISOString(),
    stale: false,
  };
}
