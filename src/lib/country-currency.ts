import type { CurrencyCode } from "@/lib/currency";

/**
 * ISO 3166-1 alpha-2 country → the currency people there actually price in.
 *
 * Used only to pick a sensible first guess for a visitor who has never chosen;
 * the menu control overrides it and the choice is then remembered. A country
 * missing from this table falls back to USD, which is also what the site
 * charges in most often.
 *
 * Where a country uses a foreign currency in practice (Zimbabwe, Panama,
 * Ecuador, the dollarised Caribbean) the one in daily use is listed, not the
 * nominal national one — the point is which price looks legible, not which is
 * legally tender.
 */
export const COUNTRY_CURRENCY: Record<string, CurrencyCode> = {
  // Eurozone
  AD: "EUR", AT: "EUR", BE: "EUR", CY: "EUR", DE: "EUR", EE: "EUR", ES: "EUR",
  FI: "EUR", FR: "EUR", GR: "EUR", HR: "EUR", IE: "EUR", IT: "EUR", LT: "EUR",
  LU: "EUR", LV: "EUR", MC: "EUR", ME: "EUR", MT: "EUR", NL: "EUR", PT: "EUR",
  SI: "EUR", SK: "EUR", SM: "EUR", VA: "EUR", XK: "EUR",

  // Rest of Europe
  AL: "ALL", AM: "AMD", AZ: "AZN", BA: "BAM", BG: "BGN", BY: "BYN", CH: "CHF",
  CZ: "CZK", DK: "DKK", FO: "DKK", GB: "GBP", GE: "GEL", GG: "GBP", GI: "GIP",
  HU: "HUF", IM: "GBP", IS: "ISK", JE: "GBP", LI: "CHF", MD: "MDL", MK: "MKD",
  NO: "NOK", PL: "PLN", RO: "RON", RS: "RSD", RU: "RUB", SE: "SEK", SJ: "NOK",
  TR: "TRY", UA: "UAH",

  // Americas
  AG: "XCD", AI: "XCD", AR: "ARS", AW: "AWG", BB: "BBD", BM: "BMD", BO: "BOB",
  BR: "BRL", BS: "BSD", BZ: "BZD", CA: "CAD", CL: "CLP", CO: "COP", CR: "CRC",
  CU: "CUP", CW: "ANG", DM: "XCD", DO: "DOP", EC: "USD", FK: "FKP", GD: "XCD",
  GT: "GTQ", GY: "GYD", HN: "HNL", HT: "HTG", JM: "JMD", KN: "XCD", KY: "KYD",
  LC: "XCD", MX: "MXN", NI: "NIO", PA: "USD", PE: "PEN", PR: "USD", PY: "PYG",
  SR: "SRD", SV: "USD", TC: "USD", TT: "TTD", US: "USD", UY: "UYU", VC: "XCD",
  VE: "VES", VG: "USD", VI: "USD",

  // Asia
  AE: "AED", AF: "AFN", BD: "BDT", BH: "BHD", BN: "BND", BT: "BTN", CN: "CNY",
  HK: "HKD", ID: "IDR", IL: "ILS", IN: "INR", IQ: "IQD", IR: "IRR", JO: "JOD",
  JP: "JPY", KG: "KGS", KH: "KHR", KP: "KPW", KR: "KRW", KW: "KWD", KZ: "KZT",
  LA: "LAK", LB: "LBP", LK: "LKR", MM: "MMK", MN: "MNT", MO: "MOP", MV: "MVR",
  MY: "MYR", NP: "NPR", OM: "OMR", PH: "PHP", PK: "PKR", PS: "ILS", QA: "QAR",
  SA: "SAR", SG: "SGD", SY: "SYP", TH: "THB", TJ: "TJS", TM: "TMT", TW: "TWD",
  UZ: "UZS", VN: "VND", YE: "YER",

  // Africa
  AO: "AOA", BF: "XOF", BI: "BIF", BJ: "XOF", BW: "BWP", CD: "CDF", CF: "XAF",
  CG: "XAF", CI: "XOF", CM: "XAF", CV: "CVE", DJ: "DJF", DZ: "DZD", EG: "EGP",
  ER: "ERN", ET: "ETB", GA: "XAF", GH: "GHS", GM: "GMD", GN: "GNF", GQ: "XAF",
  GW: "XOF", KE: "KES", KM: "KMF", LR: "LRD", LS: "LSL", LY: "LYD", MA: "MAD",
  MG: "MGA", ML: "XOF", MR: "MRU", MU: "MUR", MW: "MWK", MZ: "MZN", NA: "NAD",
  NE: "XOF", NG: "NGN", RW: "RWF", SC: "SCR", SD: "SDG", SL: "SLE", SN: "XOF",
  SO: "SOS", SS: "SSP", ST: "STN", SZ: "SZL", TD: "XAF", TG: "XOF", TN: "TND",
  TZ: "TZS", UG: "UGX", ZA: "ZAR", ZM: "ZMW", ZW: "USD",

  // Oceania
  AU: "AUD", FJ: "FJD", FM: "USD", GU: "USD", KI: "AUD", MH: "USD", NC: "XPF",
  NR: "AUD", NZ: "NZD", PF: "XPF", PG: "PGK", PW: "USD", SB: "SBD", TO: "TOP",
  TV: "AUD", VU: "VUV", WS: "WST",
};

/** The currency to show someone in `country`, or USD when we cannot place them. */
export function currencyForCountry(country: string | null | undefined): CurrencyCode {
  if (!country) return "USD";
  return COUNTRY_CURRENCY[country.toUpperCase()] ?? "USD";
}
