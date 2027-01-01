// POST /api/bounties/<id>/refresh, no body: the tool saying something of a bounty changed on GitHub. There is no sign-in and
// nothing in the call is believed: the website reads the issue and the pull requests from GitHub now, by the code the
// circle uses (refresh.ts). No reward, acceptance or payment is touched; only the accept call records an acceptance. The
// call always blanks the bounty's mark, so the circle reads it again: what it saved, or what it could not finish. 204: read
// and saved; 202: the circle will do it.
import { json, mayRead } from './accepted-call.js';
import { notOnBoard } from './feed.js';
import { problem } from './problems.js';
import { BudgetSpent, type Env, GitHub, GitHubUnavailable } from './github.js';
import { makePictures } from './picture.js';
import { FROM_LISTED } from './query.js';
import { readChanged, unlisted } from './refresh.js';
import { log } from './store.js';
import { unmarked } from './to-do.js';

/** The issue and one page of pull requests, with one to spare. */
const READS = 3;
/** Readings in a minute for the whole site, counted apart from the other calls'. */
const PER_MINUTE = 10;
/** One row: the readings of the last minute, as [bounty id, time]; never more than PER_MINUTE of them. */
export const CHANGED_CALLS_KEY = 'changed_calls';

const ID = /^bt-[a-f\d]{12}$/;

interface Held { readonly repository: string; readonly issue_number: number; readonly issue_state: string }

export async function changedCall(env: Env, id: string, now: number): Promise<Response> {
  if (!ID.test(id)) return problem('invalid-request', 'Send the id of a bounty. Nothing changed.');
  const held = await env.DB.prepare(`SELECT b.repository, b.issue_number, b.issue_state ${FROM_LISTED} WHERE b.id = ?`).bind(id).first<Held>();
  if (held === null || unlisted(env, held.repository)) return notOnBoard(env, id);
  // After the saves, never before: a circle's answer asked before this call cannot then take the blank's place.
  const unmark = () => unmarked(env.DB, id).run();
  const later = async (): Promise<Response> => {
    await unmark();
    return json(202, {});
  };
  if (await mayRead(env.DB, CHANGED_CALLS_KEY, PER_MINUTE, id, now) > 0) return later();
  const github = new GitHub({ ...env, tickReads: READS }, true);
  try {
    if (!await readChanged(env, github, id, held, now)) return later();
  } catch (error) {
    if (error instanceof BudgetSpent || error instanceof GitHubUnavailable) return later();
    throw error;
  } finally {
    await github.settle();
  }
  await unmark();
  // As after a listing (posted-call.ts): a picture that is due is made now, and one that fails stays for the run.
  await makePictures(env, id).catch(() => log(env.DB, now, 'picture-not-saved', null));
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}
