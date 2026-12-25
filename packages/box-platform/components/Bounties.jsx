'use client';
// Shared pieces of the owner and solver lists: the stage glyph (Solutions) and the age words (Your bounties).

/** A circle that fills a quarter per stage and becomes a tick when paid: the order is in the shape, not in colours. */
export function Glyph({ stage }) {
  if (stage === 'paid') return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="var(--color-ink)" /><path d="M5.2 8.3l1.9 1.9 3.7-4" fill="none" stroke="var(--color-paper)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
  if (stage === 'closed') return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="var(--color-soft)" strokeWidth="1.4"><circle cx="8" cy="8" r="6.25" /><path d="M5 11L11 5" /></svg>;
  const colour = stage === 'due' ? 'var(--color-accent)' : 'var(--color-ink)';
  const fill = { waiting: 'M8 8V4.4A3.6 3.6 0 0 1 11.6 8Z', solutions: 'M8 4.4A3.6 3.6 0 0 1 8 11.6Z', due: 'M8 8V4.4A3.6 3.6 0 1 1 4.4 8Z' }[stage];
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6.25" stroke={colour} strokeWidth="1.4" /><path d={fill} fill={colour} /></svg>;
}

const DAY = 86400000;
/** "2 days ago", the way GitHub's lists say it; the exact date is in the title attribute. */
export function ago(iso, now) {
  const days = Math.floor((now - Date.parse(iso)) / DAY);
  if (days < 1) return 'today';
  if (days < 14) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}
