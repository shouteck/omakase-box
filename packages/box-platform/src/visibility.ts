// Who may see a payee's owner-only methods, and on what. The rule lives here and
// nowhere else (PLATFORM-UX section 5, with D-2026-10-22-k43-decisions): only the
// poster of one bounty, on that bounty's page, while it owes this solver, and at no other time.
export type PaidEvent = { at: string; amount: number | null; withdrawn: number | null; to?: string | null };
export type Receipt = { says: 'received'; record_at: string; at: string };
// A row from before S5 may still say otherwise: it is read as no answer (see currentReceipt).
export type Role = 'owner' | 'payee' | 'other';
/** Who is looking: the GitHub ID decides every role; the login is for showing a name (PF61). */
export type Viewer = { github_id: number; login: string };

/** Names only: matching a shown or recorded name. Never a permission: a login can change hands (PF61). */
export const same = (a: string | null, b: string | null): boolean => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

/** An answer about an earlier record says nothing about this one. */
export const currentReceipt = (record: PaidEvent | null, receipt: Receipt | null): Receipt | null =>
  record !== null && receipt !== null && receipt.says === 'received' && receipt.record_at === record.at ? receipt : null;

export type MergedAuthor = { number: number; author: string; author_id: number | null };
export type PaymentFacts = {
  amount: number; poster: string;
  /** PF61: the poster's GitHub ID as GitHub gave it; null on an older row, which then confirms nobody as owner. */
  poster_id: number | null;
  merged: readonly MergedAuthor[];
  record: PaidEvent | null;
  receipt: Receipt | null;
  /** A solution only the poster can confirm: nobody is named before a record names them. */
  unconfirmed?: boolean;
};

/** The one merged author of a rewarded bounty. More than one: the owner decides, and nobody is named until a record names one
    of them (the record names a login among this bounty's own merged authors: a name match, not a permission). */
export function payeePull(facts: Pick<PaymentFacts, 'amount' | 'unconfirmed'> & { merged: readonly (Pick<MergedAuthor, 'number' | 'author'> & { author_id?: number | null })[]; record?: PaidEvent | null }) {
  if (facts.amount === 0) return null;
  const recorded = facts.merged.find(pull => same(pull.author, facts.record?.to ?? null));
  if (recorded !== undefined) return recorded;
  if (facts.merged.length === 1 && facts.unconfirmed !== true) return facts.merged[0]!;
  return null;
}
export const payeeOf = (facts: Parameters<typeof payeePull>[0]): string | null => payeePull(facts)?.author ?? null;

/** PF61: by GitHub ID only. A row with no ID confirms nobody: the role is `other`, which hides and refuses (fails safe). */
export function roleOf(facts: PaymentFacts, viewer: Viewer | null): Role {
  if (viewer === null) return 'other';
  if (facts.poster_id !== null && viewer.github_id === facts.poster_id) return 'owner';
  const payee = payeePull(facts);
  return payee !== null && payee.author_id !== null && payee.author_id !== undefined && viewer.github_id === payee.author_id ? 'payee' : 'other';
}

export function ownerOnlyAllowed(facts: PaymentFacts, viewer: Viewer | null): boolean {
  if (payeePull(facts) === null || roleOf(facts, viewer) !== 'owner') return false;
  return facts.record === null;
}
