// K14: the guard that keeps process starts down. Every bounty command is run
// once through the built CLI on the standard fixture, with a NODE_OPTIONS
// preload counting each child_process start underneath it. The table is the
// counts this wave reached — a command that grows a Git or gh launch fails
// here, not in a timing test a busy machine could flake.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { commitFor, fixture } from './github-fixture.js';
import { CLI_DIST, git, recordIds, runRoot, write } from './support.js';

// The spy, loaded into each CLI process (and inherited by its children):
// append one JSON line per child_process start to <K14_BUDGET_DIR>/<pid>.jsonl.
// The directory variable is this test's own — an external instrumented run's
// spy writes under its own name and cannot double a count here — and the
// loaded-once guard keeps a double --require from hooking spawn twice. The gh
// stand-in is GitHub, not the tool: on Linux it runs as `node standin.cjs`, so
// the spy loads inside it, and what it starts is not counted (BT51-ci).
const SPY = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const dir = process.env.K14_BUDGET_DIR;
if (dir && !globalThis.__k14BudgetSpy && path.basename(process.argv[1] ?? '') !== 'standin.cjs') {
  globalThis.__k14BudgetSpy = true;
  const file = path.join(dir, String(process.pid) + '.jsonl');
  const line = (program, args) => {
    try { fs.appendFileSync(file, JSON.stringify([String(program), ...(args ?? []).map(String)]) + '\n'); } catch {}
  };
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    const orig = cp[name];
    cp[name] = function (program, args) {
      line(program, Array.isArray(args) ? args : []);
      return orig.apply(this, arguments);
    };
  }
  for (const name of ['exec', 'execSync']) {
    const orig = cp[name];
    cp[name] = function (command) { line('sh:' + command, []); return orig.apply(this, arguments); };
  }
}
`;

interface Starts { readonly git: number; readonly gh: number; readonly other: readonly string[] }

// Classify every recorded start: Git is a basename of git or git.exe; gh is
// the stand-in by any launcher (a cmd line carrying gh is counted as gh, not
// cmd); anything else is listed so a stray process fails the check by name.
function tally(dir: string): Starts {
  let git = 0; let gh = 0; const other: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.jsonl')) continue;
    for (const text of readFileSync(join(dir, name), 'utf8').split('\n')) {
      if (text.trim() === '') continue;
      let row: string[];
      try { row = JSON.parse(text) as string[]; } catch { other.push('(unparsed)'); continue; }
      const [program = '', ...args] = row;
      const base = basename(program).toLowerCase();
      if (base === 'git' || base === 'git.exe') git += 1;
      else if (base === 'gh' || base === 'gh.exe' || base === 'gh.cmd' || (base === 'cmd.exe' || base === 'cmd') && args.join(' ').includes('gh')) gh += 1;
      else other.push(`${base === '' ? program : base} ${args.slice(0, 2).join(' ')}`.trim());
    }
  }
  return { git, gh, other };
}

// The counts this wave reaches, one entry per command in the journey below.
// BT7b adds one `git version` probe per process to every command that uses
// Git, one `gh --version` per process to every command that reaches the
// stand-in, and one `rev-list` to every command that runs while an open
// bounty has a recorded solution commit (attempt or seen pull-request head)
// — the merged-solution check.
// K71: the budgets are ratcheted to what each command costs now (several were caps with slack: status-posted allowed 9 Git starts and used 5)
// and the gh counts are lowered by the `gh version` probe the tool no longer repeats in every process (it is remembered per gh program).
const BUDGET: Record<string, { git: number; gh: number }> = {
  'help': { git: 0, gh: 0 },
  // BT16: +1 Git each on describe and the status legs — readDecision's
  // all-projects branch must read the remotes once to tell a one-candidate
  // checkout from a several-unlisted one (rule 6; CTO ruling 15 October).
  'describe': { git: 3, gh: 0 },
  'describe-rules': { git: 2, gh: 0 },
  // BT14: the preview's `posting permission:` line reads the repository's
  // GitHub address once — one `git remote` start the fact costs.
  // BT20: a draft never contacts GitHub — the create-time publication plan
  // is gone, so gh is 0 and Git drops to the measured count.
  // BT24: the snapshot pin went with the record field — one `update-ref`
  // start fewer than BT20's 15.
  'create': { git: 14, gh: 0 }, // BT32: create is not a fetching surface and writes no chain — count unchanged.
  // BT32: `status` refreshes shared memory once a minute — one config read
  // and one `fetch +refs/box-bounty-records/*`; an empty shared memory skips the
  // ref listings entirely (measured +2 over BT16's count).
  'status-drafted': { git: 5, gh: 0 },
  'close-draft': { git: 4, gh: 0 }, // BT104: +1 — with two GitHub remotes the acting-on line reads the remote setting once (the same config read, one process). // K73: -1, the end stage no longer reads refs/box-bounty/<id>. BT32: +1 — the withdrawn milestone appends a chain event (object write); nothing is pushed while unposted.
  'post-preview': { git: 16, gh: 3 },
  // BT32: +6 — posting appends the `posted` event (hash-object, mktree,
  // commit-tree, update-ref) and pushes the chain ref.
  // BT69: +3 — the sink's own never-ship read before the push: ls-remote,
  // cat-file --batch-check and rev-list (diff-tree only when commits go out).
  'post-github': { git: 28, gh: 7 },
  // BT32: +6 — refresh (fetch + for-each-ref) plus adopting/importing the
  // returned chain tips for the posted bounty.
  'status-posted': { git: 5, gh: 6 }, // BT67: +2 — a new pull request head is compared with GitHub's default branch once, at first sight (the repository read and the compare)
  'status-comments': { git: 5, gh: 6 },
  // BT32: +9 — `look` is a fetching surface; collecting the answer also
  // appends the `solution` chain event and pushes it.
  'look-pr': { git: 25, gh: 2 }, // BT107: +1 gh — the look's last next line reads the poster's accept comments for a posted bounty
  'look': { git: 10, gh: 1 }, // BT107: +4 git, +1 gh — the last next line reads the poster's accept comments (the throttle does not serve that read, and each read starts git)
  'look-full': { git: 6, gh: 1 }, // BT107: +1 gh, as look
  // BT32: +11 — the merge appends `solution`/`merged` events and pushes the
  // chain on top of the refresh the command already pays.
  // BT51 (owner, 1 November 2026): Git +6 — merge-base descent, ls-tree tree
  // safety, rev-list new history, one never-ship read per new commit (this
  // journey's head has one), show landing date, push to the bounty branch.
  // gh +1 — reading the pull request back.
  // PF27: +1 gh — apply reads the pull request's current head, so a version
  // pushed after collection is never merged unseen.
  // BT80: Git +3 — the never-ship question again just before the merge, under the rules in force then: ls-tree tree safety,
  // rev-list new history, one never-ship read per new commit (this journey's head has one).
  'apply': { git: 32, gh: 13 }, // BT116: +1 gh, the pull request listing apply reads to refuse a second solution once one is merged (the only +1; no other read added). BT107: +6 gh — apply on a posted bounty reads the poster's accept comments, the pull request's head and the standing accept before it merges, and settles the accept after
  'status-applied': { git: 3, gh: 0 }, // BT32: +6 — same refresh + import as status-posted
  'close-ended': { git: 5, gh: 3 }, // BT104: +1, the acting-on line's read of the remote setting, as close-draft.
  'close-reason': { git: 4, gh: 0 }, // BT104: +1, the acting-on line's read of the remote setting, as close-draft.
  'status-end': { git: 3, gh: 0 }, // BT32: +6 — same refresh + import as status-posted
  // BT32: `hook start` is a fetching surface — the shared-memory refresh
  // pays one `fetch +refs/box-bounty-records/*` plus the batched ref listings and
  // adoption work, on top of resolving the checkout. No record writes.
  'hook-start': { git: 2, gh: 0 }
};

it('the spy counts a start in the tool and none inside the gh stand-in', () => {
  const root = runRoot('k14-spy-standin');
  const spy = join(root, 'spy.cjs');
  writeFileSync(spy, SPY);
  const startsIn = (script: string): number => {
    const dir = join(root, script, 'starts');
    mkdirSync(dir, { recursive: true });
    const path = join(root, script, script);
    writeFileSync(path, "require('node:child_process').spawnSync('git', ['--version']);\n");
    const run = spawnSync(process.execPath, ['--require', spy, path], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', K14_BUDGET_DIR: dir } });
    expect(run.status).toBe(0);
    return tally(dir).git;
  };
  expect(startsIn('tool.cjs')).toBe(1);
  expect(startsIn('standin.cjs')).toBe(0);
});

it('every bounty command stays within its Git and gh start budget', () => fixture(context => {
  const { repo, scratch, id } = context;
  const spy = join(runRoot('k14-spy'), 'spy.cjs');
  writeFileSync(spy, SPY);
  const env = {
    ...process.env,
    // Compose, never replace: the gh stand-in rides this same NODE_OPTIONS
    // (fixture()'s withGhEnv already put its --require here), so a lone spy
    // preload would leave gh.exe without its script — every github leg then
    // refuses not-signed-in and no budget is exercised. The spy listens on
    // K14_BUDGET_DIR, a name only this test sets, so an inherited preload
    // still cannot write into the counted directory.
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${spy.replaceAll('\\', '/')}`.trim()
  };
  const runs: { label: string; exit: number | null; git: number; gh: number; other: readonly string[]; stderr: string }[] = [];
  const run = (label: string, ...args: string[]) => {
    const dir = join(runRoot(`k14-spy-${label}`), 'starts');
    mkdirSync(dir, { recursive: true });
    const r = spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: repo, encoding: 'utf8', env: { ...env, K14_BUDGET_DIR: dir }, timeout: 120000 });
    const counted = tally(dir);
    runs.push({ label, exit: r.status, ...counted, stderr: r.stderr ?? '' });
    return r;
  };

  // A second drafted bounty gives close its own target; every later call
  // carries an explicit id so nothing is ambiguous.
  run('help', 'help');
  run('describe', 'describe');
  run('describe-rules', 'describe', '--rules');
  run('create', 'create', '--reward', '1', '--task', 'TASK.md', '--why', 'second', '--title', 'Second');
  const second = recordIds(repo).find(name => name.startsWith('bt-') && name !== id)!;
  run('status-drafted', 'status');
  run('close-draft', 'close', second);
  // BT8: `confirm` is gone — the preview moved to `post --preview`, and the
  // post itself does the plan, the owner-decision read, the pre-publish
  // scan and the push in one command.
  run('post-preview', 'post', id, '--to', 'github', '--preview');
  run('post-github', 'post', id, '--to', 'github');
  context.pr('solver');
  run('status-posted', 'status', id);
  run('status-comments', 'status', id, '--comments');
  // `look <n>` collects the pull request itself — what `answer --pr` did —
  // then showing the same attempt again is the cheap read.
  run('look-pr', 'look', id, '1');
  run('look', 'look', id, '1');
  run('look-full', 'look', id, '1', '--full');
  run('apply', 'apply', id, '1', commitFor(repo, id, 1) ?? '');
  run('status-applied', 'status', id);
  run('close-ended', 'close', id);

  // Close-with-reason retains its local draft transition; there is no
  // retired delivery/collection leg to measure.
  const thirdCreate = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'create', '--reward', '1', '--task', 'TASK.md', '--why', 'third', '--title', 'Third'], { cwd: repo, encoding: 'utf8', env });
  expect(thirdCreate.status).toBe(0);
  const third = /bt-[a-f0-9]{12}/.exec(thirdCreate.stdout)![0];
  run('close-reason', 'close', third, '--reason', 'not landing');
  run('status-end', 'status');
  // The hook's session-start slot is a reading surface too: it refreshes
  // shared memory, then finds every bounty ended — nothing to say, exit 0.
  run('hook-start', 'hook', 'start');

  const overs: string[] = [];
  console.log('K14 measured starts: ' + JSON.stringify(runs.map(({ label, git, gh }) => ({ label, git, gh }))));
  const countsFile = process.env.BT8A_START_COUNTS_FILE;
  if (countsFile !== undefined) writeFileSync(countsFile, JSON.stringify(runs.map(({ label, git, gh }) => ({ label, git, gh })), null, 2));
  for (const step of runs) {
    const budget = BUDGET[step.label];
    if (budget === undefined) { expect.unreachable(`${step.label} has no budget entry`); }
    expect(step.exit, `${step.label} itself failed: ${step.stderr.slice(0, 300)}`).toBe(0);
    expect(step.other, `${step.label} started stray processes`).toEqual([]);
    if (budget.git > 0) expect(step.git, `${step.label} did not count its Git calls`).toBeGreaterThan(0);
    if (budget.gh > 0) expect(step.gh, `${step.label} did not count its GitHub calls`).toBeGreaterThan(0);
    // Every overage is named in one message, so a wave that moves a count
    // reads the whole new row from a single run.
    if (step.git > budget.git) overs.push(`${step.label} Git starts ${step.git} (budget ${budget.git})`);
    if (step.gh > budget.gh) overs.push(`${step.label} gh starts ${step.gh} (budget ${budget.gh})`);
  }
  expect(overs).toEqual([]);
}, 'Repair app'), 180000);
