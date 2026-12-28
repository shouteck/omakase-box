// A push GitHub refuses: the remote's own reason is shown, and nothing after the push is done. The bare remote stands in
// for github.com, with a pre-receive hook that answers with GitHub's push protection text.
import { setBoardAddress } from './owner-settings.js';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BountyRefused, postBounty, submitTakenResult, takeBounty } from '../../../packages/box-bounty/index.js';
import { postedFixture, unpostedFixture } from './github-fixture.js';
import { CLI_DIST, git, runRoot, write, recordIds } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('push-refused');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;

beforeAll(async () => {
  folder = runRoot('push-refused-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

const UNBLOCK = 'https://github.com/owner/project/security/secret-scanning/unblock-secret/2VfHQrPqX8mZk1aYtB3nWcD4eEf';
const PROTECTION = [
  'error: GH013: Repository rule violations found for refs/heads/box-bounty.',
  '',
  '- GITHUB PUSH PROTECTION',
  '  —————————————————————————————————————————',
  '    Resolve the following violations before pushing again',
  '',
  '    - Push cannot contain secrets',
  '',
  '      —— GitHub Personal Access Token ——————————————————————',
  '       locations:',
  '         - commit: 8728dbe67',
  '           path: config/creds.txt:1',
  '',
  '       (?) To push, remove secret from commit(s) or follow this URL to allow the secret.',
  `       ${UNBLOCK}`,
  ''
];

/** The bare repository refuses every push, saying these lines. Returns the way to lift the refusal. */
function refusePushes(bare: string, lines: readonly string[]): () => void {
  const hook = join(bare, 'hooks', 'pre-receive');
  writeFileSync(hook, `#!/bin/sh\ncat >&2 <<'SAID'\n${lines.join('\n')}\nSAID\nexit 1\n`);
  chmodSync(hook, 0o755);
  return () => rmSync(hook);
}

function refusal(action: () => unknown): BountyRefused {
  try { action(); } catch (error) { if (error instanceof BountyRefused) return error; throw error; }
  return expect.unreachable('expected a refusal');
}

const expectGitHubsReason = (message: string): void => {
  const lines = message.split('\n').map(line => line.trimEnd());
  expect(lines).toContain('remote: error: GH013: Repository rule violations found for refs/heads/box-bounty.');
  expect(lines).toContain('remote:     - Push cannot contain secrets');
  expect(lines).toContain('remote:            path: config/creds.txt:1');
  expect(lines).toContain(`remote:        ${UNBLOCK}`);
  expect(message).toContain('next: fix what GitHub names, then run the same command again');
};

describe('a refused push', { timeout: 180000 }, () => {
  it('post shows GitHub\'s reason, publishes nothing, and the same command goes through once the cause is gone', () => unpostedFixture(({ repo, bare, state }) => {
    const lift = refusePushes(bare, PROTECTION);
    const ran = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'post', '--task', 'TASK.md', '--reward', '1'], { cwd: repo, encoding: 'utf8', env: process.env, timeout: 60000 });
    expect(ran.status, ran.stdout + ran.stderr).toBe(3);
    expect(ran.stderr).toContain('(github-push-refused)');
    expectGitHubsReason(ran.stderr);
    expect(state().issues).toEqual([]);
    expect(git(bare, ['for-each-ref', 'refs/heads/box-bounty'])).toBe('');
    expect(recordIds(repo)).toEqual([]);
    expect(git(repo, ['for-each-ref', 'refs/box-bounty'])).toBe('');
    // The fix is a new commit: the next post publishes the new HEAD.
    write(repo, 'app.txt', 'fixed up\n');
    git(repo, ['commit', '-qam', 'remove the value']);
    lift();
    const posted = postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' });
    expect(posted.outcome === 'posted' ? posted.record.github.commit : posted.outcome).toBe(git(repo, ['rev-parse', 'HEAD']));
  }));

  it('shows at most 40 lines of the remote\'s reason, with control characters escaped', () => unpostedFixture(({ repo, bare }) => {
    refusePushes(bare, [`colour \u001b[31mred`, ...Array.from({ length: 60 }, (_, n) => `line ${n}`)]);
    const { reason, message } = refusal(() => postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }));
    expect(reason).toBe('github-push-refused');
    expect(message.split('\n').filter(line => line.startsWith('remote:'))).toHaveLength(40);
    expect(message).toContain('remote: colour \\u001b[31mred');
    expect(message).not.toContain('\u001b');
  }));

  it('submit shows GitHub\'s reason and opens no pull request', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const base = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
    const bounty = { id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, pays_on_merge: true, owner: { login: 'owner' }, repository: { name: 'owner/project' },
      issue_number: 1, answer: { branch: `box-bounty/${id}`, base_commit: base } };
    writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: { bounty } } }));
    setBoardAddress(board);
    const taken = takeBounty(id);
    if (taken.kind !== 'taken') throw new Error('not taken');
    const workspace = taken.taken.workspace!;
    writeFileSync(join(workspace, 'app.txt'), 'fixed\n');
    git(workspace, ['commit', '-qam', 'Fix app.txt']);
    const prs = state().prs.length;
    refusePushes(bare, PROTECTION);
    const { reason, message } = refusal(() => submitTakenResult(id));
    expect(reason).toBe('github-push-refused');
    expectGitHubsReason(message);
    expect(state().prs).toHaveLength(prs);
    expect(git(bare, ['for-each-ref', 'refs/heads/box-solve'])).toBe('');
  }));
});
