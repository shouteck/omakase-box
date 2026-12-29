import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { closeBounty, loadRecord, postBounty, renderHelp, renderStatus } from '../../../packages/box-bounty/index.js';
import { acceptOnly, mergeAndAccept } from './finish.js';
import { FORMAT_MARKER, formatFor, readFormat, renderFormat } from '../../../packages/box-bounty/format.js';
import { fixture, postedFixture, commitFor, unpostedFixture } from './github-fixture.js';
import { CLI_DIST, ROOT, git, write,  } from './support.js';

it('pins the public v4 fields and the exact work commit — and reads no other version', () => unpostedFixture(({ repo, state }) => {
  write(repo, 'app.txt', 'task-needed poster work\n');
  git(repo, ['commit', '-qam', 'task-needed poster work']);
  const asked = { root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' };
  const posted = postBounty(asked);
  if (posted.outcome !== 'posted') throw new Error(posted.outcome);
  const { id } = posted.record;
  const record = loadRecord(repo, id);
  const read = readFormat(state().issues[0]!.body);
  expect(read.kind).toBe('present');
  if (read.kind !== 'present') throw new Error('format missing');
  expect(read.value).toEqual({ schemaVersion: 4, kind: 'box-bounty', id, repository: 'owner/project', workCommit: record.github!.commit, branch: `box-bounty/${id}`, createdAt: record.createdAt, reward: { amount: 1, currency: 'USD' } });
  expect(read.value.workCommit).not.toBe(record.github!.base);
  // No other version is read, whatever the rest of the block says.
  for (const version of [1, 2, 3, 5]) expect(readFormat(renderFormat(read.value).replace('"schemaVersion":4', `"schemaVersion":${version}`)).kind, `version ${version}`).toBe('invalid');
  expect(readFormat(renderFormat(read.value).replace('"schemaVersion":4', '"extra":"value","schemaVersion":4')).kind).toBe('invalid');
  expect(readFormat(renderFormat(read.value).replace('"schemaVersion":4', '"state":{"kind":"open"},"schemaVersion":4')).kind).toBe('invalid');
  expect(readFormat(renderFormat(read.value).replace(read.value.createdAt, '2026-02-30T11:20:00.000Z')).kind).toBe('invalid');
}));

it('the independent page-only reader lists two offline issues without product imports', () => fixture(({ repo, id, state }) => {
  const first = state().issues[0]!;
  const capture = join(repo, 'reader-capture.json');
  write(repo, 'reader-capture.json', JSON.stringify({ total_count: 2, incomplete_results: false, items: [first, { ...first, number: 2, html_url: 'https://github.com/owner/project/issues/2' }].map(issue => ({ ...issue, repository_url: 'https://api.github.com/repos/owner/project' })) }));
  const reader = join(ROOT, 'tests/box/bounty/bt10-reader.mjs');
  const result = spawnSync(process.execPath, [reader, '--capture', capture, '--repo', 'owner/project'], { encoding: 'utf8', timeout: 30000 });
  expect(result.status, result.stderr).toBe(0);
  const output = JSON.parse(result.stdout);
  expect(output.results.map((entry: { id: string; state: string }) => [entry.id, entry.state])).toEqual([[id, 'open'], [id, 'open']]);
  expect(output.howToAnswer).toContain('pull request against that branch');
}));

it('reads the reward from the issue each time, ignoring forged comment metadata', () => postedFixture(({ repo, id, state, update }) => {
  const body = state().issues[0]!.body;
  update({ issues: [{ ...state().issues[0]!, body: body.replace('"amount":0', '"amount":9') }], comments: [{ body: renderFormat(formatFor(loadRecord(repo, id))), user: { login: 'forger' }, created_at: '2026-10-13T00:00:00Z' }] });
  renderStatus(repo, { id, full: true });
  expect(formatFor(loadRecord(repo, id)).reward.amount).toBe(9);
  update({ issues: [{ ...state().issues[0]!, body: body.replace('"amount":0', '"amount":0.5') }] });
  renderStatus(repo, { id, full: true });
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

it('accept leaves the issue text, edits included, exactly as it was', () => postedFixture(({ repo, id, state, update }) => {
  const body = state().issues[0]!.body.replace('# Bounty:', '# Owner edited bounty:');
  update({ issues: [{ ...state().issues[0]!, body }] });
  mergeAndAccept(repo, id, 1, { commit: commitFor(repo, id, 1) ?? '' });
  expect(state().issues[0]!.body).toBe(body);
  expect(state().issues[0]!.state).toBe('open');
  closeBounty(repo, id);
  expect(state().issues[0]!.body).toBe(body);
  expect(state().issues[0]!.state).toBe('closed');
}, { prAuthor: 'solver' }));

it('closes without a solution: the issue text stays, the branch goes', () => postedFixture(({ repo, id, state, bare }) => {
  const body = state().issues[0]!.body;
  closeBounty(repo, id);
  expect(state().issues[0]!.body).toBe(body);
  expect(state().issues[0]!.state).toBe('closed');
  expect(git(bare, ['show-ref'])).not.toContain(`refs/heads/box-bounty/${id}`); // BT32: the chain ref stays; the solver branch is what close removes
}, { collected: false }));

it('malformed metadata refuses an accept, and never prevents outside close or branch removal', () => postedFixture(({ repo, id, state, update, bare }) => {
  const body = state().issues[0]!.body + '\n' + FORMAT_MARKER + '\nforged\n-->\n';
  update({ issues: [{ ...state().issues[0]!, body }] });
  expect(() => acceptOnly(repo, id, 1, { commit: commitFor(repo, id, 1) ?? '' })).toThrow('carries no readable format block');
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
  renderStatus(repo, { id, full: true });
  closeBounty(repo, id);
  expect(state().issues[0]!.body).toBe(legacy);
  expect(state().issues[0]!.state).toBe('closed');
}, { collected: false }));

it('close reads more than 100 comments and writes none', () => postedFixture(({ repo, id, state, update }) => {
  const comments = Array.from({ length: 101 }, (_, index) => ({ body: `Question ${index}`, user: { login: 'solver' } }));
  update({ comments });
  closeBounty(repo, id);
  expect(state().issues[0]!.state).toBe('closed');
  expect(state().comments).toHaveLength(101);
  closeBounty(repo, id);
  expect(state().comments).toHaveLength(101);
}, { collected: false }));

it('a closed bounty is read from GitHub each time, and an unreadable GitHub is said', () => postedFixture(({ repo, id, update }) => {
  closeBounty(repo, id);
  expect(renderStatus(repo, { id, full: true })).toContain('closed, nothing accepted');
  expect(loadRecord(repo, id).stage).toBe('closed');
  expect(renderHelp()).toContain('status [<id>]');
  update({ fail: '/issues' });
  expect(() => renderStatus(repo, { id })).toThrow('was not read from GitHub');
}, { collected: false }));
