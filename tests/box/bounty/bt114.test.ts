import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type BountyFormat, readFormat } from '../../../packages/box-bounty/format.js';
import { renderBountyIssue } from '../../../packages/box-bounty/issue.js';
import { taskOf, titleOf } from '../../../packages/box-platform/src/refresh.js';

// BT114: the bounty issue's words (owner's text). The old body was rendered by the tool before this wave, from the same input.
const oldBody = readFileSync(join(__dirname, 'bt114-old-body.txt'), 'utf8');
const format: BountyFormat = { schemaVersion: 3, kind: 'box-bounty', id: 'bt-0123456789ab', repository: 'owner/project', workCommit: 'a'.repeat(40), branch: 'box-bounty/bt-0123456789ab', withChanges: true, createdAt: '2026-12-20T10:00:00.000Z', state: { kind: 'open' }, reward: { amount: 5, currency: 'USD' }, terms: 'merged-solution-earns-whole', payment: { method: 'stripe-link', where: 'pull-request-description', prefix: 'pay-to:' } };
const input = { format, title: 'Fix the parser', task: 'Make the parser accept "x".', note: 'Tried a regex.', board: 'https://omakasebox.dev', base: 'a'.repeat(40), pushed: [], licence: { file: 'LICENSE', declared: 'MIT' } };
const dataBlock = (body: string): string => body.slice(body.indexOf('<!-- box-bounty:'));

describe('BT114: the bounty issue text', () => {
  it('the first line states the reward and links the bounty; the sections keep their names', () => {
    const body = renderBountyIssue(input).body;
    expect(body.split('\n')[0]).toBe('**$5 reward** · [See it on Omakase Box](https://omakasebox.dev/b/bt-0123456789ab/)');
    for (const heading of ['## What is wanted', '## What was already tried', '## How to answer', '## Reward']) expect(body).toContain(`\n${heading}\n`);
    expect(body).toContain('1. Fork this repository and start from the branch `box-bounty/bt-0123456789ab`.\n2. Open a pull request into that same branch, not the main branch.\n');
    expect(body).toContain('Or let the tool do both: `omakase-box take bt-0123456789ab`. To install it: `npx -y omakase-box setup`.');
    expect(body).toContain('Once a solution is accepted or merged, its solver is owed the full $5. One solution earns it.\n\n[Set up how you get paid](https://omakasebox.dev/me/#get-paid)');
  });

  it('with no reward: the first line says so and the Reward section says nothing is stated', () => {
    const body = renderBountyIssue({ ...input, format: { ...format, reward: { amount: 0, currency: 'USD' } }, board: '', note: null }).body;
    expect(body.split('\n')[0]).toBe('**No reward**');
    expect(body).toContain('## Reward\n\nNo reward is stated.\n');
    expect(body).not.toContain('What was already tried');
  });

  it('with no website: no link anywhere, and the way to be paid is named in the pull request', () => {
    const body = renderBountyIssue({ ...input, board: '' }).body;
    expect(body.split('\n')[0]).toBe('**$5 reward**');
    expect(body).not.toMatch(/\]\(/);
    expect(body).toContain('To be paid, say how in your pull request.');
  });

  it('the words that were removed are gone', () => {
    const body = renderBountyIssue(input).body;
    for (const gone of ['# Bounty:', 'posted ', 'On the board:', 'The tool never runs', 'Posting an answer', 'for the merged solution', 'Agents:', 'npm i -g', 'Fork this repository (or push', 'The poster reads the change', 'parts used by hand', 'paid by the poster directly']) expect(body).not.toContain(gone);
  });

  it('the hidden markers and the data block are byte for byte the old ones', () => {
    expect(dataBlock(renderBountyIssue(input).body)).toBe(dataBlock(oldBody));
    expect((readFormat(renderBountyIssue(input).body) as { value?: unknown }).value).toEqual((readFormat(oldBody) as { value?: unknown }).value);
  });

  it('the website reads the old and the new text the same: title, task, reward and branch', () => {
    const neu = renderBountyIssue(input).body;
    expect(taskOf(neu, neu.indexOf('<!-- box-bounty:'))).toBe(taskOf(oldBody, oldBody.indexOf('<!-- box-bounty:')));
    expect(taskOf(neu, neu.indexOf('<!-- box-bounty:'))).toBe('Make the parser accept "x".');
    expect(titleOf('[box bounty bt-0123456789ab] Fix the parser', 'bt-0123456789ab')).toBe('Fix the parser');
    const read = readFormat(neu);
    const before = readFormat(oldBody);
    if (read.kind !== 'present' || before.kind !== 'present') throw new Error('the data block is not readable');
    expect(read.value.reward.amount).toBe(before.value.reward.amount);
    expect(read.value.branch).toBe(before.value.branch);
  });
});
