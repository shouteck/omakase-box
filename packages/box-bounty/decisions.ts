// The one rule for what is accepted on a bounty, used by the tool and the website. Pure: the caller reads GitHub or its
// database, turns what it read into the facts below, and uses the answer. Nothing here reads or writes anything.

/** An account as far as it is known: GitHub's id, and the login. */
export interface Account { readonly id?: number | null | undefined; readonly login: string }

/** By GitHub id when both ids are known, else by login, ignoring case. */
export const samePerson = (a: Account, b: Account): boolean =>
  a.id != null && b.id != null ? a.id === b.id : a.login.toLowerCase() === b.login.toLowerCase();

export interface CommentFacts {
  readonly id: number;
  readonly body: string;
  readonly author: Account;
  readonly createdAt: string;
  readonly updatedAt: string | null;
}

export interface BountyFacts {
  readonly id: string;
  readonly poster: Account;
  /** When the bounty's issue was opened, where the caller holds it. A comment listed on the issue cannot predate it. */
  readonly openedAt?: string | null | undefined;
}

/** What an accept comment names. */
export interface Form { readonly number: number; readonly commit: string }

/** One decision: the comment's id and time, and what it says. */
export type Decision = Form & { readonly id: number; readonly at: string };

/** The comment text: one line, nothing before or after. */
export const acceptText = (id: string, n: number, commit: string): string => `omakase accept ${id} #${n} ${commit}`;

/** What a comment's text says about this bounty, whoever wrote it; null when it is no accept. Case is ignored. */
export function formOf(body: string, bountyId: string): Form | null {
  const match = /^omakase accept (\S+) #(\d+) ([a-f\d]{40})$/i.exec(body.trim());
  if (match === null || match[1]!.toLowerCase() !== bountyId.toLowerCase()) return null;
  return { number: Number(match[2]), commit: match[3]!.toLowerCase() };
}

/** GitHub changes updated_at on an edit, and keeps the author when someone else makes it. */
export const isUnedited = (comment: Pick<CommentFacts, 'createdAt' | 'updatedAt'>): boolean => comment.updatedAt === comment.createdAt;

/** The decision a comment is: the poster's, unedited, made once the issue was open, and in that form. */
export function decisionOf(comment: CommentFacts, bounty: BountyFacts): Decision | null {
  const form = formOf(comment.body, bounty.id);
  if (form === null || !samePerson(comment.author, bounty.poster) || !isUnedited(comment)) return null;
  const at = Date.parse(comment.createdAt);
  if (!Number.isFinite(at) || (bounty.openedAt != null && at < Date.parse(bounty.openedAt))) return null;
  return { ...form, id: comment.id, at: comment.createdAt };
}

export interface PullFacts {
  readonly number: number;
  readonly author: Account;
  /** Whether it is a pull request into this bounty's own branch, in this bounty's repository. */
  readonly intoBranch: boolean;
  readonly mergedAt: string | null;
  /** `mergedByGitHub` of what GitHub says of it. */
  readonly byGitHub: boolean;
}

/** GitHub marks it merged, and its merge commit is readable and is not its own head. A push by hand gives the head itself. */
export const mergedByGitHub = (mergedAt: string | null, mergeCommit: string | null, head: string | null): boolean =>
  mergedAt !== null && mergeCommit !== null && head !== null && mergeCommit.toLowerCase() !== head.toLowerCase();

export const isSolution = (pull: Pick<PullFacts, 'author' | 'intoBranch'>, poster: Account): boolean =>
  pull.intoBranch && !samePerson(pull.author, poster);

export const countsAsMerged = (pull: Pick<PullFacts, 'author' | 'intoBranch' | 'byGitHub'>, poster: Account): boolean =>
  pull.byGitHub && isSolution(pull, poster);

export type Answer =
  | { readonly kind: 'accepted'; readonly number: number; readonly commit: string; readonly at: string }
  | { readonly kind: 'merged'; readonly number: number }
  | { readonly kind: 'choose'; readonly numbers: readonly number[] }
  | { readonly kind: 'none' };

/** What merging alone settles: one solution that counts as merged is the chosen one; with more, the poster chooses. */
function choiceOf(pulls: readonly PullFacts[], poster: Account): Exclude<Answer, { kind: 'accepted' }> {
  const numbers = pulls.filter(pull => countsAsMerged(pull, poster)).map(pull => pull.number).sort((a, b) => a - b);
  if (numbers.length === 0) return { kind: 'none' };
  return numbers.length === 1 ? { kind: 'merged', number: numbers[0]! } : { kind: 'choose', numbers };
}

/** An accept names a solution, and at its time no other solution counted as merged unless the named one did too. */
function stands(accept: Decision, pulls: readonly PullFacts[], poster: Account): boolean {
  const named = pulls.find(pull => pull.number === accept.number);
  if (named === undefined || !isSolution(named, poster)) return false;
  const countedThen = (pull: PullFacts): boolean =>
    countsAsMerged(pull, poster) && pull.mergedAt !== null && Date.parse(pull.mergedAt) <= Date.parse(accept.at);
  return countedThen(named) || !pulls.some(pull => pull.number !== accept.number && countedThen(pull));
}

const inOrder = (decisions: readonly Decision[]): Decision[] => [...decisions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id);

/** The website's own record of an acceptance. It is final: no comment or pull request read later changes it. */
export type Recorded = Omit<Extract<Answer, { kind: 'accepted' }>, 'kind'>;

/**
 * The website's record where there is one. Else the accepts are read in order of creation, then id: the first that is not
 * ignored stands. With none standing, merging alone settles it. The commit an accept names is information and decides nothing.
 */
export function answerOf(decisions: readonly Decision[], pulls: readonly PullFacts[], poster: Account, recorded?: Recorded | null): Answer {
  if (recorded != null) return { kind: 'accepted', number: recorded.number, commit: recorded.commit, at: recorded.at };
  const standing = inOrder(decisions).find(decision => stands(decision, pulls, poster));
  return standing === undefined ? choiceOf(pulls, poster) : { kind: 'accepted', number: standing.number, commit: standing.commit, at: standing.at };
}

/**
 * After a full refund: the accept that takes the recorded one's place, or null. It is the first made after `since` that
 * names another solution and would stand. A recorded solution that counts as merged stays.
 */
export function replacementOf(decisions: readonly Decision[], pulls: readonly PullFacts[], poster: Account, recorded: number, since: string): Decision | null {
  if (pulls.some(pull => pull.number === recorded && countsAsMerged(pull, poster))) return null;
  return inOrder(decisions).find(decision => decision.number !== recorded && Date.parse(decision.at) > Date.parse(since) && stands(decision, pulls, poster)) ?? null;
}
