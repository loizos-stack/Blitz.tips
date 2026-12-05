import "server-only";
import { escapeHtml } from "@/lib/email-template";
import { siteUrl } from "@/lib/site";
import { formatCents } from "@/lib/utils";
import { MIN_SETTLED_PICKS, PRIZE_CENTS, PRIZE_POOL_CENTS, monthWindow } from "@/lib/monthly-prizes";
import type { RecordedAward } from "@/lib/monthly-prizes";

/**
 * The monthly leaderboard email: last month's winners, and the new board.
 *
 * One template for both halves because they are one announcement — a month
 * ended and another began on the same day, and splitting them would send two
 * emails about the same event.
 *
 * Returns body HTML only, never a whole document. Every sender here wraps its
 * content in emailWrapper(), which supplies the logo header, the card and the
 * per-recipient unsubscribe footer; a complete document handed to it renders
 * nested inside one, with two logos and two footers.
 *
 * Figures come from monthly-prizes rather than being written into the copy, so
 * a change to the prize split or the eligibility floor cannot leave the email
 * contradicting the site.
 *
 * Money stays in the currency the prize is paid in. The site converts prices
 * for display, but a converted prize would misstate what a winner receives,
 * and an email cannot re-render when the reader changes their preference.
 */

const GREEN = "#16a34a";
const INK = "#13161c";
const BODY = "#4b5563";
const RULE = "#f3f4f6";

const MEDALS = ["&#127942;", "&#129352;", "&#129353;"] as const;

/**
 * "December", not "December 2026".
 *
 * monthLabel carries the year because it titles pages that can be read at any
 * time. This email lands within a day or two of the month it is about, where
 * the year is noise — "and the December 2026 board is live" reads like a
 * database field, not a sentence.
 */
function shortMonth(month: string): string {
  return monthWindow(month).start.toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
}

export interface LeaderboardEmail {
  subject: string;
  preheader: string;
  bodyHtml: string;
}

/**
 * @param board   The month whose board is now running, e.g. "2026-12".
 * @param winners The previous month's frozen top three. Empty is valid — the
 *                first prize month has no predecessor, and a month nobody
 *                qualified in has no winners — and the email then announces
 *                the new board alone rather than printing an empty podium.
 */
export function leaderboardEmail({
  board,
  previous,
  winners,
}: {
  board: string;
  previous: string;
  winners: RecordedAward[];
}): LeaderboardEmail {
  const boardName = shortMonth(board);
  const prevName = shortMonth(previous);
  const pool = formatCents(PRIZE_POOL_CENTS);

  const subject = winners.length
    ? `${prevName} winners — and the ${boardName} board is live`
    : `The ${boardName} leaderboard is live — ${pool} on the board`;

  const preheader = winners.length
    ? `${winners[0]!.displayName} took ${prevName}. ${pool} is back on the board.`
    : `${pool} is back on the board. ${boardName} starts now.`;

  return { subject, preheader, bodyHtml: body({ boardName, prevName, pool, winners }) };
}

function body({
  boardName,
  prevName,
  pool,
  winners,
}: {
  boardName: string;
  prevName: string;
  pool: string;
  winners: RecordedAward[];
}): string {
  const url = siteUrl();
  // "and paid" is claimed only when every winner actually has a payment
  // recorded. RecordedAward carries paidAt precisely because settling and
  // paying are different events, and an email that announces money has been
  // sent before it has is the kind of mistake a winner notices first.
  return [
    `<h1 style="margin:0 0 6px;font-size:22px;line-height:1.3;font-weight:700;color:${INK};">The ${escapeHtml(boardName)} leaderboard is live</h1>`,
    `<p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:${BODY};">${
      winners.length
        ? `${escapeHtml(prevName)} is settled${winners.every((w) => w.paidAt) ? " and paid" : ""}. The slate is clean, and there&rsquo;s <strong style="color:${INK};">${pool}</strong> on the table again &mdash; every pick settled from today counts towards it.`
        : `There&rsquo;s <strong style="color:${INK};">${pool}</strong> on the table this month, and every pick settled from today counts towards it.`
    }</p>`,
    winners.length ? podium(prevName, winners, url) : "",
    prizeTable(boardName),
    rules(),
    cta(url, boardName),
    footerLines(),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Last month's result. Handles link to the profile, so the claim is checkable. */
function podium(prevName: string, winners: RecordedAward[], url: string): string {
  const rows = winners
    .map((w, i) => {
      const last = i === winners.length - 1;
      const edge = last ? "" : `border-bottom:1px solid ${RULE};`;
      const units = `${w.unitsNet > 0 ? "+" : ""}${w.unitsNet.toFixed(2)}u`;
      return `        <tr>
          <td style="padding:10px 0;${edge}font-size:15px;color:${INK};">
            ${MEDALS[i] ?? ""}&nbsp;
            <a href="${url}/handicappers/${encodeURIComponent(w.handle)}" style="color:${INK};text-decoration:none;font-weight:600;">${escapeHtml(w.displayName)}</a>
            <span style="color:#9ca3af;font-size:13px;">&nbsp;${escapeHtml(units)} &middot; ${escapeHtml(w.record)}</span>
          </td>
          <td align="right" style="padding:10px 0;${edge}font-size:15px;font-weight:700;color:${GREEN};white-space:nowrap;">${formatCents(w.prizeCents)}</td>
        </tr>`;
    })
    .join("\n");

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
  <tr>
    <td style="padding:12px 16px;background-color:#f9fafb;border-bottom:1px solid #e5e7eb;font-size:12px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#6b7280;">
      ${escapeHtml(prevName)} winners
    </td>
  </tr>
  <tr>
    <td style="padding:4px 16px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
${rows}
      </table>
    </td>
  </tr>
</table>`;
}

function prizeTable(boardName: string): string {
  const places = ["1st place", "2nd place", "3rd place"];
  const rows = PRIZE_CENTS.map((cents, i) => {
    const last = i === PRIZE_CENTS.length - 1;
    const edge = last ? "" : `border-bottom:1px solid ${RULE};`;
    return `        <tr>
          <td style="padding:8px 0;${edge}font-size:15px;color:${INK};">${MEDALS[i] ?? ""}&nbsp; ${places[i] ?? `${i + 1}th place`}</td>
          <td align="right" style="padding:8px 0;${edge}font-size:15px;font-weight:700;color:${GREEN};">${formatCents(cents)}</td>
        </tr>`;
  }).join("\n");

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
  <tr>
    <td style="padding:12px 16px;background-color:#f9fafb;border-bottom:1px solid #e5e7eb;font-size:12px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#6b7280;">
      ${escapeHtml(boardName)} prize pool
    </td>
  </tr>
  <tr>
    <td style="padding:4px 16px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
${rows}
      </table>
    </td>
  </tr>
</table>`;
}

function rules(): string {
  const items: [string, string][] = [
    ["Net units, not ROI.", "Three lucky longshots won&rsquo;t do it &mdash; the board rewards being right repeatedly."],
    [
      `${MIN_SETTLED_PICKS} settled picks minimum.`,
      `Two or three a week clears it. Below ${MIN_SETTLED_PICKS} you still appear, just greyed out.`,
    ],
    ["A pick counts for the month it&rsquo;s graded in", "&mdash; not the month it was posted."],
  ];
  const rows = items
    .map(
      ([lead, rest], i) => `  <tr>
    <td valign="top" style="padding:0 8px ${i === items.length - 1 ? "0" : "10px"} 0;font-size:15px;line-height:1.6;color:${GREEN};">&#10003;</td>
    <td style="padding:0 0 ${i === items.length - 1 ? "0" : "10px"};font-size:15px;line-height:1.6;color:${BODY};">
      <strong style="color:${INK};">${lead}</strong> ${rest}
    </td>
  </tr>`
    )
    .join("\n");

  return `<h2 style="margin:0 0 8px;font-size:16px;line-height:1.4;font-weight:700;color:${INK};">How the board is won</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
${rows}
</table>`;
}

function cta(url: string, boardName: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
  <tr>
    <td>
      <a href="${url}/leaderboard" style="display:inline-block;background:${GREEN};color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;line-height:1;padding:13px 28px;border-radius:999px;">See the ${escapeHtml(boardName)} board</a>
    </td>
  </tr>
</table>`;
}

/** Speaks to both halves of the list, because this goes to everyone. */
function footerLines(): string {
  return `<p style="margin:0 0 6px;font-size:14px;line-height:1.6;color:${BODY};">
  <strong style="color:${INK};">Selling tips?</strong> Every pick you post and settle this month is on the board. It starts today, so an early run is worth more than a late one.
</p>
<p style="margin:0;font-size:14px;line-height:1.6;color:${BODY};">
  <strong style="color:${INK};">Buying tips?</strong> The board is the fastest way to see who is actually in form right now &mdash; every record on it is public and unedited.
</p>`;
}
