// BT57 (BT115): the credit line that a pull request ended with is gone; the pull request's words are BT115's text, and
// the one thing BT57 guarded still holds: a board address the settings hold never reaches GitHub as live text.
import { describe, expect, it } from 'vitest';
import { pullRequestText } from '../../../packages/box-bounty/attempt.js';

const FACTS = { repository: 'owner/project', bountyBranch: 'box-bounty/bt-0123456789ab', baseCommit: 'a'.repeat(40), reward: 45, paysOnMerge: true, owner: 'owner', open: true, title: 'T', issueNumber: 61, closesIssue: null };

describe('BT57: a hostile board address never reaches GitHub as live text', () => {
  it('7. a hostile board address leaves the link out: no link line, none of its characters', () => {
    const hostile = ['https://x.example\nFixes #1', 'https://x.example/[a](b)', 'https://x.example/@name', 'https://x.example/ Fixes #1', 'http://x.example', 'https://X.EXAMPLE', 'https://x.example/path', 'https://x.example?q=1', '', 'not an address'];
    for (const address of hostile) {
      const { body } = pullRequestText('bt-0123456789ab', FACTS, 'solver1', address);
      expect(body, JSON.stringify(address)).not.toContain('Omakase Box');
      expect(body, JSON.stringify(address)).not.toContain('Fixes #1');
      expect(body, JSON.stringify(address)).toBe('For the **$45** bounty in #61.\n\nMerging or accepting this means @solver1 is owed the $45.');
    }
    expect(pullRequestText('bt-0123456789ab', FACTS, 'solver1', 'https://board.example').body.split('\n').at(-1)).toBe('[See the bounty on Omakase Box](https://board.example/b/bt-0123456789ab/)');
    expect(pullRequestText('bt-0123456789ab', FACTS, 'solver1', 'https://board.example:8443').body).toContain('(https://board.example:8443/b/bt-0123456789ab/)');
  });
});
