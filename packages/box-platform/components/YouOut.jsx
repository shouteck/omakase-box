import { GitHubMark } from './icons.jsx';

/**
 * The one layout for a page with nothing to show: an icon, a title, one line and one button (design/you-out.html).
 * `children` sit above the button (an alert); `after` sits under it.
 */
export default function YouOut({ icon, title, line, children, action, after }) {
  return (
    <div className="center" style={{ padding: '64px 0' }}>
      <div style={{ display: 'grid', placeItems: 'center' }}>
        <span className="ic">{icon}</span>
      </div>
      <h1 style={{ marginTop: 20 }}>{title}</h1>
      <p className="sub">{line}</p>
      {children}
      <div className="acts" style={{ marginTop: 24 }}>{action}</div>
      {after}
    </div>
  );
}

/** The one sign-in button, the same on Your page and on the sign-in page. */
export function SignInButton() {
  return (
    <a className="btn" data-primary href="/auth/github">
      <GitHubMark size={16} />
      <span>Sign in with GitHub</span>
    </a>
  );
}
