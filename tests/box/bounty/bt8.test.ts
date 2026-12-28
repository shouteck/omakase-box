import { postToGitHub } from './github-solver.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { loadSettings, postBounty, settingsFile } from '../../../packages/box-bounty/index.js';
import { git, makeRepo as makeBareRepo } from './support.js';
import { refused, unpostedFixture } from './github-fixture.js';

// BT8: the owner says yes once. The decision lives in the owner's own
// settings folder outside every repository — the suite's support.ts points
// BOX_BOUNTY_SETTINGS_DIR at a temp folder and starts each test with
// nothing written (never read as allowed). Fixture worlds carry their own
// settings folder with an all-projects "allowed".

function makeRepo(files: Record<string, string>): string {
  const repo = makeBareRepo(files);
  git(repo, ['remote', 'add', 'origin', 'https://github.com/tests/' + repo.split(/[\\/]/).slice(-2, -1)[0] + '.git']);
  return repo;
}

const rawSettings = (text: string): void => {
  writeFileSync(settingsFile(), text);
};


describe('the settings file is a boundary — malformed and unknown names refuse, never ignore', () => {
  it('malformed JSON and a wrong shape are named refusals before anything mutates', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n', 'TASK.md': 'the task\n' });
    rawSettings('this is not json{');
    refused(() => postToGitHub(repo), 'settings-malformed');
  });

  it('a name the tool does not know is refused, not ignored', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    rawSettings(JSON.stringify({ kind: 'box-owner-settings', approveEverything: true, projects: {} }));
    refused(() => loadSettings(), 'settings-unknown-name');
  });

  // @guards O3
  it.each(['neverShip', 'private', 'secret', 'scan', 'hard-stop', 'credential'])(
    'a setting reaching for a hard stop (%s) cannot be written or read', name => {
      const repo = makeRepo({ 'src/app.py': 'x\n' });
      // …and it grants nothing even shaped like a decision value.
      rawSettings(JSON.stringify({ kind: 'box-owner-settings', projects: {}, [name]: { bounty: 'allowed', at: 'x', changes: [] } }));
      refused(() => loadSettings(), 'settings-hard-stop');
    });
});

describe('the hard stops cannot be set or switched off', () => {
  // @guards P1
  it('posting a private repository is refused with the tool allowed', () => unpostedFixture(({ repo, update }) => {
    update({ private: true });
    refused(() => postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }), 'github-private-repository');
  }));
});
