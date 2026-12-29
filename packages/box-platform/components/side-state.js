// The side card's states as plain data: which state this visitor is in, and the words for it. No drawing here, so the
// tests can read every row without a page.

export const RAIL = { stripe: 'Stripe', paypal: 'PayPal' };
export const ENDED = { disputed: 'Disputed' };
const dayMonth = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const join = names => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Which of the design's side states this visitor is in, with the words for each. It only reads the answer. */
export function sideState(view, b, amount, state) {
  if (amount === 0) return { kind: 'none' };
  const p = view?.payment ?? null;
  if (view === null || p === null) return { kind: 'open', label: 'Reward', sub: 'For the solution that is accepted.' };
  // In dispute: the same words for everyone, with the time and provider of the payment's row.
  if (ENDED[p.state] !== undefined) return { kind: p.state, label: ENDED[p.state], ...(p.charge ? { sub: `${dayMonth(p.charge.at)}, through ${RAIL[p.charge.provider === 'paypal' ? 'paypal' : 'stripe']}.` } : {}) };
  const accepted = b.accepted?.pull_request ?? ((b.solutions.find(s => (s.state === 'merged' || s.state === 'pushed-by-hand') && s.author === p.owed?.to) ?? b.solutions.find(s => s.state === 'merged'))?.number ?? null);
  const sentence = `${accepted === null ? 'The solution was accepted.' : `Solution #${accepted} was accepted.`}${p.refunded ? ' The earlier payment was refunded.' : ''}`;
  // Pushed by hand, and nobody has accepted it: only the poster and that solver are told why nothing is owed yet.
  if (p.by_hand !== undefined && (view.role === 'owner' || view.viewer?.toLowerCase() === p.by_hand.author.toLowerCase())) return { kind: state === 'closed-none' ? 'closed' : 'open', label: 'Reward', sub: p.note };
  if (p.owed === null) {
    if (state === 'closed-none') return { kind: 'closed', label: 'Reward', sub: 'Closed. Nothing is owed.' };
    return { kind: 'open', label: 'Reward', sub: 'For the solution that is accepted.' };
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
  if (payee) return { kind: 'marked-solver', label: 'Paid by hand', sub: `Did $${amount} arrive?` };
  if (owner) return { kind: 'marked-owner', label: 'Paid by hand', sub: `Waiting for ${to} to confirm it arrived.` };
  return { kind: 'marked', label: 'Paid by hand', sub: `${to} hasn't confirmed it yet.` };
}

export const MARKED = ['marked', 'marked-owner', 'marked-solver'];
export const DUE = ['owe', 'owe-several', 'owed', 'owed-several', 'owed-unpayable'];

/**
 * The chip's words and colour for a side state, the one place they are written: the bounty page's chip and the board's completed
 * cards both read it. Null where a state has no chip (no reward; an open bounty on the board).
 */
export function chipFor(kind) {
  if (kind === 'closed') return { text: 'Closed', tone: '' };
  if (ENDED[kind] !== undefined) return { text: ENDED[kind], tone: '' };
  if (kind === 'paid' || kind === 'confirmed') return { text: 'Paid', tone: 'green' };
  if (MARKED.includes(kind)) return { text: 'Paid by hand', tone: 'blue' };
  if (DUE.includes(kind)) return { text: 'Payment due', tone: 'blue' };
  if (kind === 'open') return { text: 'Open', tone: 'green' };
  return null;
}
