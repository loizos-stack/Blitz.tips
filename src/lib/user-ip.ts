import "server-only";
import { prisma } from "@/lib/prisma";
import { clientMeta } from "@/lib/request-meta";

/**
 * Record where an account was opened, or went to pay, from.
 *
 * Best-effort in every direction: no IP header writes nothing, and a failure
 * is swallowed. Call it inside `after()` so it runs once the response has gone
 * and can never slow a registration or a checkout, let alone fail one.
 */
export async function logUserIp(
  request: Request,
  userId: string,
  action: "register" | "checkout.start"
): Promise<void> {
  try {
    const { ip, userAgent } = clientMeta(request);
    if (!ip) return;
    await prisma.userIpLog.create({ data: { userId, ip, userAgent, action } });
  } catch (err) {
    console.error("[integrity] user ip log failed:", err);
  }
}
