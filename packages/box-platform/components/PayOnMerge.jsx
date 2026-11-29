'use client';
// Stripe on Your page (PF19): the solver's connection, a row with its status; the owner's pay on merge,
// one card and a table of repositories. Per-bounty approval comments can also authorize listed bounties.
import { useEffect, useRef, useState } from 'react';
import { countryName, STRIPE_COUNTRIES } from '../src/pay-ways.ts';
import Dialog from './Dialog.jsx';
import { Badge, Button, Empty, Row, Rows, Table } from './ui.jsx';

const FIELD = 'block w-full border border-line bg-surface px-3 py-2 rounded-xl';
const fmtDay = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A call to the board's pay routes; the answer's `pay` replaces the page's. */
function usePayCall(setPay) {
  const [message, setMessage] = useState(null);
  const call = async (path, body = {}) => {
    setMessage(null);
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const answer = await response.json();
      if (!response.ok) { setMessage(answer.error); return null; }
      if (answer.pay) setPay(answer.pay);
      return answer;
    } catch {
      setMessage('The board could not be reached. Nothing changed. Next: try again.');
      return null;
    }
  };
  const leave = async (path, body) => { const answer = await call(path, body); if (answer?.url) window.location.href = answer.url; };
  return { call, leave, message };
}

const Said = ({ message }) => (message ? <p role="status" className="mt-3 max-w-prose">{message}</p> : null);

/** The solver's Stripe row, under One click. Back from Stripe's page, it reads whether Stripe now says the account is ready. */
export function StripeRow({ pay, setPay }) {
  const [country, setCountry] = useState('US');
  const { call, leave, message } = usePayCall(setPay);
  useEffect(() => {
    if (pay.set_up && pay.solver?.connected && !pay.solver.ready) call('/api/me/stripe/read');
  // Once, on arrival.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!pay.set_up || pay.stripe_set_up === false) return <Row icon="S" tone="stripe" title="Stripe" detail="Not set up on this board yet." />;
  const { connected, ready } = pay.solver;
  const status = ready ? <Badge tone="ok">Connected</Badge> : connected ? <Badge tone="wait">Stripe is checking your details</Badge> : <Badge>Not connected</Badge>;
  return (
    <>
      <Row icon="S" tone="stripe" title="Stripe" id="stripe"
        detail={ready ? 'Your own Stripe account. Stripe\'s fee comes out of the reward.' : connected ? 'Owners can pay you once Stripe has checked your details.' : 'Your own Stripe account, for a bank account in a supported country. Stripe\'s fee comes out of the reward.'}
        actions={<>{status}{ready ? null : (
          <>
            {connected ? null : (
              <label className="sr-only" htmlFor="country">Country of your bank account</label>
            )}
            {connected ? null : (
              <select id="country" name="country" className="border border-line bg-surface rounded-full px-3 py-1 text-sm" value={country} onChange={event => setCountry(event.target.value)}>
                {STRIPE_COUNTRIES.map(code => <option key={code} value={code}>{countryName(code)}</option>)}
              </select>
            )}
            <Button primary={!connected} onClick={() => leave('/api/me/stripe/connect', { country })}>{connected ? 'Continue on Stripe' : 'Connect'}</Button>
          </>
        )}</>}
      />
      <Said message={message} />
    </>
  );
}

/** Turn a repository on, or change its reward. The repositories offered are only those where you posted bounties (PF20): nothing is typed. */
function RepositoryDialog({ open, onClose, editing, repositories, yours, save }) {
  const offered = yours.filter(entry => !repositories.some(on => on.repository.toLowerCase() === entry.repository.toLowerCase()));
  const [chosen, setChosen] = useState('');
  const [reward, setReward] = useState('');
  useEffect(() => {
    if (!open) return;
    const first = editing ? null : offered[0] ?? null;
    setChosen(editing?.repository ?? first?.repository ?? '');
    setReward(String(editing?.limit ?? first?.reward ?? ''));
  // When it opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing]);
  const choose = entry => { setChosen(entry.repository); setReward(String(entry.reward)); };
  const submit = async event => {
    event.preventDefault();
    const others = repositories.filter(entry => entry.repository.toLowerCase() !== chosen.toLowerCase());
    if (await save([...others, { repository: chosen, limit: Number(reward) }])) onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} title={editing ? `Reward on ${editing.repository}` : 'Add a repository'} onSubmit={submit} submit={editing ? 'Save' : 'Add'}>
      {editing ? null : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1">Your repositories with bounties</legend>
          {offered.map(entry => (
            <label key={entry.repository} className={`flex items-center gap-3 border rounded-xl px-3 py-2.5 ${chosen === entry.repository ? 'border-ink' : 'border-line'}`}>
              <input type="radio" name="repository" value={entry.repository} checked={chosen === entry.repository} onChange={() => choose(entry)} />
              <span className="flex-1 min-w-0 break-all">{entry.repository}</span>
              <span className="text-sm text-soft whitespace-nowrap">{entry.open === 1 ? '1 open' : `${entry.open} open`} · ${entry.reward}</span>
            </label>
          ))}
        </fieldset>
      )}
      <label className="flex flex-col gap-1">
        <span>Reward each merged bounty is paid, in whole dollars</span>
        <input name="reward" type="number" min="1" className={FIELD} value={reward} onChange={event => setReward(event.target.value)} required />
      </label>
      <p className="text-sm text-soft">One eligible verified landing can pay from your saved Stripe card or PayPal Vault to a payout account connected at merge time. The solver must have a usable payout account on the selected rail at merge time for automatic payment, or when an omakase pay comment is read. Otherwise it stays owed and not automatic: connecting later never triggers a new automatic charge. After connection, the poster can post a new omakase pay issue comment without a merge, or pay outside and record it with omakase paid. Board Checkout is also available when eligible; prepared and ordinary posted bounties require a verified landing first. With both methods saved, the poster chooses the default rail during setup; agents can read rail_choice in the payment-setup or bounty facts. Stripe is not an automatic default. Fallback is off unless enabled; an explicit via stripe or via paypal issue comment never falls back. Posted bounties must state this exact reward; listed bounties must be within it. A merge from before you turned it on is never charged. Checkout and by-hand payment remain available.</p>
    </Dialog>
  );
}

/** The owner's pay on merge: one card, then each repository and the reward its bounties are paid. Off by default. */
export function PayOnMergeOwner({ pay, setPay }) {
  const { call, leave, message } = usePayCall(setPay);
  const [dialog, setDialog] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [limit, setLimit] = useState(String(pay.limit ?? ''));
  const done = useRef(false);
  // Back from Stripe's page: a saved card names its session.
  useEffect(() => {
    if (!pay.set_up || done.current) return;
    done.current = true;
    const session = new URLSearchParams(window.location.search).get('card');
    if (session) call('/api/me/card/saved', { session }).then(() => window.history.replaceState(null, '', '/me/#pay'));
  // Once, on arrival.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!pay.set_up) return <Empty title="Pay on merge is not set up on this board yet." why="Pay each solver from the bounty's page." />;
  const repositories = (pay.repositories ?? []).map(entry => ({ repository: entry.repository, limit: entry.limit, on_at: entry.on_at, open: entry.open ?? 0 }));
  const yours = pay.yours ?? [];
  const more = yours.some(entry => !repositories.some(on => on.repository.toLowerCase() === entry.repository.toLowerCase()));
  const save = async list => (await call('/api/me/pay', { repositories: list.map(({ repository, limit }) => ({ repository, limit })) })) !== null;
  if (!pay.card && !pay.saved_paypal) {
    return (
      <>
        <Empty title="Pay on merge is off." why="Save a card or PayPal, then authorize eligible bounties." action={pay.stripe_set_up === false ? null : <Button primary onClick={() => leave('/api/me/card')}>Save a card on Stripe&apos;s page</Button>} />
        <Said message={message} />
      </>
    );
  }
  return (
    <>
      {pay.card ? <Rows>
        <Row icon="▭" tone="card" title={pay.card} detail="Saved on Stripe's page; the board never sees the number. Eligible charges use your rail choice, consent and limit." actions={<><Button onClick={() => leave('/api/me/card')}>Replace</Button><Button danger onClick={() => setRemoving(true)}>Remove</Button></>} />
      </Rows> : <div><p>Saved PayPal can pay eligible merges to connected PayPal accounts. Manage it below.</p>{pay.stripe_set_up === false ? null : <Button onClick={() => leave('/api/me/card')}>Save a card on Stripe&apos;s page</Button>}</div>}
      {pay.card ? <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={async event => { event.preventDefault(); if (await call('/api/me/pay', { limit: Number(limit), repositories })) window.location.href = '/setup/finish/'; }}>
        <label>Default maximum for an import approved with “on merge”, USD<input className={FIELD} type="number" min="1" max="100000" required value={limit} onChange={event => setLimit(event.target.value)} /></label>
        <Button type="submit">Save limit</Button>
      </form> : null}
      <p className="mt-3 text-sm text-soft">An agent can authorize one imported bounty, including a prepared branch post, with the exact “omakase approve &lt;id&gt; $&lt;amount&gt; on merge” GitHub comment. Only that comment authorizes automatic payment for an import. Plain approvals stay owner-chooses, with one click, agent-initiated payment or by hand; repository switches never authorize imports.</p>
      <div className="mt-3">
        {repositories.length > 0 ? (
          <Table label="Repositories on pay on merge" head={['Repository', ['Reward', 'r'], 'Open bounties', 'On since', '']}
            rows={repositories.map(entry => [
              <span key="n" className="break-all">{entry.repository}</span>,
              `$${entry.limit}`,
              entry.open === 0 ? <span key="o" className="text-soft">None open</span> : String(entry.open),
              fmtDay(entry.on_at),
              <span key="a" className="inline-flex gap-2"><Button onClick={() => setDialog(entry)}>Edit</Button><Button onClick={() => save(repositories.filter(other => other !== entry))}>Turn off</Button></span>
            ])} />
        ) : yours.length === 0
          ? <Empty title="No repositories yet." why="Repository switches cover ordinary CLI-posted bounties. Agents can also post or import through the HTTP API; imports, including prepared branch posts, need individual on merge consent instead." />
          : <Empty title="No repository is on." why="Turn a repository on for eligible ordinary CLI posts. Imported bounties need individual on merge consent. A verified landing, saved method, sufficient limit and payout readiness are still required." />}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 items-center">
        {more ? <Button onClick={() => setDialog('new')}>+ Add a repository</Button> : null}
      </div>
      <Said message={message} />
      {/* Removing the card is the page's one destructive action: beside the card, and said in full before it happens (PF20, the owner). */}
      <Dialog open={removing} onClose={() => setRemoving(false)} title="Remove your card?" danger submit="Remove card"
        onSubmit={async event => { event.preventDefault(); if (await call('/api/me/pay', { remove_card: true }) !== null) setRemoving(false); }}>
        <ul data-removing className="flex flex-col gap-2 list-disc pl-5">
          <li>{pay.saved_paypal ? 'Saved PayPal and repository switches stay available for eligible PayPal payments.' : repositories.length === 0 ? 'Pay on merge stops.' : `Pay on merge stops for ${repositories.length === 1 ? 'your 1 repository' : `all ${repositories.length} repositories`}.`}</li>
          <li>{pay.card} is removed from Stripe; the board can no longer charge it.</li>
          <li>Payments already made do not change. You can still pay any bounty from its page.</li>
        </ul>
      </Dialog>
      <RepositoryDialog open={dialog !== null} onClose={() => setDialog(null)} editing={dialog === 'new' ? null : dialog} repositories={repositories} yours={yours} save={save} />
    </>
  );
}
