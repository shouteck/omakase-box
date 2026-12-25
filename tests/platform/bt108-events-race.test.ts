// BT108: a hint and another read of the same bounty at the same moment both write the same event (the same commit). The second write
// must not fail on the events key (bounty_id, sha): each event is stored once, and both looks finish.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lookNow } from '../../packages/box-platform/src/refresh.js';
import { NOW, rig, type Rig } from './support.js';

const REPOSITORY = 'example-tidepool/ledger';
const ID = 'bt-000000000003';
const DAY = 86400000;

describe('BT108: two looks of one bounty started together both finish, and each event is stored once', { timeout: 120000 }, () => {
  let r: Rig;
  beforeEach(async () => {
    r = await rig('token');
    r.standin.repositories.set(REPOSITORY, { language: 'Go', visibility: 'public' });
    r.standin.issues.push({
      id: ID, repository: REPOSITORY, number: 3, title: 't', task: 't', poster: 'example-mara', amount: 0, createdAt: new Date(NOW - DAY).toISOString(), pulls: [],
      events: [{ v: 1, type: 'solution', at: new Date(NOW).toISOString() }, { v: 1, type: 'solution', at: new Date(NOW + 1).toISOString() }]
    });
  });
  afterEach(() => r.close());

  it('both looks finish and the two events are stored once each', async () => {
    // The events are new: neither look has stored them. Each event read waits, and the second look starts while the first is still
    // waiting on its reads, so both have read the stored events (none yet) before either writes its own.
    r.standin.eventDelayMs = 150;
    const first = lookNow(r.env, REPOSITORY, 3, ID, r.clock.at);
    await new Promise(done => setTimeout(done, 40));
    const looks = await Promise.all([first, lookNow(r.env, REPOSITORY, 3, ID, r.clock.at)]);
    expect(looks.every(look => typeof look === 'string')).toBe(true);
    const stored = await r.env.DB.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT sha) AS shas FROM events WHERE bounty_id = ?').bind(ID).first<{ n: number; shas: number }>();
    expect(stored).toEqual({ n: 2, shas: 2 });
    r.standin.eventDelayMs = 0;
  });
});
