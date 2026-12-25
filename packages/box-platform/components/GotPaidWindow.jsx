'use client';
// The solver's one answer to a payment owed to them: "Did $45 arrive?", from whom and for what, then "Yes, I got paid"
// (it is recorded as received) or "Not yet" (only closes). The bounty page's payment box and Your page open this same window.
// Built from the same parts as the payment window (PayWindow.jsx): the same frame, title, close cross and buttons.
import { useEffect, useRef, useState } from 'react';

const CloseIcon = () => <svg className="i" aria-hidden="true" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>;
// A button resets only its border, background and colour; its size and weight come from the classes, as drawn.
const plain = { background: 'none', border: 0, padding: 0, color: 'inherit', cursor: 'pointer' };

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
    <dialog ref={ref} onClose={onClose} aria-label={`Did $${row.amount} arrive?`} data-got-paid-window onClick={event => { if (event.target === ref.current) onClose(); }}
      className="m-auto p-0 bg-transparent border-0 w-[calc(100%-24px)] max-w-[432px] backdrop:bg-black/35">
      <div className="win pay" tabIndex={-1} style={{ outline: 'none', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="b">{`Did $${row.amount} arrive?`}</span>
          <button type="button" className="r soft" aria-label="Close" onClick={onClose} style={plain}><CloseIcon /></button>
        </div>
        <p className="soft" style={{ margin: '8px 0 0' }}>From {row.from}, for <span className="text-ink">{row.title}</span>.</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16 }}>
          <button type="button" data-window-action disabled={busy} onClick={yes} className="btn w f"><span>Yes, I got paid</span></button>
          <button type="button" onClick={onClose} className="btn line w f"><span>Not yet</span></button>
          {error ? <p role="alert" className="soft" style={{ margin: 0 }}>{error}</p> : null}
        </div>
      </div>
    </dialog>
  );
}
