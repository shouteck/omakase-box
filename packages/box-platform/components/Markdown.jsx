// A bounty's task, shown the way GitHub shows markdown: paragraphs, headings (as bold text of normal size), lists, task
// marks, code, bold and links. It is built from elements, never from raw HTML: nothing is injected, an image stays as its
// text, and only http and https addresses become links.
const SAFE_LINK = /^https?:\/\//i;
const ITEM = /^\s*([-*]|\d+\.)\s+/;
const FENCE = /^\s*```/;
const HEADING = /^\s*#{1,6}\s+(.+?)\s*#*\s*$/;
const TASK = /^(\[([ xX])\])\s+/;
const TRAILING = /[.,;:!?'"]+$/;

// One pattern for every inline form; the earliest match in the text wins, so a code span hides what is inside it.
const INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s<>[\]()]+)/;

function inline(text, key) {
  const nodes = [];
  let rest = text;
  let n = 0;
  while (rest.length > 0) {
    const match = INLINE.exec(rest);
    if (match === null) { nodes.push(rest); break; }
    if (match.index > 0) nodes.push(rest.slice(0, match.index));
    let used = match[0].length;
    if (match[1] !== undefined) nodes.push(<code key={`${key}-${n++}`}>{match[1]}</code>);
    else if (match[2] !== undefined) {
      if (SAFE_LINK.test(match[3])) nodes.push(<a key={`${key}-${n++}`} href={match[3]} rel="nofollow noopener">{match[2]}</a>);
      else nodes.push(match[0]);
    } else if (match[4] !== undefined) nodes.push(<strong key={`${key}-${n++}`}>{match[4]}</strong>);
    else {
      // A bare address ends before a trailing full stop, comma or similar: that punctuation stays text.
      const url = match[5].replace(TRAILING, '');
      used = match.index + url.length;
      nodes.push(<a key={`${key}-${n++}`} href={url} rel="nofollow noopener">{url}</a>);
      rest = rest.slice(used);
      continue;
    }
    rest = rest.slice(match.index + used);
  }
  return nodes;
}

// Lines of one paragraph keep their breaks.
function lines(text, key) {
  return text.split('\n').flatMap((line, i) => (i === 0 ? [] : [<br key={`${key}-br-${i}`} />]).concat(inline(line, `${key}-${i}`)));
}

function item(text, key) {
  const task = TASK.exec(text);
  if (task === null) return inline(text, key);
  return [task[2] === ' ' ? '☐ ' : '☑ ', ...inline(text.slice(task[0].length), key)];
}

function blocks(text) {
  const all = text.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < all.length) {
    const line = all[i];
    if (FENCE.test(line)) {
      const body = [];
      i++;
      while (i < all.length && !FENCE.test(all[i])) body.push(all[i++]);
      i++;
      out.push(<pre key={out.length}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    if (line.trim() === '') { i++; continue; }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      out.push(<p key={out.length}><strong>{inline(heading[1], `${out.length}`)}</strong></p>);
      i++;
      continue;
    }
    if (ITEM.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < all.length && ITEM.test(all[i])) items.push(all[i++].replace(ITEM, ''));
      const List = ordered ? 'ol' : 'ul';
      out.push(<List key={out.length}>{items.map((text, n) => <li key={n}>{item(text, `${out.length}-${n}`)}</li>)}</List>);
      continue;
    }
    const para = [];
    while (i < all.length && all[i].trim() !== '' && !FENCE.test(all[i]) && !ITEM.test(all[i]) && !HEADING.test(all[i])) para.push(all[i++]);
    out.push(<p key={out.length}>{lines(para.join('\n'), `${out.length}`)}</p>);
  }
  return out;
}

/** The task's own words, as text and elements. */
export default function Markdown({ text }) {
  return <div className="task-body">{blocks(text)}</div>;
}
