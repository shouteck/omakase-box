'use client';
import { useEffect, useState } from 'react';
import PaymentCard, { chipOf } from './PaymentPanel.jsx';
import { Section, CodeBlock, SampleNote, fmtTime } from './ui.jsx';
import { Avatar, CheckIcon, CircleDotIcon, ClockIcon, ExternalIcon, GitHubMark, PullRequestIcon } from './icons.jsx';

const SHOWN_SOLUTIONS = 10;
const TRACK = ['Open', 'Solutions in', 'Accepted', 'Paid'];
const DAY = 86400000;

const ago = iso => {
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY));
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};

/** A solution's word, from GitHub's state and the payment answer: accepted when it is the one being paid. */
function solutionWord(s, pay) {
  if (s.state === 'merged') {
    const owed = pay?.payment?.owed;
    const chosen = owed?.to === s.author || (owed?.to_one_of ?? []).includes(s.author);
    return chosen ? ['Accepted', 'green'] : ['Merged', 'green'];
  }
  return s.state === 'open' ? ['Open', ''] : ['Closed', ''];
}

function View({ data }) {
  const b = data.bounty;
  const [pay, setPay] = useState(null);
  const listed = b.source === 'listed';
  const pending = b.approval?.state === 'pending';
  const [chipText, chipTone] = chipOf(pay, b, b.state);
  const accepted = b.state === 'merged' || b.state === 'merged-more-than-one' || (pay?.payment?.owed ?? null) !== null;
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
          <span className={`chip ${chipTone}`}><CircleDotIcon size={14} />{chipText}</span>
          {b.languages.map(name => <span key={name}><i className="lang" style={{ background: LANGUAGE_COLOUR[name] ?? '#9a9a9a' }} />{name}</span>)}
          <span><ClockIcon />{ago(b.posted_at)}</span>
        </div>
      </div>

      <div className="track">
        {TRACK.map((label, i) => (
          <div key={label} className={i < last || (i === last && last === TRACK.length - 1) ? 'done' : i === last ? 'now' : undefined}>
            <i>{i < last || (i === last && last === TRACK.length - 1) ? <CheckIcon size={14} /> : i === last ? <CircleDotIcon size={12} /> : null}</i>{label}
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
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{b.task}</p>
            </div>
          </section>

          {pending ? (
            <Section title="Not approved by the issue's owner" id="approval">
              <p>This issue was imported to the board. Its owner has not approved the listing, so no reward is promised and nothing can be paid through the board yet. Do not start work for this reward until it is approved.</p>
              <p className="mt-4">To approve, an authorized approver posts this exact comment (sessionless agent imports require a repository owner or collaborator) on the <a href={b.links.issue} rel="nofollow noopener">GitHub issue</a>. No sign-in to the board is needed:</p>
              <CodeBlock lines={[b.approval.approve_with]} what="comment" className="mt-2" />
            </Section>
          ) : null}

          <section className="sec" id="solutions">
            <h2>Solutions {b.solutions.length > 0 ? <span className="n">{b.solutions.length}</span> : null}</h2>
            {b.solutions.length === 0 ? <p className="soft">No solutions yet.</p> : (
              <div className="box">
                {b.solutions.slice(0, SHOWN_SOLUTIONS).map(s => {
                  const [word, tone] = solutionWord(s, pay);
                  return (
                    <a key={s.number} className={`ln go`} href={s.url} rel="nofollow noopener" title={`Open pull request #${s.number} on GitHub`}>
                      <PullRequestIcon />
                      <div><span className="b">#{s.number}</span> <span className="soft">by {s.author}</span></div>
                      <span className="r" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <span className={`chip ${tone}`}>{word}</span>
                        <span className="out"><ExternalIcon size={14} /></span>
                      </span>
                    </a>
                  );
                })}
                {b.solutions.length > SHOWN_SOLUTIONS ? <a className="ln" href={b.links.issue} rel="nofollow noopener">See all on GitHub</a> : null}
              </div>
            )}
            {b.solutions.length > 0 ? <p className="soft sm mt-3">The board lists them; it does not judge or rank them.</p> : null}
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
        setAnswer({ error: 'The board could not be reached. Next: reload this page.' });
      }
    })();
  }, []);
  if (answer === null) return <p className="text-sm text-soft" aria-live="polite">Reading the board.</p>;
  if (answer.data) return <View data={answer.data} />;
  return (
    <div className="btop">
      <h1>Not on the board</h1>
      <p className="soft">It may be closed, private or above its owner&apos;s maximum.</p>
      <p className="soft sm">{answer.error}</p>
      <div style={{ marginTop: 20 }}><a className="btn s" href="/board/"><span>Browse bounties</span></a></div>
    </div>
  );
}
