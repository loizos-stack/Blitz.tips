import "server-only";
import { prisma } from "@/lib/prisma";
import { clientMeta } from "@/lib/request-meta";

/**
 * Record where a handicapper was when they acted.
 *
 * Best-effort in every direction, because none of this is worth failing a
 * pick over: no IP header means nothing is written, and a write that throws is
 * swallowed. Call it from inside `after()` so it runs once the response has
 * gone out and cannot add latency to posting a pick either.
 */
export async function logHandicapperIp(
  request: Request,
  handicapperId: string,
  userId: string,
  action: "profile.create" | "pick.create"
): Promise<void> {
  try {
    const { ip, userAgent } = clientMeta(request);
    if (!ip) return;
    await prisma.handicapperIpLog.create({
      data: { handicapperId, userId, ip, userAgent, action },
    });
  } catch (err) {
    console.error("[integrity] handicapper ip log failed:", err);
  }
}
