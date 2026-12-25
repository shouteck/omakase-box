export const PRETEND_SOLVER: Readonly<{ login: string; id: number }>;
export function rewritePull(pull: Record<string, any>): Record<string, any>;
export function rewriteAnswer(
  path: string,
  json: any,
  ours: { isOurs: (pull: any) => boolean; isOursNumber: (number: number) => boolean },
  repository: string,
): { body: any; problem: string | null };
export function startRelay(options: {
  upstream: string;
  repository: string;
  journal: () => { branches: string[]; pulls: number[] };
  port?: number;
}): Promise<{ url: string; problems: string[]; stop: () => Promise<void> }>;
