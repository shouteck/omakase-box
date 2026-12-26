'use client';
// The owner's payment card on Your page: what is due, by the way each solver takes it. The layout, colours and words
// are the approved drawing (pay-several-pick-8.html). Only a Stripe card can be saved; PayPal, Wise, GitHub Sponsors
// and wallets are paid on their own page or by hand.
import { useEffect, useRef, useState } from 'react';
import { timedFetch } from './timedFetch.js';
const NO_ANSWER_ROW = 'No answer. Reload the page to see if it was paid.';
/** The server's own words without its next step. */
const upToNext = text => (typeof text === 'string' ? text.split(' Next:')[0] : null);
import { Avatar, StripeMark } from './icons.jsx';
import { labelOf } from './HowYouPay.jsx';
import { addressOf, ByHandAction, CardTile, PayTabs, TABS } from './pay-parts.jsx';

const BY_HAND = new Set(['wise', 'github-sponsors', 'wallet']);
const KIND_OF = { wise: 'wise-email', 'github-sponsors': 'github-sponsors', wallet: 'wallet' };
const plural = (n, one, many) => (n === 1 ? one : many);

/** The tabs a payment stands in: every way its solver takes. Only a payment on its way or to be confirmed stays in its own tab. */
export function tabsOf(row) {
  if (row.to === null || row.to === undefined) return ['other'];
  if (row.charge === 'coming' || row.charge === 'confirm') return [row.via === 'paypal' ? 'paypal' : 'stripe'];
  const names = new Set((row.ways ?? []).map(way => way.way));
  const keys = TABS.filter(tab => tab.ways.some(way => names.has(way))).map(tab => tab.key);
  return keys.length > 0 ? keys : ['other'];
}

export default function PayCard({ me, onChanged, onCard }) {
  const due = me.you_owe ?? [];
  const [tab, setTab] = useState(null);
  const [ticked, setTicked] = useState(() => new Set());
  const [status, setStatus] = useState({});
  const [copied, setCopied] = useState({});
  // Every payment method of a bounty's solver, once per bounty; null while it is read.
  const [methods, setMethods] = useState({});
  const [win, setWin] = useState(false);
  const payButton = useRef(null);
  const cancelled = useRef(false);
  useEffect(() => () => { cancelled.current = true; }, []);

  const live = due.filter(row => status[row.id]?.state !== 'paid');

  const stripeOn = Boolean(me.pay?.card);
  const cardAddable = me.pay?.stripe_set_up !== false;
  const declined = live.some(row => row.charge === 'declined');
  const rowsOf = key => live.filter(row => tabsOf(row).includes(key));
  const shownTabs = TABS.filter(t => rowsOf(t.key).length > 0);
  const defaultTab = (stripeOn && rowsOf('stripe').length > 0 ? 'stripe' : null) ?? shownTabs[0]?.key;
  const current = shownTabs.some(t => t.key === tab) ? tab : defaultTab;
  const inTab = rowsOf(current);
  const onWay = row => status[row.id]?.state === 'sent' || row.charge === 'coming';
  const notOnWay = inTab.filter(row => !onWay(row)).length; // N: the payments in this tab that are not on their way
  // Tick boxes: only on the Stripe tab while the saved card is not declined.
  const boxed = current === 'stripe' && stripeOn && !declined;
  const pickable = boxed ? inTab.filter(row => !onWay(row) && row.charge !== 'confirm') : [];
  const chosen = pickable.filter(row => ticked.has(row.id));
  const sum = rows => rows.reduce((total, row) => total + row.amount, 0);
  const solvers = new Set(live.map(row => row.to ?? row.id)).size;
  const card = labelOf(me.pay?.card);

  const pickTab = key => { setTab(key); setTicked(new Set()); };
  // A bounty's methods are read once, when a by-hand tab first shows it (the same answer as the pay page's); each tab picks its own.
  useEffect(() => {
    if (!BY_HAND.has(current)) return;
    for (const row of inTab) {
      if (methods[row.id] !== undefined) continue;
      setMethods(m => ({ ...m, [row.id]: null }));
      timedFetch(`/api/b/${encodeURIComponent(row.id)}/payment`).then(res => (res.ok ? res.json() : null)).then(answer => {
        const list = answer?.payees?.find(p => p.login === row.to)?.methods ?? [];
        setMethods(m => ({ ...m, [row.id]: list }));
      }).catch(() => setMethods(m => ({ ...m, [row.id]: [] })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, live.length]);

  const toggle = id => setTicked(set => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const allTicked = pickable.length > 0 && pickable.every(row => ticked.has(row.id));
  const selectAll = () => setTicked(allTicked ? new Set() : new Set(pickable.map(row => row.id)));

  const sendAll = async rows => {
    setWin(false);
    for (const row of rows) {
      if (cancelled.current) break;
      setStatus(s => ({ ...s, [row.id]: { state: 'sent' } }));
      // One request per row. No answer (a time limit, a network error, or a reply without a state) is shown on that row.
      let answer;
      try {
        const res = await timedFetch(`/api/b/${encodeURIComponent(row.id)}/pay-saved`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amount: row.amount }) });
        const body = await res.json();
        // An answer without a state is the server's own refusal: its error is shown; without one, no answer.
        answer = body.state ? body : { state: 'refused', message: upToNext(body.error) ?? NO_ANSWER_ROW };
      } catch {
        answer = { state: 'refused', message: NO_ANSWER_ROW };
      }
      if (cancelled.current) break;
      const next = answer.state === 'paid' ? { state: 'paid' } : answer.state === 'coming' ? { state: 'sent' } : { state: answer.state, message: answer.message };
      setStatus(s => ({ ...s, [row.id]: next }));
      if (answer.state === 'declined') break; // After a declined card the rest is not sent.
    }
    setTicked(new Set());
    if (!cancelled.current) onChanged?.();
  };

  const copy = (row, text) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(c => ({ ...c, [`${row.id}:${current}`]: true }));
  };

  const heading = solvers === 1 ? `You owe ${live[0].to ?? 'one solver'}` : `You owe ${solvers} solvers · ${live.length} ${plural(live.length, 'payment', 'payments')}`;

  // A bounty no longer on GitHub has no page: the step its page would open is asked for from here.
  const open = async (row, path) => {
    let answer;
    try {
      const res = await fetch(`/api/b/${encodeURIComponent(row.id)}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      answer = await res.json();
    } catch {
      answer = { error: 'Omakase Box could not be reached. Nothing was charged. Next: try again.' };
    }
    if (answer.url) window.location.assign(answer.url);
    else if (answer.paid) onChanged?.();
    else setStatus(s => ({ ...s, [row.id]: { state: 'refused', message: answer.error } }));
  };
  const step = (row, label, path) => (row.gone
    ? <button type="button" className="cp" onClick={() => open(row, path)}>{label}</button>
    : <a className="cp" href={`/b/${encodeURIComponent(row.id)}/#pay`}>{label}</a>);

  const rowView = row => {
    const id = row.id;
    // The method of this tab's kind only: another way's address never shows here.
    const found = (methods[id] ?? []).find(m => m.kind === KIND_OF[current]) ?? null;
    const second = row.gone
      ? (row.to == null ? `#${row.gone}` : `#${row.gone} by @${row.to}`)
      : row.to == null
      ? 'Choose who to pay'
      : current === 'other'
        ? 'No way to be paid yet'
        : BY_HAND.has(current)
          ? (addressOf(found) ?? row.title)
          : row.title;
    const avatar = row.to ? <Avatar name={row.to} className="av" /> : null;
    const cells = (
      <>
        {avatar}
        <div className="m"><div className={row.gone ? 'n whole' : 'n'}>{row.gone ? row.title : row.to ?? row.title}</div><div className={row.gone ? 't whole' : 't'}>{second}</div>{status[id]?.message ? <div className="t" role="status">{status[id].message}</div> : null}</div>
        {onWay(row) ? <span className="way">On its way</span> : null}
        <span className="p">${row.amount}</span>
      </>
    );
    const spacer = boxed ? <span className="nob" aria-hidden="true" /> : null;
    if (onWay(row)) return <div className="rw1" key={id}>{spacer}{cells}</div>;
    if (row.charge === 'confirm') return <div className="rw1" key={id}>{spacer}{cells}{step(row, 'Finish ↗', 'authenticate')}</div>;
    if (BY_HAND.has(current)) {
      return (
        <div className="rw1" key={id}>
          {cells}
          <ByHandAction kind={KIND_OF[current]} value={found?.value} done={copied[`${id}:${current}`]} onCopy={text => copy(row, text)} who={row.to ?? row.title} />
        </div>
      );
    }
    if (current === 'other') return <div className="rw1" key={id}>{cells}{row.gone ? null : <a className="cp" href={`/b/${encodeURIComponent(id)}/`}>Open</a>}</div>;
    if (!boxed) return <div className="rw1" key={id}>{cells}{step(row, 'Pay ↗', current === 'paypal' ? 'pay-paypal' : 'pay')}</div>;
    if (!pickable.includes(row)) return <div className="rw1" key={id}>{spacer}{cells}</div>;
    const isOn = ticked.has(id);
    return (
      <label className="rw1" key={id}>
        <input type="checkbox" checked={isOn} onChange={() => toggle(id)} aria-label={`Pay ${row.to ?? row.title} $${row.amount}, ${row.title}`} />
        {cells}
        {isOn ? null : step(row, 'Pay ↗', 'pay')}
      </label>
    );
  };

  // The small card tile at the foot of the Stripe tab: the same action as the card in How you pay.
  const cardTile = () => <CardTile saved={stripeOn} addable={cardAddable} declined={declined} last4={card.last4} onCard={onCard} />;

  const footer = () => {
    if (current === 'other') return null;
    if (current === 'paypal') return <div className="ft"><span className="hint1">You approve each one on PayPal’s page.</span></div>;
    if (BY_HAND.has(current)) {
      return (
        <div className="ft">
          <span className="hint1">Each one shows as paid once the solver confirms.</span>
          {current === 'wise' ? <a className="go" href="https://wise.com/" target="_blank" rel="noreferrer">Open Wise ↗</a> : null}
        </div>
      );
    }
    if (!stripeOn || declined) {
      const one = inTab.find(row => !onWay(row))?.to; // The solver of the one payment not on its way.
      const sentence = !stripeOn // Where no card can be added there is no tile, and nothing to say about one.
        ? (!cardAddable ? null : notOnWay >= 2 ? `Add a card to pay all ${notOnWay} at once.` : notOnWay === 1 ? `Or add a card to pay ${one} here.` : null)
        : (notOnWay >= 2 ? `Replace it to pay all ${notOnWay} at once.` : notOnWay === 1 ? `Replace it to pay ${one} here.` : null);
      if (!stripeOn && !cardAddable) return null;
      return (
        <div className="ft">
          {cardTile()}
          {sentence ? <span className="hint1">{sentence}</span> : null}
        </div>
      );
    }
    const n = chosen.length;
    const total = sum(chosen);
    return (
      <div className="ft">
        {cardTile()}
        <button type="button" className="go" disabled={n === 0} onClick={() => setWin(true)} ref={payButton} aria-live="polite">
          {n === 0 ? 'Pay' : `Pay ${n === 1 ? '' : `${n} · `}$${total}`}
        </button>
      </div>
    );
  };

  if (live.length === 0) return null; // Below every hook: a last payment that is paid must not change the hooks called.
  return (
    <section className="pc" aria-label="Payments due">
      <div className="hd">
        <div>
          <div className="soft">{heading}</div>
          <div className="a" aria-live="polite">${sum(live)}</div>
        </div>
        {boxed && pickable.length > 0 ? <button type="button" className="lnk" onClick={selectAll}>{allTicked ? 'Clear' : 'Select all'}</button> : null}
      </div>
      {shownTabs.length > 0 ? <PayTabs tabs={shownTabs} current={current} onPick={pickTab} panel="pc-rows" count={key => rowsOf(key).filter(row => !onWay(row)).length} /> : null}
      <div className="rows" id="pc-rows" role="tabpanel" aria-labelledby={`pc-rows-${current}`}>
        {inTab.map(row => rowView(row))}
      </div>
      {footer()}
      {win && chosen.length > 0 ? (
        <Window rows={chosen} total={sum(chosen)} last4={card.last4} onClose={() => { setWin(false); payButton.current?.focus(); }} onPay={() => sendAll(chosen)} />
      ) : null}
    </section>
  );
}

/** The window after Pay, as drawn: one line with the card and the sum, one button, a close cross. It is a modal dialog centred
 * over the dimmed page; Escape and a click outside close it, and focus goes back to the Pay button that opened it. */
function Window({ rows, total, last4, onClose, onPay }) {
  const solvers = new Set(rows.map(row => row.to)).size;
  const ref = useRef(null);
  const first = useRef(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
    first.current?.focus();
  }, []);
  return (
    <dialog ref={ref} className="pc-dialog" aria-label={`Pay $${total}`} onClose={onClose}
      onClick={event => { if (event.target === ref.current) onClose(); }}>
      <div className="pc-win">
        <button type="button" className="cl" onClick={onClose} aria-label="Close">×</button>
        <h3>{`Pay $${total} to ${solvers} ${plural(solvers, 'solver', 'solvers')}?`}</h3>
        <div className="ln"><span className="ks"><StripeMark size={18} /></span><span className="m">{last4 ? `Stripe •••• ${last4}` : 'Stripe card saved'}</span><span className="p">${total}</span></div>
        <button ref={first} type="button" className="yes" onClick={onPay}>{`Pay $${total}`}</button>
      </div>
    </dialog>
  );
}
