// FT1: `look <id>` prints a bounty's whole task. The stand-in board answers with each task form in turn, and the look
// text and the look --json document are read back: the JSON task is the whole stored task, and the text ends with its last words.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BOUNTY_ANSWER_BYTES_MAX } from '../../../packages/box-bounty/board.js';
import { CLI_DIST, runRoot, testHome } from './support.js';
import { setBoardAddress } from './test-env.js';

const ENDING = ' FT1-LAST-WORDS.';
const TASK_MAX = 65536;
const box = (cwd: string, args: string[]) =>
  spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 60000, maxBuffer: 64 * 1024 * 1024 });

/** Three and four byte characters in turn, to exactly `units` UTF-16 units. */
function mixed(units: number): string {
  let text = '';
  for (let i = 0; text.length < units; i++) text += i % 2 === 0 || text.length + 2 > units ? '\u20ac' : '\u{1F600}';
  return text;
}

const FORMS: [string, string][] = [
  ['plain letters', 'a'.repeat(TASK_MAX - ENDING.length) + ENDING],
  ['three and four byte characters', mixed(TASK_MAX - ENDING.length) + ENDING],
  ['control characters, the longest escape', '\u0001'.repeat(TASK_MAX - ENDING.length) + ENDING],
  ['4,001 characters', 'e'.repeat(4000) + '!']
];

describe('look <id>: a bounty\'s whole task', () => {
  let folder = '';
  let work = '';
  let server: ReturnType<typeof spawn>;
  let board = '';
  beforeAll(async () => {
    folder = runRoot('ft1-look-board');
    work = runRoot('ft1-look-cwd');
    mkdirSync(folder, { recursive: true });
    mkdirSync(work, { recursive: true });
    server = spawn(process.execPath, [fileURLToPath(new URL('./board-standin.cjs', import.meta.url)), folder], { stdio: ['ignore', 'pipe', 'inherit'] });
    board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  });
  afterAll(() => { server.kill(); });

  FORMS.forEach(([name, task], n) => {
    const id = `bt-${(0xf300 + n).toString(16).padStart(12, '0')}`;
    it(`prints and documents the whole task: ${name}`, () => {
      // support.ts clears the board address before each test, so it is set here.
      setBoardAddress(board);
      const body = { bounty: {
        id, poster_says: { title: 'Whole task', task }, reward: { amount: 45 }, automatic_payment: false, poster: 'mara',
        repository: { name: 'example-org/whole', language: 'TypeScript' }, state: 'open', solutions: { open: 0, total: 0 }, age_days: 1,
        links: { page: `${board}/b/${id}/`, issue: 'https://github.com/example-org/whole/issues/7' }
      } };
      // The stand-in answer is what the website would send: it has to fit the limit the tool reads it under.
      expect(new TextEncoder().encode(JSON.stringify(body)).length).toBeLessThanOrEqual(BOUNTY_ANSWER_BYTES_MAX);
      writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body } }));

      const document = box(work, ['look', id, '--json']);
      expect(document.status, document.stdout + document.stderr).toBe(0);
      const look = JSON.parse(document.stdout) as Record<string, unknown>;
      expect(look['schema']).toBe('box-bounty/look@5');
      expect(look['task']).toBe(task);
      expect(look).not.toHaveProperty('taskTruncated');

      const shown = box(work, ['look', id]);
      expect(shown.status, shown.stderr).toBe(0);
      expect(shown.stdout).not.toContain('The rest is on the issue');
      const lines = shown.stdout.trimEnd().split('\n');
      const taskLines = lines.filter(line => line.startsWith('poster task | '));
      expect(taskLines.length).toBeGreaterThan(0);
      // The last poster line carries the task's last words, quoted as the tool quotes every stranger's line.
      expect(taskLines.at(-1)!.endsWith(name === '4,001 characters' ? '!"' : 'FT1-LAST-WORDS."')).toBe(true);
      expect(lines.at(-1)).toBe('[poster text ends]');
    });
  });
});
