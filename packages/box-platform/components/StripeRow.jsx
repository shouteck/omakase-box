'use client';
// The solver's Stripe line under "Straight to your account" (4d(i), as design/solver.html). Connected shows a small "…"
// that offers Disconnect; Disconnect asks first, as the drawing's window does (dc-stripe).
import { useEffect, useRef, useState } from 'react';
import { countryName, STRIPE_COUNTRIES } from '../src/pay-ways.ts';
import { StripeMark } from './HowYouPay.jsx';
import { usePayCall } from './usePayCall.js';

/** The disconnect window as drawn: its name, what stops, then Disconnect or Keep. */
export function DisconnectWindow({ name, body, onClose, onDisconnect }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={`Disconnect ${name}?`} className="m-auto p-0 bg-transparent border-0 w-[calc(100%-24px)] max-w-[432px] backdrop:bg-black/35">
      <div className="win pay">
        <div style={{ display: 'flex', alignItems: 'center' }}><span className="b">Disconnect {name}?</span><button type="button" aria-label="Close" className="r soft" onClick={onClose} style={{ background: 'none', border: 0, cursor: 'pointer' }}>✕</button></div>
        <p className="soft" style={{ margin: '8px 0 20px' }}>{body}</p>
        <button type="button" className="btn w" style={{ background: 'var(--bad)', color: '#fff' }} onClick={onDisconnect}><span>Disconnect</span></button>
        <button type="button" className="btn line w" style={{ marginTop: 8 }} onClick={onClose}><span>Keep</span></button>
      </div>
    </dialog>
  );
}

/** The "…" beside a connected way: one item, Disconnect, which opens the window. */
export function MoreMenu({ name, onDisconnect }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <button type="button" className="btn s line" aria-label={`More for ${name}`} aria-expanded={open} onClick={() => setOpen(!open)}><span>…</span></button>
      {open ? <button type="button" className="btn s line" onClick={() => setAsking(true)}>Disconnect</button> : null}
      {asking ? <DisconnectWindow name={name} body="Automatic payments can’t reach you there." onClose={() => setAsking(false)} onDisconnect={async () => { await onDisconnect(); setAsking(false); setOpen(false); }} /> : null}
    </span>
  );
}

const Said = ({ message }) => (message ? <p role="status" className="mt-3 max-w-prose">{message}</p> : null);

/** The solver's Stripe line. Back from Stripe's page, it reads whether Stripe now says the account is ready. */
export function StripeRow({ pay, setPay }) {
  const [country, setCountry] = useState('US');
  const { call, leave, message } = usePayCall(setPay);
  useEffect(() => {
    if (pay.set_up && pay.solver?.connected && !pay.solver.ready) call('/api/me/stripe/read');
  // Once, on arrival.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!pay.set_up || pay.stripe_set_up === false) {
    return <div className="ln" id="stripe"><span className="ic stripe"><StripeMark /></span><div><div className="b">Stripe</div><div className="soft sm">Not set up on this board yet.</div></div></div>;
  }
  const { connected, ready } = pay.solver;
  const disconnect = () => call('/api/me/stripe/disconnect', {});
  return (
    <>
      <div className="ln" id="stripe">
        <span className="ic stripe"><StripeMark /></span>
        <div><div className="b">Stripe</div><div className="soft sm">{ready ? 'Your bank account' : connected ? 'Owners can pay you once Stripe has checked your details.' : 'Your bank account, in a supported country'}</div></div>
        <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {ready ? <><span className="chip green">Connected</span><MoreMenu name="Stripe" onDisconnect={disconnect} /></> : null}
          {!ready && connected ? <><span className="chip amber">Stripe is checking your details</span><button type="button" className="btn s" onClick={() => leave('/api/me/stripe/connect', { country })}><span>Continue on Stripe</span></button></> : null}
          {!ready && !connected ? (
            <>
              <label className="sr-only" htmlFor="country">Country of your bank account</label>
              <select id="country" name="country" className="border border-line bg-surface rounded-full px-3 py-1 text-sm" value={country} onChange={event => setCountry(event.target.value)}>
                {STRIPE_COUNTRIES.map(code => <option key={code} value={code}>{countryName(code)}</option>)}
              </select>
              <button type="button" className="btn s" onClick={() => leave('/api/me/stripe/connect', { country })}><span>Connect</span></button>
            </>
          ) : null}
        </span>
      </div>
      <Said message={message} />
    </>
  );
}
