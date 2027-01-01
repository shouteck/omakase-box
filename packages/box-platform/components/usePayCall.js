'use client';
import { useState } from 'react';
import { timedFetch } from './timedFetch.js';
import { sendJson } from './bounty-calls.js';

/** A call to the board's pay routes; the answer's `pay` replaces the page's. */
export function usePayCall(setPay) {
  const [message, setMessage] = useState(null);
  // A DELETE carries no body.
  const call = async (path, body = {}, method = 'POST') => {
    setMessage(null);
    try {
      const response = await timedFetch(path, method === 'DELETE' ? { method } : sendJson(method, body));
      const answer = await response.json();
      if (!response.ok) { setMessage(answer.detail); return null; }
      if (answer.pay) setPay(answer.pay);
      return answer;
    } catch {
      setMessage('No answer. Reload the page to see if it changed.');
      return null;
    }
  };
  const leave = async (path, body) => { const answer = await call(path, body); if (answer?.url) window.location.href = answer.url; };
  return { call, leave, message };
}
