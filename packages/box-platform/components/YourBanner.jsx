'use client';
// The banner at the top of the owner's Your page (4c(ii), as drawn in design/you*.html): the oldest payment due, or nothing. Its second line says what stops or changes the payment; the one
// button is the next step. A charge that is running has no button, so nobody pays twice. The window opens on the bounty's
// page (#pay), as before.
import { useEffect, useState } from 'react';
import { Avatar } from './icons.jsx';

const Button = ({ href, line, children }) => <a className={`btn${line ? ' line' : ''}`} href={href}><span>{children}</span></a>;
const CONFIRM_STRIPE = ['owner-paying', 'owner-must-authenticate'];

/** What the oldest payment due needs now: running (no button), the bank's confirmation (one button), a declined card or
    PayPal (its own words: an old PayPal payment, begun before automatic payment became Stripe only), or else the automatic-payment line from the saved card. */
export function stateOf(first, view, pay) {
  const charge = view?.payment?.charge ?? null;
  const viaPayPal = charge?.provider === 'paypal' || (charge?.words ?? '').includes('PayPal');
  if (first.needs === 'coming' || charge?.state === 'charging') return { running: true, text: 'Payment on its way.' };
  if (view?.paypal_action_url) return { text: null, confirm: { href: view.paypal_action_url, label: 'Continue on PayPal' } };
  if (charge && CONFIRM_STRIPE.includes(charge.state)) return { text: null, confirm: { href: `/b/${first.id}/#pay`, label: 'Finish on Stripe' } };
  if (first.card_failed) return viaPayPal ? { text: 'PayPal declined it.' } : { text: 'Your card was declined.', replace: 'Replace card' };
  const automatic = pay?.automatic;
  if (automatic?.state !== 'on') return { text: null };
  if (automatic.maximum != null && first.reward > automatic.maximum) return { text: 'Not automatic: above your maximum.' };
  const payee = view?.payees?.[0];
  if (!payee) return { text: null };
  const who = first.merged;
  if (Boolean(pay.card) && payee.can_pay === false) return { text: `Not automatic: ${who} can’t take Stripe.` };
  return { text: null };
}

export default function YourBanner({ me }) {
  const list = me.bounties.list;
  const due = list.filter(b => b.stage === 'due').sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const first = due[0] ?? null;
  const [view, setView] = useState(null);
  useEffect(() => {
    setView(null);
    if (first === null) return;
    fetch(`/api/b/${encodeURIComponent(first.id)}/payment`).then(response => response.ok ? response.json() : null).then(answer => setView(answer)).catch(() => setView(null));
  }, [first?.id]);
  if (first === null) return null;

  const who = first.merged ?? null;
  const more = due.length > 1 ? `${due.length - 1} more ${due.length - 1 === 1 ? 'payment' : 'payments'} due below.` : null;
  const state = more === null ? stateOf(first, view, me.pay) : { text: more };
  return (
    <div className="act night" data-banner="due">
      {who ? <Avatar name={who} className="av" /> : null}
      <div className="m">
        <div className="soft">{who ? `You owe ${who}` : 'You owe one solver'}</div>
        <div className="a">${first.reward}</div>
        <div className="soft sm">{first.title}{state.text ? <span data-line style={{ display: 'block' }}>{state.text}</span> : null}</div>
      </div>
      {state.running ? null : (
        <div className="bs">
          {state.confirm ? <Button href={state.confirm.href}>{state.confirm.label}</Button> : <Button href={`/b/${first.id}/#pay`}>{who ? `Pay $${first.reward}` : 'Choose'}</Button>}
          {state.replace && !state.confirm ? <Button href="#pay" line>{state.replace}</Button> : null}
        </div>
      )}
    </div>
  );
}
