import { planBounty } from './owner-settings.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { finalizeBounty } from '../../../packages/box-bounty/index.js';
import type { CreateOptions } from '../../../packages/box-bounty/index.js';
import { makeRepo, readRecord, ROOT, write } from './support.js';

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

describe('BT72: the stored tool label', () => {
  it("a new record's content.tool is the real package name and version, not the old hard-coded label", () => {
    const repo = repoWithTask({ 'src/app.py': 'x\n' });
    const result = finalizeBounty(planBounty(options(repo)));
    const packageVersion = (JSON.parse(readFileSync(join(ROOT, 'packages', 'box-cli', 'package.json'), 'utf8')) as { version: string }).version;
    expect(readRecord(repo, result.id).content?.tool).toBe(`omakase-box@${packageVersion}`);
  });
});
