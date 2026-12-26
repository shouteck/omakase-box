'use client';
// Your bounties (4c(i), as drawn in design/you.html): four stages that filter the list (tap again shows all), with real
// counts and sums; the list opens each bounty. Closed without a merge is at the end of "all" only. More than 20 rows: "Show more".
import { useState } from 'react';
import { Avatar } from './icons.jsx';
import { ago } from './Bounties.jsx';

const STAGES = [
  { key: 'waiting', name: 'Waiting', tone: '', icon: <><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></> },
  { key: 'solutions', name: 'Solutions in', tone: 'amber', icon: <><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><line x1="6" x2="6" y1="9" y2="21" /></> },
  { key: 'due', name: 'Payment due', tone: 'blue', icon: <><circle cx="12" cy="12" r="10" /><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" /><path d="M12 18V6" /></> },
  { key: 'paid', name: 'Paid', tone: 'green', icon: <path d="M20 6 9 17l-5-5" /> }
];
const ORDER = ['due', 'solutions', 'waiting', 'paid', 'closed'];
const SHOW = 20;
const INBOX = <><polyline points="22 12 16 12 14 15 10 15 8 12 2 12" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11" /></>;
const CLOSED_ICON = <><circle cx="12" cy="12" r="10" /><path d="m15 9-6 6M9 9l6 6" /></>;

const Svg = ({ size, children }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;

const sum = rows => rows.reduce((total, row) => total + row.reward, 0);
const count = n => `${n} ${n === 1 ? 'bounty' : 'bounties'}`;
const paidWith = paid => paid === null ? 'Paid by hand' : /^Stripe/.test(paid) ? 'Paid with Stripe' : /^PayPal/.test(paid) ? 'Paid with PayPal' : 'Paid by hand';

function Chip({ b }) {
  if (b.stage === 'due') return <span className="chip blue"><Svg size={14}>{STAGES[2].icon}</Svg>Payment due</span>;
  if (b.stage === 'paid') return <span className="chip green"><Svg size={14}>{STAGES[3].icon}</Svg>Paid</span>;
  if (b.stage === 'solutions') return <span className="chip amber"><Svg size={14}>{STAGES[1].icon}</Svg>{b.solutions} {b.solutions === 1 ? 'solution' : 'solutions'}</span>;
  if (b.stage === 'closed') return <span className="chip">Closed</span>;
  return <span className="chip"><Svg size={14}>{STAGES[0].icon}</Svg>Waiting</span>;
}

function Row({ b, now }) {
  const solved = b.merged ? <span>Solved by {b.merged}</span> : null;
  const icon = (b.stage === 'due' || b.stage === 'paid') && b.merged
    ? <Avatar name={b.merged} className="av l" />
    : <span className="ic"><Svg size={18}>{b.stage === 'closed' ? CLOSED_ICON : (STAGES.find(s => s.key === b.stage)?.icon ?? STAGES[0].icon)}</Svg></span>;
  const meta = b.confirm !== undefined
    ? <><span>{b.repository}</span><b>Did you use #{b.confirm}?</b></>
    : b.checking !== undefined
    ? <><span>{b.repository}</span><span>Omakase Box is checking #{b.checking}.</span></>
    : b.no_new_work !== undefined
    ? <><span>{b.repository}</span><span>#{b.no_new_work} was merged without new work.</span></>
    : b.stage === 'paid'
    ? <><span>{b.repository}</span>{solved}<span>{paidWith(b.paid_by)}</span></>
    : b.stage === 'due'
      ? <>{b.gone ? null : <span>{b.repository}</span>}{solved}</>
      : <><span>{b.repository}</span><span title={b.created_at}>{ago(b.created_at, now)}</span></>;
  const body = (
    <>
      {icon}
      <div className="m"><div className="b">{b.title}</div><div className="meta">{meta}</div></div>
      <div className="end2"><Chip b={b} /><span className="price">${b.reward}</span></div>
    </>
  );
  // A bounty GitHub no longer has has no page to link to: the same row, not a link (as Solutions shows a gone row).
  if (b.gone) return <div className="item" data-bounty={b.id} data-stage={b.stage} data-gone="">{body}</div>;
  return <a className="item" href={`/b/${b.id}/`} data-bounty={b.id} data-stage={b.stage}>{body}</a>;
}

export default function YourBounties({ bounties, now = Date.now() }) {
  const [view, setView] = useState(null);
  const [shown, setShown] = useState(SHOW);
  const list = bounties.list;
  const of = key => list.filter(b => b.stage === key);
  const rank = b => ORDER.indexOf(b.stage);
  const rows = (view === null ? list : of(view)).slice().sort((a, b) => rank(a) - rank(b));
  const visible = rows.slice(0, shown);
  const choose = key => { setView(view === key ? null : key); setShown(SHOW); };
  return (
    <>
      <div className="stages" role="group" aria-label="Stages">
        {STAGES.map(stage => {
          const rowsOf = of(stage.key);
          const total = sum(rowsOf);
          const on = view === stage.key;
          return (
            <button key={stage.key} type="button" className={`stage${on ? ' on' : ''}${total === 0 ? ' z' : ''}`} data-stage-tab={stage.key} aria-pressed={on} onClick={() => choose(stage.key)}>
              <span className="t"><span className={`ic s ${stage.tone}`}><Svg size={16}>{stage.icon}</Svg></span>{stage.name}</span>
              <span className="v">${total}</span>
              <span className="c">{rowsOf.length === 0 ? 'None' : count(rowsOf.length)}</span>
            </button>
          );
        })}
      </div>
      {list.length === 0
        ? (
          <div data-no-bounties className="box center" style={{ padding: "64px 24px", marginTop: 12 }}>
            <div style={{ display: "grid", placeItems: "center" }}><span className="ic"><Svg size={18}>{INBOX}</Svg></span></div>
            <div className="b" style={{ marginTop: 16 }}>No bounties yet</div>
            <div style={{ marginTop: 20 }}><a className="btn s" href="/start/"><span>Post a bounty</span></a></div>
          </div>
        )
        : (
          <div className="box lst" data-list>
            {visible.map(b => <Row key={b.id} b={b} now={now} />)}
            {rows.length === 0 ? <p data-none className="item" style={{ justifyContent: 'center', color: 'var(--soft)' }}>None at this stage.</p> : null}
          </div>
        )}
      {rows.length > shown ? <div style={{ textAlign: 'center', marginTop: 16 }}><button type="button" className="btn line s" onClick={() => setShown(shown + SHOW)}>Show more</button></div> : null}
    </>
  );
}
