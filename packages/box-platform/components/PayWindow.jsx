'use client';
// The payment window: the payment card (.om .pc, as on Your page) for one bounty, drawn from pay-window-card-8.html.
// Opened from the bounty page at its own address with #pay, over the dimmed page. Closing records nothing.
import { useEffect, useRef, useState } from 'react';
import { timedFetch } from './timedFetch.js';
import { Avatar } from './icons.jsx';
import { labelOf } from './HowYouPay.jsx';
import { addressOf, ByHandAction, CardTile, PayTabs, TABS } from './pay-parts.jsx';

const UNREACHED = 'Omakase Box could not be reached. Nothing changed.';
const NO_ANSWER = 'No answer. Reload the page to see if it was paid.';
const PANEL = 'pw-rows';
// The words when a provider's page did not open. Nothing was charged in either case.
const providerError = path => (path === 'pay-paypal' ? "PayPal didn't open. Nothing was charged." : "Stripe didn't open. Nothing was charged.");
/** The server's message without its next step. */
const upToNext = text => (typeof text === 'string' ? text.split(' Next:')[0] : null);
const postJson = (path, body) => timedFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** What the window shows, from the payment answer and the person chosen: one state, never a pile of flags. */
function windowState(view, chosen) {
  if (view === null) return { kind: 'reading' };
  const owner = view.role === 'owner' && view.recorded === null;
  const known = view.payee ?? view.payment.owed?.to ?? view.payment.confirm?.author ?? null;
  // A provider waits for the owner: the one thing left to do is to finish there.
  if (owner && view.paypal_action_url) return { kind: 'finish', via: 'paypal', url: view.paypal_action_url, who: known };
  if (owner && view.can_authenticate) return { kind: 'finish', via: 'stripe', url: null, who: known };
  // PF32: a listed bounty has nothing owed, and its owner still chooses whom to pay from its linked pull requests.
  const chooses = view.payment.state === 'owner-chooses' && view.payees.length > 0;
  if (view.role !== 'owner' || (view.payment.owed === null && !chooses && view.payment.confirm === undefined)) return { kind: 'nothing' };
  // On its way: the run charges it by itself. No window, no pay button.
  if (view.needs === 'coming') return { kind: 'on-its-way' };
  if (view.recorded !== null) return { kind: 'done' };
  // With one solution only the poster can confirm, there is nothing to choose.
  const payee = view.payee ?? chosen ?? view.payment.confirm?.author;
  if (payee === null || payee === undefined) return { kind: 'choose' };
  const person = view.payees.find(entry => entry.login === payee);
  return { kind: 'pay', person: person ?? { login: payee, methods: [] } };
}

export default function PayWindow({ id, open, onClose, onChange }) {
  const ref = useRef(null);
  const card = useRef(null);
  // One request at a time: set before anything is sent, so a second click sends nothing.
  const sending = useRef(false);
  const session = useRef(null);
  const [view, setView] = useState(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState(null);
  const [tab, setTab] = useState(null);
  const [picked, setPicked] = useState(null);
  const [ticked, setTicked] = useState(true);
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);
  const [copied, setCopied] = useState(null);
  // A saved-card click with no answer: we do not know, until the page is reloaded.
  const [unknown, setUnknown] = useState(false);

  const address = path => `/api/b/${encodeURIComponent(id)}/${path}`;
  const read = async () => {
    try {
      const response = await timedFetch(address('payment'));
      if (!response.ok) throw new Error('not read');
      const answer = await response.json();
      setView(answer);
      setFailed(false);
      onChange?.(answer);
    } catch {
      setFailed(true);
    }
  };
  /** Back from Stripe's card page: its session is sent once, then taken out of the address. */
  const saveReturned = async () => {
    const found = new URLSearchParams(window.location.search).get('card');
    if (found === null || !found.startsWith('cs_')) return;
    if (session.current !== null) { await session.current; return; }
    setBusy('card');
    session.current = (async () => {
      try {
        const response = await postJson('/api/me/card/saved', { session: found });
        if (!response.ok) setNote({ tab: 'stripe', role: 'status', text: upToNext((await response.json()).error) ?? UNREACHED });
      } catch {
        setNote({ tab: 'stripe', role: 'status', text: UNREACHED });
      }
      const query = new URLSearchParams(window.location.search);
      query.delete('card');
      window.history.replaceState(null, '', `${window.location.pathname}${query.size > 0 ? `?${query}` : ''}${window.location.hash}`);
      setBusy(null);
    })();
    await session.current;
  };

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) { dialog.showModal(); card.current?.focus(); }
    if (!open && dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setFailed(false);
    saveReturned().then(read);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, id]);
  // Nothing to pay and a recorded payment have no window: the page shows its own state.
  useEffect(() => {
    if (!open || view === null) return;
    const { kind } = windowState(view, chosen);
    if (kind === 'done' || kind === 'nothing' || kind === 'on-its-way') { if (ref.current?.open) ref.current.close(); onClose(); }
  }, [open, view, chosen]);
  // Coming back from a provider's page with the browser's Back shows this page as it was left.
  useEffect(() => {
    const restored = event => { if (event.persisted) { sending.current = false; setBusy(null); } };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

  const closed = () => {
    setView(null); setFailed(false); setChosen(null); setTab(null); setPicked(null); setTicked(true); setNote(null); setCopied(null);
    onClose();
  };
  const paying = busy === 'saved';
  const close = () => { if (!paying) ref.current?.close(); };

  const state = windowState(view, chosen);
  const person = state.kind === 'pay' ? state.person : null;
  const who = state.kind === 'finish' ? state.who : person?.login ?? null;
  const amount = view?.payment.owed?.amount ?? view?.amount;
  const changed = state.kind === 'pay' ? view.reward_changed ?? null : null;
  const sum = changed ? (picked ?? changed.promised) : amount;
  const stripeOk = person !== null && (view.payee !== null ? view.can_pay : person.can_pay === true);
  const paypalOk = person !== null && (view.payee !== null ? view.can_pay_paypal : person.can_pay_paypal === true);
  const tabs = state.kind === 'finish' ? TABS.filter(t => t.key === state.via)
    : person === null ? []
      : TABS.filter(t => (t.key === 'stripe' && stripeOk) || (t.key === 'paypal' && paypalOk) || person.methods.some(method => t.ways.includes(method.kind)));
  const current = tabs.find(t => t.key === tab) ?? tabs[0] ?? null;
  const oneClick = state.kind === 'pay' && ((current?.key === 'stripe' && stripeOk) || (current?.key === 'paypal' && paypalOk));
  const held = oneClick && current.key === 'stripe' ? view.card ?? null : null;
  const boxed = held !== null && held.saved && !held.declined;
  const byHand = state.kind === 'pay' && current !== null && !oneClick;

  /** A page at a provider: Stripe's or PayPal's to pay on, or Stripe's to confirm on. */
  const toProvider = async path => {
    if (sending.current) return;
    sending.current = true;
    setBusy(path); setNote(null);
    const failure = () => {
      setNote({ tab: path === 'pay-paypal' ? 'paypal' : 'stripe', role: 'alert', text: providerError(path) });
      sending.current = false;
      setBusy(null);
    };
    try {
      // The reward is sent only when the issue says another one.
      const response = await postJson(address(path), path === 'authenticate' ? {} : { to: view.payee === null ? person.login : undefined, reward: changed ? sum : undefined });
      const body = await response.json();
      if (!response.ok) failure();
      else if (body.url) window.location.href = body.url; // Leaving: it stays busy.
      else window.location.reload();
    } catch {
      failure();
    }
  };
  const paySaved = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy('saved'); setNote(null);
    let answer = null;
    try {
      const response = await postJson(address('pay-saved'), { amount: sum });
      if (response.status < 500) answer = await response.json();
    } catch { /* no answer */ }
    const done = () => { sending.current = false; setBusy(null); };
    if (answer === null) { setUnknown(true); done(); return; }
    if (answer.state === 'paid' || answer.state === 'coming') {
      done();
      // A browser can force the window shut on a second Escape; the page still reads its state again.
      if (ref.current?.open) ref.current.close(); else onClose();
      return;
    }
    if (answer.state === 'confirm') { done(); await toProvider('authenticate'); await read(); return; }
    if (answer.state !== 'declined') setNote({ tab: 'stripe', role: 'status', text: upToNext(answer.message ?? answer.error) ?? NO_ANSWER });
    await read();
    done();
  };
  /** Add or replace the card: Stripe's own page, which comes back to this bounty. */
  const onCard = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy('card'); setNote(null);
    let text = UNREACHED;
    try {
      const response = await postJson('/api/me/card', { bounty: id });
      const body = await response.json();
      if (response.ok && body.url) { window.location.href = body.url; return; }
      text = upToNext(body.error) ?? text;
    } catch { /* not reached */ }
    setNote({ tab: 'stripe', role: 'status', text });
    sending.current = false;
    setBusy(null);
  };
  const copy = (key, text) => { navigator.clipboard?.writeText(text).catch(() => {}); setCopied(key); };

  const off = busy !== null;
  const said = current !== null && unknown && current.key === 'stripe' ? { role: 'status', text: NO_ANSWER } : note !== null && note.tab === current?.key ? note : null;
  const face = login => <Avatar name={login} className="av" />;
  // A title is cut to one line; a sentence that tells the owner something is shown whole.
  const row = (key, second, action, whole = false) => (
    <div className="rw1" key={key}>
      {face(who)}
      <div className="m"><div className="n">{who}</div><div className={whole ? 't whole' : 't'}>{second}</div>{said ? <div className="t whole" role={said.role}>{said.text}</div> : null}</div>
      {action}
    </div>
  );
  const finishOnPage = path => <button type="button" className="cp" disabled={off} onClick={() => toProvider(path)}>{path === 'authenticate' ? 'Finish ↗' : 'Pay ↗'}</button>;
  const accept = key => <ByHandAction kind="command" value={person.accept} done={copied === key} onCopy={text => copy(key, text)} who={person.login} disabled={off} />;

  let rows = null;
  let foot = null;
  if (failed && view === null) {
    rows = <div className="rw1"><div className="m"><div className="t whole" role="alert">Couldn’t load. Close it and try again.</div></div></div>;
  } else if (state.kind === 'choose') {
    rows = view.payees.map(payee => (
      <div className="rw1" key={payee.login}>
        {face(payee.login)}
        <div className="m"><div className="n">{payee.login}</div><div className="t">Solution #{payee.number}, {payee.state === 'merged' ? 'merged' : payee.state === 'closed' ? 'closed' : 'open'}</div></div>
        <button type="button" className="cp" aria-label={`Choose ${payee.login}`} onClick={() => setChosen(payee.login)}>Choose</button>
      </div>
    ));
    foot = <span className="hint1">One is paid.</span>;
  } else if (state.kind === 'finish') {
    const action = state.via === 'paypal'
      ? <a className="cp" href={state.url} target="_blank" rel="noopener noreferrer">Finish ↗</a>
      : finishOnPage('authenticate');
    // PayPal can wait while nobody is named yet: the bounty's title stands alone.
    rows = who !== null ? row(who, view.title, action) : (
      <div className="rw1">
        <div className="m"><div className="n">{view.title}</div>{said ? <div className="t whole" role={said.role}>{said.text}</div> : null}</div>
        {action}
      </div>
    );
    foot = <span className="hint1">{state.via === 'paypal' ? 'You approve it on PayPal’s page.' : 'Stripe asks you to confirm it.'}</span>;
  } else if (state.kind === 'pay' && current === null) {
    // No tab to stand in: accept first when that is what opens the ways, otherwise there is none yet.
    rows = person.accept !== undefined
      ? row('accept', 'Accept it first, then pay.', accept('accept'), true)
      : row('none', 'No way to be paid yet', person.url ? <a className="cp" href={person.url} target="_blank" rel="noopener noreferrer">Ask ↗</a> : null, true);
  } else if (byHand) {
    if (person.accept !== undefined) {
      rows = row('accept', 'Accept it first to pay this way.', accept(current.key), true);
    } else {
      rows = person.methods.filter(method => current.ways.includes(method.kind)).map((method, index) => {
        const key = `${current.key}-${index}`;
        return row(key, addressOf(method), <ByHandAction kind={method.link ? 'link' : method.kind} value={method.value} done={copied === key} onCopy={text => copy(key, text)} who={person.login} disabled={off} />);
      });
      foot = <span className="hint1">It shows as paid once {person.login} confirms.</span>;
    }
  } else if (oneClick && current.key === 'paypal') {
    rows = row('paypal', view.title, finishOnPage('pay-paypal'));
    foot = <span className="hint1">You approve it on PayPal’s page.</span>;
  } else if (oneClick && boxed) {
    rows = (
      <label className="rw1">
        <input type="checkbox" checked={ticked} disabled={off} onChange={event => setTicked(event.target.checked)} aria-label={`Pay ${who} $${sum} with the saved card`} />
        {face(who)}
        <div className="m"><div className="n">{who}</div><div className="t">{view.title}</div>{said ? <div className="t whole" role={said.role}>{said.text}</div> : null}</div>
        {paying ? <span className="way">On its way</span> : ticked ? null : finishOnPage('pay')}
      </label>
    );
    foot = (
      <>
        <CardTile saved last4={labelOf(held.label).last4} onCard={onCard} disabled={off} />
        <button type="button" className="go" disabled={!ticked || off || unknown} onClick={paySaved} aria-live="polite">{ticked ? `Pay $${sum}` : 'Pay'}</button>
      </>
    );
  } else if (oneClick) {
    rows = row('stripe', view.title, finishOnPage('pay'));
    foot = held === null ? <span className="hint1">You pay on Stripe’s page.</span> : (
      <>
        <CardTile saved={held.saved} declined={held.declined} last4={labelOf(held.label).last4} onCard={onCard} disabled={off} />
        <span className="hint1">{held.declined ? `Nothing was charged. Replace it to pay ${who} here.` : `Or add a card to pay ${who} here.`}</span>
      </>
    );
  }

  const heading = state.kind === 'choose' ? `Who gets the $${amount}?` : who !== null ? `You owe ${who}` : null;
  const label = state.kind === 'choose' ? heading : who !== null ? `Pay ${who}` : state.kind === 'finish' ? `Pay $${sum}` : 'Pay';

  return (
    <dialog ref={ref} className="pc-dialog pw" data-pay-window aria-label={label} onClose={closed}
      onCancel={event => { if (paying) event.preventDefault(); }}
      onClick={event => { if (event.target === ref.current) close(); }}>
      <section className="pc" ref={card} tabIndex={-1} data-empty={view === null ? '' : undefined} aria-busy={(view === null && !failed) || busy !== null}>
        <button type="button" className="cl" aria-label="Close" onClick={close} disabled={paying}>×</button>
        {view !== null && state.kind !== 'done' && state.kind !== 'nothing' && state.kind !== 'on-its-way' ? (
          <>
            <div className="hd">
              <div>
                {heading !== null ? <div className="soft">{heading}</div> : null}
                {state.kind !== 'choose' ? <div className="a" aria-live="polite">${sum}</div> : null}
              </div>
              {view.payee === null && chosen !== null && state.kind === 'pay' ? <button type="button" className="lnk" disabled={off} onClick={() => { setChosen(null); setTab(null); setPicked(null); setNote(null); }}>Back</button> : null}
            </div>
            {changed ? (
              <div className="chg" data-reward-changed>
                <span className="hint1">The reward was changed. Pay which?</span>
                <div role="group" aria-label="Which reward to pay">
                  {[changed.promised, changed.issue].filter(value => value > 0).map(value => (
                    <button key={value} type="button" className={`tab txt${sum === value ? ' on' : ''}`} aria-pressed={sum === value} disabled={off} onClick={() => setPicked(value)}>{value === changed.promised ? `$${value}, posted` : `$${value}, now`}</button>
                  ))}
                </div>
              </div>
            ) : null}
            {current !== null ? <PayTabs tabs={tabs} current={current.key} onPick={key => { setTab(key); setCopied(null); }} panel={PANEL} disabled={paying} /> : null}
          </>
        ) : null}
        {rows !== null ? <div className="rows" id={PANEL} {...(current !== null ? { role: 'tabpanel', 'aria-labelledby': `${PANEL}-${current.key}` } : {})}>{rows}</div> : null}
        {foot !== null ? <div className="ft">{foot}</div> : null}
      </section>
    </dialog>
  );
}
