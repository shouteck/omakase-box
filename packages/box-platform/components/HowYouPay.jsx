'use client';
// How you pay, as drawn in pay-several-pick-8.html: one saved card (or "Add card" while none is saved), automatic payment,
// and the maximum per bounty. Automatic payment is Stripe only; PayPal is never automatic, so it has no card here.
// data-saved on the wallet is "" none or "1" card.
import { useEffect, useRef, useState } from 'react';
import { timedFetch } from './timedFetch.js';
import { usePayCall } from './usePayCall.js';

const FIELD = /^\d+$/;
const MAX = 100000;

/** What Stripe's page sends back in the address: a card's session. */
function backFrom() {
  const card = new URLSearchParams(window.location.search).get('card');
  return card ? { path: '/api/me/card', body: { session: card } } : null;
}

const Icon = ({ size = 18, children }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
const PlusIcon = () => <Icon size={14}><path d="M5 12h14" /><path d="M12 5v14" /></Icon>;
export const StripeMark = ({ size = 30 }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z" /></svg>;
export const PayPalMark = ({ size = 30 }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M15.607 4.653H8.941L6.645 19.251H1.82L4.862 0h7.995c3.754 0 6.375 2.294 6.473 5.513-.648-.478-2.105-.86-3.722-.86m6.57 5.546c0 3.41-3.01 6.853-6.958 6.853h-2.493L11.595 24H6.74l1.845-11.538h3.592c4.208 0 7.346-3.634 7.153-6.949a5.24 5.24 0 0 1 2.848 4.686M9.653 5.546h6.408c.907 0 1.942.222 2.363.541-.195 2.741-2.655 5.483-6.441 5.483H8.714Z" /></svg>;

/** The removal window as drawn (rm-last, rm-one): the name, what it changes, then Remove or Keep. */
function RemoveWindow({ body, onClose, onRemove }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label="Remove your card?" className="m-auto p-0 bg-transparent border-0 w-[calc(100%-24px)] max-w-[432px] backdrop:bg-black/35">
      <div className="win pay">
        <div style={{ display: 'flex', alignItems: 'center' }}><span className="b">Remove your card?</span><button type="button" aria-label="Close" className="r soft" onClick={onClose} style={{ background: 'none', border: 0, cursor: 'pointer' }}>✕</button></div>
        {body ? <p className="soft" style={{ margin: '8px 0 20px' }}>{body}</p> : <div style={{ height: 20 }} />}
        <button type="button" className="btn w" style={{ background: 'var(--bad)', color: '#fff' }} onClick={onRemove}><span>Remove</span></button>
        <button type="button" className="btn line w" style={{ marginTop: 8 }} onClick={onClose}><span>Keep</span></button>
      </div>
    </dialog>
  );
}

/** The automatic payment words under its title, as the drawing's pays(). */
export function switchWords(card, on) {
  if (!card) return 'Add a card first.';
  if (!on) return 'You pay each time.';
  return 'To solvers who take Stripe.';
}

/** "visa ending 4242" as the brand's word and the last four digits; anything else has no brand to show. */
export function labelOf(label) {
  const match = typeof label === 'string' ? label.match(/^([a-z ]{1,20}) ending (\d{4})$/) : null;
  if (!match) return { brand: null, last4: null };
  return { brand: match[1].charAt(0).toUpperCase() + match[1].slice(1), last4: match[2] };
}

export default function HowYouPay({ pay, setPay, onCard }) {
  const { call, message } = usePayCall(setPay);
  // The return from Stripe's page, read once when the page opens; the answer is the wallet again.
  const [back, setBack] = useState(() => (typeof window === 'undefined' ? null : backFrom()));
  const [error, setError] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [draft, setDraft] = useState(null);
  const [flash, setFlash] = useState(false);
  const field = useRef(null);
  const done = useRef(false);
  const timer = useRef(null);

  /** Stripe's page sent the owner back with a saved card. The maximum in force is kept on the server; nothing is asked. */
  const finish = async returned => {
    setError(null);
    try {
      const response = await timedFetch(returned.path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(returned.body) });
      const answer = await response.json();
      if (response.ok) {
        if (answer.pay) setPay(answer.pay);
        window.history.replaceState(null, '', '/me/#pay');
      } else {
        setError(answer.detail);
      }
    } catch {
      setError('No answer. Reload the page to see if it was saved.');
    }
    setBack(null);
  };
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    if (back !== null) finish(back);
  // Once, on arrival.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!pay.set_up) return <p className="soft">Automatic payment is not available yet.</p>;
  if (back !== null) return <p className="soft" role="status">Saving…</p>;

  const { state, maximum } = pay.automatic;
  const card = pay.card !== null && pay.card !== undefined;
  const on = state === 'on';
  // The field shows the saved number unless the owner is typing; nothing leaves it empty.
  const shown = draft ?? String(maximum);
  const number = Number(shown);
  const valid = FIELD.test(shown) && number >= 1 && number <= MAX;
  const changed = shown !== String(maximum);
  const { brand, last4 } = labelOf(pay.card);
  // Add and Replace are the one action in MeView, shared with the payment card.
  const cardAdd = pay.stripe_set_up === false ? null : onCard;

  const saveMaximum = async event => {
    event.preventDefault();
    if (!valid) return;
    const answer = await call('/api/me/payment-settings', { maximum: number }, 'PATCH');
    if (answer === null) return;
    setDraft(null);
    field.current?.focus();
    setFlash(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFlash(false), 1000);
  };
  const typed = event => setDraft(event.target.value.replace(/\D/g, '').replace(/^0+/, ''));
  const remove = async () => {
    const gone = await call('/api/me/card', undefined, 'DELETE');
    if (gone !== null) setRemoving(false);
  };

  const cardFace = (
    <>
      <div className="t"><span className="chipx" /><span><StripeMark /></span></div>
      <div><div className="n">{last4 ? `•••• ${last4}` : 'Your card'}</div><div style={{ fontSize: 13, opacity: 0.75, marginTop: 4 }}>{brand ? `${brand}, saved with Stripe` : 'Saved with Stripe'}</div></div>
    </>
  );

  return (
    <div className="wal" data-saved={card ? '1' : ''} data-wallet>
      <div>
        <div className="stack" data-stack>
          {card ? (
            <div className="cc" data-card="1">{cardFace}</div>
          ) : cardAdd ? (
            <div className="fan">
              <button type="button" className="fc2 a" data-save="1" onClick={cardAdd}><span className="h"><span>Add card</span><em><PlusIcon /></em></span><span className="big3"><StripeMark size={128} /></span></button>
            </div>
          ) : null}
        </div>
        {card ? (
          <div className="under">
            <button type="button" className="btn s line" onClick={onCard}><span>Replace</span></button>
            <button type="button" className="btn s line" data-rm onClick={() => setRemoving(true)}>Remove</button>
          </div>
        ) : null}
      </div>
      <div className="ctl">
        <div>
          <span className="ic"><Icon size={18}><path d="M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z" /></Icon></span>
          <div className="m"><div className="b">Automatic payment</div><div className="soft sm" data-togtext>{switchWords(card, on)}</div></div>
          <button type="button" className={`tog${on ? '' : ' off'}`} role="switch" aria-checked={on} aria-label="Automatic payment" data-tog disabled={!card}
            onClick={() => call('/api/me/payment-settings', on ? { automatic: false } : { automatic: true, maximum }, 'PATCH')} />
        </div>
        <div>
          <span className="ic"><Icon size={18}><path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></Icon></span>
          <div className="m"><div className="b">Maximum per bounty</div><div className="soft sm">{flash ? 'Saved' : 'Above this, not listed.'}</div></div>
          <form className="mx" data-mx onSubmit={saveMaximum}>
            <label>
              <span>$</span>
              <input ref={field} data-max inputMode="numeric" maxLength={6} value={shown} onChange={typed} aria-label="Maximum per bounty, in dollars"
                style={{ width: `${Math.max(2, shown.length)}ch` }}
                onFocus={event => event.target.select()}
                onBlur={() => { if (draft === '') setDraft(null); }}
                onKeyDown={event => { if (event.key === 'Escape') { setDraft(null); event.currentTarget.blur(); } }} />
            </label>
            <button type="submit" className="btn s" hidden={!changed || !valid}><span>Save</span></button>
          </form>
          {!valid && shown !== '' ? <p className="soft sm" role="alert">Whole dollars, from 1.</p> : null}
        </div>
      </div>
      {message || error ? <p role="status" className="mt-3" style={{ gridColumn: '1 / -1' }}>{error ?? message}</p> : null}
      {removing ? <RemoveWindow body={on ? 'Automatic payment stops.' : ''} onClose={() => setRemoving(false)} onRemove={remove} /> : null}
    </div>
  );
}
