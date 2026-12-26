import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { CLI_DIST, makeRepo, runRoot } from './support.js';

const cli = (cwd: string, args: string[]) => spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: 'utf8' });
const createDraft = (repo: string): string => {
  const run = cli(repo, ['bounty', 'create', '--reward', '1', '--task', 'TASK.md']);
  expect(run.status).toBe(0);
  return /bt-[a-f0-9]{12}/.exec(run.stdout)![0];
};

it('bare bounty gives a cold overview, open work and the next command', () => {
  const repo = makeRepo({ 'TASK.md': 'task\n' });
  const id = createDraft(repo);
  const result = cli(repo, ['bounty']);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('outside solver');
  expect(result.stdout).toContain(id);
  expect(result.stdout).toContain('next:');
  expect(cli(runRoot('plain-overview'), ['bounty', '--repo', repo]).stdout).toContain(id);
  // Outside a checkout the bare overview prints the help text (no "need a repository" line).
  expect(cli(runRoot('plain-overview'), ['bounty']).stdout).toContain('hand off coding work');
});
