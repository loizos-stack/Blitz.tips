"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, RectangleHorizontal, Trash2 } from "lucide-react";
import type { AdConfig, AdCreative } from "@/lib/ads";

const input =
  "mt-1 w-full rounded-lg border border-border bg-surface-raised px-3 py-2 text-sm outline-none focus:border-accent";

/** Matches MAX_AD_HTML on the server; the server is still the one that enforces it. */
const MAX_HTML = 20_000;

function blank(): AdCreative {
  return {
    // crypto.randomUUID is in every browser this panel supports; the id only
    // has to be unique within the list, and the server keeps whatever it gets.
    id: crypto.randomUUID(),
    label: "",
    html: "",
    height: 250,
    enabled: true,
  };
}

/**
 * Preview of one creative, rendered exactly the way the public pages render it
 * — same sandbox, same reset — so what the admin approves here is what ships.
 * Duplicated from AdSlot rather than imported because that one is a server
 * component and this panel is interactive.
 */
function Preview({ ad }: { ad: AdCreative }) {
  if (!ad.html.trim()) {
    return (
      <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted">
        Paste ad code to preview it
      </div>
    );
  }
  const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_blank"><style>
html,body{margin:0;padding:0;height:100%;overflow:hidden}
body{display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif}
img,video,iframe{max-width:100%;max-height:100%;border:0;display:block}
</style></head><body>${ad.html}</body></html>`;
  return (
    <iframe
      srcDoc={doc}
      title={`Preview: ${ad.label || "untitled"}`}
      height={ad.height}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms"
      scrolling="no"
      className="block w-full rounded-lg border border-border bg-surface/40"
    />
  );
}

export function AdSlotsManager({ initial }: { initial: AdConfig }) {
  const router = useRouter();
  const [creatives, setCreatives] = useState<AdCreative[]>(initial.creatives);
  const [maxPerList, setMaxPerList] = useState(String(initial.maxPerList));
  const [state, setState] = useState<"idle" | "saving">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function update(id: string, patch: Partial<AdCreative>) {
    setCreatives((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }

  function move(index: number, by: -1 | 1) {
    setCreatives((list) => {
      const next = [...list];
      const to = index + by;
      if (to < 0 || to >= next.length) return list;
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
  }

  async function save() {
    setState("saving");
    setError(null);
    setMessage(null);
    const res = await fetch("/api/admin/ad-slots", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ creatives, maxPerList: Number(maxPerList) || 0 }),
    });
    const body = await res.json().catch(() => ({}));
    setState("idle");
    if (!res.ok) {
      setError(body.error ?? "Could not save the ad slots");
      return;
    }
    setMessage(body.message ?? "Saved");
    router.refresh();
  }

  const live = creatives.filter((c) => c.enabled && c.html.trim()).length;

  return (
    <div className="space-y-4">
      <div className="card p-5">
        <p className="flex items-center gap-2 font-semibold">
          <RectangleHorizontal className="h-4 w-4 text-accent" /> Where these appear
        </p>
        <p className="mt-1 text-sm text-muted">
          Enabled creatives are dropped between the cards on the homepage directory, the{" "}
          <span className="font-medium text-foreground">/handicappers</span> board, and the pending
          and settled tip lists on each handicapper page. They rotate in the order below: the first
          slot on a page gets the first creative, the next slot the second, and so on, starting over
          when the list runs out.
        </p>
        <p className="mt-2 text-sm text-muted">
          The spacing repeats <span className="font-medium text-foreground">1, 3, 2</span> — an ad
          after the first card, the next three cards later, the next two after that, then back to
          the start. That averages one ad for every two cards, so a long list needs the cap below to
          stay readable: a handicapper with 70 pending tips would otherwise show about 35 banners on
          one page.
        </p>
        <label className="mt-3 block max-w-xs">
          <span className="text-xs text-muted">Most ads on any one list (0 for no limit)</span>
          <input
            type="number"
            min="0"
            max="50"
            value={maxPerList}
            onChange={(e) => setMaxPerList(e.target.value)}
            className={input}
          />
        </label>
        <p className="mt-3 text-sm text-muted">
          Paste the code exactly as the network gives it — a 1win banner, an{" "}
          <code className="text-xs">&lt;iframe&gt;</code>, or a{" "}
          <code className="text-xs">&lt;script&gt;</code> tag all work. Each one renders in an
          isolated frame, so it cannot read this site&apos;s cookies or break the page around it,
          and its links are kept out of the site&apos;s link graph. The trade-off is that the frame
          cannot measure itself: set the height the network specifies for the creative.
        </p>
      </div>

      {creatives.length === 0 && (
        <div className="card p-8 text-center text-sm text-muted">
          No ad code yet. Add a creative below and nothing changes on the public pages until you
          enable it and save.
        </div>
      )}

      {creatives.map((ad, i) => (
        <div key={ad.id} className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted">
              Slot {i + 1}
            </span>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={ad.enabled}
                  onChange={(e) => update(ad.id, { enabled: e.target.checked })}
                  className="h-4 w-4 accent-accent"
                />
                Live
              </label>
              <button
                type="button"
                onClick={() => move(i, -1)}
                disabled={i === 0}
                aria-label="Move up"
                className="rounded-lg border border-border p-1.5 text-muted hover:text-foreground disabled:opacity-40"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => move(i, 1)}
                disabled={i === creatives.length - 1}
                aria-label="Move down"
                className="rounded-lg border border-border p-1.5 text-muted hover:text-foreground disabled:opacity-40"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setCreatives((list) => list.filter((c) => c.id !== ad.id))}
                aria-label="Delete this creative"
                className="rounded-lg border border-border p-1.5 text-muted hover:border-danger hover:text-danger"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_8rem]">
            <label className="block">
              <span className="text-xs text-muted">Name (admin only)</span>
              <input
                value={ad.label}
                onChange={(e) => update(ad.id, { label: e.target.value })}
                placeholder="1win 300x250 welcome bonus"
                className={input}
              />
            </label>
            <label className="block">
              <span className="text-xs text-muted">Height (px)</span>
              <input
                type="number"
                min="50"
                max="1200"
                value={ad.height}
                onChange={(e) => update(ad.id, { height: Number(e.target.value) || 0 })}
                className={input}
              />
            </label>
          </div>

          <label className="mt-3 block">
            <span className="text-xs text-muted">
              Ad code ({ad.html.length.toLocaleString()} / {MAX_HTML.toLocaleString()})
            </span>
            <textarea
              value={ad.html}
              onChange={(e) => update(ad.id, { html: e.target.value.slice(0, MAX_HTML) })}
              rows={5}
              spellCheck={false}
              placeholder={'<a href="https://1win…" target="_blank"><img src="…" alt="…"></a>'}
              className={`${input} font-mono text-xs`}
            />
          </label>

          <div className="mt-3">
            <span className="text-xs text-muted">Preview</span>
            <div className="mt-1">
              <Preview ad={ad} />
            </div>
          </div>
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setCreatives((list) => [...list, blank()])}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:border-accent hover:text-accent"
        >
          <Plus className="h-4 w-4" /> Add ad code
        </button>
        <button
          type="button"
          onClick={save}
          disabled={state === "saving"}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-60"
        >
          {state === "saving" ? "Saving…" : "Save changes"}
        </button>
        <span className="text-sm text-muted">
          {live} live, {creatives.length - live} off
        </span>
      </div>

      {message && <p className="text-sm font-medium text-accent">{message}</p>}
      {error && <p className="text-sm text-danger">{error}</p>}
    </div>
  );
}
