import { setImmediate } from 'node:timers/promises';
import { BountyRefused } from './errors.js';
import { GitHubReadDeadlineReached } from './gh.js';
import { readOpenPullRequests } from './collect.js';
import { acceptanceOf } from './accept.js';
import { isObject,readOnlyApi } from './gh.js';
import { forgetReads } from './git.js';
import { isOpenStage } from './record.js';
import { readStoredSnapshot } from './store.js';

export interface WaitSolution { readonly pullRequest: number; readonly commit: string; readonly url: string; readonly author: string }
export interface WaitOptions {
  readonly id: string;
  readonly timeoutSeconds: number;
  readonly pollSeconds?: number;
  /** When the wait began, when something was read before the first poll. */
  readonly since?: number;
}
export interface WaitDependencies {
  readonly now: () => number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly read: () => readonly WaitSolution[];
  readonly signal: AbortSignal;
}
export interface WaitResult {
  readonly schema: 'box-bounty/status-wait@2';
  readonly id: string;
  readonly outcome: 'solution' | 'accepted' | 'ended' | 'timeout' | 'cancelled';
  readonly timeoutSeconds: number;
  readonly pollSeconds: number;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly polls: number;
  readonly solutions: readonly WaitSolution[];
}

export async function waitForSolutions(options: WaitOptions, deps: WaitDependencies): Promise<WaitResult> {
  const start = options.since ?? deps.now();
  const deadline = start + options.timeoutSeconds * 1000;
  const pollSeconds = options.pollSeconds ?? 30;
  let polls = 0;
  const finish = (outcome: WaitResult['outcome'], solutions: readonly WaitSolution[] = []): WaitResult => ({
    schema: 'box-bounty/status-wait@2', id: options.id, outcome, timeoutSeconds: options.timeoutSeconds, pollSeconds,
    startedAt: new Date(start).toISOString(), endedAt: new Date(deps.now()).toISOString(), polls, solutions
  });
  for (;;) {
    if (deps.signal.aborted) return finish('cancelled');
    if (deps.now() >= deadline) return finish('timeout');
    let solutions: readonly WaitSolution[];
    try { polls++; solutions = deps.read(); }
    catch (error) {
      await setImmediate();
      if (deps.signal.aborted) return finish('cancelled');
      if (error instanceof GitHubReadDeadlineReached) return finish('timeout');
      if (error instanceof BountyRefused) throw error;
      throw new BountyRefused('wait-upstream-unreadable', 'the wait could not read solutions from GitHub; nothing changed; next: run the wait again');
    }
    await setImmediate();
    if (deps.signal.aborted) return finish('cancelled');
    if (solutions.length > 0) return finish('solution', solutions);
    const remaining = deadline - deps.now();
    if (remaining <= 0) return finish('timeout');
    await deps.sleep(Math.min(pollSeconds * 1000, remaining), deps.signal);
  }
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> => new Promise(resolve => {
  if (signal.aborted) { resolve(); return; }
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done, { once: true });
});

/** A bounty that is accepted or ended has nothing to wait for; otherwise every open solution of another account counts,
    so one that is already open is returned at once. */
export async function waitBounty(root: string, id: string, timeoutSeconds: number, signal: AbortSignal): Promise<WaitResult> {
  const record = readStoredSnapshot(root, id);
  if (record === null) throw new BountyRefused('unknown-bounty', `no bounty ${id} — this project has no record for it; nothing changed; next: omakase-box status`);
  const testMs = process.env['BOX_BOUNTY_WAIT_POLL_MS_FOR_TESTS'];
  const pollSeconds = testMs !== undefined && /^\d+$/.test(testMs) && Number(testMs) >= 1 && Number(testMs) < 30000 ? Number(testMs) / 1000 : 30;
  const at = new Date().toISOString();
  const over = (outcome: 'accepted' | 'ended'): WaitResult => ({ schema: 'box-bounty/status-wait@2', id, outcome, timeoutSeconds, pollSeconds, startedAt: at, endedAt: new Date().toISOString(), polls: 0, solutions: [] });
  if (!isOpenStage(record.stage)) return over(record.stage === 'applied' ? 'accepted' : 'ended');
  const publication = record.github;
  if (publication?.state !== 'posted' || publication.issue === null) throw new BountyRefused('wait-not-posted', `${id} has no posted bounty to wait for; nothing changed; next: omakase-box status ${id}`);
  const since = Date.now();
  const deadline = since + timeoutSeconds * 1000;
  const issue = readOnlyApi(root, `repos/${publication.repository}/issues/${publication.issue.number}`, deadline);
  if (isObject(issue) && issue['state'] === 'closed') {
    const accepted = acceptanceOf(root, id, publication.repository, publication.issue.number, publication.account, publication.branch, publication.commit);
    return over(accepted === null ? 'ended' : 'accepted');
  }
  return waitForSolutions({ id, timeoutSeconds, pollSeconds, since }, {
    now: Date.now, sleep, signal,
    read: () => {
      forgetReads();
      return readOpenPullRequests(root, publication, { readOnly: true, deadline })
        .filter(pr => pr.author.toLowerCase() !== publication.account.toLowerCase())
        .map(pr => ({ pullRequest: pr.n, commit: pr.commit, url: `https://github.com/${publication.repository}/pull/${pr.n}`, author: pr.author }));
    }
  });
}

export function renderWait(result: WaitResult): string {
  if (result.outcome === 'solution') return [
    `${result.id} — solution`, ...result.solutions.map(pr => `#${pr.pullRequest} ${pr.commit.slice(0, 12)} ${pr.url}`),
    `next: omakase-box status ${result.id} shows them; omakase-box look ${result.id} <number> reads one and shows its change`
  ].join('\n');
  if (result.outcome === 'accepted') return `${result.id} — accepted — a solution is accepted already; nothing changed\nnext: omakase-box status ${result.id}`;
  if (result.outcome === 'ended') return `${result.id} — ended — the bounty is closed; nothing changed\nnext: omakase-box status ${result.id}`;
  if (result.outcome === 'cancelled') return `${result.id} — cancelled — nothing changed\nnext: run the wait again or omakase-box status ${result.id}`;
  return `${result.id} — timeout — no solution arrived within ${result.timeoutSeconds} s; nothing changed\nnext: run the wait again or omakase-box status ${result.id}`;
}
