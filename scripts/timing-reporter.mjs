// K83 step 2: times per test and per file to a JSON file, for the CI artifact. Turned on by TIMINGS_DIR; without it nothing is written.
// Each vitest process writes its own file, so nested runs (a test that runs verify or suite) never overwrite one another.
// A file's setup is its total minus the sum of its tests: every beforeAll, afterAll and file-level setup together.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { randomBytes } from 'node:crypto';

const root = process.cwd();

export default class TimingReporter {
  constructor() { this.files = new Map(); }

  onTestCaseResult(testCase) {
    const file = this.#file(testCase.module.moduleId);
    const duration = testCase.diagnostic()?.duration ?? 0;
    file.tests.push({ name: testCase.fullName, seconds: duration / 1000 });
  }

  onTestModuleEnd(testModule) {
    const file = this.#file(testModule.moduleId);
    file.seconds = (testModule.diagnostic().duration ?? 0) / 1000;
  }

  onTestRunEnd() {
    const directory = process.env.TIMINGS_DIR;
    if (!directory) return;
    const files = [...this.files.values()].map(file => {
      const testSeconds = file.tests.reduce((sum, test) => sum + test.seconds, 0);
      return { file: file.file, seconds: round(file.seconds ?? testSeconds), setupSeconds: round(Math.max(0, (file.seconds ?? testSeconds) - testSeconds)), tests: file.tests.map(test => ({ name: test.name, seconds: round(test.seconds) })) };
    });
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${process.pid}-${randomBytes(3).toString('hex')}.json`), JSON.stringify({ suite: process.env.TIMINGS_SUITE ?? '', files }, null, 1) + '\n');
  }

  #file(moduleId) {
    const file = relative(root, moduleId).split('\\').join('/');
    if (!this.files.has(moduleId)) this.files.set(moduleId, { file, tests: [], seconds: undefined });
    return this.files.get(moduleId);
  }
}

const round = value => Math.round(value * 100) / 100;
