// reads: scripts/scanners/board-setting-in-tool-answer.mjs, scripts/scanners/ast.mjs, packages/box-platform/src/
// K75 scanner (fail mode), from the walkthrough of 23–24 November 2026 (D-2026-11-24-card-is-the-only-board-setting):
// an owner's board-only settings never reach the answers the tool and agents read.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs module without types
import * as scanner from '../../scripts/scanners/board-setting-in-tool-answer.mjs';
// @ts-expect-error a plain .mjs module without types
import { sourcesUnder } from '../../scripts/scanners/ast.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

describe('scanner: board settings in a tool-facing answer', () => {
  it('bites: the feed reading the owner\'s switches; the same query in a non-tool file is not flagged', () => {
    const query = 'const rows = await db.prepare(`SELECT r.repository FROM pay_repositories r WHERE r.github_id = ?`).all();';
    expect(scanner.scan([{ file: 'packages/box-platform/src/feed.ts', text: query }])).toHaveLength(1);
    expect(scanner.scan([{ file: 'packages/box-platform/src/agent-input.ts', text: query }])).toHaveLength(1);
    expect(scanner.scan([{ file: 'packages/box-platform/src/account.ts', text: query }])).toEqual([]);
  });

  it('the board holds: no tool-facing file reads an owner-setting table', () => {
    expect(scanner.scan(sourcesUnder(root, scanner.dirs))).toEqual([]);
  });

  it.each([
    '',
    'Select the saved rail. Public payout methods are available.',
    'A human pays from authorized saved Stripe or PayPal; get_bounty includes public payout methods.',
    'SELECT methods FROM public_facts',
    'SELECT amount, methods FROM public_facts',
    'SELECT * FROM public_facts WHERE amount IN (1, methods)',
    'SELECT * FROM public_facts ORDER BY amount, methods',
    'SELECT * FROM public_facts, methods_public'
  ])('does not mistake public prose or a column name for an owner-setting table: %s', text => {
    const source = `export const instructions = ${JSON.stringify(text)};`;
    expect(scanner.scan([{ file: 'packages/box-platform/src/mcp.ts', text: source }])).toEqual([]);
  });

  it.each([
    'SELECT * FROM pay_settings',
    'SELECT * FROM public_facts JOIN stripe_accounts ON 1 = 1',
    'INSERT INTO paypal_accounts (github_id) VALUES (1)',
    'INSERT OR REPLACE INTO `pay_repositories` (github_id) VALUES (1)',
    'UPDATE "methods" SET value = ?',
    'UPDATE OR IGNORE methods SET value = ?',
    'DELETE FROM [methods] WHERE github_id = ?',
    'SELECT * FROM main."methods"',
    'select * from PAY_SETTINGS',
    'SELECT * FROM /* settings */ methods',
    'SELECT * FROM -- settings\nmethods',
    'SELECT * FROM public_facts a, pay_settings s',
    'SELECT * FROM public_facts AS a, other AS b, "stripe_accounts" AS s',
    'SELECT * FROM public_facts, `main`.`paypal_accounts`',
    'SELECT * FROM public_facts, [methods]',
    'SELECT * FROM public_facts a, (pay_repositories)',
    'SELECT * FROM (public_facts), (main."methods")',
    'SELECT * FROM (pay_settings)',
    'SELECT * FROM (( "stripe_accounts" ))',
    'SELECT * FROM ("main"."paypal_accounts")',
    'SELECT * FROM public_facts JOIN ("stripe_accounts") ON 1 = 1',
    'SELECT * FROM "pay_settings"',
    'SELECT * FROM `stripe_accounts`',
    'SELECT * FROM [paypal_accounts]',
    'SELECT * FROM"pay_settings"',
    'SELECT * FROM`stripe_accounts`',
    'SELECT * FROM[paypal_accounts]'
  ])('still flags SQL table access: %s', sql => {
    const source = `const query = ${JSON.stringify(sql)};`;
    expect(scanner.scan([{ file: 'packages/box-platform/src/feed.ts', text: source }])).toHaveLength(1);
  });
});
