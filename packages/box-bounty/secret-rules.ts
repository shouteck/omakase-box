// gitleaks' rules as the scan runs them (BT78). The data is secret-rules.json, a pinned copy of that project's published
// rules (MIT) made by scripts/gitleaks-rules.mjs, which also says how to update it. What a rule means here is what it means
// there: a keyword gates the pattern, then an entropy floor and allowlists can let a match go.
import data from './secret-rules.json' with { type: 'json' };

interface Pattern { readonly pattern: string; readonly flags: string }
interface AllowData { readonly target?: string; readonly all?: boolean; readonly paths?: readonly Pattern[]; readonly regexes?: readonly Pattern[]; readonly stopwords?: readonly string[] }
interface RuleData extends Pattern { readonly id: string; readonly keywords: readonly string[]; readonly entropy?: number; readonly group?: number; readonly path?: Pattern; readonly allow?: readonly AllowData[] }

const compile = ({ pattern, flags }: Pattern): RegExp => new RegExp(pattern, flags);
const compileAllow = (list: AllowData) => ({ target: list.target, all: list.all === true, paths: list.paths?.map(compile), regexes: list.regexes?.map(compile), stopwords: list.stopwords });
type Allow = ReturnType<typeof compileAllow>;

const GENERIC = 'generic-api-key';
const RULES = (data.rules as readonly RuleData[]).map(rule => ({
  ...rule, regex: new RegExp(rule.pattern, `${rule.flags}g`), path: rule.path === undefined ? undefined : compile(rule.path), allow: (rule.allow ?? []).map(compileAllow)
}));
const GLOBAL = compileAllow(data.allow as AllowData);

export const GITLEAKS = { version: data.version, ids: RULES.map(rule => rule.id) } as const;

// Every provider's keywords in one pattern: most lines hold none and cost one test. A keyword of two letters (`ey`, a JWT's)
// is in half of all lines, so its rule is asked on its own.
const isShort = (rule: { readonly keywords: readonly string[] }): boolean => rule.keywords.some(word => word.length < 3);
const anyOf = (rules: readonly { readonly keywords: readonly string[] }[]): RegExp =>
  new RegExp([...new Set(rules.flatMap(rule => rule.keywords))].map(word => word.replace(/[^\w]/g, char => `\\${char}`)).join('|'), 'i');
const GENERAL_RULES = RULES.filter(rule => rule.id === GENERIC);
const PROVIDERS = RULES.filter(rule => rule.id !== GENERIC);
const SHORT = PROVIDERS.filter(isShort);
const LONG = PROVIDERS.filter(rule => !isShort(rule));
const ANY_LONG = anyOf(LONG);
const ANY_GENERAL = anyOf(GENERAL_RULES);

function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) bits -= count / text.length * Math.log2(count / text.length);
  return bits;
}

// A general allowlist's paths (lock files, vendored code) excuse the general rule only: a provider's own token shape is a
// token wherever it sits.
function allowed(list: Allow, path: string, secret: string, match: string, line: string): boolean {
  const target = list.target === 'match' ? match : list.target === 'line' ? line : secret;
  const lower = secret.toLowerCase();
  const answers = [
    ...(list.paths === undefined ? [] : [list.paths.some(regex => regex.test(path))]),
    ...(list.regexes === undefined ? [] : [list.regexes.some(regex => regex.test(target))]),
    ...(list.stopwords === undefined ? [] : [list.stopwords.some(word => lower.includes(word))])
  ];
  return list.all ? answers.every(Boolean) : answers.some(Boolean);
}

/** The gitleaks rule one line of `path` meets, or null: a provider's own shape, or the one general rule, asked apart so
    that a hit is named by its provider when it has one. */
export function gitleaksRule(path: string, line: string, which: 'provider' | 'general'): string | null {
  const rules = which === 'general' ? ANY_GENERAL.test(line) ? GENERAL_RULES : [] : ANY_LONG.test(line) ? PROVIDERS : SHORT;
  if (rules.length === 0) return null;
  const lower = line.toLowerCase();
  for (const rule of rules) {
    if (rule.keywords.length > 0 && !rule.keywords.some(word => lower.includes(word))) continue;
    if (rule.path !== undefined && !rule.path.test(path)) continue;
    for (const found of line.matchAll(rule.regex)) {
      const secret = rule.group === undefined ? found.slice(1).find(part => part !== undefined && part !== '') ?? found[0] : found[rule.group] ?? '';
      if (rule.entropy !== undefined && entropy(secret) <= rule.entropy) continue;
      if (rule.allow.some(list => allowed(list, path, secret, found[0], line))) continue;
      if (allowed(rule.id === GENERIC ? GLOBAL : { ...GLOBAL, paths: undefined }, path, secret, found[0], line)) continue;
      return rule.id;
    }
  }
  return null;
}
