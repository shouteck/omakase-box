// BT78: everything that leaves this computer meets the scan: files, commit messages and file names, when a post is planned,
// again just before the push, and when a solver submits. Values are built at run time (secret-literals.test.ts).
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { changeConfig, changePublishList, loadRecord, loadTaken, postBounty, renderStatus, submitTaken } from '../../../packages/box-bounty/index.js';
import { BountyRefused } from '../../../packages/box-bounty/errors.js';
import { saveTaken } from '../../../packages/box-bounty/take.js';
import { fixture, postedFixture } from './github-fixture.js';
import { git, runRoot, write } from './support.js';

const seam = vi.hoisted(() => ({ planScans: true }));
// The planner's own answer can be blanked, so what is refused then was refused by the check before the push.
vi.mock('../../../packages/box-bounty/publish-plan.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../packages/box-bounty/publish-plan.js')>();
  return { ...actual, planGitHub: (...call: Parameters<typeof actual.planGitHub>) => { const plan = actual.planGitHub(...call); return seam.planScans ? plan : { ...plan, scan: { ...plan.scan, hits: [] } }; } };
});
beforeEach(() => { seam.planScans = true; });

const KEY = ['aB3dE5gH7jK9m', 'N1pQ3sT5vW7xY9', 'zA2cD4eF6'].join('').slice(0, 32);
const TOKEN = `gh${'p_'}${KEY}aB3d`;
const commit = (repo: string, files: Record<string, string>, message = 'work') => {
  for (const [path, text] of Object.entries(files)) { write(repo, path, text); git(repo, ['add', '-f', '--', path]); }
  git(repo, ['commit', '-qm', message]);
  return git(repo, ['rev-parse', 'HEAD']);
};
const refusal = (run: () => unknown): BountyRefused => {
  try { run(); } catch (error) { if (error instanceof BountyRefused) return error; throw error; }
  return expect.unreachable('it went out');
};
const branches = (bare: string) => git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-bounty/']);

describe('a post', { timeout: 120_000 }, () => {
  // @guards P5
  it('is held for a key in JSON, a token in a commit\'s message and one in a file\'s name, each named by place and never shown', () => fixture(({ repo, bare, id, state }) => {
    const json = commit(repo, { 'config/app.json': `{\n  "api_key": "${KEY}"\n}\n` });
    const message = commit(repo, { 'a.txt': 'a\n' }, `work\n\nthe key is ${TOKEN}`);
    const name = commit(repo, { [`notes/${TOKEN}.txt`]: 'n\n' });
    const held = refusal(() => postBounty(repo, id, 'github'));
    expect(held.reason).toBe('publish-held');
    expect(held.message.split('\n')[0]).toBe(`${id} held: 3 secret-shaped hit(s); nothing was published`);
    expect(held.message).toContain('  hit: "config/app.json":2 — assigned-secret');
    expect(held.message).toContain(`hit: (commit message) line 3 — github-token — in unpushed commit ${message.slice(0, 12)}`);
    expect(held.message).toContain(`hit: (file name) — github-token — in unpushed commit ${name.slice(0, 12)}`);
    expect(held.message).toContain('the unpushed commit has to be rewritten');
    for (const said of [held.message, renderStatus(repo), JSON.stringify(loadRecord(repo, id))]) { expect(said).not.toContain(KEY); expect(said).not.toContain(TOKEN); }
    expect(json).not.toBe(message);

    // The owner's word on the file releases the file; no list releases a message or a name.
    changePublishList(repo, 'safe-to-publish', 'add', 'config/app.json');
    expect(refusal(() => postBounty(repo, id, 'github')).message.split('\n')[0]).toContain(`${id} held: 2 secret-shaped hit(s); nothing was published`);
    expect(state().issues).toHaveLength(0);
    expect(branches(bare)).toBe('');
  }));

  // @guards P5
  it('with the plan\'s answer blanked, the check before the push holds the same three, on the first try and on a repeat', () => fixture(({ repo, bare, id, state }) => {
    seam.planScans = false;
    commit(repo, { 'app.json': `{"api_key": "${KEY}"}\n` });
    commit(repo, { 'a.txt': 'a\n' }, `work\n\nthe key is ${TOKEN}`);
    commit(repo, { [`${TOKEN}.txt`]: 'n\n' });
    for (const attempt of [1, 2]) {
      const held = refusal(() => postBounty(repo, id, 'github'));
      expect(held.reason, `attempt ${attempt}`).toBe('publish-held');
      expect(held.message).toContain('"app.json":1 — assigned-secret');
      expect(held.message).toContain('(commit message) line 3 — github-token');
      expect(held.message).toContain('(file name) — github-token');
      expect(held.message).toContain('nothing was pushed or posted');
      expect(held.message).not.toContain(KEY);
      expect(held.message).not.toContain(TOKEN);
    }
    expect(state().issues).toHaveLength(0);
    expect(branches(bare)).toBe('');
  }));

  // @guards P2
  it('refuses a secret file by its name, and lets a template and ordinary work go out', () => fixture(({ repo, bare, id }) => {
    const base = git(repo, ['rev-parse', 'HEAD']);
    for (const path of ['.env-production', 'deploy/credentials.json', 'service-account.json', '.cargo/credentials.toml']) {
      commit(repo, { [path]: 'A=b\n' });
      const held = refusal(() => postBounty(repo, id, 'github'));
      expect([path, held.reason]).toEqual([path, 'github-never-ship']);
      git(repo, ['reset', '-q', '--hard', base]);
    }
    commit(repo, { '.env.example': 'API_KEY=<your key>\nDB_PASSWORD=changeme\n', 'src/app.ts': 'export const apiKey = process.env.API_KEY;\n' });
    postBounty(repo, id, 'github');
    expect(git(bare, ['show', `box-bounty/${id}:.env.example`])).toContain('API_KEY=');
  }));
});

describe('a solver\'s submit', { timeout: 120_000 }, () => {
  // @guards P5
  it('is held for a key in the workspace\'s commits before GitHub is asked', () => postedFixture(({ repo, bare, id, state }) => {
    const branch = `box-bounty/${id}`;
    const workspace = join(runRoot('bt78-solver'), 'work');
    mkdirSync(join(workspace, '..'), { recursive: true });
    git(repo, ['clone', '-q', '--single-branch', '--branch', branch, bare, workspace]);
    for (const [name, value] of [['user.name', 'solver'], ['user.email', 'solver@test.invalid']]) git(workspace, ['config', name!, value!]);
    git(workspace, ['switch', '-q', '-c', `box-solve/${id}`]);
    const baseCommit = git(workspace, ['rev-parse', 'HEAD']);
    saveTaken({ id, repository: 'owner/project', stage: 'taken', at: new Date().toISOString(), target: 'owner/project', branch: `box-solve/${id}`, bountyBranch: branch, baseCommit, workspace, pullRequest: { number: 1, url: 'https://github.com/owner/project/pull/1' }, reward: 5 });
    const calls = state().calls.length;

    commit(workspace, { 'settings.json': `{"secret_key": "${KEY}"}\n` }, `fix\n\nused ${TOKEN}`);
    const held = refusal(() => submitTaken(id));
    expect(held.reason).toBe('submit-held');
    expect(held.message).toContain('"settings.json":1 — assigned-secret');
    expect(held.message).toContain('(commit message) line 3 — github-token');
    expect(held.message).not.toContain(KEY);
    expect(held.message).not.toContain(TOKEN);
    git(workspace, ['reset', '-q', '--hard', baseCommit]);
    commit(workspace, { 'credentials.json': '{}\n' });
    expect(refusal(() => submitTaken(id)).message).toContain('"credentials.json" — a file never published');
    expect(state().calls).toHaveLength(calls);
    expect(loadTaken(id)?.stage).toBe('taken');

    // The owner's word on one file, given in that folder, releases it.
    git(workspace, ['reset', '-q', '--hard', baseCommit]);
    commit(workspace, { 'sample.json': `{"secret_key": "${KEY}"}\n` });
    expect(refusal(() => submitTaken(id)).reason).toBe('submit-held');
    changeConfig(workspace, 'add', 'safe-to-publish', 'sample.json');
    expect(refusal(() => submitTaken(id)).reason).not.toBe('submit-held');
    rmSync(join(workspace, '..'), { recursive: true, force: true });
  }));
});
