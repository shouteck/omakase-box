'use client';
// Your solutions (4d(i), as drawn in design/solver.html): four stages that filter the list (tap again shows all), with real
// counts and sums. Each row says where it stands in one chip. A payment that waits on this person's answer reads "Did it
// arrive?", and that chip opens the answer. Closed without a merge is at the end of "all" only. More than 20 rows: "Show more".
import { useState } from 'react';
import { fmtDate } from './ui.jsx';
import { Avatar } from './icons.jsx';

const COIN = <><circle cx="12" cy="12" r="10" /><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" /><path d="M12 18V6" /></>;
const CLOCK = <><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>;
const CROSS = <><circle cx="12" cy="12" r="10" /><path d="m15 9-6 6M9 9l6 6" /></>;
const PENCIL = <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />;
const TICK = <path d="M20 6 9 17l-5-5" />;
const CODE = <><path d="m16 18 6-6-6-6" /><path d="m8 6-6 6 6 6" /></>;
const INBOX = <><polyline points="22 12 16 12 14 15 10 15 8 12 2 12" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11" /></>;
const STAGES = [
  { key: 'progress', name: 'In progress', tone: '', icon: CODE },
  { key: 'due', name: 'Owed to you', tone: 'blue', icon: COIN },
  { key: 'paid', name: 'Paid', tone: 'green', icon: <path d="M20 6 9 17l-5-5" /> },
  { key: 'closed', name: 'Not accepted', tone: '', icon: CROSS }
];
const SHOW = 20;
const CHECKS = { failing: { text: 'Checks failing', icon: CROSS }, pending: { text: 'Checks running', icon: CLOCK } };

const Svg = ({ size, children }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;

const sum = rows => rows.reduce((total, row) => total + row.reward, 0);
const count = n => `${n} ${n === 1 ? 'solution' : 'solutions'}`;
/** The order of "all": what waits on this person first, then what is owed, open work, paid, and the rest at the end. */
const rank = s => s.stage === 'paid' && s.needs_confirm ? 0 : s.stage === 'due' ? 1 : s.stage === 'progress' ? 2 : s.stage === 'paid' ? 3 : 4;

function Chip({ s, onConfirm }) {
  if (s.stage === 'due') return <span className="chip blue"><Svg size={14}>{COIN}</Svg>{s.one_of ? 'Owner chooses' : `${s.from} owes you`}</span>;
  if (s.stage === 'paid' && s.needs_confirm) return <button type="button" className="chip blue" data-confirm-row={s.id} onClick={() => onConfirm(s)}><Svg size={14}>{COIN}</Svg>Did it arrive?</button>;
  if (s.stage === 'paid' && s.not_arrived) return <span className="chip amber"><Svg size={14}>{CROSS}</Svg>Not arrived</span>;
  if (s.stage === 'paid') return <span className="chip green"><Svg size={14}>{STAGES[2].icon}</Svg>Paid</span>;
  if (s.stage === 'closed') return <span className="chip"><Svg size={14}>{CROSS}</Svg>Not accepted</span>;
  if (s.draft) return <span className="chip"><Svg size={14}>{PENCIL}</Svg>Draft</span>;
  const check = CHECKS[s.checks];
  return check ? <span className="chip"><Svg size={14}>{check.icon}</Svg>{check.text}</span> : <span className="chip"><Svg size={14}>{TICK}</Svg>Ready</span>;
}

/** The repository, then the pull request, or the one fact the board gives instead. */
function Meta({ s }) {
  return <><span>{s.repository}</span><span>{s.note ?? `Pull request #${s.pull_number}`}</span></>;
}

function Row({ s, onConfirm }) {
  return (
    <div className="item" data-solution={s.id} data-stage={s.stage}>
      <Avatar name={s.from} className="av l" />
      <div className="m"><div className="b"><a href={`/b/${s.id}/`} style={{ color: 'inherit' }}>{s.title}</a></div><div className="meta"><Meta s={s} /></div></div>
      <div className="end2"><Chip s={s} onConfirm={onConfirm} /><span className="price">${s.reward}</span></div>
    </div>
  );
}

export default function Solutions({ solutions, onConfirm }) {
  const list = solutions?.list ?? [];
  const [view, setView] = useState(null);
  const [shown, setShown] = useState(SHOW);
  if (list.length === 0) {
    return (
      <div data-no-solutions className="box center" style={{ padding: '64px 24px', marginTop: 0 }}>
        <div style={{ display: 'grid', placeItems: 'center' }}><span className="ic"><Svg size={18}>{INBOX}</Svg></span></div>
        <div className="b" style={{ marginTop: 16 }}>No solutions yet</div>
        <div style={{ marginTop: 20 }}><a className="btn s" href="/board/"><span>Browse bounties</span></a></div>
      </div>
    );
  }
  const of = key => list.filter(s => s.stage === key);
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
            <button key={stage.key} type="button" className={`stage${on ? ' on' : ''}${total === 0 ? ' z' : ''}`} data-solution-tab={stage.key} aria-pressed={on} onClick={() => choose(stage.key)}>
              <span className="t"><span className={`ic s ${stage.tone}`}><Svg size={16}>{stage.icon}</Svg></span>{stage.name}</span>
              <span className="v">${total}</span>
              <span className="c">{rowsOf.length === 0 ? 'None' : count(rowsOf.length)}</span>
            </button>
          );
        })}
      </div>
      <div className="box lst" data-list>
        {visible.map(s => <Row key={s.id} s={s} onConfirm={onConfirm} />)}
        {rows.length === 0 ? <p data-none className="item" style={{ justifyContent: 'center', color: 'var(--soft)' }}>None at this stage.</p> : null}
      </div>
      {rows.length > shown ? <div style={{ textAlign: 'center', marginTop: 16 }}><button type="button" className="btn line s" onClick={() => setShown(shown + SHOW)}>Show more</button></div> : null}
    </>
  );
}
