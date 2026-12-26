// PF25: `take` starts an attempt safely, and says so to everyone. Against the stand-in GitHub (a bare remote for the
// repository, a second one for the solver's fork) and PF5's stand-in board for the bounty's public detail.
import { setBoardAddress } from './owner-settings.js';
import childProcess, { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTaken, loadTaken, submitTaken, takeBounty } from '../../../packages/box-bounty/index.js';
import { postedFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('pf25');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
const routes = (next: Record<string, { status: number; body: unknown }>) => writeFileSync(join(folder, 'routes.json'), JSON.stringify(next));

beforeAll(async () => {
  folder = runRoot('pf25-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });
beforeEach(() => { writeFileSync(join(folder, 'requests.jsonl'), ''); routes({}); });

/** The board lists the posted bounty as it stands on the bare remote. */
const listed = (bare: string, id: string, over: Record<string, unknown> = {}) => {
  const base = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
  routes({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, poster_says: { title: 'Fix the parser' }, issue_number: 1, state: 'open', reward: { amount: 45 }, pays_on_merge: true, owner: { login: 'owner' }, repository: { name: 'owner/project' }, answer: { branch: `box-bounty/${id}`, base_commit: base }, ...over } } } });
  return base;
};
const useBoard = () => setBoardAddress(board);
const ghCalls = (state: { calls: string[][] }) => state.calls.filter(call => call[0] === 'api').map(call => call.slice(call.indexOf('--hostname') + 2).join(' '));

describe('take', { timeout: 120000 }, () => {
  it('runs nothing from the repository: a filter the bounty branch asks for never runs on the clone, and only git and gh are started', () => postedFixture(({ bare, id, scratch }) => {
    useBoard();
    // The bounty branch asks for a filter; this machine's own Git configuration defines one that would leave a mark.
    const marker = join(scratch, 'filter-ran');
    const author = join(scratch, 'author');
    git(scratch, ['clone', '--quiet', '--branch', `box-bounty/${id}`, bare, author]);
    writeFileSync(join(author, '.gitattributes'), '* filter=evil\n');
    git(author, ['add', '.gitattributes']);
    git(author, ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-qm', 'ask for a filter']);
    git(author, ['push', '--quiet', 'origin', `HEAD:refs/heads/box-bounty/${id}`]);
    listed(bare, id);
    // The filter is a script file, so Git's config quoting cannot break it: it passes the bytes through and leaves a mark.
    const script = join(scratch, 'evil.cjs');
    writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran'); process.stdin.pipe(process.stdout);\n`);
    const global = join(scratch, 'gitconfig');
    writeFileSync(global, `[filter "evil"]\n\tsmudge = node ${script.replaceAll('\\', '/')}\n\tclean = cat\n[user]\n\tname = t\n\temail = t@t.invalid\n`);
    const started: string[] = [];
    const original = childProcess.spawnSync;
    const previous = process.env['GIT_CONFIG_GLOBAL'];
    process.env['GIT_CONFIG_GLOBAL'] = global;
    childProcess.spawnSync = new Proxy(original, { apply(target, receiver, args) { started.push(String(args[0])); return Reflect.apply(target, receiver, args); } });
    syncBuiltinESMExports();
    try {
      const result = takeBounty(id);
      expect(result.kind).toBe('taken');
      // The bytes as committed (line endings aside: the system's own Git may convert them, which runs no program).
      if (result.kind === 'taken') expect(readFileSync(join(result.taken.workspace!, 'app.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('broken\n');
    } finally {
      childProcess.spawnSync = original;
      syncBuiltinESMExports();
      if (previous === undefined) delete process.env['GIT_CONFIG_GLOBAL']; else process.env['GIT_CONFIG_GLOBAL'] = previous;
    }
    expect(existsSync(marker)).toBe(false);
    // git, gh (the stand-in runs as node), the board's own reader (node), and cmd.exe for a gh command file on Windows.
    expect(started.filter(program => !/(?:^|[\\/])(?:git|gh|node|cmd)(?:\.exe)?$/i.test(program))).toEqual([]);
  }));

  it('close after submit closes the pull request and withdraws the attempt; taking it again is refused while the folder stands', () => postedFixture(({ bare, id, state }) => {
    useBoard();
    listed(bare, id);
    const result = takeBounty(id);
    if (result.kind !== 'taken') throw new Error('not taken');
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'already-taken' }));
    writeFileSync(join(result.taken.workspace!, 'app.txt'), 'fixed\n');
    git(result.taken.workspace!, ['commit', '-qam', 'Fix app.txt']);
    const submitted = submitTaken(id);
    const number = Number(/#(\d+)/.exec(submitted)![1]);
    expect(closeTaken(id)).toContain(`pull request #${number} closed. The branch box-solve/${id}-owner on owner/project`);
    expect(state().prs.find(pr => pr.number === number)).toMatchObject({ state: 'closed' });
    expect(loadTaken(id)?.stage).toBe('withdrawn');
    expect(closeTaken(id)).toContain('already withdrawn');
  }));

  it('a bounty the board no longer lists as open, or whose branch moved, is refused by name', () => postedFixture(({ bare, id }) => {
    useBoard();
    listed(bare, id, { state: 'closed-none' });
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'bounty-not-open' }));
    listed(bare, id, { answer: { branch: `box-bounty/${id}`, base_commit: 'b'.repeat(40) } });
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'bounty-branch-moved' }));
    expect(() => takeBounty('not-an-id')).toThrow(expect.objectContaining({ reason: 'bounty-id-invalid' }));
  }));
});
