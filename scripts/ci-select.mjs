#!/usr/bin/env node
// K76: which hosted jobs a push owes. node scripts/ci-select.mjs <before> <after>
// Reads the two-dot diff from <before> to <after> and prints each changed path with its class, then `full=true|false (<reason>)`.
// verify.yml's select step chooses <before> (K79): a push to master, its before commit; a push to any other branch, the merge
// base with origin/master, so the whole branch is judged and not only its last push. `full=false` means every changed path
// is read only by the kitchen suite, so the bounty, platform and install jobs can be skipped; the kitchen and audit jobs always
// run. The class is suite.mjs's stepReadsPath, the same rule verify's local reuse uses (K23), never a copied list. Every case
// the script cannot be sure of answers full=true, and it exits 0 whatever happens: a failure to decide is a full run, never a
// broken workflow. A Mac run (K78: daily, or asked for by hand) has no before commit, so it is always a full run. In CI it also writes `full=<value>` to $GITHUB_OUTPUT.
// K84: a push to a branch other than master may skip one of the two big suites: `bounty=false` for a platform-only push,
// `platform=false` for a tests/box-only push, the rule in quick-select.mjs. A push to master, a push with no ref, a full run and
// a Mac run never skip. `skipped` names the jobs a push does not owe, and `full` still means "not kitchen-only", so the install
// job keeps its own gate. Usage: node scripts/ci-select.mjs <before> <after> [<ref>].
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { stepReadsPath } from './suite.mjs';
import { quickDecision, repoReads } from './quick-select.mjs';

const [before = '', after = '', ref = ''] = process.argv.slice(2);
const MAX_COMMITS = 1000; // GitHub's filter always runs past this many commits; so do we.
const cwd = process.cwd();
const git = args => spawnSync('git', ['-c', `safe.directory=${cwd.replaceAll('\\', '/')}`, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });

function decide() {
  if (!/^[0-9a-f]{40}$/.test(after)) return { full: true, reason: 'no after commit given' };
  if (!/^[0-9a-f]{40}$/.test(before) || /^0+$/.test(before)) return { full: true, reason: 'no before commit (a new branch, or a run asked for by hand): nothing to compare with' };
  if (git(['cat-file', '-e', `${before}^{commit}`]).status !== 0) return { full: true, reason: `the before commit ${before.slice(0, 7)} is not in this clone` };
  if (git(['merge-base', '--is-ancestor', before, after]).status !== 0) return { full: true, reason: 'a forced push: the before commit is not an ancestor' };
  const count = git(['rev-list', '--count', `${before}..${after}`]);
  if (count.status !== 0 || Number(count.stdout.trim()) > MAX_COMMITS) return { full: true, reason: `more than ${MAX_COMMITS} commits, or the count is unreadable` };
  const diff = git(['diff', '--name-only', '-z', '--no-renames', before, after]);
  if (diff.status !== 0) return { full: true, reason: 'the diff cannot be read' };
  const paths = diff.stdout.split('\0').filter(Boolean);
  if (paths.length === 0) return { full: true, reason: 'no changed paths: nothing to select on' };
  const heavy = paths.filter(path => stepReadsPath('test:box-bounty', path));
  for (const path of paths) console.log(`${heavy.includes(path) ? 'full   ' : 'kitchen'} ${path}`);
  if (heavy.length === 0) return { full: false, bounty: false, platform: false, reason: `all ${paths.length} changed paths are read by the kitchen suite alone` };
  // K84: only a push to a branch other than master may skip. A push to master writes the checks status, which must mean both
  // suites ran; a push with no ref given runs both too.
  const branch = /^refs\/heads\/.+$/.test(ref) && ref !== 'refs/heads/master';
  const quick = branch
    ? quickDecision(paths, { bountyReads: repoReads(cwd, 'tests/box'), platformReads: repoReads(cwd, 'tests/platform') })
    : { bounty: true, platform: true, reason: ref === 'refs/heads/master' ? 'a push to master runs both suites' : 'no branch ref given: runs both suites' };
  const note = quick.bounty && quick.platform ? `; ${quick.reason}` : `; quick run: ${quick.reason}`;
  return { full: true, bounty: quick.bounty, platform: quick.platform, reason: `${heavy.length} of ${paths.length} changed paths are read beyond the kitchen suite${note}` };
}

let answer;
try { answer = decide(); } catch (error) { answer = { full: true, reason: `the selection failed (${error instanceof Error ? error.message : String(error)})` }; }
// A decision without the two flags (a full run, or any failure) runs both suites.
const bounty = answer.bounty ?? true;
const platform = answer.platform ?? true;
const skipped = [!bounty && 'bounty', !platform && 'platform', !answer.full && 'install-node22'].filter(Boolean);
console.log(`full=${answer.full} bounty=${bounty} platform=${platform} (${answer.reason})`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `full=${answer.full}\nbounty_owed=${bounty}\nplatform_owed=${platform}\nskipped=${skipped.join(', ') || 'none'}\nreason=${answer.reason.replace(/\r?\n/g, ' ')}\n`);
}
