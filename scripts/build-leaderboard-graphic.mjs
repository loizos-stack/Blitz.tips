/**
 * Renders the monthly leaderboard winners graphic to public/marketing/.
 *
 *   npm run build   # needed once — supplies the brand webfont
 *   node scripts/build-leaderboard-graphic.mjs winners.json
 *
 * The input is the same shape the leaderboard-email dry run returns, so next
 * month is a copy-paste rather than a rewrite:
 *
 *   { "month": "2026-11",
 *     "winners": [ { "rank": 1, "displayName": "...", "handle": "...",
 *                    "unitsNet": 16.5, "record": "17-8-1", "prizeCents": 25000 } ] }
 *
 * Takes the font out of the Next build output and the mark out of the logo
 * file, the same way build-marketing-graphics.mjs does, so the exports stay in
 * step with the site. The two scripts keep their own stylesheets on purpose:
 * that one is tuned for the contest cards, and merging them to share thirty
 * lines of tokens would mean editing a generator the contest assets depend on.
 *
 * Re-run it whenever the standings change — a stale podium outliving a
 * correction is exactly the kind of thing that gets screenshotted back at you.
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, renameSync } from "fs";
import { execFileSync } from "child_process";
import { createRequire } from "module";
import { tmpdir } from "os";
import { join } from "path";

async function loadChromium() {
  try {
    return (await import("playwright")).chromium;
  } catch {
    const globalModules = process.env.PLAYWRIGHT_NODE_MODULES ?? "/opt/node22/lib/node_modules/";
    return createRequire(globalModules)("playwright").chromium;
  }
}

const ROOT = process.cwd();
const OUT = join(ROOT, "public/marketing");
mkdirSync(OUT, { recursive: true });

const inputPath = process.argv[2];
if (!inputPath) {
  console.error("usage: node scripts/build-leaderboard-graphic.mjs <winners.json>");
  process.exit(1);
}
const { month, winners } = JSON.parse(readFileSync(inputPath, "utf8"));
if (!/^\d{4}-\d{2}$/.test(month ?? "")) throw new Error(`month must be YYYY-MM, got ${month}`);
if (!Array.isArray(winners) || winners.length === 0) throw new Error("winners must be a non-empty array");

const MONTH_NAME = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 1, 1)).toLocaleDateString("en-GB", {
  month: "long",
  timeZone: "UTC",
});

/** Space Grotesk as next/font already subset it — byte-for-byte the site's face. */
function brandFont() {
  const media = join(ROOT, ".next/static/media");
  const files = readdirSync(media).filter((f) => f.endsWith(".woff2"));
  if (files.length === 0) throw new Error("No .woff2 in .next/static/media — run `npm run build` first.");
  const biggest = files
    .map((f) => ({ f, size: statSync(join(media, f)).size }))
    .sort((a, b) => b.size - a.size)[0].f;
  return readFileSync(join(media, biggest)).toString("base64");
}

const dataLogo = () =>
  "data:image/svg+xml;base64," +
  Buffer.from(readFileSync(join(ROOT, "public/logo-mark.svg"), "utf8")).toString("base64");

const money = (cents) => `$${(cents / 100).toLocaleString("en-US")}`;
const units = (u) => `${u > 0 ? "+" : ""}${u.toFixed(1)}u`;
const MEDALS = ["\u{1F3C6}", "\u{1F948}", "\u{1F949}"];

const CSS = `
@font-face{font-family:'Space Grotesk';src:url(data:font/woff2;base64,${brandFont()}) format('woff2');font-weight:300 700;font-display:block}
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:'Space Grotesk',sans-serif;background:#222}
.card{position:relative;overflow:hidden;background:#0b0f14;color:#fff;display:flex;
  flex-direction:column;justify-content:center;align-items:center;padding:0 72px}
.card::before{content:"";position:absolute;inset:0;
  background:radial-gradient(120% 80% at 50% 0%, rgba(34,197,94,.16), transparent 60%),
             radial-gradient(90% 70% at 80% 100%, rgba(234,179,8,.13), transparent 60%)}
.card::after{content:"";position:absolute;inset:0;opacity:.5;
  background-image:linear-gradient(rgba(255,255,255,.045) 1px,transparent 1px),
                   linear-gradient(90deg,rgba(255,255,255,.045) 1px,transparent 1px);
  background-size:64px 64px;mask-image:radial-gradient(circle at 50% 45%,#000 30%,transparent 78%)}
.inner{position:relative;z-index:2;display:flex;flex-direction:column;align-items:center;width:100%}
.green{color:#22c55e}
.kicker{font-weight:700;text-transform:uppercase;letter-spacing:.3em;color:#22c55e;font-size:22px}
.title{font-weight:800;letter-spacing:-.03em;line-height:.95;font-size:72px;margin-top:14px;
  background:linear-gradient(180deg,#fde68a,#eab308 55%,#ca8a04);
  -webkit-background-clip:text;background-clip:text;color:transparent}
.rows{width:100%;margin-top:38px;display:flex;flex-direction:column;gap:14px}
.row{display:grid;grid-template-columns:76px 1fr auto auto;align-items:center;gap:22px;
  background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.1);border-radius:18px;padding:20px 28px}
.row.first{background:rgba(234,179,8,.10);border-color:rgba(234,179,8,.34)}
.medal{font-size:40px;line-height:1;text-align:center}
.who{display:flex;flex-direction:column;gap:4px;min-width:0}
.name{font-size:34px;font-weight:700;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.handle{font-size:19px;color:#94a3b8;font-weight:500}
.stat{text-align:right;display:flex;flex-direction:column;gap:4px}
.stat-v{font-size:30px;font-weight:800;letter-spacing:-.01em}
.stat-l{font-size:17px;color:#94a3b8;font-weight:600;letter-spacing:0;font-variant-numeric:tabular-nums}
.prize{font-size:36px;font-weight:800;color:#22c55e;min-width:120px;text-align:right}
.foot{display:flex;align-items:center;justify-content:center;gap:24px;margin-top:38px}
.byline{display:inline-flex;align-items:center;gap:.4em;font-weight:700;font-size:28px;color:#fff;opacity:.92}
.byline img{height:1em;width:1em}
.sep{width:1px;height:34px;background:rgba(255,255,255,.2)}
.note{font-size:24px;color:#cbd5e1;font-weight:500}
`;

const rows = winners
  .slice(0, 3)
  .map(
    (w, i) => `<div class="row${i === 0 ? " first" : ""}">
      <span class="medal">${MEDALS[i] ?? i + 1}</span>
      <span class="who">
        <span class="name">${w.displayName}</span>
        <span class="handle">@${w.handle}</span>
      </span>
      <span class="stat">
        <span class="stat-v">${units(w.unitsNet)}</span>
        <span class="stat-l">${w.record}</span>
      </span>
      <span class="prize">${money(w.prizeCents)}</span>
    </div>`
  )
  .join("\n");

const name = `leaderboard-winners-${month}-1600x900`;
const card = `<div class="card" id="${name}" style="width:1600px;height:900px">
  <div class="inner">
    <span class="kicker">Leaderboard winners</span>
    <span class="title">${MONTH_NAME}</span>
    <div class="rows">${rows}</div>
    <div class="foot">
      <span class="byline"><img src="${dataLogo()}" alt=""/><span>Blitz<span class="green">.tips</span></span></span>
      <span class="sep"></span>
      <span class="note">$500 every month &middot; blitz.tips/leaderboard</span>
    </div>
  </div>
</div>`;

const htmlPath = join(tmpdir(), `${name}.html`);
writeFileSync(
  htmlPath,
  `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>${card}</body></html>`
);

const chromium = await loadChromium();
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM ?? undefined,
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1700, height: 1000 }, deviceScaleFactor: 2 });
await page.goto(`file://${htmlPath}`, { waitUntil: "load" });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(600);

const path = `${OUT}/${name}.png`;
await page.locator(`#${name}`).screenshot({ path });
// Downscale the 2x capture to the named size with Lanczos, as the contest
// graphics do — the default softens small type at a 2:1 reduction. Via a temp
// file: ffmpeg refuses to read and write the same path.
const staged = join(tmpdir(), `${name}-2x.png`);
renameSync(path, staged);
execFileSync("ffmpeg", [
  "-y",
  "-loglevel",
  "error",
  "-i",
  staged,
  "-vf",
  "scale=1600:900:flags=lanczos",
  "-frames:v",
  "1",
  "-update",
  "1",
  path,
]);
console.log(`public/marketing/${name}.png  1600x900`);
await browser.close();
