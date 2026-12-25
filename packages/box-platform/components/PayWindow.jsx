'use client';
// The payment window (PF31), written from design/pay.html, pay-one, pay-choose, pay-hand, pay-changed, pay-none and pay-error
// with states.css and site.css: the same classes and nesting. One place an owner pays a solver, opened from the bounty page
// or Your page, at the bounty's own address with #pay. Closing records nothing. It reads and calls the same routes as before.
import { useEffect, useRef, useState } from 'react';
import { Avatar } from './icons.jsx';
import CopyButton from './CopyButton.jsx';

const WAY = { paypal: 'PayPal.me', stripe: 'Stripe payment link', 'github-sponsors': 'GitHub Sponsors', 'wise-email': 'Wise', wallet: 'Wallet' };
const WORDS = { 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five' };
// A button resets only its border, background and colour; its size and weight come from the classes, as drawn.
const plain = { background: 'none', border: 0, padding: 0, color: 'inherit', cursor: 'pointer' };

// The drawings' own icons, as drawn.
const StripeIcon = ({ size = 16 }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z" /></svg>;
const PayPalIcon = ({ size = 16 }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M15.607 4.653H8.941L6.645 19.251H1.82L4.862 0h7.995c3.754 0 6.375 2.294 6.473 5.513-.648-.478-2.105-.86-3.722-.86m6.57 5.546c0 3.41-3.01 6.853-6.958 6.853h-2.493L11.595 24H6.74l1.845-11.538h3.592c4.208 0 7.346-3.634 7.153-6.949a5.24 5.24 0 0 1 2.848 4.686M9.653 5.546h6.408c.907 0 1.942.222 2.363.541-.195 2.741-2.655 5.483-6.441 5.483H8.714Z" /></svg>;
const Stroke = ({ size = 16, children }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
const HandIcon = () => <Stroke><path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17" /><path d="m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9" /><path d="m2 16 6 6" /><circle cx="16" cy="9" r="2.9" /><circle cx="6" cy="5" r="3" /></Stroke>;
const BackIcon = () => <Stroke size={18}><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></Stroke>;
const CloseIcon = () => <Stroke size={18}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></Stroke>;
const CopyIcon = () => <Stroke><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></Stroke>;
const ExternalIcon = () => <Stroke><path d="M7 7h10v10" /><path d="M7 17 17 7" /></Stroke>;
const ArrowIcon = () => <Stroke><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></Stroke>;
const WalletIcon = () => <Stroke><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" /><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" /></Stroke>;
const WiseIcon = () => <svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M6.488 7.469 0 15.05h11.585l1.301-3.576H7.922l3.033-3.507.01-.092L8.993 4.48h8.873l-6.878 18.925h4.706L24 .595H2.543l3.945 6.874Z" /></svg>;
const HeartIcon = () => <svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.625 1.499c-2.32 0-4.354 1.203-5.625 3.03-1.271-1.827-3.305-3.03-5.625-3.03C3.129 1.499 0 4.253 0 8.249c0 4.275 3.068 7.847 5.828 10.227a33.14 33.14 0 0 0 5.616 3.876l.028.017.008.003-.001.003c.163.085.342.126.521.125.179.001.358-.041.521-.125l-.001-.003.008-.003.028-.017a33.14 33.14 0 0 0 5.616-3.876C20.932 16.096 24 12.524 24 8.249c0-3.996-3.129-6.75-6.375-6.75zm-.919 15.275a30.766 30.766 0 0 1-4.703 3.316l-.004-.002-.004.002a30.955 30.955 0 0 1-4.703-3.316c-2.677-2.307-5.047-5.298-5.047-8.523 0-2.754 2.121-4.5 4.125-4.5 2.06 0 3.914 1.479 4.544 3.684.143.495.596.797 1.086.796.49.001.943-.302 1.085-.796.63-2.205 2.484-3.684 4.544-3.684 2.004 0 4.125 1.746 4.125 4.5 0 3.225-2.37 6.216-5.048 8.523z" /></svg>;

/** A way's name: its network for a wallet. */
const wayName = method => (method.chain ? `${WAY[method.kind]} (${method.chain})` : WAY[method.kind]);
/** The address short: no scheme, no www, no trailing slash, and GitHub's own host dropped. */
const shortAddress = method => {
  if (method.kind === 'wallet' && method.value.length > 14) return `${method.value.slice(0, 6)}...${method.value.slice(-4)}`;
  return method.value.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '').replace(/^github\.com\//, '');
};
/** The first window names at most two ways: "Wise or GitHub Sponsors", or "Wise, GitHub Sponsors and more". */
const namesOf = methods => {
  const names = methods.map(wayName);
  if (names.length <= 2) return names.join(' or ');
  return `${names.slice(0, 2).join(', ')} and more`;
};
/** The way's icon, in its drawn colour: PayPal, Stripe, Wise, GitHub Sponsors, otherwise a wallet. */
const WayIcon = ({ kind }) => {
  if (kind === 'paypal') return <span className="ic s pp"><PayPalIcon size={14} /></span>;
  if (kind === 'stripe') return <span className="ic s stripe"><StripeIcon size={14} /></span>;
  if (kind === 'wise-email') return <span className="ic s wise"><WiseIcon /></span>;
  if (kind === 'github-sponsors') return <span className="ic s spon"><HeartIcon /></span>;
  return <span className="ic s"><WalletIcon /></span>;
};

/** What the window shows, from the payment answer and the person chosen: one state, never a pile of flags. */
export function windowState(view, chosen) {
  if (view === null) return { kind: 'reading' };
  if (view.role === 'owner' && view.recorded === null && view.paypal_action_url) return { kind: 'paypal-action' };
  // PF32: a listed bounty has nothing owed, and its owner still chooses whom to pay from its linked pull requests.
  const chooses = view.payment.state === 'owner-chooses' && view.payees.length > 0;
  if (view.role !== 'owner' || (view.payment.owed === null && !chooses)) return { kind: 'nothing' };
  // On its way: the run charges it by itself. No window, no pay button, no mark by hand.
  if (view.needs === 'coming') return { kind: 'on-its-way' };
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
    fetch(`/api/b/${encodeURIComponent(id)}/payment`).then(response => response.ok ? response.json() : null).then(answer => {
      if (answer === null) setError("Couldn't load. Try again.");
      else setView(answer);
    }).catch(() => setError("Couldn't load. Try again."));
  }, [open, id]);
  // Nothing to pay and a recorded payment have no window: the page shows its own state.
  useEffect(() => {
    if (!open || view === null) return;
    const kind = windowState(view, chosen).kind;
    if (kind === 'done' || kind === 'nothing' || kind === 'on-its-way') { if (ref.current?.open) ref.current.close(); onClose(); }
  }, [open, view, chosen]);

  const close = () => { setChosen(null); setPickedAmount(null); setShowHow(false); onClose(); };
  const recordPaid = async (to, reward) => {
    setBusy(true); setError(null);
    try {
      const body = reward === undefined ? { to } : { to, reward };
      const response = await fetch(`/api/b/${encodeURIComponent(id)}/paid`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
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
  const changed = view?.reward_changed ?? null;
  const sendAmount = changed ? (pickedAmount ?? changed.promised) : amount;
  const title = state.kind === 'choose' ? `Who gets the $${amount}?` : state.kind === 'pay' ? `Pay ${state.person.login}` : 'Pay';

  let body = null;
  let centre = null;
  let header = { title, back: null };
  const note = error ? <div className="pnote" role="alert">{error}</div> : null;
  if (state.kind === 'reading') {
    body = <div style={{ height: 300 }} aria-busy="true" />;
  } else if (state.kind === 'paypal-action') {
    const who = view.payee ?? owed?.to;
    centre = (
      <div className="center" style={{ margin: '20px 0 24px' }}>
        {who ? <div style={{ display: 'grid', placeItems: 'center' }}><Avatar name={who} /></div> : null}
        <div className="side" style={{ background: 'none', padding: '8px 0 0' }}><div className="amt">${amount}</div></div>
        <div className="soft sm">{view.title}</div>
      </div>
    );
    body = <a href={view.paypal_action_url} rel="noopener noreferrer" target="_blank" className="btn w"><span>Continue on PayPal</span></a>;
  } else if (state.kind === 'choose') {
    // pay-choose: a tap on a person goes straight on; the rows keep the drawing's padding and their line.
    body = (
      <>
        <p className="soft sm" style={{ margin: '4px 0 16px' }}>{listed ? 'One is paid.' : `${WORDS[view.payees.length] ?? view.payees.length} solutions were merged. One is paid.`}</p>
        <div className="box" style={{ boxShadow: 'none' }} role="group" aria-label="Whom you are paying">
          {view.payees.map((payee, index) => (
            <button key={payee.login} type="button" className="ln go" style={{ ...plain, width: '100%', textAlign: 'left', padding: '16px 20px', borderTop: index === 0 ? 0 : '1px solid var(--line)' }} onClick={() => setChosen(payee.login)}>
              <Avatar name={payee.login} />
              <div><div className="b">{payee.login}</div><div className="soft sm">Solution #{payee.number}, {payee.state === 'merged' ? 'merged' : payee.state === 'closed' ? 'closed' : 'open'}</div></div>
              <span className="r out"><ArrowIcon /></span>
            </button>
          ))}
        </div>
      </>
    );
  } else if (state.kind === 'done' || state.kind === 'nothing' || state.kind === 'on-its-way') {
    // Not drawn, and not shown: the effect above closes the window and the page shows its own state.
    body = null;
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
    // The reward sent with a click or a record: only when the issue says another reward.
    const reward = changed ? sendAmount : undefined;
    if (hand) {
      // pay-hand: two numbered steps; every way is here, each with its own Copy or Open, and the mark is the second step.
      body = (
        <>
          {note}
          <ol className="hand">
            <li>
              <div className="b">Send ${sendAmount} to {person.login}</div>
              <div className="soft sm">Use any one of these.</div>
              <div className="box" style={{ marginTop: 12, boxShadow: 'none' }}>
                {person.methods.map((method, index) => (
                  <div key={index} className="ln" data-way>
                    <WayIcon kind={method.kind} />
                    <div><div className="b">{wayName(method)}</div><div className="soft sm" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{shortAddress(method)}</div></div>
                    <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 8, lineHeight: 1 }}>
                      {method.link
                        ? <a className="btn s line" href={method.value} rel="nofollow noopener noreferrer" target="_blank"><span>Open</span><ExternalIcon /></a>
                        : <CopyButton text={method.value} className="btn s line" label="Copy"><CopyIcon /></CopyButton>}
                    </span>
                  </div>
                ))}
              </div>
            </li>
            <li>
              <div className="b">Once it is sent</div>
              <div className="soft sm">Mark it here. {person.login} then confirms it arrived.</div>
              <div style={{ marginTop: 12 }}><button type="button" className="btn w" disabled={busy} onClick={() => recordPaid(person.login, reward)}><span>Mark as paid</span></button></div>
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
              {[changed.promised, changed.issue].filter(amount => amount > 0).map(amount => (
                <button key={amount} type="button" className={sendAmount === amount ? 'on' : undefined} aria-pressed={sendAmount === amount} onClick={() => setPickedAmount(amount)}>{amount === changed.promised ? `$${amount}, posted` : `$${amount}, now`}</button>
              ))}
            </div>
          ) : null}
          {stripeOk ? <button type="button" className="btn w" disabled={busy} onClick={() => toProvider('pay', to, reward)}><StripeIcon /><span>Pay with Stripe</span></button> : null}
          {paypalOk ? <button type="button" className={`btn w${stripeOk ? ' line' : ''}`} disabled={busy} onClick={() => toProvider('pay-paypal', to, reward)}><PayPalIcon /><span>Pay with PayPal</span></button> : null}
          {oneClick && hasWays ? (
            <div className="box" style={{ marginTop: 20, boxShadow: 'none' }}>
              <div className="ln">
                <span className="ic s"><HandIcon /></span>
                <div><div className="b">Pay by hand</div><span className="soft" style={{ fontSize: 14 }}>{namesOf(person.methods)}</span></div>
                <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 8, lineHeight: 1 }}>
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
          {!hasWays ? <button type="button" className="lk sm" disabled={busy} onClick={() => recordPaid(person.login, reward)} style={{ ...plain, display: 'block', width: '100%', textAlign: 'center', marginTop: 16, fontFamily: 'inherit' }}>Already paid? Mark as paid</button> : null}
        </>
      );
    }
  }

  return (
    <dialog ref={ref} onClose={close} aria-label={header.title} data-pay-window onClick={event => { if (event.target === ref.current) close(); }}
      className="m-auto p-0 bg-transparent border-0 w-[calc(100%-24px)] max-w-[432px] backdrop:bg-black/35">
      <div className="win pay" ref={frame} tabIndex={-1} style={{ outline: 'none', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {header.back ? <button type="button" className="soft" aria-label="Back" onClick={header.back} style={plain}><BackIcon /></button> : null}
          <span className="b">{header.title}</span>
          <button type="button" className="r soft" aria-label="Close" onClick={close} style={plain}><CloseIcon /></button>
        </div>
        {centre}
        {body}
        {state.kind !== 'pay' && note ? note : null}
      </div>
    </dialog>
  );
}
