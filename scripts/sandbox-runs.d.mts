// Declarations for scripts/sandbox-runs.mjs, read by the BT108 tests.
export const AMOUNT_CENTS: number;
export const STEPS: string[];
export const RUN_NAMES: string[];
export const TASK: string;
export const FAILING_CARD: string;
export const STATE_FILE: string;
export const CARD_JOURNAL: string;
export const SOLVER_JOURNAL: string;
export class Stopped extends Error { step: string }
export function writeJson(folder: string, name: string, value: unknown): void;
export function readJson(folder: string, name: string): any;
export function removeJson(folder: string, name: string): void;
export function readRuns(folder: string): { run: number; bounty: string | null; step: string; pull: number | null; sha: string | null }[];
export function readState(folder: string, run: number): { run: number; bounty: string | null; step: string; pull: number | null; sha: string | null } | null;
export function writeState(folder: string, state: unknown): void;
export function clearState(folder: string): void;
export function reached(state: { step: string | null }, step: string): boolean;
export function paymentCheck(payments: { state: string; amount: number }[], count: number, state?: string): { ok: boolean; words: string };
export function attemptCheck(payments: { state: string; amount: number }[]): { ok: boolean; words: string };
export function resultLine(number: number, expected: string, happened: string, pass: boolean): string;
export function exitCodeFor(results: { pass: boolean }[]): number;
export function drive(ctx: any, state: any): Promise<{ once(step: string, action: () => unknown): Promise<void>; save(step: string): void }>;
export const RUNS: Record<number, (ctx: any, state: any) => Promise<{ number: number; expected: string; happened: string; pass: boolean }>>;
export function repairAtStart(ctx: any): Promise<string[]>;
export function runAll(ctx: any, report?: (line: string) => void): Promise<{ repaired: string[]; results: { number: number; expected: string; happened: string; pass: boolean }[]; exitCode: number }>;
