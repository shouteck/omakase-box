'use client';
// The solver's Stripe line under "Straight to your account" (4d(i), as design/solver.html). Connected shows a plain "…"
// that offers Disconnect; Disconnect asks first, as the drawing's window does (dc-stripe). Connect asks the country in a
// small window first, then goes to Stripe.
import { useEffect, useRef, useState } from 'react';
import { countryName, STRIPE_COUNTRIES } from '../src/stripe-countries.ts';
import { StripeMark } from './HowYouPay.jsx';
import { usePayCall } from './usePayCall.js';

const WINDOW = { background: 'none', border: 0, cursor: 'pointer' };

// While Stripe is checking: 3 seconds after each answer, for at most a minute from the page's load; after that only when the page is shown again.
const CHECK_EVERY_MS = 3000;
const CHECK_FOR_MS = 60000;

/** The small spinner. SMIL, not CSS: the site stops CSS animations for reduced motion, and this keeps turning. */
const Spinner = () => (
  <svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round">
    <path d="M12 3a9 9 0 0 1 9 9"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite" /></path>
  </svg>
);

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
      {asking ? <DisconnectWindow name={name} body="Nobody can pay you there until you connect it again." onClose={() => setAsking(false)} onDisconnect={async () => { await onDisconnect(); setAsking(false); setOpen(false); }} /> : null}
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
  const solver = pay.solver ?? {};
  const checking = Boolean(pay.set_up && solver.connected && !solver.ready && solver.needs !== true);
  const loaded = useRef(Date.now());
  const busy = useRef(false);
  // Asks Stripe, one request at a time, while the row is checking. Stops at ready or needs, and when the page is left.
  useEffect(() => {
    if (!checking) return undefined;
    let alive = true;
    let timer = null;
    const ask = async () => {
      if (busy.current || !alive) return;
      busy.current = true;
      try { await call('/api/me/stripe/read'); } finally { busy.current = false; }
      if (alive && Date.now() - loaded.current < CHECK_FOR_MS) timer = setTimeout(ask, CHECK_EVERY_MS);
    };
    const shown = () => { if (document.visibilityState === 'visible' && Date.now() - loaded.current >= CHECK_FOR_MS) ask(); };
    ask();
    document.addEventListener('visibilitychange', shown);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', shown); };
  // The page's own call is stable for this row; only the checking state starts or stops the asking.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checking]);
  useEffect(() => { onNote?.(message); }, [message]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!pay.set_up || pay.stripe_set_up === false) {
    return <div className="ln" id="stripe"><span className="ic stripe"><StripeMark size={18} /></span><div><div className="b">Stripe</div><div className="soft sm">Not available yet.</div></div></div>;
  }
  const { connected, ready, needs } = pay.solver;
  const stripeLine = !connected || ready ? 'Your bank account' : needs === true ? 'Stripe needs a few more details.' : 'Stripe is checking your details.';
  const disconnect = () => call('/api/me/stripe/disconnect', {});
  return (
    <>
      <div className="ln" id="stripe">
        <span className="ic stripe"><StripeMark size={18} /></span>
        <div><div className="b">Stripe</div><div className="soft sm">{stripeLine}</div></div>
        <span className="r" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
          {ready ? <><span className="chip green"><svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>Connected</span><MoreMenu name="Stripe" onDisconnect={disconnect} /></> : null}
          {!ready && connected && needs === true ? <button type="button" className="btn s" onClick={() => leave('/api/me/stripe/connect', { country })}><span>Continue on Stripe</span></button> : null}
          {checking ? <span className="chip"><Spinner />Checking</span> : null}
          {!ready && !connected ? <button type="button" className="btn s" onClick={() => setConnecting(true)}><span>Connect</span></button> : null}
        </span>
      </div>
      {connecting ? <ConnectWindow country={country} setCountry={setCountry} onClose={() => setConnecting(false)} onContinue={() => leave('/api/me/stripe/connect', { country })} /> : null}
    </>
  );
}
