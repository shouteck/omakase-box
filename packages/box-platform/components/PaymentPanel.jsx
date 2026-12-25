'use client';
// The bounty page's side card: the reward, where its payment stands, and the one action this visitor has. The requests
// and rules are the ones this card always made (the pay window, Stripe and PayPal, confirming, withdrawing, removing);
// what is drawn follows the design. The answer for this visitor comes from the server, and it is passed up to the page.
import { useEffect, useRef, useState } from 'react';
import PayWindow from './PayWindow.jsx';
import CopyButton from './CopyButton.jsx';
import { Avatar, GitHubMark } from './icons.jsx';
import { Quiet } from './ui.jsx';
import { CHARGE_WORDS } from '../src/charge-words.ts';

const RAIL = { stripe: 'Stripe', paypal: 'PayPal' };
const dayMonth = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const mergedNumber = b => b.solutions.find(s => s.state === 'merged')?.number;

/** Which of the design's side states this visitor is in, with the words for each. Pure: it only reads the answer. */
export function sideState(view, b, amount, state) {
  const pending = b.approval?.state === 'pending';
  if (amount === 0) return { kind: 'none', label: 'Reward', value: 'No reward' };
  if (pending) return { kind: 'pending', label: 'Not approved yet', sub: `Not promised until ${b.poster} approves it.` };
  const p = view?.payment ?? null;
  const number = mergedNumber(b);
  const accepted = number === undefined ? 'The solution was accepted.' : `Solution #${number} was accepted.`;
  if (view === null || p === null) return { kind: 'open', label: 'Reward', sub: 'Paid when a solution is accepted.' };
  if (p.owed === null) {
    if (state === 'closed-none') return { kind: 'closed', label: 'Closed. Nothing is owed.' };
    if (p.state === 'owner-chooses') return view.role === 'owner'
      ? { kind: 'chooses', label: 'You choose whom to pay', sub: `${view.payees.length} ${view.payees.length === 1 ? 'solution' : 'solutions'} linked to the issue.` }
      : { kind: 'open', label: 'The owner chooses whom to pay', sub: 'From every pull request linked to the issue.' };
    return { kind: 'open', label: 'Reward', sub: 'Paid when a solution is accepted.' };
  }
  const { owed, recorded_paid: recorded, solver_says: says } = p;
  const to = owed.to ?? 'one solver';
  const several = p.state === 'owner-decides';
  const owner = view.role === 'owner';
  const payee = view.role === 'payee';
  if (recorded === null) {
    if (owner) return several
      ? { kind: 'owe-several', label: 'You owe one solver', sub: 'Choose who to pay.' }
      : { kind: 'owe', label: `You owe ${to}`, sub: accepted };
    if (payee) {
      const me = view.payees?.find(one => one.login === view.viewer);
      return { kind: me && me.methods.length > 0 ? 'owed' : 'owed-unpayable', label: "You're owed", sub: accepted };
    }
    return several ? { kind: 'owed', label: 'Owed to one solver', sub: 'The owner chooses whom to pay.' } : { kind: 'owed', label: `Owed to ${to}`, sub: accepted };
  }
  if (recorded.source === 'stripe' || recorded.source === 'paypal') return { kind: 'paid', label: `Paid to ${payee ? 'you' : to}`, sub: `${dayMonth(recorded.at)}, through ${RAIL[recorded.source]}.` };
  if (says?.word === 'received') return { kind: 'confirmed', label: `Paid to ${to}`, sub: `${says.by} confirmed it arrived.` };
  if (payee) return { kind: 'marked-solver', label: 'Marked as paid', sub: 'Did it arrive?' };
  return { kind: owner ? 'marked-owner' : 'marked', label: 'Marked as paid', sub: `Waiting for ${to} to confirm it arrived.` };
}

/** The payment fact in the side card: what happens to the reward, by the rails it can use, or how it was paid. */
function paymentFact(view, b) {
  const rec = view?.payment?.recorded_paid ?? null;
  if (rec !== null) {
    if (rec.source === 'stripe' || rec.source === 'paypal') return view.payment.charge?.origin === 'owner' ? 'One click' : 'Automatic';
    return 'By hand';
  }
  const rails = b.automatic_with ?? [];
  if (rails.includes('stripe') && rails.includes('paypal')) return 'Automatic';
  if (rails.length === 1) return `Automatic, ${RAIL[rails[0]]} only`;
  return view?.role === 'owner' ? 'You pay' : `${b.poster} pays`;
}

const CHIP = { open: ['Open', 'green'], chooses: ['Open', 'green'], owed: ['Payment due', 'blue'], 'owed-unpayable': ['Payment due', 'blue'], owe: ['Payment due', 'blue'], 'owe-several': ['Payment due', 'blue'], paid: ['Paid', 'green'], confirmed: ['Paid', 'green'], marked: ['Paid', 'green'], 'marked-owner': ['Paid', 'green'], 'marked-solver': ['Paid', 'green'], closed: ['Closed', ''], pending: ['Not approved yet', ''] };

/** The chip at the top of the page: which state of the bounty it is. */
export function chipOf(view, b, state) {
  const side = sideState(view, b, b.amount, state);
  if (side.kind === 'pending') return CHIP.pending;
  if (state === 'closed-none' || side.kind === 'closed') return CHIP.closed;
  return CHIP[side.kind] ?? ['Open', 'green'];
}

/** PF32: removing a listed bounty, asked once. It leaves the board; the GitHub issue and its pull requests are not touched. */
function RemoveWindow({ id, onClose }) {
  const ref = useRef(null);
  const [error, setError] = useState(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  const remove = async () => {
    setError(null);
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(id)}/remove`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const body = await response.json();
      if (response.ok) window.location.href = '/me/#bounties'; else setError(body.error);
    } catch {
      setError('The board could not be reached. Nothing changed. Next: try again.');
    }
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-label="Remove this bounty from the board?" data-remove-window className="m-0 sm:m-auto w-full max-w-none sm:max-w-[30rem] max-sm:h-full max-sm:max-h-none bg-card text-ink sm:rounded-2xl border border-line p-0 backdrop:bg-black/35">
      <header className="flex justify-between items-center px-5 py-3.5 border-b border-line"><h2 className="font-medium">Remove this bounty from the board?</h2><button type="button" aria-label="Close" className="text-soft text-lg" onClick={onClose}>✕</button></header>
      <div className="px-5 py-5 flex flex-col gap-4">
        <p className="text-sm text-soft">It leaves the board, the feed and agents&apos; searches. The GitHub issue and its pull requests are not touched; you can close the issue on GitHub yourself.</p>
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
  const load = () => fetch(`/api/b/${encodeURIComponent(id)}/payment`).then(async response => { if (response.ok) setView(await response.json()); });
  useEffect(() => {
    load().catch(() => setError('The board could not be reached. Next: reload this page.'));
    if (window.location.hash === '#pay') setPaying(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  // The page's track and chip read the same answer.
  useEffect(() => { onView?.(view); }, [view, onView]);

  const post = async (path, body) => {
    setError(null);
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(id)}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const answer = await response.json();
      if (response.ok) setView(answer); else setError(answer.error);
    } catch {
      setError('The board could not be reached. Nothing changed. Next: try again.');
    }
  };
  const toStripe = async path => {
    setError(null);
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(id)}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const body = await response.json();
      if (!response.ok) setError(body.error);
      else if (body.url) window.location.href = body.url;
      else window.location.reload();
    } catch {
      setError('The board could not be reached. Nothing was charged. Next: try again.');
    }
  };
  const openWindow = () => { setPaying(true); if (window.location.hash !== '#pay') window.history.replaceState(null, '', '#pay'); };
  const closeWindow = () => { setPaying(false); if (window.location.hash === '#pay') window.history.replaceState(null, '', window.location.pathname + window.location.search); load(); };

  const owed = view?.payment.owed ?? null;
  const owes = view !== null && view.role === 'owner' && owed !== null && view.payment.recorded_paid === null && amount > 0;
  // A listed bounty with candidates: the owner chooses; nothing is owed to anyone yet.
  const chooses = view !== null && view.role === 'owner' && view.payment.state === 'owner-chooses' && view.payees.length > 0 && amount > 0;
  const side = sideState(view, b, amount, state);
  const charge = view?.payment.charge ?? null;
  const why = amount > 0 && charge !== null && charge.state !== 'looked' && view.payment.recorded_paid === null ? charge.words : null;
  const confirm = view?.can_answer && view.receipt?.says !== 'received' && view.payment.recorded_paid !== null;
  // The prompt names this bounty's own address on the board. Its wording is a proposal until the owner approves it.
  const copy = `Solve this bounty with Omakase Box: ${typeof window === 'undefined' ? '' : window.location.origin}/b/${b.id}/`;
  const approval = b.approval?.approve_with;

  return (
    <aside className="side" aria-label="Summary">
      <div data-payment>
        <div className="soft sm">{side.label}</div>
        {amount > 0 ? <div className="amt" data-standing>${amount}</div> : <div className="amt text-base" data-standing>{side.value}</div>}
        {side.sub ? <div className="soft sm">{side.sub}</div> : null}
        {why ? <p data-charge-why className="soft sm" style={{ marginTop: 12 }}>{why}</p> : null}
        {changed ? <p data-reward-changed className="soft sm" style={{ marginTop: 12 }}>This bounty was listed at ${changed.promised}, and its issue now says ${changed.issue}. Nothing is charged on merge while they differ. The owner chooses which to pay.</p> : null}

        {owes || chooses ? (
          <button type="button" data-pay onClick={openWindow} className="btn w f">
            <span>{side.kind === 'owe' ? `Pay $${amount}` : 'Choose who to pay'}</span>
          </button>
        ) : null}
        {side.kind === 'pending' && approval ? <CopyButton text={approval} label="Copy approval comment" className="btn w f" /> : null}
        {side.kind === 'none' || side.kind === 'open' ? <CopyButton text={copy} label="Copy prompt" className="btn w f" /> : null}
        {side.kind === 'owed-unpayable' ? <a className="btn w f" href="/me/#get-paid"><span>Get paid</span></a> : null}
        {side.kind === 'owed-unpayable' ? <p className="soft xs center" style={{ marginTop: 8 }}>Add a way to get paid.</p> : null}
        {view?.can_authenticate ? <button type="button" onClick={() => toStripe('authenticate')} className="btn w f">Finish on Stripe</button> : null}
        {view?.role === 'owner' && view.paypal_action_url ? <a href={view.paypal_action_url} rel="nofollow noopener noreferrer" className="btn w f">Continue on PayPal</a> : null}
        {confirm ? <button type="button" data-confirm onClick={() => post('receipt', { says: 'received' })} className="btn w f"><span>Yes, it arrived</span></button> : null}
        {view?.role === 'owner' && view.payment.recorded_paid !== null && view.can_withdraw ? <p style={{ marginTop: 12, textAlign: 'center' }}><Quiet onClick={() => post('paid', { withdraw: true })}>Undo</Quiet></p> : null}

        <a href={issue} rel="nofollow noopener" data-issue className="btn line w" style={{ marginTop: 8 }}><GitHubMark size={16} /><span>View on GitHub</span></a>
        {error ? <p role="alert" className="mt-3 text-sm">{error}</p> : null}
      </div>

      <div className="facts">
        <div><span className="soft">Posted by</span><b><Avatar name={b.poster} />{b.poster}</b></div>
        <div><span className="soft">Payment</span><b>{paymentFact(view, b)}</b></div>
      </div>

      <div className="soft xs" style={{ marginTop: 16 }}>
        {view?.can_answer && view.receipt ? <p><Quiet onClick={() => post('receipt', { says: null })}>Withdraw my answer</Quiet></p> : null}
        {view?.can_record ? <p>Recording a payment is the same as running <code>omakase-box config set paid {id}</code>. Recording moves no money.</p> : null}
        {b.pay_on_merge?.edited_comments_ignored && view?.role === 'owner' ? <p data-edited-ignored>
          {b.pay_on_merge.edited_comments_ignored.note} Ignored: {b.pay_on_merge.edited_comments_ignored.comments.map(n => <a key={n} className="mr-2" href={`${b.links.issue}#issuecomment-${n}`} rel="nofollow noopener">comment {n}</a>)}
        </p> : null}
        {b.pay_on_merge?.reasons.includes(CHARGE_WORDS['solver-not-ready']) && b.owed_now ? <div data-automatic-charge-off>
          <p>{CHARGE_WORDS['solver-not-ready']} After connection, post a new omakase pay issue comment, or pay outside and record it with omakase paid. One-click Checkout for posted bounties, including prepared imports, requires a verified landing first.</p>
          <p className="mt-2 flex flex-wrap gap-x-3">
            <a href={b.owed_now.payout_setup_urls.stripe}>Connect Stripe payouts</a>
            <a href={b.owed_now.payout_setup_urls.paypal}>Connect PayPal payouts</a>
          </p>
        </div> : null}
        {view?.can_remove ? (
          <p style={{ marginTop: 12 }}>
            <button type="button" data-remove onClick={() => setRemoving(true)} className="text-sm underline">Remove from the board</button>
            <span className="block mt-1">Possible until a linked pull request is merged. The GitHub issue is not touched.</span>
          </p>
        ) : null}
      </div>

      {view !== null && view.role === 'owner' ? <PayWindow id={id} open={paying} onClose={closeWindow} onChange={setView} /> : null}
      {removing ? <RemoveWindow id={id} onClose={() => setRemoving(false)} /> : null}
    </aside>
  );
}
