// POST /api/bounties/<id>/changed, no body: the tool saying something of a bounty changed on GitHub. There is no sign-in and
// nothing in the call is believed: the website reads the issue and the pull requests from GitHub now, by the code the minute
// run uses (refresh.ts). No reward, acceptance or payment is touched; an accept comment is the minute run's to find. What
// this call cannot finish, the next run does: the bounty's read is made due.
import { json, mayRead } from './accepted-call.js';
import { notOnBoard } from './feed.js';
import { BudgetSpent, type Env, GitHub, GitHubUnavailable } from './github.js';
import { makePictures } from './picture.js';
import { FROM_LISTED } from './query.js';
import { readChanged, unlisted } from './refresh.js';
import { log } from './store.js';
import { readLineNow } from './to-do.js';

/** The issue and one page of pull requests, with one to spare. */
const READS = 3;
/** Readings in a minute for the whole site, counted apart from the other calls'. */
const PER_MINUTE = 10;
/** One row: the readings of the last minute, as [bounty id, time]; never more than PER_MINUTE of them. */
export const CHANGED_CALLS_KEY = 'changed_calls';

const ID = /^bt-[a-f\d]{12}$/;

interface Held { readonly repository: string; readonly issue_number: number; readonly issue_state: string }

export async function changedCall(env: Env, id: string, now: number): Promise<Response> {
  if (!ID.test(id)) return json(400, { error: 'Send the id of a bounty. Nothing changed.' });
  const held = await env.DB.prepare(`SELECT b.repository, b.issue_number, b.issue_state ${FROM_LISTED} WHERE b.id = ?`).bind(id).first<Held>();
  if (held === null || unlisted(env, held.repository)) return notOnBoard(env, id);
  const later = async (): Promise<Response> => {
    await env.DB.batch([readLineNow(env.DB, id, held.repository, Number.MAX_SAFE_INTEGER, now)]);
    return json(202, {});
  };
  if (!await mayRead(env.DB, CHANGED_CALLS_KEY, PER_MINUTE, id, now)) return later();
  const github = new GitHub({ ...env, tickReads: READS }, true);
  try {
    if (!await readChanged(env, github, id, held, now)) return later();
  } catch (error) {
    if (error instanceof BudgetSpent || error instanceof GitHubUnavailable) return later();
    throw error;
  } finally {
    await github.settle();
  }
  // As after a listing (posted-call.ts): a picture that is due is made now, and one that fails stays for the run.
  await makePictures(env, id).catch(() => log(env.DB, now, 'picture-not-saved', null));
  return json(200, {});
}
