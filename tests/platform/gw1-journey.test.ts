// GW1, end to end on stand-ins: the tool posts and adds the webhook, the website is told, and a solution shows after the
// hook's message and one run. The stand-in website has no https address, so the tool's calls of it are answered here and
// the same requests are handed to the website's handler.
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { postBounty } from '../../packages/box-bounty/index.js';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { answerGhInProcess, unpostedFixture, type GhState } from '../box/bounty/github-fixture.js';
import { scratchHomePerTest } from '../box/bounty/scratch-home.js';
import { MINUTE, NOW, rig } from './support.js';

vi.mock('../../packages/box-bounty/board.js', async original => ({
  ...await original<typeof import('../../packages/box-bounty/board.js')>(),
  boardAddress: () => 'https://website.test',
  refuseUnlessAllowed: () => {},
  tellPosted: () => null
}));
scratchHomePerTest('gw1-journey');
answerGhInProcess(true);

describe('a solution reaches the website by the project\'s message', { timeout: 180000 }, () => {
  it('post, the ping, a solution, the message, one run', async () => {
    let posted: { id: string; issue: GhState['issues'][number]; hook: string } | undefined;
    unpostedFixture(g => {
      const result = postBounty({ root: g.repo, taskPath: join(g.repo, 'TASK.md'), reward: '5' });
      if (result.outcome !== 'posted') throw new Error(result.outcome);
      posted = { id: result.record.id, issue: g.state().issues[0]!, hook: g.state().hooks![0]!.config.url };
    });
    const { id, issue, hook } = posted!;
    const r = await rig();
    try {
      r.standin.repositories.set('owner/project', { language: 'Go', visibility: 'public' });
      r.standin.issues.push({ id, repository: 'owner/project', number: issue.number, title: 'Repair app', task: 'Repair the app.', poster: 'owner', amount: 5, createdAt: new Date(NOW).toISOString(), rawBody: issue.body, pulls: [] });
      const call = (url: string, body: unknown, event?: string) => handle(new Request(url, { method: 'POST', body: JSON.stringify(body), headers: event === undefined ? {} : { 'x-github-event': event } }), r.env);
      expect((await call(`https://website.test/api/bounties/${id}/posted`, { repository: 'owner/project', issue: issue.number })).status).toBe(200);
      expect((await call(hook, { repository: { full_name: 'owner/project' } }, 'ping')).status).toBe(202);
      await refresh(r.env);
      r.standin.issues[0]!.pulls!.push({ number: 9, author: 'example-fern', state: 'open', created_at: new Date(NOW).toISOString() });
      const shown = async () => ((await (await handle(new Request(`https://website.test/bounties/${id}.json`), r.env)).json()) as { bounty: { solutions: { total: number } } }).bounty.solutions.total;
      // The ten minute pace: a run a minute later does not read the bounty.
      r.clock.at += MINUTE;
      await refresh(r.env);
      expect(await shown()).toBe(0);
      await call(hook, { action: 'opened', repository: { full_name: 'owner/project' }, pull_request: { number: 9, base: { ref: `box-bounty/${id}` } } }, 'pull_request');
      await refresh(r.env);
      expect(await shown()).toBe(1);
    } finally { await r.close(); }
  });
});
