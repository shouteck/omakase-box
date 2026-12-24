// BT78: what the secret scan knows, as data. The rules are gitleaks' published ones beside the tool's own few; every value
// here is built at run time, so no committed line is shaped like a secret (secret-literals.test.ts).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_RULES, scanPatch, scanText } from '../../../packages/box-bounty/index.js';
import { hitPlace, scanNames } from '../../../packages/box-bounty/scan.js';
import { GITLEAKS, gitleaksRule } from '../../../packages/box-bounty/secret-rules.js';
import { sampleOf, seeded } from './regex-sample.js';
import { ROOT, runRoot } from './support.js';

const mixed = (length: number): string => ['aB3dE5gH7jK9m', 'N1pQ3sT5vW7xY9', 'zA2cD4eF6uR8iL0oM3n', 'B5vC7xZ9qS2wE4rT6yU8'].join('').slice(0, length);
const rules = (JSON.parse(readFileSync(join(ROOT, 'packages/box-bounty/secret-rules.json'), 'utf8')) as { rules: { id: string; pattern: string; flags: string; keywords: string[]; entropy?: number; path?: { pattern: string } }[] }).rules;
const first = (text: string, path = 'config.txt'): string => scanText(path, text)[0]?.rule ?? 'missed';

describe('what is held', () => {
  // @guards P5
  it.each<[string, string]>([
    ['a key in JSON', `  "api_key": "${mixed(32)}",`],
    ['a key in one-line JSON', `{"api_key": "${mixed(32)}"}`],
    ['a key under a quoted Python name', `    'secret_key': '${mixed(32)}',`],
    ['a key in JSON inside a string', `const body = "{\\"api_key\\": \\"${mixed(32)}\\"}";`],
    ['a key set through an index', `process.env["API_KEY"] = "${mixed(32)}";`],
    ['a key with a declared type', `api_token: str = "${mixed(32)}"`],
    ['a Ruby hash', `:secret_key => "${mixed(32)}"`],
    ['a private key id in JSON', `"private_key_id": "${mixed(32)}"`],
    ['a password with symbols', `DB_PASSWORD="p@ss${mixed(12)}!#"`],
    ['a short password in YAML', `password: ${['Tr0ub4dor', '&3'].join('')}`],
    ['an npm token', `//registry.npmjs.org/:_authToken=npm_${mixed(36)}`],
    ['a Hugging Face token', `x hf_${mixed(34)}`],
    ['a SendGrid key', `x SG.${mixed(22)}.${mixed(43)}`],
    ['a Slack webhook', `https://hooks.slack.com/services/T0${mixed(7)}/B0${mixed(7)}/${mixed(24)}`],
    ['a Discord webhook', `https://discord.com/api/webhooks/${'1234567890'.repeat(2).slice(0, 18)}/${mixed(60)}`],
    ['an AWS secret key in an env file', `AWS_SECRET_ACCESS_KEY=${mixed(40)}`],
    ['an AWS secret key in JSON', `"SecretAccessKey": "${mixed(40)}"`],
    ['a bearer token in a header', `Authorization: Bearer ${mixed(36)}`],
    ['a bearer token in code', `headers: { 'Authorization': 'Bearer ${mixed(36)}' }`],
    ['a password in a web address', `https://bob:${mixed(20)}@example.test/x.git`],
    ['a short password in a web address', `git clone https://bob:${'hunter'}2x@example.test/x.git`],
    ['a password in a web address with no user', `redis://:${mixed(12)}@cache.test:6379`],
    ['a GitHub token in JSON', `"t": "ghp_${mixed(36)}"`]
  ])('%s', (_, line) => {
    expect(first(line)).not.toBe('missed');
    // With a carriage return, deep in a long line, and across the place a long line is cut.
    expect(first(`${line}\r\nnext`)).not.toBe('missed');
    for (const before of [4000, 4090, 9000, 200_000]) expect(first(`${'x, '.repeat(before / 3 | 0)}\n`.trimEnd() + ' ' + line.trim()), String(before)).not.toBe('missed');
  });

  it('a short password in an env file, where a line is nothing but the setting', () => {
    const line = `DB_PASSWORD=${['hunter2', 'hunter2'].join('')}`;
    expect([line, `export ${line}`, `${line}\r\n`, `DB_PASSWORD="${line.slice(12)}"`].map(text => first(text))).toEqual(Array(4).fill('assigned-password'));
  });

  it('names the place and the rule, never the value', () => {
    const value = mixed(32);
    const [hit] = scanText('a.json', `{\n"api_key": "${value}"}`);
    expect(hit).toEqual({ path: 'a.json', line: 2, rule: 'assigned-secret' });
    const [named] = scanNames([`keys/ghp_${mixed(36)}.txt`, 'src/app.ts']);
    expect(named).toEqual({ path: '(file name)', line: 1, rule: 'github-token' });
    expect(hitPlace(named!)).toBe('(file name)');
  });

  it('a patch of several commits names the commit each hit sits in', () => {
    const one = 'a'.repeat(40);
    const two = 'b'.repeat(40);
    const file = (name: string, line: string) => `diff --git a/${name} b/${name}\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1 @@\n+${line}\n`;
    const patch = `${one}\n${file('x.txt', 'plain')}${two}\n${file('y.json', `"api_key": "${mixed(32)}"`)}`;
    expect(scanPatch(patch)).toEqual([{ path: 'y.json', line: 1, rule: 'assigned-secret', commit: two }]);
    // A content line that is an id belongs to its hunk.
    expect(scanPatch(`${one}\n${file('x.txt', two)}${file('y.json', `"api_key": "${mixed(32)}"`)}`)[0]).toMatchObject({ commit: one });
  });
});

// @guards P5
it('what is not held: stand-ins, references, code that says the words, and long hashes', () => {
  const ordinary = [
    'password = "hunter2"', 'password: ${DB_PASSWORD}', 'DB_PASSWORD=changeme123', 'DB_PASSWORD=<your-password-1>', 'password: {{ .Values.db.password1 }}',
    'const password = config.db1.Password;', 'password: str = Field(min_length=8)', 'passwordFile: /run/secrets/Db_password1', 'PASSWORD_RESET_URL=https://Example1.test/reset',
    'postgres://user:${DB_PASSWORD}@localhost/app', 'https://user:password@example.com', 'https://<user>:<token>@example.com', 'https://github.com/owner/repo/tree/main/@scope/pkg',
    'http://localhost:3000/@vite/client', 'Authorization: Bearer <token>', 'Authorization: `Bearer ${token}`', 'tokenTimeout = 5000', '"tokenType": "application/octet-stream"',
    '"integrity": "sha512-' + mixed(60) + '=="', `commit ${'0123456789abcdef'.repeat(3).slice(0, 40)}`, '"author": "someone"', 'key: value', 'api_key = os.environ["SERVICE_API_KEY"]',
    'secretKeyRef:', '  name: my-secret', 'export type TokenKind = "access" | "refresh";', '/* token */ passwordInput.current?.focus()'
  ];
  expect(scanText('src/app.ts', ordinary.join('\n')).map(hit => `${ordinary[hit.line - 1]!} ${hit.rule}`)).toEqual([]);
});

describe('gitleaks\' rules', () => {
  const ruleOf = (path: string, line: string) => gitleaksRule(path, line, 'provider') ?? gitleaksRule(path, line, 'general');
  const samples = rules.map(rule => {
    for (let seed = 1; seed <= 400; seed += 1) {
      // Two patterns do not hold their own keyword (an Airtable token, a Facebook one): the line around them does.
      const own = sampleOf(rule.pattern, rule.flags, seeded(seed));
      const sample = rule.keywords.some(word => own.toLowerCase().includes(word)) ? own : `${own} ${rule.keywords[0]}`;
      if (ruleOf(rule.path === undefined ? 'config.txt' : { php: 'a.php', 'tf|hcl': 'a.tf', nuget: 'nuget.config' }[/php|tf\|hcl|nuget/.exec(rule.path.pattern)![0]]!, sample) !== null) return { rule, sample };
    }
    return { rule, sample: null };
  });

  // @guards P5
  it('every one taken over holds a sample made from its own pattern', () => {
    expect(rules.length).toBeGreaterThanOrEqual(219);
    expect([...GITLEAKS.ids].sort()).toEqual(rules.map(rule => rule.id).sort());
    expect(samples.filter(({ sample }) => sample === null).map(({ rule }) => rule.id)).toEqual([]);
  });

  it('must fail: the same samples with the keyword gone, or with one character repeated, are let go', () => {
    const still = samples.filter(({ rule, sample }) => ruleOf('config.txt', sample!.replace(new RegExp(rule.keywords.map(word => word.replace(/\W/g, '\\$&')).join('|'), 'gi'), '#')) === rule.id);
    expect(still.map(({ rule }) => rule.id)).toEqual([]);
    expect(ruleOf('config.txt', `npm_${mixed(36)}`)).toBe('npm-access-token');
    expect(ruleOf('config.txt', `npm_${'a'.repeat(36)}`)).toBeNull(); // the entropy floor
    expect(ruleOf('config.txt', `npm_${mixed(35)}`)).toBeNull();
  });

  it('the converter keeps what a pattern means where Go and JavaScript differ', async () => {
    const { toJavaScript } = await import(pathToFileURL(join(ROOT, 'scripts/gitleaks-rules.mjs')).href) as { toJavaScript: (source: string) => { pattern: string; flags: string } };
    const matches = (source: string, text: string) => { const { pattern, flags } = toJavaScript(source); return new RegExp(pattern, flags).test(text); };
    expect(matches('(?i)abc[d-f]', 'ABCF')).toBe(true);
    expect(matches('ab(?i)cd', 'abCD')).toBe(true);
    expect(matches('ab(?i)cd', 'ABCD')).toBe(false);
    expect(matches('(?i)a(?-i:b)c', 'AbC')).toBe(true);
    expect(matches('(?i)a(?-i:b)c', 'aBc')).toBe(false);
    expect(matches('^(?P<x>[[:alnum:]]+)\\z', 'aZ9')).toBe(true);
    expect(matches('a(?s:.)b', 'a\nb')).toBe(true);
    expect(() => toJavaScript('\\pL')).toThrow();
    expect(() => toJavaScript('[9-a]')).toThrow();
  });

  it('the pinned file refuses a source that is not the pinned release, and carries its version', () => {
    const folder = runRoot('bt78-rules');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'other.toml'), 'title = "not it"\n');
    const run = spawnSync(process.execPath, [join(ROOT, 'scripts/gitleaks-rules.mjs'), '--check', join(folder, 'other.toml')], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('not the pinned');
    expect(GITLEAKS.version).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(readFileSync(join(ROOT, 'packages/box-cli/NOTICE'), 'utf8')).toContain('Copyright (c) 2019 Zachary Rice');
  });
});

// The cost of a line grows with its length alone, whatever it holds. The bound is wide, for a slow shared machine: a pattern
// that backtracks on one of these takes minutes, not seconds.
// @guards P5
it('no line makes the scan slow: a long line made to backtrack', () => {
  const size = 128 * 1024;
  const words = [...new Set(rules.flatMap(rule => rule.keywords))].join(' ');
  const hostile = ['a', 'a.', 'token', 'password=', 'api_key.', 'secret: ', 'access-', "key'\" ", 'a://', 'a:a@', '://a:', 'authorization: bearer ', 'curl -H ', 'eyJ', 'sk-', '-----BEGIN ', '=', ' ', `${words} `, `${words.replaceAll(' ', '.')}.`];
  const started = performance.now();
  const slowest = hostile.map(unit => { const from = performance.now(); scanText('x.txt', unit.repeat(Math.ceil(size / unit.length)).slice(0, size)); return [Math.round(performance.now() - from), unit.slice(0, 24)] as const; }).sort((a, b) => b[0] - a[0]);
  expect(slowest[0]![0], JSON.stringify(slowest.slice(0, 5))).toBeLessThan(10_000);
  expect(performance.now() - started).toBeLessThan(40_000);
}, 120_000);

describe('file names never published', () => {
  const rule = (path: string): string | null => BUILTIN_RULES.find(each => each.match(path.toLowerCase()))?.name ?? null;
  // @guards P2 C1
  it.each(['.env-production', '.env_local', 'app/.env-staging', '.env~', 'env.production', '.envrc-old'])('%s is an env file', path => expect(rule(path)).toBe('dot-env'));
  it.each(['credentials.json', 'config/credentials.json', 'service-account.json', 'my-service_account_key.json', 'serviceAccountKey.json', 'firebase-adminsdk.json', 'app-firebase-adminsdk-ab1.json',
    'client_secret_123.apps.googleusercontent.com.json', '.cargo/credentials.toml', 'home/.cargo/credentials', '.boto', 'auth.json', '.azure/accessTokens.json', '.aws/config', '.vault_pass', 'wp-config.php',
    'local.settings.json', '.dev.vars', 'rclone.conf', '.m2/settings.xml'])('%s holds credentials', path => expect(rule(path)).toBe('credentials-file'));
  it.each(['.env.example', 'app/.env.sample', '.env.template', '.env-example', '.env.dist', '.env.local.example', '.envrc.example', 'example.env', 'env.d.ts', 'src/env.ts', 'environment.ts', 'src/locales/en/auth.json',
    'credentials.json.example', 'src/credentials.ts', 'service-account.ts', 'service-accounts.md', 'settings.xml', 'client.json', 'config.toml', 'wp-config-sample.php'])('%s ships', path => expect(rule(path)).toBeNull());
  it.each(['.env.example/real.env', '.env.examples', 'example.env.local.env', '.env.example.local'])('%s is no template', path => expect(rule(path)).toBe('dot-env'));
});
