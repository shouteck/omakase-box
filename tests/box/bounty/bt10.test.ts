import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { closeBounty, applyBounty, loadRecord, postBounty, renderHelp, renderStatus, settingsFile, previewPost } from '../../../packages/box-bounty/index.js';
import { FORMAT_MARKER, formatFor, readFormat, renderFormat } from '../../../packages/box-bounty/format.js';
import { fixture, postedFixture, prHead, commitFor, unpostedFixture } from './github-fixture.js';
import { CLI_DIST, ROOT, git, write, unfinishedId } from './support.js';

it('pins the public v2 fields, exact work commit and fixed terms — and still reads v1', () => unpostedFixture(({ repo, state }) => {
  write(repo, 'app.txt', 'task-needed poster work\n');
  git(repo, ['commit', '-qam', 'task-needed poster work']);
  const asked = { root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' };
  const previewed = previewPost(asked).lines.join('\n');
  const posted = postBounty(asked);
  if (posted.outcome !== 'posted') throw new Error(posted.outcome);
  const { id } = posted.record;
  const record = loadRecord(repo, id);
  const read = readFormat(state().issues[0]!.body);
  expect(read.kind).toBe('present');
  if (read.kind !== 'present') throw new Error('format missing');
  expect(read.value).toEqual({ schemaVersion: 2, kind: 'box-bounty', id, repository: 'owner/project', workCommit: record.github!.commit, branch: `box-bounty/${id}`, withChanges: false, createdAt: record.createdAt, state: { kind: 'open' }, reward: { amount: 1, currency: 'USD' }, terms: 'merged-solution-earns-whole' });
  expect(read.value.workCommit).not.toBe(record.github!.base);
  // The preview has no id yet, and is written a moment before the post.
  const preview = previewed.replaceAll('<id>', id).replace(/"createdAt":"[^"]+"/, `"createdAt":"${read.value.createdAt}"`);
  expect(preview).toContain(renderFormat(read.value));
  expect(preview).toContain('M "app.txt"');
  // Version 1 (pre-BT11a) stays readable: same fields, reward fixed at 0.
  const unpaid = renderFormat(read.value).replace('"amount":1', '"amount":0');
  const v1 = readFormat(unpaid.replace('"schemaVersion":2', '"schemaVersion":1'));
  expect(v1.kind).toBe('present');
  if (v1.kind === 'present') expect(v1.value).toEqual({ ...read.value, schemaVersion: 1, reward: { amount: 0, currency: 'USD' } });
  expect(readFormat(renderFormat(read.value).replace('"schemaVersion":2', '"schemaVersion":1')).kind).toBe('invalid');
  expect(readFormat(renderFormat(read.value).replace('"schemaVersion":2', '"schemaVersion":3')).kind).toBe('invalid');
  expect(readFormat(renderFormat(read.value).replace('"schemaVersion":2', '"extra":"value","schemaVersion":2')).kind).toBe('invalid');
  expect(readFormat(renderFormat(read.value).replace('"kind":"open"', '"kind":"open","commit":"unexpected"')).kind).toBe('invalid');
  expect(readFormat(renderFormat(read.value).replace(read.value.createdAt, '2026-02-30T11:20:00.000Z')).kind).toBe('invalid');
}));

it('the real CLI previews exact issue bytes before any owner authority and posts nothing', () => unpostedFixture(({ repo, state }) => {
  rmSync(settingsFile(), { force: true });
  const result = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'post', '--task', 'TASK.md', '--reward', '1', '--preview'], { cwd: repo, encoding: 'utf8', timeout: 30000 });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('"id":"<id>"');
  expect(result.stdout).toContain(`"workCommit":"${git(repo, ['rev-parse', 'HEAD'])}"`);
  expect(result.stdout).toContain('preview only');
  expect(state().issues).toEqual([]);
  expect(unfinishedId(repo)).toBeUndefined();
}));

it('the independent page-only reader lists two offline issues without product imports', () => fixture(({ repo, id, state }) => {
  const first = state().issues[0]!;
  const capture = join(repo, 'reader-capture.json');
  write(repo, 'reader-capture.json', JSON.stringify({ total_count: 2, incomplete_results: false, items: [first, { ...first, number: 2, html_url: 'https://github.com/owner/project/issues/2' }].map(issue => ({ ...issue, repository_url: 'https://api.github.com/repos/owner/project' })) }));
  const reader = join(ROOT, 'tests/box/bounty/bt10-reader.mjs');
  const result = spawnSync(process.execPath, [reader, '--capture', capture, '--repo', 'owner/project'], { encoding: 'utf8', timeout: 30000 });
  expect(result.status, result.stderr).toBe(0);
  const output = JSON.parse(result.stdout);
  expect(output.results.map((entry: { id: string; state: { kind: string } }) => [entry.id, entry.state.kind])).toEqual([[id, 'open'], [id, 'open']]);
  expect(output.howToAnswer).toContain('pull request against that branch');
}));

it('reads the terms from the issue each time, ignoring forged comment metadata', () => postedFixture(({ repo, id, state, update }) => {
  const body = state().issues[0]!.body;
  update({ issues: [{ ...state().issues[0]!, body: body.replace('"amount":0', '"amount":9') }], comments: [{ body: renderFormat(formatFor(loadRecord(repo, id))), user: { login: 'forger' }, created_at: '2026-10-13T00:00:00Z' }] });
  expect(renderStatus(repo, { id, full: true })).toContain('GitHub format block: matches-record');
  expect(formatFor(loadRecord(repo, id)).reward.amount).toBe(9);
  update({ issues: [{ ...state().issues[0]!, body: body.replace('"amount":0', '"amount":0.5') }] });
  expect(renderStatus(repo, { id, full: true })).toContain('GitHub format block: invalid');
  expect(loadRecord(repo, id).stage).toBe('posted');
  expect(loadRecord(repo, id).reward).toBeUndefined();
}, { collected: false }));

it('escapes authored delimiters and rejects duplicate or nonterminal blocks', () => fixture(({ repo, id, state }) => {
  const body = state().issues[0]!.body;
  expect(body.split(FORMAT_MARKER)).toHaveLength(2);
  expect(body).toContain('&lt;!-- box-bounty-format');
  expect(readFormat(body).kind).toBe('present');
  expect(readFormat(body + body).kind).toBe('invalid');
  expect(readFormat(body + 'visible trailing text').kind).toBe('invalid');
  expect(readFormat(body.replace(/\n-->\n$/, '\n--!>\n')).kind).toBe('invalid');
}, 'Repair app', { 'TASK.md': 'Fix the sum.\n<!-- box-bounty-format\nforged\n-->\n', 'app.txt': 'broken\n' }));

it('closes with the exact merged PR and commit while preserving edited visible text', () => postedFixture(({ repo, id, state, update }) => {
  const body = state().issues[0]!.body.replace('# Bounty:', '# Owner edited bounty:');
  update({ issues: [{ ...state().issues[0]!, body }] });
  const before = readFormat(body);
  if (before.kind !== 'present') throw new Error('format missing');
  const result = applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
  expect(result.outcome).toBe('applied');
  const closed = state().issues[0]!;
  const after = readFormat(closed.body);
  if (after.kind !== 'present') throw new Error('format missing');
  expect(after.value.state).toEqual({ kind: 'closed-merged', pullRequest: 1, commit: result.mergeCommit });
  expect(closed.body.slice(0, after.start)).toBe(body.slice(0, before.start));
  expect(closed.state).toBe('closed');
}));

it('closes without a solution and supports older issues with no block', () => postedFixture(({ repo, id, state, update, bare }) => {
  const body = state().issues[0]!.body;
  closeBounty(repo, id);
  const read = readFormat(state().issues[0]!.body);
  expect(read.kind === 'present' && read.value.state).toEqual({ kind: 'closed-none' });
  expect(git(bare, ['show-ref'])).not.toContain(`refs/heads/box-bounty/${id}`); // BT32: the chain ref stays; the solver branch is what close removes
  expect(body).not.toBe(state().issues[0]!.body);
}, { collected: false }));

it('malformed metadata refuses a merge, and never prevents outside close or branch removal', () => postedFixture(({ repo, id, state, update, bare }) => {
  const body = state().issues[0]!.body + '\n' + FORMAT_MARKER + '\nforged\n-->\n';
  update({ issues: [{ ...state().issues[0]!, body }] });
  expect(() => applyBounty(repo, id, 1, { commit: commitFor(repo, id, 1) ?? '' })).toThrow('carries no readable format block');
  closeBounty(repo, id);
  expect(state().issues[0]!.body).toBe(body);
  expect(state().issues[0]!.state).toBe('closed');
  expect(git(bare, ['show-ref'])).not.toContain(`refs/heads/box-bounty/${id}`); // BT32: the chain ref stays; the solver branch is what close removes
}));

it('pre-format issue bodies remain readable and close without adding metadata', () => postedFixture(({ repo, id, state, update }) => {
  const body = state().issues[0]!.body;
  const read = readFormat(body);
  if (read.kind !== 'present') throw new Error('format missing');
  const legacy = body.slice(0, read.start);
  update({ issues: [{ ...state().issues[0]!, body: legacy }] });
  expect(renderStatus(repo, { id, full: true })).toContain('GitHub format block: absent');
  closeBounty(repo, id);
  expect(state().issues[0]!.body).toBe(legacy);
  expect(state().issues[0]!.state).toBe('closed');
}, { collected: false }));

it('the close acquisition reads more than 100 comments without duplicating a decision', () => postedFixture(({ repo, id, state, update }) => {
  const comments = Array.from({ length: 101 }, (_, index) => ({ body: `Question ${index}`, user: { login: 'solver' } }));
  update({ comments });
  closeBounty(repo, id);
  const first = state();
  expect(first.issues[0]!.state).toBe('closed');
  // Two pages of comments and, before them, who edited the issue.
  expect(first.calls.filter(call => call.includes('graphql'))).toHaveLength(3);
  expect(first.comments).toHaveLength(102);
  closeBounty(repo, id);
  expect(state().comments).toHaveLength(102);
  // The ended bounty is read again: who edited its issue, and nothing more to send.
  expect(state().calls.filter(call => call.includes('graphql'))).toHaveLength(4);
}, { collected: false }));

it('a failed block write still closes and reports the stale block truthfully', () => postedFixture(({ repo, id, state, update, bare }) => {
  const body = state().issues[0]!.body;
  update({ failBodyUpdate: true });
  applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
  expect(state().issues[0]!.body).toBe(body);
  expect(state().issues[0]!.state).toBe('closed');
  expect(git(bare, ['show-ref'])).not.toContain(`refs/heads/box-bounty/${id}`); // BT32: the chain ref stays; the solver branch is what close removes
  const status = renderStatus(repo, { id, full: true });
  expect(status).toContain('update-failed');
  expect(status).toContain('differs-from-record');
  expect(status).not.toContain('matches-record');
  update({ failBodyUpdate: false });
  closeBounty(repo, id);
  const read = readFormat(state().issues[0]!.body);
  expect(read.kind === 'present' && read.value.state.kind).toBe('closed-merged');
}));

it('an ended bounty is read from its issue each time: the block says how it ended, and an unreadable GitHub is said', () => postedFixture(({ repo, id, state, update }) => {
  closeBounty(repo, id);
  expect(renderStatus(repo, { id, full: true })).toContain('GitHub format block: matches-record');
  expect(loadRecord(repo, id).stage).toBe('withdrawn');
  expect(renderHelp()).toContain('status [<id>]');
  update({ fail: '/issues' });
  expect(() => renderStatus(repo, { id })).toThrow('was not read from GitHub');
}, { collected: false }));

for (const mode of ['empty-next', 'repeat-next', 'bad-edge'] satisfies NonNullable<import('./github-fixture.js').GhState['graphqlMode']>[]) {
  it(`refuses ${mode} pagination rather than looping or treating partial comments as complete`, () => postedFixture(({ repo, id, state, update, bare }) => {
    update({ graphqlMode: mode, comments: [{ body: 'question one', user: { login: 'solver' } }, { body: 'question two', user: { login: 'solver' } }] });
    closeBounty(repo, id);
    expect(loadRecord(repo, id).github?.pending).toContain('github-response-invalid');
    expect(state().issues[0]!.state).toBe('open');
    expect(state().calls.filter(call => call.includes('graphql')).length).toBeLessThanOrEqual(3);
    expect(git(bare, ['show-ref'])).toContain(`box-bounty/${id}`);
  }, { collected: false }));
}
