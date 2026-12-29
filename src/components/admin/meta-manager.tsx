"use client";

import { useState } from "react";
import { Loader2, AlertTriangle } from "lucide-react";
import { SocialIcon } from "@/components/social-icon";
import { formatDateTime } from "@/lib/date-format";

interface Post {
  id: string; target: string; account: string; text: string; asset: string | null;
  postId: string | null; ok: boolean; error: string | null; source: string | null;
  sentByEmail: string; createdAt: string;
}
interface Profile {
  facebook: { id: string; name: string; followers: number | null } | null;
  instagram: { id: string; username: string; followers: number | null } | null;
}

const IG_MAX = 2200;

/**
 * Compose and publish to the Facebook Page and Instagram.
 *
 * The two targets are checkboxes rather than tabs because the usual action is
 * both at once; what stops that being a lie is that each is sent separately
 * and reported separately. A compose can half-succeed and the result says so.
 */
export function MetaManager({
  facebookOn, instagramOn, assets, profile, posts,
}: {
  facebookOn: boolean; instagramOn: boolean; assets: string[]; profile: Profile; posts: Post[];
}) {
  const [text, setText] = useState("");
  const [asset, setAsset] = useState("");
  const [toFb, setToFb] = useState(facebookOn);
  const [toIg, setToIg] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<{ target: string; ok: boolean; error: string | null }[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Stated before you press the button rather than after Meta refuses it.
  const igNeedsMedia = toIg && !asset;
  const igTooLong = toIg && text.length > IG_MAX;
  const nothingPicked = !toFb && !toIg;
  const blocked = igNeedsMedia || igTooLong || nothingPicked || !text.trim();

  async function submit() {
    setBusy(true); setResults(null); setError(null);
    try {
      const targets = [...(toFb ? ["facebook"] : []), ...(toIg ? ["instagram"] : [])];
      const res = await fetch("/api/admin/meta/post", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, asset: asset || null, targets }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) { setError(body?.error ?? `Request failed (${res.status})`); return; }
      setResults(body.results ?? []);
      if ((body.results ?? []).every((r: { ok: boolean }) => r.ok)) { setText(""); setAsset(""); }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!facebookOn && !instagramOn) {
    return (
      <div className="card space-y-3 p-5">
        <h2 className="font-semibold">Facebook &amp; Instagram aren&rsquo;t connected</h2>
        <p className="text-sm text-muted">Set these on the deployment, then reload:</p>
        <ul className="space-y-1 text-sm">
          <Var name="META_PAGE_ID" note="the Facebook Page's numeric id" />
          <Var name="META_PAGE_ACCESS_TOKEN" note="a PAGE token with pages_manage_posts (falls back to META_ADS_ACCESS_TOKEN)" />
          <Var name="META_IG_USER_ID" note="optional — the linked Instagram BUSINESS account id" />
        </ul>
        <p className="text-xs text-muted">
          Instagram additionally requires a Business or Creator account linked to that Page, and a
          token carrying <code>instagram_content_publish</code>. A personal Instagram account
          cannot be posted to by any API.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-3">
        {profile.facebook && (
          <Account icon={<FacebookIcon />} name={profile.facebook.name} followers={profile.facebook.followers} />
        )}
        {profile.instagram && (
          <Account icon={<InstagramIcon />} name={`@${profile.instagram.username}`} followers={profile.instagram.followers} />
        )}
      </div>

      <div className="card space-y-4 p-5">
        <h2 className="font-semibold">New post</h2>

        <div className="flex flex-wrap gap-4">
          <Toggle on={toFb} set={setToFb} disabled={!facebookOn} icon={<FacebookIcon />} label="Facebook Page" />
          <Toggle on={toIg} set={setToIg} disabled={!instagramOn} icon={<InstagramIcon />} label="Instagram"
            hint={instagramOn ? undefined : "META_IG_USER_ID not set"} />
        </div>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          placeholder="What's going out?"
          className="w-full rounded-lg border border-border bg-surface p-3 text-sm"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span>
            {text.length} characters
            {toIg && <span className={igTooLong ? "ml-2 font-semibold text-danger" : "ml-2"}>· Instagram limit {IG_MAX}</span>}
          </span>
        </div>

        <div>
          <label className="text-xs uppercase tracking-wide text-muted">Attachment</label>
          <select
            value={asset}
            onChange={(e) => setAsset(e.target.value)}
            className="mt-1 w-full rounded-lg border border-border bg-surface p-2 text-sm"
          >
            <option value="">No attachment (Facebook only)</option>
            {assets.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          <p className="mt-1 text-xs text-muted">
            Only the marketing assets that ship with the deployment — Instagram fetches the URL
            itself, so it has to be one that is already public.
          </p>
        </div>

        {igNeedsMedia && (
          <Warn>Instagram has no text-only post. Attach an image or video, or untick Instagram.</Warn>
        )}
        {igTooLong && <Warn>The caption is over Instagram&rsquo;s {IG_MAX}-character limit.</Warn>}

        <button
          onClick={submit}
          disabled={busy || blocked}
          className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy ? "Posting…" : "Post now"}
        </button>

        {error && <p className="text-sm text-danger">{error}</p>}
        {results && (
          <div className="space-y-1">
            {results.map((r) => (
              <p key={r.target} className={`text-sm ${r.ok ? "text-accent" : "text-danger"}`}>
                <span className="font-semibold capitalize">{r.target}:</span>{" "}
                {r.ok ? "posted" : r.error}
              </p>
            ))}
          </div>
        )}
      </div>

      <div className="card overflow-x-auto p-0">
        <table className="w-full min-w-[46rem] text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-4 py-3">When</th>
              <th className="px-4 py-3">Where</th>
              <th className="px-4 py-3">Post</th>
              <th className="px-4 py-3">Result</th>
              <th className="px-4 py-3">By</th>
            </tr>
          </thead>
          <tbody>
            {posts.length === 0 ? (
              <tr><td colSpan={5} className="px-4 py-8 text-center text-muted">Nothing posted yet.</td></tr>
            ) : posts.map((p) => (
              <tr key={p.id} className="border-b border-border last:border-b-0 align-top">
                <td className="whitespace-nowrap px-4 py-2.5 text-xs text-muted">{formatDateTime(p.createdAt)}</td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <span className="inline-flex items-center gap-1.5">
                    {p.target === "instagram" ? <InstagramIcon className="h-3.5 w-3.5" /> : <FacebookIcon className="h-3.5 w-3.5" />}
                    <span className="text-xs text-muted">{p.account}</span>
                  </span>
                </td>
                <td className="min-w-64 px-4 py-2.5">
                  {p.text}
                  {p.asset && <span className="mt-1 block text-xs text-muted">{p.asset}</span>}
                </td>
                <td className="px-4 py-2.5">
                  {p.ok ? <span className="text-accent">Posted</span> : <span className="text-danger">{p.error}</span>}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-xs text-muted">
                  {p.source ?? p.sentByEmail}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// This build of lucide-react ships no brand icons. SocialIcon already carries
// Instagram's path; Facebook's is the only one missing, so it lives here rather
// than being added to the socials union, which is a handicapper's own links.
function FacebookIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.412c0-3.014 1.792-4.675 4.533-4.675 1.312 0 2.686.236 2.686.236v2.954h-1.515c-1.491 0-1.956.93-1.956 1.886v2.26h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073z" />
    </svg>
  );
}

function InstagramIcon({ className = "h-4 w-4" }: { className?: string }) {
  return <SocialIcon platform="instagram" className={className} />;
}

function Account({ icon, name, followers }: { icon: React.ReactNode; name: string; followers: number | null }) {
  return (
    <div className="card inline-flex items-center gap-3 px-4 py-3">
      <span className="text-muted">{icon}</span>
      <span className="text-sm font-semibold">{name}</span>
      {followers !== null && (
        <span className="text-xs text-muted">{followers.toLocaleString()} followers</span>
      )}
    </div>
  );
}

function Toggle({ on, set, disabled, icon, label, hint }: {
  on: boolean; set: (v: boolean) => void; disabled?: boolean;
  icon: React.ReactNode; label: string; hint?: string;
}) {
  return (
    <label className={`inline-flex items-center gap-2 text-sm ${disabled ? "opacity-50" : ""}`}>
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => set(e.target.checked)} />
      {icon}
      <span className="font-medium">{label}</span>
      {hint && <span className="text-xs text-muted">({hint})</span>}
    </label>
  );
}

function Warn({ children }: { children: React.ReactNode }) {
  return (
    <p className="inline-flex items-start gap-2 text-sm text-gold">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function Var({ name, note }: { name: string; note: string }) {
  return (
    <li className="flex flex-wrap gap-2">
      <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs">{name}</code>
      <span className="text-xs text-muted">{note}</span>
    </li>
  );
}
