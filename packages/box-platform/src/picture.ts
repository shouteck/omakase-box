// The picture a bounty's GitHub issue shows: one SVG per listed bounty, <id>.svg in R2, at
// https://pictures.omakasebox.dev/<id>.svg. It says the reward and the state, and is made again when a `picture` line says
// so (to-do.ts). Opening the issue runs none of this code, and making a picture reads nothing of GitHub.
import { DUE, ENDED, MARKED, sideState } from '../components/side-state.js';
import type { Env } from './github.js';
import { FROM_LISTED, paymentsOf, stateOf } from './query.js';
import { unlisted } from './refresh.js';
import { log } from './store.js';
import { pictureLinesDone, takePictureLines } from './to-do.js';

/** The part of an R2 bucket used here. */
export interface Bucket {
  put(key: string, value: string, options: { httpMetadata: { contentType: string; cacheControl: string } }): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}

export type PictureState = 'Open' | 'Accepted' | 'Paid' | 'Closed';
/** The width of each state's word, and the colour of its dot. */
const STATES: Record<PictureState, readonly [number, string]> = { Open: [34, '#8fd3a5'], Accepted: [60, '#9dbfec'], Paid: [28, '#8fd3a5'], Closed: [43, '#8b8a83'] };
/** To one decimal, so a sum prints as it is written. */
const tenth = (value: number): number => Math.round(value * 10) / 10;

export function pictureOf(amount: number, state: PictureState): string {
  const reward = `$${amount}`;
  const [word, colour] = STATES[state];
  const rewardWide = tenth(reward.length * 9.6);
  const dot = tenth(149 + rewardWide + 16);
  const wordAt = tenth(dot + 10);
  const width = Math.ceil(tenth(wordAt + word + 12));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="32" viewBox="0 0 ${width} 32" role="img" aria-label="Omakase Box, ${reward}, ${state}">`
    + `<rect x=".5" y=".5" width="${width - 1}" height="31" rx="8" fill="#1b1b18" stroke="#45443f"/>`
    + '<g transform="translate(11 6) scale(.8)" fill="none"><path d="M4.5 10v9.5h15V10" stroke="#f1f0ec" stroke-width="2" stroke-linecap="square"/><rect x="9" y="3.5" width="6" height="6" fill="#f1f0ec"/></g>'
    + `<g font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif" font-size="13">`
    + '<text x="37" y="20.5" fill="#f1f0ec" textLength="86" lengthAdjust="spacingAndGlyphs" font-weight="500">Omakase Box</text><path d="M136 8v16" stroke="#45443f"/>'
    + `<text x="149" y="21" fill="#fff" font-size="15" font-weight="700" textLength="${rewardWide}" lengthAdjust="spacingAndGlyphs">${reward}</text>`
    + `<circle cx="${dot}" cy="16" r="3.5" fill="${colour}"/>`
    + `<text x="${wordAt}" y="20.5" fill="#c9c8c1" textLength="${word}" lengthAdjust="spacingAndGlyphs">${state}</text></g></svg>`;
}

type Row = { id: string; title: string; repository: string; amount: number; poster: string; poster_id: number | null; issue_state: string };

/**
 * The picture of each of these bounties that is on the website, by the functions that decide the bounty page's words
 * (stateOf, paymentOf, sideState). A marked or confirmed payment is Paid; an accepted or owed one that is not paid,
 * a disputed one among them, is Accepted.
 */
async function picturesOf(env: Env, ids: readonly string[]): Promise<Map<string, string>> {
  const { results } = await env.DB.prepare(`SELECT b.id, b.title, b.repository, b.amount, b.poster, b.poster_id, b.issue_state ${FROM_LISTED} WHERE b.id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids)).all<Row>();
  const rows = results.filter(row => row.amount > 0 && !unlisted(env, row.repository));
  const payments = await paymentsOf(env.DB, rows);
  return new Map(rows.map(row => {
    const { input, payment } = payments.get(row.id)!;
    const accepted = input.accepted == null ? null : { pull_number: input.accepted.number };
    // Which pull requests are open does not change a picture: open and solutions waiting are both Open.
    const state = stateOf(row.issue_state, [], accepted);
    const { kind } = sideState({ payment }, { accepted: accepted === null ? null : { pull_request: accepted.pull_number } }, row.amount, state);
    const shown: PictureState = kind === 'paid' || kind === 'confirmed' || MARKED.includes(kind) ? 'Paid'
      : state === 'accepted' || DUE.includes(kind) || ENDED[kind] !== undefined ? 'Accepted'
        : state === 'closed-none' ? 'Closed' : 'Open';
    return [row.id, pictureOf(row.amount, shown)];
  }));
}

/**
 * Saves the pictures of the due lines, or of `only`'s. A bounty no longer on the website has its file deleted. A save
 * that fails leaves its line due again.
 */
export async function makePictures(env: Env, only?: string): Promise<void> {
  const bucket = env.PICTURES;
  if (bucket === undefined) return;
  const now = env.now?.() ?? Date.now();
  const held = await takePictureLines(env.DB, now, only);
  if (held.length === 0) return;
  const pictures = await picturesOf(env, held);
  const saved: string[] = [];
  for (const id of held) {
    const picture = pictures.get(id);
    try {
      if (picture === undefined) await bucket.delete(`${id}.svg`);
      else await bucket.put(`${id}.svg`, picture, { httpMetadata: { contentType: 'image/svg+xml', cacheControl: 'no-cache' } });
      saved.push(id);
    } catch { /* logged below; the line stays */ }
  }
  await env.DB.batch(pictureLinesDone(env.DB, held, saved, now, env.now?.() ?? Date.now()));
  if (saved.length < held.length) await log(env.DB, now, 'picture-not-saved', null);
}
