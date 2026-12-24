'use client';
// Automatic payment on Your page (PF59): save a card or PayPal, set the most one bounty may be paid, and that is the whole
// setup. An owner from before it sees what still runs, and the one field that replaces it.
import { useEffect, useRef, useState } from 'react';
import Dialog from './Dialog.jsx';
import PaymentRail from './PaymentRail.jsx';
import { Badge, Button, Empty, Row, Rows } from './ui.jsx';
import { usePayCall } from './usePayCall.js';

const count = n => (n === 1 ? '1 repository' : `${n} repositories`);

/** The one field. The same words wherever it is asked for. */
function MaximumForm({ initial, submit, onSubmit, note }) {
  const [maximum, setMaximum] = useState(String(initial ?? ''));
  return (
    <form data-maximum className="flex flex-col gap-3 max-w-prose" onSubmit={event => { event.preventDefault(); onSubmit(Number(maximum)); }}>
      <label className="font-medium" htmlFor="maximum">The most one bounty may be paid automatically</label>
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex items-center gap-2 border border-line bg-surface rounded-xl px-3 py-2"><span className="text-soft">$</span><input id="maximum" name="maximum" type="number" inputMode="numeric" min="1" max="100000" step="1" required value={maximum} onChange={event => setMaximum(event.target.value)} className="w-28 bg-surface" /></span>
        <Button primary type="submit">{submit}</Button>
      </div>
      <p className="text-sm text-soft">{note ?? 'It never lowers a reward. A bounty at or below it is paid its full reward. Above it nothing is charged: you see it as owed, and pay with one click or by hand.'}</p>
    </form>
  );
}

/** What each provider's page sends back in the address: a card's session, or PayPal's approved setup. */
function backFrom() {
  const query = new URLSearchParams(window.location.search);
  const card = query.get('card');
  if (card) return { path: '/api/me/card/saved', body: { session: card } };
  const token = query.get('approval_token_id') ?? query.get('approval_token') ?? query.get('setup_token') ?? query.get('token');
  return token ? { path: '/api/me/paypal/vault/saved', body: { setup_token: token } } : null;
}

export default function AutomaticPayment({ pay, setPay }) {
  const { call, leave, message } = usePayCall(setPay);
  const [back, setBack] = useState(null);
  const [asks, setAsks] = useState(false);
  const [changing, setChanging] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [error, setError] = useState(null);
  const done = useRef(false);

  /** A method is saved with its maximum; one that replaces a saved method keeps the maximum already set. */
  const finish = async (returned, maximum) => {
    setError(null);
    try {
      const response = await fetch(returned.path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...returned.body, ...(maximum === undefined ? {} : { maximum }) }) });
      const answer = await response.json();
      if (response.ok) { window.location.href = '/setup/finish/'; return; }
      if (answer.needs_maximum) { setAsks(true); if (maximum !== undefined) setError(answer.error); return; }
      setBack(null);
      setError(answer.error);
    } catch {
      setError('The board could not be reached. Nothing was saved. Next: try again.');
    }
  };
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const returned = backFrom();
    if (returned === null) return;
    setBack(returned);
    finish(returned);
  // Once, on arrival.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!pay.set_up) return <Empty title="Automatic payment is not set up on this board yet." why="Pay each solver from the bounty's page." />;
  const { state, maximum, until_confirmed: before } = pay.automatic;
  const said = error ?? message;
  const status = said ? <p role="status" className="mt-3 max-w-prose">{said}</p> : null;
  const cardButton = pay.stripe_set_up === false ? null : label => <Button primary={!pay.card && state === 'none'} onClick={() => leave('/api/me/card')}>{label}</Button>;
  const paypalButton = pay.paypal_set_up ? label => <Button primary={pay.stripe_set_up === false && state === 'none'} onClick={() => leave('/api/me/paypal/vault')}>{label}</Button> : null;

  if (back !== null) {
    return (
      <div data-automatic="last-step" className="border border-line rounded-2xl p-5">
        {asks ? <>
          <p className="mb-4">{back.path === '/api/me/card/saved' ? 'Your card is ready.' : 'PayPal is ready.'} One thing left, and automatic payment is on.</p>
          <MaximumForm initial={maximum} submit="Save and turn on" onSubmit={value => finish(back, value)} />
        </> : said ? null : <p>Saving…</p>}
        {status}
      </div>
    );
  }
  if (state === 'none') {
    return (
      <div data-automatic="none">
        <Empty title="Automatic payment is off." why="Save a card or PayPal and set the most one bounty may be paid. That is the whole setup, for every bounty you post with omakase-box."
          action={<span className="inline-flex flex-wrap gap-2">{cardButton?.('Save a card')}{paypalButton?.('Save PayPal')}</span>} />
        {status}
      </div>
    );
  }
  const set = async value => { if (await call('/api/me/pay', { maximum: value })) setChanging(false); };
  const off = () => call('/api/me/pay', { automatic: false });
  const both = Boolean(pay.card && pay.saved_paypal);
  const stops = both ? 'Automatic payment stays on, through the other method you saved.' : state === 'on' || before.length > 0 ? 'Automatic payment stops for all your bounties.' : 'The board can no longer pay a bounty for you.';
  return (
    <div data-automatic={state}>
      {state === 'confirm' ? (
        <div className="border border-line rounded-2xl p-5 mb-4">
          <p className="font-medium">Automatic payment is now one setting for all your bounties</p>
          <p className="mt-2 mb-4 max-w-prose">{before.length > 0
            ? `Until you save it, only what you turned on before is paid: ${before.map(entry => `${entry.repository} at exactly $${entry.reward}`).join(', ')}.`
            : 'You saved a way to pay but no maximum here yet, so nothing is paid automatically. Saving one turns it on.'} It then covers every bounty you post with omakase-box, and nothing merged before.</p>
          <MaximumForm initial={before.length > 0 ? Math.max(...before.map(entry => entry.reward)) : null} submit="Save and turn on" onSubmit={set} />
          {before.length > 0 ? <p className="mt-4"><Button onClick={off}>Turn off for {count(before.length)}</Button></p> : null}
        </div>
      ) : (
        <div className="border border-line rounded-2xl p-5 mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-medium flex items-center gap-2">Automatic payment {state === 'on' ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}</p>
            {state === 'on' && !changing ? <span className="inline-flex gap-2"><Button onClick={() => setChanging(true)}>Change maximum</Button><Button onClick={off}>Turn off</Button></span> : null}
          </div>
          {state === 'on' && !changing ? <p className="mt-2 max-w-prose">Every bounty you post with omakase-box is paid its full reward, up to ${maximum} each. Above ${maximum} nothing is charged: you see it as owed, and pay with one click or by hand.</p> : null}
          {state === 'off' ? <p className="mt-2 mb-4 max-w-prose">Nothing is paid automatically. You can pay any bounty from its page.{maximum === null ? '' : ` An “omakase pay” comment from your GitHub account can still pay one, up to $${maximum}; remove the saved method to stop that too.`}</p> : null}
          {state === 'off' || changing ? <div className="mt-4"><MaximumForm initial={maximum} submit={state === 'off' ? 'Turn on' : 'Save maximum'} onSubmit={set} note={changing ? 'A higher maximum covers bounties merged from now on. One already merged above the old maximum stays yours to pay.' : undefined} /></div> : null}
        </div>
      )}
      <Rows>
        {pay.card ? <Row icon="▭" tone="card" title={pay.card} detail="Saved on Stripe's page; the board never sees the number." actions={<><Button onClick={() => leave('/api/me/card')}>Replace</Button><Button danger onClick={() => setRemoving('card')}>Remove</Button></>} /> : null}
        {pay.saved_paypal ? <Row icon="P" tone="paypal" title="Saved PayPal" detail="Approved on PayPal's page; the board never sees your sign-in." actions={<><Button onClick={() => leave('/api/me/paypal/vault')}>Replace</Button><Button danger onClick={() => setRemoving('paypal')}>Remove</Button></>} /> : null}
      </Rows>
      {both ? null : <p className="mt-3">{pay.card ? paypalButton?.('Save PayPal as well') : cardButton?.('Save a card as well')}</p>}
      <PaymentRail choice={pay.rail_choice} onChange={setPay} />
      <p className="mt-4 text-sm text-soft max-w-prose">Today a payment starts when one solution is merged and pushed to the default branch, if its author had connected Stripe or PayPal by merge time. Someone who connects later stays owed: pay with one click or a new omakase pay comment, or pay outside and record it with omakase paid. Imported bounties, including prepared branch posts, are paid automatically only when their own “omakase approve … on merge” comment says so.</p>
      {status}
      <Dialog open={removing !== null} onClose={() => setRemoving(null)} title={removing === 'paypal' ? 'Remove saved PayPal?' : 'Remove your card?'} danger submit={removing === 'paypal' ? 'Remove PayPal' : 'Remove card'}
        onSubmit={async event => {
          event.preventDefault();
          const gone = removing === 'paypal' ? await call('/api/me/paypal/vault/remove') : await call('/api/me/pay', { remove_card: true });
          if (gone !== null) setRemoving(null);
        }}>
        <ul data-removing className="flex flex-col gap-2 list-disc pl-5">
          <li>{stops}</li>
          <li>{removing === 'paypal' ? 'PayPal is told to forget the approval; the board can no longer charge it.' : `${pay.card} is removed from Stripe; the board can no longer charge it.`}</li>
          <li>Payments already made do not change. You can still pay any bounty from its page.</li>
        </ul>
      </Dialog>
    </div>
  );
}
