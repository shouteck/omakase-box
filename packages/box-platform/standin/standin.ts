// A GitHub stand-in: the endpoints the board reads, on localhost, with every
// fact seeded so a test can check the board against it. No real GitHub, no token.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { renderFormat } from '../../box-bounty/format.js';
import type { ReplayReads } from './replay.js';

export type StandinPull = {
  number: number; author: string; state: 'open' | 'closed'; merged_at?: string; created_at: string;
  /** GitHub's draft flag and last activity (PF22). Absent: not a draft, last active when opened. */
  draft?: boolean; updated_at?: string;
  /** The author's account is deleted: REST answers the user `ghost`, GraphQL no author. */
  deleted?: boolean;
  /** GitHub's word for how the author relates to the repository. Absent: NONE. */
  association?: string;
  merged?: boolean;
  merge_commit_sha?: string;
  /** A merged one whose merge commit is its head. */
  pushed?: boolean;
  base?: { ref: string; repo: { full_name: string } };
  pullStatus?: number;
  pullHead?: string;
  /** What the pull request says. Absent: the link to the bounty, as `submit` writes it. */
  body?: string;
  /** PF29: the head's sha, when a test moves it (a push). Absent: derived from the number. */
  head?: string;
  /** PF71: the commits on the pull request, oldest first. Absent: the head alone. */
  commits?: string[];
  /** PF71: the status the commits list answers with. Absent: 200. */
  commitsStatus?: number;
  /** PF29: what GitHub's checks say on the current head. Absent: none. Null: both reads answer 404. */
  checks?: { runs?: { status: string; conclusion: string | null }[]; statuses?: string[] } | null;
};
export type StandinIssue = {
  id: string; repository: string; number: number; title: string; task: string; poster: string;
  amount: number; createdAt: string; state?: 'open' | 'closed'; closedAt?: string;
  /** The label was taken off. */
  unlabelled?: boolean;
  /** The bounty branch was deleted on GitHub. */
  branchGone?: boolean;
  /** Replaces the whole body: for malformed and missing blocks. */
  rawBody?: string;
  /** GitHub's last change to the issue: comments, state and edits move it, a merge does not. Absent: the latest of
   *  its creation, its close and its comments. */
  updatedAt?: string;
  /** CLI fixtures are repository owners by default; null omits GitHub's association. */
  association?: string | null;
  pulls?: StandinPull[];
  /** PF44: comments on the issue, as GitHub answers them; `association` is GitHub's author_association. */
  comments?: { id?: number; login: string; body: string; association: string; created_at: string; updated_at?: string }[];
};
export type StandinRepository = { language: string | null; visibility: 'public' | 'private'; default_branch?: string;
  /** PF72: GitHub's byte counts by language; the one language when not given. */
  languages?: Record<string, number>;
  /** PF32: the repository's owner (a user by default, named by the repository) and who can write to it, by account id. */
  owner?: { login: string; type: 'User' | 'Organization' }; writers?: number[] };

export const commitFor = (id: string): string => id.slice(3).padEnd(40, '0');
const headOf = (pull: StandinPull): string => pull.head ?? pull.number.toString(16).padStart(40, 'a');
// GitHub names a merge commit on every merged pull request.
const mergeCommitOf = (pull: StandinPull): string | null => pull.pushed === true ? pull.merged_at === undefined ? null : headOf(pull) : pull.merge_commit_sha ?? (pull.merged_at === undefined ? null : '9'.repeat(40));

/** What GitHub's REST API answers as the author once an account is deleted. */
const GHOST = { login: 'ghost', id: 10137 };

export function bodyOf(issue: StandinIssue): string {
  const value = { schemaVersion: 4 as const, kind: 'box-bounty' as const, id: issue.id, repository: issue.repository, branch: `box-bounty/${issue.id}`, workCommit: commitFor(issue.id), createdAt: issue.createdAt, reward: { amount: issue.amount, currency: 'USD' as const } };
  return [`# Bounty: ${issue.title}`, '', '## What is wanted', '', issue.task, '', '## What was already tried', '', 'No public note was supplied.', '', `<!-- box-bounty:${issue.id} -->`, '', renderFormat(value)].join('\n');
}

/** GitHub's paging: `per_page` (30 unless asked, at most 100) and `page`. */
const pageOf = <T>(query: URLSearchParams, items: readonly T[]): readonly T[] => {
  const size = Math.min(Number(query.get('per_page') ?? 30), 100);
  const page = Number(query.get('page') ?? 1);
  return items.slice((page - 1) * size, page * size);
};

export class Standin {
  repositories = new Map<string, StandinRepository>();
  issues: StandinIssue[] = [];
  /** Sample answers of a solver's "I got paid": the local board writes them as paid_clicks rows. */
  gotPaid: Array<{ bounty: string; solver: string; amount: number; at: string }> = [];
  requests: string[] = [];
  /** Requests left before GitHub answers 403 with x-ratelimit-remaining: 0. */
  rateLimitAfter: number | null = null;
  resetAt = 0;
  /** The GraphQL questions asked, as sent. */
  questions: string[] = [];
  /** Renamed or moved projects, old name to new: GitHub answers for the old name with the new one's facts. */
  renamed = new Map<string, string>();
  /** When set, what a question is answered with instead: it gets the answer the stand-in would give. */
  question: ((answer: { data: Record<string, any>; errors: { type: string; path: string[] }[] }) => { status?: number; headers?: Record<string, string>; json?: unknown }) | null = null;
  /** PF74: this page of a list of pull requests is answered 404. */
  failPage: number | null = null;
  /** Who the next person signing in at the stand-in is; a test changes it. */
  signInAs: { id: number; login: string } = { id: 7001, login: 'example-quill' };
  accountIds = new Map<string, number>([['example-quill', 7001]]);
  readonly oauthClientId = 'standin-client';
  readonly oauthClientSecret = 'standin-client-word';
  /** Every token handed out, so a test can look for them where they must not be. */
  tokensIssued: string[] = [];
  /** Every authorize address asked for, so a test can read what it requested. */
  authorizeAsked: string[] = [];
  private codes = new Map<string, { id: number; login: string }>();
  /** PF61: the S256 challenge GitHub was given with each code; the exchange must carry the verifier it was made from. */
  private challenges = new Map<string, string>();
  private tokens = new Map<string, { id: number; login: string }>();
  private nextOauth = 1;
  private nextComment = 1;
  private server: Server | null = null;

  constructor(private readonly replay?: ReplayReads) {}

  /** GitHub's sign-in: answers straight away as `signInAs`, as if the person said yes. */
  private oauth(request: IncomingMessage, url: URL, body: string): { status: number; json?: unknown; location?: string } | null {
    if (url.pathname === '/login/oauth/authorize') {
      this.authorizeAsked.push(url.href);
      if (url.searchParams.get('client_id') !== this.oauthClientId) return { status: 404 };
      const code = `code-${this.nextOauth++}`;
      this.codes.set(code, this.signInAs);
      const challenge = url.searchParams.get('code_challenge');
      if (challenge !== null) {
        if (url.searchParams.get('code_challenge_method') !== 'S256') return { status: 400 };
        this.challenges.set(code, challenge);
      }
      const back = new URL(url.searchParams.get('redirect_uri') ?? '');
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      return { status: 302, location: back.href };
    }
    if (url.pathname === '/login/oauth/access_token' && request.method === 'POST') {
      const sent = JSON.parse(body) as { client_id?: string; client_secret?: string; code?: string; code_verifier?: string };
      const who = this.codes.get(sent.code ?? '');
      if (sent.client_secret !== this.oauthClientSecret || who === undefined) return { status: 200, json: { error: 'bad_verification_code' } };
      const challenge = this.challenges.get(sent.code!);
      if (challenge !== undefined && createHash('sha256').update(sent.code_verifier ?? '').digest('base64url') !== challenge) return { status: 200, json: { error: 'bad_verification_code' } };
      this.challenges.delete(sent.code!);
      this.codes.delete(sent.code!);
      const token = `standin-access-${this.nextOauth++}-${who.id}`;
      this.tokens.set(token, who);
      this.tokensIssued.push(token);
      return { status: 200, json: { access_token: token, token_type: 'bearer', scope: '' } };
    }
    if (url.pathname === '/user') {
      const who = this.tokens.get((request.headers.authorization ?? '').replace(/^Bearer /, ''));
      return who === undefined ? { status: 401 } : { status: 200, json: who };
    }
    return null;
  }

  private answer(path: string, query: URLSearchParams, token = ''): { status: number; json?: unknown } {
    for (const [from, to] of this.renamed) {
      if (path === `/repos/${from}` || path.startsWith(`/repos/${from}/`)) return this.answer(path.replace(from, to), query, token);
    }
    const replay = this.replay?.answer(path, query);
    if (replay !== undefined) return replay;
    let match = /^\/repos\/([^/]+\/[^/]+)$/.exec(path);
    if (match) {
      const repository = this.repositories.get(match[1]!);
      if (!repository) return { status: 404 };
      const ownerLogin = repository.owner?.login ?? match[1]!.split('/')[0]!;
      const viewer = this.tokens.get(token);
      const permissions = viewer === undefined ? {} : { permissions: { admin: false, maintain: false, push: (repository.writers ?? []).includes(viewer.id) || viewer.login === ownerLogin, triage: false, pull: true } };
      return { status: 200, json: { full_name: match[1], private: repository.visibility === 'private', visibility: repository.visibility, language: repository.language, default_branch: repository.default_branch ?? 'main', owner: { login: ownerLogin, id: this.idOf(ownerLogin), type: repository.owner?.type ?? 'User' }, ...permissions } };
    }
    match = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(path);
    if (match) {
      const issue = this.issues.find(entry => entry.repository === match![1] && entry.number === Number(match![2]));
      return issue ? { status: 200, json: this.issueJson(issue) } : { status: 404 };
    }
    match = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/.exec(path);
    if (match) {
      const issue = this.issues.find(entry => entry.repository === match![1] && entry.number === Number(match![2]));
      if (!issue) return { status: 404 };
      return { status: 200, json: pageOf(query, (issue.comments ?? []).map(comment => this.commentJson(issue, comment))) };
    }
    match = /^\/repos\/([^/]+\/[^/]+)\/issues\/comments\/(\d+)$/.exec(path);
    if (match) {
      for (const issue of this.issues.filter(entry => entry.repository === match![1])) {
        const found = (issue.comments ?? []).find(comment => this.commentId(comment) === Number(match![2]));
        if (found) return { status: 200, json: this.commentJson(issue, found) };
      }
      return { status: 404 };
    }
    match = /^\/repos\/([^/]+\/[^/]+)\/git\/ref\/heads\/box-bounty\/(bt-[a-f\d]{12})$/.exec(path);
    if (match) {
      const issue = this.issues.find(entry => entry.repository === match![1] && entry.id === match![2]);
      return issue?.branchGone === true ? { status: 404 } : { status: 200, json: { ref: `refs/heads/box-bounty/${match[2]!}`, object: { type: 'commit', sha: commitFor(match[2]!) } } };
    }
    match = /^\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(path);
    if (match) {
      const issue = this.issues.find(entry => entry.repository === match![1] && `box-bounty/${entry.id}` === query.get('base'));
      if (Number(query.get('page') ?? 1) === this.failPage) return { status: 404 };
      return { status: 200, json: pageOf(query, (issue?.pulls ?? []).filter(pull => pull.base === undefined || pull.base.ref === query.get('base'))).map(pull => ({ number: pull.number, state: pull.state, merged_at: pull.merged_at ?? null, created_at: pull.created_at, draft: pull.draft ?? false, updated_at: pull.updated_at ?? pull.created_at, user: pull.deleted === true ? GHOST : { login: pull.author, id: this.idOf(pull.author) }, author_association: pull.association ?? 'NONE', head: { sha: headOf(pull) }, merge_commit_sha: mergeCommitOf(pull), title: 'A SOLVER WROTE THIS TITLE', base: pull.base ?? { ref: `box-bounty/${issue!.id}`, repo: { full_name: issue!.repository } } })) };
    }
    match = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/commits$/.exec(path);
    if (match) {
      const pull = this.issues.find(entry => entry.repository === match![1] && entry.pulls?.some(pull => pull.number === Number(match![2])))?.pulls?.find(pull => pull.number === Number(match![2]));
      if (!pull) return { status: 404 };
      if (pull.commitsStatus !== undefined) return { status: pull.commitsStatus, json: null };
      const size = Number(query.get('per_page') ?? 30);
      const page = Number(query.get('page') ?? 1);
      return { status: 200, json: (pull.commits ?? [headOf(pull)]).slice((page - 1) * size, page * size).map(sha => ({ sha })) };
    }
    match = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(path);
    if (match) {
      const issue = this.issues.find(entry => entry.repository === match![1] && entry.pulls?.some(pull => pull.number === Number(match![2])));
      const pull = issue?.pulls?.find(pull => pull.number === Number(match![2]));
      if (!pull || !issue) return { status: 404 };
      return { status: pull.pullStatus ?? 200, json: { number: pull.number, state: pull.state, merged_at: pull.merged_at ?? null, created_at: pull.created_at, draft: pull.draft ?? false, updated_at: pull.updated_at ?? pull.created_at, user: { login: pull.author, id: this.idOf(pull.author) }, author_association: pull.association ?? 'NONE', merged: pull.merged ?? typeof pull.merged_at === 'string', merge_commit_sha: mergeCommitOf(pull), head: { sha: pull.pullHead ?? headOf(pull) }, base: pull.base ?? { ref: `box-bounty/${issue.id}`, repo: { full_name: issue.repository } } } };
    }
    // PF29: check runs and the combined status on one commit: answered for an attempt's current head only.
    match = /^\/repos\/([^/]+\/[^/]+)\/commits\/([a-f\d]{40})\/(check-runs|status)$/.exec(path);
    if (match) {
      const pull = this.issues.filter(entry => entry.repository === match![1]).flatMap(entry => entry.pulls ?? []).find(entry => headOf(entry) === match![2]);
      if (pull === undefined || pull.checks === null) return { status: 404 };
      const runs = pull.checks?.runs ?? [];
      const statuses = pull.checks?.statuses ?? [];
      if (match[3] === 'check-runs') return { status: 200, json: { total_count: runs.length, check_runs: runs.map((run, index) => ({ id: index + 1, name: 'A SOLVER NAMED THIS CHECK', status: run.status, conclusion: run.conclusion })) } };
      const state = statuses.includes('failure') || statuses.includes('error') ? 'failure' : statuses.length === 0 || statuses.includes('pending') ? 'pending' : 'success';
      return { status: 200, json: { state, total_count: statuses.length, statuses: statuses.map(entry => ({ state: entry, context: 'A SOLVER NAMED THIS STATUS' })) } };
    }
    return { status: 404 };
  }

  /** The website's one GraphQL question (circle.ts), answered from what the REST endpoints answer. */
  private graphql(query: string, token: string): { data: Record<string, any>; errors: { type: string; path: string[] }[] } {
    const data: Record<string, any> = {};
    const errors: { type: string; path: string[] }[] = [];
    const missing = (...path: string[]) => { errors.push({ type: 'NOT_FOUND', path }); return null; };
    const asked = /([br]\d+):repository\(owner:("(?:[^"\\]|\\.)*"),name:("(?:[^"\\]|\\.)*")\)\{nameWithOwner (?:issue\(number:(\d+)\).*?baseRefName:("(?:[^"\\]|\\.)*"))?/g;
    for (const [, alias, owner, repository, number, base] of query.matchAll(asked)) {
      const name = `${JSON.parse(owner!) as string}/${JSON.parse(repository!) as string}`;
      const found = this.answer(`/repos/${name}`, new URLSearchParams(), token);
      if (found.status !== 200) { data[alias!] = missing(alias!); continue; }
      const project = found.json as { full_name: string; private: boolean; visibility: string; language: string | null; default_branch: string };
      const current = this.renamed.get(name) ?? project.full_name;
      if (number === undefined) {
        const held = this.repositories.get(current)?.languages ?? (project.language ? { [project.language]: 1 } : {});
        const ranked = Object.entries(held).filter(([, bytes]) => bytes > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3);
        data[alias!] = { nameWithOwner: current, isPrivate: project.private, visibility: project.visibility.toUpperCase(), primaryLanguage: project.language === null ? null : { name: project.language },
          languages: { nodes: ranked.map(([language]) => ({ name: language })) }, defaultBranchRef: { name: project.default_branch } };
        continue;
      }
      const issue = this.answer(`/repos/${name}/issues/${number}`, new URLSearchParams(), token);
      const facts = issue.json as { state: string; title: string; body: string | null; closed_at?: string | null; user: { login: string } } | undefined;
      const pulls: any[] = [];
      for (let page = 1; ; page++) {
        const answered = this.answer(`/repos/${name}/pulls`, new URLSearchParams({ state: 'all', base: JSON.parse(base!) as string, per_page: '100', page: String(page) }), token);
        const some = answered.status === 200 ? answered.json as any[] : [];
        pulls.push(...some);
        if (some.length < 100) break;
      }
      const newest = [...pulls].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.number - a.number).slice(0, 20);
      data[alias!] = {
        nameWithOwner: current,
        ref: this.answer(`/repos/${name}/git/ref/heads/${JSON.parse(base!) as string}`, new URLSearchParams(), token).status === 200 ? { name: JSON.parse(base!) as string } : null,
        issue: issue.status !== 200 || facts === undefined ? missing(alias!, 'issue') : {
          state: facts.state.toUpperCase(), closedAt: facts.closed_at ?? null, title: facts.title,
          // A change of the text moves GitHub's time of the last edit; the stand-in answers a mark of the text for it.
          lastEditedAt: createHash('sha256').update(facts.body ?? '').digest('hex').slice(0, 20), author: { login: facts.user.login }
        },
        pullRequests: { totalCount: pulls.length, nodes: newest.map(pull => ({
          number: pull.number, state: pull.merged_at ? 'MERGED' : String(pull.state).toUpperCase(), isDraft: pull.draft === true, createdAt: pull.created_at, mergedAt: pull.merged_at ?? null,
          headRefOid: pull.head.sha, author: pull.user.id === GHOST.id ? null : pull.user.login.endsWith('[bot]')
            ? { __typename: 'Bot', login: pull.user.login.slice(0, -'[bot]'.length), databaseId: pull.user.id }
            : { __typename: 'User', login: pull.user.login, databaseId: pull.user.id }
        })) }
      };
    }
    return { data, errors };
  }

  /** A comment keeps its id for as long as it is there, whatever is deleted before it. Given in the order first served. */
  private commentId(comment: NonNullable<StandinIssue['comments']>[number]): number {
    return comment.id ??= this.nextComment++;
  }

  private commentJson(issue: StandinIssue, comment: NonNullable<StandinIssue['comments']>[number]) {
    const id = this.commentId(comment);
    return { id, html_url: `https://github.com/${issue.repository}/issues/${issue.number}#issuecomment-${id}`, issue_url: `https://api.github.com/repos/${issue.repository}/issues/${issue.number}`,
      body: comment.body, user: { login: comment.login, id: this.idOf(comment.login), type: 'User' }, author_association: comment.association, created_at: comment.created_at, updated_at: comment.updated_at ?? comment.created_at };
  }

  private issueJson(issue: StandinIssue) {
    return {
      html_url: `https://github.com/${issue.repository}/issues/${issue.number}`,
      repository_url: `https://api.github.com/repos/${issue.repository}`,
      node_id: `I_${issue.repository}#${issue.number}`,
      author_association: issue.association === null ? undefined : issue.association ?? 'OWNER',
      number: issue.number, title: `[box bounty ${issue.id}] ${issue.title}`, body: issue.rawBody ?? bodyOf(issue),
      labels: issue.unlabelled === true ? [] : [{ name: 'box-bounty' }],
      updated_at: issue.updatedAt ?? [issue.createdAt, issue.closedAt, ...(issue.comments ?? []).map(comment => comment.updated_at ?? comment.created_at)]
        .reduce<string>((latest, at) => at !== undefined && Date.parse(at) > Date.parse(latest) ? at : latest, issue.createdAt),
      state: issue.state ?? 'open', closed_at: issue.closedAt ?? null, user: { login: issue.poster, id: this.idOf(issue.poster) }
    };
  }

  /** GitHub's id for an account. A test sets one to give a login to someone new. */
  idOf(login: string): number {
    return this.accountIds.get(login) ?? 9000 + [...login].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  }

  async start(): Promise<string> {
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- The local GitHub stand-in sends its response inside the listener; Node does not consume its return value.
    this.server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const sent = Buffer.concat(chunks).toString();
      const signIn = this.oauth(request, url, sent);
      if (signIn !== null) {
        response.writeHead(signIn.status, signIn.location ? { location: signIn.location } : { 'content-type': 'application/json' }).end(signIn.location ? undefined : JSON.stringify(signIn.json ?? { message: 'Not Found' }));
        return;
      }
      this.requests.push(url.pathname);
      if (this.rateLimitAfter !== null) {
        if (this.rateLimitAfter <= 0) {
          response.writeHead(403, { 'content-type': 'application/json', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(this.resetAt) }).end('{"message":"API rate limit exceeded"}');
          return;
        }
        this.rateLimitAfter -= 1;
      }
      const token = (request.headers.authorization ?? '').replace(/^Bearer /, '');
      if (url.pathname === '/graphql' && request.method === 'POST') {
        const { query } = JSON.parse(sent) as { query: string };
        this.questions.push(query);
        const answer = this.graphql(query, token);
        const said = this.question?.(answer) ?? { json: answer.errors.length === 0 ? { data: answer.data } : answer };
        response.writeHead(said.status ?? 200, { 'content-type': 'application/json', ...said.headers }).end(JSON.stringify(said.json ?? {}));
        return;
      }
      const { status, json } = this.answer(url.pathname, url.searchParams, token);
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json ?? { message: 'Not Found' }));
    });
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    if (address === null || typeof address === 'string') throw new Error('the stand-in has no port');
    return `http://127.0.0.1:${address.port}`;
  }

  stop(): Promise<void> {
    return new Promise(resolve => { this.server?.closeAllConnections(); this.server?.close(() => resolve()); });
  }
}

/** One bounty per state the page shows, one hostile text, one private repository. */
export const STATE_IDS = {
  open: 'bt-0d7e4a3c8b65', waiting: 'bt-2b8d7e01c6a5', merged: 'bt-3a91c0e2d4f1', moreThanOne: 'bt-77aa00bb11cc',
  closed: 'bt-55cc66dd77ee', noReward: 'bt-99ee88dd77cc', hostile: 'bt-abadabadabad', private: 'bt-feedfeedfeed', owed: 'bt-c0ffeec0ffee'
} as const;
export const HOSTILE = `<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>`;

export function seedStates(standin: Standin, now: number): void {
  const ago = (days: number) => new Date(now - days * 86400000).toISOString();
  const repository = 'example-tidepool/ledger-lite';
  standin.repositories.set(repository, { language: 'TypeScript', visibility: 'public' });
  standin.repositories.set('example-hidden/vault', { language: 'Go', visibility: 'private' });
  const base = { repository, poster: 'example-mara', task: 'Recurring transactions skip the 31st in short months. Make them land on the last day.', amount: 45, createdAt: ago(4) };
  const pull = (number: number, author: string, merged?: string): StandinPull => ({ number, author, state: merged ? 'closed' : 'open', created_at: ago(3), ...(merged ? { merged_at: merged } : {}) });
  // Each open bounty has its own task: the website saves one open bounty of a poster's task.
  standin.issues.push(
    { ...base, id: STATE_IDS.open, number: 48, title: 'Recurring transactions skip the 31st' },
    { ...base, id: STATE_IDS.waiting, number: 49, title: 'Import fails on a BOM', task: 'A file that starts with a byte order mark is not imported.', pulls: [pull(61, 'example-fern'), pull(62, 'example-quill')] },
    { ...base, id: STATE_IDS.merged, number: 50, title: 'Totals round the wrong way', state: 'closed', closedAt: ago(1), pulls: [pull(63, 'example-fern'), pull(64, 'example-quill', ago(1))] },
    { ...base, id: STATE_IDS.moreThanOne, number: 51, title: 'Dates drift across time zones', state: 'closed', closedAt: ago(1), pulls: [pull(65, 'example-fern', ago(2)), pull(66, 'example-rook', ago(1))] },
    { ...base, id: STATE_IDS.closed, number: 52, title: 'Export to a format nobody uses', state: 'closed', closedAt: ago(2), pulls: [{ ...pull(67, 'example-fern'), state: 'closed' }] },
    { ...base, id: STATE_IDS.noReward, number: 53, title: 'Tidy the settings page', task: 'Group the settings by what they change.', amount: 0 },
    { ...base, id: STATE_IDS.hostile, number: 54, title: `Hostile title ${HOSTILE}`, task: `Hostile task ${HOSTILE}` },
    { ...base, id: STATE_IDS.owed, number: 55, title: 'Duplicate rows after a retry', state: 'closed', closedAt: ago(1), pulls: [pull(68, 'example-quill', ago(1))] },
    { ...base, id: STATE_IDS.private, repository: 'example-hidden/vault', number: 3, title: 'PRIVATE SAMPLE', task: 'PRIVATE SAMPLE TASK' }
  );
  // The two that are owed or paid have the poster's accept; the one with two merged solutions has none.
  for (const [id, number] of [[STATE_IDS.merged, 64], [STATE_IDS.owed, 68]] as const) {
    const at = ago(1);
    standin.issues.find(issue => issue.id === id)!.comments = [{ id: 800000 + number, login: base.poster, association: 'OWNER', body: `omakase accept ${id} #${number} ${'a'.repeat(40)}`, created_at: at, updated_at: at }];
  }
  standin.gotPaid.push({ bounty: STATE_IDS.merged, solver: 'example-quill', amount: 45, at: ago(0) });
}

export function seedDemo(standin: Standin, now: number): void {
  seedStates(standin, now);
  seed120(standin, now);
}

const hex = (n: number): string => n.toString(16).padStart(12, '0');
export const idOf = (n: number): string => `bt-${hex(n)}`;
const LANGUAGES = ['TypeScript', 'Python', 'Go', 'Rust'];

/** 120 public bounties in 8 repositories, every field derived from its number. */
export function seed120(standin: Standin, now: number): void {
  for (let r = 0; r < 8; r++) standin.repositories.set(`example-org/repo-${r}`, { language: LANGUAGES[r % 4]!, visibility: 'public' });
  for (let n = 0; n < 120; n++) {
    standin.issues.push({
      id: idOf(n + 1), repository: `example-org/repo-${n % 8}`, number: n + 1000,
      title: `${n % 2 === 0 ? 'Fix' : 'Add'} thing ${n}`, task: `Task ${n}.`, poster: `poster-${n % 5}`,
      amount: n % 3 === 0 ? 0 : (n % 4 + 1) * 25,
      createdAt: new Date(now - n * 86400000).toISOString(),
      pulls: n % 10 === 0 ? [{ number: n + 5000, author: 'solver-a', state: 'open', created_at: new Date(now - 3600000).toISOString() }] : []
    });
  }
}
