// reads: scripts/quick-select.mjs, scripts/ci-select.mjs, tests/box, tests/platform, .github/workflows/verify.yml
// K84: the quick run's skip rule. A platform-only push owes no bounty job unless a file a bounty test reads changed; a
// tests/box-only push owes no platform job unless a file a platform test reads changed. The reads are derived from the tests'
// own text, so these tests check the derivation against fixtures and against the real tree: a read the scan misses would
// let a push skip a suite that should run.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { quickDecision, readsPath, repoReads } from '../../scripts/quick-select.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const scratch: string[] = [];
afterAll(() => { for (const dir of scratch) rmSync(dir, { recursive: true, force: true }); });

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'kitchen-K84-'));
  scratch.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

describe('the bounty and platform reads are derived from the tests', () => {
  const bountyReads = repoReads(root, 'tests/box');
  const platformReads = repoReads(root, 'tests/platform');

  it('the real bounty tests read the website files they name (charge-words through a .js import, and hint.ts)', () => {
    expect(bountyReads.has('packages/box-platform/src/charge-words.ts')).toBe(true);
    expect(bountyReads.has('packages/box-platform/src/hint.ts')).toBe(true);
  });

  it('every literal packages/box-platform path a bounty test names is a derived read (the scan misses none)', () => {
    const missed: string[] = [];
    for (const file of readdirTests(join(root, 'tests', 'box'))) {
      // A quoted path is a read; a path in a comment (bt105's note on payment-comment.ts) is not.
      for (const [, , literal] of readFileSync(file, 'utf8').matchAll(/(['"`])(packages\/box-platform\/[\w./-]+)\1/g)) {
        const candidates = [literal, literal.replace(/\.js$/, '.ts')];
        const onDisk = candidates.find(candidate => existsSync(join(root, candidate)));
        if (onDisk && !bountyReads.has(onDisk)) missed.push(`${file}: ${onDisk}`);
      }
    }
    expect(missed).toEqual([]);
  });

  it('a path joined from comma-separated parts (path.join) is derived, and so is a path resolved from the test folder', () => {
    const dir = tree({
      'packages/box-platform/src/fresh.ts': 'x',
      'packages/box-platform/src/other.ts': 'x',
      'packages/box-platform/src/unread.ts': 'x',
      'docs/a.md': 'x',
      'tests/box/bounty/probe.test.ts': [
        "import { join } from 'node:path';",
        "import x from '../../../packages/box-platform/src/other.js';",
        "readFileSync(join(ROOT, 'packages', 'box-platform', 'src', 'fresh.ts'), 'utf8');",
        "readFileSync(join(ROOT, 'docs', 'a.md'), 'utf8');",
      ].join('\n'),
    });
    const reads = repoReads(dir, 'tests/box');
    expect([...reads].sort()).toEqual(['docs/a.md', 'packages/box-platform/src/fresh.ts', 'packages/box-platform/src/other.ts']);
    expect(reads.has('packages/box-platform/src/unread.ts')).toBe(false);
  });

  it('a bare directory name is not a read, and a read directory covers the files under it', () => {
    const dir = tree({
      'packages/box-platform/src/fresh.ts': 'x',
      'tests/box/bounty/probe.test.ts': "const dirs = ['packages', 'box-platform'];",
    });
    const reads = repoReads(dir, 'tests/box');
    expect(reads.size).toBe(0);
    expect(readsPath(new Set(['packages/box-platform']), 'packages/box-platform/src/fresh.ts')).toBe(true);
    expect(readsPath(new Set(['packages/box-platform/src/fresh.ts']), 'packages/box-platform/src/fresh.tsx')).toBe(false);
  });
});

describe('the rule for a push', () => {
  const bountyReads = new Set(['packages/box-platform/src/hint.ts', 'docs/box-v4/READ.md']);
  const platformReads = new Set(['packages/box-platform/src/hint.ts']);
  const decide = (paths: string[]) => quickDecision(paths, { bountyReads, platformReads });

  it('a platform-only push skips the bounty job', () => {
    expect(decide(['packages/box-platform/app/page.jsx'])).toMatchObject({ bounty: false, platform: true });
    expect(decide(['tests/platform/pages.test.ts', 'waves/K1.md'])).toMatchObject({ bounty: false, platform: true });
  });

  it('a platform push that changes a file a bounty test reads owes the bounty job', () => {
    expect(decide(['packages/box-platform/src/hint.ts'])).toMatchObject({ bounty: true, platform: true });
    expect(decide(['docs/box-v4/READ.md', 'packages/box-platform/app/page.jsx'])).toMatchObject({ bounty: true, platform: true });
  });

  it('a tests/box-only push skips the platform job, and a tests/box push that a platform test reads owes it', () => {
    expect(decide(['tests/box/bounty/bt1.test.ts'])).toMatchObject({ bounty: true, platform: false });
    expect(decide(['tests/box/bounty/bt1.test.ts', 'packages/box-platform/src/hint.ts'])).toMatchObject({ bounty: true, platform: true });
  });

  it('a push that changes both sides, or only shared folders, runs everything', () => {
    expect(decide(['tests/box/bounty/bt1.test.ts', 'packages/box-platform/app/page.jsx'])).toMatchObject({ bounty: true, platform: true });
    expect(decide(['packages/box-bounty/answer.ts', 'packages/box-platform/app/page.jsx'])).toMatchObject({ bounty: true, platform: true });
    expect(decide(['waves/K1.md', 'docs/box-v4/READ.md'])).toMatchObject({ bounty: true, platform: true });
  });
});

describe('the workflow passes the quick decision on and names what a push skipped', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'verify.yml'), 'utf8');
  // One top-level job: from its `  name:` line to the next job's line (two spaces of indent, then a name).
  const job = (name: string) => {
    const start = workflow.indexOf(`\n  ${name}:\n`);
    const rest = workflow.slice(start + 1);
    const end = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
    return rest.slice(0, end === -1 ? undefined : end + 1);
  };

  it('the select job exports bounty, platform and skipped', () => {
    const select = job('select');
    for (const output of ['bounty_owed', 'platform_owed', 'skipped']) expect(select).toMatch(new RegExp(`\\n {6}${output}: \\$\\{\\{ steps\\.select\\.outputs\\.${output} \\}\\}`));
  });

  it('the bounty and platform jobs run on their own flags, not on full alone', () => {
    expect(job('bounty')).toContain("if: needs.select.outputs.bounty_owed == 'true'");
    expect(job('platform')).toContain("needs.select.outputs.platform_owed == 'true'");
  });

  it('the verdict expects a skip exactly where the push owes no job, and never reports a skip as a pass', () => {
    const verdict = job('verdict');
    expect(verdict).toContain("expect bounty \"$BOUNTY\" \"$(want \"$BOUNTY_ON\")\"");
    expect(verdict).toContain("expect platform \"$PLATFORM\" \"$(want \"$PLATFORM_ON\")\"");
    expect(verdict).toContain('Not owed by this push, so skipped');
  });
});

function readdirTests(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...readdirTests(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}
