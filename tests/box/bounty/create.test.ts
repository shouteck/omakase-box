import { planBounty } from './owner-settings.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BountyRefused, finalizeBounty, loadRecord, renderPreview } from '../../../packages/box-bounty/index.js';
import type { BountyResult, CreateOptions } from '../../../packages/box-bounty/index.js';
import { git, listTree, makeRepo, runRoot, write } from './support.js';

// The create flow end to end: preview first, the folder written or a named
// refusal. Checks were removed on 11 October 2026 — create neither accepts nor
// runs a command, and the listing carries no check section and no level.

function repoWithTask(files: Record<string, string>): string {
  const repo = makeRepo(files);
  write(repo, 'TASK.md', 'Make the check pass.\n');
  return repo;
}

function options(repo: string, extra: Partial<CreateOptions> = {}): CreateOptions {
  return {
    repoPath: repo,
    title: 'make the check pass',
    taskPath: join(repo, 'TASK.md'),
    ...extra
  };
}

const readDraft = (result: BountyResult) => ({ ...result.plan, ...loadRecord(result.plan.repoRoot, result.id).content });

describe('bounty create end to end', () => {

  // @guards C1
  it('refuses a negation line in .boxignore instead of silently ignoring it', () => {
    const repo = repoWithTask({ 'src/x.py': 'x\n', '.boxignore': '!keep-this.txt\n' });
    try {
      planBounty(options(repo));
      expect.unreachable('expected refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(BountyRefused);
      expect((error as BountyRefused).reason).toBe('invalid-boxignore');
    }
  });
});

describe('BT3b — fewer things to supply', () => {
  
  it('derives the title from the task\'s first non-empty line; --title still wins', () => {
    const repo = repoWithTask({ 'src/x.py': 'x\n' });
    write(repo, 'TASK.md', '\n\n  Make the check pass.\nwith more detail below\n');
    const derived = planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), });
    expect(derived.title).toBe('Make the check pass.');
    const blank = planBounty({ repoPath: repo, title: '   ', taskPath: join(repo, 'TASK.md'), });
    expect(blank.title).toBe('Make the check pass.');
    const given = planBounty({ repoPath: repo, title: 'given title', taskPath: join(repo, 'TASK.md'), });
    expect(given.title).toBe('given title');
  });
});
