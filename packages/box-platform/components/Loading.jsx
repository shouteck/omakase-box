'use client';
import { useEffect, useState } from 'react';

// "Loading…" appears after 300 ms, so a quick answer shows nothing at all (as the board does).
export default function Loading() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return shown ? <p className="text-sm text-soft" aria-live="polite">Loading…</p> : null;
}
