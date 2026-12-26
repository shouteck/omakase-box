'use client';
// Every request the pages make goes through here. A read (GET) stops after 15 seconds; a request that changes something
// stops after 30. A stopped request rejects exactly like one that got no answer (a network error), so each caller's own
// "no answer" path runs. Nothing sends it again by itself.
export const READ_LIMIT_MS = 15000;
export const CHANGE_LIMIT_MS = 30000;

export function timedFetch(url, init = {}) {
  const method = (init.method ?? 'GET').toUpperCase();
  const limit = method === 'GET' || method === 'HEAD' ? READ_LIMIT_MS : CHANGE_LIMIT_MS;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), limit);
  return fetch(url, { ...init, signal: controller.signal });
}
