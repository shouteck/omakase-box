import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename as pathBasename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { BountyRefused } from './errors.js';
import { canonicalFolder, folderEntry, withFolderEntry } from './folder.js';
import { showPath } from './notice.js';
import { githubRemotes } from './repository.js';
import { loadSettings, repositoryIdentity, saveSettings, settingsFile } from './settings.js';
import type { OwnerSettings } from './settings.js';

import { BUILTIN_RULES, matchingSkeleton, OWNER_LIST_FILE, parseOwnerList, type NeverShipRule } from './never-ship-paths.js';
export { BUILTIN_RULES, CONFUSABLES, matchingSkeleton, OWNER_LIST_FILE, UNFOLDED_RULES, type NeverShipRule } from './never-ship-paths.js';

export function loadOwnerList(repoRoot: string): { readonly rule: NeverShipRule; readonly patterns: readonly string[] } | null {
  const file = join(repoRoot, OWNER_LIST_FILE);
  return existsSync(file) ? parseOwnerList(readFileSync(file, 'utf8')) : null;
}

// ---------------------------------------------------------------------------
// The owner's two publish lists (BT8c), kept in the owner's own settings
// folder — never in the project, where a solution or an agent could write
// them. `never` is the owner's addition to the never-ship table: a listed
// path is kept out of every bounty. `safe` is the pre-publish scan's only
// exception: paths the scan does not hold a bounty over, for known false
// alarms such as fixtures with made-up keys. A path on the safe list still
// cannot carry a never-ship file — the scan holds nothing there, but the
// table still keeps it out.
//
// Entries are repository-relative paths, stored under the canonical spelling
// they resolve to. A path matches itself or anything beneath it.
//
// BT77: a `never` entry is about the repository's content, so it is kept for
// the repository's GitHub address (`neverPublish`) and holds in every checkout
// of it. A checkout with no single address keeps it under the folder, as every
// entry was before BT77; those folder entries still hold in their folder. The
// `safe` list loosens a guard and stays with the folder.
// ---------------------------------------------------------------------------

/** Where a `never publish` entry holds: every checkout of a repository, or this folder only. */
export type NeverScope = { readonly kind: 'repository'; readonly address: string } | { readonly kind: 'folder' };
export interface NeverEntry { readonly path: string; readonly scope: NeverScope }

// The never list only ever removes, so it reads the widest set of addresses: every GitHub repository any remote names, a
// fork's beside the original included. A remote read that refuses names none, and the folder's entries still hold.
function remoteAddresses(repoRoot: string): readonly string[] {
  try { return (githubRemotes(repoRoot) ?? []).map(candidate => candidate.address); } catch { return []; }
}

// The single address an entry is written under: the checkout's repository, or null (no remote, several unsettled, a refusal).
function writeAddress(repoRoot: string): string | null {
  try { return repositoryIdentity(repoRoot); } catch { return null; }
}

function neverEntriesOf(settings: OwnerSettings, repoRoot: string): NeverEntry[] {
  const entries: NeverEntry[] = [];
  const seen = new Set<string>();
  const add = (path: string, scope: NeverScope): void => {
    if (seen.has(path.toLowerCase())) return;
    seen.add(path.toLowerCase());
    entries.push({ path, scope });
  };
  const byAddress = settings.neverPublish ?? {};
  // No Git read unless some repository has entries.
  if (Object.keys(byAddress).length > 0) for (const address of remoteAddresses(repoRoot)) for (const path of byAddress[address] ?? []) add(path, { kind: 'repository', address });
  for (const path of folderEntry(settings.publishing, repoRoot)?.never ?? []) add(path, { kind: 'folder' });
  return entries;
}

/** The `never publish` entries in force for this checkout, each with where it holds. */
export function neverPublishEntries(repoRoot: string): readonly NeverEntry[] {
  checkProjectClaims(repoRoot);
  return neverEntriesOf(loadSettings(), repoRoot);
}

export const neverScopeText = (scope: NeverScope): string => scope.kind === 'repository' ? `every copy of ${scope.address}` : 'this folder only';

export interface PublishLists { readonly never: readonly string[]; readonly safe: readonly string[] }

const toPosix = (path: string): string => path.split('\\').join('/');

// A listed path covers itself and anything below it, folded on both sides.
const listedUnder = (entries: readonly string[], path: string, fold: (text: string) => string): boolean => {
  const folded = fold(path);
  return entries.some(entry => folded === fold(entry) || folded.startsWith(`${fold(entry)}/`));
};
// The never list joins the rule table and folds like it.
const neverListed = (entries: readonly string[], path: string): boolean => listedUnder(entries, path, matchingSkeleton);
// The safe list is the scan's one exception, so it folds case only: a look-alike
// of a safe path is a different file and gets no exception.
export const publishListed = (entries: readonly string[], path: string): boolean => listedUnder(entries, path, text => text.toLowerCase());

// A project file cannot claim the lists — they live in the owner's settings
// only. The claim surfaces: files spelled like the lists, and settings-shaped
// JSON that names them. `.boxignore` is not a claim — it is the project's own
// never-ship list and every pattern in it can only ever remove files.
const CLAIM_KEY = /^(?:never[-_ ]?publish|safe[-_ ]?to[-_ ]?publish|safe[-_ ]?list|never[-_ ]?ship)$/i;
// Money is the owner's to set, exactly like the publish boundary: a project
// file — solver-written or agent-written — can claim a reward or a limit all
// it likes; the claim is refused by name and grants nothing (BT11a).
const REWARD_CLAIM_KEY = /^(?:reward|bounty[-_ ]?reward|reward[-_ ]?amount|reward[-_ ]?limit|bounty[-_ ]?limit|payment|payment[-_ ]?limit|promised[-_ ]?limit)$/i;
const CLAIM_FILES = ['never-publish', 'safe-to-publish', 'never-ship', 'safe-list'];

export function checkProjectClaims(repoRoot: string): void {
  const candidates = [...CLAIM_FILES, ...CLAIM_FILES.map(name => join('.box', name)), 'settings.json', join('.box', 'settings.json'), join('.box', 'limits.json')];
  for (const name of candidates) {
    const file = join(repoRoot, name);
    if (!existsSync(file)) continue;
    if (name.endsWith('.json')) {
      let parsed: unknown;
      try { parsed = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; } // unreadable is not a claim the tool can read
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rewardClaim = Object.keys(parsed).find(key => REWARD_CLAIM_KEY.test(key));
        if (rewardClaim !== undefined) throw new BountyRefused('project-claims-reward', `${name} claims "${rewardClaim}" — the reward and its limit live only in the owner's settings (${settingsFile()}); a project file grants nothing; nothing was read from it; next: remove it or rename the key`);
        const claim = Object.keys(parsed).find(key => CLAIM_KEY.test(key));
        if (claim !== undefined) throw new BountyRefused('project-claims-list', `${name} claims "${claim}" — the owner's publish lists live only in the owner's settings (${settingsFile()}); a project file grants nothing; nothing was read from it; next: remove it or rename the key`);
      }
      continue;
    }
    throw new BountyRefused('project-claims-list', `${name} names an owner publish list — the lists live only in the owner's settings (${settingsFile()}); a project file grants nothing; nothing was read from it; next: remove it`);
  }
}

// The owner's lists for one checkout, after the project-claim check — a claim
// refuses by name and grants nothing, everywhere the lists are consulted.
// `never`: the repository's entries and this folder's (BT77); `safe`: this
// folder's only.
export function publishLists(repoRoot: string): PublishLists {
  checkProjectClaims(repoRoot);
  const settings = loadSettings();
  return { never: neverEntriesOf(settings, repoRoot).map(entry => entry.path), safe: folderEntry(settings.publishing, repoRoot)?.safe ?? [] };
}

/** This folder's safe list alone (BT78): a solver's workspace is someone else's project, whose files claim nothing here. */
export const safePublishList = (folder: string): readonly string[] => folderEntry(loadSettings().publishing, folder)?.safe ?? [];

// The whole never-ship table for a repository: the built-ins, the project's
// `.boxignore` (patterns can only remove), and the owner's `never publish`
// settings entries — same judgement in create, post, answer and merged.
export function shipRules(repoRoot: string): readonly NeverShipRule[] {
  const rules: NeverShipRule[] = [...BUILTIN_RULES];
  const ownerList = loadOwnerList(repoRoot);
  if (ownerList !== null) rules.push(ownerList.rule);
  const publish = publishLists(repoRoot);
  if (publish.never.length > 0) rules.push({ name: 'owner-never-publish', match: path => neverListed(publish.never, path) });
  return rules;
}

// Where a safe-list or never-list entry lands: resolve the spelling against the
// repository, realpath the nearest existing ancestor and re-append the
// missing tail, then take the offset — the canonical repo-relative spelling
/** The safe list cannot carry what the never-ship table keeps out. Every write of a safe entry calls this first (BT110: the
    config command that did is removed; the owner-settings writer is the one place a safe entry is written). Judged against the
    built-ins, .boxignore and the never list; the refusal names the rule and changes nothing. Returns the entry as written. */
export function refuseSafeEntry(repoRoot: string, named: string): string {
  const offset = publishEntryPath(repoRoot, 'safe-to-publish', named);
  const listed = showPath(offset);
  const ownerList = loadOwnerList(repoRoot);
  const rules: NeverShipRule[] = [...BUILTIN_RULES, ...(ownerList === null ? [] : [ownerList.rule])];
  const existing = neverEntriesOf(loadSettings(), repoRoot).map(entry => entry.path);
  if (existing.length > 0) rules.push({ name: 'owner-never-publish', match: path => neverListed(existing, path) });
  const rule = rules.find(candidate => candidate.match(offset.toLowerCase()));
  if (rule !== undefined) throw new BountyRefused('publish-list-never-ship', `safe to publish ${listed} names a path the never-ship rule '${rule.name}' keeps out — the safe list cannot carry a never-ship path; nothing changed; next: remove ${listed} from the safe list — never-ship paths cannot be listed`);
  return offset;
}

// the scans and the rule table speak. A link at any existing component of
// the spelled path is refused by name; so is a path that lands outside.
function publishEntryPath(repoRoot: string, which: string, named: string): string {
  const root = canonicalFolder(repoRoot);
  const absolute = resolve(root, named);
  // The typed path is quoted wherever it is named (BT43 correction 5): it is
  // often a name a scan hold showed, which after an apply can be a solver's.
  const shown = showPath(named);
  let ancestor = absolute;
  const tail: string[] = [];
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new BountyRefused('publish-list-outside', `${which} ${shown} cannot be resolved; nothing changed; next: fix or remove the ${shown} entry in ${which}`);
    tail.unshift(pathBasename(ancestor));
    ancestor = parent;
  }
  const canon = join(canonicalFolder(ancestor), ...tail);
  const offset = toPosix(relative(root, canon));
  if (offset === '' || offset === '..' || offset.startsWith('../') || isAbsolute(offset)) {
    throw new BountyRefused('publish-list-outside', `${which} ${shown} resolves to ${showPath(canon)}${offset === '' ? '' : ', outside the repository'} — a listed path names a path inside the repository; nothing changed; next: remove ${shown} from ${which} or name a path inside the repository`);
  }
  let current = root;
  for (const part of relative(root, absolute).split(sep)) {
    if (part === '' || part === '.' || part === '..') continue;
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat === undefined) break;
    if (stat.isSymbolicLink()) throw new BountyRefused('publish-list-link', `${which} ${shown} resolves through a link — a listed path must be a real path inside the repository; nothing changed; next: replace ${shown} in ${which} with a real path inside the repository`);
  }
  return offset;
}

// BT110: nothing writes the never list or the safe list any more. Entries already saved in the owner's settings are still read
// (neverEntriesOf) and still refuse; `.boxignore` is the one list a person edits for this job.

