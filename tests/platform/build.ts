// K83: the platform's build is made by scripts/suite.mjs once per run. A test that needs the built export uses that build when
// out/version.json names this commit and the platform's source has no uncommitted change; otherwise it builds. Nothing else
// builds it, so one run makes one build and no two test files write the same folder at once.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE = fileURLToPath(new URL('../../packages/box-platform/', import.meta.url));
export const OUT = join(PACKAGE, 'out');
const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]+$/, '').replaceAll('\\', '/');

// What the build itself writes is not a change to the source: the output folder, the Next cache and the version file it copies.
const BUILD_WRITES = /^(packages\/box-platform\/)?(out\/|\.next\/|public\/version\.json$)/;

export function head(): string {
  return execFileSync('git', ['-c', `safe.directory=${ROOT}`, 'rev-parse', 'HEAD'], { cwd: PACKAGE, encoding: 'utf8' }).trim();
}

// Porcelain lines under the platform package, minus what the build itself writes.
export function sourceChanges(): string[] {
  const status = execFileSync('git', ['-c', `safe.directory=${ROOT}`, 'status', '--porcelain', '--', 'packages/box-platform'], { cwd: ROOT, encoding: 'utf8' });
  return status.split('\n').filter(Boolean).filter(line => !BUILD_WRITES.test(line.slice(3).replaceAll('\\', '/')));
}

// The decision, as a pure function so a test can state it: reuse only a build of this commit with no source change beside it.
export function needsBuild(input: { builtSha: string | null; head: string; outputReady: boolean; changes: string[] }): boolean {
  return !input.outputReady || input.builtSha === null || input.builtSha !== input.head || input.changes.length > 0;
}

export function ensureBuild(): void {
  const version = join(OUT, 'version.json');
  const builtSha = existsSync(version) ? (JSON.parse(readFileSync(version, 'utf8')).sha as string) : null;
  if (!needsBuild({ builtSha, head: head(), outputReady: existsSync(join(OUT, 'index.html')), changes: sourceChanges() })) return;
  const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
  if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
}
