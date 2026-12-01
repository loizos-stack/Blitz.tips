import type { Metadata, Viewport } from "next";
import { Space_Grotesk } from "next/font/google";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { Analytics } from "@vercel/analytics/next";
import { siteUrl } from "@/lib/site";
import { OrganizationJsonLd, WebSiteJsonLd } from "@/components/json-ld";
import "./globals.css";
import { Providers } from "./providers";
import { NavBar } from "@/components/nav-bar";
import { Footer } from "@/components/footer";
import { PaymentMethods } from "@/components/payment-methods";
import { AnnouncementBanner } from "@/components/announcement-banner";
import { getCachedAnnouncement } from "@/lib/settings";
import { RegisterServiceWorker } from "@/components/register-service-worker";
import { DeferredWidgets } from "@/components/deferred-widgets";
import { SitePopups } from "@/components/site-popups";
import { AnalyticsGate } from "@/components/analytics-gate";
import { PageViewTracker } from "@/components/page-view-tracker";
import { needsCookieConsent, visitorCountry } from "@/lib/geo";
import { cookies } from "next/headers";
import { OddsFormatProvider } from "@/components/odds-format";
import { ODDS_FORMAT_COOKIE, parseOddsFormat } from "@/lib/odds-format";
import { CurrencyProvider } from "@/components/currency";
import { CURRENCY_COOKIE, parseCurrency } from "@/lib/currency";
import { currencyForCountry } from "@/lib/country-currency";
import { getRates } from "@/lib/fx";

// Space Grotesk is the single web font — body/UI text and the sportier headings
// and wordmark. (Monospace bits use the system mono stack; see globals.css.)
const spaceGrotesk = Space_Grotesk({
  variable: "--font-display",
  subsets: ["latin"],
});

// Google truncates a search snippet around 155-160 characters. The old copy ran
// to 222 and was cut mid-sentence in the SERP, so the call to action never
// showed. Keep any replacement under ~155 and put the offer in the first half.
const DESCRIPTION =
  "Verified sports handicappers with real, timestamped records. Compare units and ROI across NFL, NBA, MLB, NHL and soccer, then subscribe.";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: {
    // Leads with what people actually search for rather than with brand voice:
    // "sports handicappers" and "betting picks" are the queries, "follow the
    // sharpest" is a slogan nobody types.
    default: "Verified Sports Handicappers & Betting Picks — Blitz.tips",
    template: "%s — Blitz.tips",
  },
  description: DESCRIPTION,
  applicationName: "Blitz.tips",
  authors: [{ name: "Blitz.tips" }],
  creator: "Blitz.tips",
  publisher: "Blitz.tips",
  category: "Sports",
  // No `alternates.canonical` here on purpose. Metadata is inherited, so a
  // canonical set on the root layout becomes every page's canonical unless that
  // page overrides it — which told Google that /about, /buy-picks and the rest
  // were duplicates of the homepage, and Search Console duly filed them under
  // "Alternate page with proper canonical tag" and left them out of the index.
  // Each page declares its own; the homepage's lives in app/page.tsx.
  formatDetection: { telephone: false, email: false, address: false },
  openGraph: {
    type: "website",
    siteName: "Blitz.tips",
    title: "Blitz.tips — Follow the sharpest sports handicappers",
    description: DESCRIPTION,
    url: "/",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "Blitz.tips — Follow the sharpest sports handicappers",
    description: DESCRIPTION,
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  // Installed-app presentation on iOS (Add to Home Screen → standalone).
  appleWebApp: { capable: true, title: "Blitz.tips", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: "#16a34a",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const announcement = await getCachedAnnouncement();
  // Resolved once and shared: the prompt and the analytics gate must agree on
  // whether this visitor needs consent, or one will contradict the other.
  const consentRequired = await needsCookieConsent();
  // Seeds every price on the first paint. Reading a cookie opts the route into
  // dynamic rendering, which costs nothing new here — needsCookieConsent()
  // above already reads request headers.
  const jar = await cookies();
  const oddsFormat = parseOddsFormat(jar.get(ODDS_FORMAT_COOKIE)?.value);

  // Their own choice wins; otherwise the edge's country picks one for them.
  // Rates are fetched through the Data Cache, so this is one upstream call
  // every twelve hours across all traffic, not one per request.
  const [chosen, rates] = await Promise.all([
    parseCurrency(jar.get(CURRENCY_COOKIE)?.value) ??
      visitorCountry().then((c) => currencyForCountry(c)),
    getRates(),
  ]);

  return (
    <html
      lang="en"
      className={`${spaceGrotesk.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <OrganizationJsonLd />
        <WebSiteJsonLd />
        <Providers>
          <OddsFormatProvider initial={oddsFormat}>
            <CurrencyProvider initial={chosen} rates={rates?.rates ?? null}>
              <RegisterServiceWorker />
              <AnnouncementBanner initialMessage={announcement} />
              <NavBar />
              <main className="flex-1">{children}</main>
              <PaymentMethods />
              <Footer />
              <DeferredWidgets />
              <SitePopups cookieConsentRequired={consentRequired} />
            </CurrencyProvider>
          </OddsFormatProvider>
        </Providers>
        {/* Cookieless and device-storage-free, so these sit outside the consent
            gate — blocking them would cost the site its traffic numbers without
            any compliance gain. */}
        <SpeedInsights />
        <Analytics />
        {/* Ours, on the same footing: a daily-rotating digest computed on the
            server, nothing stored on the device. Feeds Admin → Traffic, which
            answers the questions Vercel's totals can't — which countries, which
            referrers, which pages. */}
        <PageViewTracker />
        {/* Google Analytics writes cookies, so it only loads once consent
            allows it. */}
        <AnalyticsGate consentRequired={consentRequired} />
      </body>
    </html>
  );
}
