import { setBoardAddress } from './owner-settings.js';
// PF29, BT112: `discover` says when the board's feed could not be read, and why (the listing itself: pf24).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { discover, renderDiscover } from '../../../packages/box-bounty/index.js';
import { runRoot } from './support.js';

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
const routes = (next: Record<string, { status: number; body: unknown }>) => writeFileSync(join(folder, 'routes.json'), JSON.stringify(next));
const requested = (): string[] => {
  const file = join(folder, 'requests.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => (JSON.parse(line) as { path: string }).path) : [];
};

beforeAll(async () => {
  folder = runRoot('pf29-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });
beforeEach(() => { writeFileSync(join(folder, 'requests.jsonl'), ''); routes({}); });

const listing = (bounties: unknown[]) => ({ status: 200, body: { board: 'Open bounty board', next_cursor: null, count: bounties.length, bounties } });

describe('the board feed, as discover reads it', () => {
  it('a board that does not answer is said to, never shown as zeros; an empty board says no open bounties', () => {
    setBoardAddress(board);
    routes({ '/bounties.json?limit=10': listing([]) });
    expect(renderDiscover(discover())).toEqual(['No open bounties.']);
  });

  it.each([
    { status: 404, problem: ': the board answered 404' },
    { status: 200, problem: ' did not return a page of bounties' }
  ])('discover names the feed and why it was unread after HTTP $status', ({ status, problem }) => {
    setBoardAddress(board);
    routes({ '/bounties.json?limit=10': { status, body: {} } });
    expect(() => discover()).toThrow(expect.objectContaining({
      reason: 'board-unread', message: expect.stringContaining(`bounty feed ${board}/bounties.json${problem}`)
    }));
  });
});
