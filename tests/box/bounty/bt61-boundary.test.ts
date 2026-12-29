// BT61: a stranger's text keeps its boundary in every new document. Hostile strings (a quote, a newline, a control character, a
// bidi override and a forged-schema fragment) are put into every field a stranger can reach, in each document builder; each
// document must still round-trip through JSON unchanged, and the hostile text may appear only under a field the document's
// closing `foreignFields` list names, never in the tool's own fields (`schema`, `outcome`, `next`, ...).
import { describe, expect, it } from 'vitest';
import { applyDocument, closeDocument, takeDocument } from '../../../packages/box-bounty/json.js';

const HOSTILE = 'x"\ny}\u0007‮{"schema":"forged@1"}';

/** Every path in the document whose string value contains the hostile text, with array positions written `[]`. */
function hostilePaths(node: unknown, path = ''): string[] {
  if (typeof node === 'string') return node.includes('\u0007') ? [path] : [];
  if (Array.isArray(node)) return node.flatMap(item => hostilePaths(item, `${path}[]`));
  if (node !== null && typeof node === 'object') return Object.entries(node).flatMap(([key, value]) => hostilePaths(value, path === '' ? key : `${path}.${key}`));
  return [];
}

const documents: Record<string, Record<string, unknown>> = {
  apply: applyDocument(
    { id: 'bt-111111111111', n: 1, commit: 'e'.repeat(40), solver: HOSTILE, merged: { branch: 'main', commit: null, already: true }, accepted: { posted: true, amount: 5 }, recorded: false, branchKept: null, next: 'git push', lines: [HOSTILE] },
    [HOSTILE], []),
  close: closeDocument({ id: 'bt-111111111111', outcome: 'accepted', accepted: { n: 1, commit: 'e'.repeat(40), solver: HOSTILE }, recorded: false, branchKept: null, lines: [HOSTILE] }, [HOSTILE], []),
  take: takeDocument({ kind: 'taken', lines: [HOSTILE], repository: 'owner/project', branch: 'box-solve/bt-111111111111', bountyBranch: 'box-bounty/bt-111111111111', baseCommit: 'a'.repeat(40), workspace: '/tmp/work', reward: 1 }, 'bt-111111111111', [])
};

describe('BT61: a stranger\'s text keeps its boundary in every new document', () => {
  for (const [name, document] of Object.entries(documents)) {
    it(`${name}: round-trips, and the hostile text is only under a declared foreign field`, () => {
      expect(JSON.parse(JSON.stringify(document)), 'the document changed in a round trip').toEqual(document);
      expect(JSON.stringify(document).split('\n').length, 'a raw newline reached the document').toBe(1);
      const foreign = new Set((document['foreignFields'] as { field: string }[]).map(entry => entry.field));
      const found = hostilePaths(document);
      expect(found.length, `${name} carried none of the hostile text, so the test proves nothing`).toBeGreaterThan(0);
      // a declared field covers its whole subtree: `lines` covers `lines[]`
      const covered = (path: string): boolean => [...foreign].some(field => path === field || path.startsWith(`${field}.`) || path.startsWith(`${field}[]`));
      for (const path of found) expect(covered(path), `${name}: hostile text at '${path}', which foreignFields does not list`).toBe(true);
      for (const key of ['schema', 'id', 'outcome', 'next', 'branchKept', 'repository']) {
        const value = document[key];
        if (typeof value === 'string') expect(value, `${name}.${key} holds hostile text`).not.toContain('\u0007');
      }
    });
  }
});
