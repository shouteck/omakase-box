'use client';
// Your solutions (4d(i), as drawn in design/solver.html): four stages that filter the list (tap again shows all), with real
// counts and sums. Each row says where it stands in one chip. A payment that waits on this person's answer reads "Did it
// arrive?", and that chip opens the answer. Closed without a merge is at the end of "all" only. More than 20 rows: "Show more".
import { useState } from 'react';
import { fmtDate } from './ui.jsx';
import { Avatar } from './icons.jsx';

const STAGES = [
  { key: 'progress', name: 'In progress', tone: '', icon: <><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></> },
  { key: 'due', name: 'Owed to you', tone: 'blue', icon: <><circle cx="12" cy="12" r="10" /><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" /><path d="M12 18V6" /></> },
  { key: 'paid', name: 'Paid', tone: 'green', icon: <path d="M20 6 9 17l-5-5" /> },
  { key: 'closed', name: 'Not accepted', tone: '', icon: <><circle cx="12" cy="12" r="10" /><path d="m15 9-6 6M9 9l6 6" /></> }
];
const SHOW = 20;
const CHECKS = { failing: 'Checks failing', pending: 'Checks running' };

const Svg = ({ size, children }) => <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;

const sum = rows => rows.reduce((total, row) => total + row.reward, 0);
const count = n => `${n} ${n === 1 ? 'solution' : 'solutions'}`;
/** The order of "all": what waits on this person first, then what is owed, open work, paid, and the rest at the end. */
const rank = s => s.stage === 'paid' && s.needs_confirm ? 0 : s.stage === 'due' ? 1 : s.stage === 'progress' ? 2 : s.stage === 'paid' ? 3 : 4;

function Chip({ s, onConfirm }) {
  if (s.stage === 'due') return <span className="chip blue">{s.one_of ? 'Owner chooses' : `${s.from} owes you`}</span>;
  if (s.stage === 'paid' && s.needs_confirm) return <button type="button" className="chip blue" data-confirm-row={s.id} onClick={() => onConfirm(s)}>Did it arrive?</button>;
  if (s.stage === 'paid' && s.not_arrived) return <span className="chip amber">Not arrived</span>;
  if (s.stage === 'paid') return <span className="chip green"><Svg size={14}>{STAGES[2].icon}</Svg>Paid</span>;
  if (s.stage === 'closed') return <span className="chip">Not accepted</span>;
  if (s.draft) return <span className="chip">Draft</span>;
  return <span className="chip">{CHECKS[s.checks] ?? 'Ready'}</span>;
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
      <div data-no-solutions className="border-t border-line text-center py-14">
        <p className="font-medium">No solutions yet</p>
        <p className="text-sm text-soft max-w-[26rem] mx-auto mt-1">When you open a pull request on a bounty, it appears here and moves across the four stages.</p>
        <p className="mt-4 text-sm"><a href="/board/">Browse bounties</a></p>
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
