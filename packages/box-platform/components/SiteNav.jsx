'use client';
import { usePathname } from 'next/navigation';
import { timedFetch } from './timedFetch.js';
import { useEffect, useState } from 'react';
import { SiteMark } from './icons.jsx';

// The top bar (design: frame.html). Three links, and a dot after "Your page" when something is due.
const LINKS = [['/board/', 'Bounties'], ['/start/', 'Get started'], ['/me/', 'Your page']];

export default function SiteNav() {
  const path = usePathname() || '';
  const [due, setDue] = useState(0);
  // A fact for whoever is signed in and owes something. It waits here; nobody is sent anything.
  useEffect(() => {
    timedFetch('/api/me/due').then(async response => {
      if (response.ok) setDue((await response.json()).due);
    }).catch(() => undefined);
  }, []);
  return (
    <nav aria-label="Site">
      <div className="in">
        <a className="logo" href="/" aria-label="Omakase Box"><SiteMark /><span>Omakase Box</span></a>
        {LINKS.map(([href, label]) => {
          const here = path === href || path === href.slice(0, -1) || (href === '/board/' && path.startsWith('/b/'));
          return (
            <a key={href} className={`l${here ? ' on' : ''}`} href={href} {...(here ? { 'aria-current': 'page' } : {})}>
              {label}
              {href === '/me/' && due > 0 ? (
                <>
                  <span className="due" aria-hidden="true" />
                  <span className="sr-only">{due === 1 ? '1 payment due' : `${due} payments due`}</span>
                </>
              ) : null}
            </a>
          );
        })}
      </div>
    </nav>
  );
}
