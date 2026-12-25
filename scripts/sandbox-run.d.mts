// Declarations for scripts/sandbox-run.mjs, read by the BT108 tests and the script.
export class Refusal extends Error {}
export const SANDBOX_REPOSITORY: string;
export const PAYPAL_SANDBOX_API: string;
export const STRIPE_API: string;
export const REQUIRED_ENV: string[];
export const RUNS: string[];
export const PAGE_WORDS: Record<string, string>;
export const MANUAL_STEPS: string[];
export const MANUAL_FACTS: string[];
export function missingEnv(env: Record<string, string | undefined>): string[];
export function manualFactsOf(db: { prepare(sql: string): { bind(...values: unknown[]): { first<T = unknown>(): Promise<T | null> } } }, ownerId: number, solverId: number): Promise<Record<string, boolean>>;
export function missingSteps(facts: Record<string, boolean>): string[];
export function checkStripeKey(key: string | undefined): void;
export function checkStripeApi(url: string | undefined): void;
export function checkPayPalApi(url: string | undefined): void;
export function checkRepository(name: string): void;
export function checkLocalAddress(url: string): void;
export function checkToolBoard(toolBoard: string | undefined, localUrl: string): void;
export function checkDistinctLogins(owner: string | undefined, solver: string | undefined): void;
export function hashOf(token: string): string;
export function cookieFor(token: string): string;
export function prepareDataFolder(folder: string, fresh: boolean): string;
export function newSession(db: { prepare(sql: string): { bind(...values: unknown[]): { run(): Promise<unknown> } } }, githubId: number, login: string, now: number): Promise<string>;
export function sessionLinkServer(boardUrl: string, tokens: { owner: string; solver: string }): import('node:http').Server;
export function scrub(message: string, values: Record<string, string>): string;
export function main(argv?: string[], env?: Record<string, string | undefined>): Promise<number>;
