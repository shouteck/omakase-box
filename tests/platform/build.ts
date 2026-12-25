// K83: the platform's build is made by scripts/suite.mjs once per run. A test that needs the built export uses that build when
// out/version.json names this commit, and builds only when it does not (run alone, or after a commit). Nothing else builds it,
// so one run makes one build and no two test files write the same folder at once.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE = fileURLToPath(new URL('../../packages/box-platform/', import.meta.url));
export const OUT = join(PACKAGE, 'out');
const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]+$/, '').replaceAll('\\', '/');

export function head(): string {
  return execFileSync('git', ['-c', `safe.directory=${ROOT}`, 'rev-parse', 'HEAD'], { cwd: PACKAGE, encoding: 'utf8' }).trim();
}

export function ensureBuild(): void {
  const version = join(OUT, 'version.json');
  if (existsSync(version) && existsSync(join(OUT, 'index.html')) && JSON.parse(readFileSync(version, 'utf8')).sha === head()) return;
  const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
  if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
}
