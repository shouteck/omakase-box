// A bounty's task, shown the way markdown shows it: paragraphs, lists, code and links. It is built from elements, never
// from raw HTML: nothing is injected, an image stays as its text, and only http and https links become links.
const SAFE_LINK = /^https?:\/\//i;
const ITEM = /^\s*([-*]|\d+\.)\s+/;
const FENCE = /^\s*```/;

function inline(text, key) {
  const nodes = [];
  const pattern = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)/;
  let rest = text;
  let n = 0;
  while (rest.length > 0) {
    const match = pattern.exec(rest);
    if (match === null) { nodes.push(rest); break; }
    if (match.index > 0) nodes.push(rest.slice(0, match.index));
    if (match[1] !== undefined) nodes.push(<code key={`${key}-${n++}`}>{match[1]}</code>);
    else if (SAFE_LINK.test(match[3])) nodes.push(<a key={`${key}-${n++}`} href={match[3]} rel="nofollow noopener">{match[2]}</a>);
    else nodes.push(match[0]);
    rest = rest.slice(match.index + match[0].length);
  }
  return nodes;
}

function blocks(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (FENCE.test(line)) {
      const body = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(<pre key={out.length}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    if (line.trim() === '') { i++; continue; }
    if (ITEM.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && ITEM.test(lines[i])) items.push(lines[i++].replace(ITEM, ''));
      const List = ordered ? 'ol' : 'ul';
      out.push(<List key={out.length}>{items.map((item, n) => <li key={n}>{inline(item, `${out.length}-${n}`)}</li>)}</List>);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() !== '' && !FENCE.test(lines[i]) && !ITEM.test(lines[i])) para.push(lines[i++]);
    out.push(<p key={out.length}>{inline(para.join('\n'), `${out.length}`)}</p>);
  }
  return out;
}

/** The task's own words, as text and elements. */
export default function Markdown({ text }) {
  return <div className="task-body">{blocks(text)}</div>;
}
