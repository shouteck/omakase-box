'use client';
import { useEffect, useRef, useState } from 'react';
import { SampleNote, fmtTime, plural } from './ui.jsx';
import { AutoPayIcon, Avatar, EmptyIcon, NoSolutionsIcon, SearchIcon } from './icons.jsx';

// The dot colour of each language on the board: one small map. Every other language is grey.
const LANGUAGE_COLOUR = { TypeScript: '#3178c6', SQL: '#d98324', Python: '#3572a5', Go: '#00add8', Rust: '#c98a63', CSS: '#7b4fc9', C: '#7a7a7a', Shell: '#6aa84f' };
const GREY = '#9a9a9a';
const SORTS = [['newest', 'Newest'], ['reward', 'Highest reward'], ['fewest', 'Fewest solutions']];
const LANGUAGE_PILLS = 8;
// Every address key that narrows the list. The sort is not a filter, so Clear filters keeps it.
const FILTERS = ['query', 'language', 'automatic', 'solutions', 'min_reward', 'max_age_days', 'repository', 'owner_record', 'approved_by'];

const ago = days => (days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`);
const solutions = n => (n === 0 ? 'No solutions yet' : plural(n, 'solution'));
const addressOf = params => { const s = params.toString(); return `/board/${s ? `?${s}` : ''}`; };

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
          {b.solvers.length > 0 ? <span className="stack" aria-hidden="true">{b.solvers.map(login => <Avatar key={login} name={login} />)}</span> : null}
          {solutions(b.solutions_open)}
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
    fetch(`/api/board?${params.toString()}`)
      .then(async response => ({ ok: response.ok, body: await response.json() }))
      .then(({ ok, body }) => {
        if (ask !== asked.current) return;
        if (!ok) { setFailed(true); return; }
        setFailed(false);
        setData(body);
      })
      .catch(() => { if (ask === asked.current) setFailed(true); })
      .finally(() => { if (ask === asked.current) { clearTimeout(slow); setBusy(false); } });
    return () => clearTimeout(slow);
  }, [params, ready]);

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

  const languages = data ? [...data.languages.slice(0, LANGUAGE_PILLS), ...params.getAll('language').filter(name => !data.languages.slice(0, LANGUAGE_PILLS).includes(name))] : [];
  const sort = params.get('sort') ?? 'newest';
  const none = params.get('solutions') === 'none';
  const automatic = params.get('automatic') === '1';
  const picked = params.getAll('language');
  const pageOf = page => { const next = new URLSearchParams(params); if (page > 1) next.set('page', String(page)); else next.delete('page'); return `/board/?${next.toString()}`; };

  return (
    <div>
      <SampleNote data={data} />
      {data !== null && data.open_total > 0 ? (
        <div className="tools">
          <div className="r1">
            <label className="srch">
              <SearchIcon size={18} />
              <input type="search" maxLength={100} value={text} onChange={e => setText(e.target.value)} placeholder="Search tasks and projects" aria-label="Search tasks and projects" />
            </label>
            <div className="seg" role="group" aria-label="Sort">
              {SORTS.map(([value, label]) => <button key={value} type="button" className={sort === value ? 'on' : undefined} aria-pressed={sort === value} onClick={() => sortBy(value)}>{label}</button>)}
            </div>
          </div>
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
        </div>
      ) : null}

      {data?.stale && data.read_at ? <p role="status" className="soft mb-4">GitHub can&apos;t be reached. Shown as of {fmtTime(data.read_at)} UTC.</p> : null}
      {data === null && busy && !failed ? <p className="soft mb-4" aria-live="polite">Loading…</p> : null}

      {failed ? <p role="status" className="mt-8 border-l-2 border-accent pl-4">Can&apos;t load bounties. Reload the page.</p> : null}

      {data === null || failed ? null : data.open_total === 0 ? (
        <div className="box empty" style={{ padding: '64px 24px', marginTop: 32, textAlign: 'center' }}>
          <div style={{ display: 'grid', placeItems: 'center' }}><span className="ic"><EmptyIcon /></span></div>
          <div className="b" style={{ marginTop: 16 }}>None open right now</div>
          <div style={{ marginTop: 20 }}><a className="btn s" href="/start/"><span>Post a bounty</span></a></div>
        </div>
      ) : (
        <>
          <div className="cnt">
            {data.count > 0 ? <span data-count aria-live="polite">{plural(data.count, 'bounty', 'bounties')}</span> : null}
            {filtered ? <button type="button" data-clear onClick={clear}>Clear filters</button> : null}
          </div>
          {data.count === 0 ? <p className="nores">No bounty matches. Try fewer filters.</p> : (
            <div className="btys">{data.bounties.map(b => <Card key={b.id} b={b} />)}</div>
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
