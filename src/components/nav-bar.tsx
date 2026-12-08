"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import { Menu, X, UserCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { NotificationBell } from "@/components/notification-bell";
import { SupercapperLogo } from "@/components/contest/supercapper-logo";
import { supercapperVisible } from "@/lib/supercapper-visibility";
import { useOddsFormat, useSetOddsFormat } from "@/components/odds-format";
import { useAvailableCurrencies, useCurrency, useSetCurrency } from "@/components/currency";
import { ODDS_FORMATS, ODDS_FORMAT_HINTS, ODDS_FORMAT_LABELS } from "@/lib/odds-format";

// The menu is two products, not one flat list: the marketplace and the
// contest. Each group is headed by its own mark, which links to that section's
// home — so "Blitz.tips" and the Supercapper mark are themselves navigation.
const siteLinks = [
  { href: "/about", label: "About Blitz.tips" },
  { href: "/handicappers", label: "Handicappers" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/pricing", label: "Sell Tips" },
  { href: "/buy-picks", label: "Buy Tips" },
  { href: "/faq", label: "FAQ" },
  { href: "/contact", label: "Contact Us" },
];

// Contest questions go to the contact form with the category pre-selected, so
// nobody has to classify their own ticket.
const contestLinks = [
  { href: "/supercapper", label: "About Supercapper" },
  { href: "/supercapper/standings", label: "Standings" },
  { href: "/supercapper/consensus", label: "Consensus" },
  { href: "/supercapper/rules", label: "Rules" },
  { href: "/supercapper/faq", label: "FAQ" },
  { href: "/contact?category=Contests", label: "Contact Us" },
];

/**
 * Odds format picker. Lives in the drawer rather than the header bar: it is set
 * once and then forgotten, so it belongs with the other preferences instead of
 * spending permanent room next to the navigation.
 *
 * The drawer deliberately stays open on selection — the prices behind it
 * re-render immediately, so you can see what each option does before committing
 * to one.
 */
function OddsFormatPicker() {
  const format = useOddsFormat();
  const setFormat = useSetOddsFormat();

  return (
    <div className="mt-2 border-t border-white/10 pt-3">
      <p className="px-2 pb-2 text-xs font-semibold uppercase tracking-wide text-white/50">Odds format</p>
      <div className="flex gap-1" role="group" aria-label="Odds format">
        {ODDS_FORMATS.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFormat(f)}
            aria-pressed={format === f}
            title={ODDS_FORMAT_LABELS[f]}
            className={cn(
              "flex-1 rounded-lg border px-2 py-1.5 text-xs font-semibold",
              format === f
                ? "border-accent bg-accent/15 text-white"
                : "border-white/15 text-white/70 hover:border-white/35 hover:text-white"
            )}
          >
            {ODDS_FORMAT_HINTS[f]}
            <span className="mt-0.5 block text-[10px] font-medium opacity-70">{ODDS_FORMAT_LABELS[f]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Display-currency picker, sitting beside the odds format because it is the
 * same kind of setting: chosen once, then forgotten.
 *
 * A native <select> rather than a list of buttons — there are over 150
 * currencies, and a select gives type-to-search, keyboard support and the
 * platform's own long-list handling for free. The three the site actually
 * charges in are lifted to the top, since most visitors want one of those or
 * their own, and their own is already selected.
 *
 * The drawer stays open on selection: prices behind it re-render immediately,
 * so you can see the effect before committing.
 */
function CurrencyPicker() {
  const { currency, available } = useCurrency();
  const setCurrency = useSetCurrency();
  const currencies = useAvailableCurrencies();

  if (!available || currencies.length === 0) {
    return (
      <div className="mt-2 border-t border-white/10 pt-3">
        <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-white/50">Currency</p>
        <p className="px-2 text-[11px] text-white/50">
          Conversion is unavailable right now — prices are shown as they are charged.
        </p>
      </div>
    );
  }

  const charged = currencies.filter((c) => c.code === "USD" || c.code === "EUR" || c.code === "GBP");
  const rest = currencies.filter((c) => !["USD", "EUR", "GBP"].includes(c.code));

  return (
    <div className="mt-2 border-t border-white/10 pt-3">
      <label
        htmlFor="currency-picker"
        className="block px-2 pb-2 text-xs font-semibold uppercase tracking-wide text-white/50"
      >
        Currency
      </label>
      <select
        id="currency-picker"
        value={currency}
        onChange={(e) => setCurrency(e.target.value)}
        className="w-full rounded-lg border border-white/15 bg-black/40 px-2 py-2 text-xs font-semibold text-white hover:border-white/35 focus:border-accent focus:outline-none"
      >
        <optgroup label="Charged in">
          {charged.map((c) => (
            <option key={c.code} value={c.code}>
              {c.code} — {c.name}
            </option>
          ))}
        </optgroup>
        <optgroup label="All currencies">
          {rest.map((c) => (
            <option key={c.code} value={c.code}>
              {c.code} — {c.name}
            </option>
          ))}
        </optgroup>
      </select>
      <p className="px-2 pt-1.5 text-[10px] leading-snug text-white/40">
        Converted prices are approximate. Payment is always taken in the currency the
        handicapper prices in.
      </p>
    </div>
  );
}

export function NavBar() {
  const { data: session, status } = useSession();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  // Every contest route — the public page, standings, entrant pages and the
  // entrant dashboard — carries the Supercapper mark instead of the site one.
  const showContest = supercapperVisible();
  // Stays false while the contest is hidden, so the header keeps the site's
  // own mark rather than swapping to the Supercapper one.
  const onSupercapper =
    showContest && (pathname === "/supercapper" || pathname.startsWith("/supercapper/"));

  // Highlight the current page. Query strings are part of the href for the
  // contest's contact link, so compare on the path only — otherwise
  // "/contact?category=Contests" never matches and "/contact" matches both.
  function isActive(href: string): boolean {
    const path = href.split("?")[0]!;
    if (path === "/supercapper") return pathname === "/supercapper";
    return pathname === path || pathname.startsWith(`${path}/`);
  }

  // While the side drawer is open, lock body scroll and close on Escape.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <>
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0b0f14]/95 backdrop-blur">
      <div className="container-page flex h-16 items-center justify-between">
        {/* Inside the contest, the contest is the brand — the byline keeps
            Blitz.tips present and the whole mark still links home. */}
        <Link
          href="/"
          className="flex items-center gap-2 font-display font-bold text-lg tracking-tight text-white"
        >
          {onSupercapper ? (
            <SupercapperLogo withByline onDark bylineLink={false} className="text-[26px]" />
          ) : (
            <>
              <Image src="/logo-mark.svg" alt="" width={28} height={28} className="h-7 w-7" priority />
              <span>Blitz<span className="text-green-400">.tips</span></span>
            </>
          )}
        </Link>

        <div className="flex items-center gap-2">
          {status === "authenticated" && <NotificationBell />}
          {/* Auth actions stay inline on larger screens; everything else lives
              behind the menu button at every size. */}
          <div className="hidden md:flex items-center gap-3">
            {status === "authenticated" ? (
              <>
                {session.user.role === "ADMIN" && (
                  <Link href="/admin" className="text-sm font-medium text-gold hover:text-white">
                    Admin
                  </Link>
                )}
                <Link
                  href="/account"
                  title="Account settings"
                  className="flex items-center gap-1.5 text-sm font-medium text-white/90 hover:text-white"
                >
                  <UserCircle className="h-5 w-5" />
                  <span className="max-w-[10rem] truncate">
                    {session.user.username ?? session.user.name ?? "Account"}
                  </span>
                </Link>
                <Link
                  href="/welcome"
                  className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:opacity-90"
                >
                  Go to Dashboard
                </Link>
                <button
                  onClick={() => signOut({ callbackUrl: "/" })}
                  className="rounded-lg border border-white/20 px-4 py-2 text-sm font-medium text-white hover:border-white/40"
                >
                  Sign out
                </button>
              </>
            ) : (
              <>
                <Link href="/signin" className="text-sm font-bold text-white/90 hover:text-white">
                  Sign in
                </Link>
                <Link
                  href="/signup"
                  className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:opacity-90"
                >
                  Get started
                </Link>
              </>
            )}
          </div>

          <button
            className="text-white"
            onClick={() => setOpen((v) => !v)}
            aria-label="Toggle menu"
          >
            {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
          </button>
        </div>
      </div>
      </header>

      {/* Backdrop */}
      <div
        aria-hidden
        onClick={() => setOpen(false)}
        className={cn(
          "fixed inset-0 z-40 bg-black/60 transition-opacity duration-300",
          open ? "opacity-100" : "pointer-events-none opacity-0"
        )}
      />

      {/* Slide-in drawer. `inert` while closed keeps its links out of the tab
          order and the accessibility tree (aria-hidden alone would leave the
          descendants focusable). */}
      <aside
        inert={!open}
        className={cn(
          "fixed right-0 top-0 z-50 flex h-full w-72 max-w-[82vw] flex-col border-l border-white/10 bg-[#0b0f14] shadow-2xl transition-transform duration-300 ease-out",
          open ? "translate-x-0" : "translate-x-full"
        )}
      >
        {/* Just the close control: both marks are group headings below now,
            and repeating one here reads as a duplicate link. */}
        <div className="flex h-16 shrink-0 items-center justify-end border-b border-white/10 px-4">
          <button onClick={() => setOpen(false)} aria-label="Close menu" className="text-white/80 hover:text-white">
            <X className="h-6 w-6" />
          </button>
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto p-3">
          {/* Blitz.tips */}
          <Link
            href="/"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-lg px-2 py-2 font-display text-lg font-bold tracking-tight text-white hover:bg-white/5"
          >
            <Image src="/logo-mark.svg" alt="" width={24} height={24} className="h-6 w-6" />
            {/* One flex child, or the gap lands between the word and the TLD. */}
            <span>
              Blitz<span className="text-green-400">.tips</span>
            </span>
          </Link>
          <div className="mb-2 flex flex-col gap-0.5 border-l border-white/10 pl-3">
            {siteLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className={cn(
                  "rounded-lg px-2 py-2 text-sm font-semibold hover:bg-white/5 hover:text-white",
                  isActive(link.href) ? "bg-white/5 text-white" : "text-white/80"
                )}
                onClick={() => setOpen(false)}
              >
                {link.label}
              </Link>
            ))}
          </div>

          {/* Supercapper contest — hidden while it's postponed. */}
          {showContest && (
            <>
              <Link
                href="/supercapper"
                onClick={() => setOpen(false)}
                className="flex rounded-lg px-2 py-2 text-white hover:bg-white/5"
              >
                <SupercapperLogo withContest onDark className="text-lg" />
              </Link>
              <div className="flex flex-col gap-0.5 border-l border-white/10 pl-3">
                {contestLinks.map((link) => (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={cn(
                      "rounded-lg px-2 py-2 text-sm font-semibold hover:bg-white/5 hover:text-white",
                      isActive(link.href) ? "bg-white/5 text-white" : "text-white/80"
                    )}
                    onClick={() => setOpen(false)}
                  >
                    {link.label}
                  </Link>
                ))}
              </div>
            </>
          )}
          <OddsFormatPicker />
          <CurrencyPicker />

          <div className="mt-2 flex flex-col gap-2 border-t border-white/10 pt-3 md:hidden">
            {status === "authenticated" ? (
              <>
                {session.user.role === "ADMIN" && (
                  <Link
                    href="/admin"
                    className="rounded-lg px-2 py-2.5 text-sm font-medium text-gold hover:bg-white/5"
                    onClick={() => setOpen(false)}
                  >
                    Admin
                  </Link>
                )}
                <Link
                  href="/account"
                  className="flex items-center gap-2 rounded-lg px-2 py-2.5 text-sm font-medium text-white/90 hover:bg-white/5 hover:text-white"
                  onClick={() => setOpen(false)}
                >
                  <UserCircle className="h-5 w-5" />
                  <span className="truncate">
                    {session.user.username ?? session.user.name ?? "Account"}
                  </span>
                </Link>
                <Link
                  href="/welcome"
                  className="rounded-lg bg-accent px-4 py-2.5 text-center text-sm font-semibold text-accent-foreground"
                  onClick={() => setOpen(false)}
                >
                  Go to Dashboard
                </Link>
                <button
                  onClick={() => signOut({ callbackUrl: "/" })}
                  className="rounded-lg border border-white/20 px-4 py-2.5 text-left text-sm font-medium text-white hover:border-white/40"
                >
                  Sign out
                </button>
              </>
            ) : (
              <>
                <Link
                  href="/signin"
                  className="rounded-lg px-2 py-2.5 text-sm font-bold text-white/90 hover:bg-white/5 hover:text-white"
                  onClick={() => setOpen(false)}
                >
                  Sign in
                </Link>
                <Link
                  href="/signup"
                  className="rounded-lg bg-accent px-4 py-2.5 text-center text-sm font-semibold text-accent-foreground"
                  onClick={() => setOpen(false)}
                >
                  Get started
                </Link>
              </>
            )}
          </div>
        </nav>
      </aside>
    </>
  );
}
