// reads: scripts/sandbox-runs.mjs, scripts/sandbox-run.mjs, scripts/sandbox-live.mjs, tests/kitchen/sandbox-harness.ts
// BT108: the six sandbox runs against the stand-ins, in order, on one database as the script keeps it. Then the wrong-result checks
// (each run prints fail and the exit code is non-zero), the restarts (a run stopped after each step continues and pays once), and the
// journals (a card or solver rows left aside by a stopped run go back at the next start).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import * as runs from '../../scripts/sandbox-runs.mjs';
import { setClearsLimits } from '../../scripts/sandbox-live.mjs';
import { MANUAL_STEPS, missingSteps } from '../../scripts/sandbox-run.mjs';
import { makeHarness } from './sandbox-harness.js';

let dir = '';
let harness!: Awaited<ReturnType<typeof makeHarness>>;
let ctx: any;
const states: Record<number, any> = {};
const fresh = (run: number) => ({ run, bounty: null, step: null, pull: null, sha: null });
const runOne = (run: number, extra: object = {}) => {
  const state = runs.readState(ctx.folder, run) ?? fresh(run);
  states[run] = state;
  return RUN(run)(extra ? { ...ctx, ...extra } : ctx, state);
};
const RUN = (run: number) => runs.RUNS[run]!;
const say = (number: number, outcome: { expected: string; happened: string; pass: boolean }) => console.log(runs.resultLine(number, outcome.expected, outcome.happened, outcome.pass));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bt108-runs-'));
  harness = await makeHarness(join(dir, 'run'));
  ctx = harness.ctx;
}, 120000);

afterAll(async () => {
  await harness.stop();
  rmSync(dir, { recursive: true, force: true });
});

it('the three manual steps: the script names the three still to do on an empty board, the board takes them through its own routes, and then none are named', async () => {
  expect(MANUAL_STEPS).toHaveLength(3);
  expect(MANUAL_STEPS.join('\n')).toContain('4242 4242 4242 4242');
  expect(MANUAL_STEPS.join('\n')).not.toContain('0002');
  expect(MANUAL_STEPS.join('\n')).not.toContain('PayPal (buyer');
  expect(missingSteps(await ctx.manualFacts())).toEqual(MANUAL_STEPS);
  await harness.setUp();
  expect(missingSteps(await ctx.manualFacts())).toEqual([]);
}, 300000);

it('--run N asks only for the steps that run needs: run 2 the solver\'s PayPal step alone; runs 1 and 3 the card and Stripe', async () => {
  const facts = { ownerCard: false, solverStripe: false, solverPayPal: false };
  expect(missingSteps(facts, [2])).toEqual([MANUAL_STEPS[2]]);
  expect(missingSteps(facts, [1])).toEqual([MANUAL_STEPS[0], MANUAL_STEPS[1]]);
  expect(missingSteps(facts, [4])).toEqual([MANUAL_STEPS[1]]);
}, 60000);

it('run 1: one Stripe test payment of $1, asked from Stripe, and the board records it as paid', async () => {
  const outcome = await runOne(1); say(1, outcome); expect(outcome.pass).toBe(true);
}, 900000);

it('run 2: one PayPal test payment of $1, asked from PayPal, none through Stripe, and the board records it as paid; automatic payment is on again after, and its journal is gone', async () => {
  const outcome = await runOne(2); say(2, outcome); expect(outcome.pass).toBe(true);
  expect(outcome.happened).toContain('board says');
  expect(await ctx.automaticNow()).toMatchObject({ state: 'on' });
  expect(existsSync(join(ctx.folder, runs.AUTOMATIC_JOURNAL))).toBe(false);
  expect(harness.announced.some((line: string) => line.startsWith('Bounty page: ') && line.endsWith(`/b/${runs.readState(ctx.folder, 2)!.bounty}/`))).toBe(true);
  expect(harness.announced).toContain('Owner: press Pay with PayPal on this page and approve it with the sandbox Personal account.');
}, 900000);

it('run 2 waits for the owner for at most 30 minutes, asking PayPal every 15 seconds, then says none came', async () => {
  let clock = 1000;
  const sleeps: number[] = [];
  const asked = { calls: 0 };
  const waiting = { now: () => clock, sleep: async (ms: number) => { sleeps.push(ms); clock += ms; }, paypalCapture: async () => { asked.calls += 1; return null; } };
  expect(await runs.waitForCapture(waiting, 'bt-000000000001')).toBeNull();
  expect(sleeps.reduce((total, ms) => total + ms, 0)).toBe(runs.PAY_WAIT_MS);
  expect(Math.max(...sleeps)).toBe(runs.PAY_POLL_MS);
  expect(asked.calls).toBe(sleeps.length + 1);
  // A payment that comes in at the second ask is taken at once.
  let seen = 0;
  const paid = { now: () => 0, sleep: async () => {}, paypalCapture: async () => (seen += 1) === 2 ? { status: 'COMPLETED', customId: 'x', amount: '1.00', currency: 'USD' } : null };
  expect(await runs.waitForCapture(paid, 'x')).toMatchObject({ status: 'COMPLETED' });
  expect(seen).toBe(2);
}, 60000);

it('after a merge the website reads again for at most a minute, then once more: a payment that shows late is still one', async () => {
  let reads = 0;
  let shown = false;
  const late = { sleep: async () => {}, refresh: async () => { reads += 1; if (reads === 3) shown = true; } };
  await runs.readUntil(late, async () => shown);
  expect(reads).toBe(4); // three reads until the payment shows, then one more
  expect(shown).toBe(true);
}, 60000);

it('run 3: the failing card is swapped in for the run and the good one put back; nothing paid, nothing tried through PayPal, the board says declined, and the payment is still owed', async () => {
  const outcome = await runOne(3); say(3, outcome); expect(outcome.pass).toBe(true);
  expect(await ctx.cardNow()).not.toBe(runs.FAILING_CARD);
}, 900000);

it('run 4: the solver rows are set aside for the run and put back; nothing charged and the bounty open again', async () => {
  const outcome = await runOne(4); say(4, outcome); expect(outcome.pass).toBe(true);
  expect((await ctx.solverRows()).stripe).not.toBeNull();
  expect((await ctx.solverRows()).paypal).not.toBeNull();
}, 900000);

it('run 5: accept, then merge: exactly one Stripe payment, still one after a second hint', async () => {
  const outcome = await runOne(5); say(5, outcome); expect(outcome.pass).toBe(true);
}, 900000);

it('run 6: merge without accept: exactly one Stripe payment', async () => {
  const outcome = await runOne(6); say(6, outcome); expect(outcome.pass).toBe(true);
}, 900000);

// A wrong provider answer: one more succeeded payment than the run expects is added to each provider's list. Each run then prints fail
// and the exit code is non-zero. The bounty is the one the run already finished; the board is not changed.
for (const number of [1, 2, 3, 4, 5, 6]) {
  it(`run ${number}: a wrong answer from the providers prints fail and the exit code is non-zero`, async () => {
    const wrong = { ...ctx, payments: async (provider: string, id: string, since?: number) => [...await ctx.payments(provider, id, since), { state: 'succeeded', amount: 1 }] };
    expect(states[number]!.step).toBe('done');
    const outcome = await RUN(number)(wrong, { ...states[number], step: 'done' });
    say(number, outcome);
    expect(outcome.pass).toBe(false);
    expect(runs.exitCodeFor([outcome])).toBe(1);
  }, 300000);
}

it('a run stopped after each step continues from its record and makes one payment, never a second bounty', async () => {
  for (const step of ['created', 'posted', 'submitted', 'looked', 'accepted', 'merged', 'asked', 'again']) {
    await expect(RUN(5)({ ...ctx, stopAfter: step }, fresh(5))).rejects.toBeInstanceOf(runs.Stopped);
    const stored = runs.readState(ctx.folder, 5)!;
    expect(stored.step).toBe(step);
    const resumed = await RUN(5)(ctx, { ...stored });
    expect({ step, pass: resumed.pass, happened: resumed.happened }).toEqual({ step, pass: true, happened: expect.stringContaining('1 succeeded payment(s)') });
    expect(runs.readState(ctx.folder, 5)!.bounty).toBe(stored.bounty);
  }
}, 1800000);

it('a run stopped after accept and before its payment, started again, makes one payment', async () => {
  await expect(RUN(5)({ ...ctx, stopAfter: 'accepted' }, fresh(5))).rejects.toBeInstanceOf(runs.Stopped);
  const stored = runs.readState(ctx.folder, 5)!;
  expect(stored.step).toBe('accepted');
  const resumed = await RUN(5)(ctx, { ...stored });
  say(5, resumed);
  expect(resumed.pass).toBe(true);
}, 900000);

it('a card left failing by a stopped run is put back at the next start, and a stopped run 3 puts the good card back in its finally block', async () => {
  const good = await ctx.cardNow();
  // The failing card is the id Stripe gives the attached test card, as run 3 records it.
  const failing = await ctx.attachCard(runs.FAILING_CARD);
  runs.writeJson(ctx.folder, runs.CARD_JOURNAL, { good, failing });
  await ctx.setCard(failing);
  expect(await runs.repairAtStart(ctx)).toEqual(['owner card']);
  expect(await ctx.cardNow()).toBe(good);
  expect(runs.readJson(ctx.folder, runs.CARD_JOURNAL)).toBeNull();
  await expect(RUN(3)({ ...ctx, stopAfter: 'accepted' }, fresh(3))).rejects.toBeInstanceOf(runs.Stopped);
  expect(await ctx.cardNow()).toBe(good);
  const resumed = await RUN(3)(ctx, { ...runs.readState(ctx.folder, 3)! });
  expect(resumed.pass).toBe(true);
}, 900000);

it('solver rows left set aside by a stopped run are put back at the next start', async () => {
  const rows = await ctx.solverRows();
  runs.writeJson(ctx.folder, runs.SOLVER_JOURNAL, rows);
  await ctx.removeSolverRows();
  expect((await ctx.solverRows()).stripe).toBeNull();
  expect(await runs.repairAtStart(ctx)).toEqual(['solver rows']);
  expect((await ctx.solverRows()).stripe).not.toBeNull();
  expect((await ctx.solverRows()).paypal).not.toBeNull();
  expect(existsSync(join(ctx.folder, runs.SOLVER_JOURNAL))).toBe(false);
}, 60000);

it('the state file keeps only the run number, bounty, step, pull request number, commit and the start time', () => {
  const file = JSON.parse(readFileSync(join(ctx.folder, runs.STATE_FILE), 'utf8'));
  expect(file.runs.length).toBeGreaterThan(0);
  for (const entry of file.runs) expect(Object.keys(entry).sort()).toEqual(['bounty', 'pull', 'run', 'sha', 'started', 'step']);
});

it('the exit code is 0 only when every run passed', () => {
  expect(runs.exitCodeFor([{ pass: true }, { pass: true }])).toBe(0);
  expect(runs.exitCodeFor([{ pass: true }, { pass: false }])).toBe(1);
});

it('an interrupt stops the run at the next saved step: the record is written first, and the run keeps its record', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'bt108-interrupt-'));
  try {
    const state = { run: 5, bounty: 'bt-interrupted', step: null as string | null, pull: null, sha: null, started: null };
    const driven = await runs.drive({ folder, now: () => 1, interrupted: () => true }, state);
    expect(() => driven.save('created')).toThrow(runs.Stopped);
    expect(runs.readState(folder, 5)).toMatchObject({ run: 5, bounty: 'bt-interrupted', step: 'created' });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it('a run that did not pass is closed first, then its record is removed, so the next start makes a new bounty; a run that passed keeps its record', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'bt108-finish-'));
  try {
    runs.writeState(folder, { run: 5, bounty: 'bt-kept', step: 'done', pull: 1, sha: 'a' });
    runs.writeState(folder, { run: 6, bounty: 'bt-failed', step: 'asked', pull: 2, sha: 'b' });
    let seenAtClose: unknown = null;
    const closing = async () => { seenAtClose = runs.readState(folder, 6); return { closed: ['issue 1'], failed: [] }; };
    expect(await runs.finishRun({ folder, number: 5, pass: true, close: closing })).toEqual({ cleared: false, closed: null });
    expect(runs.readState(folder, 5)!.bounty).toBe('bt-kept');
    const ended = await runs.finishRun({ folder, number: 6, pass: false, close: closing });
    expect(ended.cleared).toBe(true);
    expect(seenAtClose).toMatchObject({ run: 6, bounty: 'bt-failed' });
    expect(runs.readState(folder, 6)).toBeNull();
    expect(runs.readState(folder, 5)!.bounty).toBe('bt-kept');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** The board's hint count is full for this minute, and its search timer has just run, so the only way a new bounty is listed is a hint. */
const fillHints = async () => {
  const db = harness.board.env.DB;
  await db.prepare("INSERT INTO meta (key, value) VALUES ('hint_minute', ?), ('hint_count', '30'), ('search_tried_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .bind(String(Math.floor(Date.now() / 60000)), String(Date.now())).run();
};

it('with the hint count full for the minute, a run still lists the bounty and pays once', async () => {
  await fillHints();
  const result = await RUN(5)(ctx, fresh(5));
  expect({ pass: result.pass, happened: result.happened }).toEqual({ pass: true, happened: expect.stringContaining('1 succeeded payment(s)') });
}, 1800000);

it('without the limits cleared, the same full count means the bounty is not listed, and the run stops naming discover', async () => {
  setClearsLimits(false);
  try {
    await fillHints();
    await expect(RUN(5)(ctx, fresh(5))).rejects.toThrow(/did not discover the bounty .*"began":"bookmark","more":false,"bounties":\[\]/);
  } finally {
    setClearsLimits(true);
  }
}, 1800000);

it('a hint the board refuses stops the run and names the status and the board\'s answer', async () => {
  const id = runs.readState(ctx.folder, 5)!.bounty;
  setClearsLimits(false);
  try {
    await fillHints();
    await expect(ctx.hint(id, 'merged')).rejects.toThrow(/refused the merged hint for .* with status 429: .*Too many hints this minute/);
  } finally {
    setClearsLimits(true);
  }
}, 600000);
