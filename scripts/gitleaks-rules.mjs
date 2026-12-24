#!/usr/bin/env node
// BT78: the secret scan's rules are gitleaks' published ones (MIT), as data pinned in the package.
//
//   node scripts/gitleaks-rules.mjs --check [<gitleaks.toml>]   exit 1 when secret-rules.json is not what the pinned release converts to
//   node scripts/gitleaks-rules.mjs --write [<gitleaks.toml>]   rewrite it
//
// To update: put the new release's tag and its file's SHA-256 in PIN, run --write, read the diff, run the bounty suite.
// This script is the only place that reads the network; the tool never does. Go's RE2 syntax becomes JavaScript that Node 22
// accepts (no inline modifiers there); a rule that cannot be converted is listed under `skipped` with the reason, never dropped.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PIN = { version: 'v8.30.1', sha256: 'e163e53b9e7e8a8511e77271e2b323ed057759542a6d988258afe3a1fa329caf' };
const SOURCE = `https://raw.githubusercontent.com/gitleaks/gitleaks/${PIN.version}/config/gitleaks.toml`;
const OUT = fileURLToPath(new URL('../packages/box-bounty/secret-rules.json', import.meta.url));

// The part of TOML that file uses: tables, arrays of tables, strings, numbers and arrays of strings. Anything else throws.
export function readToml(text) {
  const root = {};
  let table = root;
  let at = 0;
  const fail = what => { throw new Error(`${what} at line ${text.slice(0, at).split('\n').length}`); };
  const blank = () => { for (;;) { const skip = /^(?:\s+|#[^\n]*)/.exec(text.slice(at, at + 4096)); if (skip === null) return; at += skip[0].length; } };
  const value = () => {
    blank();
    if (text.startsWith("'''", at)) { const end = text.indexOf("'''", at + 3); const got = text.slice(at + 3, end); at = end + 3; return got; }
    if (text[at] === '[') {
      const items = [];
      for (at += 1; ;) { blank(); if (text[at] === ']') { at += 1; return items; } items.push(value()); blank(); if (text[at] === ',') at += 1; }
    }
    const simple = /^(?:"(?:[^"\\\n]|\\.)*"|-?\d+(?:\.\d+)?)/.exec(text.slice(at, at + 4096)) ?? fail('unread value');
    at += simple[0].length;
    return JSON.parse(simple[0]);
  };
  for (blank(); at < text.length; blank()) {
    const head = /^\[(\[?)([\w.]+)\]\]?/.exec(text.slice(at, at + 200));
    if (head !== null) {
      at += head[0].length;
      const names = head[2].split('.');
      const last = names.pop();
      let into = root;
      for (const name of names) into = Array.isArray(into[name]) ? into[name].at(-1) : into[name] ??= {};
      if (head[1] === '[') (into[last] ??= []).push(table = {}); else table = into[last] = {};
      continue;
    }
    const key = /^(\w+)\s*=/.exec(text.slice(at, at + 200)) ?? fail('unread line');
    at += key[0].length;
    table[key[1]] = value();
  }
  return root;
}

const otherCase = ch => ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase();
const isLetter = ch => /^[A-Za-z]$/.test(ch);

// One RE2 pattern as { pattern, flags }. Case-insensitive parts become the `i` flag when they are the whole pattern, and
// spelled-out classes when only some of it is.
export function toJavaScript(source) {
  const convert = expand => {
    let at = 0;
    let out = '';
    const seen = { sensitive: false, insensitive: false };
    const literal = (ch, i) => {
      if (!isLetter(ch)) return ch;
      seen[i ? 'insensitive' : 'sensitive'] = true;
      return i && expand ? `[${ch}${otherCase(ch)}]` : ch;
    };
    // An escape's text, and the character it stands for when it is one.
    const escape = () => {
      const hex = /^\\x([0-9A-Fa-f]{2})/.exec(source.slice(at));
      if (hex !== null) { at += 4; return { text: hex[0], ch: String.fromCharCode(Number.parseInt(hex[1], 16)) }; }
      const ch = source[at + 1];
      at += 2;
      if ('dDwWsSbB'.includes(ch)) return { text: `\\${ch}`, ch: null };
      if ('nrtfv'.includes(ch)) return { text: `\\${ch}`, ch: '\n' };
      if (ch === 'z') return { text: '$', ch: null };
      if (ch === 'A') return { text: '^', ch: null };
      if (/[A-Za-z0-9]/.test(ch)) throw new Error(`escape \\${ch}`);
      return { text: `\\${ch}`, ch };
    };
    const charClass = i => {
      let body = '';
      at += 1;
      if (source[at] === '^') { body = '^'; at += 1; }
      for (let first = true; source[at] !== ']' || first; first = false) {
        if (at >= source.length) throw new Error('unclosed class');
        const posix = /^\[:(\w+):\]/.exec(source.slice(at));
        if (posix !== null) {
          if (posix[1] !== 'alnum') throw new Error(`class ${posix[0]}`);
          body += 'a-zA-Z0-9'; at += posix[0].length; continue;
        }
        const one = () => source[at] === '\\' ? escape() : { text: source[at] === '[' || source[at] === ']' ? `\\${source[at]}` : source[at], ch: source[at++] };
        const low = one();
        if (low.ch !== null && source[at] === '-' && source[at + 1] !== ']') {
          at += 1;
          const high = one();
          if (high.ch === null) throw new Error('range to a class');
          body += `${low.text}-${high.text}`;
          if (isLetter(low.ch) && isLetter(high.ch)) {
            seen[i ? 'insensitive' : 'sensitive'] = true;
            if (i && expand) body += `${otherCase(low.ch)}-${otherCase(high.ch)}`;
          } else if (isLetter(low.ch) || isLetter(high.ch)) throw new Error('range across letters');
          continue;
        }
        body += low.text;
        if (low.ch !== null && isLetter(low.ch)) {
          seen[i ? 'insensitive' : 'sensitive'] = true;
          if (i && expand) body += otherCase(low.ch);
        }
      }
      at += 1;
      return `[${body}]`;
    };
    const group = (i, s) => {
      while (at < source.length && source[at] !== ')') {
        const ch = source[at];
        if (ch === '\\') { const got = escape(); out += got.ch !== null && isLetter(got.ch) ? literal(got.ch, i) : got.text; continue; }
        if (ch === '[') { out += charClass(i); continue; }
        if (ch === '.') { out += s ? '[^]' : '.'; at += 1; continue; }
        if (ch !== '(') { out += literal(ch, i); at += 1; continue; }
        const flags = /^\(\?([is]*)(?:-([is]+))?([:)])/.exec(source.slice(at));
        let inner = [i, s];
        if (flags !== null) {
          at += flags[0].length;
          inner = [(i || flags[1].includes('i')) && !(flags[2] ?? '').includes('i'), (s || flags[1].includes('s')) && !(flags[2] ?? '').includes('s')];
          if (flags[3] === ')') { [i, s] = inner; continue; } // `(?i)`: the rest of this group
          out += '(?:';
        } else {
          const named = /^\(\?P<\w+>/.exec(source.slice(at));
          if (named === null && source[at + 1] === '?') throw new Error(`group ${source.slice(at, at + 4)}`);
          out += '(';
          at += named?.[0].length ?? 1;
        }
        group(...inner);
        out += ')';
        at += 1;
      }
    };
    group(false, false);
    if (at < source.length) throw new Error('unbalanced group');
    return { out, seen };
  };
  const plain = convert(false);
  const mixed = plain.seen.sensitive && plain.seen.insensitive;
  const result = { pattern: mixed ? convert(true).out : plain.out, flags: !mixed && plain.seen.insensitive ? 'i' : '' };
  new RegExp(result.pattern, result.flags); // throws here, at conversion, never at run time
  return result;
}

// Some allowlists name whole sample keys. They are left out: this file ships, and must not itself hold anything a secret
// scanner stops at. A sample key is then held like any other.
const isKeyItself = regex => /^[\w-]{30,}$/.test(regex) && /\d/.test(regex);

const allowlist = list => {
  if (list.commits !== undefined) throw new Error('allowlist by commit');
  return {
    ...(list.regexTarget === undefined ? {} : { target: list.regexTarget }),
    ...(list.condition === 'AND' ? { all: true } : {}),
    ...(list.paths === undefined ? {} : { paths: list.paths.map(toJavaScript) }),
    ...(list.regexes === undefined ? {} : { regexes: list.regexes.filter(regex => !isKeyItself(regex)).map(toJavaScript) }),
    ...(list.stopwords === undefined ? {} : { stopwords: list.stopwords.map(word => word.toLowerCase()) })
  };
};

// The scan reads one line at a time, so a rule that needs several cannot fire there.
const SEVERAL_LINES = { 'private-key': 'needs several lines; the tool\'s own private-key-block rule reads the first one', 'kubernetes-secret-yaml': 'needs several lines' };
const LAZY_NAME = '[\\w.-]{0,50}?';

export function convertRules(text) {
  const toml = readToml(text);
  const rules = [];
  const skipped = [];
  for (const rule of toml.rules) {
    const reason = rule.regex === undefined ? 'matches a file name only, which never-ship does' : SEVERAL_LINES[rule.id];
    if (reason !== undefined) { skipped.push({ id: rule.id, reason }); continue; }
    try {
      const allow = (rule.allowlists ?? []).map(allowlist);
      const { pattern, flags } = toJavaScript(rule.regex);
      // Most rules start with an optional run of name characters that no condition reads. JavaScript backtracks where RE2 does
      // not, so it goes, except where an allowlist reads the whole match.
      const trimmed = pattern.startsWith(LAZY_NAME) && !allow.some(list => list.target === 'match') ? pattern.slice(LAZY_NAME.length) : pattern;
      // For the same reason a pattern that matches its own text is spelled so that it does not.
      const spelled = new RegExp(trimmed, flags).test(trimmed) && isLetter(trimmed[0]) ? `[${trimmed[0]}]${trimmed.slice(1)}` : trimmed;
      rules.push({
        id: rule.id, pattern: spelled, flags, keywords: (rule.keywords ?? []).map(word => word.toLowerCase()),
        ...(rule.entropy === undefined ? {} : { entropy: rule.entropy }),
        ...(rule.secretGroup === undefined ? {} : { group: rule.secretGroup }),
        ...(rule.path === undefined ? {} : { path: toJavaScript(rule.path) }),
        ...(allow.length === 0 ? {} : { allow })
      });
    } catch (error) { skipped.push({ id: rule.id, reason: error.message }); }
  }
  const byId = (a, b) => a.id < b.id ? -1 : 1;
  return {
    about: 'Generated by scripts/gitleaks-rules.mjs from gitleaks (MIT, Copyright (c) 2019 Zachary Rice); not edited by hand.',
    source: SOURCE, version: PIN.version, sha256: PIN.sha256, skipped: skipped.sort(byId), allow: allowlist(toml.allowlist), rules: rules.sort(byId)
  };
}

// One rule a line, so an update reads as a diff of rules.
const render = data => `{\n${Object.entries(data).map(([key, value]) =>
  ` ${JSON.stringify(key)}: ${Array.isArray(value) ? `[\n${value.map(item => `  ${JSON.stringify(item)}`).join(',\n')}\n ]` : JSON.stringify(value)}`).join(',\n')}\n}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, file] = process.argv.slice(2);
  if (mode !== '--check' && mode !== '--write') { console.error('usage: node scripts/gitleaks-rules.mjs --check|--write [<gitleaks.toml>]'); process.exit(2); }
  let text;
  if (file !== undefined) text = readFileSync(file, 'utf8');
  else {
    const response = await fetch(SOURCE);
    if (!response.ok) { console.error(`${SOURCE} answered ${response.status}`); process.exit(2); }
    text = await response.text();
  }
  const sha256 = createHash('sha256').update(text).digest('hex');
  if (sha256 !== PIN.sha256) { console.error(`the file's SHA-256 is ${sha256}, not the pinned ${PIN.sha256}`); process.exit(1); }
  const made = convertRules(text);
  const said = `gitleaks ${PIN.version}: ${made.rules.length} rules, ${made.skipped.length} skipped (${made.skipped.map(rule => rule.id).join(', ')})`;
  if (mode === '--write') { writeFileSync(OUT, render(made)); console.log(`${said}; written`); }
  else if (readFileSync(OUT, 'utf8').replaceAll('\r\n', '\n') === render(made)) console.log(`${said}; secret-rules.json matches`);
  else { console.error(`${said}; secret-rules.json differs from the pinned release; next: node scripts/gitleaks-rules.mjs --write`); process.exit(1); }
}
