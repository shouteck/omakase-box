import { planBounty } from './owner-settings.js';
import { postToGitHub, statusGitHub } from './github-solver.js';
import { linkSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeBounty, finalizeBounty, loadRecord, renderStatus } from '../../../packages/box-bounty/index.js';
import { fixture } from './github-fixture.js';
import { refreshGitHubStatus } from '../../../packages/box-bounty/github.js';
import { postBounty, scanText, settingsFile } from '../../../packages/box-bounty/index.js';
import { git, makeRepo, ROOT, runRoot, write, writeRecordRaw } from './support.js';

const bytes = (repo: string, name: string) => readFileSync(join(repo, name));
const setup = (files: Record<string, string>) => makeRepo({ 'TASK.md': 'Fix the sum.\n', ...files });
const draft = (repo: string) => finalizeBounty(planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), }));
const block = (repo: string, name: string) => /<!-- box-bounty -->[\s\S]*?<!-- \/box-bounty -->/.exec(bytes(repo, name).toString('utf8'))?.[0];




it('the tool scanner finds no secret-shaped literal in the added candidate diff', () => {
  for (const mode of [['master...HEAD'], [], ['--cached']]) {
    const result = spawnSync('git', ['-c', `safe.directory=${ROOT.replaceAll('\\', '/').replace(/\/+$/, '')}`, 'diff', ...mode, '--no-ext-diff', '--no-textconv', '--unified=0'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    expect(result.status, result.stderr).toBe(0);
    const added = result.stdout.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).map(line => line.slice(1)).join('\n');
    expect(scanText('BT8b-added-diff', added).map(hit => `${hit.line}: ${hit.rule}`)).toEqual([]);
  }
});


