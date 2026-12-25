'use client';
// Your page (PF19): one switch between the two roles a person can have here. As an owner: what you owe,
// and automatic payment. As a solver: what is owed to you, and the ways an owner can pay you. Nothing here is
// needed to answer a bounty; it is how money between the two finds its way.
import { useEffect, useRef, useState } from 'react';
import YourBounties from './YourBounties.jsx';
import YourBanner from './YourBanner.jsx';
import Solutions from './Solutions.jsx';
import { Avatar } from './icons.jsx';
import Dialog from './Dialog.jsx';
import { LABELS } from './Methods.jsx';
import AutomaticPayment from './AutomaticPayment.jsx';
import { StripeRow } from './StripeRow.jsx';
import { Badge, Button, Empty, fmtDate, Row, Rows } from './ui.jsx';

const EXAMPLES = { paypal: 'https://paypal.me/you', stripe: 'https://buy.stripe.com/…', 'github-sponsors': 'https://github.com/sponsors/you', 'wise-email': 'you@example.com', wallet: 'Your address' };
const DEFAULTS = { paypal: 'everyone', stripe: 'everyone', 'github-sponsors': 'everyone', 'wise-email': 'owner-only', wallet: 'owner-only' };
const CHOICES = { everyone: 'Everyone', 'owner-only': 'Only an owner who owes you' };
const FIELD = 'block w-full border border-line bg-surface px-3 py-2 rounded-xl';
const stored = ({ kind, value, chain, visibility }) => ({ kind, value, chain, visibility });
const ROLE_KEY = 'board-role';
// The address can name a section: an older link, or a page coming back from Stripe or PayPal.
const OWNER_HASHES = ['#owner', '#pay', '#you-owe'];
const SOLVER_HASHES = ['#solver', '#stripe', '#paypal', '#methods', '#owed-to-you'];

/** The ways a solver lists, and adding one in a dialog: pick a kind, paste, choose who sees it. */
function Links({ me, setMe }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState(me.paypal.set_up ? 'stripe' : 'paypal');
  const [visibility, setVisibility] = useState('everyone');
  const [value, setValue] = useState('');
  const [chain, setChain] = useState('');
  const [message, setMessage] = useState(null);
  const send = async (methods, done) => {
    try {
      const response = await fetch('/api/me/methods', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ methods }) });
      const body = await response.json();
      if (response.ok) { setMe({ ...me, methods: body.methods }); setMessage(done); return true; }
      setMessage(body.error);
    } catch {
      setMessage('The board could not be reached. Nothing was saved. Next: try again.');
    }
    return false;
  };
  const add = async event => {
    event.preventDefault();
    const method = { kind, value: value.trim(), visibility, ...(kind === 'wallet' ? { chain: chain.trim() } : {}) };
    if (await send([...me.methods.map(stored), method], 'Saved.')) { setValue(''); setChain(''); setOpen(false); }
  };
  const choose = name => { setKind(name); setVisibility(DEFAULTS[name]); setValue(name === 'github-sponsors' ? me.sponsors_page : ''); setMessage(null); };
  return (
    <>
      {me.methods.length === 0
        ? <Empty title="No links yet." why="An owner can pay you only by a way you list or connect." />
        : (
          <Rows>
            {me.methods.map((method, i) => (
              <Row key={i} icon="↗" title={method.chain ? `${LABELS[method.kind]} (${method.chain})` : LABELS[method.kind]}
                detail={<>{method.link ? <a href={method.value} target="_blank" rel="nofollow noopener noreferrer" className="break-all">{method.value}</a> : <span className="break-all">{method.value}</span>} · Seen by: {CHOICES[method.visibility].replace(', on your profile', '')}</>}
                actions={<Button onClick={() => send(me.methods.filter((_, at) => at !== i).map(stored), 'Removed.')}>Remove</Button>} />
            ))}
          </Rows>
        )}
      <div className="mt-3"><Button onClick={() => { setMessage(null); choose(kind); setOpen(true); }}>+ Add a way to be paid</Button></div>
      {message && !open ? <p role="status" className="mt-3">{message}</p> : null}
      <Dialog open={open} onClose={() => setOpen(false)} title="Add a way to be paid" onSubmit={add} submit="Add">
        <fieldset>
          <legend className="mb-2">Kind</legend>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {/* Once connecting works, a pasted PayPal.me is no longer offered. Links already saved stay until their owner removes them. */}
            {Object.entries(LABELS).filter(([name]) => name !== 'paypal' || !me.paypal.set_up).map(([name, label]) => (
              <label key={name} className={`flex items-center gap-2 border rounded-xl px-3 py-2.5 text-sm ${kind === name ? 'border-ink' : 'border-line'}`}>
                <input type="radio" name="kind" value={name} checked={kind === name} onChange={() => choose(name)} /> {label}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex flex-col gap-1">
          <span>{kind === 'wallet' ? 'Address' : 'Paste it here'}</span>
          <input name="value" className={FIELD} value={value} onChange={event => setValue(event.target.value)} placeholder={EXAMPLES[kind]} required autoComplete="off" />
          {value !== '' && value === me.sponsors_page ? <span className="text-sm text-soft">From your GitHub. Check it exists before saving: <a href={value} target="_blank" rel="nofollow noopener noreferrer">open your Sponsors page</a>.</span> : null}
        </label>
        {kind === 'wallet' ? (
          <label className="flex flex-col gap-1">
            <span>Chain</span>
            <input name="chain" className={FIELD} value={chain} onChange={event => setChain(event.target.value)} placeholder="Ethereum" required autoComplete="off" />
          </label>
        ) : null}
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1">Who sees it</legend>
          {Object.entries(CHOICES).map(([name, label]) => (
            <label key={name} className="flex gap-2 items-baseline"><input type="radio" name="visibility" value={name} checked={visibility === name} onChange={() => setVisibility(name)} /> {label}</label>
          ))}
        </fieldset>
        <p className="text-sm text-soft">&quot;Only an owner who owes you&quot; shows it to one person: the poster of a bounty, on that bounty&apos;s page, while your merged solution is unpaid, or while you say a recorded payment has not arrived. Never on your profile, a feed or the MCP server.</p>
        {message && open ? <p role="status">{message}</p> : null}
      </Dialog>
    </>
  );
}

const PAYPAL_BACK = {
  'try-again': 'PayPal\'s sign-in did not finish. Nothing was connected. Next: try again.',
  refused: 'PayPal did not give the board an account ID. Nothing was connected. Next: try again, or list another way to be paid.',
  'not-set-up': 'PayPal is not set up on this board. Nothing was connected.'
};

/** PayPal under One click: the login is on PayPal's own page, and the row says "connected", which is the fact. */
function PayPalRow({ paypal, setPayPal }) {
  const [message, setMessage] = useState(null);
  useEffect(() => {
    const back = new URLSearchParams(window.location.search).get('paypal');
    if (back) { setMessage(PAYPAL_BACK[back] ?? null); window.history.replaceState(null, '', '/me/#paypal'); }
  }, []);
  const disconnect = async () => {
    try {
      const response = await fetch('/api/me/paypal/disconnect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const body = await response.json();
      if (response.ok) { setPayPal(body.paypal); setMessage('Disconnected. An order an owner already opened to you can no longer be started again.'); } else setMessage(body.error);
    } catch {
      setMessage('The board could not be reached. Nothing changed. Next: try again.');
    }
  };
  return (
    <>
      <Row id="paypal" icon="P" tone="paypal" title="PayPal"
        detail={!paypal.set_up ? 'Not set up on this board yet.' : 'The board keeps only your PayPal account ID. PayPal\'s fee comes out of the reward, and PayPal can reverse a disputed payment from your account.'}
        actions={paypal.set_up ? (paypal.connected ? <><Badge tone="ok">Connected</Badge><Button onClick={disconnect}>Disconnect</Button></> : <><Badge>Not connected</Badge><a href="/auth/paypal" className="text-sm rounded-full px-3.5 py-1.5 bg-button font-medium" style={{ color: 'var(--color-button-ink)', textDecoration: 'none' }}>Connect</a></>) : null} />
      {message ? <li className="list-none px-4 py-3 border-t border-line" role="status">{message}</li> : null}
    </>
  );
}

const sum = rows => rows.reduce((total, row) => total + row.amount, 0);
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function Figure({ label, rows, none, some }) {
  return (
    <div data-figure className="bg-surface rounded-3xl px-6 py-5 mt-7 flex flex-col sm:flex-row sm:justify-between sm:items-end gap-1">
      <div><p className="text-sm text-soft">{label}</p><p className="text-2xl font-medium tracking-tight tabular-nums">${sum(rows)}</p></div>
      <p className="text-sm text-soft">{rows.length === 0 ? none : count(rows.length, some[0], some[1])}</p>
    </div>
  );
}

const Heading = ({ children, note, id }) => <h2 id={id} className="text-lg font-medium tracking-tight mt-10 mb-3 scroll-mt-6">{children}{note ? <span className="ml-2 text-sm text-soft font-normal">{note}</span> : null}</h2>;
const Way = ({ name, note, children }) => <div className="mt-5"><h3 className="font-medium mb-2">{name} <span className="text-sm text-soft font-normal">{note}</span></h3>{children}</div>;

function Owner({ me, setMe }) {
  return (
    <>
      <YourBanner me={me} />
      <section className="sec">
        <h2 id="you-owe" className="scroll-mt-6"><span id="bounties">Your bounties</span> <span className="n">{me.bounties.list.length}</span></h2>
        <YourBounties bounties={me.bounties} />
      </section>
      <Heading id="pay" note="One saved card or PayPal and one maximum, for all your bounties.">Automatic payment</Heading>
      <AutomaticPayment pay={me.pay} setPay={pay => setMe(current => ({ ...current, pay }))} />
    </>
  );
}

/** The solver's answer, in the same window as the owner's payment (PF31, as approved): the amount and from whom, one button. */
function ConfirmWindow({ row, message, onClose, onConfirm }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label="Did it arrive?" className="m-0 sm:m-auto w-full max-w-none sm:max-w-[30rem] max-sm:h-full max-sm:max-h-none bg-card text-ink sm:rounded-2xl border border-line p-0 backdrop:bg-black/35">
      <form onSubmit={onConfirm} className="flex flex-col max-sm:h-full">
        <header className="flex justify-between items-center px-5 py-3.5 border-b border-line"><h2 className="font-medium">Did it arrive?</h2><button type="button" aria-label="Close" className="text-soft text-lg" onClick={onClose}>✕</button></header>
        <div className="px-5 py-5 flex flex-col gap-4 flex-1 overflow-auto">
          <div className="text-center pt-1.5">
            <p className="text-[2.5rem] leading-[2.875rem] font-medium tracking-[-0.03em] tabular-nums">${row.amount}</p>
            <p className="text-soft">from {row.from}{row.number ? ` · for pull request #${row.number}` : ''}</p>
          </div>
          <p className="text-sm text-soft">{row.by === row.from ? `${row.from} recorded paying you on ${fmtDate(row.at)}, by hand.` : `Paid through ${row.by} on ${fmtDate(row.at)}.`} Your answer shows on the bounty as your word.</p>
          <button type="submit" data-window-action className="w-full rounded-full px-5 py-2.5 font-medium bg-button text-button-ink">Yes, I received ${row.amount}</button>
          <p className="text-sm text-soft">Not yet? Leave it. The bounty shows it as not confirmed until you say so.</p>
          {message ? <p role="alert">{message}</p> : null}
        </div>
      </form>
    </dialog>
  );
}

/** PF31c: the solver's own list, every bounty they answered in its stage; a by-hand payment's amount is its Confirm button. */
function YourSolutions({ me, setMe }) {
  const [open, setOpen] = useState(null);
  const [message, setMessage] = useState(null);
  const confirm = async event => {
    event.preventDefault();
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(open.id)}/receipt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ says: 'received' }) });
      const body = await response.json();
      if (!response.ok) { setMessage(body.error); return; }
      setMe(current => ({ ...current, solutions: { ...current.solutions, list: current.solutions.list.map(row => row.id === open.id ? { ...row, needs_confirm: false } : row) } }));
      setOpen(null);
    } catch {
      setMessage('The board could not be reached. Nothing changed. Next: try again.');
    }
  };
  const asRow = s => ({ id: s.id, amount: s.reward, from: s.from, by: s.from, number: s.pull_number, at: s.paid_at });
  return (
    <>
      <Solutions solutions={me.solutions} onConfirm={s => { setMessage(null); setOpen(asRow(s)); }} />
      {open === null ? null : <ConfirmWindow row={open} message={message} onClose={() => setOpen(null)} onConfirm={confirm} />}
    </>
  );
}

function Solver({ me, setMe }) {
  const ready = (me.pay.set_up && me.pay.solver?.ready) || (me.paypal.set_up && me.paypal.connected);
  return (
    <>
      <Figure label="Owed to you" rows={me.owed_to_you} none="Nothing owed right now" some={['merged solution', 'merged solutions']} />
      <h2 id="owed-to-you" className="text-lg font-medium tracking-tight mt-12 mb-5 scroll-mt-6">Your solutions</h2>
      <YourSolutions me={me} setMe={setMe} />
      <Heading id="methods" note="An owner pays by whichever you have.">How you get paid</Heading>
      <Way name="By hand" note="Links you list"><Links me={me} setMe={setMe} /></Way>
      <Way name="One click" note="An owner pays on the provider's page, or the poster comments omakase pay to charge a saved method, up to their maximum">
        <Rows>
          <StripeRow pay={me.pay} setPay={pay => setMe(current => ({ ...current, pay }))} />
          <PayPalRow paypal={me.paypal} setPayPal={paypal => setMe(current => ({ ...current, paypal }))} />
        </Rows>
      </Way>
      <Way name="On merge" note="The board charges the owner’s saved Stripe card or PayPal Vault method with consent, up to the owner’s maximum">
        <Rows><Row icon="✓" tone="link" title={me.pay.set_up || me.paypal.set_up ? me.paypal.set_up ? 'Uses your Stripe or PayPal connection above' : 'Uses your Stripe connection above' : 'Not set up on this board yet'} detail={me.pay.set_up || me.paypal.set_up ? 'A usable payout account on the selected rail must be connected at merge time. Otherwise payment stays owed, not automatic. After connecting, post a new omakase pay issue comment, or pay outside and record it with omakase paid. One-click Checkout for posted bounties, including prepared imports, requires a verified landing first.' : null} actions={me.pay.set_up || me.paypal.set_up ? (ready ? <Badge tone="ok">Ready</Badge> : <Badge>{me.paypal.set_up ? 'Needs Stripe or PayPal' : 'Needs Stripe'}</Badge>) : null} /></Rows>
      </Way>
    </>
  );
}

/** Address, waiting work, saved choice, then a poster-only account; otherwise Solver. */
function firstRole(me) {
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('card')) return 'owner';
  const hash = typeof window === 'undefined' ? '' : window.location.hash;
  if ((typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('vault') === 'return') || OWNER_HASHES.includes(hash)) return 'owner';
  if (SOLVER_HASHES.includes(hash)) return 'solver';
  if (me.you_owe.length > 0) return 'owner';
  if (me.owed_to_you.length > 0 || (me.to_confirm ?? []).length > 0) return 'solver';
  try { const last = window.localStorage.getItem(ROLE_KEY); if (last === 'owner' || last === 'solver') return last; } catch { /* storage may be blocked */ }
  if ((me.bounties?.list ?? []).length > 0 && (me.solutions?.list ?? []).length === 0) return 'owner';
  return 'solver';
}

const Icon = ({ size = 16, children }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;

/** The two roles as one switch (design/you.html: .sw). Arrow keys move between them. */
function RoleSwitch({ role, setRole }) {
  const tabs = useRef([]);
  const keys = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const next = role === 'owner' ? 'solver' : 'owner';
    setRole(next);
    tabs.current[next === 'owner' ? 0 : 1]?.focus();
  };
  const ICONS = { owner: <path d="M10.03 15.76a3 3 0 0 0-1.8-1.8l-5.71-2.08a1 1 0 0 1 .1-1.8l17-7a1 1 0 0 1 1.3 1.3l-7 17a1 1 0 0 1-1.86-.04z" />, solver: <><path d="m16 18 6-6-6-6" /><path d="m8 6-6 6 6 6" /></> };
  return (
    <div role="tablist" aria-label="Your role" className="sw" onKeyDown={keys}>
      {['owner', 'solver'].map((name, index) => (
        <button key={name} ref={element => { tabs.current[index] = element; }} type="button" role="tab" aria-selected={role === name} tabIndex={role === name ? 0 : -1} onClick={() => setRole(name)}
          className={role === name ? 'on' : ''}>
          <Icon>{ICONS[name]}</Icon>{name === 'owner' ? 'Owner' : 'Solver'}
        </button>
      ))}
    </div>
  );
}

export default function MeView() {
  const [me, setMe] = useState(null);
  const [failed, setFailed] = useState(false);
  const [role, setRoleState] = useState(null);
  useEffect(() => {
    fetch('/api/me').then(response => response.json()).then(answer => { setMe(answer); if (answer.signed_in) setRoleState(firstRole(answer)); }).catch(() => setFailed(true));
  }, []);
  // Once the page is drawn, a section the address names is scrolled to.
  useEffect(() => {
    if (role === null || window.location.hash === '') return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [role]);
  const setRole = next => {
    setRoleState(next);
    try { window.localStorage.setItem(ROLE_KEY, next); } catch { /* storage may be blocked */ }
  };
  const signOut = async everywhere => {
    await fetch('/auth/sign-out', everywhere ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ all: true }) } : { method: 'POST' });
    setMe({ signed_in: false });
  };
  if (failed) return <p className="max-w-prose">The board could not be reached. Next: reload this page.</p>;
  if (me === null) return <p className="text-sm text-soft" aria-live="polite">Reading the board.</p>;
  if (!me.signed_in) {
    // design/you-out.html: the title, one line, one button.
    return (
      <div className="center" style={{ padding: '64px 0' }}>
        <div style={{ display: 'grid', placeItems: 'center' }}>
          <span className="ic"><Icon size={18}><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></Icon></span>
        </div>
        <h1 style={{ marginTop: 20 }}>Your page</h1>
        <p className="sub">Your bounties, your solutions, and how you pay and get paid.</p>
        <div className="acts" style={{ marginTop: 24 }}>
          <a className="btn" data-primary href="/auth/github">
            <svg className="i" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>
            <span>Sign in with GitHub</span>
          </a>
        </div>
      </div>
    );
  }
  return (
    <div>
      <div className="top">
        <div className="id">
          <Avatar name={me.login} className="av" />
          <div>
            <h1>{me.login}</h1>
            <button type="button" className="linkbtn" onClick={() => signOut(false)}>Sign out</button>
          </div>
        </div>
        <RoleSwitch role={role} setRole={setRole} />
      </div>
      <div role="tabpanel" aria-label={role === 'owner' ? 'Owner' : 'Solver'}>
        {role === 'owner' ? <Owner me={me} setMe={setMe} /> : <Solver me={me} setMe={setMe} />}
      </div>
      <p className="mt-12 text-center"><button type="button" className="linkbtn" data-sign-out-everywhere onClick={() => signOut(true)}>Sign out on all devices</button></p>
    </div>
  );
}
