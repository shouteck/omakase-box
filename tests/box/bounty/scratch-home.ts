// BT117: a take's checkout is <home folder>/omakase-box/<id>. A test that takes a bounty points the home folder (what
// os.homedir() reads: HOME, or USERPROFILE on Windows) at a scratch folder first, so no test writes into the real one.
// Children a test starts inherit the same variables. The returned function puts the variables back.
import { mkdirSync } from 'node:fs';
import { afterEach, beforeEach } from 'vitest';
import { runRoot } from './support.js';

export function scratchHome(label: string): () => void {
  const home = runRoot(`${label}-home`);
  mkdirSync(home, { recursive: true });
  const saved: Record<string, string | undefined> = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] };
  process.env['HOME'] = home;
  process.env['USERPROFILE'] = home;
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  };
}

/** Every test in the file gets its own scratch home: a take's folder is kept by the test that made it, so none is shared. */
export function scratchHomePerTest(label: string): void {
  let restore: () => void = () => {};
  beforeEach(() => { restore = scratchHome(label); });
  afterEach(() => { restore(); });
}
