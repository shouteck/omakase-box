// What a page test saw when it failed (K85, from the Windows timeouts): browser console errors and page errors, failed
// requests with their reason, responses of 400 or more, requests started and never answered, and the local board's own
// log of each answer. Printed only for a failed test, once, after it. Paths only, no query, no headers, cookies or bodies.
import { afterEach } from 'vitest';
import type { Browser, BrowserContext, Page, Request } from '@playwright/test';
import { type BoardRequest, onBoardRequest } from '../../packages/box-platform/src/local.js';

const KEEP = 240;
const LAST_BOARD = 40;
const clip = (text: string): string => text.length > KEEP ? `${text.slice(0, KEEP)}…` : text;
const pathOf = (url: string): string => {
  try { return new URL(url).pathname; } catch { return '(unparsed address)'; }
};

export interface PageEvidence {
  /** Use in place of chromium.launch(): every context and page it makes is watched. */
  launch(chromium: { launch(): Promise<Browser> }): Promise<Browser>;
}

/** Call once, at the top of a page test file. It registers the print-on-failure hook for that file. */
export function pageEvidence(): PageEvidence {
  const events: string[] = [];
  const pending = new Map<Request, string>();
  const board: BoardRequest[] = [];
  onBoardRequest(entry => { board.push(entry); });

  const watch = (page: Page): void => {
    page.on('console', message => { if (message.type() === 'error') events.push(`console error: ${clip(message.text())}`); });
    page.on('pageerror', error => { events.push(`page error: ${clip(`${error.name}: ${error.message}`)}`); });
    page.on('request', request => { pending.set(request, `${request.method()} ${pathOf(request.url())}`); });
    page.on('requestfinished', request => { pending.delete(request); });
    page.on('requestfailed', request => {
      pending.delete(request);
      events.push(`failed request ${request.method()} ${pathOf(request.url())}: ${request.failure()?.errorText ?? 'no reason given'}`);
    });
    page.on('response', response => {
      pending.delete(response.request());
      if (response.status() >= 400) events.push(`response ${response.status()} ${pathOf(response.url())}`);
    });
  };
  const watchContext = (context: BrowserContext): void => { context.on('page', watch); };

  afterEach(context => {
    const failed = context.task.result?.state === 'fail';
    if (failed) {
      const lines: string[] = [`PAGE EVIDENCE for ${context.task.name}`];
      lines.push(...(events.length === 0 ? ['  no console errors, page errors, failed or 400+ responses'] : events.map(line => `  ${line}`)));
      const stuck = [...pending.values()];
      lines.push(...(stuck.length === 0 ? ['  no request was left unanswered'] : stuck.map(line => `  started, never answered: ${line}`)));
      lines.push(`  board answers: ${board.length}${board.length > LAST_BOARD ? `, last ${LAST_BOARD} shown` : ''}`);
      for (const entry of board.slice(-LAST_BOARD)) {
        const thrown = entry.error === undefined ? '' : ` threw ${entry.error.name}: ${clip(entry.error.message)}`;
        lines.push(`    ${entry.method} ${entry.path} ${entry.status} ${entry.ms}ms${thrown}`);
      }
      console.log(lines.join('\n'));
    }
    events.length = 0;
    pending.clear();
    board.length = 0;
  });

  return {
    async launch(chromium) {
      const browser = await chromium.launch();
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async options => {
        const context = await newContext(options);
        watchContext(context);
        return context;
      };
      return browser;
    }
  };
}
