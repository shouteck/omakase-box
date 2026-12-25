'use client';
import { useEffect, useRef, useState } from 'react';

// The one copy button: it copies the text it is given, and says "Copied" for 1.2 seconds.
export default function CopyButton({ text, label = 'Copy', className, children }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1200);
  };

  return (
    <button type="button" className={className} onClick={copy}>
      {children}
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </button>
  );
}
