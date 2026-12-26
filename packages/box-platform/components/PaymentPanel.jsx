'use client';
// The bounty page's side card: the reward, where its payment stands, and the one action this visitor has. The requests
// and rules are the ones this card always made (the pay window, Stripe and PayPal, confirming, withdrawing, removing);
// what is drawn follows the design's states. The answer for this visitor comes from the server, and it is passed up.
import { useEffect, useRef, useState } from 'react';
import PayWindow from './PayWindow.jsx';
import GotPaidWindow from './GotPaidWindow.jsx';
import CopyButton from './CopyButton.jsx';
import { Avatar, AutoPayIcon, CopyIcon, DollarIcon, GitHubMark, PersonIcon } from './icons.jsx';
import { Quiet } from './ui.jsx';
import { sideState, chipFor } from './side-state.js';
import { timedFetch } from './timedFetch.js';

/** The chip at the top of the page and its tone, from the shared words (side-state.js): anything without a chip reads Open. */
export function chipOf(view, b, state) {
  const chip = chipFor(sideState(view, b, b.amount, state).kind) ?? { text: 'Open', tone: 'green' };
  return [chip.text, chip.tone];
}

/** The payment fact: how the reward is paid by the rails it can use, or how it was paid once it is. */
function paymentFact(view, b) {
  const rec = view?.payment?.recorded_paid ?? null;
  if (rec !== null) {
    if (rec.source === 'stripe' || rec.source === 'paypal') return view.payment.charge?.origin === 'owner' ? 'One click' : 'Automatic';
    return 'By hand';
  }
  const rails = b.automatic_with ?? [];
  if (rails.length > 0) return 'Automatic';
  return view?.role === 'owner' ? 'You pay' : `${b.poster} pays`;
}

/** What did not go through, in one line. Only the owner is told the maximum. */
function chargeNote(view) {
  const p = view?.payment;
  const charge = p?.charge ?? null;
  if (charge === null || p.recorded_paid !== null || p.owed === null) return null;
  const to = p.owed.to ?? 'The solver';
  switch (charge.state) {
    case 'declined': return 'The card was declined.';
    case 'solver-not-ready': case 'solver-disconnected': return `${to} can't take automatic payments yet.`;
    case 'refused-over-limit': return view.role === 'owner' ? 'Above your maximum.' : null;
    case 'stripe-refused': return 'Stripe refused it.';
    case 'provider-refused': return 'PayPal refused it.';
    case 'charging': return 'Payment on its way.';
    default: return null;
  }
}

/** PF32: removing a listed bounty, asked once. It leaves the board; the GitHub issue and its pull requests are not touched. */
function RemoveWindow({ id, onClose }) {
  const ref = useRef(null);
  const [error, setError] = useState(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  const remove = async () => {
    setError(null);
    try {
      const response = await timedFetch(`/api/b/${encodeURIComponent(id)}/remove`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const body = await response.json();
      if (response.ok) window.location.href = '/me/#bounties'; else setError(body.error);
    } catch {
      setError('Omakase Box could not be reached. Nothing changed. Next: try again.');
    }
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-label="Remove this bounty?" data-remove-window className="m-0 sm:m-auto w-full max-w-none sm:max-w-[30rem] max-sm:h-full max-sm:max-h-none bg-card text-ink sm:rounded-2xl border border-line p-0 backdrop:bg-black/35">
      <header className="flex justify-between items-center px-5 py-3.5 border-b border-line"><h2 className="font-medium">Remove this bounty?</h2><button type="button" aria-label="Close" className="text-soft text-lg" onClick={onClose}>✕</button></header>
      <div className="px-5 py-5 flex flex-col gap-4">
        <p className="text-sm text-soft">It leaves Omakase Box, the feed and agents&apos; searches. The GitHub issue and its pull requests are not touched; you can close the issue on GitHub yourself.</p>
        <button type="button" data-window-action onClick={remove} className="w-full rounded-full px-5 py-2.5 font-medium" style={{ background: 'var(--color-danger)', color: 'var(--color-danger-ink)' }}>Remove it</button>
        <button type="button" onClick={onClose} className="w-full rounded-full px-5 py-2.5 font-medium bg-card text-ink border border-line">Keep it</button>
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </dialog>
  );
}

export default function PaymentCard({ id, b, amount, changed, state, issue, onView }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [paying, setPaying] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [answering, setAnswering] = useState(false);
  // The payment status: 'pending' (not read yet), 'failed' (no answer, or a time limit), or 'read'.
  const [status, setStatus] = useState('pending');
  const [trying, setTrying] = useState(false);
  const load = async () => {
    try {
      const response = await timedFetch(`/api/b/${encodeURIComponent(id)}/payment`);
      if (!response.ok) throw new Error('no answer');
      const answer = await response.json();
      setView(answer);
      setStatus('read');
    } catch {
      // A read that fails after a good one keeps what was shown.
      setStatus(current => (current === 'read' ? current : 'failed'));
    } finally {
      setTrying(false);
    }
  };
  const retry = () => { setTrying(true); load(); };
  useEffect(() => {
    load();
    if (window.location.hash === '#pay') setPaying(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  // The page's track, chip and solutions read the same answer, and say whether it was read.
  useEffect(() => { onView?.(view, status); }, [view, status, onView]);

  const post = async (path, body) => {
    setError(null);
    try {
      const response = await timedFetch(`/api/b/${encodeURIComponent(id)}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const answer = await response.json();
      if (response.ok) setView(answer); else setError(answer.error);
    } catch {
      setError('Omakase Box could not be reached. Nothing changed. Next: try again.');
    }
  };
  const toStripe = async path => {
    setError(null);
    try {
      const response = await timedFetch(`/api/b/${encodeURIComponent(id)}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const body = await response.json();
      if (!response.ok) setError(body.error);
      else if (body.url) window.location.href = body.url;
      else window.location.reload();
    } catch {
      setError('Omakase Box could not be reached. Nothing was charged. Next: try again.');
    }
  };
  const openWindow = () => { setPaying(true); if (window.location.hash !== '#pay') window.history.replaceState(null, '', '#pay'); };
  const closeWindow = () => { setPaying(false); if (window.location.hash === '#pay') window.history.replaceState(null, '', window.location.pathname + window.location.search); load(); };

  const owed = view?.payment.owed ?? null;
  const owes = view !== null && view.role === 'owner' && owed !== null && view.payment.recorded_paid === null && amount > 0 && b.approval?.state !== 'pending';
  // A listed bounty with candidates: the owner chooses; nothing is owed to anyone yet.
  const chooses = view !== null && view.role === 'owner' && view.payment.state === 'owner-chooses' && view.payees.length > 0 && amount > 0 && b.approval?.state !== 'pending';
  const side = sideState(view, b, amount, state);
  // Not owed until the poster says so, and they may pay it from here.
  const confirms = view !== null && view.role === 'owner' && view.payment.confirm !== undefined && amount > 0 && b.approval?.state !== 'pending';
  // A payment on its way (the run will charge it, no one clicks): no Pay button, and the amount says so.
  const coming = view?.needs === 'coming';
  const note = coming ? null : chargeNote(view);
  // The solver's answer to a payment owed to them (or one the owner recorded by hand): one window, "I got paid".
  const gotPaid = view?.can_answer && view.receipt?.says !== 'received' && (side.kind === 'owed' || side.kind === 'marked-solver');
  // The prompt names this bounty's own address on the board. Its wording is approved by the owner.
  const copy = `Solve this bounty with Omakase Box: ${typeof window === 'undefined' ? '' : window.location.origin}/b/${b.id}/`;
  const approval = b.approval?.approve_with;

  // Not read yet, or no answer: the amount, the GitHub link and who posted it. Nothing about paying is shown until the status is read.
  if (view === null) {
    return (
      <aside className="side" aria-label="Summary">
        <div data-payment data-status={status}>
          {amount > 0 ? <div className="amt" data-standing>${amount}</div> : <div className="text-base font-medium" data-standing>No reward</div>}
          {status === 'failed' ? (
            <>
              <div className="soft sm" data-say>{trying ? 'Loading…' : 'Couldn’t load the status'}</div>
              <button type="button" data-side className="btn w f" disabled={trying} onClick={retry}><span>Try again</span></button>
            </>
          ) : null}
        </div>
        <a href={issue} rel="nofollow noopener" data-issue className="btn line w" style={{ marginTop: 12 }}><GitHubMark size={16} /><span>View on GitHub</span></a>
        <div className="facts">
          <div><PersonIcon /><span className="soft">Posted by</span><b><Avatar name={b.poster} />{b.poster}</b></div>
        </div>
      </aside>
    );
  }

  return (
    <aside className="side" aria-label="Summary">
      <div data-payment>
        {side.label && amount > 0 ? <div className="soft sm">{side.label}</div> : null}
        {amount > 0 ? <div className="amt" data-standing>${amount}</div> : <div className="text-base font-medium" data-standing>No reward</div>}
        {side.sub && amount > 0 ? <div className="soft sm">{side.sub}</div> : null}
        {changed ? <p data-reward-changed className="soft sm" style={{ marginTop: 12 }}>The issue now says ${changed.issue}. {b.poster} decides which to pay.</p> : null}
        {note ? <p data-charge-why className="soft sm" style={{ marginTop: 12 }}>{note}</p> : null}

        {coming ? <p data-on-its-way className="soft sm" style={{ marginTop: 12 }}>{`$${amount} on its way`}</p> : null}
        {(owes || chooses || confirms) && !coming ? (
          <button type="button" data-pay onClick={openWindow} className="btn w f">
            <span>{side.kind === 'owe' || side.kind === 'confirm' ? `Pay $${amount}` : 'Choose who to pay'}</span>
          </button>
        ) : null}
        {side.kind === 'pending' && approval ? <CopyButton text={approval} label="Copy approval comment" className="btn w f" /> : null}
        {side.kind === 'open' || side.kind === 'none' ? (
          <>
            <CopyButton text={copy} label="Copy prompt" className="btn w f"><CopyIcon size={16} /></CopyButton>
            <p className="soft xs center" style={{ marginTop: 8 }}>Paste it into your coding agent to solve this.</p>
          </>
        ) : null}
        {side.kind === 'owed-unpayable' ? <a className="btn w f" href="/me/#get-paid"><span>Get paid</span></a> : null}
        {view?.can_authenticate ? <button type="button" onClick={() => toStripe('authenticate')} className="btn w f">Finish on Stripe</button> : null}
        {view?.role === 'owner' && view.paypal_action_url ? <a href={view.paypal_action_url} rel="nofollow noopener noreferrer" className="btn w f">Continue on PayPal</a> : null}
        {gotPaid ? <button type="button" data-got-paid onClick={() => setAnswering(true)} className="btn line w f"><span>I got paid</span></button> : null}

        <a href={issue} rel="nofollow noopener" data-issue className="btn line w" style={{ marginTop: 12 }}><GitHubMark size={16} /><span>View on GitHub</span></a>
        {error ? <p role="alert" className="mt-3 text-sm">{error}</p> : null}
      </div>

      <div className="facts">
        <div><PersonIcon /><span className="soft">Posted by</span><b><Avatar name={b.poster} />{b.poster}</b></div>
        {amount > 0 ? <div>{paymentFact(view, b).startsWith('Automatic') ? <AutoPayIcon /> : <DollarIcon size={16} />}<span className="soft">Payment</span><b>{paymentFact(view, b)}</b></div> : null}
      </div>

      <div className="soft xs" style={{ marginTop: 16 }}>
        {view?.can_answer && view.receipt ? <p><Quiet onClick={() => post('receipt', { says: null })}>Withdraw my answer</Quiet></p> : null}
        {b.pay_on_merge?.edited_comments_ignored && view?.role === 'owner' ? <p data-edited-ignored>An edited comment was ignored. Post a new one.</p> : null}
        {view?.can_remove ? (
          <p style={{ marginTop: 12 }}>
            <button type="button" data-remove onClick={() => setRemoving(true)} className="text-sm underline">Remove this bounty</button>
          </p>
        ) : null}
      </div>

      {answering && view !== null ? <GotPaidWindow rows={[{ id, amount, from: b.poster, title: view.title }]} onClose={() => setAnswering(false)} onPaid={(row, answer) => setView(answer)} onRefused={(row, message) => setError(message)} /> : null}
      {view !== null && view.role === 'owner' ? <PayWindow id={id} open={paying} onClose={closeWindow} onChange={setView} /> : null}
      {removing ? <RemoveWindow id={id} onClose={() => setRemoving(false)} /> : null}
    </aside>
  );
}
