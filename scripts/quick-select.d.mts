// K84: types for scripts/quick-select.mjs, for the tests that import it (the .mjs file has no declarations of its own).
export function repoReads(rootDir: string, directory: string): Set<string>;
export function readsPath(reads: ReadonlySet<string>, path: string): boolean;
export interface QuickDecision { bounty: boolean; platform: boolean; reason: string }
export function quickDecision(paths: readonly string[], reads: { bountyReads: ReadonlySet<string>; platformReads: ReadonlySet<string> }): QuickDecision;
