// BT117: the board's answer for one bounty, made by the website's own function (packages/box-platform/src/feed.ts,
// bountyDetail) from rows the test makes up, in the website's own schema on a local database. The test gives the rows;
// the shape of the answer, its states and its wording are the website's. Nothing here calls the network.
import { fileURLToPath } from 'node:url';
import { bountyDetail } from '../../../packages/box-platform/src/feed.js';
import { localDb } from '../../../packages/box-platform/src/local-db.js';

const SCHEMA = fileURLToPath(new URL('../../../packages/box-platform/schema.sql', import.meta.url));
/** The time the answer is made at, and the origin its links name: a local address, never the live board. */
export const WEBSITE_NOW = Date.parse('2026-11-10T12:00:00.000Z');
export const WEBSITE_ORIGIN = 'http://127.0.0.1:4320';

type Value = string | number | null;
export type Run = (sql: string, ...values: Value[]) => Promise<void>;

/** The answer the website gives for `id` after `seed` has put its rows in. A bounty the website does not list is a test error. */
export async function websiteAnswer(id: string, seed: (run: Run) => Promise<void>): Promise<Record<string, unknown>> {
  const db = localDb(SCHEMA);
  try {
    await seed(async (sql, ...values) => { await db.prepare(sql).bind(...values).run(); });
    const detail = await bountyDetail({ DB: db } as never, id, WEBSITE_NOW, WEBSITE_ORIGIN);
    if (detail === null) throw new Error(`the website does not answer for ${id}`);
    return JSON.parse(JSON.stringify(detail)) as Record<string, unknown>;
  } finally {
    db.close();
  }
}

/** The bounty row: posted on owner/project's issue 1, a reward of $45, and the bounty's commit as the work commit. */
export async function postedRow(run: Run, id: string, workCommit: string, title = 'Fix the parser'): Promise<void> {
  // The repository the website has read (its default branch and when): the bounty's join needs it.
  await run(`INSERT OR IGNORE INTO repositories (name, language, default_branch, read_at) VALUES ('owner/project', 'TypeScript', 'main', ?)`, WEBSITE_NOW);
  await run(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, issue_state, amount, created_at, work_commit, seen_at, source)
    VALUES (?, 'owner/project', 1, ?, 'Make the parser accept x.', 'owner', 'open', 45, '2026-11-01T00:00:00.000Z', ?, ?, 'posted')`, id, title, workCommit, WEBSITE_NOW);
}

/** A pull request the website has read on the bounty. */
export async function pullRow(run: Run, id: string, number: number, author: string, state: 'open' | 'closed' | 'merged', mergedAt: string | null = null): Promise<void> {
  await run(`INSERT INTO pull_requests (bounty_id, number, author, state, opened_at, merged_at, head_sha, on_default, draft)
    VALUES (?, ?, ?, ?, '2026-11-02T00:00:00.000Z', ?, ?, 0, 0)`, id, number, author, state, mergedAt, 'a'.repeat(40));
}
