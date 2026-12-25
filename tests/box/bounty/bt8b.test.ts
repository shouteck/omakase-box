import { planBounty, setInstructions } from './owner-settings.js';
import { postToGitHub, statusGitHub } from './github-solver.js';
import { linkSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeBounty, finalizeBounty, loadRecord, renderDescribe, renderRules, renderStatus } from '../../../packages/box-bounty/index.js';
import { discoverInstructions, INSTRUCTION_HOSTS, instructionBlock, syncInstructions } from '../../../packages/box-bounty/instructions.js';
import { fixture } from './github-fixture.js';
import { refreshGitHubStatus } from '../../../packages/box-bounty/github.js';
import { postBounty, scanText, settingsFile } from '../../../packages/box-bounty/index.js';
import { git, makeRepo, ROOT, runRoot, write, writeRecordRaw } from './support.js';

const bytes = (repo: string, name: string) => readFileSync(join(repo, name));
const setup = (files: Record<string, string>) => makeRepo({ 'TASK.md': 'Fix the sum.\n', ...files });
const draft = (repo: string) => finalizeBounty(planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), why: 'stuck', }));
const block = (repo: string, name: string) => /<!-- box-bounty -->[\s\S]*?<!-- \/box-bounty -->/.exec(bytes(repo, name).toString('utf8'))?.[0];

describe('instruction blocks', () => {
  it.each(['AGENTS.md', '.cursor/rules/plain.mdc', '.github/copilot-instructions.md', 'custom.txt'])('keeps a block in %s when @ text is not a documented import', name => {
    const repo = setup({ [name]: '@GEMINI.md\n', 'GEMINI.md': 'shared\n' });
    if (name === 'custom.txt') setInstructions(repo, true, name);
    const output = setInstructions(repo, true);
    expect(block(repo, name)).toBeDefined();
    expect(output).not.toContain(`${name}: imports`);
  });

  it.each(['CLAUDE.md', 'GEMINI.md'])('recognizes inline imports in %s and ignores code spans and fences with LF, CRLF or CR', name => {
    const repo = setup({ [name]: 'Read @AGENTS.md for shared instructions.\n', 'AGENTS.md': 'shared\n' });
    const original = bytes(repo, name);
    setInstructions(repo, true);
    expect(bytes(repo, name)).toEqual(original);
    for (const eol of ['\n', '\r\n', '\r']) {
      for (const example of ['`@AGENTS.md`\n', '```markdown\n@AGENTS.md\n```\n', '~~~\n@AGENTS.md\n~~~', '~~~\n@AGENTS.md', '    @AGENTS.md\n']) {
        const raw = example.replaceAll('\n', eol);
        write(repo, name, raw);
        setInstructions(repo, true);
        expect(block(repo, name)).toBeDefined();
        expect(bytes(repo, name).toString().replace(block(repo, name) ?? 'absent', '')).toBe(raw);
      }
    }
  });

  it('refuses damaged markers for one file and still updates safe files', () => {
    const repo = setup({ 'AGENTS.md': '<!-- box-bounty -->\nbroken\n', 'GEMINI.md': 'safe\n' });
    const before = bytes(repo, 'AGENTS.md');
    const out = setInstructions(repo, true);
    expect(out).toContain('instruction-markers-damaged');
    expect(bytes(repo, 'AGENTS.md')).toEqual(before);
    expect(block(repo, 'GEMINI.md')).toBeDefined();
  });

  it('keeps other blocks, front matter and mixed endings outside its block', () => {
    const raw = '---\r\nalwaysApply: true\n---\r\n<!-- other -->\nkeep\r<!-- /other -->\r\n';
    const repo = setup({ '.cursor/rules/tool.mdc': raw });
    setInstructions(repo, true);
    expect(bytes(repo, '.cursor/rules/tool.mdc').subarray(0, Buffer.byteLength(raw))).toEqual(Buffer.from(raw));
    const maintained = block(repo, '.cursor/rules/tool.mdc');
    expect(bytes(repo, '.cursor/rules/tool.mdc').toString().replace(maintained ?? 'absent', '')).toBe(raw);
  });

  it('first installation adds no bytes outside the block to a file with no final newline', () => {
    const raw = 'owner\r\nother\nodd\rfinal';
    const repo = setup({ 'AGENTS.md': raw });
    setInstructions(repo, true);
    const maintained = block(repo, 'AGENTS.md');
    expect(maintained).toBeDefined();
    expect(bytes(repo, 'AGENTS.md').toString().replace(maintained ?? 'absent', '')).toBe(raw);
  });
});

it('finding a GitHub solution changes the block to new; only showing it clears new', () => fixture(({ repo, id, pr }) => {
  write(repo, 'AGENTS.md', 'base\n');
  write(repo, 'GEMINI.md', 'second\n');
  setInstructions(repo, true);
  postBounty(repo, id, 'github');
  pr('solver');
  refreshGitHubStatus(repo, loadRecord(repo, id));
  expect(instructionBlock(repo)).toContain('a bounty has a new solution');
  expect(block(repo, 'AGENTS.md')).toBe(block(repo, 'GEMINI.md'));
  statusGitHub(repo);
  expect(instructionBlock(repo)).toContain('a bounty is open');
  expect(instructionBlock(repo)).not.toContain('new solution');
}));

it('host names occur in one product registry only', () => {
  const sources = readdirSync(join(ROOT, 'packages', 'box-bounty')).filter(name => name.endsWith('.ts') && name !== 'instructions.ts').map(name => readFileSync(join(ROOT, 'packages', 'box-bounty', name), 'utf8'));
  sources.push(readFileSync(join(ROOT, 'packages', 'box-cli', 'src', 'cli.ts'), 'utf8'));
  for (const host of INSTRUCTION_HOSTS) for (const source of sources) expect(source).not.toContain(host.host);
});

it('the tool scanner finds no secret-shaped literal in the added candidate diff', () => {
  for (const mode of [['master...HEAD'], [], ['--cached']]) {
    const result = spawnSync('git', ['-c', `safe.directory=${ROOT.replaceAll('\\', '/').replace(/\/+$/, '')}`, 'diff', ...mode, '--no-ext-diff', '--no-textconv', '--unified=0'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    expect(result.status, result.stderr).toBe(0);
    const added = result.stdout.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).map(line => line.slice(1)).join('\n');
    expect(scanText('BT8b-added-diff', added).map(hit => `${hit.line}: ${hit.rule}`)).toEqual([]);
  }
});

it('retires malformed limits without reading them and reports migration once', () => {
  const repo = setup({ '.box/limits.json': '{ broken\n' });
  const before = bytes(repo, '.box/limits.json');
  expect(renderDescribe(repo)).toContain('no bounty history yet');
  expect(renderDescribe(repo)).not.toContain('cost: not stated');
  expect(statusGitHub(repo)).toContain('no longer read');
  expect(statusGitHub(repo)).not.toContain('no longer read');
  const { id } = draft(repo);
  // The post may refuse for GitHub's own reasons here (BT104: it asks no owner); only the file matters in this test.
  try { postToGitHub(repo, id); } catch { /* see above */ }
  expect(bytes(repo, '.box/limits.json')).toEqual(before);
  expect(renderRules(null)).not.toContain('open bounties: none');
});

it('describe reports observed waits and current terminal outcomes, with invalid dates unknown', () => {
  const repo = setup({});
  const { id } = draft(repo);
  const record = loadRecord(repo, id);
  record.stage = 'undone';
  record.events = [
    ...record.events,
    { stage: 'posted', at: '2026-10-01T00:00:00.000Z' },
    { stage: 'applied', at: '2026-10-02T00:00:00.000Z' },
    { stage: 'undone', at: '2026-10-03T00:00:00.000Z' }
  ];
  record.attempts = [{ n: 1, commit: git(repo, ['rev-parse', 'HEAD']), at: '2026-10-02T00:00:00.000Z', outcome: 'answered', changed: [], added: [], deleted: [], report: [], conflicts: null }];
  writeRecordRaw(repo, id, JSON.stringify(record));
  expect(renderDescribe(repo)).toContain('24.0 to 24.0 hours');
  expect(renderDescribe(repo)).toContain('0 of 1 ended posted bounties had a solution merged');
  record.events = record.events.map(event => event.stage === 'posted' ? { ...event, at: 'unusable' } : event);
  writeRecordRaw(repo, id, JSON.stringify(record));
  expect(renderDescribe(repo)).toContain('no solution wait recorded yet');
});
