'use client';
// Your page (PF19): one switch between the two roles a person can have here. As an owner: what you owe,
// and automatic payment. As a solver: what is owed to you, and the ways an owner can pay you. Nothing here is
// needed to answer a bounty; it is how money between the two finds its way.
import { useEffect, useRef, useState } from 'react';
import YourBounties from './YourBounties.jsx';
import YourBanner from './YourBanner.jsx';
import HowYouPay, { PayPalMark, StripeMark } from './HowYouPay.jsx';
import Solutions from './Solutions.jsx';
import SolverBanner from './SolverBanner.jsx';
import { Avatar, EthMark, SponsorMark, WiseMark } from './icons.jsx';
import { DotsIcon, MoreMenu, StripeRow } from './StripeRow.jsx';
import { fmtDate } from './ui.jsx';

// The ways a solver lists, as drawn in mockup.html: the kind's button, its field, its placeholder and its icon.
const KINDS = [
  { name: 'wise-email', button: 'Wise', field: 'Wise email', placeholder: 'you@example.com', cls: 'wise', Mark: WiseMark },
  { name: 'paypal', button: 'PayPal.me', field: 'PayPal.me link', placeholder: 'paypal.me/you', cls: 'pp', Mark: PayPalMark },
  { name: 'github-sponsors', button: 'GitHub Sponsors', field: 'GitHub Sponsors page', placeholder: 'github.com/sponsors/you', cls: 'spon', Mark: SponsorMark },
  { name: 'stripe', button: 'Stripe link', field: 'Stripe payment link', placeholder: 'buy.stripe.com/…', cls: 'stripe', Mark: StripeMark },
  { name: 'wallet', button: 'Wallet', field: 'Wallet address', placeholder: '0x…', cls: 'eth', Mark: EthMark }
];
const kindOf = name => KINDS.find(kind => kind.name === name);
const DEFAULTS = { paypal: 'everyone', stripe: 'everyone', 'github-sponsors': 'everyone', 'wise-email': 'owner-only', wallet: 'owner-only' };
const CHOICES = { everyone: 'Everyone', 'owner-only': 'Who owes you' };
const shown = value => value.replace(/^https?:\/\//, '');
const FIELD = 'block w-full border border-line bg-surface px-3 py-2 rounded-xl';
const stored = ({ kind, value, chain, visibility }) => ({ kind, value, chain, visibility });
const ROLE_KEY = 'board-role';
// The address can name a section: an older link, or a page coming back from Stripe or PayPal.
const OWNER_HASHES = ['#owner', '#pay', '#you-owe'];
const SOLVER_HASHES = ['#solver', '#stripe', '#paypal', '#methods', '#get-paid', '#owed-to-you'];

const Lock = () => <svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>;
const Eye = () => <svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /><circle cx="12" cy="12" r="3" /></svg>;
const Plus = () => <svg className="i" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14" /><path d="M12 5v14" /></svg>;

/** The ways a solver lists (4d(ii), as drawn): a row per way with its icon, address and who sees it, a dots button to edit,
 *  then the dashed "Add a way" button. One dialog adds or edits: kind, address, who sees it; editing adds Remove. */
function Links({ me, setMe, open, setOpen }) {
  const kinds = KINDS.filter(kind => kind.name !== 'paypal' || !me.paypal.set_up);
  const blank = { index: null, kind: kinds[0]?.name ?? 'wise-email', value: '', chain: '', visibility: DEFAULTS[kinds[0]?.name ?? 'wise-email'] };
  const [draft, setDraft] = useState(blank);
  const [message, setMessage] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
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
  const startNew = () => { setMessage(null); setDraft(blank); setOpen(true); };
  const edit = index => {
    const method = me.methods[index];
    setMessage(null);
    setDraft({ index, kind: method.kind, value: method.value, chain: method.chain ?? '', visibility: method.visibility });
    setOpen(true);
  };
  const choose = name => setDraft({ ...draft, kind: name, value: name === 'github-sponsors' && draft.index === null ? (me.sponsors_page ?? '') : '', chain: '', visibility: DEFAULTS[name] });
  const save = async event => {
    event.preventDefault();
    const method = { kind: draft.kind, value: draft.value.trim(), visibility: draft.visibility, ...(draft.kind === 'wallet' ? { chain: draft.chain.trim() } : {}) };
    const list = me.methods.map(stored);
    const methods = draft.index === null ? [...list, method] : list.map((item, at) => (at === draft.index ? method : item));
    if (await send(methods, 'Saved.')) setOpen(false);
  };
  const remove = async () => {
    if (await send(me.methods.filter((_, at) => at !== draft.index).map(stored), 'Removed.')) setOpen(false);
  };
  const current = kindOf(draft.kind) ?? kinds[0];
  return (
    <>
      {me.methods.length > 0 ? (
        <div className="box">
          {me.methods.map((method, i) => {
            const kind = kindOf(method.kind) ?? { button: method.kind, cls: '', Mark: () => null };
            return (
              <div className="ln" key={i}>
                <span className={`ic ${kind.cls}`}><kind.Mark size={18} /></span>
                <div><div className="b">{kind.button}</div><div className="soft sm addr">{shown(method.value)}</div></div>
                <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="soft xs eye" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}>{method.visibility === 'everyone' ? <><Eye /><span className="eyew">Everyone</span></> : <><Lock /><span className="eyew">Who owes you</span></>}</span>
                  <button type="button" className="soft" aria-label={`Edit ${kind.button}`} onClick={() => edit(i)} style={{ background: 'none', border: 0, cursor: 'pointer', color: 'var(--soft)', padding: 4 }}><DotsIcon /></button>
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
      <button type="button" className="addb" onClick={startNew}><Plus />Add a way</button>
      {message && !open ? <p role="status" className="soft sm" style={{ marginTop: 12 }}>{message}</p> : null}
      <dialog ref={ref} onClose={() => setOpen(false)} aria-label={draft.index === null ? 'Add a way to be paid' : 'Edit a way to be paid'} className="dlgbox">
        <form className="dlg" onSubmit={save}>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <h2 className="b" style={{ flex: 1 }}>{draft.index === null ? 'Add a way to be paid' : 'Edit a way to be paid'}</h2>
            <button type="button" aria-label="Close" className="soft" onClick={() => setOpen(false)} style={{ background: 'none', border: 0, cursor: 'pointer' }}>✕</button>
          </div>
          <div className="kinds" role="group" aria-label="Kind">
            {kinds.map(kind => (
              <button key={kind.name} type="button" aria-pressed={draft.kind === kind.name} className={draft.kind === kind.name ? 'on' : ''} onClick={() => choose(kind.name)}>
                <span className={`ic ${kind.cls}`}><kind.Mark size={16} /></span>{kind.button}
              </button>
            ))}
          </div>
          <label htmlFor="way-value">{current?.field ?? 'Address'}</label>
          <div className="srch">
            <input id="way-value" name="value" value={draft.value} onChange={event => setDraft({ ...draft, value: event.target.value })} placeholder={current?.placeholder} required autoComplete="off" />
          </div>
          {draft.kind === 'github-sponsors' && draft.value !== '' && draft.value === me.sponsors_page ? <p className="soft sm" style={{ marginTop: -12 }}>From your GitHub. Check it exists before saving: <a href={draft.value} target="_blank" rel="nofollow noopener noreferrer">open your Sponsors page</a>.</p> : null}
          {draft.kind === 'wallet' ? (
            <>
              <label htmlFor="way-chain">Network</label>
              <div className="srch"><input id="way-chain" name="chain" value={draft.chain} onChange={event => setDraft({ ...draft, chain: event.target.value })} placeholder="Ethereum" required autoComplete="off" /></div>
            </>
          ) : null}
          {message && open ? <p role="status" className="soft sm" style={{ marginTop: -12 }}>{message}</p> : null}
          <label>Who sees it</label>
          <div className="seg" role="group" aria-label="Who sees it">
            {[['owner-only', 'Only who owes you'], ['everyone', 'Everyone']].map(([name, label]) => (
              <button key={name} type="button" aria-pressed={draft.visibility === name} className={draft.visibility === name ? 'on' : ''} onClick={() => setDraft({ ...draft, visibility: name })}>{label}</button>
            ))}
          </div>
          <button type="submit" className="btn w" style={{ marginTop: 16 }}><span>Save</span></button>
          {draft.index === null ? null : <button type="button" onClick={remove} style={{ alignSelf: 'center', marginTop: 12, background: 'none', border: 0, cursor: 'pointer', color: 'var(--bad)', font: 'inherit' }}>Remove</button>}
        </form>
      </dialog>
    </>
  );
}

const PAYPAL_BACK = {
  'try-again': 'PayPal\'s sign-in did not finish. Nothing was connected. Next: try again.',
  refused: 'PayPal did not give the board an account ID. Nothing was connected. Next: try again, or list another way to be paid.',
  'not-set-up': 'PayPal is not set up on this board. Nothing was connected.'
};

/** The solver's PayPal line under "Straight to your account": the login is on PayPal's own page; "Connected" is the fact. Its messages go to the page's note. */
function PayPalRow({ paypal, setPayPal, onNote }) {
  useEffect(() => {
    const back = new URLSearchParams(window.location.search).get('paypal');
    if (back) { onNote?.(PAYPAL_BACK[back] ?? null); window.history.replaceState(null, '', '/me/#paypal'); }
  // Once, when PayPal sends the solver back.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const disconnect = async () => {
    try {
      const response = await fetch('/api/me/paypal/disconnect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const body = await response.json();
      if (response.ok) { setPayPal(body.paypal); onNote?.('Disconnected. An order an owner already opened to you can no longer be started again.'); } else onNote?.(body.error);
    } catch {
      onNote?.('The board could not be reached. Nothing changed. Next: try again.');
    }
  };
  return (
    <div className="ln" id="paypal">
      <span className="ic pp"><PayPalMark size={18} /></span>
      <div><div className="b">PayPal</div><div className="soft sm">{paypal.set_up ? 'Your PayPal balance' : 'Not set up on this board yet.'}</div></div>
      <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
        {!paypal.set_up ? null : paypal.connected ? <><span className="chip green"><svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>Connected</span><MoreMenu name="PayPal" onDisconnect={disconnect} /></> : <a className="btn s" href="/auth/paypal"><span>Connect</span></a>}
      </span>
    </div>
  );
}

function Owner({ me, setMe }) {
  return (
    <>
      <YourBanner me={me} />
      <section className="sec">
        <h2 id="you-owe" className="scroll-mt-6"><span id="bounties">Your bounties</span> {me.bounties.list.length > 0 ? <>{" "}<span className="n">{me.bounties.list.length}</span></> : null}</h2>
        <YourBounties bounties={me.bounties} />
      </section>
      <section id="pay" className="sec scroll-mt-6" style={{ marginTop: 56 }}>
        <h2>How you pay</h2>
        <HowYouPay pay={me.pay} setPay={pay => setMe(current => ({ ...current, pay }))} />
      </section>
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
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState(null);
  const count = (me.solutions?.list ?? []).length;
  return (
    <>
      <SolverBanner me={me} setMe={setMe} onAdd={() => setAdding(true)} />
      <section className="sec">
        <h2 id="owed-to-you" className="scroll-mt-6"><span id="solutions">Your solutions</span>{count > 0 ? <>{' '}<span className="n">{count}</span></> : null}</h2>
        <YourSolutions me={me} setMe={setMe} />
      </section>
      <section id="methods" className="sec scroll-mt-6" style={{ marginTop: 56 }}>
        <h2 id="get-paid" className="scroll-mt-6">How you get paid</h2>
        <div className="gp">
          <div className="pn">
            <h3>Straight to your account</h3>
            <p className="soft sm">For automatic and one-click payments. Their fee comes out of the reward.</p>
            <div className="box">
              <StripeRow pay={me.pay} setPay={pay => setMe(current => ({ ...current, pay }))} onNote={setNote} />
              <PayPalRow paypal={me.paypal} setPayPal={paypal => setMe(current => ({ ...current, paypal }))} onNote={setNote} />
            </div>
            {note ? <p role="status" className="mt-3 max-w-prose">{note}</p> : null}
          </div>
          <div className="pn" id="other-ways">
            <h3>Other ways</h3>
            <p className="soft sm">For payments by hand. You choose who sees each one.</p>
            <Links me={me} setMe={setMe} open={adding} setOpen={setAdding} />
          </div>
        </div>
      </section>
    </>
  );
}

/** Sign out opens a small menu: this device, or every device. */
function SignOut({ signOut }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="signmenu">
      <button type="button" className="linkbtn" aria-expanded={open} onClick={() => setOpen(!open)}>Sign out</button>
      {open ? (
        <span className="signpop" role="menu">
          <button type="button" role="menuitem" onClick={() => signOut(false)}>This device</button>
          <button type="button" role="menuitem" data-sign-out-everywhere onClick={() => signOut(true)}>All devices</button>
        </span>
      ) : null}
    </span>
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
            <SignOut signOut={signOut} />
          </div>
        </div>
        <RoleSwitch role={role} setRole={setRole} />
      </div>
      <div role="tabpanel" aria-label={role === 'owner' ? 'Owner' : 'Solver'}>
        {role === 'owner' ? <Owner me={me} setMe={setMe} /> : <Solver me={me} setMe={setMe} />}
      </div>
    </div>
  );
}
