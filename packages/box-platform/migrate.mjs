#!/usr/bin/env node
// PF37: which migration files the live board still needs, from what the board itself has recorded. It changes nothing and
// reaches no account: it prints the commands for the owner to run.
//   node migrate.mjs                          prints the one read that asks the board what it has recorded
//   node migrate.mjs --applied <answer.json>  prints the command for each file in migrations/ not yet recorded, in order
// (--migrations <folder> is for the tests.) Run the printed lines from packages/box-platform: those before the deploy, then the
// deploy, then those after it, then, about a day later, those that wait for that.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const WRANGLER = 'node node_modules/wrangler/bin/wrangler.js';
const DATABASE = 'open-bounty-board';
// These run after the deploy: the code before it reads what they drop.
const AFTER_DEPLOY = ['al1.sql', 'cr1-after.sql', 'pf75.sql', 'pf76.sql', 'pf77.sql', 'pf79.sql'];
// Run last of those before the deploy, in this order: they need what the pf files before them made, and their names sort
// ahead of them. Each adds a column of bounties, in the order schema.sql has them.
const LAST_BEFORE_DEPLOY = ['cr1.sql', 'dk1.sql'];
// Runs before the deploy, and once more right after it (see the top of the file).
const AGAIN_AFTER_DEPLOY = 'pf74.sql';
// Runs right after the deploy, before the other files that do: until it has, the new code reads old rows its own way.
const FIRST_AFTER_DEPLOY = 'lb1.sql';
// Runs about a day after the deploy (see the top of the file).
const A_DAY_LATER = ['lb1-after.sql'];
const args = process.argv.slice(2);
const option = name => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
const folder = option('--migrations') ?? join(here, 'migrations');
const answer = option('--applied');

if (answer === undefined) {
  console.log('1. Ask the board which migrations it has recorded, saving the answer outside the repository:');
  console.log(`   ${WRANGLER} d1 execute ${DATABASE} --remote --json --command "SELECT name FROM migrations" > ../../../applied.json`);
  console.log('2. Then: node migrate.mjs --applied ../../../applied.json');
  console.log('   (A board from before PF37 answers "no such table: migrations"; step 2 then names migrations/pf37.sql first.)');
  process.exit(0);
}
if (!existsSync(answer)) { console.error(`migrate: ${answer} does not exist; next: run node migrate.mjs and save the answer it asks for`); process.exit(2); }

// `wrangler d1 execute --json` answers a list of result sets; a board from before PF37 answers with an error instead.
let recorded = null;
try {
  const parsed = JSON.parse(readFileSync(answer, 'utf8'));
  const sets = Array.isArray(parsed) ? parsed : [parsed];
  const rows = sets.flatMap(set => Array.isArray(set?.results) ? set.results : []);
  if (sets.some(set => set?.success === true)) recorded = new Set(rows.map(row => row?.name).filter(name => typeof name === 'string'));
} catch {
  console.error(`migrate: ${answer} is not the JSON wrangler prints; next: run step 1 again and save its whole answer`);
  process.exit(2);
}

const files = readdirSync(folder).filter(name => name.endsWith('.sql')).sort();
const missing = recorded === null ? ['pf37.sql', ...files.filter(name => name !== 'pf37.sql' && (name > 'pf37.sql' || !name.startsWith('pf')))] : files.filter(name => !recorded.has(name));
if (recorded === null) console.log('The board has no record yet (a board from before PF37): pf37.sql records the seven older files, then any newer ones follow.');
if (missing.length === 0) { console.log('Nothing to apply: the board has recorded every file in migrations/.'); process.exit(0); }
const before = missing.filter(name => ![FIRST_AFTER_DEPLOY, ...AFTER_DEPLOY, ...A_DAY_LATER].includes(name)).sort((a, b) => LAST_BEFORE_DEPLOY.indexOf(a) - LAST_BEFORE_DEPLOY.indexOf(b));
const after = [...missing.filter(name => name === AGAIN_AFTER_DEPLOY), ...missing.filter(name => name === FIRST_AFTER_DEPLOY), ...missing.filter(name => AFTER_DEPLOY.includes(name))];
const later = missing.filter(name => A_DAY_LATER.includes(name));
console.log('From packages/box-platform:');
for (const [when, names] of [['Before the deploy', before], ['After the deploy', after], ['About a day after the deploy', later]]) {
  if (names.length === 0) continue;
  console.log(`${when}, in this order (${names.length}):`);
  for (const name of names) console.log(`  ${WRANGLER} d1 execute ${DATABASE} --remote --file migrations/${name}`);
}
