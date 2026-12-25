// Declarations for scripts/sandbox-runs.mjs, read by the BT108 tests.
export const AMOUNT_CENTS: number;
export const STEPS: string[];
export const RUN_NAMES: string[];
export const TASK: string;
export function readState(folder: string): { run: number; bounty: string | null; step: string | null } | null;
export function writeState(folder: string, state: unknown): void;
export function clearState(folder: string): void;
export function reached(state: { step: string | null }, step: string): boolean;
export function paymentCheck(payments: { state: string; amount: number }[], count: number, state?: string): { ok: boolean; words: string };
export function resultLine(number: number, expected: string, happened: string, pass: boolean): string;
export function drive(ctx: unknown, state: unknown): Promise<unknown>;
export function runStripeAutomatic(ctx: any, state: any): Promise<{ number: number; expected: string; happened: string; pass: boolean }>;
export const RUNS: Record<number, unknown>;
