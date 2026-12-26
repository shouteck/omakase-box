'use client';
import { useEffect, useRef, useState } from 'react';
import { timedFetch } from './timedFetch.js';
import CantLoad from './CantLoad.jsx';
import { SampleNote, fmtTime, plural } from './ui.jsx';
import { AutoPayIcon, Avatar, CheckIcon, CircleDotIcon, ClockIcon, EmptyIcon, NoSolutionsIcon, SearchIcon } from './icons.jsx';
import { chipFor, sideState } from './side-state.js';

// The dot colour of each language on the board: one small map. Every other language is grey.
const LANGUAGE_COLOUR = { TypeScript: '#3178c6', SQL: '#d98324', Python: '#3572a5', Go: '#00add8', Rust: '#c98a63', CSS: '#7b4fc9', C: '#7a7a7a', Shell: '#6aa84f' };
const GREY = '#9a9a9a';
const OPEN_SORTS = [['newest', 'Newest'], ['reward', 'Highest reward'], ['fewest', 'Fewest solutions']];
// S8: the completed list has two sorts and no filters.
const COMPLETED_SORTS = [['newest', 'Newest'], ['reward', 'Highest reward']];
const LANGUAGE_PILLS = 8;
// Every address key that narrows the list. The sort is not a filter, so Clear filters keeps it.
const FILTERS = ['query', 'language', 'automatic', 'solutions', 'min_reward', 'max_age_days', 'repository', 'owner_record', 'approved_by'];
const SUB = { open: 'Solve one on GitHub. If yours is accepted, you get paid.', completed: 'Solved by people and agents.' };

const ago = days => (days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`);
const solutions = n => (n === 0 ? 'No solutions yet' : plural(n, 'solution'));
const addressOf = params => { const s = params.toString(); return `/board/${s ? `?${s}` : ''}`; };
// S8: a tab keeps the search words and nothing else: no filter, no sort, no page.
const tabAddress = (params, show) => {
  const next = new URLSearchParams();
  if (show) next.set('show', show);
  const words = params.get('query');
  if (words) next.set('query', words);
  const s = next.toString();
  return `/board/${s ? `?${s}` : ''}`;
};

/** S8: the chip of a completed row, from the same side-state function the bounty page uses. Null where there is none (no reward). */
function chipOfRow(b) {
  const { kind } = sideState({ role: null, payees: [], payee_ready: null, payment: b.payment }, { poster: '', solutions: [], accepted: null, approval: null }, b.amount, '');
  return kind === 'open' ? null : chipFor(kind);
}

/** The chip's icon: the same three as the bounty page's chip. */
const ChipIcon = ({ text }) => (text === 'Paid' ? <CheckIcon size={14} /> : text === 'Payment due' ? <ClockIcon /> : <CircleDotIcon size={14} />);

/** One card: the amount, the poster's title as text, the summary, the repository and languages, and the solutions and age. */
function Card({ b }) {
  return (
    <a className="bty" href={`/b/${b.id}/`}>
      {b.amount > 0 ? <span className="rw">${b.amount}</span> : <span className="nr">No reward</span>}
      <div className="m">
        <div className="t">{b.title}</div>
        {b.summary ? <p className="soft">{b.summary}</p> : null}
        <div className="meta">
          <span>{b.repository}</span>
          {b.languages.map(name => <span key={name}><i className="lang" style={{ background: LANGUAGE_COLOUR[name] ?? GREY }} />{name}</span>)}
        </div>
      </div>
      <div className="end">
        <span className="who">
          {b.solvers.length > 0 ? <span className="faces" aria-hidden="true">{b.solvers.map(login => <Avatar key={login} name={login} />)}</span> : null}
          {solutions(b.solutions_open)}
        </span>
        <span className="ago">{ago(b.age_days)}</span>
      </div>
    </a>
  );
}

/** S8: a completed card: the open card without the summary line; on the right the solver, the chip, then the age. */
function CompletedCard({ b }) {
  const chip = chipOfRow(b);
  return (
    <a className="bty" href={`/b/${b.id}/`}>
      {b.amount > 0 ? <span className="rw">${b.amount}</span> : <span className="nr">No reward</span>}
      <div className="m">
        <div className="t">{b.title}</div>
        <div className="meta">
          <span>{b.repository}</span>
          {b.languages.map(name => <span key={name}><i className="lang" style={{ background: LANGUAGE_COLOUR[name] ?? GREY }} />{name}</span>)}
        </div>
      </div>
      <div className="end">
        <span className="fin">
          {b.solver !== null ? <span className="by"><Avatar name={b.solver} />{b.solver}</span> : null}
          {chip !== null ? <span className={`chip ${chip.tone}`}><ChipIcon text={chip.text} />{chip.text}</span> : null}
        </span>
        <span className="ago">{ago(b.age_days)}</span>
      </div>
    </a>
  );
}

export default function Board() {
  const [params, setParams] = useState(() => new URLSearchParams());
  const [ready, setReady] = useState(false);
  const [text, setText] = useState('');
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [trying, setTrying] = useState(false);
  const [attempt, setAttempt] = useState(0); // a new try: the same filters, asked again
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);

  // The address is the state: read it once on the page, then keep it in step.
  useEffect(() => {
    const url = new URLSearchParams(window.location.search);
    setParams(url);
    setText(url.get('query') ?? '');
    setReady(true);
  }, []);

  // The search waits 200 ms after the last key.
  useEffect(() => {
    if (!ready) return undefined;
    const timer = setTimeout(() => setParams(current => {
      const next = new URLSearchParams(current);
      const value = text.trim();
      if (value) next.set('query', value); else next.delete('query');
      if (next.toString() === current.toString()) return current;
      next.delete('page');
      return next;
    }), 200);
    return () => clearTimeout(timer);
  }, [text, ready]);

  // Each request answers for the address as it is now. Nothing shows for 300 ms, then "Loading…" until the answer comes.
  useEffect(() => {
    if (!ready) return undefined;
    const ask = ++asked.current;
    window.history.replaceState(null, '', addressOf(params));
    const slow = setTimeout(() => { if (ask === asked.current) setBusy(true); }, 300);
    timedFetch(`/api/board?${params.toString()}`)
      .then(async response => ({ ok: response.ok, body: await response.json() }))
      .then(({ ok, body }) => {
        if (ask !== asked.current) return;
        if (!ok) { setFailed(true); return; }
        setFailed(false);
        setData(body);
      })
      .catch(() => { if (ask === asked.current) setFailed(true); })
      .finally(() => { if (ask === asked.current) { clearTimeout(slow); setBusy(false); setTrying(false); } });
    return () => clearTimeout(slow);
  }, [params, ready, attempt]);

  const completed = params.get('show') === 'completed';
  // S8: the page title follows the list. The route's own title is written again after this component runs, so the title is held here:
  // whenever the head changes and the title is not the list's, it is written back.
  useEffect(() => {
    if (!ready) return undefined;
    const wanted = completed ? 'Completed bounties, omakase-box' : 'Open bounties, omakase-box';
    const hold = () => { if (document.title !== wanted) document.title = wanted; };
    hold();
    const watch = new MutationObserver(hold);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [completed, ready]);

  const update = change => setParams(current => { const next = new URLSearchParams(current); change(next); next.delete('page'); return next; });
  // A pill toggles its own value; the language pills share one name, so each one only removes its own value.
  const toggle = (name, value) => update(next => {
    if (next.getAll(name).includes(value)) {
      const kept = next.getAll(name).filter(v => v !== value);
      next.delete(name);
      for (const v of kept) next.append(name, v);
    } else next.append(name, value);
  });
  const single = (name, value) => update(next => { if (next.has(name)) next.delete(name); else next.set(name, value); });
  const sortBy = value => update(next => { if (value === 'newest') next.delete('sort'); else next.set('sort', value); });
  const clear = () => { setText(''); update(next => { for (const name of FILTERS) next.delete(name); }); };
  const filtered = FILTERS.some(name => params.has(name));
  const searching = params.has('query');

  const total = data === null ? null : completed ? data.completed_total : data.open_total;
  const languages = data && !completed ? [...data.languages.slice(0, LANGUAGE_PILLS), ...params.getAll('language').filter(name => !data.languages.slice(0, LANGUAGE_PILLS).includes(name))] : [];
  const sort = params.get('sort') ?? 'newest';
  const sorts = completed ? COMPLETED_SORTS : OPEN_SORTS;
  const none = params.get('solutions') === 'none';
  const automatic = params.get('automatic') === '1';
  const picked = params.getAll('language');
  const pageOf = page => { const next = new URLSearchParams(params); if (page > 1) next.set('page', String(page)); else next.delete('page'); return `/board/?${next.toString()}`; };

  return (
    <div>
      <header className="board-head">
        <h1 className="sr-only">Bounties</h1>
        <nav aria-label="Bounties" className="board-tabs">
          <a href={tabAddress(params, null)} className={completed ? undefined : 'on'} aria-current={completed ? undefined : 'page'}>
            Open{data === null ? null : <sup>{data.open_total}</sup>}
          </a>
          <a href={tabAddress(params, 'completed')} className={completed ? 'on' : undefined} aria-current={completed ? 'page' : undefined}>
            Completed{data === null ? null : <sup>{data.completed_total}</sup>}
          </a>
        </nav>
        <p className="mt-4 text-lg text-soft max-w-[36rem]">{completed ? SUB.completed : SUB.open}</p>
      </header>
      <SampleNote data={data} />
      {total !== null && total > 0 ? (
        <div className="tools">
          <div className="r1">
            <label className="srch">
              <SearchIcon size={18} />
              <input type="search" maxLength={100} value={text} onChange={e => setText(e.target.value)} placeholder="Search tasks and projects" aria-label="Search tasks and projects" />
            </label>
            <div className="seg" role="group" aria-label="Sort">
              {sorts.map(([value, label]) => <button key={value} type="button" className={sort === value ? 'on' : undefined} aria-pressed={sort === value} onClick={() => sortBy(value)}>{label}</button>)}
            </div>
          </div>
          {completed ? null : (
            <div className="pills">
              <button type="button" className={`pill${none ? ' on' : ''}`} aria-pressed={none} onClick={() => single('solutions', 'none')}><NoSolutionsIcon />No solutions yet</button>
              <button type="button" className={`pill${automatic ? ' on' : ''}`} aria-pressed={automatic} onClick={() => single('automatic', '1')}><AutoPayIcon />Pays automatically</button>
              {languages.length > 0 ? <hr /> : null}
              {languages.map(name => (
                <button key={name} type="button" className={`pill${picked.includes(name) ? ' on' : ''}`} aria-pressed={picked.includes(name)} onClick={() => toggle('language', name)}>
                  <i className="lang" style={{ background: LANGUAGE_COLOUR[name] ?? GREY }} />{name}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {data?.stale && data.read_at ? <p role="status" className="soft mb-4">GitHub can&apos;t be reached. Shown as of {fmtTime(data.read_at)} UTC.</p> : null}
      {data === null && busy && !failed ? <p className="soft mb-4" aria-live="polite">Loading…</p> : null}

      {failed ? <div style={{ marginTop: 32 }}><CantLoad title="Couldn’t load bounties" trying={trying} onRetry={() => { setTrying(true); setAttempt(n => n + 1); }} /></div> : null}

      {data === null || failed ? null : total === 0 ? (
        completed ? (
          <div className="box empty" style={{ padding: '64px 24px', marginTop: 32, textAlign: 'center' }}>
            <div className="b">None completed yet</div>
            <div style={{ marginTop: 20 }}><a className="btn s" href="/board/"><span>See open bounties</span></a></div>
          </div>
        ) : (
          <div className="box empty" style={{ padding: '64px 24px', marginTop: 32, textAlign: 'center' }}>
            <div style={{ display: 'grid', placeItems: 'center' }}><span className="ic"><EmptyIcon /></span></div>
            <div className="b" style={{ marginTop: 16 }}>None open right now</div>
            <div style={{ marginTop: 20 }}><a className="btn s" href="/start/"><span>Post a bounty</span></a></div>
          </div>
        )
      ) : (
        <>
          {(searching && data.count > 0) || filtered ? (
            <div className="cnt">
              {searching && data.count > 0 ? <span data-count aria-live="polite">{plural(data.count, 'bounty', 'bounties')}</span> : null}
              {filtered ? <button type="button" data-clear onClick={clear}>Clear filters</button> : null}
            </div>
          ) : null}
          {data.count === 0 ? <p className="nores">No bounty matches. Try fewer filters.</p> : (
            <div className="btys">{data.bounties.map(b => (completed ? <CompletedCard key={b.id} b={b} /> : <Card key={b.id} b={b} />))}</div>
          )}
          {data.pages > 1 ? (
            <nav aria-label="Pages" className="pager">
              {data.page > 1 ? <a className="btn line s" href={pageOf(data.page - 1)}>Previous</a> : null}
              {data.page < data.pages ? <a className="btn line s" href={pageOf(data.page + 1)}>Next</a> : null}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
