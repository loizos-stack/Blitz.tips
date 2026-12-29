// Cloudflare Email Worker for Blitz.tips ticket replies.
//
// Cloudflare Email Routing (enabled on a dedicated subdomain, e.g.
// parse.blitz.tips — so the root MX / Google Workspace inbox is untouched)
// delivers each inbound message here. This Worker just forwards the raw message
// and its envelope to the site's /api/inbound-email webhook, which parses it and
// threads the reply back into its support ticket. It has NO dependencies, so it
// can be pasted straight into the Cloudflare dashboard's Worker editor.
//
// Two variables to set (dashboard: Worker → Settings → Variables):
//   WEBHOOK_URL     e.g. https://blitz.tips/api/inbound-email
//   WEBHOOK_SECRET  must equal INBOUND_WEBHOOK_SECRET in the site's env
//
// NOTE THE NAMES DIFFER ON EACH SIDE. The Worker calls it WEBHOOK_SECRET and
// the site calls it INBOUND_WEBHOOK_SECRET; the VALUES must match. The site
// also has an unrelated WEBHOOK_SECRET of its own, which is not this one.
//
// ## Everything here is caught
//
// An uncaught throw in an email handler is the worst outcome available: the
// message is neither delivered nor explicitly rejected, the sender gets silence
// or an unexplained bounce, and all the dashboard shows is "error" with no
// indication of which half failed. So every failure is turned into a reject
// with a readable reason and a log line naming the cause.

/** Longer than the site needs, shorter than Cloudflare's patience. */
const TIMEOUT_MS = 20_000;

export default {
  async email(message, env) {
    const to = message.to;

    if (!env.WEBHOOK_URL || !env.WEBHOOK_SECRET) {
      // The commonest way this is broken, and previously the one that threw:
      // fetch(undefined) rejects before anything is sent.
      console.error("[inbound-email] WEBHOOK_URL or WEBHOOK_SECRET is not set on this Worker");
      message.setReject("Mail handler is not configured");
      return;
    }

    try {
      // The full MIME message as text (envelope from/to are provided separately).
      const raw = await new Response(message.raw).text();

      const res = await fetch(env.WEBHOOK_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.WEBHOOK_SECRET}`,
        },
        body: JSON.stringify({
          from: message.from, // envelope sender (the customer)
          to, // envelope recipient (reply+<ticketId>@…)
          subject: message.headers.get("subject") || "",
          raw,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      // A non-2xx means the site couldn't record it — reject so the sender is
      // informed rather than the reply vanishing silently.
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        console.error(
          `[inbound-email] ${to}: site returned ${res.status} ${body.slice(0, 200)}`
        );
        // 401 is worth naming on its own: it means the two secrets disagree,
        // which looks identical to every other failure from the outside.
        message.setReject(
          res.status === 401
            ? "Mail handler rejected the request (authentication)"
            : `Mail handler returned ${res.status}`
        );
        return;
      }

      console.log(`[inbound-email] ${to}: delivered to the site`);
    } catch (err) {
      // DNS, TLS, the timeout above, a body too large to serialize — all of it
      // used to escape as an uncaught exception.
      console.error(`[inbound-email] ${to}: ${err?.name ?? "Error"}: ${err?.message ?? err}`);
      message.setReject("Mail handler is unavailable, please try again later");
    }
  },
};
