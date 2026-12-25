// Every icon the top bar, the footer and the home page use, copied from the approved design (frame.html, home.html).
// Sources: the line icons are from Lucide (ISC licence: https://lucide.dev); the brand marks for Claude Code,
// Cursor and Gemini CLI are from Simple Icons (CC0: https://simpleicons.org). The Omakase Box mark, the project
// mark, the box mark and the four avatars are this project's own drawings.

const Line = ({ size, children }) => (
  <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);

// Lucide: bot
export const BotIcon = ({ size = 30 }) => (
  <Line size={size}><path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M15 13v2" /><path d="M9 13v2" /></Line>
);
// Lucide: git-pull-request
export const PullRequestIcon = ({ size = 14 }) => (
  <Line size={size}><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><line x1="6" x2="6" y1="9" y2="21" /></Line>
);
// Lucide: check
export const CheckIcon = ({ size = 16 }) => (
  <Line size={size}><path d="M20 6 9 17l-5-5" /></Line>
);
// Lucide: code-xml
export const CodeIcon = ({ size = 16 }) => (
  <Line size={size}><path d="m16 18 6-6-6-6" /><path d="m8 6-6 6 6 6" /></Line>
);
// Lucide: message-square
export const MessageIcon = ({ size = 16 }) => (
  <Line size={size}><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" /></Line>
);
// Lucide: key-round
export const KeyIcon = ({ size = 16 }) => (
  <Line size={size}><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /><circle cx="16.5" cy="7.5" r=".5" fill="currentColor" /></Line>
);
// Lucide: lock
export const LockIcon = ({ size = 14 }) => (
  <Line size={size}><rect width="18" height="11" x="3" y="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></Line>
);
// Lucide: shield-check
export const ShieldIcon = ({ size = 44 }) => (
  <Line size={size}><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /><path d="m9 12 2 2 4-4" /></Line>
);
// Lucide: zap
export const ZapIcon = ({ size = 18 }) => (
  <Line size={size}><path d="M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z" /></Line>
);
// Lucide: mouse-pointer-click
export const ClickIcon = ({ size = 18 }) => (
  <Line size={size}><path d="M14 4.1 12 6" /><path d="m5.1 8-2.9-.8" /><path d="m6 12-1.9 2" /><path d="M7.2 2.2 8 5.1" /><path d="M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z" /></Line>
);
// Lucide: hand-coins
export const HandIcon = ({ size = 18 }) => (
  <Line size={size}><path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17" /><path d="m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9" /><path d="m2 16 6 6" /><circle cx="16" cy="9" r="2.9" /><circle cx="6" cy="5" r="3" /></Line>
);
// Lucide: arrow-right
export const ArrowIcon = ({ size = 16 }) => (
  <Line size={size}><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></Line>
);
// Lucide: copy
export const CopyIcon = ({ size = 16 }) => (
  <Line size={size}><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></Line>
);
// Lucide: terminal (the Codex mark on the home page)
export const TerminalIcon = ({ size = 30 }) => (
  <Line size={size}><path d="M12 19h8" /><path d="m4 17 6-6-6-6" /></Line>
);

// Simple Icons (CC0): the Claude mark
export const ClaudeMark = ({ size = 30 }) => (
  <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" /></svg>
);
// Simple Icons (CC0): the Cursor mark
export const CursorMark = ({ size = 30 }) => (
  <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23" /></svg>
);
// Simple Icons (CC0): the Gemini mark
export const GeminiMark = ({ size = 30 }) => (
  <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81" /></svg>
);

// This project's own marks.
export const SiteMark = ({ size = 20 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true"><path d="M4.5 10v9.5h15V10" stroke="currentColor" strokeWidth="2" strokeLinecap="square" /><rect x="9" y="3.5" width="6" height="6" fill="currentColor" /></svg>
);
export const BoxMark = () => (
  <svg className="dropbox" viewBox="0 0 120 120" fill="none" aria-hidden="true"><path className="tray" d="M22 52v48h76V52" stroke="currentColor" strokeWidth="10" /><rect className="cube" x="44" y="20" width="32" height="32" fill="currentColor" /></svg>
);

// The four people in the scene and the bento. Drawn by this project.
const FACE = { y: 18.5 };
const FACES = ['fern', 'quill', 'rook', 'mara'];
// A login always gets the same drawn face: the scene's four names keep theirs, and any other login is one of them by the sum of its character codes.
export const Avatar = ({ name, className = 'av' }) => {
  const short = name.replace(/^example-/, '');
  const drawn = FACES.includes(short) ? short : FACES[[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % FACES.length];
  const art = {
    fern: <><rect width="40" height="40" fill="#d8efd9" /><path d="M4 42c1-9 8-12 16-12s15 3 16 12z" fill="#2e7d4f" /><circle cx="20" cy="19" r="12" fill="#fff" fillOpacity=".72" /><circle cx="13" cy="18" r="5" fill="none" stroke="#1c3d2a" strokeWidth="1.6" /><circle cx="27" cy="18" r="5" fill="none" stroke="#1c3d2a" strokeWidth="1.6" /><path d="M18 18h4" stroke="#1c3d2a" strokeWidth="1.6" /><circle cx="14.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><circle cx="25.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><path d="M16 27c2 2 6 2 8 0" fill="none" stroke="#1b1b18" strokeWidth="1.7" strokeLinecap="round" /></>,
    quill: <><rect width="40" height="40" fill="#cfe3ff" /><path d="M4 42c1-9 8-12 16-12s15 3 16 12z" fill="#2456a6" /><circle cx="20" cy="19" r="12" fill="#fff" fillOpacity=".72" /><path d="M7 13c3-8 23-8 26 0l-3 2c-6-3-14-3-20 0z" fill="#f2b33d" /><circle cx="14.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><circle cx="25.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><path d="M15 25h10" fill="none" stroke="#1b1b18" strokeWidth="1.7" strokeLinecap="round" /></>,
    rook: <><rect width="40" height="40" fill="#e8dcff" /><path d="M4 42c1-9 8-12 16-12s15 3 16 12z" fill="#6a43b5" /><circle cx="20" cy="19" r="12" fill="#fff" fillOpacity=".72" /><path d="M8 12V5l5 3 7-5 7 5 5-3v7z" fill="#6a43b5" /><circle cx="14.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><circle cx="25.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><path d="M16 26c2 1.5 6 1.5 8 0" fill="none" stroke="#1b1b18" strokeWidth="1.7" strokeLinecap="round" /></>,
    mara: <><rect width="40" height="40" fill="#ffd9c2" /><path d="M4 42c1-9 8-12 16-12s15 3 16 12z" fill="#e4572e" /><circle cx="20" cy="19" r="12" fill="#fff" fillOpacity=".72" /><path d="M6 15c0-7 5-11 14-11s14 4 14 11c-4-3-8-5-14-5s-10 2-14 5z" fill="#3b2317" /><circle cx="14.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><circle cx="25.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><path d="M15 26c3 3 7 3 10 0" fill="none" stroke="#1b1b18" strokeWidth="1.7" strokeLinecap="round" /></>
  }[drawn];
  return <svg className={className} viewBox="0 0 40 40" role="img" aria-label={name}>{art}</svg>;
};

// Round progress ring drawn around the solver's avatar in the scene.
export const Ring = () => <svg className="om-ring" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" pathLength="100" /></svg>;

// Brand marks, copied from the approved design: the Node, Git, GitHub, Stripe, PayPal, Wise, GitHub Sponsors and Ethereum logos on the start page.
const FillIcon = ({ size, children }) => (
  <svg className="i" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor">{children}</svg>
);
export const NodeMark = ({ size = 16 }) => (
  <FillIcon size={size}><path d="M11.998,24c-0.321,0-0.641-0.084-0.922-0.247l-2.936-1.737c-0.438-0.245-0.224-0.332-0.08-0.383 c0.585-0.203,0.703-0.25,1.328-0.604c0.065-0.037,0.151-0.023,0.218,0.017l2.256,1.339c0.082,0.045,0.197,0.045,0.272,0l8.795-5.076 c0.082-0.047,0.134-0.141,0.134-0.238V6.921c0-0.099-0.053-0.192-0.137-0.242l-8.791-5.072c-0.081-0.047-0.189-0.047-0.271,0 L3.075,6.68C2.99,6.729,2.936,6.825,2.936,6.921v10.15c0,0.097,0.054,0.189,0.139,0.235l2.409,1.392 c1.307,0.654,2.108-0.116,2.108-0.89V7.787c0-0.142,0.114-0.253,0.256-0.253h1.115c0.139,0,0.255,0.112,0.255,0.253v10.021 c0,1.745-0.95,2.745-2.604,2.745c-0.508,0-0.909,0-2.026-0.551L2.28,18.675c-0.57-0.329-0.922-0.945-0.922-1.604V6.921 c0-0.659,0.353-1.275,0.922-1.603l8.795-5.082c0.557-0.315,1.296-0.315,1.848,0l8.794,5.082c0.57,0.329,0.924,0.944,0.924,1.603 v10.15c0,0.659-0.354,1.273-0.924,1.604l-8.794,5.078C12.643,23.916,12.324,24,11.998,24z M19.099,13.993 c0-1.9-1.284-2.406-3.987-2.763c-2.731-0.361-3.009-0.548-3.009-1.187c0-0.528,0.235-1.233,2.258-1.233 c1.807,0,2.473,0.389,2.747,1.607c0.024,0.115,0.129,0.199,0.247,0.199h1.141c0.071,0,0.138-0.031,0.186-0.081 c0.048-0.054,0.074-0.123,0.067-0.196c-0.177-2.098-1.571-3.076-4.388-3.076c-2.508,0-4.004,1.058-4.004,2.833 c0,1.925,1.488,2.457,3.895,2.695c2.88,0.282,3.103,0.703,3.103,1.269c0,0.983-0.789,1.402-2.642,1.402 c-2.327,0-2.839-0.584-3.011-1.742c-0.02-0.124-0.126-0.215-0.253-0.215h-1.137c-0.141,0-0.254,0.112-0.254,0.253 c0,1.482,0.806,3.248,4.655,3.248C17.501,17.007,19.099,15.91,19.099,13.993z"/></FillIcon>
);
export const GitMark = ({ size = 16 }) => (
  <FillIcon size={size}><path d="M13.09 23.549a1.54 1.54 0 0 1-2.18 0L.451 13.089a1.54 1.54 0 0 1 0-2.179l7.191-7.19 2.733 2.733a1.85 1.85 0 0 0 .964 2.326v6.66a1.849 1.849 0 1 0 1.54 0V8.957l2.508 2.508a1.85 1.85 0 1 0 1.09-1.09l-2.634-2.634a1.85 1.85 0 0 0-2.378-2.377L8.73 2.63 10.91.451a1.54 1.54 0 0 1 2.179 0l10.459 10.46a1.54 1.54 0 0 1 0 2.179z"/></FillIcon>
);
export const GitHubMark = ({ size = 16 }) => (
  <FillIcon size={size}><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></FillIcon>
);
export const StripeMark = ({ size = 16 }) => (
  <FillIcon size={size}><path d="M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z"/></FillIcon>
);
export const PayPalMark = ({ size = 16 }) => (
  <FillIcon size={size}><path d="M15.607 4.653H8.941L6.645 19.251H1.82L4.862 0h7.995c3.754 0 6.375 2.294 6.473 5.513-.648-.478-2.105-.86-3.722-.86m6.57 5.546c0 3.41-3.01 6.853-6.958 6.853h-2.493L11.595 24H6.74l1.845-11.538h3.592c4.208 0 7.346-3.634 7.153-6.949a5.24 5.24 0 0 1 2.848 4.686M9.653 5.546h6.408c.907 0 1.942.222 2.363.541-.195 2.741-2.655 5.483-6.441 5.483H8.714Z"/></FillIcon>
);
export const WiseMark = ({ size = 16 }) => (
  <FillIcon size={size}><path d="M6.488 7.469 0 15.05h11.585l1.301-3.576H7.922l3.033-3.507.01-.092L8.993 4.48h8.873l-6.878 18.925h4.706L24 .595H2.543l3.945 6.874Z"/></FillIcon>
);
export const SponsorMark = ({ size = 16 }) => (
  <FillIcon size={size}><path d="M17.625 1.499c-2.32 0-4.354 1.203-5.625 3.03-1.271-1.827-3.305-3.03-5.625-3.03C3.129 1.499 0 4.253 0 8.249c0 4.275 3.068 7.847 5.828 10.227a33.14 33.14 0 0 0 5.616 3.876l.028.017.008.003-.001.003c.163.085.342.126.521.125.179.001.358-.041.521-.125l-.001-.003.008-.003.028-.017a33.14 33.14 0 0 0 5.616-3.876C20.932 16.096 24 12.524 24 8.249c0-3.996-3.129-6.75-6.375-6.75zm-.919 15.275a30.766 30.766 0 0 1-4.703 3.316l-.004-.002-.004.002a30.955 30.955 0 0 1-4.703-3.316c-2.677-2.307-5.047-5.298-5.047-8.523 0-2.754 2.121-4.5 4.125-4.5 2.06 0 3.914 1.479 4.544 3.684.143.495.596.797 1.086.796.49.001.943-.302 1.085-.796.63-2.205 2.484-3.684 4.544-3.684 2.004 0 4.125 1.746 4.125 4.5 0 3.225-2.37 6.216-5.048 8.523z"/></FillIcon>
);
export const EthMark = ({ size = 16 }) => (
  <FillIcon size={size}><path d="M11.944 17.97L4.58 13.62 11.943 24l7.37-10.38-7.372 4.35h.003zM12.056 0L4.69 12.223l7.365 4.354 7.365-4.35L12.056 0z"/></FillIcon>
);
// The neutral wallet of the drawing: where a wallet is named, this is the mark (not the Ethereum one).
export const WalletIcon = ({ size = 16 }) => (
  <Line size={size}><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" /><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" /></Line>
);
// Lucide: plus
export const PlusIcon = ({ size = 18 }) => (
  <Line size={size}><path d="M5 12h14" /> <path d="M12 5v14" /></Line>
);
// Lucide: send
export const SendIcon = ({ size = 16 }) => (
  <Line size={size}><path d="M10.03 15.76a3 3 0 0 0-1.8-1.8l-5.71-2.08a1 1 0 0 1 .1-1.8l17-7a1 1 0 0 1 1.3 1.3l-7 17a1 1 0 0 1-1.86-.04z" /> <path d="M20.7 3.3 9.34 14.66" /></Line>
);
// Lucide: arrow-up-right
export const ExternalIcon = ({ size = 16 }) => (
  <Line size={size}><path d="M7 7h10v10" /> <path d="M7 17 17 7" /></Line>
);
// Lucide: circle-dollar-sign
export const DollarIcon = ({ size = 22 }) => (
  <Line size={size}><circle cx="12" cy="12" r="10" /> <path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" /> <path d="M12 18V6" /></Line>
);
// Lucide: circle-check
export const CircleCheckIcon = ({ size = 22 }) => (
  <Line size={size}><circle cx="12" cy="12" r="10" /> <path d="m16 9-5.5 5.5L8 12" /></Line>
);
// Lucide: circle-dot
export const CircleDotIcon = ({ size = 16 }) => (
  <Line size={size}><circle cx="12" cy="12" r="1" /> <circle cx="12" cy="12" r="10" /></Line>
);
// Lucide: search
export const SearchIcon = ({ size = 18 }) => (
  <Line size={size}><path d="m21 21-4.34-4.34" /> <circle cx="11" cy="11" r="8" /></Line>
);

// The design's icons for the board's pills and its empty state.
export const NoSolutionsIcon = () => (
  <svg className="i" aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><line x1="6" x2="6" y1="9" y2="21" />
  </svg>
);
export const AutoPayIcon = () => (
  <svg className="i" aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z" />
  </svg>
);
export const ClockIcon = () => (
  <svg className="i" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" />
  </svg>
);
export const EmptyIcon = () => (
  <svg className="i" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11" />
  </svg>
);

// The design's person icon for the bounty page's facts (Posted by).
export const PersonIcon = () => (
  <svg className="i" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" />
  </svg>
);
