// PF32: `take` answers a bounty on its bounty branch only. Against the stand-in GitHub (a bare remote) and PF5's
// stand-in board.
import { setBoardAddress } from './owner-settings.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { takeBounty } from '../../../packages/box-bounty/index.js';
import { postedFixture } from './github-fixture.js';
import { runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('pf32');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
const routes = (next: Record<string, { status: number; body: unknown }>) => writeFileSync(join(folder, 'routes.json'), JSON.stringify(next));

beforeAll(async () => {
  folder = runRoot('pf32-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });
beforeEach(() => { writeFileSync(join(folder, 'requests.jsonl'), ''); routes({}); });

describe('take on a bounty', { timeout: 120000 }, () => {
  it('a posted bounty still needs its bounty branch: an answer naming another branch is refused', () => postedFixture(({ id }) => {
    setBoardAddress(board);
    routes({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, state: 'open', reward: { amount: 45 }, pays_on_merge: false, owner: { login: 'owner' }, repository: { name: 'owner/project' }, answer: { branch: 'main', base_commit: 'c'.repeat(40) } } } } });
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'board-unread' }));
  }));
});
