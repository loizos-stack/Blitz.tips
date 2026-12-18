import { readdir } from "fs/promises";
import { join } from "path";
import { prisma } from "@/lib/prisma";
import { guardAdminPage } from "@/lib/permissions";
import {
  metaInstagramConfigured,
  metaPagesConfigured,
  metaProfile,
} from "@/lib/meta-pages";
import { MetaManager } from "@/components/admin/meta-manager";

export const dynamic = "force-dynamic";

export default async function AdminMetaPage() {
  await guardAdminPage("meta");

  // Instagram fetches the URL itself, so only assets that ship with the
  // deployment can be attached — they are the ones with a stable public URL.
  const assets = await readdir(join(process.cwd(), "public/marketing"))
    .then((files) => files.filter((f) => /\.(png|jpe?g|mp4)$/i.test(f)).sort())
    .catch(() => [] as string[]);

  const facebookOn = metaPagesConfigured();
  const instagramOn = metaInstagramConfigured();

  const [profile, posts] = await Promise.all([
    // Skipped entirely when nothing is configured: the setup card does not
    // need a profile, and a call with no token is a guaranteed error in the
    // log for no reason.
    facebookOn || instagramOn ? metaProfile() : Promise.resolve({ facebook: null, instagram: null }),
    prisma.metaPost.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
  ]);

  return (
    <MetaManager
      facebookOn={facebookOn}
      instagramOn={instagramOn}
      assets={assets}
      profile={profile}
      posts={posts.map((p) => ({
        id: p.id,
        target: p.target,
        account: p.account,
        text: p.text,
        asset: p.asset,
        postId: p.postId,
        ok: p.ok,
        error: p.error,
        source: p.source,
        sentByEmail: p.sentByEmail,
        createdAt: p.createdAt.toISOString(),
      }))}
    />
  );
}
