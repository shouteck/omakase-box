// NX1: no output of the tool names a next command. The tool states what happened, and a refusal states what is wrong and,
// where it changed nothing, says so; the skill and `omakase-box help` show every command. This guard reads the source of
// the two packages that print the tool's text and fails on any `next:` in it, a printed string or a comment alike.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './refusal-sites.js';

const SOURCE_DIRS = ['packages/box-bounty', 'packages/box-cli/src'];

const sourceFiles = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return sourceFiles(path);
  return /\.(ts|mjs|cjs|js)$/.test(name) ? [path] : [];
});

describe('NX1: no tool output names a next command', () => {
  it('no source line of packages/box-bounty or packages/box-cli/src contains `next:`', () => {
    const found: string[] = [];
    for (const dir of SOURCE_DIRS) {
      for (const file of sourceFiles(join(ROOT, dir))) {
        readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
          if (line.includes('next:')) found.push(`${relative(ROOT, file)}:${index + 1}`);
        });
      }
    }
    expect(found.join('\n'), 'source lines that still carry `next:`').toBe('');
  });

  it('the scan reads the packages it names', () => {
    // A walker that finds nothing would pass the test above; the count keeps that from happening.
    const files = SOURCE_DIRS.flatMap(dir => sourceFiles(join(ROOT, dir)));
    expect(files.length, 'the scan found far fewer source files than the packages hold').toBeGreaterThanOrEqual(40);
  });
});
