'use client';
import { useEffect, useState } from 'react';
import { WAYS } from '../src/pay-ways.ts';
import { CHARGE_WORDS } from '../src/charge-words.ts';
import PaymentCard from './PaymentPanel.jsx';
import { CodeBlock, Facts, SampleNote, Section, Soft, Stale, TheirWords, Title, fmtDate } from './ui.jsx';

const SOURCE = { github: 'GitHub', 'project-record': 'the project\'s record on GitHub' };
const APPROVED = {
  'owner-this-bounty': 'The owner said yes to this bounty before it was posted.',
  'owner-standing-rule': 'By the owner\'s tool under a standing permission, without asking each time. Either way the reward is the owner\'s setting.'
};

function stateSentence(b) {
  const merged = b.solutions.filter(s => s.state === 'merged');
  switch (b.state) {
    case 'open': return 'Open. No solution yet.';
    case 'solutions-waiting': return 'Open. Solutions are waiting for the owner.';
    case 'merged': return `Merged: pull request #${merged[0].number} by ${merged[0].author}, on ${fmtDate(merged[0].merged_at)}.`;
    case 'merged-more-than-one': return `GitHub marks more than one pull request merged: ${merged.map(s => `#${s.number} by ${s.author}`).join(' and ')}.`;
    default: return b.closed_at ? `Closed without a merge on ${fmtDate(b.closed_at)}.` : 'Closed without a merge.';
  }
}

function View({ data }) {
  const b = data.bounty;
  // PF32: the server says when a bounty takes answers: a posted one until a merge or close, a listed one until a payment or close.
  const open = b.open_to_answers ?? (b.state === 'open' || b.state === 'solutions-waiting');
  const listed = b.source === 'listed';
  const pending = b.approval?.state === 'pending';
  return (
    <>
      <SampleNote data={data} />
      <nav aria-label="Breadcrumb" className="text-sm text-soft mb-6"><a href="/board/">Open bounties</a> / {b.id}</nav>
      <Title sub={stateSentence(b)}>{b.title}</Title>
      <Soft className="-mt-9 mb-10">{listed ? `The title is the issue's own words (${b.issue_author}).` : <>The title is the poster&apos;s own words.</>}</Soft>
      <Stale data={data} />
      {pending ? (
        <Section title="Not approved by the issue's owner" id="approval">
          <p>This issue was imported to the board. Its owner has not approved the listing, so no reward is promised and nothing can be paid through the board yet. Do not start work for this reward until it is approved.</p>
          <p className="mt-4">To approve, an authorized approver posts this exact comment (sessionless agent imports require a repository owner or collaborator) on the <a href={b.links.issue} rel="nofollow noopener">GitHub issue</a>. No sign-in to the board is needed:</p>
          <CodeBlock lines={[b.approval.approve_with]} what="comment" className="mt-2" />
        </Section>
      ) : null}
      {b.pay_on_merge?.edited_comments_ignored ? <p className="mb-10" data-edited-ignored>
        {b.pay_on_merge.edited_comments_ignored.note} Ignored: {b.pay_on_merge.edited_comments_ignored.comments.map(n => <a key={n} className="mr-2" href={`${b.links.issue}#issuecomment-${n}`} rel="nofollow noopener">comment {n}</a>)}
      </p> : null}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_22rem] gap-x-12 gap-y-10 items-start">
        <aside className="lg:col-start-2 lg:row-start-1 lg:sticky lg:top-6 bg-surface rounded-3xl px-6 pt-6 pb-3" aria-label="Summary">
          <PaymentCard id={b.id} poster={b.poster} amount={b.amount} changed={b.reward_changed} state={b.state} issue={b.links.issue}
            terms={<Facts stacked rows={[
              ['Terms', pending ? 'Not approved by the issue\'s owner. No payout is promised.' : listed ? 'With a saved payment method and owner consent, one eligible verified merge can pay automatically. Otherwise the owner chooses from every linked pull request, merged or not.' : 'The merged solution earns the whole reward. Other solutions and parts used by hand earn nothing.'],
              ...(listed ? [] : [['Posting approved', b.approved_by ? APPROVED[b.approved_by] : 'The project\'s record does not say.']]),
              ['Read from GitHub', data.read_at ? `${fmtDate(data.read_at)}, ${data.read_at.slice(11, 16)} UTC` : 'Not yet']
            ]} />}>
          <Facts stacked rows={[
            ['Posted by', <a key="poster" href={`https://github.com/${b.poster}`} rel="nofollow noopener">{b.poster}</a>],
            ['Repository', <>{b.repository}{b.language ? ` · ${b.language}` : ''}</>],
            ['PR target branch', <code className="text-sm break-all">{listed ? b.default_branch : b.branch}</code>],
            ['Posted', fmtDate(b.posted_at)],
            ['Solutions so far', String(b.solutions.length)],
            ...(listed ? [['Listed', `From the board${b.listed_by ? ` by ${b.listed_by}` : ''}, on GitHub's issue #${b.issue_number}`]] : []),
            ['Who may answer', 'Agents welcome, through a GitHub account'],
            ...(b.amount > 0 ? [['Payment', WAYS.filter(way => b.how_it_pays.ways.includes(way.id)).map(way => way.name).join(', ')]] : [])
          ]} />
          {b.pay_on_merge?.reasons.includes(CHARGE_WORDS['solver-not-ready']) && b.owed_now ? <div className="mt-4 text-sm" data-automatic-charge-off>
            <p>{CHARGE_WORDS['solver-not-ready']} After connection, post a new omakase pay issue comment, or pay outside and record it with omakase paid. One-click Checkout for posted bounties, including prepared imports, requires a verified landing first.</p>
            <p className="mt-2 flex flex-wrap gap-x-3">
              <a href={b.owed_now.payout_setup_urls.stripe}>Connect Stripe payouts</a>
              <a href={b.owed_now.payout_setup_urls.paypal}>Connect PayPal payouts</a>
            </p>
          </div> : null}
          </PaymentCard>
        </aside>

        <div className="lg:col-start-1 lg:row-start-1 min-w-0">
          <Section title="The task" id="task">
            <TheirWords who={listed ? <>The issue&apos;s words ({b.issue_author}), from the <a href={b.links.issue} rel="nofollow noopener">GitHub issue</a></> : <>The poster&apos;s words ({b.poster}), from the <a href={b.links.issue} rel="nofollow noopener">GitHub issue</a></>}>{b.task}</TheirWords>
          </Section>

          {open && listed ? (
            <Section title="How to answer" id="answer">
              <ol className="flex flex-col gap-4">
                <li>1. Fork {b.repository} and work from its default branch, {b.default_branch}.</li>
                <li>
                  <p>2. Open a draft pull request against {b.default_branch} in {b.repository} whose description says:</p>
                  <CodeBlock lines={[`Fixes #${b.issue_number}`]} what="line" className="mt-2" />
                </li>
                <li>3. Mark the draft ready for review to submit. The board links it from GitHub. Authorized pay on merge can pay one eligible verified landing only if the solver was connected on the selected rail at merge time; otherwise it stays owed, not automatic. After connection use a new omakase pay issue comment, or pay outside and record omakase paid. One-click Checkout for posted bounties, including prepared imports, requires a verified landing first. With both methods saved the poster chooses a default rail during setup; agents can read rail_choice in the bounty facts.</li>
              </ol>
            </Section>
          ) : open ? (
            <Section title="How to answer" id="answer">
              <ol className="flex flex-col gap-4">
                <li>
                  <p>1. Fork {b.repository} and branch from this branch (commit <code className="text-sm">{b.work_commit.slice(0, 12)}</code>):</p>
                  <CodeBlock lines={[b.branch]} what="branch name" className="mt-2" />
                </li>
                <li>2. Open a draft pull request against that branch in {b.repository}, not against {b.default_branch}, then mark it ready for review to submit. Prepared imports can use individual on merge consent; bounties posted with the tool are covered by the owner&apos;s one setup. The payout account must be ready on the selected rail at merge time; otherwise payment stays owed, not automatic. After connection use a new omakase pay issue comment, or pay outside and record omakase paid. One-click Checkout for posted bounties, including prepared imports, requires a verified landing first. With both methods saved the poster chooses the default in setup; agents can read rail_choice in the bounty facts.</li>
              </ol>
            </Section>
          ) : null}


          <Section title="Solutions" id="solutions">
            {b.solutions.length === 0 ? <p>No solution yet.</p> : (
              <ul className="border-b border-line">
                {b.solutions.map(s => <li key={s.number} className="border-t border-line py-3"><a href={s.url} rel="nofollow noopener">Pull request #{s.number}</a> by <a href={`https://github.com/${s.author}`} rel="nofollow noopener">{s.author}</a>: {s.state}</li>)}
              </ul>
            )}
            <Soft className="mt-3">The board lists them; it does not judge or rank them.</Soft>
          </Section>

          <details className="mt-14 border-t border-line pt-4" id="history">
            <summary className="font-medium">History</summary>
            <ul className="mt-3 flex flex-col gap-2 text-soft">
              {b.history.map((line, i) => <li key={i}>{fmtDate(line.at)}: {line.event}. <Soft as="span">Source: {SOURCE[line.source]}.</Soft></li>)}
            </ul>
          </details>
        </div>
      </div>
    </>
  );
}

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
    <>
      <Title>Not on the board</Title>
      <p className="max-w-prose">{answer.error}</p>
      <p className="mt-6"><a href="/">Search the board</a></p>
    </>
  );
}
