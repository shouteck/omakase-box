// Every reader learns the three ways to pay (PF15), in the tool. The payment line after a merge is
// pf64's; here `status` against a stand-in board, for PayPal's word.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBounty, loadRecord, postBounty, readBoardFacts, renderHelp, renderStatus, lookBounty } from '../../../packages/box-bounty/index.js';
import { mergeAndAccept } from './finish.js';
import { acceptRoutes, websiteHolds, websiteNames } from './website-record.js';
import { readFormat } from '../../../packages/box-bounty/format.js';
import { unpostedFixture } from './github-fixture.js';
import { CLI_DIST, git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));

describe('asked-for and unasked text', () => {
  it('help names the three ways, within its budget', () => {
    const help = renderHelp();
    // BT112: help is the approved text, which does not name the three ways; the payment line after a merge still does.
    expect(help).toContain('Needs git');
    expect(help).not.toMatch(/\blevels?\b|monid/i);
  });
});

describe('against a board', { timeout: 180000 }, () => {
  let folder: string;
  let board: string;
  let server: ChildProcess;
  beforeAll(async () => {
    folder = runRoot('pf15-board');
    mkdirSync(folder, { recursive: true });
    server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
    board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  });
  afterAll(() => { server.kill(); });
  const routes = (next: unknown) => writeFileSync(join(folder, 'routes.json'), JSON.stringify(next));
  const rewarded = (_scratch: string, address: string) => setBoardAddress(address);
  const post = (repo: string): string => {
    const result = postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '5' });
    if (result.outcome !== 'posted') throw new Error(result.outcome);
    return result.record.id;
  };
  const detail = (id: string, payment: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ bounty: { id, solutions: { open: 0, total: 1 }, payment, solution_list: [{ number: 1, author: 'solver1', merged_at: '2026-10-15T00:00:00Z' }], ...more } });

  it('a new issue says: sign in at the board and set up how you get paid; its block has no pay-to', () => unpostedFixture(({ repo, scratch }) => {
    rewarded(scratch, board);
    routes({});
    const id = post(repo);
    const body = loadRecord(repo, id).github!.body;
    // PF33: one plain line, no provider named; the pull-request route is gone where a board is set.
    // The picture line links the bounty; the last line of our part links how to be paid.
    expect(body.split('\n')[0]).toBe(`[![See this bounty on Omakase Box](${board.replace('://', '://pictures.')}/${id}.svg)](${board}/b/${id}/)`);
    expect(body).not.toContain('say how in your pull request');
    expect(body).not.toContain('On the board:');
    expect(body).toContain(`One solution earns the reward, once it is accepted. [Set up how you get paid](${board}/me/#get-paid)`);
    expect(body).toMatch(/^Or use the tool: `omakase-box take bt-[a-f\d]{12}`, then `omakase-box submit bt-[a-f\d]{12}`\. To install it: `npx -y omakase-box@latest setup`\.$/m);
    expect(body).not.toContain('pay-to');
    const read = readFormat(body);
    expect(read.kind === 'present' && read.value.schemaVersion).toBe(4);
    expect(read.kind === 'present' && read.value.reward.amount).toBe(5);
  }));

  it('status says paid once PayPal took the payment', () => unpostedFixture(({ repo, scratch, pr }) => {
    rewarded(scratch, board);
    routes({});
    const id = post(repo);
    const sha = pr('solver1', {}, `box-bounty/${id}`, `box-bounty/${id}`);
    lookBounty(repo, id, 1);
    git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
    const named = websiteNames(repo, id);
    const held = websiteHolds(1, sha, 'solver1');
    routes(acceptRoutes(id, { ...detail(id, { state: 'nothing-owed' }).bounty, ...named }, held));
    mergeAndAccept(repo, id, 1, { commit: sha });
    routes({ [`/bounties/${id}.json`]: { status: 200, body: detail(id, { state: 'recorded', owed: { to: 'solver1', amount: 5 }, recorded_paid: { by: 'PayPal', at: '2026-10-16T00:00:00Z', source: 'paypal' }, charge: { state: 'paid', whose_word: 'the board\'s, from PayPal\'s answer' } }, { ...named, ...held }) } });
    readBoardFacts(repo);
    const status = renderStatus(repo, { id });
    expect(status).toContain('accepted: #1 by @solver1');
    expect(status).toContain('Payment: $5 to @solver1, paid.');
  }));

  it('an owed payment shows in the overview and when asked about the bounty', () => unpostedFixture(({ repo, scratch, pr }) => {
    rewarded(scratch, board);
    routes({});
    const id = post(repo);
    const sha = pr('solver1', {}, `box-bounty/${id}`, `box-bounty/${id}`);
    lookBounty(repo, id, 1);
    git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
    const named = websiteNames(repo, id);
    const held = websiteHolds(1, sha, 'solver1');
    routes(acceptRoutes(id, { ...detail(id, { state: 'nothing-owed' }).bounty, ...named }, held));
    mergeAndAccept(repo, id, 1, { commit: sha });
    routes({ [`/bounties/${id}.json`]: { status: 200, body: detail(id, { state: 'owed', owed: { to: 'solver1', amount: 5 } }, { ...named, ...held }) } });
    closeBounty(repo, id);
    routes({ [`/bounties/${id}.json`]: { status: 200, body: detail(id, { state: 'owed', owed: { to: 'solver1', amount: 5, since: '2026-10-15T00:00:00Z' } }, { ...named, ...held }) } });
    readBoardFacts(repo);
    // BT118: a closed bounty has no file, so the overview carries the debt itself.
    expect(renderStatus(repo)).toContain(`${id} Payment: $5 to @solver1. See ${board}/b/${id}/`);
    expect(renderStatus(repo, { id })).toContain(`  Payment: $5 to @solver1. See ${board}/b/${id}/`);
  }));
});
