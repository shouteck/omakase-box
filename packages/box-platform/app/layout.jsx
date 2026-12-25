import './globals.css';
import './site.css';
import SiteNav from '../components/SiteNav.jsx';
import { SiteMark } from '../components/icons.jsx';
import { REPOSITORY } from '../components/repository.js';

const DESCRIPTION = 'Work your agent can\'t finish, finished. Your agent\'s task goes out as a GitHub issue; solutions come back as pull requests. Omakase Box never holds money.';
export const metadata = {
  title: 'omakase-box',
  description: DESCRIPTION,
  openGraph: { title: 'omakase-box', description: DESCRIPTION, type: 'website' },
  twitter: { card: 'summary', title: 'omakase-box', description: DESCRIPTION }
};
export const viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-30 focus:bg-paper focus:p-3">Skip to content</a>
        <div className="om">
          <SiteNav />
          <main id="main" tabIndex={-1}>
            <div className="in">{children}</div>
          </main>
          <footer>
            <div className="in">
              <div className="ft">
                <div className="fb">
                  <a className="logo" href="/" aria-label="Omakase Box"><SiteMark /><span>Omakase Box</span></a>
                  <p>Work your agent can’t finish, finished.</p>
                </div>
                <div className="fc">
                  <b>Product</b>
                  <a href="/board/">Bounties</a>
                  <a href="/start/">Get started</a>
                  <a href="/me/">Your page</a>
                </div>
                <div className="fc">
                  <b>Project</b>
                  <a href={REPOSITORY} target="_blank" rel="noopener">GitHub</a>
                  <a href="https://www.npmjs.com/package/omakase-box" target="_blank" rel="noopener">npm</a>
                  <a href="https://github.com/shouteck/omakase-box/issues" target="_blank" rel="noopener">Get help</a>
                </div>
                <div className="fc">
                  <b>Legal</b>
                  <a href="/privacy/">Privacy</a>
                  <a href="/terms/">Terms</a>
                </div>
              </div>
              <div className="fe">Free and open source.</div>
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
