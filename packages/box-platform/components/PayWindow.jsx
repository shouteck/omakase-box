'use client';
// The payment window (PF31): one place an owner pays a solver, opened from the bounty page or Your page, at the bounty's
// own address with #pay. The amount and whom first (Apple's payment sheet), then the ways this person can be paid, one
// click before by hand. "I've paid" records a payment made outside the board; a provider records its own payment.
// Closing records nothing. It reads and calls the same routes the bounty page always used; it decides nothing itself.
import { useEffect, useRef, useState } from 'react';
import { LABELS } from './Methods.jsx';

/** One way to be paid by hand, as approved: its name, then the address short and whole (no scheme), opening outside. */
function WayRow({ method }) {
  const name = method.chain ? `${LABELS[method.kind]} (${method.chain})` : LABELS[method.kind];
  return (
    <li data-way className="flex flex-col gap-0.5">
      <span>{name}</span>
      {/* 4b: a link is opened with "Open", an address is copied with "Copy". */}
      {method.link
        ? <span className="flex items-center gap-3"><span className="break-all text-soft">{method.value.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '')}</span><a href={method.value} rel="nofollow noopener noreferrer" target="_blank" className="ml-auto text-sm underline">Open</a></span>
        : <span className="flex items-center gap-3"><span className="break-all text-soft">{method.value}</span><CopyButton text={method.value} label="Copy" className="ml-auto text-sm underline" /></span>}
    </li>
  );
}
import { fmtDate } from './ui.jsx';
import CopyButton from './CopyButton.jsx';

const Big = ({ amount, line }) => (
  <div className="text-center pt-1.5">
    <p className="text-[2.5rem] leading-[2.875rem] font-medium tracking-[-0.03em] tabular-nums">${amount}</p>
    <p className="text-soft">{line}</p>
  </div>
);
const Way = ({ label, children }) => (
  <div className="border border-line rounded-2xl p-4 flex flex-col gap-3">
    <p className="text-sm font-medium text-soft uppercase tracking-[0.06em]">{label}</p>
    {children}
  </div>
);
const Wide = ({ quiet = false, onClick, children, disabled = false }) => (
  <button type="button" onClick={onClick} disabled={disabled} data-window-action
    className={`w-full rounded-full px-5 py-2.5 font-medium disabled:opacity-60 ${quiet ? 'bg-card text-ink border border-line' : 'bg-button text-button-ink'}`}>{children}</button>
);
const Done = ({ title, children }) => (
  <div className="text-center flex flex-col items-center gap-1.5 py-2.5" role="status">
    <span aria-hidden="true" className="size-11 rounded-full flex items-center justify-center text-xl" style={{ background: 'var(--color-ok-bg)', color: 'var(--color-ok)' }}>✓</span>
    <p className="text-[1.5rem] leading-[1.875rem] font-medium">{title}</p>
    <p className="text-soft">{children}</p>
  </div>
);

/** What the window shows, from the payment answer and the person chosen: one state, never a pile of flags. */
export function windowState(view, chosen) {
  if (view === null) return { kind: 'reading' };
  if (view.role === 'owner' && view.recorded === null && view.paypal_action_url) return { kind: 'paypal-action' };
  // PF32: a listed bounty has nothing owed, and its owner still chooses whom to pay from its linked pull requests.
  const chooses = view.payment.state === 'owner-chooses' && view.payees.length > 0;
  if (view.role !== 'owner' || (view.payment.owed === null && !chooses)) return { kind: 'nothing' };
  if (view.recorded !== null) return { kind: 'done' };
  const payee = view.payee ?? chosen;
  if (payee === null || payee === undefined) return { kind: 'choose' };
  const person = view.payees.find(entry => entry.login === payee);
  return { kind: 'pay', person: person ?? { login: payee, methods: [], next: null } };
}

// The words when a provider's window did not open (design: pay-error). Nothing was charged in either case.
const WORDS = { 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five' };
const providerError = path => (path === 'pay-paypal' ? "PayPal didn't open. Nothing was charged." : "Stripe didn't open. Nothing was charged.");

export default function PayWindow({ id, open, onClose, onChange }) {
  const ref = useRef(null);
  const [view, setView] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [pickedAmount, setPickedAmount] = useState(null);
  const [showHow, setShowHow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setError(null);
    fetch(`/api/b/${encodeURIComponent(id)}/payment`).then(response => response.ok ? response.json() : null).then(setView).catch(() => setError('The board could not be reached. Nothing changed. Next: try again.'));
  }, [open, id]);

  const recordPaid = async to => {
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(id)}/paid`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to }) });
      const answer = await response.json();
      // 4b: a mark closes the window; the page shows the marked state.
      if (response.ok) { onChange?.(answer); close(); } else setError("Couldn't mark it. Try again.");
    } catch {
      setError("Couldn't mark it. Try again.");
    } finally { setBusy(false); }
  };
  const toProvider = async (path, to, reward) => {
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(id)}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, reward }) });
      const body = await response.json();
      if (!response.ok) setError(providerError(path));
      else if (body.url) window.location.href = body.url;
      else window.location.reload();
    } catch {
      setError(providerError(path));
    } finally { setBusy(false); }
  };

  const state = windowState(view, chosen);
  const owed = view?.payment.owed;
  const amount = owed?.amount ?? view?.amount;
  const listed = view?.source === 'listed';
  const recorded = view?.payment.recorded_paid;
  const title = state.kind === 'choose' ? `Who gets the $${amount}?` : state.kind === 'pay' ? `Pay ${state.person.login}` : state.kind === 'done' && recorded ? `Pay ${recorded.chosen_by_owner_from ? view.payee : owed?.to ?? view.payee}` : 'Pay';
  const close = () => { setChosen(null); setPickedAmount(null); setShowHow(false); onClose(); };

  let body = null;
  if (state.kind === 'reading') body = <p className="text-soft" aria-live="polite">Reading the board.</p>;
  else if (state.kind === 'nothing') body = <p>{view.payment.note ?? 'Nothing is owed on this bounty.'}</p>;
  else if (state.kind === 'done') {
    const provider = recorded.source === 'stripe' || recorded.source === 'paypal';
    body = provider
      ? <><Done title={`Paid $${recorded.amount ?? amount} to ${view.payee}`}>{recorded.by} confirmed it. This bounty and your record show it now; {view.payee} sees it on their page.</Done><Wide quiet onClick={close}>Done</Wide></>
      : <><Done title={`Recorded: you paid ${view.payee} $${recorded.amount ?? amount}`}>Your word, shown on this bounty since {fmtDate(recorded.at)}. {view.payee} can confirm it was received. Recorded by mistake? Withdraw it under Payment details.</Done><Wide quiet onClick={close}>Done</Wide></>;
  } else if (state.kind === 'paypal-action') {
    body = <><Big amount={amount} line="PayPal needs the owner to finish this payment." /><a href={view.paypal_action_url} rel="noopener noreferrer" target="_blank" className="w-full rounded-full px-5 py-2.5 font-medium bg-button text-button-ink text-center">Continue on PayPal ↗</a><p className="text-sm text-soft">The existing order is recorded when PayPal confirms payment. No second payment is started.</p></>;
  } else if (state.kind === 'choose') {
    // 4b: a tap on a person goes straight on; no radio and no Continue.
    body = (
      <>
        <p className="soft text-sm">{listed ? 'One is paid.' : `${WORDS[view.payees.length] ?? view.payees.length} solutions were merged. One is paid.`}</p>
        <div role="group" aria-label="Whom you are paying" className="border border-line rounded-2xl px-4 divide-y divide-line">
          {view.payees.map(payee => (
            <button key={payee.login} type="button" onClick={() => setChosen(payee.login)} className="w-full flex items-center gap-3 py-3 text-left">
              <span className="flex-1 min-w-0"><span className="block font-medium">{payee.login}</span><span className="block text-sm text-soft">Solution #{payee.number}, {payee.state === 'merged' ? 'merged' : payee.state === 'closed' ? 'closed' : 'open'}</span></span>
              <span aria-hidden="true" className="text-soft">→</span>
            </button>
          ))}
        </div>
      </>
    );
  } else {
    const { person } = state;
    const stripeOk = view.payee !== null ? view.can_pay : person.can_pay === true;
    const paypalOk = view.payee !== null ? view.can_pay_paypal : person.can_pay_paypal === true;
    const oneClick = stripeOk || paypalOk;
    // PF63 / 4b: when the issue says another reward than the one promised, the owner picks which one is paid; the big amount,
    // the buttons and the record all use the picked one.
    const changed = view.reward_changed;
    const sendAmount = changed ? (pickedAmount ?? changed.promised) : amount;
    const to = view.payee === null ? person.login : undefined;
    const pullNumber = person.number ?? view.payees.find(entry => entry.login === person.login)?.number;
    const byHandNames = person.methods.map(method => LABELS[method.kind]).join(' or ');
    const byHandWays = person.methods.length > 0 ? (
      <Way label={`By hand, ${person.methods.length === 1 ? 'a way' : 'ways'} ${person.login} listed`}>
        {/* 4b: at most two ways in the first window, then "and more". */}
        <ul className="flex flex-col gap-3">{person.methods.slice(0, 2).map((method, i) => <WayRow key={i} method={method} />)}</ul>
        {person.methods.length > 2 ? <p className="text-sm text-soft">and more</p> : null}
        <p className="text-sm text-soft">You pay outside the board, then record it here or have your agent comment omakase paid &lt;id&gt; $&lt;amount&gt; to @&lt;solver&gt; on the GitHub issue. It is your word, not provider-verified.</p>
      </Way>
    ) : null;
    body = (
      <>
        {changed ? <p className="soft text-sm text-center">The reward was changed. Pay which?</p> : null}
        <Big amount={sendAmount} line={`to ${person.login}${pullNumber ? ` · pull request #${pullNumber}${listed ? ` (${person.state === 'merged' ? 'merged' : 'not merged'})` : `, merged ${fmtDate(owed.since)}`}` : ''}`} />
        {error && state.kind === 'pay' ? <p role="alert" className="text-center">{error}</p> : null}
        {changed ? (
          <div role="group" aria-label="Which reward to pay" data-reward-changed className="flex gap-1 p-1 rounded-xl bg-surface">
            {[changed.promised, changed.issue].filter(reward => reward > 0).map(reward => (
              <button key={reward} type="button" aria-pressed={sendAmount === reward} onClick={() => setPickedAmount(reward)}
                className={`flex-1 py-2 rounded-lg text-sm ${sendAmount === reward ? 'bg-card font-medium text-ink' : 'text-soft'}`}>{reward === changed.promised ? `$${reward}, posted` : `$${reward}, now`}</button>
            ))}
          </div>
        ) : null}
        {oneClick ? (
          <>
            {stripeOk ? <Wide disabled={busy} onClick={() => toProvider('pay', to, changed ? sendAmount : undefined)}>Pay with Stripe</Wide> : null}
            {paypalOk ? <Wide quiet={stripeOk} disabled={busy} onClick={() => toProvider('pay-paypal', to, changed ? sendAmount : undefined)}>Pay with PayPal</Wide> : null}
            <p className="text-sm text-soft">On {stripeOk && paypalOk ? 'Stripe\'s or PayPal\'s' : stripeOk ? 'Stripe\'s' : 'PayPal\'s'} own page, straight to {person.login}&apos;s account. The board holds nothing and records it when the provider confirms. The provider&apos;s fee comes out of the reward.</p>
          </>
        ) : null}
        {oneClick && person.methods.length > 0 && !showHow ? (
          <div className="border border-line rounded-2xl p-4 flex items-center gap-3">
            <div className="flex-1 min-w-0"><p className="font-medium">Pay by hand</p><p className="text-sm text-soft">{byHandNames}</p></div>
            <button type="button" className="text-sm underline" aria-expanded={false} onClick={() => setShowHow(true)}>Show how</button>
          </div>
        ) : byHandWays}
        {!oneClick && person.methods.length === 0 ? (
          <>
            <p>No way to pay yet. {person.login} hasn&apos;t added one.</p>
            {person.url ? <a href={person.url} rel="noopener noreferrer" target="_blank" className="text-sm underline">Ask {person.login} on GitHub</a> : null}
          </>
        ) : null}
        {!oneClick && person.methods.length === 0
          ? <p>Already paid? <button type="button" disabled={busy} onClick={() => recordPaid(person.login)} className="underline disabled:opacity-60">Mark as paid</button></p>
          : <Wide quiet={oneClick} disabled={busy} onClick={() => recordPaid(person.login)}>I&apos;ve paid ${sendAmount}{oneClick ? ' by hand' : ''}</Wide>}
        <p className="text-sm text-soft -mt-2">Use this only if you already paid {person.login} outside the board. Recording does not send money. To charge a saved Stripe card or PayPal Vault method instead, the poster&apos;s agent can comment omakase pay &lt;id&gt; $&lt;amount&gt; to @&lt;solver&gt; on the GitHub issue, within the saved limit. The solver must have a usable payout account on the selected rail at merge time for automatic payment, or when an omakase pay comment is read. Otherwise it stays owed and not automatic: connecting later never triggers a new automatic charge. After connection, the poster can post a new omakase pay issue comment without a merge, or pay outside and record it with omakase paid. Board Checkout is also available when eligible; prepared and ordinary posted bounties require a verified landing first. With both methods saved, the method in use is the one saved last, or the one set on your page; if the solver cannot receive through it, the other saved method pays, but a declined payment never switches. An explicit via stripe or via paypal issue comment uses that method as written. Use the exact bounty reward.</p>
        {view.payee === null && chosen !== null && oneClick ? <button type="button" className="text-sm text-left" style={{ color: 'var(--color-accent)' }} onClick={() => setChosen(null)}>← Choose someone else</button> : null}
      </>
    );
  }

  return (
    <dialog ref={ref} onClose={close} aria-label={title} data-pay-window onClick={event => { if (event.target === ref.current) close(); }} className="m-3 sm:m-auto w-[calc(100%-1.5rem)] sm:w-full max-w-none sm:max-w-[30rem] max-h-[calc(100%-1.5rem)] bg-card text-ink rounded-2xl border border-line p-0 backdrop:bg-black/35">
      <div className="flex flex-col">
        <header className="flex justify-between items-center px-5 py-3.5 border-b border-line"><h2 className="font-medium">{title}</h2><button type="button" aria-label="Close" className="text-soft text-lg" onClick={close}>✕</button></header>
        <div className="px-5 py-5 flex flex-col gap-4 flex-1 overflow-auto">
          {body}
          {error && state.kind !== 'pay' ? <p role="alert">{error}</p> : null}
        </div>
      </div>
    </dialog>
  );
}
