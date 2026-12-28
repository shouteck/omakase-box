// Versions 0.1 to 0.4.3 had a `hook` command that wrote entries into two settings files of a project. The command is gone,
// so `setup` and `setup --remove` take those entries out. Only a hook whose command is exactly one the tool wrote goes;
// every other byte stays, and a file that does not parse (JSON, with the comments and trailing commas its hosts accept) is
// never written.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

const OURS = new Set(['omakase-box', 'box bounty'].flatMap(name => ['start', 'pause', 'finish'].map(slot => `${name} hook ${slot}`)));
// `.claude/settings.json` holds the events under its "hooks" member; `.devin/hooks.v1.json` is the events object itself.
const FILES = [{ path: ['.claude', 'settings.json'], under: 'hooks' }, { path: ['.devin', 'hooks.v1.json'], under: null }] as const;

interface Node { readonly start: number; readonly end: number; readonly value: unknown; readonly items: readonly Item[] }
/** An array element, or an object member with its key. */
interface Item { readonly key: string | null; readonly start: number; readonly end: number; readonly node: Node }

/** The file as spans, or null when it does not parse. */
function parse(text: string): Node | null {
  let at = 0;
  const bad = new Error('unreadable');
  const space = (): void => {
    const gap = /(?:[ \t\r\n\uFEFF]|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y;
    gap.lastIndex = at;
    at += gap.exec(text)![0].length;
  };
  const token = (pattern: RegExp): string => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0];
    if (found === undefined) throw bad;
    at += found.length;
    return found;
  };
  const STRING = /"(?:[^"\\\u0000-\u001f]|\\.)*"/y;
  const node = (): Node => {
    space();
    const start = at;
    const open = text[at];
    if (open !== '{' && open !== '[') {
      const value: unknown = JSON.parse(token(open === '"' ? STRING : /[-+.\w]+/y));
      return { start, end: at, value, items: [] };
    }
    const close = open === '{' ? '}' : ']';
    const items: Item[] = [];
    at += 1;
    for (space(); text[at] !== close; space()) {
      const from = at;
      let key: string | null = null;
      if (open === '{') {
        key = JSON.parse(token(STRING)) as string;
        space();
        token(/:/y);
      }
      const child = node();
      items.push({ key, start: from, end: child.end, node: child });
      space();
      if (text[at] === ',') at += 1;
      else if (text[at] !== close) throw bad;
    }
    at += 1;
    const value = open === '{' ? Object.fromEntries(items.map(item => [item.key!, item.node.value])) : items.map(item => item.node.value);
    return { start, end: at, value, items };
  };
  try {
    const root = node();
    space();
    return at === text.length && text[root.start] === '{' ? root : null;
  } catch { return null; }
}

/** The text without one item of a container, its comma with it. */
function without(text: string, container: Node, index: number): string {
  const item = container.items[index]!;
  const before = container.items[index - 1];
  const after = container.items[index + 1];
  if (before !== undefined) {
    // An item `hook on` appended goes with exactly the bytes it added; a comment in the gap stays.
    const gap = text.slice(before.end, item.start);
    return /^\s*,\s*$/.test(gap) ? text.slice(0, before.end) + text.slice(item.end) : text.slice(0, before.end) + gap.replace(',', '') + text.slice(item.end);
  }
  if (after !== undefined) return text.slice(0, item.start) + text.slice(after.start);
  return text.slice(0, container.start + 1) + text.slice(container.end - 1);
}

const isOurs = (hook: unknown): boolean => typeof hook === 'object' && hook !== null
  && (hook as { type?: unknown }).type === 'command' && OURS.has((hook as { command?: unknown }).command as string);
const hooksOf = (group: Node): Node | undefined => group.items.find(item => item.key === 'hooks')?.node;
const allOurs = (group: Node): boolean => {
  const hooks = hooksOf(group);
  return hooks !== undefined && hooks.items.length > 0 && hooks.items.every(item => isOurs(item.node.value));
};

/** The text with one more of the tool's entries gone — a whole event, a whole group or one hook — or null when none is left. */
function removeOne(text: string, events: Node): string | null {
  for (const [index, event] of events.items.entries()) {
    const groups = event.node.items;
    if (groups.length > 0 && groups.every(group => allOurs(group.node))) return without(text, events, index);
    for (const [at, group] of groups.entries()) {
      if (allOurs(group.node)) return without(text, event.node, at);
      const hooks = hooksOf(group.node);
      const ours = hooks?.items.findIndex(item => isOurs(item.node.value)) ?? -1;
      if (ours >= 0) return without(text, hooks!, ours);
    }
  }
  return null;
}

function cleaned(text: string, under: string | null): string {
  let next = text;
  for (;;) {
    const root = parse(next);
    const events = under === null ? root : root?.items.find(item => item.key === under)?.node;
    const step = events === null || events === undefined ? null : removeOne(next, events);
    if (step === null) return next;
    next = step;
  }
}

function checkoutRoot(from: string): string | null {
  for (let folder = resolve(from); ; folder = dirname(folder)) {
    if (existsSync(join(folder, '.git'))) return folder;
    if (dirname(folder) === folder) return null;
  }
}

/** Takes the old hook entries out of the settings files in the home folder and in the checkout `cwd` is in. One line for
    each file changed, or that could not be written; nothing when there is nothing to remove. */
export function removeOldHooks(home: string, cwd: string): string[] {
  const project = checkoutRoot(cwd);
  const folders = [...new Set([resolve(home), ...(project === null ? [] : [project])])];
  return folders.flatMap(folder => FILES.flatMap(({ path, under }) => {
    const file = join(folder, ...path);
    const shown = folder === resolve(home) ? `~${sep}${join(...path)}` : file;
    let bytes: Buffer;
    try { bytes = readFileSync(file); } catch { return []; }
    const text = bytes.toString('utf8');
    // Bytes that are not UTF-8 would not survive the rewrite.
    if (!Buffer.from(text, 'utf8').equals(bytes) || parse(text) === null) return [];
    const next = cleaned(text, under);
    if (next === text) return [];
    try { writeFileSync(file, next); } catch { return [`could not write ${shown}; its old omakase-box hook entries are still there.`]; }
    return [`removed the old omakase-box hook entries from ${shown}.`];
  }));
}
