// POST /api/github/webhook: what a project's webhook says about pull requests (`post` adds it). A message is only a reason
// to look. Nothing in it is stored or believed, so there is no secret and no signature, as with /posted and /accepted: it
// makes a bounty's reading due, which the minute run does, and sets the project's pace to ten minutes (to-do.ts), nothing
// more. GitHub is not called here.
import { json } from './accepted-call.js';
import type { Env } from './github.js';
import { messagesKey, readLineOnMessage } from './to-do.js';

const BODY_MAX = 1024 * 1024;
/** The pull request actions that can change what a bounty's page shows. */
const ACTIONS = new Set(['opened', 'closed', 'reopened', 'synchronize', 'ready_for_review', 'converted_to_draft', 'edited']);
const BRANCH = /^box-bounty\/(bt-[a-f\d]{12})$/;

/** The part of a message that is read; any of it may be missing or of another type. */
interface Message {
  readonly action?: unknown;
  readonly repository?: { readonly full_name?: unknown } | null;
  readonly pull_request?: { readonly base?: { readonly ref?: unknown } | null } | null;
  readonly changes?: { readonly base?: { readonly ref?: { readonly from?: unknown } | null } | null } | null;
}

/** The bounty a base branch is the branch of, if it is one. */
const bountyOf = (ref: unknown): string | undefined => typeof ref === 'string' ? BRANCH.exec(ref)?.[1] : undefined;

export async function githubMessage(request: Request, env: Env, now: number): Promise<Response> {
  const tooLarge = (): Response => json(413, { error: 'At most 1 MB. Nothing changed.' });
  if (Number(request.headers.get('content-length')) > BODY_MAX) return tooLarge();
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > BODY_MAX) return tooLarge();
  let message: Message | null;
  try { message = JSON.parse(new TextDecoder().decode(bytes)) as Message | null; } catch { return json(400, { error: 'Send JSON. Nothing changed.' }); }
  const event = request.headers.get('x-github-event');
  const repository = message?.repository?.full_name;
  if ((event === 'ping' || event === 'pull_request') && typeof repository === 'string') {
    const named = event === 'pull_request' && typeof message!.action === 'string' && ACTIONS.has(message!.action)
      ? [bountyOf(message!.pull_request?.base?.ref), message!.action === 'edited' ? bountyOf(message!.changes?.base?.ref?.from) : undefined]
      : [];
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO meta (key, value) SELECT ?, ? FROM repositories WHERE name = ?').bind(messagesKey(repository), String(now), repository),
      ...[...new Set(named)].flatMap(id => id === undefined ? [] : [readLineOnMessage(env.DB, id, repository, now)])
    ]);
  }
  return json(202, {});
}
