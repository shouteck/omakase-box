'use client';
// The payment window (PF31), written from design/pay.html, pay-one, pay-choose, pay-hand, pay-changed, pay-none and pay-error
// with states.css and site.css: the same classes and nesting. One place an owner pays a solver, opened from the bounty page
// or Your page, at the bounty's own address with #pay. Closing records nothing. It reads and calls the same routes as before.
import { useEffect, useRef, useState } from 'react';
import { Avatar } from './icons.jsx';
import CopyButton from './CopyButton.jsx';
import { fmtDate } from './ui.jsx';

const WAY = { paypal: 'PayPal.me', stripe: 'Stripe payment link', 'github-sponsors': 'GitHub Sponsors', 'wise-email': 'Wise', wallet: 'Wallet' };
const WORDS = { 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five' };
const plain = { background: 'none', border: 0, padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer' };

// The drawings' own icons, as drawn.
const StripeIcon = () => <svg className="i" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z" /></svg>;
const PayPalIcon = () => <svg className="i" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M15.607 4.653H8.941L6.645 19.251H1.82L4.862 0h7.995c3.754 0 6.375 2.294 6.473 5.513-.648-.478-2.105-.86-3.722-.86m6.57 5.546c0 3.41-3.01 6.853-6.958 6.853h-2.493L11.595 24H6.74l1.845-11.538h3.592c4.208 0 7.346-3.634 7.153-6.949a5.24 5.24 0 0 1 2.848 4.686M9.653 5.546h6.408c.907 0 1.942.222 2.363.541-.195 2.741-2.655 5.483-6.441 5.483H8.714Z" /></svg>;
const Stroke = ({ size = 16, children }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
const HandIcon = () => <Stroke><path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17" /><path d="m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9" /><path d="m2 16 6 6" /><circle cx="16" cy="9" r="2.9" /><circle cx="6" cy="5" r="3" /></Stroke>;
const BackIcon = () => <Stroke size={18}><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></Stroke>;
const ExternalIcon = () => <Stroke><path d="M7 7h10v10" /><path d="M7 17 17 7" /></Stroke>;
const ArrowIcon = () => <Stroke><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></Stroke>;
const WiseIcon = () => <svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M6.488 7.469 0 15.05h11.585l1.301-3.576H7.922l3.033-3.507.01-.092L8.993 4.48h8.873l-6.878 18.925h4.706L24 .595H2.543l3.945 6.874Z" /></svg>;
const HeartIcon = () => <svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.625 1.499c-2.32 0-4.354 1.203-5.625 3.03-1.271-1.827-3.305-3.03-5.625-3.03C3.129 1.499 0 4.253 0 8.249c0 4.275 3.068 7.847 5.828 10.227a33.14 33.14 0 0 0 5.616 3.876l.028.017.008.003-.001.003c.163.085.342.126.521.125.179.001.358-.041.521-.125l-.001-.003.008-.003.028-.017a33.14 33.14 0 0 0 5.616-3.876C20.932 16.096 24 12.524 24 8.249c0-3.996-3.129-6.75-6.375-6.75zm-.919 15.275a30.766 30.766 0 0 1-4.703 3.316l-.004-.002-.004.002a30.955 30.955 0 0 1-4.703-3.316c-2.677-2.307-5.047-5.298-5.047-8.523 0-2.754 2.121-4.5 4.125-4.5 2.06 0 3.914 1.479 4.544 3.684.143.495.596.797 1.086.796.49.001.943-.302 1.085-.796.63-2.205 2.484-3.684 4.544-3.684 2.004 0 4.125 1.746 4.125 4.5 0 3.225-2.37 6.216-5.048 8.523z" /></svg>;
const CopyIcon = () => <Stroke><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></Stroke>;

/** A way's name, its network for a wallet, and its address short: no scheme, no www, no trailing slash. */
const wayName = method => (method.chain ? `${WAY[method.kind]} (${method.chain})` : WAY[method.kind]);
const shortAddress = value => value.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '').replace(/^github\.com\//, '');
const iconClass = kind => (kind === 'wise-email' ? 'wise' : kind === 'github-sponsors' ? 'spon' : '');
const iconFor = kind => (kind === 'wise-email' ? <WiseIcon /> : kind === 'github-sponsors' ? <HeartIcon /> : <CopyIcon />);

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
const providerError = path => (path === 'pay-paypal' ? "PayPal didn't open. Nothing was charged." : "Stripe didn't open. Nothing was charged.");

export default function PayWindow({ id, open, onClose, onChange }) {
  const ref = useRef(null);
  const frame = useRef(null);
  const [view, setView] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [pickedAmount, setPickedAmount] = useState(null);
  const [showHow, setShowHow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) { dialog.showModal(); frame.current?.focus(); }
    if (!open && dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setError(null);
    fetch(`/api/b/${encodeURIComponent(id)}/payment`).then(response => response.ok ? response.json() : null).then(setView).catch(() => setError('The board could not be reached. Nothing changed. Next: try again.'));
  }, [open, id]);

  const close = () => { setChosen(null); setPickedAmount(null); setShowHow(false); onClose(); };
  const recordPaid = async to => {
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(id)}/paid`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to }) });
      const answer = await response.json();
      // A mark closes the window; the page shows the marked state.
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
  const changed = view?.reward_changed ?? null;
  const sendAmount = changed ? (pickedAmount ?? changed.promised) : amount;
  const title = state.kind === 'choose' ? `Who gets the $${amount}?` : state.kind === 'pay' ? `Pay ${state.person.login}` : state.kind === 'done' && recorded ? `Pay ${recorded.chosen_by_owner_from ? view.payee : owed?.to ?? view.payee}` : 'Pay';

  let body = null;
  let centre = null;
  let header = { title, back: null };
  if (state.kind === 'reading') body = <p className="soft sm" aria-live="polite">Reading the board.</p>;
  else if (state.kind === 'nothing') body = <p>{view.payment.note ?? 'Nothing is owed on this bounty.'}</p>;
  else if (state.kind === 'done') {
    const provider = recorded.source === 'stripe' || recorded.source === 'paypal';
    body = provider
      ? <><p className="center" style={{ margin: '12px 0' }}>{recorded.by} confirmed it. This bounty and your record show it now; {view.payee} sees it on their page.</p><button type="button" className="btn w" onClick={close}><span>Done</span></button></>
      : <><p className="center" style={{ margin: '12px 0' }}>Your word, shown on this bounty since {fmtDate(recorded.at)}. {view.payee} can confirm it was received.</p><button type="button" className="btn w" onClick={close}><span>Done</span></button></>;
  } else if (state.kind === 'paypal-action') {
    body = <><p className="center">PayPal needs the owner to finish this payment.</p><a href={view.paypal_action_url} rel="noopener noreferrer" target="_blank" className="btn w"><span>Continue on PayPal</span></a><p className="soft sm">The existing order is recorded when PayPal confirms payment. No second payment is started.</p></>;
  } else if (state.kind === 'choose') {
    // pay-choose: a tap on a person goes straight on; the rows are full width, divided by their own top line.
    body = (
      <>
        <p className="soft sm" style={{ margin: '4px 0 16px' }}>{listed ? 'One is paid.' : `${WORDS[view.payees.length] ?? view.payees.length} solutions were merged. One is paid.`}</p>
        <div className="box" style={{ boxShadow: 'none' }} role="group" aria-label="Whom you are paying">
          {view.payees.map(payee => (
            <button key={payee.login} type="button" className="ln go" style={{ ...plain, width: '100%', textAlign: 'left' }} onClick={() => setChosen(payee.login)}>
              <Avatar name={payee.login} />
              <div><div className="b">{payee.login}</div><div className="soft sm">Solution #{payee.number}, {payee.state === 'merged' ? 'merged' : payee.state === 'closed' ? 'closed' : 'open'}</div></div>
              <span className="r out"><ArrowIcon /></span>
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
    const to = view.payee === null ? person.login : undefined;
    const hasWays = person.methods.length > 0;
    const hand = showHow || (!oneClick && hasWays);
    // Back goes to the window before this one: the one-click window, or the choice of whom to pay.
    const back = hand && oneClick ? () => setShowHow(false) : view.payee === null && chosen !== null ? () => setChosen(null) : null;
    header = { title: hand ? `Pay ${person.login} by hand` : title, back };
    const note = error ? <div className="pnote" role="alert">{error}</div> : null;
    if (hand) {
      // pay-hand: two numbered steps; each way has its own Copy or Open, and the mark is the second step.
      body = (
        <>
          {note}
          <ol className="hand">
            <li>
              <div className="b">Send ${sendAmount} to {person.login}</div>
              <div className="soft sm">Use any one of these.</div>
              <div className="box" style={{ marginTop: 12, boxShadow: 'none' }}>
                {person.methods.slice(0, 2).map((method, index) => {
                  const link = Boolean(method.link);
                  return (
                    <div key={index} className="ln" data-way>
                      <span className={`ic s ${iconClass(method.kind)}`}>{iconFor(method.kind)}</span>
                      <div><div className="b">{wayName(method)}</div><div className="soft sm">{shortAddress(method.value)}</div></div>
                      <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {link
                          ? <a className="btn s line" href={method.value} rel="nofollow noopener noreferrer" target="_blank"><ExternalIcon /><span>Open</span></a>
                          : <CopyButton text={method.value} className="btn s line" label="Copy" />}
                      </span>
                    </div>
                  );
                })}
                {person.methods.length > 2 ? <div className="ln soft sm">and more</div> : null}
              </div>
            </li>
            <li>
              <div className="b">Once it is sent</div>
              <div className="soft sm">Mark it here. {person.login} then confirms it arrived.</div>
              <div style={{ marginTop: 12 }}><button type="button" className="btn w" disabled={busy} onClick={() => recordPaid(person.login)}><span>Mark as paid</span></button></div>
            </li>
          </ol>
        </>
      );
    } else {
      centre = (
        <div className="center" style={{ margin: '20px 0 24px' }}>
          <div style={{ display: 'grid', placeItems: 'center' }}><Avatar name={person.login} /></div>
          <div className="side" style={{ background: 'none', padding: '8px 0 0' }}><div className="amt">${sendAmount}</div></div>
          <div className="soft sm">{view.title}</div>
        </div>
      );
      body = (
        <>
          {note}
          {changed ? <div className="soft sm center" style={{ marginBottom: 8 }}>The reward was changed. Pay which?</div> : null}
          {changed ? (
            <div className="seg wide" data-pick data-reward-changed role="group" aria-label="Which reward to pay">
              {[changed.promised, changed.issue].filter(reward => reward > 0).map(reward => (
                <button key={reward} type="button" className={sendAmount === reward ? 'on' : undefined} aria-pressed={sendAmount === reward} onClick={() => setPickedAmount(reward)}>{reward === changed.promised ? `$${reward}, posted` : `$${reward}, now`}</button>
              ))}
            </div>
          ) : null}
          {stripeOk ? <button type="button" className="btn w" disabled={busy} onClick={() => toProvider('pay', to, changed ? sendAmount : undefined)}><StripeIcon /><span>Pay with Stripe</span></button> : null}
          {paypalOk ? <button type="button" className="btn line w" disabled={busy} onClick={() => toProvider('pay-paypal', to, changed ? sendAmount : undefined)}><PayPalIcon /><span>Pay with PayPal</span></button> : null}
          {oneClick && hasWays ? (
            <div className="box" style={{ marginTop: 20, boxShadow: 'none' }}>
              <div className="ln">
                <span className="ic s"><HandIcon /></span>
                <div><div className="b">Pay by hand</div><span className="soft" style={{ fontSize: 14 }}>{person.methods.map(wayName).join(' or ')}</span></div>
                <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button type="button" className="btn s line" onClick={() => setShowHow(true)}><span>Show how</span></button>
                </span>
              </div>
            </div>
          ) : null}
          {!oneClick && !hasWays ? (
            <>
              <div className="box" style={{ boxShadow: 'none', padding: '16px 20px' }}><div className="b">No way to pay yet</div><div className="soft sm">{person.login} hasn&apos;t added one.</div></div>
              {person.url ? <a href={person.url} rel="noopener noreferrer" target="_blank" className="btn w" style={{ marginTop: 12 }}><span>Ask {person.login} on GitHub</span></a> : null}
            </>
          ) : null}
          {!hasWays ? <button type="button" className="lk sm" disabled={busy} onClick={() => recordPaid(person.login)} style={{ ...plain, display: 'block', width: '100%', textAlign: 'center', marginTop: 16 }}>Already paid? Mark as paid</button> : null}
        </>
      );
    }
  }

  return (
    <dialog ref={ref} onClose={close} aria-label={header.title} data-pay-window onClick={event => { if (event.target === ref.current) close(); }}
      className="p-0 m-auto bg-transparent border-0 w-[min(528px,100%)] max-w-full backdrop:bg-black/35">
      <div className="wash shade">
        <div className="win pay" ref={frame} tabIndex={-1} style={{ outline: 'none', width: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {header.back ? <button type="button" className="soft" aria-label="Back" onClick={header.back} style={plain}><BackIcon /></button> : null}
            <span className="b">{header.title}</span>
            <button type="button" className="r soft" aria-label="Close" onClick={close} style={plain}>✕</button>
          </div>
          {centre}
          {body}
          {state.kind !== 'pay' && error ? <div className="pnote" role="alert">{error}</div> : null}
        </div>
      </div>
    </dialog>
  );
}
