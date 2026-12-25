'use client';
// The solver's one answer to a payment owed to them: "Did $45 arrive?", from whom and for what, then "Yes, I got paid"
// (it is recorded as received) or "Not yet" (only closes). The bounty page's payment box and Your page open this same window.
import { useEffect, useRef, useState } from 'react';

export default function GotPaidWindow({ row, onClose, onDone }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  const yes = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(row.id)}/receipt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ says: 'received' }) });
      const body = await response.json();
      if (response.ok) onDone(body); else setError(body.error);
    } catch {
      setError('Omakase Box could not be reached. Nothing changed. Next: try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-label={`Did $${row.amount} arrive?`} data-got-paid-window className="m-0 sm:m-auto w-full max-w-none sm:max-w-[30rem] max-sm:h-full max-sm:max-h-none bg-card text-ink sm:rounded-2xl border border-line p-0 backdrop:bg-black/35">
      <header className="flex justify-between items-center px-5 py-3.5 border-b border-line"><h2 className="font-medium">{`Did $${row.amount} arrive?`}</h2><button type="button" aria-label="Close" className="text-soft text-lg" onClick={onClose}>✕</button></header>
      <div className="px-5 py-5 flex flex-col gap-4">
        <p className="text-sm text-soft">{`From ${row.from}, for ${row.title}.`}</p>
        <button type="button" data-window-action disabled={busy} onClick={yes} className="w-full rounded-full px-5 py-2.5 font-medium bg-button text-button-ink">Yes, I got paid</button>
        <button type="button" onClick={onClose} className="w-full rounded-full px-5 py-2.5 font-medium bg-card text-ink border border-line">Not yet</button>
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </dialog>
  );
}
