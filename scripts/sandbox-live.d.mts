// Declarations for scripts/sandbox-live.mjs, read by the BT108 tests and the script.
export const SANDBOX_REPOSITORY: string;
export const FORK_NAME: string;
export const STRIPE_API: string;
export const PAYPAL_SANDBOX_API: string;
export const GITHUB_API: string;
export const GITHUB_WEB: string;
export const KEY_NAMES: string[];
export const KEYS_FILE: string;
export const OPENED_JOURNAL: string;
export const LOOKBACK_DAYS: number;
export class Refusal extends Error {}
export function checkAddress(address: string, options?: { solverLogin?: string | null }): URL;
export function outbound(address: string, init?: RequestInit, options?: { solverLogin?: string | null }): Promise<Response>;
export function parseKeys(text: string): Record<string, string>;
export function loadKeys(folder: string, env?: Record<string, string | undefined>): { file: string; created: boolean; values: Record<string, string>; empty: string[] };
export function ghAccount(configDir?: string): Promise<{ login: string; id: number }>;
export function ghToken(configDir?: string): Promise<string>;
export function recordOpened(folder: string, item: Record<string, unknown>): void;
export function closeOpened(options: { folder: string; api: string; tokens: Record<string, string>; solverLogin?: string | null }): Promise<{ closed: string[]; failed: { label: string; why: string }[] }>;
export function buildContext(options: Record<string, any>): Record<string, any>;
export function paypalToken(api: string, clientId: string, secret: string): Promise<string>;
export function paypalCapture(api: string, clientId: string, secret: string, captureId: string): Promise<{ status: string; customId: string | null; amount: string | null; currency: string | null } | null>;
export function paypalPayments(api: string, clientId: string, secret: string, bountyId: string, now: number): Promise<{ state: string; amount: number }[]>;
export function stripeIntents(api: string, key: string, account: string | null, since: number): Promise<Record<string, any>[]>;
export function gitHelperEnv(): Record<string, string>;
export function forkExists(api: string, login: string, token: string): Promise<boolean>;
export function quiet(file: string, args: string[]): [string, string[]];
export function childRun(file: string, args: string[], options?: Record<string, any>): Promise<{ status: number; stdout: string; stderr: string }>;
