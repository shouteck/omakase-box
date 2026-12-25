// reads: scripts/suite.mjs, scripts/shard-seconds.json, tests/box/bounty
// K83: a shard is a set of test files filled by measured seconds. Every file is in exactly one shard, the split is balanced by the
// measured table, the table names only files that exist, and an empty shard is refused rather than running the whole suite.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { shardFiles, testFilesUnder } = await import(new URL('../../scripts/suite.mjs', import.meta.url).href);
const seconds: Record<string, number> = JSON.parse(readFileSync(`${root}scripts/shard-seconds.json`, 'utf8'));
const bounty = testFilesUnder(`${root}tests/box/bounty`);

describe('K83: shards partition the bounty files exactly', () => {
  it('for 2, 4 and 6 shards, every file is in exactly one shard and none is left out', () => {
    for (const count of [2, 4, 6]) {
      const parts = Array.from({ length: count }, (_, index) => shardFiles(bounty, index + 1, count, seconds));
      const all = parts.flat();
      expect(all.length, `count ${count}`).toBe(bounty.length);
      expect(new Set(all).size, `count ${count}`).toBe(bounty.length);
      expect([...all].sort(), `count ${count}`).toEqual([...bounty].sort());
    }
  });

  it('the split is deterministic: the same inputs give the same shards', () => {
    expect(shardFiles(bounty, 2, 4, seconds)).toEqual(shardFiles([...bounty].reverse(), 2, 4, seconds));
  });

  it('by measured seconds the five Linux shards are balanced: the heaviest is within 15% of the lightest', () => {
    const loads = Array.from({ length: 5 }, (_, index) => shardFiles(bounty, index + 1, 5, seconds).reduce((sum: number, file: string) => sum + (seconds[file] ?? 0), 0));
    expect(Math.max(...loads) / Math.min(...loads)).toBeLessThan(1.15);
  });

  it('a file the table does not name still lands in exactly one shard', () => {
    const extra = [...bounty, 'tests/box/bounty/not-measured-yet.test.ts'];
    const all = Array.from({ length: 4 }, (_, index) => shardFiles(extra, index + 1, 4, seconds)).flat();
    expect(all.filter(file => file === 'tests/box/bounty/not-measured-yet.test.ts')).toHaveLength(1);
    expect(all).toHaveLength(extra.length);
  });

  it('the measured table names only test files that exist, so a renamed or deleted file cannot skew a shard silently', () => {
    const stale = Object.keys(seconds).filter(file => !existsSync(`${root}${file}`));
    expect(stale).toEqual([]);
    const windows = JSON.parse(readFileSync(`${root}scripts/shard-seconds-windows.json`, 'utf8')) as Record<string, number>;
    expect(Object.keys(windows).filter(file => !existsSync(`${root}${file}`))).toEqual([]);
    expect(Object.keys(seconds).every(file => file.startsWith('tests/box/bounty/') || file.startsWith('tests/platform/'))).toBe(true);
  });

  it('a shard with no file is refused before any test runs', () => {
    const run = spawnSync(process.execPath, ['scripts/suite.mjs', 'box', '--suite', 'bounty', '--shard', '200/200'], { cwd: root, encoding: 'utf8' });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('holds no test file');
    expect(run.stdout).not.toContain('Test Files');
  });
});
