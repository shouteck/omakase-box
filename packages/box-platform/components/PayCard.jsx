'use client';
// The owner's payment card on Your page: what is due, by the way each solver takes it. Words, tabs, order and sizes are the
// drawing's (pay-several-pick-7.html, approved by the owner). The card pays from the saved card, one request at a time; the
// rest is the bounty's own pay page (#pay on each bounty), as before.
import { useEffect, useRef, useState } from 'react';
import { Avatar, PayPalMark, SponsorMark, StripeMark, WalletIcon, WiseMark } from './icons.jsx';

const TABS = [
  { key: 'stripe', name: 'Stripe', ways: ['stripe'], Mark: StripeMark, tile: 'st' },
  { key: 'paypal', name: 'PayPal', ways: ['paypal'], Mark: PayPalMark, tile: 'pp' },
  { key: 'wise', name: 'Wise', ways: ['wise-email'], Mark: WiseMark, tile: 'wise' },
  { key: 'github-sponsors', name: 'GitHub Sponsors', ways: ['github-sponsors'], Mark: SponsorMark, tile: 'spon' },
  { key: 'wallet', name: 'Wallet', ways: ['wallet'], Mark: WalletIcon, tile: 'eth' },
  { key: 'other', name: 'Other', ways: [], Mark: null, tile: 'other' },
];
const BY_HAND = new Set(['wise', 'github-sponsors', 'wallet']);
const plural = (n, one, many) => (n === 1 ? one : many);

/** The tabs a payment stands in: every way its solver takes; a coming, declined or to-be-confirmed one only in its own. */
export function tabsOf(row) {
  if (row.to === null || row.to === undefined) return ['other'];
  if (['coming', 'declined', 'confirm'].includes(row.charge)) return [row.via === 'paypal' ? 'paypal' : 'stripe'];
  const names = new Set((row.ways ?? []).map(way => way.way));
  const keys = TABS.filter(tab => tab.ways.some(way => names.has(way))).map(tab => tab.key);
  return keys.length > 0 ? keys : ['other'];
}

const short = value => (value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value);

export default function PayCard({ me, onChanged }) {
  const due = (me.you_owe ?? []);
  const [tab, setTab] = useState(null);
  const [ticked, setTicked] = useState(() => new Set());
  const [status, setStatus] = useState({});
  const [copied, setCopied] = useState({});
  const [values, setValues] = useState({});
  const [win, setWin] = useState(false);
  const payButton = useRef(null);
  const tabButtons = useRef({});
  const cancelled = useRef(false);
  useEffect(() => () => { cancelled.current = true; }, []);

  const live = due.filter(row => status[row.id]?.state !== 'paid');
  if (live.length === 0) return null;

  const stripeSaved = Boolean(me.pay?.card);
  const paypalSaved = Boolean(me.pay?.saved_paypal);
  const saved = key => (key === 'stripe' ? stripeSaved : key === 'paypal' ? paypalSaved : false);
  const rowsOf = key => live.filter(row => tabsOf(row).includes(key));
  const shownTabs = TABS.filter(t => rowsOf(t.key).length > 0);
  const defaultTab = [stripeSaved ? 'stripe' : null, paypalSaved ? 'paypal' : null].find(key => key && rowsOf(key).length > 0) ?? shownTabs[0]?.key;
  const current = shownTabs.some(t => t.key === tab) ? tab : defaultTab;
  const inTab = rowsOf(current);
  const onWay = row => status[row.id]?.state === 'sent' || row.charge === 'coming';
  const pickable = inTab.filter(row => !onWay(row) && !['declined', 'confirm'].includes(row.charge));
  const chosen = pickable.filter(row => ticked.has(row.id));
  const sum = rows => rows.reduce((total, row) => total + row.amount, 0);
  const solvers = new Set(live.map(row => row.to ?? row.id)).size;
  const boxed = BY_HAND.has(current) ? false : saved(current);
  const declinedHere = inTab.some(row => row.charge === 'declined');

  const pickTab = key => { setTab(key); setTicked(new Set()); };
  const onTabKey = (event, index) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = shownTabs[(index + step + shownTabs.length) % shownTabs.length];
    pickTab(next.key);
    tabButtons.current[next.key]?.focus();
  };

  // The by-hand values are read once per bounty, when its tab is first opened (the same answer as the pay page's).
  useEffect(() => {
    if (!BY_HAND.has(current)) return;
    for (const row of inTab) {
      if (values[row.id] !== undefined) continue;
      setValues(v => ({ ...v, [row.id]: null }));
      fetch(`/api/b/${encodeURIComponent(row.id)}/payment`).then(res => (res.ok ? res.json() : null)).then(answer => {
        const methods = answer?.payees?.find(p => p.login === row.to)?.methods ?? [];
        const kind = current === 'wise' ? 'wise-email' : current === 'github-sponsors' ? 'github-sponsors' : 'wallet';
        const found = methods.find(m => m.kind === kind) ?? null;
        setValues(v => ({ ...v, [row.id]: found }));
      }).catch(() => setValues(v => ({ ...v, [row.id]: null })));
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
      let answer;
      try {
        const res = await fetch(`/api/b/${encodeURIComponent(row.id)}/pay-saved`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amount: row.amount }) });
        answer = await res.json();
      } catch {
        answer = { state: 'refused', message: 'The board did not answer. Nothing was charged. Next: try again.' };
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
    setCopied(c => ({ ...c, [row.id]: true }));
  };

  const heading = solvers === 1 ? `You owe ${live[0].to ?? 'one solver'}` : `You owe ${solvers} solvers · ${live.length} ${plural(live.length, 'payment', 'payments')}`;
  const cardLabel = current === 'paypal' ? 'PayPal' : me.pay?.card;

  const rowView = row => {
    const id = row.id;
    const line = tabsOf(row).includes('other') && !BY_HAND.has(current) ? (row.to_one_of ? 'Choose who to pay' : row.to ? `${row.to} has not set up a way to be paid` : row.title) : row.title;
    const mid = (
      <>
        {row.to ? <Avatar name={row.to} className="av" /> : null}
        <span className="m"><span className="n">{row.to ?? 'Choose'}</span><div className="t">{line}</div>{status[id]?.message ? <div className="t" role="status">{status[id].message}</div> : null}</span>
        <span className="p">${row.amount}</span>
      </>
    );
    if (onWay(row)) {
      return (
        <div className="rw1" key={id}>
          {row.to ? <Avatar name={row.to} className="av" /> : null}
          <span className="m"><span className="n">{row.to ?? 'Choose'}</span><div className="t">{row.title}</div></span>
          <span className="p">${row.amount}</span>
          <span className="way">On its way</span>
        </div>
      );
    }
    if (row.charge === 'confirm') return <div className="rw1" key={id}>{mid}<a className="cp" href={`/b/${encodeURIComponent(id)}/#pay`}>Finish ↗</a></div>;
    if (row.charge === 'declined') return <div className={`rw1 bad`} key={id}>{mid}<a className="cp" href="#pay">Replace</a></div>;
    if (BY_HAND.has(current)) {
      const found = values[id];
      if (current === 'github-sponsors') return <div className="rw1" key={id}>{mid}<a className="cp" href={found?.value ?? '#'}>Open ↗</a></div>;
      const text = found?.value ?? '';
      const label = current === 'wise' ? 'Copy email' : 'Copy address';
      const wallet = current === 'wallet' && found?.chain ? `${found.chain} · ${short(text)}` : null;
      return (
        <div className="rw1" key={id}>
          {mid}
          {wallet ? <span className="t" aria-hidden="true">{wallet}</span> : null}
          <button type="button" className={`cp${copied[id] ? ' done' : ''}`} disabled={!text} onClick={() => copy(row, text)} aria-label={`${label} for ${row.to}`}>{copied[id] ? 'Copied' : label}</button>
        </div>
      );
    }
    if (current === 'other') return <div className="rw1" key={id}>{mid}<a className="cp" href={`/b/${encodeURIComponent(id)}/`}>Open</a></div>;
    if (!saved(current)) return <div className="rw1" key={id}>{mid}<a className="cp" href={`/b/${encodeURIComponent(id)}/#pay`}>Pay ↗</a></div>;
    const isOn = ticked.has(id);
    return (
      <label className="rw1" key={id}>
        <input type="checkbox" checked={isOn} onChange={() => toggle(id)} aria-label={`Pay ${row.to} $${row.amount}, ${row.title}`} />
        {mid}
        {isOn ? null : <a className="cp" href={`/b/${encodeURIComponent(id)}/#pay`}>Pay ↗</a>}
      </label>
    );
  };

  const footer = () => {
    if (BY_HAND.has(current)) {
      return (
        <div className="ft">
          <span className="hint1">Each one shows as paid once the solver confirms.</span>
          {current === 'wise' ? <a className="go" href="https://wise.com/" target="_blank" rel="noreferrer">Open Wise ↗</a> : null}
        </div>
      );
    }
    if (current === 'other') return null;
    const isSaved = saved(current);
    const tag = (
      <a className={`mc${current === 'paypal' ? ' p' : ''}${declinedHere ? ' bad' : ''}`} href="#pay">
        <span className="tile"><span className={`k ${TABS.find(t => t.key === current).tile}`}>{(() => { const Mark = TABS.find(t => t.key === current).Mark; return <Mark size={15} />; })()}</span></span>
        <span>{cardLabel}<br /><span className="x">{declinedHere ? 'Declined' : 'Replace'}</span></span>
      </a>
    );
    if (!isSaved) {
      const nothingSaved = !stripeSaved && !paypalSaved;
      return (
        <div className="ft">
          <a className={`mc add${declinedHere ? ' bad' : ''}`} href="#pay">{current === 'stripe' ? 'Add card' : 'Add PayPal'}</a>
          <span className="hint1">{live.length === 1 ? 'Pay it from here.' : `Pay all ${inTab.length} at once.${nothingSaved ? ' New ones are paid automatically.' : ''}`}</span>
        </div>
      );
    }
    if (declinedHere) {
      return (
        <div className="ft">
          {tag}
          <span className="hint1">{`Replace it to pay all ${inTab.length} at once.`}</span>
        </div>
      );
    }
    const n = chosen.length;
    const total = sum(chosen);
    return (
      <div className="ft">
        {tag}
        <button type="button" className="go" disabled={n === 0} onClick={() => setWin(true)} ref={payButton} aria-live="polite">
          {n === 0 ? 'Pay' : `Pay ${n === 1 ? '' : `${n} · `}$${total}`}
        </button>
      </div>
    );
  };

  return (
    <section className="pc" aria-label="Payments due">
      <div className="hd">
        <div>
          <div className="soft">{heading}</div>
          <div className="a" aria-live="polite">${sum(live)}</div>
        </div>
        {boxed && pickable.length > 0 ? <button type="button" className="lnk" onClick={selectAll}>{allTicked ? 'Clear' : 'Select all'}</button> : null}
      </div>
      {shownTabs.length > 0 ? (
        <div className="tabs" role="tablist" aria-label="Ways to pay">
          {shownTabs.map((t, index) => {
            const count = rowsOf(t.key).filter(row => !onWay(row)).length;
            const Mark = t.Mark;
            return (
              <button key={t.key} type="button" role="tab" id={`tab-${t.key}`} aria-selected={t.key === current} aria-controls="pc-rows" tabIndex={t.key === current ? 0 : -1}
                className={`tab${t.key === current ? ' on' : ''}`} ref={el => { tabButtons.current[t.key] = el; }}
                onClick={() => pickTab(t.key)} onKeyDown={event => onTabKey(event, index)} aria-label={t.name}>
                <span className={`k ${t.tile}`}>{Mark ? <Mark size={15} /> : null}</span>
                <span className="nm">{t.name}</span><span className="c">{count}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="rows" id="pc-rows" role="tabpanel" aria-labelledby={`tab-${current}`}>
        {inTab.map(row => rowView(row))}
      </div>
      {footer()}
      {win && chosen.length > 0 ? (
        <Window rows={chosen} total={sum(chosen)} label={cardLabel} tab={current} Mark={TABS.find(t => t.key === current)?.Mark} onClose={() => { setWin(false); payButton.current?.focus(); }} onPay={() => sendAll(chosen)} />
      ) : null}
    </section>
  );
}

/** The window after Pay, as drawn: one line with the method and the sum, one button, a close cross, Escape closes it. */
function Window({ rows, total, label, tab, Mark, onClose, onPay }) {
  const solvers = new Set(rows.map(row => row.to)).size;
  const first = useRef(null);
  useEffect(() => { first.current?.focus(); }, []);
  const key = event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
  return (
    <div className="ov" onKeyDown={key}>
      <div className="pc-win" role="dialog" aria-modal="true" aria-label={`Pay $${total}`}>
        <button type="button" className="cl" onClick={onClose} aria-label="Close">×</button>
        <h3>{`Pay $${total} to ${solvers} ${plural(solvers, 'solver', 'solvers')}?`}</h3>
        <div className="ln"><span className={`k ${tab === 'stripe' ? 'st' : 'pp'}`}>{Mark ? <Mark size={15} /> : null}</span><span className="m">{label ? `${tab === 'paypal' ? 'PayPal' : 'Stripe'} · ${label}` : ''}</span><span className="p">${total}</span></div>
        <button ref={first} type="button" className="yes" onClick={onPay}>{`Pay $${total}`}</button>
      </div>
    </div>
  );
}
