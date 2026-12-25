'use client';
// The solver's one banner, the first that applies (4d(i), design/solver.html and solver-connect.html): a payment an owner
// recorded that waits for this person's answer, else what is owed while nothing can receive it, else none.
import { useState } from 'react';
import { Avatar } from './icons.jsx';

export default function SolverBanner({ me, setMe, onAdd }) {
  const [message, setMessage] = useState(null);
  const arrive = (me.to_confirm ?? []).find(row => !row.not_arrived) ?? null;
  const owed = me.owed_to_you?.[0] ?? null;
  const canReceive = (me.pay.set_up && me.pay.solver?.ready) || (me.paypal.set_up && me.paypal.connected) || me.methods.length > 0;
  const answer = async (row, says) => {
    setMessage(null);
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(row.id)}/receipt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ says }) });
      const body = await response.json();
      if (!response.ok) { setMessage(body.error); return; }
      const notArrived = says === 'not-received';
      setMe(current => ({
        ...current,
        to_confirm: notArrived ? current.to_confirm.map(item => item.id === row.id ? { ...item, not_arrived: true } : item) : current.to_confirm.filter(item => item.id !== row.id),
        solutions: { ...current.solutions, list: current.solutions.list.map(item => item.id === row.id ? { ...item, needs_confirm: false, not_arrived: notArrived } : item) }
      }));
    } catch {
      setMessage('Omakase Box could not be reached. Nothing changed. Next: try again.');
    }
  };
  if (arrive !== null) {
    return (
      <div className="act night" data-banner="arrive">
        <Avatar name={arrive.from} className="av" />
        <div className="m">
          <div className="soft">{`${arrive.from} says you were paid`}</div>
          <div className="a">${arrive.amount}</div>
          <div className="soft sm">{arrive.title}</div>
          {message ? <div role="status" className="sm">{message}</div> : null}
        </div>
        <div className="bs">
          <button type="button" className="btn" onClick={() => answer(arrive, 'received')}><span>Yes, it arrived</span></button>
          <button type="button" className="btn line" onClick={() => answer(arrive, 'not-received')}><span>Not yet</span></button>
        </div>
      </div>
    );
  }
  if (owed !== null && !canReceive) {
    return (
      <div className="act night" data-banner="connect">
        <Avatar name={owed.from} className="av" />
        <div className="m">
          <div className="soft">{`${owed.from} owes you`}</div>
          <div className="a">${owed.amount}</div>
          <div className="soft sm">{owed.title}<span data-line style={{ display: 'block' }}>Add a way to get paid.</span></div>
        </div>
        <div className="bs"><button type="button" className="btn" onClick={onAdd}><span>Add a way</span></button></div>
      </div>
    );
  }
  return null;
}
