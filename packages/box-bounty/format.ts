import type { BountyRecord } from './record.js';

export const FORMAT_MARKER = '<!-- box-bounty-format';
/** The block `post` writes into the issue, once. Every other version reads as invalid. */
export interface BountyFormat {
  readonly schemaVersion: 4;
  readonly kind: 'box-bounty';
  readonly id: string;
  readonly repository: string;
  readonly branch: string;
  readonly workCommit: string;
  readonly createdAt: string;
  readonly reward: { readonly amount: number; readonly currency: 'USD' };
}
export type FormatRead = { readonly kind: 'absent' } | { readonly kind: 'invalid' } | { readonly kind: 'present'; readonly value: BountyFormat; readonly start: number };
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{40}$/.test(value);
const keys = (value: Record<string, unknown>, names: readonly string[]) => Object.keys(value).sort().join(',') === [...names].sort().join(',');
function parse(value: unknown): BountyFormat | null {
  if (!object(value)) return null;
  if (!keys(value, ['schemaVersion', 'kind', 'id', 'repository', 'branch', 'workCommit', 'createdAt', 'reward'])) return null;
  if (value.schemaVersion !== 4 || value.kind !== 'box-bounty' || typeof value.id !== 'string' || !/^bt-[a-f\d]{12}$/.test(value.id)
    || typeof value.repository !== 'string' || !/^[A-Za-z\d_.-]+\/[A-Za-z\d_.-]+$/.test(value.repository)
    || !sha(value.workCommit) || value.branch !== `box-bounty/${value.id}`
    || typeof value.createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value.createdAt) || !Number.isFinite(Date.parse(value.createdAt)) || new Date(value.createdAt).toISOString().slice(0, 19) !== value.createdAt.slice(0, 19)
    || !object(value.reward) || !keys(value.reward, ['amount', 'currency']) || value.reward.currency !== 'USD') return null;
  const amount = value.reward.amount;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) return null;
  return { schemaVersion: 4, kind: 'box-bounty', id: value.id, repository: value.repository, branch: value.branch, workCommit: value.workCommit, createdAt: value.createdAt, reward: { amount, currency: 'USD' } };
}
export function readFormat(body: string): FormatRead {
  const start = body.indexOf(FORMAT_MARKER);
  if (start < 0) return { kind: 'absent' };
  if (body.indexOf(FORMAT_MARKER, start + FORMAT_MARKER.length) >= 0) return { kind: 'invalid' };
  const match = /^<!-- box-bounty-format\n([^<]*?)\n-->\s*$/.exec(body.slice(start));
  if (match?.[1] === undefined) return { kind: 'invalid' };
  try { const value = parse(JSON.parse(match[1])); return value === null ? { kind: 'invalid' } : { kind: 'present', value, start }; }
  catch { return { kind: 'invalid' }; }
}
// BT60: the least reward, in whole US dollars, a bounty is posted or listed with. The tool refuses to post below it and
// the board does not list below it; both read this one number, so raising it later is this one line. A reader may still
// meet a 0 in an older issue: it is read as the fact it states and never listed.
export const MINIMUM_REWARD_USD = 1;
export const renderFormat = (value: BountyFormat): string => `${FORMAT_MARKER}\n${JSON.stringify(value)}\n-->\n`;
export const publicText = (text: string): string => text.replaceAll('<', '&lt;');
// The amount a posted bounty is bound to state. It lives in the format block of the body the tool posted — the artifact
// GitHub accepted — never in the record's `reward` summary on its own: that file is agent-editable. A body that holds no
// block is bound to the record's amount, $0 when it names none.
export function boundAmount(record: BountyRecord): number | undefined {
  const posted = readFormat(record.github.body);
  return posted.kind === 'present' ? posted.value.reward.amount : record.reward?.amount;
}
export const formatFor = (record: BountyRecord): BountyFormat => ({
  schemaVersion: 4, kind: 'box-bounty', id: record.id, repository: record.github.repository, branch: record.github.branch,
  workCommit: record.github.commit, createdAt: record.createdAt, reward: { amount: record.reward?.amount ?? 0, currency: 'USD' }
});

/** The text of the link to the bounty that `submit` writes into every pull request; the website searches GitHub for it. */
export const BOUNTY_LINK_TEXT = 'See the bounty on Omakase Box';
