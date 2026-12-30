import { defineConfig } from 'vitest/config';
import { hookTimeoutMs, testTimeoutMs } from './test-timeout.mjs';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: ['.runtime/**', '**/dist/**', '**/node_modules/**'],
    maxWorkers: 1,
    // K59: 60 s on Windows, 30 s elsewhere; the rule and its reason are in test-timeout.mjs.
    testTimeout: testTimeoutMs(),
    // K60: the same for a setup hook (30 s on Windows, Vitest's 10 s elsewhere).
    hookTimeout: hookTimeoutMs(),
    // FW2: the wait of one expect.poll check that names no timeout of its own, 20 s on every system. The test limit is
    // 30 s on Linux and macOS, so the poll's own message comes before that limit; a poll that names its own timeout keeps it.
    expect: { poll: { timeout: 20000 } },
    // No test run may tell the live board anything; children inherit this. A test names its own board in settings.
    env: { BOX_BOARD_DEFAULT: '' },
    // K83: times per test and per file, written only when TIMINGS_DIR names a folder (CI uploads it).
    ...(process.env.TIMINGS_DIR ? { reporters: ['default', './scripts/timing-reporter.mjs'] } : {})
  }
});
