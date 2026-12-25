// BT40 — every refusal the tool can print carries a true `next:` step, and a
// parser-based guard fails on any new refusal without one. The walker mirrors
// the CTO's master scan: `new BountyRefused(a, b)` and `invalid(a, b)` calls
// in packages/box-bounty and packages/box-cli/src, excluding `invalid`'s own
// forwarding definition (gh.ts) and the one `command-removed` throw whose
// message is the removed-name table lookup (bounty.ts) — the table's values
// are checked directly through the built CLI instead. getText() proves the
// message text contains `next:`; it does not prove the step is true — the
// review reads sites for that.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { createBounty } from '../../../packages/box-bounty/index.js';
import { sharedPostedFixture } from './github-fixture.js';
import { collectSites, ROOT } from './refusal-sites.js';
import { CLI_DIST, git, makeRepo, runRoot } from './support.js';

const cli = (cwd: string, args: readonly string[]) =>
  spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 60000 });

// The dispatcher's real branches in packages/box-cli/src/bounty.ts — a `next:`
// that names a `omakase-box <word>` outside this list sends the reader to a
// command that does not exist.
const COMMANDS = new Set(['accept', 'allow', 'apply', 'close', 'config', 'create', 'deny', 'describe', 'discover', 'find', 'take', 'submit', 'help', 'hook', 'look', 'post', 'status', 'unaccept']); // BT105: accept and unaccept


describe('BT40 every refusal names its next step', () => {
  it('guard: every BountyRefused/invalid message argument contains literal `next: `', () => {
    const sites = collectSites();
    const guarded = sites.filter(site => !site.excepted);
    const missing = guarded.filter(site => !site.message.includes('next: '));
    expect(
      missing.map(site => `${site.file}:${site.line} ${site.reason}`).join('\n'),
      'refusal sites without `next: `').toBe('');
    // The count is asserted so a walker that finds nothing cannot pass.
    expect(sites.length, 'the scan found far fewer refusal sites than the CTO count — the walker is broken').toBeGreaterThanOrEqual(240);
    expect(sites.filter(site => site.excepted).length, 'expected exactly the forwarding definition and the removed-table lookup').toBe(2);
  });

  it('guard: no refusal message is a literal that leaves ${...} unexpanded', () => {
    // A single-quoted (or NoSubstitution) message containing `${record.id}`
    // prints the placeholder, not the id — the pass caught exactly that at
    // 80d1f51. Descend into every site's message argument: any plain string
    // literal carrying `${` is a missed template.
    const bad: string[] = [];
    // Parsed once per file: every site in a file shares the same source.
    const parsed = new Map<string, ts.SourceFile>();
    for (const site of collectSites()) {
      if (site.excepted) continue;
      if (!parsed.has(site.file)) parsed.set(site.file, ts.createSourceFile(site.file, readFileSync(join(ROOT, site.file), 'utf8'), ts.ScriptTarget.Latest, true));
      const sf = parsed.get(site.file)!;
      const visit = (node: ts.Node) => {
        if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text.includes('${')) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          bad.push(`${site.file}:${line + 1} ${site.reason} carries literal '\${' unexpanded`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(bad.join('\n'), 'refusal messages with unexpanded ${…} placeholders').toBe('');
  });

  it('removed command names still answer with a next step through the built CLI', () => {
    const repo = makeRepo({ 'TASK.md': 'Fix the sum.\n' });
    const removed: readonly (readonly string[])[] = [
      ['answer'], ['questions'], ['reply'], ['undo'], ['reject'], ['withdraw'], ['remind'], ['confirm'], ['owner', 'setup'],
    ];
    for (const args of removed) {
      const result = cli(repo, args);
      const out = `${result.stdout}\n${result.stderr}`;
      expect(result.status, `omakase-box ${args.join(' ')} exited ${result.status} —\n${out}`).toBe(3);
      expect(out, `omakase-box ${args.join(' ')} —\n${out}`).toContain('(command-removed)');
      expect(out, `omakase-box ${args.join(' ')} names no next step —\n${out}`).toContain('next: ');
    }
  });

  it('every `omakase-box <word>` written after `next:` is a real command', () => {
    const bad: string[] = [];
    for (const site of collectSites()) {
      if (site.excepted) continue;
      let from = site.message.indexOf('next: ');
      while (from !== -1) {
        const tail = site.message.slice(from).split('\n')[0]!;
        for (const match of tail.matchAll(/omakase-box ([a-z][a-z-]*)/g)) {
          if (!COMMANDS.has(match[1]!)) bad.push(`${site.file}:${site.line} ${site.reason} names 'omakase-box ${match[1]}'`);
        }
        from = site.message.indexOf('next: ', from + 1);
      }
    }
    expect(bad.join('\n'), 'a next step names a command that does not exist').toBe('');
  });

  // @guards C1
  it('one refusal per family runs through the built CLI and prints its reason and next step', { timeout: 180000 }, () => {
    const repo = makeRepo({ 'TASK.md': 'Fix the sum.\n', 'secrets/TASK2.md': 'hidden\n' });
    const draft = createBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), why: 'stuck' });
    const notARepo = runRoot('bt40-norepo');
    // Family: two GitHub remotes and none is origin, so the checkout cannot choose (BT104).
    const repoTwoRemotes = makeRepo({ 'TASK.md': 'Fix the sum.\n' });
    git(repoTwoRemotes, ['remote', 'add', 'fork', 'git@github.com:a/one.git']);
    git(repoTwoRemotes, ['remote', 'add', 'upstream', 'git@github.com:b/two.git']);
    const draftTwo = createBounty({ repoPath: repoTwoRemotes, taskPath: join(repoTwoRemotes, 'TASK.md'), why: 'stuck' });
    const cases: readonly { family: string; cwd: string; args: readonly string[]; reason: string }[] = [
      // Each of the eight families in the brief, with the reason asserted by name.
      { family: 'files and settings', cwd: repo, args: ['config', 'set', 'no-such-setting', '1'], reason: 'settings-unknown-name' },
      { family: 'missing tool or sign-in', cwd: notARepo, args: ['create', '--task', join(repo, 'TASK.md'), '--why', 'x'], reason: 'not-a-repository' },
      { family: 'hard stop', cwd: repo, args: ['create', '--task', join(repo, 'secrets', 'TASK2.md'), '--why', 'x'], reason: 'never-ship-input' },
      { family: 'owner authority', cwd: repoTwoRemotes, args: ['post', draftTwo.id], reason: 'repository-choice-needed' },
      { family: 'wrong state', cwd: repo, args: ['allow', draft.id], reason: 'owner-answer-not-waiting' },
      { family: 'retired or removed', cwd: repo, args: ['undo'], reason: 'command-removed' },
      { family: 'wrong or missing argument', cwd: repo, args: ['find'], reason: 'missing-query' },
    ];
    for (const entry of cases) {
      const result = cli(entry.cwd, entry.args);
      const out = `${result.stdout}\n${result.stderr}`;
      expect(result.status, `${entry.family}: omakase-box ${entry.args.join(' ')} exited ${result.status} —\n${out}`).toBe(3);
      expect(out, `${entry.family}: expected ${entry.reason} —\n${out}`).toContain(`(${entry.reason})`);
      expect(out, `${entry.family}: refusal names no next step —\n${out}`).toContain('next: ');
    }
    // Family: GitHub or Git answered badly — the posted world names a pull
    // request that does not exist on the fake remote.
    const world = sharedPostedFixture();
    world.run(() => {
      const result = cli(world.repo, ['look', world.id, '999']);
      const out = `${result.stdout}\n${result.stderr}`;
      expect(result.status, `github family: ${out}`).toBe(3);
      expect(out).toContain('(github-pr-missing)');
      expect(out).toContain('next: ');
    });
    // Held: a fresh draft in the posted world waits for the owner (exit 0).
    world.run(() => {
      const second = createBounty({ repoPath: world.repo, taskPath: join(world.repo, 'TASK.md'), why: 'a second hand-off', title: 'Second task' });
      const result = cli(world.repo, ['post', second.id]);
      const out = `${result.stdout}\n${result.stderr}`;
      expect(result.status, `held post exited ${result.status} —\n${out}`).toBe(0);
      expect(out, `held post carries no owner block —\n${out}`).toContain('owner');
      expect(out, `held post names no next step —\n${out}`).toContain('next: ');
    });
  });

  it('settings-hard-stop names an action after next:, and following it works', () => {
    const repo = makeRepo({ 'TASK.md': 'Fix the sum.\n' });
    const result = cli(repo, ['config', 'set', 'bogus-hardstop-x1', '1']);
    const out = `${result.stdout}\n${result.stderr}`;
    expect(result.status, `omakase-box config set bogus-hardstop-x1 1 exited ${result.status} —\n${out}`).toBe(3);
    expect(out, `expected settings-hard-stop —\n${out}`).toContain('(settings-hard-stop)');
    // Rule 3: the text after `next:` is a step the reader can do now, not a
    // fact about the rule — the pass caught "a hard stop cannot be configured
    // — it is enforced" (no action) at 250edc8.
    expect(out, `hard-stop next carries no action —\n${out}`).toMatch(/next: [^\n]*(choose|omit)[^\n]*omakase-box config/);
    // Follow the printed step: `omakase-box config` runs and lists real settings.
    const listed = cli(repo, ['config']);
    const listedOut = `${listed.stdout}\n${listed.stderr}`;
    expect(listed.status, `omakase-box config exited ${listed.status} —\n${listedOut}`).toBe(0);
    expect(listedOut, `config lists no configurable settings —\n${listedOut}`).toContain('omakase-box config set instructions');
  });
});
