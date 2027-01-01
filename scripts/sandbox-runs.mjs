// BT108: the sandbox runs. Each run is one function with its own bounty of $1, driven through the built tool's commands and
// checked against the providers' own lists, never our database. The context (ctx) is passed in: the real script builds it from the
// local board, the tool's CLI, GitHub and the two test systems; the tests build it from the stand-ins. A run's steps are saved in
// the state file, so a stopped run continues where it stopped and never asks for a second payment.
//
// ctx = {
//   folder,                        the data folder (state and journal files live here)
//   stopAfter?                     a step name: the run stops (throws Stopped) right after saving it; tests use it for restarts
//   tool(actor, ...args) → parsed JSON (the tool's --json output), throws on a non-zero exit
//   board(actor, method, path, body?) → { status, json }   the board's own HTTP routes, with the actor's session (actor undefined: none)
//   solverSubmit(id) → { number, sha }   the solver takes the bounty and submits a pull request (tool commands and git)
//   payments('stripe', id, since) → [{ state, amount }]   the solver's Stripe payment intents created since `since` (ms), every page, filtered by this bounty's id; every attempt is listed
//   paypalCapture(id) → null | { status, customId, amount, currency }   the capture the board recorded for this bounty, asked from PayPal by its id (null: none)
//   merge(sha)                     a plain `git merge` of the solver's commit into the owner's branch
//   land()                         the default branch reaches GitHub after a merge
//   refresh()                      the board reads GitHub now, every bounty it holds, then settles what is owed
//   automaticNow() → { state, maximum }   the owner's automatic payment: 'none' (no method), 'off' or 'on'
//   setAutomatic(on, maximum?)     the owner's automatic payment on or off, through the board's own pay route
//   bountyPage(id) → string        the address of the bounty's page on the board, where the owner pays by hand
//   announce(line)                 one line for the person at the keyboard
//   sleep(ms)                      waits; tests replace it
//   now()                          the clock in milliseconds
//   interrupted?()                 true after a Ctrl-C
//   cardNow() / setCard(method)    the owner's saved card method (setCard is the one exception the script makes, see the journal)
//   attachCard(method)             the Stripe test API attaches a test card to the owner's saved customer
//   solverRows() / putSolverRows(rows) / removeSolverRows()   the solver's connection rows, set aside for run 4 and put back
// }
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const AMOUNT_CENTS = 100;
export const STEPS = ['posted', 'submitted', 'looked', 'accepted', 'merged', 'asked', 'again', 'done'];
export const RUN_NAMES = [
  'Stripe, automatic',
  'PayPal, one click',
  'declined, then nothing charged through the other method',
  'solver not connected: accept, nothing charged, still owed',
  'accept, then merge: one payment, never two',
  'merge, then accept: owed and paid once',
];
export const TASK = 'Change the word in app.txt from broken to fixed.\n';
/** The test card that saves but fails when charged (4000 0000 0000 0341). */
export const FAILING_CARD = 'pm_card_chargeCustomerFail';
export const STATE_FILE = 'run-state.json';
export const CARD_JOURNAL = 'card-restore.json';
export const SOLVER_JOURNAL = 'set-aside.json';
export const AUTOMATIC_JOURNAL = 'automatic-restore.json';
/** Run 2: the owner has this long to press Pay with PayPal, checked every PAY_POLL_MS. */
export const PAY_WAIT_MS = 30 * 60 * 1000;
export const PAY_POLL_MS = 15 * 1000;
/**
 * The manual steps each run needs (names as in MANUAL_FACTS in sandbox-run.mjs). Run 2 pays by hand with PayPal, so it needs the
 * solver's PayPal connection only. Run 4 sets the solver's connections aside and puts them back, so it needs the Stripe one.
 */
export const RUN_NEEDS = {
  1: ['ownerCard', 'solverStripe'],
  2: ['solverPayPal'],
  3: ['ownerCard', 'solverStripe'],
  4: ['solverStripe'],
  5: ['ownerCard', 'solverStripe'],
  6: ['ownerCard', 'solverStripe'],
};

export class Stopped extends Error {
  constructor(step) { super(`stopped after ${step}`); this.name = 'Stopped'; this.step = step; }
}

/** Writes one JSON file whole, then renames it into place, owner-only. */
export function writeJson(folder, name, value) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, name);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export function readJson(folder, name) {
  try { return JSON.parse(readFileSync(join(folder, name), 'utf8')); } catch { return null; }
}

export function removeJson(folder, name) {
  rmSync(join(folder, name), { force: true });
}

/** The state file: one record per run (run number, bounty id, last step reached, and the pull request number and commit once known). */
const validRun = entry => entry !== null && typeof entry === 'object' && typeof entry.run === 'number' && typeof entry.step === 'string';

export function readRuns(folder) {
  const file = readJson(folder, STATE_FILE);
  return Array.isArray(file?.runs) ? file.runs.filter(validRun) : [];
}

export function readState(folder, run) {
  return readRuns(folder).find(entry => entry.run === run) ?? null;
}

export function writeState(folder, state) {
  const runs = readRuns(folder).filter(entry => entry.run !== state.run);
  runs.push({ run: state.run, bounty: state.bounty ?? null, step: state.step, pull: state.pull ?? null, sha: state.sha ?? null, started: state.started ?? null });
  runs.sort((first, second) => first.run - second.run);
  writeJson(folder, STATE_FILE, { runs });
}

/** Removes one run's record and keeps the others. */
export function removeRunState(folder, run) {
  const runs = readRuns(folder).filter(entry => entry.run !== run);
  writeJson(folder, STATE_FILE, { runs });
}

export function clearState(folder) {
  removeJson(folder, STATE_FILE);
}

/**
 * The end of a run that did not pass: its opened items are closed first, then its record is removed, so the next start makes a new
 * bounty (it is test money). A run that passed keeps its record, for --check-paypal.
 */
export async function finishRun({ folder, number, pass, close }) {
  if (pass) return { cleared: false, closed: null };
  const closed = await close();
  removeRunState(folder, number);
  return { cleared: true, closed };
}

/** True once the state has reached this step. */
export const reached = (state, step) => STEPS.indexOf(state.step) >= STEPS.indexOf(step);

/** The manual facts the runs in `numbers` need, each once. */
export function factsNeeded(numbers) {
  return [...new Set(numbers.flatMap(number => RUN_NEEDS[number] ?? []))];
}

/** Exactly `count` payments in `state` for this bounty, as the provider lists them. */
export function paymentCheck(payments, count, state = 'succeeded') {
  const matching = payments.filter(payment => payment.state === state);
  return { ok: matching.length === count, words: `${matching.length} ${state} payment(s) on the provider for this bounty` };
}

/** No attempt at all on the provider for this bounty. */
export function attemptCheck(payments) {
  return { ok: payments.length === 0, words: `${payments.length} payment attempt(s) on the provider for this bounty` };
}

/**
 * PayPal's capture for the bounty, asked by the capture id the board recorded: completed, $1.00 USD, carrying this bounty's id.
 * PayPal's record is what is checked; the solver's account is not, because the board keeps no order id after payment.
 */
export function captureCheck(capture, id) {
  if (capture === null) return { ok: false, words: 'PayPal has no payment for the capture the board recorded' };
  const ok = capture.status === 'COMPLETED' && capture.customId === id && capture.amount === '1.00' && capture.currency === 'USD';
  return { ok, words: `PayPal payment ${capture.status}, $${capture.amount} ${capture.currency}, carrying this bounty's id ${capture.customId === id ? 'yes' : 'no'}` };
}

/** The board has no PayPal payment for the bounty. The board's record is what is checked here, not PayPal. */
export function noPaymentCheck(capture) {
  return { ok: capture === null, words: capture === null ? 'the board has no PayPal payment for this bounty' : 'the board has a PayPal payment for this bounty' };
}

export function resultLine(number, expected, happened, pass) {
  return `Run ${number}: expected ${expected}; happened ${happened}; ${pass ? 'pass' : 'fail'}`;
}

/** 0 when every run passed, 1 otherwise: the script's exit code for the runs. */
export function exitCodeFor(results) {
  return results.every(result => result.pass) ? 0 : 1;
}

/**
 * The step keeper for one run: `once` performs a step only when the state has not reached it, and saves it after. `save` also
 * stops the run when ctx.stopAfter names the step just saved.
 */
export async function drive(ctx, state) {
  // The run's start: the Stripe list asks only for payments made since then.
  state.started ??= ctx.now();
  const save = step => {
    state.step = step;
    writeState(ctx.folder, state);
    // An interrupt (Ctrl-C) stops the run at the next saved step, after that step's record is written.
    if (ctx.stopAfter === step || ctx.interrupted?.() === true) throw new Stopped(step);
  };
  const once = async (step, action) => { if (!reached(state, step)) { await action(); save(step); } };
  // A finished run closes its bounty: an accepted one stays open until then, and posting the same task would show it again.
  const done = async () => {
    await ctx.tool('owner', 'close', state.bounty, '--json');
    // The website reads one bounty once in five seconds: a close it was told of sooner waits for its next reading, and
    // until then it answers that the task is open.
    await ctx.refresh();
    save('done');
  };
  return { once, save, done };
}

const paidState = state => state === 'recorded' || state === 'confirmed';

async function boardPayment(ctx, id) {
  const detail = await ctx.board('owner', 'GET', `/bounties/${id}.json`);
  return detail.json?.bounty?.payment ?? {};
}

/** The bounty, its pull request and the solver's commit, all through the tool and the solver's git. */
async function openAndSubmit(ctx, d, state, title) {
  await d.once('posted', async () => {
    // Each run has its own task file (prepareTools): the same task twice would be the same bounty.
    const posted = await ctx.tool('owner', 'post', '--task', `TASK-${title.split(' ').at(-1)}.md`, '--reward', '1', '--json');
    state.bounty = posted.id;
    // `post` told the website of it; this confirms that it is listed.
    await readUntil(ctx, async () => (await ctx.board(undefined, 'GET', `/api/bounties/${posted.id}`)).status === 200);
  });
  const id = state.bounty;
  await d.once('submitted', async () => { const submitted = await ctx.solverSubmit(id); state.pull = submitted.number; state.sha = submitted.sha; });
  await d.once('looked', () => ctx.tool('owner', 'look', id, String(state.pull), '--json'));
}

async function accept(ctx, d, state) {
  await d.once('accepted', () => ctx.tool('owner', 'accept', state.bounty, String(state.pull), state.sha, '--json'));
}

/** Merged by hand, then `accept`: it records the acceptance when none stands. The run ends with `close`. */
async function merge(ctx, d, state) {
  await d.once('merged', async () => { await ctx.merge(state.sha); await ctx.tool('owner', 'accept', state.bounty, String(state.pull), state.sha, '--json'); await ctx.land(); });
  await d.once('asked', () => ctx.refresh());
}

const result = (number, expected, happened, pass) => ({ number, expected, happened, pass });

const RUN_ONE_MAXIMUM = 5;

/** Run 1: the owner's Stripe card, automatic payment on, accepted and merged. Expects one Stripe payment. */
export async function runStripeAutomatic(ctx, state) {
  const d = await drive(ctx, state);
  await openAndSubmit(ctx, d, state, 'Sandbox run 1');
  // Saving the card does not switch automatic payment on; the owner's pay route does, with a maximum (Stripe only).
  if ((await ctx.automaticNow()).state !== 'on') await ctx.setAutomatic(true, RUN_ONE_MAXIMUM);
  await accept(ctx, d, state);
  await merge(ctx, d, state);
  const check = paymentCheck(await ctx.payments('stripe', state.bounty, state.started), 1);
  const payment = await boardPayment(ctx, state.bounty);
  await d.done();
  // The board records a Stripe payment as 'recorded' until the solver confirms receipt; both mean paid.
  return result(1, 'exactly one succeeded Stripe test payment of $1 to the solver, and the board records it as paid', `${check.words}; board says ${payment.state ?? 'nothing'}`, check.ok && paidState(payment.state));
}

/**
 * Puts the owner's automatic payment back to what the journal says (on, with its maximum), then removes the journal. Returns false
 * when no journal was left. Used at the end of run 2 and by the start repair, so a stopped run never leaves it off.
 */
export async function restoreAutomatic(ctx) {
  const before = readJson(ctx.folder, AUTOMATIC_JOURNAL);
  if (before === null) return false;
  if (before.state === 'on') await ctx.setAutomatic(true, before.maximum);
  removeJson(ctx.folder, AUTOMATIC_JOURNAL);
  return true;
}

/**
 * The website reads GitHub when it is asked, so a merge or an approval can show a little late. Reads again every 10 seconds for at
 * most a minute, until `done()` says so, then once more: the count after that read is the one that is checked.
 */
export async function readUntil(ctx, done) {
  for (let tries = 0; tries < 6 && !(await done()); tries += 1) {
    await ctx.sleep(10000);
    await ctx.refresh();
  }
  await ctx.refresh();
}

/** The owner's capture from PayPal for the bounty, asked every PAY_POLL_MS for at most PAY_WAIT_MS. null when none came in time. */
export async function waitForCapture(ctx, id) {
  const deadline = ctx.now() + PAY_WAIT_MS;
  for (;;) {
    const capture = await ctx.paypalCapture(id);
    if (capture !== null) return capture;
    if (ctx.now() >= deadline) return null;
    if (ctx.interrupted?.() === true) throw new Stopped('waiting for the owner to pay');
    await ctx.sleep(Math.min(PAY_POLL_MS, deadline - ctx.now()));
  }
}

/**
 * Run 2: PayPal, one click. Automatic payment is off while the bounty is created, posted, submitted, accepted and merged, so nothing is
 * charged by itself; it is put back in a finally block. Then the owner pays by hand on the bounty page with PayPal. Expects one completed
 * PayPal payment of $1, none through Stripe, and the board records it as paid.
 */
export async function runPayPalOneClick(ctx, state) {
  const d = await drive(ctx, state);
  if (!reached(state, 'merged')) {
    const before = await ctx.automaticNow();
    writeJson(ctx.folder, AUTOMATIC_JOURNAL, before);
    if (before.state === 'on') await ctx.setAutomatic(false, before.maximum);
    try {
      await openAndSubmit(ctx, d, state, 'Sandbox run 2');
      await accept(ctx, d, state);
      await merge(ctx, d, state);
    } finally {
      await restoreAutomatic(ctx);
    }
  }
  ctx.announce(`Bounty page: ${ctx.bountyPage(state.bounty)}`);
  ctx.announce('Owner: press Pay with PayPal on this page and approve it with the sandbox Personal account.');
  const capture = await waitForCapture(ctx, state.bounty);
  // After the approval the website reads again, so it records the payment; the check comes after that read.
  if (capture !== null) await readUntil(ctx, async () => paidState((await boardPayment(ctx, state.bounty)).state));
  const check = captureCheck(capture, state.bounty);
  const other = attemptCheck(await ctx.payments('stripe', state.bounty, state.started));
  const payment = await boardPayment(ctx, state.bounty);
  await d.done();
  return result(2, 'one completed PayPal payment of $1 for this bounty, none through Stripe, and the board records it as paid', `${check.words}; ${other.words}; board says ${payment.state ?? 'nothing'}`, check.ok && other.ok && paidState(payment.state));
}

/**
 * Run 3: the owner's card fails when charged. The script attaches the failing test card, points the owner's saved card at it, and
 * puts the good one back in a finally block. Expects nothing paid, nothing tried through PayPal, the board says declined, and the
 * payment is still owed, so the owner can pay.
 */
export async function runDeclined(ctx, state) {
  const d = await drive(ctx, state);
  if (!reached(state, 'done')) {
    const good = await ctx.cardNow();
    // Stripe answers the attach with the card's own id. The website must charge that id, as it does for a card an owner saved.
    const failing = await ctx.attachCard(FAILING_CARD);
    writeJson(ctx.folder, CARD_JOURNAL, { good, failing });
    await ctx.setCard(failing);
    try {
      await openAndSubmit(ctx, d, state, 'Sandbox run 3');
      await accept(ctx, d, state);
      await merge(ctx, d, state);
    } finally {
      await ctx.setCard(good);
      removeJson(ctx.folder, CARD_JOURNAL);
    }
  }
  const none = paymentCheck(await ctx.payments('stripe', state.bounty, state.started), 0);
  const other = noPaymentCheck(await ctx.paypalCapture(state.bounty));
  const payment = await boardPayment(ctx, state.bounty);
  await d.done();
  return result(3, 'nothing paid, nothing tried through PayPal, the board says declined, and the payment is still owed', `${none.words}; ${other.words}; board says ${payment.charge?.state ?? 'nothing'}; payment ${payment.state ?? 'nothing'}`, none.ok && other.ok && payment.charge?.state === 'declined' && payment.state === 'owed');
}

/**
 * Run 4: the solver is not connected. The solver's rows are set aside for this run and put back in a finally block. The owner
 * accepts, and nothing can be charged. Expects nothing charged and the bounty still owed.
 */
export async function runNotConnected(ctx, state) {
  const d = await drive(ctx, state);
  if (!reached(state, 'done')) {
    const rows = await ctx.solverRows();
    writeJson(ctx.folder, SOLVER_JOURNAL, rows);
    await ctx.removeSolverRows();
    try {
      await openAndSubmit(ctx, d, state, 'Sandbox run 4');
      await accept(ctx, d, state);
      await ctx.refresh();
    } finally {
      await ctx.putSolverRows(rows);
      removeJson(ctx.folder, SOLVER_JOURNAL);
    }
  }
  const stripe = attemptCheck(await ctx.payments('stripe', state.bounty, state.started));
  const paypal = noPaymentCheck(await ctx.paypalCapture(state.bounty));
  const payment = await boardPayment(ctx, state.bounty);
  await d.done();
  return result(4, 'nothing charged, and the bounty still owed', `${stripe.words}; ${paypal.words}; payment ${payment.state ?? 'nothing'}`, stripe.ok && paypal.ok && payment.state === 'owed');
}

/** Run 5: accept, then merge. Expects exactly one Stripe payment, and still one after a second read. */
export async function runAcceptThenMerge(ctx, state) {
  const d = await drive(ctx, state);
  await openAndSubmit(ctx, d, state, 'Sandbox run 5');
  await accept(ctx, d, state);
  await merge(ctx, d, state);
  await d.once('again', () => ctx.refresh());
  const check = paymentCheck(await ctx.payments('stripe', state.bounty, state.started), 1);
  await d.done();
  return result(5, 'exactly one succeeded Stripe test payment of $1, still one after a second read', check.words, check.ok);
}

/** Run 6: merge first, then accept. Expects exactly one Stripe payment. */
export async function runMergeOnly(ctx, state) {
  const d = await drive(ctx, state);
  await openAndSubmit(ctx, d, state, 'Sandbox run 6');
  await merge(ctx, d, state);
  // GitHub can show a merge a moment late, and the website pays when it next reads it: read again, for at most a minute, then once more.
  await readUntil(ctx, async () => (await ctx.payments('stripe', state.bounty, state.started)).length > 0);
  const check = paymentCheck(await ctx.payments('stripe', state.bounty, state.started), 1);
  await d.done();
  return result(6, 'exactly one succeeded Stripe test payment of $1, merged before the accept', check.words, check.ok);
}

export const RUNS = { 1: runStripeAutomatic, 2: runPayPalOneClick, 3: runDeclined, 4: runNotConnected, 5: runAcceptThenMerge, 6: runMergeOnly };

/**
 * Before any run: a card left failing by a stopped run goes back to the good one (restored first when a start finds it still
 * there), and solver rows a stopped run set aside go back. Each journal is removed once its restore is done.
 */
export async function repairAtStart(ctx) {
  const repaired = [];
  const card = readJson(ctx.folder, CARD_JOURNAL);
  if (card !== null) {
    if ((await ctx.cardNow()) === card.failing) { await ctx.setCard(card.good); repaired.push('owner card'); }
    removeJson(ctx.folder, CARD_JOURNAL);
  }
  const rows = readJson(ctx.folder, SOLVER_JOURNAL);
  if (rows !== null) { await ctx.putSolverRows(rows); removeJson(ctx.folder, SOLVER_JOURNAL); repaired.push('solver rows'); }
  if (await restoreAutomatic(ctx)) repaired.push('automatic payment');
  return repaired;
}

/** Runs the six in order. A stopped run continues from its record in the state file; a finished run is only checked again. */
export async function runAll(ctx, report = () => {}) {
  const repaired = await repairAtStart(ctx);
  const results = [];
  for (let number = 1; number <= RUN_NAMES.length; number += 1) {
    const state = readState(ctx.folder, number) ?? { run: number, bounty: null, step: null, pull: null, sha: null };
    const outcome = await RUNS[number](ctx, state);
    report(resultLine(outcome.number, outcome.expected, outcome.happened, outcome.pass));
    results.push(outcome);
  }
  return { repaired, results, exitCode: exitCodeFor(results) };
}
