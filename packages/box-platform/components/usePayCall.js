'use client';
import { useState } from 'react';
import { timedFetch } from './timedFetch.js';

/** A call to the board's pay routes; the answer's `pay` replaces the page's. */
export function usePayCall(setPay) {
  const [message, setMessage] = useState(null);
  const call = async (path, body = {}) => {
    setMessage(null);
    try {
      const response = await timedFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const answer = await response.json();
      if (!response.ok) { setMessage(answer.error); return null; }
      if (answer.pay) setPay(answer.pay);
      return answer;
    } catch {
      setMessage('Omakase Box could not be reached. Nothing changed. Next: try again.');
      return null;
    }
  };
  const leave = async (path, body) => { const answer = await call(path, body); if (answer?.url) window.location.href = answer.url; };
  return { call, leave, message };
}
