// Where the task is in a bounty's issue: the words `post` and `edit` write, and the reading every reader shares.
// Imports nothing: the Worker reads it too.
//
// An issue holds its task above END_MARK, under the picture line and above a "---" line. An issue may also hold it under
// "## What is wanted", with every "<" written as "&lt;". An issue with neither is read as its whole visible text.

/** The one mark, hidden on GitHub: the task is what stands above it. */
export const END_MARK = '<!-- The task ends here. -->';
export const PICTURE_ALT = 'See this bounty on Omakase Box';
const PICTURE_LINE = new RegExp(`^\\[!\\[${PICTURE_ALT}\\]\\([^()\\s]*\\)\\]\\([^()\\s]*\\)[ \\t]*$`);
const DIVIDER = /^---[ \t]*$/;

const WANTED = /## What is wanted\r?\n\r?\n/;
const ANSWER = /\r?\n\r?\n## How to answer/g;

/** A task's words as two posts of it are compared: one kind of line ending, nothing around them. */
export const taskWords = (task: string): string => task.replace(/\r\n/g, '\n').trim();
/** A task cannot hold our marks or a hidden comment: only "<!--" is written otherwise, everything else stays. */
export const writtenTask = (task: string): string => taskWords(task).replaceAll('<!--', '&lt;!--');
const readComment = (text: string): string => text.replaceAll('&lt;!--', '<!--');
/** What two posts of one task share, whether read from the poster's words or from the issue: its fingerprint is the SHA-256
    of this. The website keeps at most 65,536 units of a task, so no more is compared. */
export const taskKeyText = (task: string): string => readComment(taskWords(task)).slice(0, 65536).trim();

/** Where the task stands in a body: `body.slice(from, to)`, and which form it is written in. */
export interface TaskPart {
  readonly form: 'marked' | 'headed';
  readonly from: number;
  readonly to: number;
  /** Marked form: a "---" line stands between the task and the mark. */
  readonly divided: boolean;
}

interface Line { readonly start: number; readonly end: number; readonly text: string }
const linesOf = (text: string): Line[] => [...text.matchAll(/[^\n]*\n|[^\n]+$/g)]
  .map(match => ({ start: match.index, end: match.index + match[0].length, text: match[0].replace(/\r?\n$/, '') }));

function markedPart(body: string): TaskPart | null {
  const mark = body.indexOf(END_MARK);
  if (mark < 0 || body.indexOf(END_MARK, mark + END_MARK.length) >= 0) return null;
  const filled = linesOf(body.slice(0, mark)).filter(line => line.text.trim() !== '');
  const picture = filled[0] !== undefined && PICTURE_LINE.test(filled[0].text) ? filled.shift() : undefined;
  const last = filled.at(-1);
  const divider = last !== undefined && DIVIDER.test(last.text) ? last : undefined;
  return { form: 'marked', from: picture?.end ?? 0, to: divider?.start ?? mark, divided: divider !== undefined };
}

function headedPart(body: string): TaskPart | null {
  const open = WANTED.exec(body);
  const close = [...body.matchAll(ANSWER)].at(-1);
  if (open === null || close === undefined) return null;
  const from = open.index + open[0].length;
  return close.index < from ? null : { form: 'headed', from, to: close.index, divided: false };
}

/** Where `edit` writes, or null when the body has neither form. */
export const taskPart = (body: string): TaskPart | null => markedPart(body) ?? headedPart(body);

/** The task above the mark, as its poster wrote it, or null without the mark. */
export function markedTask(body: string): string | null {
  const part = markedPart(body);
  return part === null ? null : readComment(taskWords(body.slice(part.from, part.to)));
}

/** What GitHub shows of a body: its HTML comments are left out, except those inside a fenced block. */
export function visibleText(body: string): string {
  let fence = '';
  let hidden = false;
  const shown: string[] = [];
  for (const row of body.replace(/\r\n/g, '\n').split('\n')) {
    const marker = hidden ? undefined : /^ {0,3}(`{3,}|~{3,})/.exec(row)?.[1];
    if (fence !== '') {
      shown.push(row);
      if (marker !== undefined && marker.startsWith(fence) && row.trim() === marker) fence = '';
      continue;
    }
    if (marker !== undefined) { fence = marker; shown.push(row); continue; }
    let rest = row;
    let kept = '';
    while (rest !== '') {
      const at = rest.indexOf(hidden ? '-->' : '<!--');
      if (!hidden) kept += at < 0 ? rest : rest.slice(0, at);
      if (at < 0) break;
      rest = rest.slice(at + (hidden ? 3 : 4));
      hidden = !hidden;
    }
    if (!PICTURE_LINE.test(kept)) shown.push(kept);
  }
  return readComment(shown.join('\n').trim());
}

/** Whether the issue body holds this task. */
export function holdsTask(body: string, task: string): boolean {
  const marked = markedTask(body);
  if (marked !== null) return marked === readComment(taskWords(task));
  const headed = headedPart(body);
  if (headed !== null) return body.slice(headed.from, headed.to).replace(/\r\n/g, '\n') === taskWords(task).replaceAll('<', '&lt;');
  return visibleText(body) === readComment(taskWords(task));
}

export const titlePrefix = (id: string): string => `[box bounty ${id}] `;

/** The id an issue's title names, or undefined. */
export const titleId = (title: unknown): string | undefined =>
  typeof title === 'string' ? /^\[box bounty (bt-[a-f\d]{12})\] /.exec(title)?.[1] : undefined;

/** The bounty's title: the issue's without our prefix. Beside a "## What is wanted" task its "<" is written "&lt;". */
export function titleIn(title: string, id: string, body: string): string {
  const own = title.startsWith(titlePrefix(id)) ? title.slice(titlePrefix(id).length) : title;
  return markedPart(body) === null && headedPart(body) !== null ? own.replaceAll('&lt;', '<') : own;
}

/** The body with this task where the old one stood, in the body's own line endings; everything else as it is. */
export function withTask(body: string, part: TaskPart, task: string): string {
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const words = (part.form === 'headed' ? taskWords(task).replaceAll('<', '&lt;') : writtenTask(task)).replaceAll('\n', eol);
  const head = body.slice(0, part.from);
  const tail = body.slice(part.to);
  if (part.form === 'headed') return `${head}${words}${tail}`;
  // Without its "---" line, a task that ends in one needs ours back, or that last line would be read as ours.
  const divider = !part.divided && DIVIDER.test(words.split(eol).at(-1)!) ? `---${eol}` : '';
  return `${head}${part.from > 0 ? eol : ''}${words}${eol}${eol}${divider}${tail}`;
}
