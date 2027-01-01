// SR1: `edit`, `close` and `submit` tell the website of a change as their last step, and whatever it answers they print and
// exit the same. The commands run as built, against the stand-in GitHub and a stand-in website that records every request.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { takeBounty } from '../../../packages/box-bounty/index.js';
import { postedFixture, type GithubFixture } from './github-fixture.js';
import { scratchHome, scratchHomePerTest } from './scratch-home.js';
import { CLI_DIST, git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';
scratchHomePerTest('sr1');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
const CLOSED_PORT = 'http://127.0.0.1:9'; // the discard port: nothing answers here
let folder: string;
let board: string;
let server: ChildProcess;

beforeAll(async () => {
  folder = runRoot('sr1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

type Route = { status?: number; body?: unknown; silent?: true; drop?: true };
/** What the website does when told of a change. `down`: there is no website at the address at all. */
const ANSWERS: Record<string, Route | 'down'> = {
  'up': { status: 200, body: {} },
  'busy': { status: 202, body: {} },
  'answering 500': { status: 500, body: 'Internal Server Error' },
  'slow': { silent: true },
  'dropping the call': { drop: true },
  'down': 'down'
};

const requests = (): { method: string; path: string; body: string }[] => {
  const file = join(folder, 'requests.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
};
const told = () => requests().filter(request => request.path.endsWith('/refresh'));

function website(how: string, routes: Record<string, Route> = {}): void {
  const answer = ANSWERS[how]!;
  writeFileSync(join(folder, 'routes.json'), JSON.stringify(answer === 'down' ? routes : { ...routes, '/api/bounties/*/refresh': answer }));
  writeFileSync(join(folder, 'requests.jsonl'), '');
  setBoardAddress(answer === 'down' ? CLOSED_PORT : board);
}

/** The command as built: its exit code and both outputs, with this run's own folders named alike. */
function box(g: GithubFixture, args: string[], cwd = g.repo): { status: number | null; stdout: string; stderr: string } {
  const ran = spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 90000 });
  const alike = (text: string) => [cwd, g.repo, g.scratch].reduce((out, path) => out.replaceAll(path, '<folder>').replaceAll(path.replaceAll('\\', '/'), '<folder>'), text);
  return { status: ran.status, stdout: alike(ran.stdout), stderr: alike(ran.stderr) };
}

const CALL = (id: string) => [{ method: 'POST', path: `/api/bounties/${id}/refresh`, body: '' }];
const sent = () => told().map(({ method, path, body }) => ({ method, path, body }));

describe('edit, close and submit tell the website, and it changes nothing they say', { timeout: 300000 }, () => {
  it('edit: the same whatever the website answers; nothing is told when nothing changed', () => {
    const seen = new Map<string, unknown>();
    for (const how of Object.keys(ANSWERS)) postedFixture(g => {
      website(how);
      writeFileSync(join(g.repo, 'TASK.md'), 'Another title\n\nAnother task.\n');
      seen.set(how, box(g, ['edit', g.id, '--task', 'TASK.md', '--json']));
      expect(sent(), how).toEqual(how === 'down' ? [] : CALL(g.id));
      website(how);
      expect(box(g, ['edit', g.id, '--task', 'TASK.md']).status, how).toBe(0);
      expect(sent(), how).toEqual([]);
    });
    expect(seen.get('up')).toMatchObject({ status: 0, stderr: '' });
    for (const [how, result] of seen) expect(result, how).toEqual(seen.get('up'));
  });

  it('close: the same whatever the website answers to being told; with no website there, it refuses', () => {
    const seen = new Map<string, unknown>();
    for (const how of Object.keys(ANSWERS)) postedFixture(g => {
      website(how);
      seen.set(how, box(g, ['close', g.id]));
      expect(sent(), how).toEqual(how === 'down' ? [] : CALL(g.id));
      // Last: every other request of the command came before it.
      if (how !== 'down') expect(requests().at(-1)!.path).toBe(`/api/bounties/${g.id}/refresh`);
    });
    expect(seen.get('up')).toMatchObject({ status: 0 });
    // Only the website's record says what is accepted: with nothing at its address, the bounty is left open.
    expect(seen.get('down')).toMatchObject({ stderr: expect.stringContaining('Omakase Box could not be reached; nothing changed') });
    expect((seen.get('down') as { status: number }).status).not.toBe(0);
    for (const [how, result] of seen) if (how !== 'down') expect(result, how).toEqual(seen.get('up'));
  });

  // `submit` reads the bounty from the website first, so here only the call of the change goes unanswered.
  it('submit: the same whatever the website answers to the call', () => {
    const seen = new Map<string, unknown>();
    for (const how of Object.keys(ANSWERS).filter(name => name !== 'down')) postedFixture(g => {
      g.update({ account: 'solver' });
      const bounty = { id: g.id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' },
        issue_number: 1, answer: { branch: `box-bounty/${g.id}`, base_commit: git(g.bare, ['rev-parse', `refs/heads/box-bounty/${g.id}`]) } };
      const listed = { [`/bounties/${g.id}.json`]: { status: 200, body: { bounty } } };
      website(how, listed);
      // Each round takes the same bounty, so each has a home folder of its own.
      const restore = scratchHome('sr1-submit');
      const taken = takeBounty(g.id);
      if (taken.kind !== 'taken') throw new Error('not taken');
      writeFileSync(join(taken.workspace, 'app.txt'), 'fixed\n');
      git(taken.workspace, ['commit', '-qam', 'Fix app.txt']);
      website(how, listed);
      seen.set(how, box(g, ['submit', g.id], taken.workspace));
      expect(sent(), how).toEqual(CALL(g.id));
      expect(requests().at(-1)!.path).toBe(`/api/bounties/${g.id}/refresh`);
      restore();
    });
    expect(seen.get('up')).toMatchObject({ status: 0 });
    for (const [how, result] of seen) expect(result, how).toEqual(seen.get('up'));
  });
});
