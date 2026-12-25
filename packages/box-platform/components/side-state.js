// The side card's states as plain data: which state this visitor is in, and the words for it. No drawing here, so the
// tests can read every row without a page.

export const RAIL = { stripe: 'Stripe', paypal: 'PayPal' };
const dayMonth = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const join = names => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Which of the design's side states this visitor is in, with the words for each. It only reads the answer. */
export function sideState(view, b, amount, state) {
  if (b.approval?.state === 'pending') return { kind: 'pending', label: 'Reward', sub: `Not promised until ${b.poster} approves it.` };
  if (amount === 0) return { kind: 'none' };
  const p = view?.payment ?? null;
  if (view === null || p === null) return { kind: 'open', label: 'Reward', sub: 'Paid when a solution is accepted.' };
  const accepted = b.accepted?.pull_request ?? (b.solutions.find(s => s.state === 'merged')?.number ?? null);
  const sentence = accepted === null ? 'The solution was accepted.' : `Solution #${accepted} was accepted.`;
  if (p.owed === null) {
    if (state === 'closed-none') return { kind: 'closed', label: 'Reward', sub: 'Closed. Nothing is owed.' };
    if (p.state === 'owner-chooses') return view.role === 'owner'
      ? { kind: 'chooses', label: 'You choose whom to pay', sub: `${view.payees.length} ${view.payees.length === 1 ? 'solution' : 'solutions'} linked to the issue.` }
      : { kind: 'open', label: 'The owner chooses whom to pay', sub: 'From every pull request linked to the issue.' };
    return { kind: 'open', label: 'Reward', sub: 'Paid when a solution is accepted.' };
  }
  const { owed, recorded_paid: recorded, solver_says: says } = p;
  const to = owed.to ?? 'one solver';
  const several = p.state === 'owner-decides';
  const owner = view.role === 'owner';
  const payee = view.role === 'payee';
  const merged = (view.payees ?? []).filter(one => one.state === 'merged').map(one => `#${one.number}`);
  if (recorded === null) {
    if (owner) return several
      ? { kind: 'owe-several', label: 'You owe one solver', sub: `${join(merged)} ${merged.length === 1 ? 'was' : 'were'} merged. Choose one.` }
      : { kind: 'owe', label: `You owe ${to}`, sub: sentence };
    if (payee) {
      const me = (view.payees ?? []).find(one => one.login === view.viewer);
      const canReceive = view.payee_ready === true || (me?.methods.length ?? 0) > 0;
      return canReceive ? { kind: 'owed', label: "You're owed", sub: sentence } : { kind: 'owed-unpayable', label: "You're owed", sub: 'Add a way to get paid.' };
    }
    return several
      ? { kind: 'owed-several', label: 'Owed to one solver', sub: `${b.poster} chooses between ${join(merged)}.` }
      : { kind: 'owed', label: `Owed to ${to}`, sub: sentence };
  }
  if (recorded.source === 'stripe' || recorded.source === 'paypal') {
    return { kind: 'paid', label: payee ? 'Paid to you' : `Paid to ${to}`, sub: `${dayMonth(recorded.at)}, through ${RAIL[recorded.source]}.` };
  }
  if (says?.word === 'received') return { kind: 'confirmed', label: payee ? 'Paid to you' : `Paid to ${to}`, sub: payee ? 'You confirmed it arrived.' : `${says.by} confirmed it arrived.` };
  if (says?.word === 'not-received') {
    if (payee) return { kind: 'not-arrived-solver', label: 'Marked as paid', sub: "You said it hasn't arrived." };
    return { kind: 'not-arrived', label: 'Marked as paid', sub: `${to} says it hasn't arrived.` };
  }
  if (payee) return { kind: 'marked-solver', label: 'Marked as paid', sub: 'Did it arrive?' };
  if (owner) return { kind: 'marked-owner', label: 'Marked as paid', sub: `Waiting for ${to} to confirm it arrived.` };
  return { kind: 'marked', label: 'Marked as paid', sub: `${to} hasn't confirmed it yet.` };
}

export const MARKED = ['marked', 'marked-owner', 'marked-solver', 'not-arrived', 'not-arrived-solver'];
export const DUE = ['owe', 'owe-several', 'owed', 'owed-several', 'owed-unpayable'];
