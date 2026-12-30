// GW1: `post` adds the project's webhook and `close` removes it with the last open bounty. The website's address must be
// https, which no stand-in website has, so the three calls of the website are answered here in the test's own process.
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptBounty, closeBounty, forgetRecord, lookBounty, postBounty, postDocument } from '../../../packages/box-bounty/index.js';
import { scratchHomePerTest } from './scratch-home.js';
import { useGitHubTransportForTests } from '../../../packages/box-bounty/gh.js';
import { answerGhInProcess, fixture, STANDIN, unpostedFixture, type GithubFixture } from './github-fixture.js';
import { inProcessGh } from './gh-inprocess.js';
import { git } from './support.js';

const site = vi.hoisted(() => ({ address: '' }));
vi.mock('../../../packages/box-bounty/board.js', async original => ({
  ...await original<typeof import('../../../packages/box-bounty/board.js')>(),
  boardAddress: () => site.address,
  refuseUnlessAllowed: () => {},
  tellPosted: () => null,
  tellAccepted: () => ({ listed: false }),
  listedReward: () => null,
  readBountyDetail: () => ({ failed: 'Omakase Box does not list it', notListed: true }),
  websiteDown: () => false,
  websiteRecord: () => null
}));
scratchHomePerTest('gw1');
answerGhInProcess(true);

const SITE = 'https://website.test';
const HOOK = `${SITE}/api/github/webhook`;
const ADDED = 'Webhook added to owner/project: it tells Omakase Box about pull requests.';
const REMOVED = 'Webhook removed from owner/project.';
const ELSE = { id: 7, name: 'web', active: true, events: ['push'], config: { url: 'https://elsewhere.test/hook' } };
beforeEach(() => { site.address = SITE; });

const post = (g: GithubFixture, text = 'Repair app\n\nRepair the app.\n') => {
  writeFileSync(join(g.repo, 'TASK.md'), text);
  const result = postBounty({ root: g.repo, taskPath: join(g.repo, 'TASK.md'), reward: '5' });
  if (result.outcome === 'already-open') throw new Error('already open');
  return result;
};
const hooks = (g: GithubFixture) => g.state().hooks ?? [];
const hookCalls = (g: GithubFixture) => g.state().calls.filter(args => args.some(arg => arg.includes('/hooks')));

describe('post adds the webhook', { timeout: 180000 }, () => {
  it('once: a JSON pull_request hook to the website, and a second post adds none', () => unpostedFixture(g => {
    const first = post(g);
    expect(first.webhook).toEqual({ has: true, line: ADDED });
    expect(hooks(g)).toEqual([{ id: 1, name: 'web', active: true, events: ['pull_request'], config: { url: HOOK, content_type: 'json' } }]);
    expect(postDocument(first, [], [])['webhook']).toBe(true);
    expect(post(g, 'Another task\n\nDo another thing.\n').webhook).toEqual({ has: true, line: null });
    expect(hooks(g)).toHaveLength(1);
  }));

  it('also when it finishes a stopped post', () => unpostedFixture(g => {
    g.update({ loseIssueResponse: true });
    expect(() => post(g)).toThrow();
    const finished = post(g);
    expect(finished.outcome).toBe('finished');
    expect(finished.webhook).toEqual({ has: true, line: ADDED });
  }));

  it('leaves one that is switched off as it is, and someone else\'s untouched', () => unpostedFixture(g => {
    const off = { id: 3, name: 'web', active: false, events: ['push'], config: { url: HOOK } };
    g.update({ hooks: [ELSE, off] });
    expect(post(g).webhook).toEqual({ has: true, line: null });
    expect(hooks(g)).toEqual([ELSE, off]);
  }));

  it.each([
    ['no admin of the project', { hooksDenied: true }],
    ['gh fails on the list', { fail: '/hooks' }],
    ['gh fails on the create', { fail: '/hooks', failWritesOnly: true }]
  ])('%s: the post is complete, with no line, and `webhook` is false', (_name, change) => unpostedFixture(g => {
    g.update(change);
    const result = post(g);
    expect(result.outcome).toBe('posted');
    expect(result.webhook).toEqual({ has: false, line: null });
    expect(postDocument(result, [], [])['webhook']).toBe(false);
    expect(hooks(g)).toEqual([]);
  }));

  it.each([['an http address', 'http://127.0.0.1:9'], ['no website', '']])('%s: nothing about webhooks is read or said', (_name, address) => unpostedFixture(g => {
    site.address = address;
    const result = post(g);
    expect(result.webhook).toBeNull();
    expect(postDocument(result, [], [])).not.toHaveProperty('webhook');
    expect(closeBounty(g.repo, result.record.id).lines.join('\n')).not.toContain('Webhook');
    expect(hookCalls(g)).toEqual([]);
  }));
});

describe('close removes it with the last open bounty', { timeout: 180000 }, () => {
  it('keeps it while another poster\'s bounty is open', () => unpostedFixture(g => {
    const { record } = post(g);
    g.update({ issues: [...g.state().issues, { number: 90, html_url: 'https://github.com/owner/project/issues/90', title: 'Theirs', body: '', state: 'open', labels: [{ name: 'box-bounty' }], user: { login: 'other' } }] });
    expect(closeBounty(g.repo, record.id).lines.join('\n')).not.toContain('Webhook');
    expect(hooks(g)).toHaveLength(1);
  }));

  it('removes its own on the last close and no other; closing again says nothing', () => unpostedFixture(g => {
    g.update({ hooks: [ELSE] });
    const { record } = post(g);
    expect(closeBounty(g.repo, record.id).lines.at(-1)).toBe(REMOVED);
    expect(hooks(g)).toEqual([ELSE]);
    const again = closeBounty(g.repo, record.id);
    expect(again.outcome).toBe('already-closed');
    expect(again.lines.join('\n')).not.toContain('Webhook');
  }));

  it.each([
    ['the delete is refused', { fail: '/hooks/' }],
    ['the list of issues cannot be read', { fail: 'labels=box-bounty' }]
  ])('%s: closed, with no line; the next close removes it', (_name, change) => unpostedFixture(g => {
    const { record } = post(g);
    g.update(change);
    const first = closeBounty(g.repo, record.id);
    expect(first.outcome).toBe('closed');
    expect(first.lines.join('\n')).not.toContain('Webhook');
    expect(hooks(g)).toHaveLength(1);
    g.update({ fail: undefined });
    expect(closeBounty(g.repo, record.id).lines.at(-1)).toBe(REMOVED);
    expect(hooks(g)).toEqual([]);
  }));

  it('a close that is done stays done when GitHub cannot be read afterwards', () => fixture(g => {
    g.update({ hooks: [{ id: 2, config: { url: HOOK } }] });
    // No record here, as in another copy of the project: the close reads the bounty from GitHub.
    forgetRecord(g.repo, g.id);
    const gh = inProcessGh(STANDIN);
    const gone = () => g.state().issues[0]!.state === 'closed' && git(g.repo, ['ls-remote', g.bare, `refs/heads/box-bounty/${g.id}`]) === '';
    let failed = 0;
    useGitHubTransportForTests((root, args) => {
      if (!gone()) return gh(root, args);
      failed += 1;
      return { status: 1, stdout: '', stderr: 'error connecting to api.github.com' };
    });
    const result = closeBounty(g.repo, g.id);
    expect(result.outcome).toBe('closed');
    expect(result.lines).toEqual([`Closed: ${g.id}. Nothing was accepted.`]);
    expect(failed).toBeGreaterThan(0);
    expect(hooks(g)).toHaveLength(1);
  }));

  it('also when a solution was accepted', () => fixture(g => {
    g.update({ hooks: [{ id: 2, config: { url: HOOK } }] });
    const sha = g.pr('solver');
    lookBounty(g.repo, g.id, 1);
    acceptBounty(g.repo, g.id, 1, sha);
    const result = closeBounty(g.repo, g.id);
    expect(result.outcome).toBe('accepted');
    expect(result.lines.at(-1)).toBe(REMOVED);
    expect(hooks(g)).toEqual([]);
  }));
});
