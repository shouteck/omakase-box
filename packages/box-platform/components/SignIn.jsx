'use client';
import { useEffect, useState } from 'react';
import YouOut, { SignInButton } from './YouOut.jsx';

// Fixed words by code: nothing from the address is ever shown.
const ERRORS = {
  'not-set-up': 'Sign-in is not set up yet. Nothing to do: everything else works without it.',
  'try-again': 'That sign-in could not be finished; it may have been left open too long. Next: sign in again.',
  github: 'GitHub did not confirm who you are. Next: sign in again.'
};

export default function SignIn() {
  const [error, setError] = useState(null);
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('error');
    if (code !== null && Object.hasOwn(ERRORS, code)) setError(ERRORS[code]);
  }, []);
  return (
    <YouOut
      icon={<svg className="i" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>}
      title="Your page"
      line="Your bounties, your solutions, and how you pay and get paid."
      action={<SignInButton />}
      after={<p className="soft sm" style={{ marginTop: 16 }}>We only read your public profile. <a href="/privacy/">Privacy</a></p>}
    >
      {error ? <p role="alert" className="mb-6 border-l-2 border-accent pl-4 max-w-prose" style={{ marginTop: 24 }}>{error}</p> : null}
    </YouOut>
  );
}
