'use client';
// The solver's card on Your page: what is owed to this person, by poster. It uses the owner's card's classes (.pc, .hd,
// .rows, .rw1, .ft, .go, .lnk, .nob, .way) and is laid out as the approved drawing solver-got-paid-4.html.
import { useState } from 'react';
import { Avatar } from './icons.jsx';
import GotPaidWindow from './GotPaidWindow.jsx';

const plural = (n, one, many) => (n === 1 ? one : many);
const sum = rows => rows.reduce((total, row) => total + row.reward, 0);
// The window's own shape: its amount is the reward.
const windowRow = row => ({ id: row.id, from: row.from, title: row.title, amount: row.reward });

/** The payments that belong on the card: owed to this person, one payment (not a choice between several solvers). */
export function cardRows(list) {
  return (list ?? []).filter(row => row.stage === 'due' && !row.one_of);
}

/** The poster whose oldest payment is oldest comes first; within a poster, the oldest payment first. */
export function sortedRows(rows) {
  const first = new Map();
  for (const row of rows) first.set(row.from, Math.min(first.get(row.from) ?? Infinity, Date.parse(row.since)));
  return rows.slice().sort((a, b) =>
    (first.get(a.from) - first.get(b.from)) || (a.from < b.from ? -1 : a.from > b.from ? 1 : 0) || (Date.parse(a.since) - Date.parse(b.since)));
}

export default function GotPaidCard({ list, onPaid }) {
  const rows = sortedRows(cardRows(list));
  const [ticked, setTicked] = useState(() => new Set());
  const [refused, setRefused] = useState({});
  const [win, setWin] = useState(null); // the rows the window answers for
  if (rows.length === 0) return null;

  // Only a payment that does not go by itself can be confirmed; "Automatic" rows have no tick box.
  const confirmable = rows.filter(row => !row.automatic);
  const multi = confirmable.length >= 2;
  const posters = new Set(rows.map(row => row.from)).size;
  const chosen = multi ? confirmable.filter(row => ticked.has(row.id)) : confirmable;
  const allTicked = multi && confirmable.every(row => ticked.has(row.id));
  const heading = posters === 1 ? `${rows[0].from} owes you` : `${posters} people owe you · ${rows.length} ${plural(rows.length, 'payment', 'payments')}`;

  const toggle = id => setTicked(set => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const selectAll = () => setTicked(allTicked ? new Set() : new Set(confirmable.map(row => row.id)));
  const paid = row => {
    setTicked(set => { const next = new Set(set); next.delete(row.id); return next; });
    setRefused(current => { const next = { ...current }; delete next[row.id]; return next; });
    onPaid?.(row);
  };
  const refuse = (row, message) => {
    // A refused row loses its tick; its message stays under the title until it is ticked again.
    setTicked(set => { const next = new Set(set); next.delete(row.id); return next; });
    setRefused(current => ({ ...current, [row.id]: message }));
  };

  return (
    <section className="pc" aria-label="Owed to you">
      <div className="hd">
        <div>
          <div className="soft">{heading}</div>
          <div className="a" aria-live="polite">${sum(rows)}</div>
        </div>
        {multi ? <button type="button" className="lnk" onClick={selectAll}>{allTicked ? 'Clear' : 'Select all'}</button> : null}
      </div>
      <div className="rows">
        {rows.map(row => {
          const cells = (
            <>
              <Avatar name={row.from} className="av" />
              <div className="m"><div className={row.gone ? 'n whole' : 'n'}>{row.gone ? row.title : row.from}</div><div className={row.gone ? 't whole' : 't'}>{row.gone ? `from @${row.from}` : row.title}</div>{refused[row.id] ? <div className="t" role="alert">{refused[row.id]}</div> : null}</div>
              {row.automatic ? <span className="way">Automatic</span> : null}
              <span className="p">${row.reward}</span>
            </>
          );
          if (!multi) return <div className="rw1" key={row.id}>{cells}</div>;
          if (row.automatic) return <div className="rw1" key={row.id}><span className="nob" aria-hidden="true" />{cells}</div>;
          return (
            <label className="rw1" key={row.id}>
              <input type="checkbox" checked={ticked.has(row.id)} onChange={() => toggle(row.id)} aria-label={`${row.from}, ${row.title}, $${row.reward}`} />
              {cells}
            </label>
          );
        })}
      </div>
      {confirmable.length > 0 ? (
        <div className="ft">
          <button type="button" className="go" disabled={multi && chosen.length === 0} onClick={() => setWin(chosen.map(windowRow))} aria-live="polite">
            {multi && chosen.length > 0 ? `I got paid · $${sum(chosen)}` : 'I got paid'}
          </button>
        </div>
      ) : null}
      {win !== null ? (
        <GotPaidWindow rows={win} onClose={() => setWin(null)} onPaid={paid} onRefused={refuse} />
      ) : null}
    </section>
  );
}
