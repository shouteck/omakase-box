// reads: scripts/suite.mjs, .github/workflows/verify.yml
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SYSTEMS = 'os: ${{ fromJSON(needs.select.outputs.systems) }}';
const root = fileURLToPath(new URL('../../', import.meta.url));

it('CI shards refuse missing, malformed, duplicate and out-of-range values before running tests', () => {
  for (const args of [[], ['0/4'], ['5/4'], ['1/0'], ['1'], ['1.5/4'], ['1/4/5'], ['1/9007199254740992'], ['1/4', '--shard', '2/4']]) {
    const run = spawnSync(process.execPath, ['scripts/suite.mjs', 'box', '--suite', 'bounty', '--shard', ...args], { cwd: root, encoding: 'utf8' });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('Invalid --shard');
    expect(run.stdout).not.toContain('Test Files');
  }
});

// K77: a job's matrix is systems x shards x shard minus its exclude rows; expand it the way GitHub does.
const expand = (job: string, systems: Record<string, number>) => {
  const list = (name: string): number[] => JSON.parse(new RegExp(`^        ${name}: (\\[.*\\])$`, 'm').exec(job)![1]!);
  const excluded = [...job.matchAll(/^          - \{ (.+) \}$/gm)].map(row => Object.fromEntries(row[1]!.split(', ').map(pair => pair.split(': '))) as Record<string, string>);
  return Object.entries(systems).map(([os, count]) => {
    const rows = list('shards').flatMap(shards => list('shard').map(shard => ({ os, shards: String(shards), shard: String(shard) })))
      .filter(row => !excluded.some(rule => Object.entries(rule).every(([key, value]) => row[key as keyof typeof row] === value)));
    return { os, count, shards: rows.map(row => Number(row.shards)), shard: rows.map(row => Number(row.shard)) };
  });
};

it('CI keeps every OS in independent bounty, kitchen and platform jobs with complete shard indices', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/verify.yml', import.meta.url), 'utf8');
  const bounty = workflow.slice(workflow.indexOf('  bounty:'), workflow.indexOf('  kitchen:'));
  expect(bounty).toContain(SYSTEMS);
  expect(bounty).not.toContain('include:');
  // K83: Linux five shards, Windows four, macOS two. Each OS gets exactly its count, numbered 1..count, every row of the count.
  for (const { os, count, shards, shard } of expand(bounty, { 'windows-2025': 4, 'macos-15': 2, 'ubuntu-24.04': 5 })) {
    expect(shard, os).toEqual(Array.from({ length: count }, (_, index) => index + 1));
    expect(shards, os).toEqual(Array(count).fill(count));
  }
  expect(bounty).toContain('box --suite bounty --shard ${{ matrix.shard }}/${{ matrix.shards }}');
  expect(bounty).not.toContain('playwright install');
  expect(bounty).toContain('actions/setup-python@');
  // K83: the platform has three Linux shards, two Windows shards and two macOS shards; its jobs run on push and full runs only.
  const platform = workflow.slice(workflow.indexOf('  platform:'), workflow.indexOf('\n  # K50: the production', workflow.indexOf('  platform:')));
  expect(platform).toContain(SYSTEMS);
  expect(platform).toContain('node scripts/suite.mjs platform --shard ${{ matrix.shard }}/${{ matrix.shards }}');
  for (const { os, count, shards, shard } of expand(platform, { 'ubuntu-24.04': 3, 'windows-2025': 2, 'macos-15': 2 })) {
    expect(shard, os).toEqual(Array.from({ length: count }, (_, index) => index + 1));
    expect(shards, os).toEqual(Array(count).fill(count));
  }
  for (const name of ['kitchen', 'platform']) {
    const at = workflow.indexOf(`  ${name}:`);
    const job = workflow.slice(at, workflow.indexOf('\n  # K50: the production', at) === -1 ? undefined : workflow.indexOf('\n  # K50: the production', at));
    expect(job).toContain(SYSTEMS);
    expect(job).toContain('playwright install chromium');
  }
  expect(workflow).toContain('node scripts/verify.mjs --full test:kitchen');
  expect(workflow).toContain('node scripts/suite.mjs platform');
});
