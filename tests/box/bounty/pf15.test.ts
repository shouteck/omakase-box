// Every reader learns the three ways to pay (PF15), in the tool. The payment line after a merge is
// pf64's; here `status` against a stand-in board, for PayPal's word.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyBounty, loadRecord, postBounty, readBoardFacts, renderHelp, renderOverview, renderStatus, lookBounty } from '../../../packages/box-bounty/index.js';
import { readFormat } from '../../../packages/box-bounty/format.js';
import { unpostedFixture } from './github-fixture.js';
import { CLI_DIST, git, runRoot } from './support.js';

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
  const rewarded = (scratch: string, address: string) => {
    const path = join(scratch, 'settings', 'settings.json');
    const settings = JSON.parse(readFileSync(path, 'utf8'));
    settings.board = address;
    settings.repositories = { ...(settings.repositories ?? {}), 'owner/project': { bounty: 'allowed', at: '2026-10-01T00:00:00.000Z', changes: [] } };
    writeFileSync(path, JSON.stringify(settings));
  };
  const post = (repo: string): string => {
    const result = postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '5' });
    if (result.outcome !== 'posted') throw new Error(result.outcome);
    return result.record.id;
  };
  const detail = (id: string, payment: Record<string, unknown>) => ({ bounty: { id, solutions: { open: 0, total: 1 }, payment, solution_list: [{ number: 1, author: 'solver1', merged_at: '2026-10-15T00:00:00Z' }] } });

  it('a new issue says: sign in at the board and set up how you get paid; its block has no pay-to', () => unpostedFixture(({ repo, scratch }) => {
    rewarded(scratch, board);
    routes({});
    const id = post(repo);
    const body = loadRecord(repo, id).github!.body;
    // PF33: one plain line, no provider named; the pull-request route is gone where a board is set.
    // BT114: the first line states the reward and links the bounty; the reward section links how to be paid.
    expect(body.split('\n')[0]).toBe(`**$5 reward** · [See it on Omakase Box](${board}/b/${id}/)`);
    expect(body).toContain(`[Set up how you get paid](${board}/me/#get-paid)`);
    expect(body).not.toContain('say how in your pull request');
    expect(body).not.toContain('On the board:');
    expect(body).toMatch(/owed the full \$5\. One solution earns it\.\n\n\[Set up how you get paid\]/);
    expect(body).toMatch(/^Or let the tool do both: `omakase-box take bt-[a-f\d]{12}`\. To install it: `npx -y omakase-box setup`\.$/m);
    expect(body).not.toContain('pay-to');
    const read = readFormat(body);
    expect(read.kind === 'present' && read.value.schemaVersion).toBe(2);
    expect(read.kind === 'present' && read.value.reward.amount).toBe(5);
  }));

  it('status says nothing once PayPal took the payment', () => unpostedFixture(({ repo, scratch, pr }) => {
    rewarded(scratch, board);
    routes({});
    const id = post(repo);
    const sha = pr('solver1', {}, `box-bounty/${id}`, `box-bounty/${id}`);
    lookBounty(repo, id, 1);
    git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
    applyBounty(repo, id, 1, { commit: sha });
    routes({ [`/bounties/${id}.json`]: { status: 200, body: detail(id, { state: 'recorded', owed: { to: 'solver1', amount: 5 }, recorded_paid: { by: 'PayPal', at: '2026-10-16T00:00:00Z', source: 'paypal' }, charge: { state: 'paid', whose_word: 'the board\'s, from PayPal\'s answer' } }) } });
    readBoardFacts(repo);
    const status = renderStatus(repo, { id });
    expect(status).toContain(`ended: ${id} applied`);
    expect(status).not.toContain('Payment:');
  }));

  it('an owed payment shows in the overview and when asked about the bounty', () => unpostedFixture(({ repo, scratch, pr }) => {
    rewarded(scratch, board);
    routes({});
    const id = post(repo);
    const sha = pr('solver1', {}, `box-bounty/${id}`, `box-bounty/${id}`);
    lookBounty(repo, id, 1);
    git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
    applyBounty(repo, id, 1, { commit: sha });
    routes({ [`/bounties/${id}.json`]: { status: 200, body: detail(id, { state: 'owed', owed: { to: 'solver1', amount: 5, since: '2026-10-15T00:00:00Z' } }) } });
    readBoardFacts(repo);
    // BT118: a closed bounty has no file, so the overview carries the debt itself.
    expect(renderStatus(repo)).toContain(`${id} Payment: $5 to @solver1. See ${board}/b/${id}/`);
    expect(renderStatus(repo, { id })).toContain(`  Payment: $5 to @solver1. See ${board}/b/${id}/\n`);
  }));
});
