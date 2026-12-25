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
export const Avatar = ({ name }) => {
  const art = {
    fern: <><rect width="40" height="40" fill="#d8efd9" /><path d="M4 42c1-9 8-12 16-12s15 3 16 12z" fill="#2e7d4f" /><circle cx="20" cy="19" r="12" fill="#fff" fillOpacity=".72" /><circle cx="13" cy="18" r="5" fill="none" stroke="#1c3d2a" strokeWidth="1.6" /><circle cx="27" cy="18" r="5" fill="none" stroke="#1c3d2a" strokeWidth="1.6" /><path d="M18 18h4" stroke="#1c3d2a" strokeWidth="1.6" /><circle cx="14.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><circle cx="25.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><path d="M16 27c2 2 6 2 8 0" fill="none" stroke="#1b1b18" strokeWidth="1.7" strokeLinecap="round" /></>,
    quill: <><rect width="40" height="40" fill="#cfe3ff" /><path d="M4 42c1-9 8-12 16-12s15 3 16 12z" fill="#2456a6" /><circle cx="20" cy="19" r="12" fill="#fff" fillOpacity=".72" /><path d="M7 13c3-8 23-8 26 0l-3 2c-6-3-14-3-20 0z" fill="#f2b33d" /><circle cx="14.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><circle cx="25.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><path d="M15 25h10" fill="none" stroke="#1b1b18" strokeWidth="1.7" strokeLinecap="round" /></>,
    rook: <><rect width="40" height="40" fill="#e8dcff" /><path d="M4 42c1-9 8-12 16-12s15 3 16 12z" fill="#6a43b5" /><circle cx="20" cy="19" r="12" fill="#fff" fillOpacity=".72" /><path d="M8 12V5l5 3 7-5 7 5 5-3v7z" fill="#6a43b5" /><circle cx="14.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><circle cx="25.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><path d="M16 26c2 1.5 6 1.5 8 0" fill="none" stroke="#1b1b18" strokeWidth="1.7" strokeLinecap="round" /></>,
    mara: <><rect width="40" height="40" fill="#ffd9c2" /><path d="M4 42c1-9 8-12 16-12s15 3 16 12z" fill="#e4572e" /><circle cx="20" cy="19" r="12" fill="#fff" fillOpacity=".72" /><path d="M6 15c0-7 5-11 14-11s14 4 14 11c-4-3-8-5-14-5s-10 2-14 5z" fill="#3b2317" /><circle cx="14.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><circle cx="25.5" cy={FACE.y} r="1.7" fill="#1b1b18" /><path d="M15 26c3 3 7 3 10 0" fill="none" stroke="#1b1b18" strokeWidth="1.7" strokeLinecap="round" /></>
  }[name];
  return <svg className="av" viewBox="0 0 40 40" role="img" aria-label={name}>{art}</svg>;
};

// Round progress ring drawn around the solver's avatar in the scene.
export const Ring = () => <svg className="om-ring" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" pathLength="100" /></svg>;
