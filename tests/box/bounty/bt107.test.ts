// BT107: `apply` on a posted bounty names the pull request and its commit. The merge is the acceptance unless an accept
// already stands; an accept of another pull request refuses; every refusal changes nothing. `look` ends with the line that
// says what merging means. Against the GitHub stand-in: the state is the poster's comment on the issue, read each time.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptText } from '../../../packages/box-bounty/accept.js';
import { acceptBounty, applyBounty, changeConfig, loadRecord, postBounty, standingAccept } from '../../../packages/box-bounty/index.js';
import { fixture, refused, type GithubFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const CLI_DIST = join(ROOT, 'packages', 'box-cli', 'dist', 'cli.js');
const box = (repo: string, args: readonly string[]) =>
  spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args, '--repo', repo], { encoding: 'utf8', env: process.env, timeout: 60000 });

const commentsOf = (g: GithubFixture) => g.state().comments.map(comment => comment.body);
// Apply also posts its own decision comments (the merge, and the collection it made); only the accept is checked here.
const acceptCommentsOf = (g: GithubFixture) => commentsOf(g).filter(body => body.startsWith('omakase accept'));
const issueState = (g: GithubFixture) => g.state().issues[0]!.state;
const headOf = (repo: string) => git(repo, ['rev-parse', 'HEAD']);

describe('BT107 — apply on a posted bounty names the pull request and commit', { timeout: 60000 }, () => {
  it('every refusal changes nothing: a moved or short commit, no commit, an accept of another pull request, a reward edited by another account', () => fixture(g => {
    const { repo, id } = g;
    changeConfig(repo, 'set', 'reward', '5');
    postBounty(repo, id, 'github');
    const first = g.pr('solver');
    g.pr('other');
    const before = headOf(repo);
    refused(() => applyBounty(repo, id, 1, { commit: '0000000' }), 'pull-request-moved');
    refused(() => applyBounty(repo, id, 1, { commit: 'abc' }), 'commit-missing');
    refused(() => applyBounty(repo, id, 1), 'commit-missing');
    refused(() => applyBounty(repo, id, 1, { commit: first, reward: '6' }), 'reward-edited');
    refused(() => acceptBounty(repo, id, 1, first, { reward: '6' }), 'reward-edited');
    expect(commentsOf(g)).toEqual([]);
    expect(issueState(g)).toBe('open');
    expect(headOf(repo)).toBe(before);
    expect(loadRecord(repo, id).stage).toBe('posted');
  }));

  it('accept, then apply the same pull request: the accept stands, apply merges, and GitHub has one comment', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    const result = applyBounty(repo, id, 1, { commit: sha });
    expect(result.outcome).toBe('applied');
    expect(loadRecord(repo, id).stage).toBe('applied');
    expect(acceptCommentsOf(g)).toEqual([acceptText(id, 1, sha)]);
  }));

  it('accept 61, then apply 62: refused already-accepted with the accept words, and nothing is merged or posted', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const first = g.pr('solver');
    const second = g.pr('other');
    acceptBounty(repo, id, 1, first);
    const before = headOf(repo);
    refused(() => applyBounty(repo, id, 2, { commit: second }), 'already-accepted');
    expect(commentsOf(g)).toEqual([acceptText(id, 1, first)]);
    expect(headOf(repo)).toBe(before);
    expect(loadRecord(repo, id).stage).toBe('posted');
  }));

  it('apply alone, with nothing accepted: the merge is the acceptance, and GitHub gets the same one comment accept would post', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    const result = applyBounty(repo, id, 1, { commit: sha });
    expect(result.outcome).toBe('applied');
    expect(acceptCommentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    expect(issueState(g)).toBe('closed');
  }));

  it('a second computer that never made the bounty reads the accept from GitHub: the standing accept names the pull request and commit', () => fixture(g => {
    const { repo, id, bare } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    const second = join(runRoot('bt107-second'), 'copy');
    const cloned = spawnSync('git', ['clone', '-q', bare, second], { encoding: 'utf8' });
    expect(cloned.status).toBe(0);
    spawnSync('git', ['-C', second, 'remote', 'set-url', 'origin', 'git@github.com:owner/project.git'], { encoding: 'utf8' });
    expect(standingAccept(second, loadRecord(second, id))).toMatchObject({ n: 1, commit: sha });
  }), 60000);

  it('look ends with the line that says what merging means: both settle it with a reward owed; apply once one is accepted; unaccept first for another', () => fixture(g => {
    const { repo, id } = g;
    changeConfig(repo, 'set', 'reward', '5');
    postBounty(repo, id, 'github');
    const first = g.pr('solver');
    const short = first.slice(0, 7);
    const nothing = box(repo, ['look', id, '1']);
    expect(nothing.status).toBe(0);
    const lastNothing = nothing.stdout.trimEnd().split('\n').at(-1);
    expect(lastNothing).toBe(`next: omakase-box accept ${id} 1 ${short} or omakase-box apply ${id} 1 ${short} (either owes @solver $5)`);
    acceptBounty(repo, id, 1, first);
    const accepted = box(repo, ['look', id, '1']);
    expect(accepted.stdout.trimEnd().split('\n').at(-1)).toBe(`next: omakase-box apply ${id} 1 ${short}`);
    g.pr('other');
    const other = box(repo, ['look', id, '2']);
    expect(other.stdout.trimEnd().split('\n').at(-1)).toBe(`next: #1 is accepted; omakase-box unaccept ${id} withdraws it first`);
  }), 120000);
});
