// BT82: every place the tool can send something off this machine, found by the parser walk in exit-sites.ts and held
// here as an exact list. A new exit fails this test until it is listed (and, from BT83, put behind the one door); a
// walker that stops finding things fails the minimum. Entries are `kind file function`, not lines: lines move.
import { describe, expect, it } from 'vitest';
import { collectExits, missingPlumbing } from './exit-sites.js';

const EXPECTED = [
  // Git pushes
  'git-push packages/box-bounty/close.ts finishBranch', // P5: the accepted head, so GitHub marks the pull request merged
  'git-push packages/box-bounty/close.ts finishBranch', // P5: the branch removed
  'git-push packages/box-bounty/post.ts make', // the branch of a new bounty
  'git-push packages/box-bounty/post.ts undo', // DK1: a post that failed removes the branch it pushed
  // GitHub writes (a payload or a method, or a GraphQL mutation)
  'github-write packages/box-bounty/accept.ts postComment', // BT105: accept posts the decision comment
  'github-write packages/box-bounty/accept.ts setIssueState', // BT105: accept closes (state only)
  'github-write packages/box-bounty/edit.ts editBounty',
  'github-write packages/box-bounty/gh.ts ensureLabel',
  'github-write packages/box-bounty/post.ts createIssue',
  'github-write packages/box-bounty/attempt.ts forkOf', // BT115: submit makes the solver's fork when it cannot push
  'github-write packages/box-bounty/attempt.ts markReady', // BT115: a draft from the older tool becomes ready
  'github-write packages/box-bounty/attempt.ts openPullRequest', // BT115: submit opens the one pull request
  'board-send packages/box-bounty/board.ts tellAccepted', // the tool tells the website about an accept
  'board-send packages/box-bounty/board.ts tellChanged', // SR1: edit, close and submit tell the website of a change
  'board-send packages/box-bounty/board.ts tellPosted', // WP1: and about a post
  'git-push packages/box-bounty/attempt.ts pushBranch', // BT115: submit pushes the solver's branch, never forced
].sort();

describe('BT82: the exits', () => {
  const sites = collectExits();
  const found = sites.map(s => `${s.kind} ${s.file} ${s.fn}`).sort();

  it('lists every outward call exactly', () => {
    expect(found, sites.map(s => `${s.kind} ${s.file}:${s.line} ${s.fn} — ${s.detail}`).join('\n')).toEqual(EXPECTED);
  });

  it('finds at least the 11 outward sends the tool has, so a broken walker cannot pass empty', () => {
    expect(sites.filter(s => s.kind !== 'graphql-read').length).toBeGreaterThanOrEqual(11);
  });

  it('finds no way out it cannot name', () => {
    expect(sites.filter(s => s.kind === 'unknown')).toEqual([]);
  });

  it('still finds the plumbing every exit runs through', () => {
    expect(missingPlumbing()).toEqual([]);
  });
});
