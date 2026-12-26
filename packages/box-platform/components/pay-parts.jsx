'use client';
// The parts the two payment cards share: Your page's (PayCard) and the bounty page's window (PayWindow). The ways as
// tabs, an address as a second line, the small card tile and the action of a way paid by hand. Their look is .om .pc.
import { useRef } from 'react';
import { PayPalMark, SponsorMark, StripeMark, WalletIcon, WiseMark } from './icons.jsx';

const OtherIcon = () => (
  <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="6" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="18" cy="12" r="1.6" /></svg>
);

export const TABS = [
  { key: 'stripe', name: 'Stripe', ways: ['stripe'], Mark: StripeMark, tile: 'st' },
  { key: 'paypal', name: 'PayPal', ways: ['paypal'], Mark: PayPalMark, tile: 'pp' },
  { key: 'wise', name: 'Wise', ways: ['wise-email'], Mark: WiseMark, tile: 'wise' },
  { key: 'github-sponsors', name: 'GitHub Sponsors', ways: ['github-sponsors'], Mark: SponsorMark, tile: 'spon' },
  { key: 'wallet', name: 'Wallet', ways: ['wallet'], Mark: WalletIcon, tile: 'eth' },
  { key: 'other', name: 'Other', ways: [], Mark: OtherIcon, tile: 'other' },
];

/** The address a by-hand way is paid to, as the second line: no protocol, a wallet shortened. */
export function addressOf(method) {
  if (!method || typeof method.value !== 'string' || method.value === '') return null;
  if (method.kind === 'wallet') {
    const short = method.value.length > 10 ? `${method.value.slice(0, 6)}…${method.value.slice(-4)}` : method.value;
    return method.chain ? `${method.chain} · ${short}` : short;
  }
  return method.value.replace(/^https?:\/\//, '');
}

/** The tabs: one per way, the arrow keys move between them. `count`, when given, is the number beside each name. */
export function PayTabs({ tabs, current, onPick, panel, count, disabled }) {
  const buttons = useRef({});
  const onKey = (event, index) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = tabs[(index + step + tabs.length) % tabs.length];
    onPick(next.key);
    buttons.current[next.key]?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label="Ways to pay">
      {tabs.map((t, index) => {
        const Mark = t.Mark;
        return (
          <button key={t.key} type="button" role="tab" id={`${panel}-${t.key}`} aria-selected={t.key === current} aria-controls={panel} tabIndex={t.key === current ? 0 : -1}
            className={`tab${t.key === current ? ' on' : ''}`} ref={el => { buttons.current[t.key] = el; }} disabled={disabled}
            onClick={() => onPick(t.key)} onKeyDown={event => onKey(event, index)} aria-label={t.name}>
            <span className={`k ${t.tile}`}><Mark size={15} /></span>
            <span className="nm">{t.name}</span>{count ? <span className="c">{count(t.key)}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** The small card tile at the foot of the Stripe tab: add the card, or replace the one saved. */
export function CardTile({ saved, addable = true, declined, last4, onCard, disabled }) {
  if (!saved && !addable) return null;
  const off = disabled || !onCard;
  if (!saved) {
    return <button type="button" className="mc add" onClick={onCard} disabled={off}><span className="mk"><StripeMark size={18} /></span><span className="bot">Add card</span></button>;
  }
  return (
    <button type="button" className={`mc${declined ? ' bad' : ''}`} onClick={onCard} disabled={off}>
      <span className="mk"><StripeMark size={18} /></span>
      <span className="bot">{declined ? 'Declined' : last4 ? `•••• ${last4}` : 'Card saved'}<span className="x">Replace</span></span>
    </button>
  );
}

const COPY = { 'wise-email': 'Copy email', wallet: 'Copy address', command: 'Copy command' };

/** The one action of a way paid by hand: copy the address (or the command), or open the solver's own page. */
export function ByHandAction({ kind, value, done, onCopy, who, disabled }) {
  const label = COPY[kind];
  if (label === undefined) {
    return value && !disabled
      ? <a className="cp" href={value} target="_blank" rel="nofollow noopener noreferrer">Open ↗</a>
      : <button type="button" className="cp" disabled>Open ↗</button>;
  }
  return (
    <button type="button" className={`cp${done ? ' done' : ''}`} disabled={!value || disabled} onClick={() => onCopy(value)} aria-label={`${label} for ${who}`}>
      {done ? 'Copied' : kind === 'command' ? label : <><span className="wide">{label}</span><span className="narrow">Copy</span></>}
    </button>
  );
}
