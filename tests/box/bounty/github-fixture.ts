import { createHash } from 'node:crypto';
import childProcess, { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { attemptsOf, loadRecord } from '../../../packages/box-bounty/record.js';
import { chmodSync, copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, vi } from 'vitest';
import { BountyRefused, finalizeBounty, lookBounty, postBounty } from '../../../packages/box-bounty/index.js';
import { planBounty } from './owner-settings.js';
import { removeTree } from './remove-tree.js';
import { git, makeRepo, readRecordRaw, recordFilePath, rewriteRecordRaw, runRoot, write, writeRecordRaw } from './support.js';
import { requireRepository } from '../../../packages/box-bounty/settings.js';
import { resolveProgram } from '../../../packages/box-bounty/program.js';
import { useGitHubTransportForTests } from '../../../packages/box-bounty/gh.js';
import { inProcessGh } from './gh-inprocess.js';

// BT59: a test file that calls the tool's functions directly (not the built CLI) may answer its gh calls in-process, from the
// same stand-in source, instead of one Node start per call. Off by default; a file opts in with `answerGhInProcess(true)`.
// BT59_GH=program or BT59_GH=inprocess forces one or the other for a whole run, to compare the two.
let inProcess = false;
export function answerGhInProcess(on: boolean): void { inProcess = on; }
const ghInProcess = (): boolean => process.env['BT59_GH'] === 'inprocess' || (process.env['BT59_GH'] !== 'program' && inProcess);

export function withoutGh(run: () => void): void {
  const parentPath = process.env.PATH;
  const parentExecPath = process.env.GIT_EXEC_PATH;
  const gitProgram = resolveProgram('git').path;
  const commandShell = process.platform === 'win32' ? resolveProgram('cmd.exe').path : undefined;
  const bin = runRoot('BT6a-ci-no-gh');
  try {
    if (process.platform === 'win32') {
      const core = spawnSync(gitProgram, ['--exec-path'], { encoding: 'utf8' });
      expect(core.status).toBe(0);
      const corePath = core.stdout.trim();
      // Git for Windows' PATH executable is a launcher that needs its install
      // layout. Use the actual binary and its libraries, never its PATH directory.
      copyFileSync(join(corePath, 'git.exe'), join(bin, 'git.exe'));
      for (const file of readdirSync(corePath)) {
        if (file.toLowerCase().endsWith('.dll')) copyFileSync(join(corePath, file), join(bin, file));
      }
      copyFileSync(process.execPath, join(bin, 'node.exe'));
      if (commandShell !== undefined) copyFileSync(commandShell, join(bin, 'cmd.exe'));
      // The host's global Git configuration can name other programs the
      // merge preflight must place — filter.lfs.* names git-lfs on this
      // machine. The stub is resolved, never run: the test removes gh, not
      // every tool the owner's configuration happens to mention.
      copyFileSync(process.execPath, join(bin, 'git-lfs.exe'));
      process.env.GIT_EXEC_PATH = corePath;
    } else {
      const programs: [string, string][] = [['git', gitProgram], ['node', process.execPath], ['git-lfs', process.execPath]];
      for (const [name, target] of programs) {
        const quoted = "'" + target.replaceAll("'", "'\\''") + "'";
        write(bin, name, `#!/bin/sh\nexec ${quoted} "$@"\n`);
        chmodSync(join(bin, name), 0o755);
      }
    }
    process.env.PATH = bin;
    expect(() => resolveProgram('gh')).toThrow();
    const toolsWork = () => {
      expect(spawnSync('git', ['--version'], { encoding: 'utf8' }).status).toBe(0);
      expect(spawnSync('node', ['-p', '"BT6a-ci-node"'], { encoding: 'utf8' }).stdout.trim()).toBe('BT6a-ci-node');
    };
    toolsWork();
    run();
    toolsWork();
    expect(() => resolveProgram('gh')).toThrow();
  } finally {
    if (parentPath === undefined) delete process.env.PATH; else process.env.PATH = parentPath;
    if (parentExecPath === undefined) delete process.env.GIT_EXEC_PATH; else process.env.GIT_EXEC_PATH = parentExecPath;
    removeTree(bin); // K61: a folder Windows still holds is left behind, not a failure of the test
  }
}

export interface GhState {
  visibility: string;
  private: boolean;
  auth: boolean;
  /** The sign-in's push permission on this repository — true unless a test
      turns it off (BT16 rule 9's github-push-denied probe). */
  push?: boolean;
  /** The version `gh --version` reports — the tool asks once per process. */
  ghVersion?: string;
  malformed?: boolean;
  fail?: string | undefined;
  /** With `fail`: the fault hits writes only; reads still answer (BT107). */
  failWritesOnly?: boolean | undefined;
  ghFailure?: { on: string; stdout?: string; stderr?: string; exit?: number; times?: number } | undefined;
  rateLimitReset?: number;
  loseIssueResponse?: boolean;
  failBodyUpdate?: boolean;
  /** BT109: a pull request create that fails as a dropped connection does: the stop after a push, before the draft exists. */
  failPulls?: boolean;
  /** BT115: the author of a pull request the create makes (default 'solver'). */
  prAuthor?: string;
  /** BT115: a pull request create GitHub refuses with its own words (a 422 with errors), for the refusals that are not retried. */
  refusePulls?: { message: string; errors?: { code: string; field?: string; message?: string }[] } | undefined;
  graphqlMode?: 'empty-next' | 'repeat-next' | 'bad-edge';
  account: string;
  repository: string;
  /** PF25: the fork a take made under the account, once asked for. */
  forked?: string;
  issues: { number: number; html_url: string; title: string; body: string; state: string; labels?: { name: string }[]; user: { login: string };
    /** BT102: hidden, never in a REST answer — who edited the issue's text (null: GitHub names nobody). */
    editedBy?: (string | null)[]; closed_at?: string }[];
  comments: { body: string; user: { login: string }; created_at?: string }[];
  // Which issue an API-posted comment belongs to, by its index in comments.
  // Kept beside the comment, not on it: tests assert the stored comment as
  // exactly {body, user}. Seeded comments have no entry and show on every issue.
  commentIssue?: Record<string, number>;
  prs: { number: number; fromCall?: number; user: { login: string }; base: { ref: string; repo: { full_name: string } }; head: { sha: string }; files: { filename: string }[]; body?: string; editedBy?: string; merged?: boolean; merged_at?: string; lag?: number; stale?: { headRefOid: string; changedFiles: number }; created_at?: string; draft?: boolean; state?: string; headRef?: string;
    merge_commit_sha?: string;
    /** PF26: conversation comments and reviews (with their line comments), read only through the attempt's graphql. */
    notes?: { body: string; user: { login: string } | null; created_at?: string }[];
    reviews?: { body?: string; user: { login: string } | null; state?: string; created_at?: string; lines?: { body: string; user: { login: string } | null; path?: string; created_at?: string }[] }[] }[];
  /** Reads of a reached pull request that still answer "not merged" (BT51's late mark). */
  markDelay?: number;
  labels: { name: string }[];
  calls: string[][];
}

// A GitHub-token-shaped canary planted where gh's output or a pull request's
// fields could leak credential-looking text into the record or the tool's
// own output. Assembled at run time so this file's bytes never hold the
// contiguous shape — synthetic, and never a real credential.
export const leakCanary = 'ghp_' + 'DO_NOT_LEAK_THIS_TOKEN_VALUE' + '1234567890';

// Exported for the in-process stand-in (gh-inprocess.ts, BT59), which runs this same source without a process per call.
export const STANDIN = String.raw`
const fs = require('node:fs');
const args = process.argv.slice(2);
const path = process.env.BT6_GH_STATE;
const state = JSON.parse(fs.readFileSync(path, 'utf8'));
state.calls.push(args);
const save = () => fs.writeFileSync(path, JSON.stringify(state));
const fail = () => { save(); console.error('${leakCanary}'); process.exit(1); };
// The probe asks "gh version" (never "gh --version"): the Windows stand-in
// is node.exe itself and node would eat "--version" before the preload ran.
if (args[0] === 'version' || args[0] === '--version') { save(); console.log('gh version ' + (state.ghVersion ?? '2.40.0')); process.exit(0); }
if (args[0] === 'auth') { if (!state.auth) fail(); save(); process.exit(0); }
const endpoint = args[args.indexOf('--hostname') + 2];
const input = args.includes('--input') ? JSON.parse(fs.readFileSync(args[args.indexOf('--input') + 1], 'utf8')) : null;
if (state.failBodyUpdate && input && typeof input.body === 'string' && endpoint.includes('/issues/') && !endpoint.includes('/comments')) fail();
const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
if (state.fail && endpoint.includes(state.fail) && (!state.failWritesOnly || method !== 'GET')) fail();
// BT50: a scripted failure with gh's real shape; 'times' ends it after that many.
if (state.ghFailure && endpoint.includes(state.ghFailure.on) && (state.ghFailure.times === undefined || state.ghFailure.times > 0)) {
  if (state.ghFailure.times !== undefined) state.ghFailure.times -= 1;
  save();
  process.stdout.write(state.ghFailure.stdout ?? '');
  process.stderr.write(state.ghFailure.stderr ?? '');
  process.exit(state.ghFailure.exit ?? 1);
}
if (endpoint === 'rate_limit' && state.rateLimitReset) { save(); console.log(JSON.stringify({ resources: { core: { reset: state.rateLimitReset } } })); process.exit(0); }
// GitHub-faithful request handling (K19): query parameters are read as
// parameters — 'per_page' is a page size, 'page' is which page — a single
// issue or pull request answers as one object, lists are filtered by their
// query and sliced to the requested page, comments belong to their issue,
// and API-created issues and pull requests share the repository's one
// number sequence. (Test-seeded prs/issues keep the numbers the test gave
// them; pr() and prCommit() are seeding hooks, not API calls.)
const query = new URLSearchParams(endpoint.split('?')[1] ?? '');
const page = Math.max(1, Number(query.get('page') ?? 1) || 1);
const perPage = Math.min(100, Math.max(1, Number(query.get('per_page') ?? 30) || 30));
const paged = rows => rows.slice((page - 1) * perPage, page * perPage);
const nextNumber = () => 1 + Math.max(0, ...state.issues.map(issue => issue.number), ...state.prs.map(pr => pr.number));
const resource = endpoint.split('?')[0];
const issueOf = (comment, index) => comment.issue ?? (state.commentIssue ?? {})[String(index)];
const onIssue = n => state.comments.filter((comment, index) => issueOf(comment, index) === undefined || issueOf(comment, index) === n);
// A pull request object never carries its changed-files list — real GitHub
// answers that only under pulls/<n>/files — so files stays in state and
// never leaves in a response (K22: the stand-ins must agree key-for-key).
const publicIssue = issue => { const { editedBy, ...rest } = issue; return rest; };
// Every pull request answers with its state, as GitHub does: open unless it was closed or merged.
const publicPr = pr => { const { files, headRef, notes, reviews, lag, stale, fromCall, ...rest } = pr; return { state: 'open', ...rest }; };
// GitHub's rule (BT51): a pull request is marked merged when its head reaches
// its base branch, by another pull request or directly, and the mark stays
// after the branch is gone. markDelay holds the mark back for that many reads.
const headOf = pr => { if (!pr.headRef || !process.env.BT8A_GIT_REMOTE) return pr.head.sha; const head = require('node:child_process').spawnSync('git', ['-C', process.env.BT8A_GIT_REMOTE, 'rev-parse', '--verify', '-q', 'refs/heads/' + pr.headRef], { encoding: 'utf8', windowsHide: true }); return head.status === 0 ? head.stdout.trim() : '0'.repeat(40); };
const ancestorOnRemote = (sha, ref) => require('node:child_process').spawnSync('git', ['-C', process.env.BT8A_GIT_REMOTE, 'merge-base', '--is-ancestor', sha, ref], { windowsHide: true }).status === 0;
const markMerged = pr => {
  if (pr.merged === true || !process.env.BT8A_GIT_REMOTE || !ancestorOnRemote(pr.head.sha, 'refs/heads/' + pr.base.ref)) return;
  if ((state.markDelay ?? 0) > 0) { state.markDelay -= 1; return; }
  pr.merged = true; pr.merged_at = new Date().toISOString(); pr.state = 'closed';
  // BT116: GitHub names the head as merge_commit_sha when the head reached the branch by a push (an ancestor, as here).
  pr.merge_commit_sha ??= pr.head.sha;
};
const remoteTip = ref => require('node:child_process').spawnSync('git', ['-C', process.env.BT8A_GIT_REMOTE, 'rev-parse', '--verify', '--quiet', ref.length === 40 ? ref : 'refs/heads/' + ref], { windowsHide: true, encoding: 'utf8' }).stdout.trim();
const isAncestor = (sha, ref) => require('node:child_process').spawnSync('git', ['-C', process.env.BT8A_GIT_REMOTE, 'merge-base', '--is-ancestor', sha, ref], { windowsHide: true }).status === 0;
let result;
// PF26: a taken attempt's pull request in one read, and submit's mark ready (with the description, when asked).
// Hidden fields, never in a REST answer: headRef (the branch a POST named), notes (conversation comments), reviews.
const asNode = note => ({ author: note.user ?? null, body: note.body, createdAt: note.created_at ?? '2026-01-01T00:00:00Z' });
if (endpoint === 'graphql' && input.query && input.query.includes('markPullRequestReadyForReview')) {
  const pr = state.prs.find(entry => 'PR_' + entry.number === input.variables.id);
  if (!pr) fail();
  pr.draft = false;
  if (typeof input.variables.body === 'string') pr.body = input.variables.body;
  result = { data: { ready: { pullRequest: { isDraft: false } }, ...(typeof input.variables.body === 'string' ? { described: { pullRequest: { body: pr.body } } } : {}) } };
}
else if (endpoint === 'graphql' && input.query && input.query.includes('changedFiles')) {
  const pr = state.prs.find(entry => entry.number === input.variables.number);
  if (!pr) fail();
  markMerged(pr);
  const lagging = (pr.lag ?? 0) > 0 && pr.stale !== undefined;
  if (lagging) { pr.lag -= 1; save(); }
  const notes = pr.notes ?? [];
  const reviews = pr.reviews ?? [];
  result = { data: { repository: { pullRequest: {
    id: 'PR_' + pr.number, isDraft: pr.draft === true, state: pr.merged ? 'MERGED' : pr.state === 'closed' ? 'CLOSED' : 'OPEN', merged: pr.merged === true, mergedAt: pr.merged_at ?? null,
    // BT108: the head is the branch's tip on the remote; while pr.lag is above zero, the answer is pr.stale (the head and count before the
    // push) and the lag counts down by one per read, as GitHub's summary lags a push.
    baseRefName: pr.base.ref, headRefName: pr.headRef ?? '', headRefOid: lagging ? pr.stale.headRefOid : headOf(pr), author: pr.user, body: pr.body ?? '', changedFiles: lagging ? pr.stale.changedFiles : pr.files.length,
    comments: { totalCount: notes.length, nodes: notes.slice(-50).map(asNode) },
    reviews: { totalCount: reviews.length, nodes: reviews.slice(-50).map(review => ({ author: review.user ?? null, body: review.body ?? '', state: review.state ?? 'COMMENTED', submittedAt: review.created_at ?? '2026-01-01T00:00:00Z',
      comments: { totalCount: (review.lines ?? []).length, nodes: (review.lines ?? []).map(line => ({ ...asNode(line), path: line.path ?? 'app.txt' })) } })) }
  } } } };
}
else if (endpoint === 'graphql' && input.query && input.query.includes('pullRequest')) {
  const pr = state.prs.find(pr => pr.number === input.variables.number);
  if (!pr) fail();
  result = { data: { repository: { pullRequest: { body: pr.body ?? '', userContentEdits: { nodes: pr.editedBy ? [{ editor: { login: pr.editedBy } }] : [] } } } } };
}
// BT102: who edited an issue's text.
else if (endpoint === 'graphql' && input.query && input.query.includes('issue(number') && input.query.includes('userContentEdits')) {
  const issue = state.issues.find(issue => issue.number === input.variables.number);
  if (!issue) fail();
  const edits = issue.editedBy ?? [];
  result = { data: { repository: { issue: { userContentEdits: { nodes: edits.slice(0, 100).map(login => ({ editor: login === null ? null : { login } })), pageInfo: { hasNextPage: edits.length > 100 } } } } } };
}
else if (endpoint === 'graphql') {
  const issue = state.issues.find(issue => issue.number === input.variables.number);
  if (!issue || state.fail && ('/issues/' + issue.number + '/comments').includes(state.fail)) fail();
  const own = onIssue(issue.number);
  const offset = Number(input.variables.after ?? 0);
  const next = offset + 100;
  const edges = own.slice(offset, next).map((comment, index) => ({ cursor: String(offset + index + 1), node: { body: comment.body, author: comment.user } }));
  if (state.graphqlMode === 'empty-next') edges.length = 0;
  if (state.graphqlMode === 'repeat-next') for (const edge of edges) edge.cursor = '1';
  if (state.graphqlMode === 'bad-edge') edges.push({ cursor: 5, node: null });
  result = { data: { repository: { issue: { body: issue.body, author: issue.user, comments: { edges, pageInfo: { hasNextPage: state.graphqlMode ? true : next < own.length } } } } } };
}
// PF25: a fork under the signed-in account, its own repository answer, and a pull request's state changed (close).
else if (resource === 'repos/' + state.repository + '/forks' && input) { state.forked = state.account + '/' + state.repository.split('/')[1]; result = { full_name: state.forked, owner: { login: state.account } }; }
// BT109: before the fork exists, the solver's own copy of the repository is 404, as GitHub answers it.
else if (!state.forked && state.account && state.account + '/' + state.repository.split('/')[1] !== state.repository && resource === 'repos/' + state.account + '/' + state.repository.split('/')[1]) { save(); process.stdout.write('HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}'); process.exit(1); }
else if (state.forked && resource === 'repos/' + state.forked) result = { full_name: state.forked, private: false, visibility: 'public', permissions: { push: true }, fork: true, parent: { full_name: state.repository } }; // BT109: a fork names its parent
else if (resource.includes('/pulls/') && input && typeof input.state === 'string') { const pr = state.prs.find(entry => entry.number === Number(resource.split('/pulls/')[1])); if (!pr) fail(); pr.state = input.state; result = publicPr(pr); }
else if (endpoint === 'user') result = { login: state.account };
else if (endpoint === 'repos/' + state.repository) result = state.malformed ? { visibility: '${leakCanary}' } : { full_name: state.repository, private: state.private, visibility: state.visibility, permissions: { push: state.push ?? true }, html_url: 'https://github.com/' + state.repository, default_branch: 'main' };
else if (resource.startsWith('repos/' + state.repository + '/git/ref/heads/')) {
  const branch = resource.split('/git/ref/heads/')[1].split('/').map(decodeURIComponent).join('/');
  const ref = require('node:child_process').spawnSync('git', ['-C', process.env.BT8A_GIT_REMOTE, 'rev-parse', 'refs/heads/' + branch], { encoding: 'utf8', windowsHide: true });
  if (ref.status !== 0) fail();
  result = { ref: 'refs/heads/' + branch, object: { type: 'commit', sha: ref.stdout.trim() } };
}
// BT115: "no commits yet" is what GitHub answers for a head branch it has not read: the create is retried.
else if (resource.endsWith('/pulls') && input && state.failPulls) { save(); process.stdout.write('HTTP/2.0 422 Unprocessable Entity\n\n' + JSON.stringify({ message: 'Validation Failed', errors: [{ resource: 'PullRequest', code: 'custom', message: 'No commits between owner:main and box-solve' }] })); process.exit(1); }
else if (resource.endsWith('/pulls') && input && state.refusePulls) { save(); process.stdout.write('HTTP/2.0 422 Unprocessable Entity\n\n' + JSON.stringify({ message: 'Validation Failed', ...state.refusePulls })); process.exit(1); }
else if (resource.endsWith('/pulls') && input) {
  const n = nextNumber();
  result = { number: n, html_url: 'https://github.com/' + state.repository + '/pull/' + n, state: 'open', draft: input.draft === true, title: input.title, body: input.body, user: { login: input.user ?? input.author ?? state.prAuthor ?? 'solver' }, head: { sha: input.head ?? '0'.repeat(40) }, base: { ref: input.base ?? 'main', repo: { full_name: state.repository } } };
  state.prs.push({ ...result, files: [], ...(typeof input.head === 'string' ? { headRef: input.head.split(':').pop() } : {}) });
}
else if (endpoint.includes('/pulls/')) {
  const n = Number(endpoint.split('/pulls/')[1].split('/')[0].split('?')[0]);
  const pr = state.prs.find(pr => pr.number === n);
  if (!pr) fail();
  if (!endpoint.includes('/files')) markMerged(pr);
  result = endpoint.includes('/files') ? paged(pr.files) : { merged: false, merged_at: null, state: 'open', created_at: '2020-01-01T00:00:00Z', ...publicPr(pr) };
} else if (endpoint.includes('/compare/')) {
  // compare/<base>...<head>, as GitHub answers: base may be a branch or a commit. 'behind': head is already in base.
  const [base, head] = resource.split('/compare/')[1].split('...');
  const baseSha = base.length === 40 ? base : remoteTip(base);
  const headSha = head.length === 40 ? head : remoteTip(head);
  const status = baseSha === headSha ? 'identical' : isAncestor(headSha, baseSha) ? 'behind' : isAncestor(baseSha, headSha) ? 'ahead' : 'diverged';
  result = { status };
} else if (resource.endsWith('/pulls')) {
  const wanted = query.get('state') ?? 'open';
  const base = query.get('base');
  // BT116: a listing answers GitHub's mark as a single read does (a head reached its base is merged).
  state.prs.forEach(markMerged);
  // BT109: head=owner:branch filters by the branch name, and each pull request says its head ref, as GitHub does.
  const head = query.get('head');
  // BT116: a pull request with fromCall answers only once the stand-in has made that many calls, so a test can add it before the command starts.
  result = paged(state.prs.filter(pr => (wanted === 'all' || (pr.state ?? 'open') === wanted) && (base === null || pr.base.ref === base) && (head === null || pr.headRef === head.split(':').pop()) && (pr.fromCall === undefined || state.calls.length >= pr.fromCall)).map(pr => ({ ...publicPr(pr), head: { ...publicPr(pr).head, ref: pr.headRef } })));
}
else if (endpoint.includes('/labels/')) {
  const name = decodeURIComponent(endpoint.split('/labels/')[1].split('?')[0]);
  result = state.labels.find(label => label.name === name);
  if (!result) fail();
} else if (endpoint.includes('/labels')) {
  if (input) { result = { name: input.name }; state.labels.push(result); } else result = paged(state.labels);
} else if (endpoint.includes('/comments')) {
  const n = Number(resource.split('/issues/')[1].split('/')[0]);
  const issueUrl = 'https://api.github.com/repos/' + state.repository + '/issues/' + n;
  if (input) { result = { ...input, issue_url: issueUrl, user: { login: state.account }, created_at: new Date().toISOString(), html_url: 'https://github.com/' + state.repository + '/issues/' + n + '#issuecomment-' + (state.comments.length + 1) }; state.commentIssue = { ...state.commentIssue, [String(state.comments.length)]: n }; state.comments.push({ ...input, user: { login: state.account } }); } else result = paged(onIssue(n).map(comment => ({ body: comment.body, created_at: comment.created_at ?? '1970-01-01T00:00:00.000Z', html_url: comment.html_url ?? 'https://github.com/' + state.repository + '/issues/' + n + '#issuecomment-' + (state.comments.indexOf(comment) + 1), issue_url: issueUrl, user: comment.user })));
} else if (endpoint.includes('/issues/')) {
  const n = Number(endpoint.split('/issues/')[1].split('?')[0]);
  result = state.issues.find(issue => issue.number === n);
  if (!result) fail();
  if (input) Object.assign(result, input);
  result = publicIssue(result);
} else if (endpoint.includes('/issues')) {
  if (input) {
    result = { number: nextNumber(), html_url: 'https://github.com/' + state.repository + '/issues/' + nextNumber(), ...input, labels: (input.labels ?? []).map(name => ({ name })), state: 'open', user: { login: state.account } };
    state.issues.push(result);
    if (state.loseIssueResponse) { state.loseIssueResponse = false; fail(); }
  } else {
    const wanted = query.get('state') ?? 'open';
    const labels = query.get('labels');
    const creator = query.get('creator');
    result = paged(state.issues.filter(issue => (wanted === 'all' || issue.state === wanted) && (labels === null || (issue.labels ?? []).some(label => label.name === labels)) && (creator === null || issue.user.login === creator)).map(publicIssue));
  }
} else fail();
save(); console.log(JSON.stringify(result));
`;

// The Windows stand-in costs ONE process per call, not the two a gh.cmd
// carries (cmd.exe plus its node child): `gh.exe` is node.exe itself, and a
// NODE_OPTIONS --require preload recognises the renamed binary, runs the
// same state machine and exits before node looks for a script. Any other
// node process sees a different execPath and the preload does nothing.
const GH_PRELOAD = String.raw`
const cp = require('node:child_process');
const originalSpawn = cp.spawnSync;
cp.spawnSync = function (program, args, options) {
  if (/(^|[\\/])git(?:\.exe)?$/i.test(program) && Array.isArray(args)) {
    args = args.map(arg => arg === (process.env.BT6_GH_REMOTE_URL ?? 'https://github.com/owner/project.git') ? process.env.BT8A_GIT_REMOTE : arg);
  }
  return originalSpawn.call(this, program, args, options);
};
require('node:module').syncBuiltinESMExports();
if (/(^|[\\/])gh\.exe$/i.test(process.execPath)) {
  // Node resolves argv[1] to an absolute path before preloads run; rebuild the
  // argv the stand-in expects: [exe, 'gh.exe', <first arg>, <rest>...].
  const args = process.argv.slice(2);
  if (process.argv[1] !== undefined) args.unshift(require('node:path').basename(process.argv[1]));
  process.argv.splice(1, process.argv.length - 1, 'gh.exe', ...args);
  require(process.env.BT6_GH_STANDIN);
  process.exit(0);
}
`;

// A hard link, not a copy: the link launches as the very file every node.exe
// launch already runs, so each `gh` call starts like node itself. A copied
// binary pays a fresh scan on every spawn — measured 139 ms against 41 ms on
// this host — which pushed gh-heavy tests past their timeouts.
function linkGh(target: string, link: string): void {
  try { linkSync(target, link); }
  catch { copyFileSync(target, link); } // cross-volume or no link right: copy still works
}

export interface GithubFixture {
  readonly repo: string;
  readonly bare: string;
  readonly scratch: string;
  readonly id: string;
  readonly state: () => GhState;
  readonly update: (change: Partial<GhState>) => void;
  /** A solver clone of the bounty branch with `app.txt` fixed plus `extra`
      files, pushed as the next pull request's head. `history` picks where the
      clone branches from — the default is the bounty branch itself. */
  readonly pr: (author?: string, extra?: Record<string, string>, base?: string, history?: string) => string;
  /** Register an arbitrary local commit as the next pull request's head. */
  readonly prCommit: (sha: string, author?: string, files?: string[], base?: string) => void;
  readonly bin: string;
}

const DEFAULT_FILES: Record<string, string> = { 'app.txt': 'broken\n', '.env': 'NEVER_PUBLIC_SECRET\n', 'check.cjs': "process.exit(require('fs').readFileSync('app.txt','utf8') === 'fixed\\n' ? 0 : 1);\n" };

interface World {
  readonly repository: string;
  readonly repo: string;
  readonly bare: string;
  readonly scratch: string;
  readonly id: string;
  readonly stateFile: string;
  readonly bin: string;
  /** The world's own owner-settings folder (BT8): created with the default
      level already "allowed", so a fixture world's posts need nobody asked.
      It travels inside scratch — cloneWorld copies it with everything else,
      and withGhEnv binds BOX_BOUNTY_SETTINGS_DIR at it. */
  readonly settings: string;
}

// The repo, bare "GitHub" remote, gh stand-in and drafted bounty every
// fixture-style test starts from — one helper, so `fixture` and the shared
// posted world build exactly the same thing.
// K38: a world is a master template copied with cpSync once per test — no
// git process may keep running inside it. Pushes make receive-pack spawn
// `git maintenance run --auto` (detached on newer git via maintenance.autoDetach
// / gc.autoDetach, both defaulting to true) and commits spawn `gc --auto`; a
// background git still working the object store while cloneWorld's cpSync
// walks it makes a listed entry vanish before the copy reaches it — ENOENT
// under remote.git/objects on the Linux hosted run (39273307351). Pin every
// repo a world holds — owner repo, bare remote and solver clones — so no
// automatic maintenance or gc can ever fire there.
function silenceGitHousekeeping(path: string): void {
  git(path, ['config', 'gc.auto', '0']);
  git(path, ['config', 'maintenance.auto', 'false']);
}

function makeWorld(title: string, files: Record<string, string>, resumeNote?: string, publicNote?: string, existing?: { repo: string; id: string; repository?: string | undefined }, reward = 0): World {
  const repo = existing?.repo ?? makeRepo(files);
  const scratch = runRoot('bt6a');
  const bare = join(scratch, 'remote.git');
  git(repo, ['init', '--bare', bare]);
  silenceGitHousekeeping(repo);
  silenceGitHousekeeping(bare);
  const hasOrigin = git(repo, ['remote']).split('\n').includes('origin');
  if (existing === undefined || !hasOrigin) {
    if (hasOrigin) git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
    else git(repo, ['remote', 'add', 'origin', 'git@github.com:owner/project.git']);
  }
  // An existing checkout's repository is its resolved identity; a test whose
  // remotes the list cannot settle (several-allowed, unlisted) names the
  // stand-in repository outright — the world then only plays GitHub for it.
  const repository = existing === undefined ? 'owner/project' : existing.repository ?? requireRepository(repo);
  // The repository is already public: what is on the remote now is what a
  // bounty can point solvers at. The bare remote stands in for github.com.
  git(repo, ['push', bare, 'main']);
  // A caller's own TASK.md is kept as committed: overwriting it after the commit
  // left the index stale (update-index --refresh fails in cloneWorld).
  if (existing === undefined && files['TASK.md'] === undefined) write(repo, 'TASK.md', 'Repair the app.\n');
  if (resumeNote !== undefined) {
    write(repo, '.box/bt7-local-context.txt', resumeNote);
    write(repo, 'local-job-context-73c5.txt', 'unfinished local work\n');
  }
  if (publicNote !== undefined) write(repo, 'PUBLIC_NOTE.md', publicNote);
  const created = existing === undefined ? finalizeBounty(planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), title, ...(resumeNote === undefined ? {} : { resumeNote }),  })) : { id: existing.id, };
  // The fixture's bounty names the reward its test asks for (default $0: every default bounty is a $0 bounty, as at BT109; create refuses $0 and the test lever allows it).
  if (existing === undefined) rewriteRecordRaw(repo, created.id, raw => { raw['reward'] = { amount: reward }; });
  if (publicNote !== undefined) {
    // A note from the removed input is a pre-BT15 draft fixture. Its original
    // manifest remains on disk solely to prove read-only draft migration.
    const recordFile = recordFilePath(repo, created.id);
    const record = JSON.parse(readRecordRaw(repo, created.id));
    // A pre-BT15 draft's record carried the snapshot field and its pin at
    // refs/box-bounty/<id> — the folder-era bounty.json is still checked
    // against it. Records made now store neither, so the fixture puts the
    // old shape back by hand.
    if (record.snapshot === undefined && 'plan' in created) {
      record.snapshot = created.plan.snapshot;
      git(repo, ['update-ref', `refs/box-bounty/${record.id}`, created.plan.snapshot.commit]);
    }
    const folder = join(scratch, 'legacy-draft');
    mkdirSync(folder);
    const bytes = JSON.stringify({ ...record.content, id: record.id, title: record.title, createdAt: record.createdAt, snapshot: record.snapshot, note: { file: 'PUBLIC_NOTE.md', text: publicNote } });
    writeFileSync(join(folder, 'bounty.json'), bytes);
    delete record.content;
    record.folder = folder;
    record.manifestSha256 = createHash('sha256').update(bytes).digest('hex');
    record.noteSource = 'authored';
    writeFileSync(recordFile, JSON.stringify(record));
  }
  const stateFile = join(scratch, 'state.json');
  const initial: GhState = { visibility: 'public', private: false, auth: true, account: 'owner', repository, issues: [], comments: [], prs: [], labels: [], calls: [] };
  writeFileSync(stateFile, JSON.stringify(initial));
  const bin = join(scratch, 'bin');
  write(bin, 'standin.cjs', STANDIN);
  if (process.platform === 'win32') {
    linkGh(process.execPath, join(bin, 'gh.exe'));
  } else { write(bin, 'gh', `#!/bin/sh\nexec '${process.execPath}' '${join(bin, 'standin.cjs')}' "$@"\n`); chmodSync(join(bin, 'gh'), 0o755); }
  write(bin, 'gh-preload.cjs', GH_PRELOAD);
  // The owner allowed the tool for all their projects — the world's own
  // settings folder, carried inside scratch so a copy keeps its own answer.
  const settings = join(scratch, 'settings');
  mkdirSync(settings, { recursive: true });
  writeFileSync(join(settings, 'settings.json'), JSON.stringify({ kind: 'box-owner-settings', default: { bounty: 'allowed', at: '2026-10-13T00:00:00.000Z', changes: [] }, projects: {} }, null, 2) + '\n');
  return { repository, repo, bare, scratch, id: created.id, stateFile, bin, settings };
}

// An existing owner repository can use the same K19 stand-in as the ordinary
// fixture. The caller drives real post/PR commands inside run, with no network.
export function githubRepository(repo: string, id: string, repository?: string) {
  const world = makeWorld('Existing repository', {}, undefined, undefined, { repo, id, repository });
  const ownedSettings = process.env['BOX_BOUNTY_SETTINGS_DIR'];
  const isolated = ownedSettings === undefined ? world : { ...world, settings: ownedSettings };
  return { ...contextFor(isolated), run: <T>(action: () => T): T => withGhEnv(isolated, action) };
}

// The gh stand-in's environment for the length of `run`, restored after.
// On Windows the preload and the stand-in path ride NODE_OPTIONS /
// BT6_GH_STANDIN so the gh.exe copy of node can find its script.
function withGhEnv<T>(world: World, run: () => T): T {
  const oldPath = process.env.PATH;
  const oldState = process.env['BT6_GH_STATE'];
  const oldStandin = process.env['BT6_GH_STANDIN'];
  const oldGhProgram = process.env['BT15_GH_PROGRAM'];
  const oldNodeOptions = process.env['NODE_OPTIONS'];
  const oldSettings = process.env['BOX_BOUNTY_SETTINGS_DIR'];
  const oldRemote = process.env['BT8A_GIT_REMOTE'];
  const oldRemoteUrl = process.env['BT6_GH_REMOTE_URL'];
  process.env.PATH = `${world.bin}${delimiter}${oldPath ?? ''}`;
  process.env['BT6_GH_STATE'] = world.stateFile;
  process.env['BT6_GH_STANDIN'] = join(world.bin, 'standin.cjs');
  process.env['BT15_GH_PROGRAM'] = join(world.bin, process.platform === 'win32' ? 'gh.exe' : 'gh');
  process.env['BOX_BOUNTY_SETTINGS_DIR'] = world.settings;
  process.env['BT8A_GIT_REMOTE'] = world.bare;
  process.env['BT6_GH_REMOTE_URL'] = `https://github.com/${world.repository}.git`;
  {
    const preload = join(world.bin, 'gh-preload.cjs').replaceAll('\\', '/');
    process.env['NODE_OPTIONS'] = `${oldNodeOptions ?? ''} --require ${preload}`.trim();
  }
  const originalSpawn = childProcess.spawnSync;
  const transport = new Proxy(originalSpawn, {
    apply(target, receiver, args) {
      const mapped = [...args];
      if (/(?:^|[\\/])git(?:\.exe)?$/i.test(String(args[0])) && Array.isArray(args[1])) {
        // PF25: once a test has made the solver's fork (a second bare remote beside the first), any other GitHub repository is that fork.
        const fork = join(world.scratch, 'fork.git');
        mapped[1] = args[1].map(arg => arg === `https://github.com/${world.repository}.git` ? world.bare : typeof arg === 'string' && existsSync(fork) && /^https:\/\/github\.com\/[^/]+\/[^/]+\.git$/.test(arg) ? fork : arg);
      }
      return Reflect.apply(target, receiver, mapped);
    }
  });
  childProcess.spawnSync = transport;
  syncBuiltinESMExports();
  if (ghInProcess()) useGitHubTransportForTests(inProcessGh(STANDIN));
  try { return run(); }
  finally {
    useGitHubTransportForTests(null);
    childProcess.spawnSync = originalSpawn;
    syncBuiltinESMExports();
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldState === undefined) delete process.env['BT6_GH_STATE']; else process.env['BT6_GH_STATE'] = oldState;
    if (oldStandin === undefined) delete process.env['BT6_GH_STANDIN']; else process.env['BT6_GH_STANDIN'] = oldStandin;
    if (oldGhProgram === undefined) delete process.env['BT15_GH_PROGRAM']; else process.env['BT15_GH_PROGRAM'] = oldGhProgram;
    if (oldNodeOptions === undefined) delete process.env['NODE_OPTIONS']; else process.env['NODE_OPTIONS'] = oldNodeOptions;
    if (oldSettings === undefined) delete process.env['BOX_BOUNTY_SETTINGS_DIR']; else process.env['BOX_BOUNTY_SETTINGS_DIR'] = oldSettings;
    if (oldRemoteUrl === undefined) delete process.env['BT6_GH_REMOTE_URL']; else process.env['BT6_GH_REMOTE_URL'] = oldRemoteUrl;
    if (oldRemote === undefined) delete process.env['BT8A_GIT_REMOTE']; else process.env['BT8A_GIT_REMOTE'] = oldRemote;
  }
}

function contextFor(world: World): GithubFixture {
  const { repo, bare, scratch, id, stateFile, bin } = world;
  const state = (): GhState => JSON.parse(readFileSync(stateFile, 'utf8')) as GhState;
  // Replacing the comments drops the old index -> issue map with them.
  // BT116: a pull request whose head moved loses the merge facts carried over from before, unless this change sets them.
  const update = (change: Partial<GhState>) => {
    const prs = change.prs?.map(pr => { const before = state().prs.find(entry => entry.number === pr.number); return before !== undefined && before.head?.sha !== pr.head?.sha ? { ...pr, ...(pr.state === before.state ? { state: 'open' } : {}), ...(pr.merged === before.merged ? { merged: false } : {}), ...(pr.merged_at === before.merged_at ? { merged_at: null } : {}), ...(pr.merge_commit_sha === before.merge_commit_sha ? { merge_commit_sha: undefined } : {}) } : pr; });
    writeFileSync(stateFile, JSON.stringify({ ...state(), ...(change.comments === undefined ? {} : { commentIssue: {} }), ...change, ...(prs === undefined ? {} : { prs }) }));
  };
  /** Register a pull request head already reachable on the remote. */
  const prCommit = (sha: string, author = 'solver', files = ['app.txt'], base = `box-bounty/${id}`) => {
    const n = state().prs.length + 1;
    git(repo, ['push', bare, `+${sha}:refs/pull/${n}/head`]);
    update({ prs: [...state().prs, { number: n, user: { login: author }, base: { ref: base, repo: { full_name: world.repository } }, head: { sha }, files: files.map(filename => ({ filename })) }] });
  };
  const pr = (author = 'owner', extra: Record<string, string> = {}, base = `box-bounty/${id}`, history = `box-bounty/${id}`): string => {
    const solver = join(scratch, `solver-${state().prs.length}`);
    // Cloned from the bare remote's path — the solver's own origin — so a
    // pull request is pushed exactly like a fork or a branch in-repository.
    git(repo, ['clone', '--single-branch', '--branch', history, bare, solver]);
    silenceGitHousekeeping(solver);
    write(solver, 'app.txt', 'fixed\n');
    for (const [path, content] of Object.entries(extra)) write(solver, path, content);
    git(solver, ['add', '-A']);
    // The pull request number goes into the commit itself: two solver
    // requests answered in the same second would otherwise mint byte-
    // identical commits — same tree, parent, author and message (BT7b flake).
    const n = state().prs.length + 1;
    git(solver, ['-c', 'user.name=solver', '-c', 'user.email=solver@test.invalid', 'commit', '-qm', `fix (pr ${n})`]);
    const sha = git(solver, ['rev-parse', 'HEAD']);
    git(solver, ['push', 'origin', `HEAD:refs/pull/${n}/head`]);
    update({ prs: [...state().prs, { number: n, user: { login: author }, base: { ref: base, repo: { full_name: 'owner/project' } }, head: { sha }, files: ['app.txt', ...Object.keys(extra)].map(filename => ({ filename })) }] });
    return sha;
  };
  return { repo, bare, scratch, id, state, update, pr, prCommit, bin };
}

// The drafted world every fixture test starts from is built once per file
// and copied per test, exactly like the posted world below: makeWorld's
// clone, push and draft are the same forty Git starts whether the test looks
// at them or not. The copy carries its own repo, remote and state — a test
// mutating it cannot touch the master or another copy.
const fixtureMasters = new Map<string, World>();

export function fixture(run: (context: GithubFixture) => void, title = 'Repair app', files: Record<string, string> = DEFAULT_FILES, resumeNote?: string, publicNote?: string, reward = 0) {
  const key = JSON.stringify({ title, files, resumeNote: resumeNote ?? null, publicNote: publicNote ?? null, reward });
  let master = fixtureMasters.get(key);
  if (master === undefined) { master = makeWorld(title, files, resumeNote, publicNote, undefined, reward); fixtureMasters.set(key, master); }
  const world = cloneWorld(master, runRoot('bt6a'), join(runRoot('bt6a-repo'), 'repo'));
  withGhEnv(world, () => run(contextFor(world)));
}

// A posted bounty with a pull request waiting, built ONCE per test file and
// copied per test: the clone, post, solver branch and collection —
// roughly forty Git starts each — happen once; a test that only needs the
// posted world gets a full copy and pays nothing. A test mutating its copy
// cannot touch the master or another copy: the copy carries its own repo,
// remote, record, state file and solver branches.
interface PostedOptions {
  /** The account the waiting pull request is recorded from. */
  readonly prAuthor?: string;
  /** Collect the waiting PR too — the test starts with one recorded attempt. */
  readonly collected?: boolean;
  /** The repository's file set — the default world when omitted. */
  readonly files?: Record<string, string>;
  /** The reward the bounty names, whole dollars; 0 when omitted (the world every test starts from). */
  readonly reward?: number;
}

interface PostedWorld extends World {
  readonly prSha: string;
}

const postedMasters = new Map<string, PostedWorld>();

function buildPostedMaster(options: Required<PostedOptions>): PostedWorld {
  const world = makeWorld('Repair app', options.files, undefined, undefined, undefined, options.reward);
  const context = contextFor(world);
  const prSha = withGhEnv(world, () => {
    postBounty(world.repo, world.id, 'github');
    const sha = context.pr(options.prAuthor);
    if (options.collected) lookBounty(world.repo, world.id, 1);
    return sha;
  });
  return { ...world, prSha };
}

function cloneWorld<M extends World & { readonly prSha?: string }>(master: M, scratch: string, repo: string): M {
  // preserveTimestamps is not cosmetic: .git/index caches each file's stat
  // data, and a copy with fresh mtimes makes the first index read rewrite it —
  // a fingerprint drift no tool action caused. The refresh below warms the
  // fields timestamps cannot carry (ctime, inode): the copy's index then
  // matches its own worktree, as a warm checkout's would.
  //
  // K38 second line: silenceGitHousekeeping stops fixture git from running
  // background work, but the copy can still race a file that any other
  // process removes mid-walk — cpSync's C++ fast path reports a vanished
  // source entry as ENOENT naming the *destination* directory (syscall cp).
  // Retry once on ENOENT only; a second failure is a real problem, not a race.
  try {
    cpSync(master.scratch, scratch, { recursive: true, preserveTimestamps: true });
    cpSync(master.repo, repo, { recursive: true, preserveTimestamps: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    rmSync(scratch, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
    cpSync(master.scratch, scratch, { recursive: true, preserveTimestamps: true });
    cpSync(master.repo, repo, { recursive: true, preserveTimestamps: true });
  }
  git(repo, ['update-index', '--refresh']);
  const bare = join(scratch, 'remote.git');
  const bin = join(scratch, 'bin');
  const stateFile = join(scratch, 'state.json');
  // The copy's own remote indirection names its own bare remote, never the
  // master's: otherwise every git transport would reach the shared world.
  const configPath = join(repo, '.git', 'config');
  writeFileSync(configPath, readFileSync(configPath, 'utf8').replaceAll(master.bare.replaceAll('\\', '/'), bare.replaceAll('\\', '/')));
  const record = JSON.parse(readRecordRaw(repo, master.id));
  if (record.folder !== undefined) {
    record.folder = join(scratch, 'legacy-draft');
    writeRecordRaw(repo, master.id, JSON.stringify(record));
  }
  // The gh launcher needs no path rewrite on Windows — gh.exe is node itself
  // and finds its script through BT6_GH_STANDIN, which withGhEnv rebinds to
  // this copy. The cp above made a byte copy, though: relink so each launch
  // pays node's own start cost, never a fresh-binary scan. POSIX launchers
  // embed the path and are rewritten instead.
  if (process.platform === 'win32') { rmSync(join(bin, 'gh.exe')); linkGh(process.execPath, join(bin, 'gh.exe')); }
  else { write(bin, 'gh', `#!/bin/sh\nexec '${process.execPath}' '${join(bin, 'standin.cjs')}' "$@"\n`); chmodSync(join(bin, 'gh'), 0o755); }
  // The posted world (issue, PRs, comments) is part of the copy; the call log
  // is each test's own observation, so it starts empty.
  writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), calls: [] }));
  // The world's own settings folder copied with the rest of scratch — the
  // copy answers its own owner decision, never the master's and never the
  // suite's shared one.
  return { repository: master.repository, repo, bare, scratch, id: master.id, stateFile, bin, settings: join(scratch, 'settings'), prSha: master.prSha } as M;
}

export function postedFixture(run: (context: GithubFixture & { readonly waitingPr: string }) => void, options: PostedOptions = {}) {
  const settled = { prAuthor: options.prAuthor ?? 'owner', collected: options.collected ?? false, files: options.files ?? DEFAULT_FILES, reward: options.reward ?? 0 };
  const key = JSON.stringify(settled);
  let master = postedMasters.get(key);
  if (master === undefined) { master = buildPostedMaster(settled); postedMasters.set(key, master); }
  const world = cloneWorld(master, runRoot('posted-scratch'), join(runRoot('posted-repo'), 'repo'));
  withGhEnv(world, () => run({ ...contextFor(world), waitingPr: world.prSha }));
}


// K24: one whole journey split across consecutive `it`s shares ONE world —
// the steps are the same story told in file order, so they run against a
// single built world instead of a fresh clone each (fixture()'s per-test
// copy stays the default for anything that stands alone). `run` wraps a
// step's body in the stand-in environment exactly as fixture() does, so
// each step is still a real `it` whose own time the runner measures.
export function sharedFixture(title = 'Repair app', files: Record<string, string> = DEFAULT_FILES, reward = 0) {
  const world = makeWorld(title, files, undefined, undefined, undefined, reward);
  return { ...contextFor(world), run: <T>(action: () => T): T => withGhEnv(world, action) };
}

// The posted-world variant for a split journey that starts posted.
export function sharedPostedFixture(options: PostedOptions = {}) {
  const settled = { prAuthor: options.prAuthor ?? 'owner', collected: options.collected ?? false, files: options.files ?? DEFAULT_FILES, reward: options.reward ?? 0 };
  const world = buildPostedMaster(settled);
  return { ...contextFor(world), waitingPr: world.prSha, run: <T>(action: () => T): T => withGhEnv(world, action) };
}

/** The commit `apply <id> <n> <commit>` names for pull request n: the solution look collected, else the head the stand-in holds. */
export function commitFor(repo: string, id: string, n: number): string | undefined {
  try {
    const attempt = attemptsOf(loadRecord(repo, id)).find(candidate => candidate.n === n || candidate.pullRequest === n);
    if (attempt !== undefined) return attempt.commit;
  } catch { /* no record here: the stand-in answers */ }
  return prHead(n);
}

/** The head a pull request holds on the stand-in now, read from the state file the fixture points the process at (BT6_GH_STATE). Undefined when no stand-in runs. */
export function prHead(n: number): string | undefined {
  const file = process.env['BT6_GH_STATE'];
  if (file === undefined) return undefined;
  return (JSON.parse(readFileSync(file, 'utf8')) as GhState).prs.find(pr => pr.number === n)?.head.sha;
}

/** The head a pull request holds on the stand-in now: the commit `apply <id> <n> <commit>` names. Undefined when there is no such pull request. */
export function headOfPull(g: Pick<GithubFixture, 'state'>, n: number): string | undefined {
  return g.state().prs.find(pr => pr.number === n)?.head.sha;
}

export function refused(action: () => unknown, reason: string) {
  try { action(); expect.unreachable('expected a refusal'); }
  catch (error) { expect(error).toBeInstanceOf(BountyRefused); expect(error).toMatchObject({ reason }); }
}
