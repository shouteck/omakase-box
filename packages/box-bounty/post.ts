import { bountyIssueTitle, ISSUE_BODY_MAX, ISSUE_TITLE_MAX, renderBountyIssue } from './issue.js';
import { type GitHubPlan,notIncluded,notIncludedLine,planGitHub } from './publish-plan.js';
import { invalid,publicRepository,signedAccount,type GitHubPublication,publicationRef,remoteBranchSha } from './gh.js';
import { sendIssue } from './reconcile.js';
import { git } from './git.js';
import { boardAddress, tellBoard } from './board.js';
import { loadRecord,appendEvents,transitionTo } from './record.js';
import { assertMinimumReward, rewardAmountFor, rewardForPost } from './money.js';
import type { BountyRecord } from './record.js';
import { boundAmount,formatFor } from './format.js';
import { showPath } from './notice.js';
import { loadSettings } from './settings.js';

// GitHub's own ceilings, the tool's bar (BT49): its validation answers "body is
// too long (maximum is 65536 characters)" and refuses a title over 256; both
// count Unicode code points, so a character here is one code point. Checked
// before anything is pushed, so the size is named instead of a failed create.
export { ISSUE_BODY_MAX, ISSUE_TITLE_MAX } from './issue.js';
const characters = (text: string): number => [...text].length;
const remake = (id: string): string => `omakase-box close ${id} ends this one, then omakase-box create makes it again`;

function assertTitleFits(id: string, title: string): void {
  const count = characters(title);
  if (count > ISSUE_TITLE_MAX) invalid('title-too-long', `the issue title, with the tool's prefix, is ${count} characters and GitHub takes at most ${ISSUE_TITLE_MAX}; nothing was posted; next: shorten the title — it is fixed at create: ${remake(id)}`);
}

function assertBodyFits(id: string, count: number, task: number): void {
  if (count > ISSUE_BODY_MAX) invalid('issue-too-large', `the issue body would be at least ${count} characters (the task text is ${task}) and GitHub takes at most ${ISSUE_BODY_MAX}; nothing was posted; next: split the task or shorten it — it is fixed at create: ${remake(id)}`);
}

// The listing a stranger reads: the task, what was tried, the branch to work
// from (with the base commit as context), how to answer, the stated reward
// and the licence fact. The code is the repository's real history.
// `reward` is the amount the listing states — the bound amount for a posted
// bounty, the amount in force for a preview — so the words and the format
// block can never disagree.
function bountyContent(record: BountyRecord): NonNullable<BountyRecord['content']> {
  if (record.content !== undefined) return record.content;
  return invalid('record-corrupt', `this draft has no public task text; next: end it with omakase-box close ${record.id} and create a new one`);
}

function listingHistory(record: BountyRecord, repository: string, plan: GitHubPlan, reward: number): { branch: string; title: string; body: string } {
  const content = bountyContent(record);
  const branch = `box-bounty/${record.id}`;
  const issue = renderBountyIssue({
    format: formatFor(record, { repository, branch, commit: plan.head }, reward),
    title: record.title, task: content.task.text,
    board: boardAddress(), licence: plan.licence
  });
  assertTitleFits(record.id, issue.title);
  assertBodyFits(record.id, characters(issue.body), characters(content.task.text.trim()));
  return issue;
}

const issueTitle = (record: BountyRecord): string => bountyIssueTitle(record.id, record.title);

// Before GitHub is asked anything: the title exactly, the body by the text
// the record itself holds. The rendered listing is measured exactly once the
// plan exists (listingHistory).
function assertTextFits(record: BountyRecord): void {
  assertTitleFits(record.id, issueTitle(record));
  const content = bountyContent(record);
  const task = characters(content.task.text.trim());
  assertBodyFits(record.id, task, task);
}

function renderPlanPreview(repository: string, plan: GitHubPlan, left: number, text: { branch: string; title: string; body: string }): string {
  const lines: string[] = [];
  lines.push(`GitHub preview: ${repository}, public. Anyone can read the issue and branch.`);
  lines.push(`Branch: ${text.branch} → ${plan.head}`);
  lines.push(`Base: commit ${plan.base} — the newest commit on the current branch the repository already has`);
  lines.push('What becomes public that was not:');
  if (plan.pushed.length === 0) {
    lines.push('  nothing new is published');
  } else {
    lines.push(`  commits published for the first time (${plan.pushed.length}):`);
    for (const commit of plan.pushed) {
      lines.push(`    ${commit.sha.slice(0, 12)} ${showPath(commit.subject)}`);
      for (const file of plan.publishedFiles.find(entry => entry.commit === commit.sha)?.files ?? []) lines.push(`      ${file.status} ${JSON.stringify(file.path)}`);
    }
  }
  if (left > 0) lines.push(notIncludedLine(left));
  lines.push(`Issue title: ${text.title}`);
  lines.push('Issue body:');
  lines.push(text.body);
  return lines.join('\n');
}

/** The preview and the facts it states (BT61): `previewGitHub` is this one's `preview`. */
export function previewGitHubFacts(root: string, id: string) {
  loadSettings(); // a settings file that cannot be read is refused, never ignored
  const record = loadRecord(root, id);
  // BT60: a preview of a post that would be refused is refused the same way, before GitHub is asked anything.
  if (record.github === undefined) assertMinimumReward(rewardAmountFor(record));
  const repository = publicRepository(root);
  const plan = planGitHub(root, repository, record.id);
  // A preview states the amount a post would bind now; a posted bounty keeps
  // the amount it went out with — read from the posted body, never from the
  // editable `reward` summary.
  const text = listingHistory(record, repository, plan, boundAmount(record) ?? rewardAmountFor(record));
  const left = notIncluded(root, record.content?.task.file);
  return {
    repository,
    preview: renderPlanPreview(repository, plan, left, text),
    base: plan.base,
    head: plan.head,
    tip: plan.head,
    title: text.title,
    body: text.body,
    pushed: plan.pushed,
    notIncluded: left
  };
}

export function previewGitHub(root: string, id: string): string {
  return previewGitHubFacts(root, id).preview;
}

export function postGitHub(root: string, id: string): { record: BountyRecord; destination: string; notIncluded: number } {
  loadSettings(); // as in the preview
  const record = loadRecord(root, id);
  const resumable = record.github !== undefined && record.stage === 'posted';
  if (record.stage !== 'confirmed' && record.stage !== 'drafted' && record.stage !== 'waiting' && !resumable) {
    return invalid('not-postable', `bounty ${id} is ${record.stage} — only a drafted or confirmed bounty can be posted; next: omakase-box status ${id}`);
  }
  // The amount in force at posting is what the record binds and the listing
  // and format block state (BT11a) — checked before any gh probe, so a refused
  // post changes nothing. A started publication keeps the amount it went out with.
  const reward = record.github === undefined ? rewardForPost(record) : null;
  if (reward !== null) assertTextFits(record);
  const repository = publicRepository(root);
  if (record.github !== undefined && record.github.repository !== repository) return invalid('github-repository-changed', 'origin no longer names the repository approved for this bounty; nothing was posted; next: point origin back at the approved repository, or the owner allows the new one with omakase-box allow <owner/name>');
  const account = signedAccount(root);
  if (record.github !== undefined && record.github.account !== account) return invalid('github-account-changed', 'sign in to the account that started this post before retrying; nothing was posted; next: sign in to that account with gh auth login, then run omakase-box post again');
  const left = notIncluded(root, record.content?.task.file);
  if (record.github === undefined) {
    const plan = planGitHub(root, repository, record.id);
    const text = listingHistory(record, repository, plan, reward!.amount);
    const publication: GitHubPublication = {
      repository,
      account,
      kind: 'history',
      branch: `box-bounty/${id}`,
      title: text.title,
      body: text.body,
      commit: plan.head,
      base: plan.base,
      pushed: plan.pushed,
      state: 'preparing',
      issue: null,
      pending: null
    };
    // The re-check and the write that binds the reward stay one step (BT60).
    assertMinimumReward(reward!.amount);
    record.reward = { amount: reward!.amount };
    record.github = publication;
    git(root, ['update-ref', publicationRef(id), publication.commit]);
    appendEvents(root, record);
  }
  const branchTip = remoteBranchSha(root, repository, record.github.branch);
  if (branchTip !== null && branchTip !== record.github.commit) {
    return invalid('github-branch-changed', `${record.github.branch} on the remote is ${branchTip}, not the ${record.github.commit} this tool approved — it was changed outside the tool; nothing was posted; next: ask the owner — the remote branch was changed outside the tool`);
  }
  // A publication frozen by an older version may never have been measured.
  assertTitleFits(id, record.github.title);
  assertBodyFits(id, characters(record.github.body), 0);
  // BT101: the branch push and the issue go out from the record as saved. A refusal or an incomplete send is this
  // command's to name.
  sendIssue(root, id);
  const posted = loadRecord(root, id);
  const publication = posted.github!;
  if (publication.issue === null) return invalid('github-post-incomplete', `post-incomplete: ${publication.state}; issue not recorded; next: retry omakase-box post ${id} or remove it with omakase-box close ${id}`);
  if (posted.stage !== 'posted') transitionTo(root, posted, 'posted', { destination: publication.issue.url });
  else appendEvents(root, posted);
  tellBoard(posted, 'posted');
  return { record: posted, destination: publication.issue.url, notIncluded: left };
}
