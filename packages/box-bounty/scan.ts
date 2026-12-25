// ---------------------------------------------------------------------------
// The pre-publish scan (BT8). With no preview read by a person any more, what
// is about to be published for the first time is scanned for things shaped
// like secrets before it goes out. The shapes are gitleaks' published rules
// (BT78, secret-rules.ts) and the few below that it lacks in this form, kept
// in step with BOUNTY.md. A hit names file and line, never the value, and
// holds that one post until the finding is settled. Not proof of absence — a protection of
// the owner's, like never-ship, not a judgement on the agent. No setting
// switches it off.
// ---------------------------------------------------------------------------

import { showPath } from './notice.js';
import { gitleaksRule } from './secret-rules.js';

// `value` reads what the pattern captured where the shape alone cannot say "secret".
export interface SecretRule { readonly name: string; readonly pattern: RegExp; readonly value?: (value: string) => boolean }

const classes = (value: string): number => [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(re => re.test(value)).length;
// "Long random": at least two character classes among lower, upper, digit —
// "application/octet-stream" or a sentence is not a secret.
const randomEnough = (value: string): boolean => classes(value.replace(/[^A-Za-z0-9]/g, '')) >= 2;
// A reference the deployment fills in, whole: `${DB_PASSWORD}`, `{{ password }}`, `<password>`, `$PASSWORD`, `%s`.
const isReference = (value: string): boolean => /^(?:\$?\{.*\}\}?|<.*>|\$\(.*\)|\$\w+|%\w+%?|\[.*\]|\*+|\.+)$/.test(value);
const isStandIn = (value: string): boolean => isReference(value) || /change[-_]?(?:me|this)|placeholder|redacted|example|your[-_]|x{4}|\*{3}|\.{3}|\$\{|\{\{|<[a-z]/i.test(value);
// A password a person chose: three kinds of character, one of them a digit; not a stand-in, a path, or code such as `config.db1.Password`.
const passwordLike = (value: string): boolean => classes(value) >= 3 && /[0-9]/.test(value) && !isStandIn(value) && !/^[\w$]+(?:\??\.[\w$]+)+$|^[.~]{0,2}\/|:\/\//.test(value);

const NAMED = '(?:secret|token|passw(?:or)?d|api[-_]?key|access[-_]?key|private[-_]?key)[a-z0-9_.-]{0,60}';
// Between a name and its value: a closing quote (JSON, Python; escaped inside a string), an index's bracket, a declared type, then the sign.
const ASSIGNS = '\\\\?[\'"`]?\\]?(?:\\s{0,20}:\\s{0,20}[a-z][\\w.<>[\\]| ]{0,40}(?==))?\\s{0,20}(?::=|=>|[:=])\\s{0,20}';

// The tool's own shapes. Each name is what a hit reports. Every repeat is bounded or cannot overlap its neighbour, so no
// line makes one slow; `bt78.test.ts` holds that.
export const SECRET_RULES: readonly SecretRule[] = [
  { name: 'private-key-block', pattern: /-----BEGIN (?:[A-Z ]{1,40} )?PRIVATE KEY(?: BLOCK)?-----/ },
  { name: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { name: 'gitlab-token', pattern: /\bglpat-[A-Za-z0-9_-]{15,}\b/ },
  { name: 'aws-access-key-id', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'openai-key', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'stripe-key', pattern: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'huggingface-token', pattern: /\bhf_[A-Za-z0-9]{34}\b/ },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: 'discord-webhook', pattern: /\bdiscord(?:app)?\.com\/api\/webhooks\/\d{15,22}\/[\w-]{30,}/ },
  { name: 'passworded-connection-string', pattern: /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|redis|amqps?|mssql|cockroachdb):\/\/[^\s:'/@]{1,200}:([^\s'"@]{1,500})@/, value: value => !isReference(value) },
  // The same in any other address: `https://user:password@host`. The words a manual uses for the place of one are let go.
  { name: 'password-in-address', pattern: /[a-z0-9]:\/\/[^\s:/?#@'"`<>]{0,200}:([^\s/?#@'"`<>]{3,500})@[\w[]/i, value: value => !isStandIn(value) && !/^(?:[a-z]{1,5}|passw(?:or)?d|secret)$/i.test(value) },
  { name: 'authorization-header', pattern: /\bauthorization\\?['"`]?\]?\s{0,20}[:=,]\s{0,20}\\?['"`]?(?:bearer|basic|token)\s{1,20}([A-Za-z0-9+/=_.~-]{16,})/i, value: value => randomEnough(value) && !isStandIn(value) }
];

// A name that says "secret" and what it is given. Broad, so they are asked last, after every provider's own shape.
export const ASSIGNMENT_RULES: readonly SecretRule[] = [
  // A long random-looking string assigned to a key/secret/token/password-
  // like name: `name = "value"`, `"name": "value"` or the bare `name=value`
  // env-file spelling (BT8c). Long enough and mixed enough that ordinary
  // code mentioning such names does not match — a short token, a getter
  // call (the unquoted form refuses a value that continues into `(`) or a
  // plain-words value is not a hit. The unquoted arm cannot span a `.`:
  // `name: some.long.member.access` is code, not a value — a dotted
  // env spelling is one of the stated misses, quoted forms still read.
  { name: 'assigned-secret', pattern: new RegExp(`${NAMED}${ASSIGNS}(?:\\\\?['"\`]([A-Za-z0-9+/=_.~-]{20,})\\\\?['"\`]|([A-Za-z0-9+/=~-]{20,})(?![A-Za-z0-9+/=_.~(]))`, 'i'), value: randomEnough },
  // A shorter or symbol-bearing value is read for a password's name only.
  { name: 'assigned-password', pattern: new RegExp(`(?:passw(?:or)?d|passphrase|pwd)[a-z0-9_-]{0,60}${ASSIGNS}(?:\\\\?(['"\`])(?<quoted>[^'"\`\\s\\\\]{8,200})\\\\?\\1|(?<bare>[^\\s'"\`(){}\\[\\],;\\\\]{8,200})\\s{0,200}$)`, 'i'), value: passwordLike },
  // An env file's own line, where nothing is code: letters and a digit are enough.
  { name: 'assigned-password', pattern: /^\s{0,200}(?:export\s{1,20})?[A-Z0-9_]{0,60}PASSW(?:OR)?D[A-Z0-9_]{0,60}=(['"]?)(?<quoted>[^\s'"$(){}<>\\]{8,200})\1\s{0,200}$/, value: value => /[0-9]/.test(value) && /[a-z]/i.test(value) && !isStandIn(value) && !/^[.~]{0,2}\//.test(value) }
];

export interface ScanHit {
  readonly path: string;
  readonly line: number;
  readonly rule: string;
  /** The first-published commit carrying the hit — named on the hold so the
      agent knows an ordinary git push would publish it too. */
  readonly commit?: string;
}

const meets = (rule: SecretRule, text: string): boolean => {
  const found = rule.pattern.exec(text);
  if (found === null) return false;
  return rule.value === undefined || rule.value(found.groups?.['quoted'] ?? found.groups?.['bare'] ?? found[1] ?? found[2] ?? '');
};
const ruleOf = (path: string, text: string): string | null =>
  SECRET_RULES.find(rule => meets(rule, text))?.name ?? gitleaksRule(path, text, 'provider')
    ?? ASSIGNMENT_RULES.find(rule => meets(rule, text))?.name ?? gitleaksRule(path, text, 'general');

// A minified file is one line of any length, and a backtracking pattern's
// cost can grow with the square of what it reads: a long line is read in
// pieces, each overlapping the last by more than any shape needs, so the cost
// grows with the length alone. A cut is marked, or a pattern that asks for a
// line's end would find one there.
const PIECE = 4096;
const OVERLAP = 1024;
const CUT = '\u0001';

function scanLine(path: string, lineNo: number, text: string, hits: ScanHit[]): void {
  for (let from = 0; ; from += PIECE - OVERLAP) {
    const last = from + PIECE >= text.length;
    const piece = from === 0 && last ? text : `${from === 0 ? '' : CUT}${text.slice(from, from + PIECE)}${last ? '' : CUT}`;
    const rule = ruleOf(path, piece);
    if (rule !== null) { hits.push({ path, line: lineNo, rule }); return; } // one hit per line is enough — the line is named, not counted
    if (last) return;
  }
}

// Scan plain text (a named untracked file) line by line.
export function scanText(path: string, text: string): ScanHit[] {
  const hits: ScanHit[] = [];
  text.split(/\r?\n/).forEach((line, index) => scanLine(path, index + 1, line, hits));
  return hits;
}

// The bounty's own text (BT45): the title, the why and the task text at
// create, and what a post publishes (issue title, issue body, why on the
// shared memory) — read by the same rules, one label per field. A hit's
// `path` is the label; it has no file, so no publish list can settle it:
// the content is removed and the bounty created again.
export const TEXT_FIELDS = ['(title)', '(why)', '(task text)', '(issue title)', '(issue body)'] as const;
export type TextField = typeof TEXT_FIELDS[number];
export const isTextField = (path: string): path is TextField => (TEXT_FIELDS as readonly string[]).includes(path);
export function scanFields(fields: readonly (readonly [TextField, string])[]): ScanHit[] {
  return fields.flatMap(([label, text]) => scanText(label, text));
}
// What else a push carries beside file contents (BT78). A name that holds a
// secret is never printed, so the label stands for it; the commit on the hit
// says where it is. No publish list settles either.
export const COMMIT_MESSAGE = '(commit message)';
export const FILE_NAME = '(file name)';
export const isCommitField = (path: string): boolean => path === COMMIT_MESSAGE || path === FILE_NAME;
export const scanNames = (paths: readonly string[]): ScanHit[] => [...new Set(paths)].flatMap(path => scanText(FILE_NAME, path).slice(0, 1));
// Where a hit is, as printed: a field is the tool's own label; a file path
// is quoted like every path the tool prints (BT43).
export const hitPlace = (hit: { readonly path: string; readonly line: number }): string =>
  hit.path === FILE_NAME ? hit.path : isTextField(hit.path) || hit.path === COMMIT_MESSAGE ? `${hit.path} line ${hit.line}` : `${showPath(hit.path)}:${hit.line}`;

// A file name as a patch header spells it (BT54): Git quotes a name holding a
// quote, a backslash, a control byte or (unless core.quotepath is off) a
// non-ASCII byte as "caf\303\251.txt". Undo that into the real name, then
// drop one leading a/ or b/ — only one, so a file literally named b/x stays.
const SIMPLE_ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
function fileName(text: string): string {
  let name = text.trim();
  if (name.length >= 2 && name.startsWith('"') && name.endsWith('"')) {
    const inner = name.slice(1, -1);
    const bytes: number[] = [];
    for (let at = 0; at < inner.length; at += 1) {
      const char = inner[at]!;
      const octal = char === '\\' ? /^[0-7]{3}/.exec(inner.slice(at + 1)) : null;
      if (octal !== null) { bytes.push(Number.parseInt(octal[0], 8)); at += 3; continue; }
      const simple = char === '\\' ? SIMPLE_ESCAPES[inner[at + 1] ?? ''] : undefined;
      if (simple !== undefined) { bytes.push(simple); at += 1; continue; }
      bytes.push(...Buffer.from(char, 'utf8'));
    }
    name = Buffer.from(bytes).toString('utf8');
  }
  return name.replace(/^[ab]\//, '');
}

// Scan a unified diff's added lines — the bytes being published for the
// first time — tracking the new file's path and line numbers. Context and
// removed lines are already public or are leaving, never arriving.
//
// Read the way `git apply` reads a patch (BT54): file headers only between
// `diff --git` and the first `@@` of that file, and inside a hunk the counts
// from its `@@` line say what each line is. So an added line whose text is
// `++ x` (written `+++ x`) is an added line and is scanned, never a header.
//
// The output of one `diff-tree --stdin -p` holds many commits, each after a
// line of its own id outside every hunk; a hit then names its commit (BT78).
export function scanPatch(diff: string): ScanHit[] {
  const hits: ScanHit[] = [];
  let path = '(unknown)';
  let lineNo = 0;
  let oldLeft = 0;
  let newLeft = 0;
  let inHeader = false;
  let commit: string | undefined;
  for (const line of diff.split('\n')) {
    if (oldLeft === 0 && newLeft === 0 && /^[a-f\d]{40}$/.test(line)) { commit = line; inHeader = false; continue; }
    if (line.startsWith('diff --git ')) { inHeader = true; path = '(unknown)'; oldLeft = 0; newLeft = 0; continue; }
    if (inHeader && line.startsWith('+++ ')) {
      const rest = line.slice(4);
      if (rest.trim() !== '/dev/null') path = fileName(rest);
      continue;
    }
    if (inHeader && line.startsWith('--- ')) {
      const rest = line.slice(4);
      if (path === '(unknown)' && rest.trim() !== '/dev/null') path = fileName(rest);
      continue;
    }
    if (inHeader || (oldLeft === 0 && newLeft === 0)) {
      const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk !== null) {
        oldLeft = hunk[1] === undefined ? 1 : Number.parseInt(hunk[1], 10);
        newLeft = hunk[3] === undefined ? 1 : Number.parseInt(hunk[3], 10);
        lineNo = Number.parseInt(hunk[2]!, 10) - 1;
        inHeader = false;
      }
      continue;
    }
    if (line.startsWith('\\')) continue; // `\ No newline at end of file`
    if (line.startsWith('+') && newLeft > 0) {
      newLeft -= 1; lineNo += 1;
      const before = hits.length;
      scanLine(path, lineNo, line.slice(1).replace(/\r$/, ''), hits);
      if (commit !== undefined && hits.length > before) hits[before] = { ...hits[before]!, commit };
      continue;
    }
    if (line.startsWith('-') && oldLeft > 0) { oldLeft -= 1; continue; }
    if ((line.startsWith(' ') || line === '') && oldLeft > 0 && newLeft > 0) { oldLeft -= 1; newLeft -= 1; lineNo += 1; }
  }
  return hits;
}

// `git diff -p` prints one `Binary files …` line for each file it treats as
// binary and no added-line text for it — the scan has nothing to read there.
// The path is named as a fact: it was not scanned. That is never a hold —
// the owner's never publish list is the way to keep such a file out.
// Read only where Git writes it, in a file's header (BT54): a content line
// that happens to read `Binary files … differ` is text, not a binary file.
export function binaryPatchPaths(diff: string): string[] {
  const paths: string[] = [];
  let inHeader = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) { inHeader = true; continue; }
    if (inHeader && line.startsWith('@@ ')) { inHeader = false; continue; }
    if (!inHeader) continue;
    const found = /^Binary files (".*"|\S+) and (".*"|.+) differ$/.exec(line);
    if (found !== null) paths.push(fileName(found[2]!.trim() === '/dev/null' ? found[1]! : found[2]!));
  }
  return paths;
}

// The same line drawn on bytes read directly: a NUL inside the head is what
// makes Git call a file binary.
const binaryBytes = (bytes: Buffer): boolean => bytes.subarray(0, 8000).includes(0);
export const looksBinary = binaryBytes;
