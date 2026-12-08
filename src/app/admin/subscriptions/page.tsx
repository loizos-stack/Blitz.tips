import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { AdminButton } from "@/components/admin/admin-actions";
import { GrantSubscriptionForm } from "@/components/admin/grant-subscription-form";
import { guardAdminPage } from "@/lib/permissions";
import { formatDate } from "@/lib/date-format";
import { markAdminTabSeen } from "@/lib/admin-badges";

export const dynamic = "force-dynamic";

export default async function AdminSubscriptionsPage() {
  const ctx = await guardAdminPage("subscriptions");
  after(() => markAdminTabSeen(ctx.userId, "subscriptions"));
  const now = new Date();
  const subscriptions = await prisma.subscription.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      subscriber: { select: { email: true } },
      handicapper: { select: { handle: true } },
    },
  });

  const onTrial = subscriptions.filter((s) => s.trialEndsAt && s.trialEndsAt > now).length;

  return (
    <div className="flex flex-col gap-6">
      {ctx.isSuperAdmin && <GrantSubscriptionForm />}
      {onTrial > 0 && (
        <p className="text-sm text-muted">
          <span className="font-semibold text-gold">{onTrial}</span>{" "}
          {onTrial === 1 ? "subscription is" : "subscriptions are"} on a free trial.
        </p>
      )}
      <div className="card overflow-x-auto p-0">
      <table className="w-full min-w-[48rem] text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
            <th className="px-4 py-3">Subscriber</th>
            <th className="px-4 py-3">Handicapper</th>
            <th className="px-4 py-3">Status</th>
            <th className="px-4 py-3">Renews</th>
            <th className="px-4 py-3">Cancels at period end</th>
            <th className="px-4 py-3">Started</th>
            <th className="px-4 py-3" />
          </tr>
        </thead>
        <tbody>
          {subscriptions.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-4 py-8 text-center text-muted">
                No subscriptions yet.
              </td>
            </tr>
          ) : (
            subscriptions.map((s) => (
              <tr key={s.id} className="border-b border-border last:border-b-0">
                <td className="px-4 py-2.5">{s.subscriber.email}</td>
                <td className="px-4 py-2.5 font-medium">@{s.handicapper.handle}</td>
                <td className="px-4 py-2.5">
                  <span className="inline-flex items-center gap-2">
                    <span
                      className={
                        s.status === "ACTIVE"
                          ? "text-accent"
                          : s.status === "PAST_DUE"
                            ? "text-gold"
                            : "text-muted"
                      }
                    >
                      {s.status}
                    </span>
                    {/* Stripe's `trialing` maps to ACTIVE in our enum, so without
                        this a free trial and a paying subscriber were the same
                        word in this column. */}
                    {s.trialEndsAt && s.trialEndsAt > now && (
                      <span className="rounded-full bg-gold/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-gold">
                        Trial
                      </span>
                    )}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-muted">
                  {s.trialEndsAt && s.trialEndsAt > now
                    ? `Trial ends ${formatDate(s.trialEndsAt)}`
                    : s.currentPeriodEnd
                      ? formatDate(s.currentPeriodEnd)
                      : "—"}
                </td>
                <td className="px-4 py-2.5">{s.cancelAtPeriodEnd ? "Yes" : "—"}</td>
                <td className="px-4 py-2.5 text-muted">{formatDate(s.createdAt)}</td>
                <td className="px-4 py-2.5 text-right">
                  {s.stripeSubscriptionId && (
                    <div className="flex justify-end gap-1.5">
                      <AdminButton
                        endpoint={`/api/admin/subscriptions/${s.id}`}
                        method="POST"
                        body={{ action: "refund" }}
                        label="Refund last payment"
                        confirmText={`Refund ${s.subscriber.email}'s most recent payment for @${s.handicapper.handle}? Funds are pulled back from the handicapper and the platform fee is returned.`}
                      />
                      {s.status === "ACTIVE" && (
                        <AdminButton
                          endpoint={`/api/admin/subscriptions/${s.id}`}
                          method="POST"
                          body={{ action: "cancel" }}
                          label="Cancel"
                          tone="danger"
                          confirmText={`Cancel ${s.subscriber.email}'s subscription to @${s.handicapper.handle} immediately?`}
                        />
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      </div>
    </div>
  );
}
