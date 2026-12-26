'use client';
import { useEffect, useState } from 'react';
import PaymentCard, { chipOf } from './PaymentPanel.jsx';
import { SampleNote, fmtTime } from './ui.jsx';
import Markdown from './Markdown.jsx';
import { Avatar, CheckIcon, CircleDotIcon, ClockIcon, DollarIcon, ExternalIcon, GitHubMark, PullRequestIcon } from './icons.jsx';

const SHOWN_SOLUTIONS = 10;
const TRACK = [['Open', CheckIcon], ['Solutions in', PullRequestIcon], ['Accepted', CheckIcon], ['Paid', DollarIcon]];
const DAY = 86400000;

const ago = iso => {
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY));
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};

/** A solution's word: Accepted when it is the accepted pull request, even if open or closed; otherwise GitHub's state. */
function solutionWord(s, acceptedNumber) {
  if (s.number === acceptedNumber) return ['Accepted', 'green'];
  if (s.state === 'merged') return ['Merged', 'green'];
  return s.state === 'open' ? ['Open', ''] : ['Closed', ''];
}

function View({ data }) {
  const b = data.bounty;
  const [pay, setPay] = useState(null);
  const listed = b.source === 'listed';
  const [chipText, chipTone] = chipOf(pay, b, b.state);
  // b.accepted comes from the server with its pull request; it may be missing.
  // The owed solution's pull request is the accepted one when the server's field is missing.
  const owedTo = pay?.payment?.owed?.to ?? null;
  const acceptedNumber = b.accepted?.pull_request ?? b.solutions.find(s => s.state === 'merged' && s.author === owedTo)?.number ?? null;
  // Nothing is accepted while only the poster can confirm it, while it is being checked, or where a merge brought no new work.
  const undecided = ['confirm', 'checking', 'no_new_work'].some(key => pay?.payment?.[key] !== undefined);
  const accepted = undecided ? false : acceptedNumber !== null || b.state === 'accepted' || b.state === 'merged' || b.state === 'merged-more-than-one' || (pay?.payment?.owed ?? null) !== null;
  const paid = pay?.payment?.recorded_paid != null;
  const reached = [true, b.solutions.length > 0, accepted, paid];
  // The last step reached is the one the bounty is in; the steps before it are done, and Paid is done once reached.
  const last = reached.lastIndexOf(true);
  const author = listed ? b.issue_author : b.poster;

  return (
    <>
      <SampleNote data={data} />
      {data.stale && data.read_at ? <p role="status" className="soft mb-4">GitHub can&apos;t be reached. Shown as of {fmtTime(data.read_at)} UTC.</p> : null}
      <nav aria-label="Breadcrumb" className="crumb"><a href="/board/">Bounties</a> / <span>{b.repository}</span></nav>
      <div className="btop">
        <h1>{b.title}</h1>
        <div className="meta">
          <span className={`chip ${chipTone}`}>{chipText === 'Paid' ? <CheckIcon size={14} /> : chipText === 'Payment due' ? <ClockIcon /> : <CircleDotIcon size={14} />}{chipText}</span>
          {b.languages.map(name => <span key={name}><i className="lang" style={{ background: LANGUAGE_COLOUR[name] ?? '#9a9a9a' }} />{name}</span>)}
          <span><ClockIcon />{ago(b.posted_at)}</span>
        </div>
      </div>

      <div className="track">
        {TRACK.map(([label, Icon], i) => (
          <div key={label} className={i < last || (i === last && last === TRACK.length - 1) ? 'done' : i === last ? 'now' : undefined}>
            <i>{i < last || (i === last && last === TRACK.length - 1) ? <CheckIcon size={14} /> : <Icon size={14} />}</i>{label}
          </div>
        ))}
      </div>

      <div className="two">
        <div className="min-w-0">
          <section className="sec" id="task">
            <h2>Task</h2>
            <div className="box task">
              <div className="h">
                <Avatar name={author} />
                <span><b className="b" style={{ color: 'var(--ink)' }}>{author}</b> wrote this</span>
                <a className="r" href={b.links.issue} rel="nofollow noopener"><GitHubMark size={14} />Issue #{b.issue_number}</a>
              </div>
              <Markdown text={b.task} />
            </div>
          </section>


          <section className="sec" id="solutions">
            <h2>Solutions {b.solutions.length > 0 ? <span className="n">{b.solutions.length}</span> : null}</h2>
            {b.solutions.length === 0 ? <div className="box"><p className="soft">No solutions yet.</p></div> : (
              <div className="box">
                {b.solutions.slice(0, SHOWN_SOLUTIONS).map(s => {
                  const [word, tone] = solutionWord(s, acceptedNumber);
                  return (
                    <a key={s.number} className="ln go" href={s.url} rel="nofollow noopener" title={`Open pull request #${s.number} on GitHub`}>
                      <Avatar name={s.author} />
                      <div><span className="b">#{s.number}</span> <span className="soft">by {s.author}</span></div>
                      <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <span className={`chip ${tone}`}>{word === 'Accepted' ? <CheckIcon size={12} /> : <PullRequestIcon size={12} />}{word}</span>
                        <span className="out"><ExternalIcon size={14} /></span>
                      </span>
                    </a>
                  );
                })}
                {b.solutions.length > SHOWN_SOLUTIONS ? <a className="ln" href={b.links.issue} rel="nofollow noopener">See all on GitHub</a> : null}
              </div>
            )}
          </section>
        </div>

        <PaymentCard id={b.id} b={b} amount={b.amount} changed={b.reward_changed} state={b.state} issue={b.links.issue} onView={setPay} />
      </div>
    </>
  );
}

const LANGUAGE_COLOUR = { TypeScript: '#3178c6', SQL: '#d98324', Python: '#3572a5', Go: '#00add8', Rust: '#c98a63', CSS: '#7b4fc9', C: '#7a7a7a', Shell: '#6aa84f' };

export default function BountyView() {
  const [answer, setAnswer] = useState(null);
  useEffect(() => {
    const id = /^\/b\/([^/]+)/.exec(window.location.pathname)?.[1] ?? '';
    (async () => {
      try {
        const response = await fetch(`/api/b/${encodeURIComponent(id)}`);
        const body = await response.json();
        setAnswer(response.ok ? { data: body } : { error: body.error });
      } catch {
        setAnswer({ error: 'Omakase Box could not be reached. Next: reload this page.' });
      }
    })();
  }, []);
  if (answer === null) return <p className="text-sm text-soft" aria-live="polite">Loading</p>;
  if (answer.data) return <View data={answer.data} />;
  return (
    <div className="btop">
      <h1>Not on Omakase Box</h1>
      <p className="soft">It may be closed, private or above its owner&apos;s maximum.</p>
      <div style={{ marginTop: 20 }}><a className="btn s" href="/board/"><span>Browse bounties</span></a></div>
    </div>
  );
}
