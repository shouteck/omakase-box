import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { lookBounty, postBounty } from '../../../packages/box-bounty/index.js';
import { mergeAndAccept } from './finish.js';
import { fixture, postedFixture, refused, unpostedFixture, prHead, commitFor } from './github-fixture.js';
import { fingerprint, git, recordIds, runRoot, write } from './support.js';

// @guards P1
it('private GitHub publication refuses by name and writes nothing', () => unpostedFixture(({ repo, update, state }) => {
  update({ visibility: 'private', private: true });
  refused(() => postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }), 'github-private-repository');
  expect(recordIds(repo)).toEqual([]);
  expect(state().issues).toEqual([]);
}));

it('foreign attributes and executable source run no sentinel during collection or merge', () => fixture(({ repo, id, pr }) => {
  const marker = join(runRoot('BT15-sentinel'), 'ran.txt');
  const program = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`;
  pr('solver', { '.gitattributes': '*.txt diff=pwn\n', 'tools/pwn.cjs': program, 'package.json': JSON.stringify({ scripts: { test: 'node tools/pwn.cjs' } }) });
  const looked = lookBounty(repo, id, 1);
  expect(looked.diff).toContain('fixed');
  expect(looked.solution.report.join('\n')).toContain('nothing in the solution was run');
  mergeAndAccept(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
  expect(existsSync(marker)).toBe(false);
  expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('fixed\n');
}));
