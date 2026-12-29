'use client';
import CopyButton from './CopyButton.jsx';
import { CopyIcon } from './icons.jsx';

const COMMAND = 'npx -y omakase-box@latest setup';

// The one command, with a Copy button that says "Copied" for 1.2 seconds.
export default function CopyCommand() {
  return (
    <div className="cmd">
      <span className="mono"><span className="g">$</span> <span className="type">{COMMAND}</span></span>
      <CopyButton text={COMMAND} className="btn"><CopyIcon /></CopyButton>
    </div>
  );
}
