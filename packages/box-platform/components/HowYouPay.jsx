'use client';
// How you pay (4c(iii), as drawn in design/you.html): the saved card and PayPal as one stack, automatic payment, the
// maximum per bounty, and which one is used first when both are saved. It replaces the Automatic payment block.
// data-saved on the wallet is the drawing's: "" none, "1" Stripe, "2" PayPal, "12" both.
import { useEffect, useRef, useState } from 'react';
import { usePayCall } from './usePayCall.js';

const FIELD = /^\d+$/;
const MAX = 100000;

/** What each provider's page sends back in the address: a card's session, or PayPal's approved setup. */
function backFrom() {
  const query = new URLSearchParams(window.location.search);
  const card = query.get('card');
  if (card) return { path: '/api/me/card/saved', body: { session: card } };
  const token = query.get('approval_token_id') ?? query.get('approval_token') ?? query.get('setup_token') ?? query.get('token');
  return token ? { path: '/api/me/paypal/vault/saved', body: { setup_token: token } } : null;
}

const Icon = ({ size = 18, children }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
const PlusIcon = () => <Icon size={14}><path d="M5 12h14" /><path d="M12 5v14" /></Icon>;
const StripeMark = () => <svg className="i" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z" /></svg>;
const PayPalMark = () => <svg className="i" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M15.607 4.653H8.941L6.645 19.251H1.82L4.862 0h7.995c3.754 0 6.375 2.294 6.473 5.513-.648-.478-2.105-.86-3.722-.86m6.57 5.546c0 3.41-3.01 6.853-6.958 6.853h-2.493L11.595 24H6.74l1.845-11.538h3.592c4.208 0 7.346-3.634 7.153-6.949a5.24 5.24 0 0 1 2.848 4.686M9.653 5.546h6.408c.907 0 1.942.222 2.363.541-.195 2.741-2.655 5.483-6.441 5.483H8.714Z" /></svg>;

/** The removal window as drawn (rm-last, rm-one): the name, what it changes, then Remove or Keep. */
function RemoveWindow({ name, body, onClose, onRemove }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={`Remove ${name}?`} className="m-auto p-0 bg-transparent border-0 w-[calc(100%-24px)] max-w-[432px] backdrop:bg-black/35">
      <div className="win pay">
        <div style={{ display: 'flex', alignItems: 'center' }}><span className="b">Remove {name}?</span><button type="button" aria-label="Close" className="r soft" onClick={onClose} style={{ background: 'none', border: 0, cursor: 'pointer' }}>✕</button></div>
        {body ? <p className="soft" style={{ margin: '8px 0 20px' }}>{body}</p> : <div style={{ height: 20 }} />}
        <button type="button" className="btn w" style={{ background: 'var(--bad)', color: '#fff' }} onClick={onRemove}><span>Remove</span></button>
        <button type="button" className="btn line w" style={{ marginTop: 8 }} onClick={onClose}><span>Keep</span></button>
      </div>
    </dialog>
  );
}

/** The automatic payment words, as the drawing's pays(). */
export function switchWords(saved, on) {
  if (saved === 'none') return 'Add a way to pay first.';
  if (!on) return 'You pay each time.';
  if (saved === 'both') return 'To solvers who take Stripe or PayPal.';
  return saved === 'card' ? 'Only to solvers who take Stripe.' : 'Only to solvers who take PayPal.';
}

export default function HowYouPay({ pay, setPay }) {
  const { call, leave, message } = usePayCall(setPay);
  const [back, setBack] = useState(null);
  const [asks, setAsks] = useState(false);
  const [error, setError] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [draft, setDraft] = useState(null);
  const [flash, setFlash] = useState(false);
  const field = useRef(null);
  const done = useRef(false);
  const timer = useRef(null);

  /** A method is saved; the board asks for the maximum only when it has none yet. */
  const finish = async (returned, maximum) => {
    setError(null);
    try {
      const response = await fetch(returned.path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...returned.body, ...(maximum === undefined ? {} : { maximum }) }) });
      const answer = await response.json();
      if (response.ok) { window.location.href = '/setup/finish/'; return; }
      if (answer.needs_maximum) { setAsks(true); if (maximum !== undefined) setError(answer.error); return; }
      setBack(null);
      setError(answer.error);
    } catch {
      setError('The board could not be reached. Nothing was saved. Next: try again.');
    }
  };
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const returned = backFrom();
    if (returned === null) return;
    setBack(returned);
    finish(returned);
  // Once, on arrival.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!pay.set_up) return <p className="soft">Automatic payment is not set up on this board yet.</p>;
  const { state, maximum } = pay.automatic;
  const saved = pay.card && pay.saved_paypal ? 'both' : pay.card ? 'card' : pay.saved_paypal ? 'paypal' : 'none';
  const code = { none: '', card: '1', paypal: '2', both: '12' }[saved];
  const on = state === 'on';
  // The front card is the only saved method, or the default rail when both are saved.
  const front = saved === 'paypal' ? '2' : saved === 'card' ? '1' : pay.rail_choice?.account_rail === 'paypal' ? '2' : '1';
  const shown = draft ?? String(maximum ?? '');
  const number = Number(shown);
  const valid = FIELD.test(shown) && number >= 1 && number <= MAX;
  const changed = shown !== String(maximum ?? '');

  if (back !== null) {
    return (
      <div data-automatic="last-step" className="border border-line rounded-2xl p-5">
        {asks ? <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); if (valid) finish(back, number); }}>
          <p>{back.path === '/api/me/card/saved' ? 'Your card is ready.' : 'PayPal is ready.'} One thing left, and automatic payment is on.</p>
          <p className="text-sm text-soft">Bounties above this are not listed.</p>
          <label className="font-medium" htmlFor="maximum">Maximum per bounty</label>
          <input id="maximum" className="border border-line rounded-xl px-3 py-2 max-w-[10rem]" inputMode="numeric" value={shown} onChange={event => setDraft(event.target.value)} />
          {valid ? null : <p className="text-sm text-soft">Whole dollars, from 1.</p>}
          <button type="submit" className="btn s w-fit" disabled={!valid}><span>Save and turn on</span></button>
        </form> : <p>Saving…</p>}
        {error ? <p role="status" className="mt-3">{error}</p> : null}
      </div>
    );
  }

  const cardAdd = pay.stripe_set_up === false ? null : () => leave('/api/me/card');
  const paypalAdd = pay.paypal_set_up ? () => leave('/api/me/paypal/vault') : null;
  const missing = pay.card ? (pay.saved_paypal ? null : 'paypal') : 'card';
  const saveMaximum = async event => {
    event.preventDefault();
    if (!valid) return;
    const answer = await call('/api/me/pay', { maximum: number });
    if (answer === null) return;
    setDraft(null);
    field.current?.focus();
    setFlash(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFlash(false), 1000);
  };
  const others = front === '1' ? 'PayPal' : 'Stripe';
  const names = { 1: 'Stripe', 2: 'PayPal' };
  const remove = async () => {
    const gone = removing === 'paypal' ? await call('/api/me/paypal/vault/remove') : await call('/api/me/pay', { remove_card: true });
    if (gone !== null) setRemoving(null);
  };

  return (
    <div className="wal" data-saved={code} data-wallet>
      <div>
        <div className={`stack${saved === 'both' ? ' both' : ''}`} data-stack>
          {missing === null ? null : (
            <button type="button" className="slot nobk" data-add onClick={() => (missing === 'paypal' ? paypalAdd : cardAdd)?.()} disabled={missing === 'paypal' ? !paypalAdd : !cardAdd}>
              <span>No backup</span>
              <b><PlusIcon /><span>{missing === 'paypal' ? 'Add PayPal' : 'Add Stripe'}</span></b>
            </button>
          )}
          {saved === 'none' ? (
            <div className="fan">
              {cardAdd ? <button type="button" className="fc2 a" onClick={cardAdd}><span className="h"><StripeMark />Add Stripe<em><PlusIcon /></em></span></button> : null}
              {paypalAdd ? <button type="button" className="fc2 b" onClick={paypalAdd}><span className="h"><PayPalMark />Add PayPal<em><PlusIcon /></em></span></button> : null}
            </div>
          ) : null}
          {pay.card ? (
            <div className={`cc${front !== '1' ? ' back' : ''}`} data-card="1">
              <div className="t"><span className="chipx" /><span className="bk">Backup</span><span><StripeMark /></span></div>
              <div><div className="n">•••• {(pay.card.match(/(\d{4})\D*$/) ?? [null, pay.card])[1]}</div><div style={{ fontSize: 13, opacity: 0.75, marginTop: 4 }}>Saved with Stripe</div></div>
            </div>
          ) : null}
          {pay.saved_paypal ? (
            <div className={`cc pal${front !== '2' ? ' back' : ''}`} data-card="2">
              <div className="t"><span className="chipx" /><span className="bk">Backup</span><span><PayPalMark /></span></div>
              <div><div className="n">Your PayPal</div><div style={{ fontSize: 13, opacity: 0.75, marginTop: 4 }}>Saved with PayPal</div></div>
            </div>
          ) : null}
        </div>
        <div className="under">
          {saved === 'none' ? null : <button type="button" className="btn s line" onClick={() => leave(front === '2' ? '/api/me/paypal/vault' : '/api/me/card')}><span>Replace</span></button>}
          {saved === 'none' ? null : <button type="button" className="btn s line" data-rm onClick={() => setRemoving(front === '2' ? 'paypal' : 'card')}>Remove</button>}
        </div>
      </div>
      <div className="ctl">
        <div>
          <span className="ic"><Icon size={18}><path d="M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z" /></Icon></span>
          <div className="m"><div className="b">Automatic payment</div><div className="soft sm" data-togtext>{switchWords(saved, on)}</div></div>
          <button type="button" className={`tog${on ? '' : ' off'}`} role="switch" aria-checked={on} aria-label="Automatic payment" data-tog disabled={saved === 'none'}
            onClick={() => call('/api/me/pay', on ? { automatic: false } : { automatic: true, maximum: maximum ?? 1 })} />
        </div>
        <div>
          <span className="ic"><Icon size={18}><path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></Icon></span>
          <div className="m"><div className="b">Maximum per bounty</div><div className="soft sm">{flash ? 'Saved' : 'Above this, not listed.'}</div></div>
          <form className="mx" data-mx onSubmit={saveMaximum}>
            <label>
              <span>$</span>
              <input ref={field} data-max inputMode="numeric" maxLength={6} value={shown} onChange={event => setDraft(event.target.value)} aria-label="Maximum per bounty, in dollars" />
            </label>
            <button type="submit" className="btn s" hidden={!changed || !valid}><span>Save</span></button>
          </form>
          {!valid && shown !== '' ? <p className="soft sm" role="alert">Whole dollars, from 1.</p> : null}
        </div>
        {saved === 'both' ? (
          <div className="pw">
            <span className="ic"><Icon size={18}><rect width="20" height="14" x="2" y="5" rx="2" /><line x1="2" x2="22" y1="10" y2="10" /><path d="M6 14h2" /></Icon></span>
            <div className="m"><div className="b">Pay with</div><div className="soft sm" data-pwt>{`${others} if the solver can’t take ${names[front]}.`}</div></div>
            <div className="seg">
              <button type="button" data-pw="1" className={front === '1' ? 'on' : ''} onClick={() => call('/api/me/payment-rail', { rail: 'stripe', fallback: pay.rail_choice?.fallback ?? true })}><span>Stripe</span></button>
              <button type="button" data-pw="2" className={front === '2' ? 'on' : ''} onClick={() => call('/api/me/payment-rail', { rail: 'paypal', fallback: pay.rail_choice?.fallback ?? true })}><span>PayPal</span></button>
            </div>
          </div>
        ) : null}
      </div>
      {message || error ? <p role="status" className="mt-3" style={{ gridColumn: '1 / -1' }}>{error ?? message}</p> : null}
      {removing === null ? null : <RemoveWindow name={names[removing === 'paypal' ? 2 : 1]} body={saved === 'both' ? `${removing === 'paypal' ? 'Stripe' : 'PayPal'} is used instead.` : (on ? 'Automatic payment stops.' : '')} onClose={() => setRemoving(null)} onRemove={remove} />}
    </div>
  );
}
