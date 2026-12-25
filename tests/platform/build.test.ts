// reads: tests/platform/build.ts (the decision whether the platform build is reused)
import { describe, expect, it } from 'vitest';
import { needsBuild } from './build.js';

const HEAD = 'a'.repeat(40);
const ready = { builtSha: HEAD, head: HEAD, outputReady: true, changes: [] as string[] };

describe('K83: the platform build is reused only when it is of this commit and the source is unchanged', () => {
  it('a build of this commit with no source change is reused', () => {
    expect(needsBuild(ready)).toBe(false);
  });

  it('the same commit with a changed source file builds again', () => {
    expect(needsBuild({ ...ready, changes: [' M packages/box-platform/app/agents/page.jsx'] })).toBe(true);
  });

  it('a build of another commit builds again, and so does a missing build', () => {
    expect(needsBuild({ ...ready, builtSha: 'b'.repeat(40) })).toBe(true);
    expect(needsBuild({ ...ready, builtSha: null })).toBe(true);
    expect(needsBuild({ ...ready, outputReady: false })).toBe(true);
  });
});
