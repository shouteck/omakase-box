// BT108: the sandbox runs. Each run is one function with its own bounty of $1, driven through the built tool's commands and
// checked against the providers' own lists, never our database. The context (ctx) is passed in: the real script builds it from the
// local board, the tool's CLI, GitHub and the two test systems; the tests build it from the stand-ins. The run's steps are saved in a
// state file, so a stopped run continues where it stopped and never asks for a second payment.
//
// ctx = {
//   folder,                       the data folder (state file lives here)
//   tool(actor, ...args) → parsed JSON (the tool's --json output), throws on a non-zero exit
//   board(actor, method, path, body?) → { status, json }   the board's own HTTP routes, with the actor's session
//   hint(id, event)               the tool's own board hint, as the tool sends it after a change
//   solverSubmit(id) → { number, sha }   the solver takes the bounty and submits a pull request (tool commands and git)
//   payments(provider, id) → [{ state, amount }]   asked from the provider itself, filtered by this bounty's id
//   land()                        the default branch reaches GitHub after a merge
//   refresh()                     the board reads GitHub once, as its own refresh does, so the solver's discover sees the bounty
// }
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const AMOUNT_CENTS = 100;
export const STEPS = ['created', 'posted', 'submitted', 'looked', 'accepted', 'merged', 'asked', 'done'];
export const RUN_NAMES = [
  'Stripe, automatic',
  'PayPal, automatic',
  'declined, then nothing charged through the other method',
  'solver not connected, then unaccept, then the bounty is open again',
  'accept, then merge: one payment, never two',
  'merge without accept: owed and paid once',
];
export const TASK = 'Change the word in app.txt from broken to fixed.\n';

/** The state file: only the run number, the bounty id and the last step reached. Written whole, then renamed into place. */
export function readState(folder) {
  try {
    const state = JSON.parse(readFileSync(join(folder, 'run-state.json'), 'utf8'));
    return typeof state.run === 'number' && typeof state.step === 'string' ? state : null;
  } catch { return null; }
}

export function writeState(folder, state) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, 'run-state.json');
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ run: state.run, bounty: state.bounty ?? null, step: state.step })}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export function clearState(folder) {
  rmSync(join(folder, 'run-state.json'), { force: true });
}

/** True once the state has reached this step. */
export const reached = (state, step) => STEPS.indexOf(state.step) >= STEPS.indexOf(step);

/** Exactly `count` payments in `state` for this bounty, as the provider lists them. */
export function paymentCheck(payments, count, state = 'succeeded') {
  const matching = payments.filter(payment => payment.state === state);
  return { ok: matching.length === count, words: `${matching.length} ${state} payment(s) on the provider for this bounty` };
}

export function resultLine(number, expected, happened, pass) {
  return `Run ${number}: expected ${expected}; happened ${happened}; ${pass ? 'pass' : 'fail'}`;
}

/**
 * Runs one bounty's path, step by step. `steps` names the path; the run keeps `state` current and saves each step before the next.
 * A step already reached is skipped, so a resumed run never repeats a tool command that changed something.
 */
export async function drive(ctx, state) {
  const save = step => { state.step = step; writeState(ctx.folder, state); };
  const once = async (step, action) => { if (!reached(state, step)) { await action(); save(step); } };
  return { once, save, id: () => state.bounty };
}

/** Run 1: the owner's Stripe card, automatic payment on, one $1 bounty, accepted and merged. Expects one Stripe payment. */
export async function runStripeAutomatic(ctx, state) {
  const d = await drive(ctx, state);
  await d.once('created', async () => {
    const created = await ctx.tool('owner', 'create', '--title', 'Sandbox run 1', '--task', 'TASK.md', '--why', 'Sandbox run 1', '--reward', '1', '--json');
    state.bounty = created.id;
  });
  const id = state.bounty;
  await d.once('posted', async () => { await ctx.tool('owner', 'post', id, '--json'); await ctx.refresh(); });
  await d.once('submitted', async () => { const submitted = await ctx.solverSubmit(id); state.pull = submitted.number; state.sha = submitted.sha; });
  await d.once('looked', () => ctx.tool('owner', 'look', id, String(state.pull), '--json'));
  await d.once('accepted', () => ctx.tool('owner', 'accept', id, String(state.pull), state.sha, '--json'));
  await d.once('merged', async () => { await ctx.tool('owner', 'apply', id, String(state.pull), '--json'); await ctx.land(); });
  await d.once('asked', () => ctx.hint(id, 'merged'));
  const payments = await ctx.payments('stripe', id);
  const check = paymentCheck(payments, 1);
  const detail = await ctx.board('owner', 'GET', `/bounties/${id}.json`);
  // The board records a Stripe payment as 'recorded' until the solver confirms receipt; both mean paid.
  const paid = ['recorded', 'confirmed'].includes(detail.json?.bounty?.payment?.state);
  d.save('done');
  const pass = check.ok && paid;
  return { number: 1, expected: 'exactly one succeeded Stripe test payment of $1 to the solver, and the board records it as paid', happened: `${check.words}; board says ${detail.json?.bounty?.payment?.state ?? 'nothing'}`, pass };
}

export const RUNS = { 1: runStripeAutomatic };
