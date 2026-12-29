import type { SubscriptionStatus } from "@prisma/client";

/**
 * Who is subscribed, on the handicapper's own dashboard.
 *
 * The overview has carried a Subscribers number since it shipped, and a number
 * is not an answer: it goes up and a handicapper cannot tell whether that was
 * today, who it was, whether it was a trial that will lapse on Friday, or
 * whether somebody churned the same morning somebody joined and the total
 * simply did not move.
 *
 * ## It names people, not addresses
 *
 * Username or display name, nothing else. A handicapper does not need to email
 * their buyers — the platform handles billing, delivery and support — and a
 * seller's dashboard quietly becoming a mailing list is a different product
 * with a different privacy notice behind it.
 *
 * ## Comped rows say so
 *
 * A comped subscription is ACTIVE and carries full access, but nobody paid for
 * it. Shown without a label it reads as a sale, which is the same mistake the
 * earnings estimate on this page used to make.
 */

export interface SubscriberRow {
  id: string;
  status: SubscriptionStatus;
  createdAt: Date;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  trialEndsAt: Date | null;
  compedAt: Date | null;
  subscriber: { name: string | null; username: string | null };
}

function nameOf(s: SubscriberRow["subscriber"]): string {
  if (s.username) return `@${s.username}`;
  const trimmed = s.name?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "A subscriber";
}

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function Pill({ text, tone }: { text: string; tone: "accent" | "muted" | "danger" | "warn" }) {
  const tones: Record<typeof tone, string> = {
    accent: "bg-accent/10 text-accent",
    muted: "bg-black/5 text-muted dark:bg-white/10",
    danger: "bg-danger/10 text-danger",
    warn: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  };
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${tones[tone]}`}>
      {text}
    </span>
  );
}

/** The one thing each row most needs to say, in priority order. */
function rowPill(s: SubscriberRow) {
  if (s.status !== "ACTIVE") return <Pill text={s.status.toLowerCase()} tone="danger" />;
  if (s.compedAt) return <Pill text="comped" tone="muted" />;
  if (s.trialEndsAt) return <Pill text="on trial" tone="warn" />;
  if (s.cancelAtPeriodEnd) return <Pill text="not renewing" tone="warn" />;
  return <Pill text="active" tone="accent" />;
}

function endsLine(s: SubscriberRow): string | null {
  const end = s.trialEndsAt ?? s.currentPeriodEnd;
  if (!end) return null;
  const verb = s.status !== "ACTIVE" ? "Ended" : s.cancelAtPeriodEnd || s.trialEndsAt ? "Ends" : "Renews";
  return `${verb} ${DATE.format(end)}`;
}

export function SubscriberList({
  subscribers,
  total,
  paying,
}: {
  subscribers: SubscriberRow[];
  total: number;
  paying: number;
}) {
  return (
    <div className="card px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-bold">Subscribers</h2>
        <p className="text-xs text-muted">
          {total === 0
            ? "No one yet"
            : `${total} with access${paying !== total ? ` · ${paying} paying` : ""}`}
        </p>
      </div>

      {subscribers.length === 0 ? (
        <p className="mt-3 text-sm text-muted">
          Nobody has subscribed yet. Your pricing is on the Pricing page, and every free pick you
          post is a shop window for the premium ones.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-black/5 dark:divide-white/10">
          {subscribers.map((s) => {
            const ends = endsLine(s);
            return (
              <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{nameOf(s.subscriber)}</p>
                  <p className="text-xs text-muted">
                    Joined {DATE.format(s.createdAt)}
                    {ends ? ` · ${ends}` : ""}
                  </p>
                </div>
                {rowPill(s)}
              </li>
            );
          })}
        </ul>
      )}

      {total > subscribers.length && (
        <p className="mt-3 text-xs text-muted">
          Showing the {subscribers.length} most recent.
        </p>
      )}
    </div>
  );
}
