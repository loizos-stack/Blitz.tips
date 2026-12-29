import { NextResponse, after } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyClickToken, looksAutomated } from "@/lib/email-links";
import { siteUrl } from "@/lib/site";

export const dynamic = "force-dynamic";

/**
 * A tracked link from an email: blitz.tips/c/<token>
 *
 * Verifies the signature, sends the reader on, and records the click after the
 * response has gone. The order matters — a person who clicked a link in an
 * email is mid-journey, and nothing about counting that click is worth making
 * them wait for, or worth stranding them if the database is briefly unhappy.
 *
 * An unreadable or tampered token redirects to the homepage rather than
 * showing an error. The reader did nothing wrong, and a stranger probing /c/
 * learns nothing from it either way.
 */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const target = verifyClickToken(token);

  if (!target) return NextResponse.redirect(siteUrl(), { status: 302 });

  const automated = looksAutomated(request.headers.get("user-agent"));

  after(async () => {
    try {
      await prisma.emailClick.create({
        data: {
          userId: target.userId,
          url: target.url,
          campaign: target.campaign,
          automated,
        },
      });
    } catch (e) {
      // The redirect has already happened. A lost click is a lost statistic.
      console.error("[email] recording click failed:", e);
    }
  });

  return NextResponse.redirect(target.url, { status: 302 });
}
