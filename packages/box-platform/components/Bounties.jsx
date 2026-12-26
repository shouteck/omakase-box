'use client';
// The age words of Your bounties.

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
