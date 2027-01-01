// BT62: the tool's surface is on record in tests/box/bounty/SURFACE.txt, so it changes only on purpose. This file holds the
// static half (commands, options, positionals, exit codes, held answers, refusal names, the document names); each
// document's fields are checked by the one test that prints it (surface.ts, OWNERS), and the record's own shape by
// bt62-record.test.ts. All of it is read from the code: no command runs here.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './refusal-sites.js';
import { checkStatic, difference, exitCodes, fieldLines, OWNERS, staticLines } from './surface.js';

describe('BT62: the surface is on record', () => {
  it('the static surface derived from the code equals the record', () => {
    checkStatic();
  });

  it('every owner is a test file that watches its documents', () => {
    for (const owner of new Set(Object.values(OWNERS))) {
      const file = join(ROOT, 'tests', 'box', 'bounty', `${owner}.test.ts`);
      expect(existsSync(file), `${owner}.test.ts`).toBe(true);
      expect(readFileSync(file, 'utf8'), `${owner}.test.ts calls watchFields('${owner}')`).toContain(`watchFields('${owner}')`);
    }
  });

  it('the entry points exit only with 0, 1, 2 and 3', () => {
    expect(exitCodes()).toEqual([0, 1, 2, 3]);
  });

  it('the comparison names what changed: added, removed, and a changed type as one of each', () => {
    expect(difference(['option a --x value'], ['option a --x switch'])).toEqual(['added: option a --x value', 'removed: option a --x switch']);
    expect(difference(['command a', 'command b'], ['command a'])).toEqual(['added: command b']);
    expect(difference(['command a'], ['command a', 'command b'])).toEqual(['removed: command b']);
  });

  it('fields: nesting, array elements, maps keyed by data, mixed types and optional keys', () => {
    expect(fieldLines('s', [
      { schema: 's', id: 'a', list: [{ n: 1, x: 'y' }, { n: 2 }], byId: { 'bt-1': true }, maybe: null },
      { schema: 's', id: 'b', list: [], byId: {}, maybe: 'text', extra: 1 }
    ])).toEqual([
      'field s byId object',
      'field s byId{} boolean',
      'field s extra number optional',
      'field s id string',
      'field s list array',
      'field s list[] object',
      'field s list[].n number',
      'field s list[].x string optional',
      'field s maybe null|string',
      'field s schema string'
    ]);
  });

  it('the static surface is not empty: the walkers found the table, the codes and the refusals', () => {
    const lines = staticLines();
    // BT109: `allow` is removed, so the table has one command fewer than before.
    // BT110: 15 was 16; config, a command of the record, is removed. BT113: describe, find and hook are removed: 14.
    // P2: create is removed: 13. P4: the bare overview is removed: 12. P5: the merge and ending refusals that went leave 85 and more.
    // FX3: unaccept is removed: 11. AP1: apply is removed: 10, and the refusals only it gave leave 82.
    // PC1: the branch-moved refusal of take and the accepted refusal of close are removed: 80.
    // OA1: the merged-unchosen refusal of close is removed: 79.
    // DK1: a bounty has no file and a post is not finished later, so their refusals are removed: 76.
    expect(lines.filter(line => line.startsWith('command ')).length).toBeGreaterThanOrEqual(10);
    expect(lines.filter(line => line.startsWith('refusal ')).length).toBeGreaterThanOrEqual(76);
    expect(lines.filter(line => line.startsWith('held '))).toEqual([]); // P5: merge-held, the one held state, is removed
  });
});
