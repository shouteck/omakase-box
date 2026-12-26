'use client';
// The solver's one answer to payments owed to them: "Did $60 arrive?", one line per poster, then "Yes, I got paid". Each row is
// recorded as received (the same request as before), one after another. Closing is the cross, Escape or a click outside;
// the window is a modal dialog, centred over the page, and focus returns to what opened it.
import { useEffect, useRef, useState } from 'react';
import { timedFetch } from './timedFetch.js';
import { Avatar } from './icons.jsx';

const sum = rows => rows.reduce((total, row) => total + row.amount, 0);
const UNREACHABLE = 'Omakase Box could not be reached. Nothing changed. Next: try again.';

/** One line per poster: the bounty's title when there is one bounty, otherwise "N bounties", and their sum. */
export function linesOf(rows) {
  const posters = [...new Set(rows.map(row => row.from))];
  return posters.map(from => {
    const mine = rows.filter(row => row.from === from);
    return { from, sub: mine.length === 1 ? mine[0].title : `${mine.length} bounties`, total: sum(mine) };
  });
}

export default function GotPaidWindow({ rows, onClose, onPaid, onRefused }) {
  const ref = useRef(null);
  const first = useRef(null);
  const opener = useRef(typeof document === 'undefined' ? null : document.activeElement);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
    first.current?.focus();
    const back = opener.current;
    return () => { if (back && typeof back.focus === 'function' && back.isConnected) back.focus(); };
  }, []);

  const yes = async () => {
    setBusy(true);
    for (const row of rows) {
      let answer = null;
      try {
        const response = await timedFetch(`/api/b/${encodeURIComponent(row.id)}/receipt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ says: 'received' }) });
        const body = await response.json().catch(() => ({}));
        answer = response.ok ? { ok: true, body } : { ok: false, message: body.error ?? UNREACHABLE };
      } catch {
        answer = { ok: false, message: UNREACHABLE };
      }
      // A payment the provider recorded meanwhile answers as recorded (the server returns the payment), so it counts as paid.
      if (answer.ok) onPaid?.(row, answer.body); else onRefused?.(row, answer.message);
    }
    setBusy(false);
    onClose();
  };

  // Escape and a click outside close it, but not while the answers are being sent.
  const cancel = event => { if (busy) event.preventDefault(); };
  return (
    <dialog ref={ref} className="pc-dialog" aria-label={`Did $${sum(rows)} arrive?`} data-got-paid-window
      onClose={onClose} onCancel={cancel}
      onClick={event => { if (event.target === ref.current && !busy) onClose(); }}>
      <div className="pc-win">
        <button type="button" className="cl" aria-label="Close" onClick={onClose} disabled={busy}>×</button>
        <h3>{`Did $${sum(rows)} arrive?`}</h3>
        {linesOf(rows).map(line => (
          <div className="ln" key={line.from}>
            <Avatar name={line.from} className="av" />
            <div className="m"><div className="n">{line.from}</div><div className="t">{line.sub}</div></div>
            <span className="p">${line.total}</span>
          </div>
        ))}
        <button ref={first} type="button" data-window-action className="yes" disabled={busy} onClick={yes}>Yes, I got paid</button>
      </div>
    </dialog>
  );
}
