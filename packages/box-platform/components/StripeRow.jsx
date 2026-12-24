'use client';
// The solver's Stripe connection on Your page (PF19): a row with its status.
import { useEffect, useState } from 'react';
import { countryName, STRIPE_COUNTRIES } from '../src/pay-ways.ts';
import { Badge, Button, Row } from './ui.jsx';
import { usePayCall } from './usePayCall.js';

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
