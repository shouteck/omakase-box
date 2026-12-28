import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { fixture, unpostedFixture } from './github-fixture.js';
import { CLI_DIST, fingerprint, recordIds, runRoot, write } from './support.js';

const cli = (repo: string, args: string[], input?: string) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: repo, encoding: 'utf8', env: process.env, ...(input === undefined ? {} : { input }) });
it('global help advertises the post options and its preview', () => {
  const result = spawnSync(process.execPath, [CLI_DIST, '--help'], { encoding: 'utf8', env: process.env });
  expect(result.status, result.stderr).toBe(0);
  const lines = result.stdout.split('\n');
  expect(lines.find(line => line.includes('post --task <file> --reward <dollars>'))).toBeDefined();
  expect(lines.find(line => line.includes('--preview shows what becomes public'))).toBeDefined();
});

it('the network guard refuses an unregistered gh executable even inside a fixture-shaped path', () => {
  const root = runRoot('BT15-unregistered-gh');
  const program = join(root, 'gh.exe');
  const marker = join(root, 'executed');
  copyFileSync(process.execPath, program);
  const result = spawnSync(program, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe('real GitHub disabled in bounty tests');
  expect(existsSync(marker)).toBe(false);
});

it('the network guard refuses shell gh regardless of a fixture-shaped argument', () => {
  const root = runRoot('BT15-shell-gh');
  const marker = join(root, 'executed');
  const command = `"${process.execPath}" -e "require('node:fs').writeFileSync(${JSON.stringify(marker).replaceAll('"', "'")}, 'ran')" & rem gh box-bt1-`;
  const result = process.platform === 'win32'
    ? spawnSync(process.env['COMSPEC'] ?? 'cmd.exe', ['/d', '/s', '/c', command], { encoding: 'utf8', env: process.env })
    : spawnSync('sh', ['-c', `touch '${marker}' # gh box-bt1-`], { encoding: 'utf8', env: process.env });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe('real GitHub disabled in bounty tests');
  expect(existsSync(marker)).toBe(false);
});

it('only the active fixture gh path is registered, including inherited children and nested restoration', () => {
  const before = process.env['BT15_GH_PROGRAM'];
  let outer: string | undefined;
  fixture(() => {
    outer = process.env['BT15_GH_PROGRAM'];
    expect(outer).toBeDefined();
    const child = spawnSync(process.execPath, ['-e', `const cp = require('node:child_process'); const r = cp.spawnSync(process.env.BT15_GH_PROGRAM, ['version'], { encoding: 'utf8', env: process.env }); process.stdout.write(r.stdout); process.exit(r.status);`], { encoding: 'utf8', env: process.env });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toBe('gh version 2.40.0\n');
    fixture(() => {
      expect(process.env['BT15_GH_PROGRAM']).not.toBe(outer);
      const blocked = spawnSync(outer!, ['version'], { encoding: 'utf8', env: process.env });
      expect(blocked.status).toBe(1);
      expect(blocked.stderr).toBe('real GitHub disabled in bounty tests');
    });
    expect(process.env['BT15_GH_PROGRAM']).toBe(outer);
  });
  expect(process.env['BT15_GH_PROGRAM']).toBe(before);
  const blocked = spawnSync(outer!, ['version'], { encoding: 'utf8', env: process.env });
  expect(blocked.status).toBe(1);
  expect(blocked.stderr).toBe('real GitHub disabled in bounty tests');
});

it.each(['look', 'apply'])('%s refuses its retired folder spelling without changing anything on GitHub or the folder', command => fixture(({ repo, id, state: remote }) => {
  const old = join(runRoot('BT15-old-folder'), 'existing');
  write(old, 'keep.txt', 'owner folder stays\n');
  const before = fingerprint(repo);
  for (const args of [[command, id, '--from', old], [command, id, `--from=${old}`]]) {
    const result = cli(repo, args);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('(folder-delivery-retired)');
  }
  expect(fingerprint(repo)).toEqual(before);
  expect(remote().issues[0]!.state).toBe('open');
  expect(readFileSync(join(old, 'keep.txt'), 'utf8')).toBe('owner folder stays\n');
}));

it('a task on standard input is posted as it was given, creates no task file and leaves an existing sibling untouched', () => unpostedFixture(({ repo, state: remote }) => {
  const old = join(dirname(repo), 'bounties/repair-the-app');
  write(old, 'keep.txt', 'owner folder stays\n');
  const before = fingerprint(repo);
  const task = '# Repair the input flow. More detail for the solver.\nI tried the <guest> route twice.\n';
  const result = cli(repo, ['post', '--reward', '1', '--task', '-'], task);
  expect(result.status, result.stderr).toBe(0);
  expect(remote().issues[0]!.title).toContain('Repair the input flow.');
  expect(remote().issues[0]!.body).toContain('I tried the &lt;guest> route twice.');
  expect(remote().issues[0]!.body).not.toContain('need another view');
  expect(fingerprint(repo)).toEqual(before);
  expect(readFileSync(join(old, 'keep.txt'), 'utf8')).toBe('owner folder stays\n');
  expect(readdirSync(old)).toEqual(['keep.txt']);
}));

it('empty standard input is missing-task: no file and nothing on GitHub', () => unpostedFixture(({ repo, state: remote }) => {
  const result = cli(repo, ['post', '--reward', '1', '--task', '-'], ' \n');
  expect(result.status).toBe(3);
  expect(result.stderr).toContain('(missing-task)');
  expect(result.stderr).toContain('standard input');
  expect(recordIds(repo)).toEqual([]);
  expect(remote().issues).toEqual([]);
}));

it('post --preview describes the publication and counts uncommitted work as not included', () => unpostedFixture(({ repo }) => {
  write(repo, 'app.txt', 'uncommitted owner progress\n');
  const result = cli(repo, ['post', '--task', 'TASK.md', '--reward', '1', '--preview']);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('Issue title:');
  expect(result.stdout.split('\n')).toContain('Not included: 1 uncommitted file(s).');
  expect(result.stdout).not.toContain('would ship:');
}));
