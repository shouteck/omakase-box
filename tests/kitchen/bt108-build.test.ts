// reads: scripts/sandbox-run.mjs
// BT108: a failed build names its first error line under the refusal, and a linked node_modules is refused by name. Stand-ins only: no build runs.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Refusal, ensureBuilt, firstErrorLine } from '../../scripts/sandbox-run.mjs';

const scratches: string[] = [];
const scratch = (): string => { const dir = mkdtempSync(join(tmpdir(), 'bt108-build-')); scratches.push(dir); return dir; };
afterAll(() => { for (const dir of scratches) rmSync(dir, { recursive: true, force: true }); });

const past = new Date('2026-01-01T00:00:00Z').getTime() / 1000;
const later = past + 3600;

/** A checkout in miniature with the outputs older than their sources, so both builds are due. */
function checkout(dependencies: 'real' | 'linked' | 'rootLinked' = 'real'): string {
  const root = scratch();
  const write = (path: string, at: number) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), 'x'); utimesSync(join(root, path), at, at); };
  write('packages/box-platform/node_modules/next/dist/bin/next', later);
  write('packages/box-cli/src/cli.ts', later);
  write('packages/box-bounty/answer.ts', later);
  write('packages/box-cli/dist/cli.js', past);
  write('packages/box-platform/out/index.html', past);
  write('packages/box-platform/app/page.tsx', later);
  if (dependencies === 'linked') {
    const elsewhere = scratch();
    mkdirSync(join(elsewhere, 'next', 'dist', 'bin'), { recursive: true });
    writeFileSync(join(elsewhere, 'next', 'dist', 'bin', 'next'), 'x');
    rmSync(join(root, 'packages', 'box-platform', 'node_modules'), { recursive: true, force: true });
    symlinkSync(elsewhere, join(root, 'packages', 'box-platform', 'node_modules'));
  }
  if (dependencies === 'rootLinked') {
    const elsewhere = scratch();
    symlinkSync(elsewhere, join(root, 'node_modules'));
  }
  return root;
}

describe('BT108 the first error line of a failed build is named under the refusal', () => {
  it('the first line that names an error is chosen, trimmed, and cut at 200 characters', () => {
    expect(firstErrorLine('compiling\n  src/a.ts(3,1): error TS2345: bad\nerror again')).toBe('src/a.ts(3,1): error TS2345: bad');
    expect(firstErrorLine('\n\nno words of that kind\nmore')).toBe('no words of that kind');
    expect(firstErrorLine('')).toBe('');
    expect(firstErrorLine(`error ${'x'.repeat(300)}`)).toHaveLength(200);
  });

  it('a failed tool build refuses with its first error line', () => {
    const stale = checkout();
    expect(() => ensureBuilt(stale, () => ({ status: 1, line: 'packages/box-cli/src/cli.ts(9,2): error TS1005: expected' }))).toThrow(
      'the tool did not build (node scripts/workspace.mjs build); nothing was called First error line: packages/box-cli/src/cli.ts(9,2): error TS1005: expected');
  });

  it('a failed website build refuses with its first error line, and a failed build with no line names none', () => {
    const stale = checkout();
    const calls: string[][] = [];
    let thrown: unknown = null;
    try {
      ensureBuilt(stale, (_file, args) => { calls.push(args); return args.includes('build') && args.length === 2 && args[0]!.endsWith('next') ? { status: 1, line: 'Failed to compile: error in app/page.tsx' } : { status: 0, line: '' }; });
    } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(Refusal);
    expect((thrown as Error).message).toBe('the website did not build (next build in packages/box-platform); nothing was called First error line: Failed to compile: error in app/page.tsx');
    expect(calls).toHaveLength(2);
    expect(() => ensureBuilt(checkout(), () => 1)).toThrow('the tool did not build (node scripts/workspace.mjs build); nothing was called');
  });
});

describe('BT108 a linked node_modules is refused by name, before any build', () => {
  it('a website dependency folder that is a link refuses and names the install command; nothing is built', () => {
    const linked = checkout('linked');
    const calls: string[][] = [];
    expect(() => ensureBuilt(linked, (_file, args) => { calls.push(args); return 0; })).toThrow(Refusal);
    expect(() => ensureBuilt(linked, () => 0)).toThrow('Run: node scripts/pnpm.mjs install --frozen-lockfile');
    expect(calls).toEqual([]);
  });

  it('a root dependency folder that is a link refuses the same way', () => {
    const linked = checkout('rootLinked');
    expect(() => ensureBuilt(linked, () => 0)).toThrow('Run: node scripts/pnpm.mjs install --frozen-lockfile');
  });

  it('real dependency folders are not refused, and the builds run', () => {
    const real = checkout();
    const calls: string[][] = [];
    expect(ensureBuilt(real, (_file, args) => { calls.push(args); return 0; })).toEqual(['the tool', 'the website']);
    expect(calls).toHaveLength(2);
  });
});
