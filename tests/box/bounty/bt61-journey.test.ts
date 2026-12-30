// BT61: every command answers --json with one document on standard output, built from what the command did. The journey is
// the stand-in world of bt19 and bt61-text: describe, help, allow, post, accept, close, hook, deny.
// Take and submit (the solver's half, which needs the board's stand-in) are in bt61-solver.test.ts.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { sharedFixture, prHead } from './github-fixture.js';
import { CLI_DIST, makeRepo } from './support.js';
import { watchFields } from './surface.js';
import { mergeByHand } from './finish.js';

// BT62: the fields of every document this file prints are checked against the surface record (the schemas OWNERS gives it).
const fields = watchFields('bt61-journey');
afterAll(fields.check);

type Doc = Record<string, unknown>;
const box = (cwd: string, args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 60000 });
/** One JSON line on standard output, nothing on standard error, exit 0 (unless a test says otherwise). */
const doc = (cwd: string, args: string[], exit = 0): Doc => {
  const ran = box(cwd, args);
  expect(ran.status, `${args.join(' ')}: ${ran.stdout}${ran.stderr}`).toBe(exit);
  expect(ran.stderr, `${args.join(' ')} wrote to standard error`).toBe('');
  expect(ran.stdout.endsWith('\n')).toBe(true);
  expect(ran.stdout.trim().split('\n'), `${args.join(' ')} printed more than one line`).toHaveLength(1);
  return fields.see(JSON.parse(ran.stdout) as Doc);
};
const keys = (document: Doc): string[] => Object.keys(document);

describe('BT61: a document per command', { timeout: 300000 }, () => {
  // BT110: the bounty names its reward at create; the fixture's record carries $10.
  const world = sharedFixture(undefined, undefined, 10, false);
  const { repo, scratch, pr } = world;
  let id = '';

  it('help: the text is the content, as lines', () => world.run(() => {
    const help = doc(repo, ['help', '--json']);
    expect(help['schema']).toBe('box-bounty/help@1');
    expect((help['lines'] as string[]).length).toBeGreaterThan(10);
    expect(Array.isArray(help['notices'])).toBe(true);
  }));

  // BT113: help still exists; describe is removed, so only its help half is kept.
  it('help --json has its schema, its lines and its notices', () => world.run(() => {
    const help = doc(repo, ['help', '--json']);
    expect(help['schema']).toBe('box-bounty/help@1');
    expect((help['lines'] as string[]).length).toBeGreaterThan(10);
    expect(Array.isArray(help['notices'])).toBe(true);
  }));

  it('post: facts a program reads instead of sentences', () => world.run(() => {
    const asked = ['post', '--task', 'TASK.md', '--reward', '10'];
    const posted = doc(repo, [...asked, '--json']);
    expect(posted['schema']).toBe('box-bounty/post@2');
    id = String(posted['id']);
    expect(id).toMatch(/^bt-[a-f\d]{12}$/);
    expect(posted).toMatchObject({ outcome: 'posted', reward: 10, branch: `box-bounty/${id}`, next: `omakase-box status ${id}` });
    const issue = posted['issue'] as { number: number; url: string };
    expect(Number.isInteger(issue.number)).toBe(true);
    expect(issue.url).toContain('/issues/');
    expect(String(posted['destination'])).toContain(issue.url.split('/issues/')[0]!.replace('https://github.com/', ''));
  }));

  it('edit: whether the task changed, and where it is', () => world.run(() => {
    const edited = doc(repo, ['edit', id, '--task', 'TASK.md', '--json']);
    expect(edited).toMatchObject({ schema: 'box-bounty/edit@1', id, outcome: 'unchanged' });
  }));

  it('accept: the choice recorded, and the bounty branch left for close', () => world.run(() => {
    pr('solver-a', {}, `box-bounty/${id}`, `box-bounty/${id}`);
    box(repo, ['look', id, '1']);
    mergeByHand(repo, id, 1, prHead(Number(1)) ?? '');
    const accepted = doc(repo, ['accept', id, '1', prHead(Number(1)) ?? '', '--json']);
    expect(accepted['schema']).toBe('box-bounty/accept@2');
    expect(accepted).toMatchObject({ id, n: 1, solver: 'solver-a', posted: true, amount: 10 });
    expect(accepted['commit']).toMatch(/^[a-f\d]{40}$/);
    expect(Array.isArray(accepted['notices'])).toBe(true);
  }));

  it('close: the finished bounty', () => world.run(() => {
    const closed = doc(repo, ['close', id, '--json']);
    expect(closed['schema']).toBe('box-bounty/close@2');
    expect(closed).toMatchObject({ id, outcome: 'accepted', accepted: { n: 1, solver: 'solver-a' }, branchKept: null });
  }));
});

// setup --json: one document too. Only the cases that never install (--help, --remove, a refusal) run here: plain setup runs
// `npm install -g` when the tool is not on the path (BT65 does not run it either).
describe('BT61: setup --json', { timeout: 120000 }, () => {
  const home = makeRepo({ 'x.txt': 'x\n' });
  const setup = (args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'setup', ...args], { cwd: home, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });

  it('--help is a document of its lines, a typo is a refusal document, --remove is a document', () => {
    const help = setup(['--help', '--json']);
    expect(help.status).toBe(0);
    expect(help.stderr).toBe('');
    const helpDocument = fields.see(JSON.parse(help.stdout) as Doc);
    expect(helpDocument).toMatchObject({ schema: 'box-bounty/setup@1', action: 'help' });
    expect((helpDocument['lines'] as string[])[0]).toContain('usage: omakase-box setup');

    const typo = setup(['--remov', '--json']);
    expect(typo.status).toBe(2);
    expect(typo.stderr).toBe('');
    const refusal = JSON.parse(typo.stdout) as Doc;
    expect(refusal['schema']).toBe('box-bounty/refusal@2');
    expect(refusal).toMatchObject({ command: 'setup', refused: 'usage', exitCode: 2 });
    expect(refusal['message']).toBe('omakase-box help lists the commands');

    const removed = setup(['--remove', '--json']);
    expect(removed.status).toBe(0);
    expect(JSON.parse(removed.stdout)).toMatchObject({ schema: 'box-bounty/setup@1', action: 'remove' });
    fields.see(JSON.parse(removed.stdout));
  });
});
