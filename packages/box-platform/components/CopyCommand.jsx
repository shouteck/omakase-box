'use client';
import { useEffect, useRef, useState } from 'react';
import { CopyIcon } from './icons.jsx';

const COMMAND = 'npx -y omakase-box setup';

// The one command, with a Copy button that says "Copied" for 1.2 seconds.
export default function CopyCommand() {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(COMMAND);
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div className="cmd">
      <span className="mono"><span className="g">$</span> <span className="type">{COMMAND}</span></span>
      <button type="button" className="btn" onClick={copy}>
        <CopyIcon />
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}
