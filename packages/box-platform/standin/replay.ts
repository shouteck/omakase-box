import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = '/repos/owner/project';
const missing = { status: 404 };
const ok = (json: unknown) => ({ status: 200, json });
type Issue = { number: number; state: string; user: { login: string } };
type Pull = { number: number; state: string; head: { sha: string }; base: { ref: string; repo?: { full_name: string } }; merge_commit_sha?: string; user: { login: string }; merged_at?: string; created_at: string; updated_at: string };
type ReplayState = { issues: Issue[]; prs: Pull[]; comments?: { issue: number; body: string; user?: { login: string }; created_at: string }[] };

export type ReplayReads = ReturnType<typeof replayReads>;

export function replayReads(directory: string) {
  const state = (): ReplayState => {
    try { return JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8')) as ReplayState; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { issues: [], prs: [] };
      throw error;
    }
  };
  const git = (...args: string[]) => spawnSync('git', ['--git-dir', join(directory, 'remote.git'), ...args], { encoding: 'utf8', windowsHide: true });
  const onBranch = (sha: string, branch: string) => git('merge-base', '--is-ancestor', sha, `refs/heads/${branch}`).status === 0;
  const issues = () => state().issues.map(issue => ({ ...issue, repository_url: `https://api.github.com${REPO}`, author_association: issue.user.login === REPO.split('/')[2] ? 'OWNER' : 'NONE', user: { ...issue.user, id: 1 } }));
  const answer = (path: string, query: URLSearchParams): { status: number; json?: unknown } | undefined => {
    if (path === REPO) return ok({ full_name: 'owner/project', visibility: 'public', private: false, language: null, default_branch: 'main' });
    if (!path.startsWith(`${REPO}/`)) return undefined;
    const route = path.slice(REPO.length + 1);
    // A comment's id is its place among all the comments, from 1: the one the gh stand-in answers when it takes it.
    const comments = () => (state().comments ?? []).map((comment, index) => ({
      id: index + 1, issue: comment.issue, body: comment.body, user: { login: comment.user?.login ?? 'owner', id: 1, type: 'User' }, author_association: 'OWNER', created_at: comment.created_at, updated_at: comment.created_at,
      issue_url: `https://api.github.com${REPO}/issues/${comment.issue}`, html_url: `https://github.com/owner/project/issues/${comment.issue}#issuecomment-${index + 1}`,
    }));
    const commentsOf = /^issues\/(\d+)\/comments$/.exec(route)?.[1];
    if (commentsOf !== undefined) {
      // BT108: the comments the gh stand-in recorded for this issue, as GitHub lists them (an unknown issue is a 404).
      if (!state().issues.some(entry => entry.number === Number(commentsOf))) return missing;
      return ok(comments().filter(comment => comment.issue === Number(commentsOf)));
    }
    const commentNumber = /^issues\/comments\/(\d+)$/.exec(route)?.[1];
    if (commentNumber !== undefined) {
      const found = comments().find(comment => comment.id === Number(commentNumber));
      return found === undefined ? missing : ok(found);
    }
    const issueNumber = /^issues\/(\d+)$/.exec(route)?.[1];
    if (issueNumber !== undefined) {
      const issue = issues().find(entry => entry.number === Number(issueNumber));
      return issue === undefined ? missing : ok(issue);
    }
    const ref = /^git\/ref\/(heads\/.+)$/.exec(route)?.[1];
    if (ref !== undefined) {
      const sha = git('rev-parse', '--verify', '--quiet', `refs/${ref}`).stdout.trim();
      return sha === '' ? missing : ok({ ref: `refs/${ref}`, object: { type: 'commit', sha } });
    }
    const pull = (pr: Pull) => {
      const merged = pr.merged_at ?? (onBranch(pr.head.sha, pr.base.ref) ? pr.updated_at : null);
      return { ...pr, merged_at: merged, state: merged === null ? pr.state : 'closed', user: { ...pr.user, id: 2 }, author_association: 'NONE' };
    };
    if (route === 'pulls') return ok(state().prs.filter(pr => pr.base.ref === query.get('base')).map(pull));
    const pullNumber = /^pulls\/(\d+)$/.exec(route)?.[1];
    if (pullNumber !== undefined) {
      const pr = state().prs.find(entry => entry.number === Number(pullNumber));
      if (pr === undefined) return missing;
      const shown = pull(pr);
      return ok({ ...shown, merged: shown.merged_at !== null, merge_commit_sha: pr.merge_commit_sha ?? null, base: { ...pr.base, repo: { full_name: 'owner/project' } } });
    }
    const pullCommits = /^pulls\/(\d+)\/commits$/.exec(route)?.[1];
    if (pullCommits !== undefined) {
      // BT108: the commits of a pull request's head, paged as GitHub pages them (onPull asks for per_page and page).
      const pr = state().prs.find(entry => entry.number === Number(pullCommits));
      if (pr === undefined) return missing;
      const listed = git('rev-list', '--max-count=250', pr.head.sha);
      if (listed.status !== 0) return missing;
      const perPage = Number(query.get('per_page') ?? 30);
      const page = Number(query.get('page') ?? 1);
      const shas = listed.stdout.trim().split('\n').filter(Boolean);
      return ok(shas.slice((page - 1) * perPage, page * perPage).map(sha => ({ sha })));
    }
    if (route === 'commits') {
      const ref = query.get('sha') ?? '';
      if (!/^refs\/box-bounty(?:-records)?\/bt-[a-f\d]{12}$/.test(ref)) return missing;
      const commits = git('rev-list', '--max-count=50', ref);
      return commits.status === 0 ? ok(commits.stdout.trim().split('\n').map(sha => ({ sha }))) : missing;
    }
    if (route === 'contents/event.json') {
      const ref = query.get('ref') ?? '';
      if (!/^[a-f\d]{40}$/.test(ref)) return missing;
      const event = git('show', `${ref}:event.json`);
      return event.status === 0 ? ok({ content: Buffer.from(event.stdout).toString('base64') }) : missing;
    }
    return missing;
  };
  return { answer };
}
