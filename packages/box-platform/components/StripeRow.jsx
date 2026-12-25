'use client';
// The solver's Stripe line under "Straight to your account" (4d(i), as design/solver.html). Connected shows a plain "…"
// that offers Disconnect; Disconnect asks first, as the drawing's window does (dc-stripe). Connect asks the country in a
// small window first, then goes to Stripe.
import { useEffect, useRef, useState } from 'react';
import { countryName, STRIPE_COUNTRIES } from '../src/pay-ways.ts';
import { StripeMark } from './HowYouPay.jsx';
import { usePayCall } from './usePayCall.js';

const WINDOW = { background: 'none', border: 0, cursor: 'pointer' };

/** The three dots of the drawing, a plain icon with no border. */
export const DotsIcon = () => <svg className="i" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /><circle cx="5" cy="12" r="1" /></svg>;

/** A small window as drawn for disconnecting: its name, what stops, then the action or Keep. */
export function DisconnectWindow({ name, body, onClose, onDisconnect }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={`Disconnect ${name}?`} className="m-auto p-0 bg-transparent border-0 w-[calc(100%-24px)] max-w-[432px] backdrop:bg-black/35">
      <div className="win pay">
        <div style={{ display: 'flex', alignItems: 'center' }}><span className="b">Disconnect {name}?</span><button type="button" aria-label="Close" className="r soft" onClick={onClose} style={WINDOW}>✕</button></div>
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
      <button type="button" className="soft" aria-label={`More for ${name}`} aria-expanded={open} onClick={() => setOpen(!open)} style={{ ...WINDOW, color: 'var(--soft)', padding: 4 }}><DotsIcon /></button>
      {open ? <button type="button" className="btn s line" onClick={() => setAsking(true)}>Disconnect</button> : null}
      {asking ? <DisconnectWindow name={name} body="Automatic payments can’t reach you there." onClose={() => setAsking(false)} onDisconnect={async () => { await onDisconnect(); setAsking(false); setOpen(false); }} /> : null}
    </span>
  );
}

/** Connect Stripe, as a small window: the country of the bank account, then Stripe's own page. */
function ConnectWindow({ country, setCountry, onClose, onContinue }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  const useAnother = () => { onClose(); document.getElementById('other-ways')?.scrollIntoView(); };
  return (
    <dialog ref={ref} onClose={onClose} aria-label="Connect Stripe" className="m-auto p-0 bg-transparent border-0 w-[calc(100%-24px)] max-w-[432px] backdrop:bg-black/35">
      <div className="win pay">
        <div style={{ display: 'flex', alignItems: 'center' }}><span className="b">Connect Stripe</span><button type="button" aria-label="Close" className="r soft" onClick={onClose} style={WINDOW}>✕</button></div>
        <label htmlFor="country" className="soft sm" style={{ display: 'block', margin: '16px 0 6px' }}>Country of your bank account</label>
        <select id="country" name="country" className="block w-full border border-line bg-surface px-3 py-2 rounded-xl" value={country} onChange={event => setCountry(event.target.value)}>
          {STRIPE_COUNTRIES.map(code => <option key={code} value={code}>{countryName(code)}</option>)}
        </select>
        <button type="button" className="btn w" style={{ marginTop: 16 }} onClick={onContinue}><span>Continue to Stripe</span></button>
        <p className="soft sm" style={{ marginTop: 12, textAlign: 'center' }}><button type="button" className="linkbtn" onClick={useAnother}>Not in the list? Use another way.</button></p>
      </div>
    </dialog>
  );
}

/** The solver's Stripe line. Its messages go to the page's note under the white box, never between rows. */
export function StripeRow({ pay, setPay, onNote }) {
  const [country, setCountry] = useState('US');
  const [connecting, setConnecting] = useState(false);
  const { call, leave, message } = usePayCall(setPay);
  useEffect(() => {
    if (pay.set_up && pay.solver?.connected && !pay.solver.ready) call('/api/me/stripe/read');
  // Once, on arrival.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { onNote?.(message); }, [message]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!pay.set_up || pay.stripe_set_up === false) {
    return <div className="ln" id="stripe"><span className="ic stripe"><StripeMark size={18} /></span><div><div className="b">Stripe</div><div className="soft sm">Not set up on this board yet.</div></div></div>;
  }
  const { connected, ready } = pay.solver;
  const disconnect = () => call('/api/me/stripe/disconnect', {});
  return (
    <>
      <div className="ln" id="stripe">
        <span className="ic stripe"><StripeMark size={18} /></span>
        <div><div className="b">Stripe</div><div className="soft sm">{connected && !ready ? 'Not ready yet.' : 'Your bank account'}</div></div>
        <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
          {ready ? <><span className="chip green"><svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>Connected</span><MoreMenu name="Stripe" onDisconnect={disconnect} /></> : null}
          {!ready && connected ? <button type="button" className="btn s" onClick={() => leave('/api/me/stripe/connect', { country })}><span>Continue on Stripe</span></button> : null}
          {!ready && !connected ? <button type="button" className="btn s" onClick={() => setConnecting(true)}><span>Connect</span></button> : null}
        </span>
      </div>
      {connecting ? <ConnectWindow country={country} setCountry={setCountry} onClose={() => setConnecting(false)} onContinue={() => leave('/api/me/stripe/connect', { country })} /> : null}
    </>
  );
}
