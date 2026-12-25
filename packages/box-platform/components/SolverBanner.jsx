'use client';
// The solver's one banner, the first that applies (4d(i), design/solver.html and solver-connect.html): what is owed while
// nothing can receive it, else none.
import { Avatar } from './icons.jsx';

export default function SolverBanner({ me, onAdd }) {
  const owed = me.owed_to_you?.[0] ?? null;
  const canReceive = (me.pay.set_up && me.pay.solver?.ready) || (me.paypal.set_up && me.paypal.connected) || me.methods.length > 0;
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
