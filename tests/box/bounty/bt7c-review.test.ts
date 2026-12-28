import { commitFor } from './github-fixture.js';
import { collectPullRequest, applyGitHub, closeGitHub, statusGitHub } from './github-solver.js';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, BountyRefused, closeBounty, loadRecord, lookBounty, postBounty, renderHelp, renderStatus, resolveRepoRoot } from '../../../packages/box-bounty/index.js';
import { postedFixture, sharedPostedFixture } from './github-fixture.js';
import { CLI_DIST, git, makeRepo, readRecord, runRoot, write, writeRecord, writeRecordRaw } from './support.js';


// The done-when asks for one test that searches every message the tool can
// print for the removed names. The corpus below is the reachable surface:
// every renderer (help, describe with and without a repository, the rules
// block, the open-bounties line, status in each mode), status over records
// in every reachable stage — every
// refusal a command path can raise, and the built CLI's own output for the
// journey and its usage errors. `omakase-box <removed>` is the pattern: a
// command name the output *recommends*. The refusal echo `bounty answer
// refused (command-removed)` lacks the `box ` prefix and stays a statement
// of what was typed, never a suggestion.
// BT63: a removed command is named by either spelling: `omakase-box <removed>` now, `box bounty <removed>` in old stored text.
const REMOVED_NAME = /\b(?:box bounty|omakase-box) (?:answer|questions|reply|undo|reject|withdraw|remind|confirm)\b/;

describe('no output names a removed command', () => {
  // One posted world for the whole scan (K24): the single corpus `it` ran
  // past half its limit. The corpus and the grab helper live at describe
  // scope so each leg adds to the same accumulation — same scans, same
  // order, the leak check last.
  const world = sharedPostedFixture();
  const context = world;
  const { repo, id } = world;
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args, '--repo', repo], { encoding: 'utf8' });
  const corpus: Record<string, string> = {};
  const scan = (name: string, text: string): void => { corpus[name] = (corpus[name] ?? '') + '\n' + text; };
  // Refusals from each command path, collected as printed text.
  const grab = (fn: () => unknown): void => {
    try { fn(); } catch (error) {
      if (error instanceof BountyRefused) { scan('refusals', `refused (${error.reason}): ${error.message}`); return; }
      throw error;
    }
  };

  it('scans every renderer and every stored-record path the tool can reach', () => world.run(() => {
    // The comments path reads GitHub live — scan it while the stand-in still
    // answers, with a stranger's comment on the wire.
    context.update({ comments: [{ body: 'a question from a solver', user: { login: 'stranger' }, created_at: '2026-10-12T01:00:00Z' }] });
    scan('status-comments', statusGitHub(repo, { id, comments: true }));

    // A corrupt record exercises the not-a-readable-record line, and ended
    // records in stages only removed commands could leave cover the ended
    // renderings and their next steps.
    writeRecordRaw(repo, 'bt-corrupt', 'not json {');
    for (const [index, stage] of (['rejected', 'withdrawn', 'undone'] as const).entries()) {
      write(repo, `${stage}.md`, `legacy ${stage}\n`);
      const made = postBounty({ root: repo, taskPath: join(repo, `${stage}.md`), reward: '1' });
      if (made.outcome !== 'posted') throw new Error(made.outcome);
      const record = readRecord(repo, made.record.id);
      record.stage = stage;
      record.events = [...record.events, { stage, at: `2026-10-12T00:00:0${index}Z` }];
      writeRecord(repo, record);
    }

    context.update({ fail: '/issues' }); // GitHub cannot refresh — stored text is what prints

    scan('help', renderHelp());
    scan('status', statusGitHub(resolveRepoRoot(repo)));
    // A posted bounty is read from GitHub, so with GitHub unreadable asking about it refuses by reason.
    for (const [name, options] of [['status-id', { id }], ['status-full', { id, full: true }], ['status-comments-stale', { id, comments: true }]] as const) {
      try { scan(name, statusGitHub(repo, options)); } catch (error) { if (error instanceof BountyRefused) scan(name, `refused (${error.reason}): ${error.message}`); else throw error; }
    }
  }));

  it('scans every refusal a command path can raise', () => world.run(() => {
    grab(() => loadRecord(repo, 'bt-000000000000'));
    grab(() => postBounty({ root: repo, taskPath: join(repo, 'missing.md'), reward: '1' }));
    grab(() => postBounty({ root: repo, taskPath: join(repo, 'TASK.md') }));
    grab(() => lookBounty(repo, id, 99));
    grab(() => lookBounty(repo, id, 1000));
    grab(() => applyBounty(repo, id, 99, { commit: commitFor(repo, id, Number(99)) ?? '' }));
    context.update({ fail: undefined }); // a post reads the open issues first
    write(repo, 'close-me.md', 'close me\n');
    const ended = postBounty({ root: repo, taskPath: join(repo, 'close-me.md'), reward: '1' });
    if (ended.outcome !== 'posted') throw new Error(ended.outcome);
    grab(() => closeGitHub(repo, ended.record.id, '   ')); // empty reason refused
    grab(() => closeGitHub(repo, ended.record.id));
    grab(() => applyBounty(repo, ended.record.id)); // already-ended
  }));

  it('scans the built CLI journey output', () => world.run(() => {
    // The built CLI's own output: the journey and the removed-name refusals.
    if (!existsSync(CLI_DIST)) throw new Error('packages/box-cli/dist/cli.js is missing — run the build first');
    for (const args of [['help'], ['status'], ['status', id], ['status', id, '--full'], ['status', id, '--comments'], ['look', id, '1'], ['close', id, '--reason'], ['frobnicate']]) {
      const run = cli(...args);
      scan(`cli-${args.join(' ')}`, `${run.stdout}\n${run.stderr}`);
    }
  }));

  it('scans the removed-name refusals and checks the corpus', () => world.run(() => {
    for (const gone of ['answer', 'questions', 'reply', 'undo', 'reject', 'withdraw', 'remind', 'confirm']) {
      const run = cli(gone, id);
      expect(run.status).toBe(3);
      expect(run.stderr).toContain('command-removed');
      scan(`cli-removed-${gone}`, run.stderr);
    }

    const leaks = Object.entries(corpus).filter(([, text]) => REMOVED_NAME.test(text)).map(([name]) => name);
    expect(leaks, `removed command names printed by: ${leaks.join(', ')}`).toEqual([]);
  }));
});
