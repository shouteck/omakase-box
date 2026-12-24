// A string a pattern matches, built at run time (BT78): the tests need a sample for every scan rule, and no committed file
// may hold one. It reads the JavaScript syntax the converter writes: classes, groups, alternation, bounded and open repeats.
// Anchors and boundaries add nothing; the caller checks that the pattern accepts the sample.
export type Random = () => number;
export const seeded = (seed: number): Random => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const PRINTABLE = Array.from({ length: 94 }, (_, at) => String.fromCharCode(33 + at));
export function sampleOf(pattern: string, flags: string, random: Random): string {
  let at = 0;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const atom = (): (() => string) => {
    const rest = pattern.slice(at);
    if (rest.startsWith('(')) {
      at += /^\((?:\?:)?/.exec(rest)![0].length;
      const inner = choice();
      at += 1;
      return inner;
    }
    const one = /^(?:\[(?:\\.|[^\]\\])*\]|\\x[0-9a-f]{2}|\\.|.)/i.exec(rest)![0];
    at += one.length;
    if (one === '^' || one === '$' || /^\\[bB]$/.test(one)) return () => '';
    if (one.length === 1 && !(one === '.' && /[{*+]/.test(pattern[at] ?? ''))) return () => one; // a lone `.` stands for itself, as in an address
    const accepts = new RegExp(`^${one}$`, flags);
    const letters = PRINTABLE.filter(char => accepts.test(char) && (!/^(?:\\S|\.|\[\^)/.test(one) || /[A-Za-z0-9]/.test(char)));
    return () => letters.length > 0 ? pick(letters) : ' ';
  };
  const sequence = (): (() => string) => {
    const parts: (() => string)[] = [];
    while (at < pattern.length && pattern[at] !== ')' && pattern[at] !== '|') {
      const part = atom();
      const repeat = /^(?:\{(\d+)(,?)(\d*)\}|[*+?])\??/.exec(pattern.slice(at));
      if (repeat === null) { parts.push(part); continue; }
      at += repeat[0].length;
      const least = repeat[1] !== undefined ? Number(repeat[1]) : repeat[0].startsWith('+') ? 1 : 0;
      parts.push(() => Array.from({ length: least }, part).join(''));
    }
    return () => parts.map(part => part()).join('');
  };
  const choice = (): (() => string) => {
    const options = [sequence()];
    while (pattern[at] === '|') { at += 1; options.push(sequence()); }
    return () => pick(options)();
  };
  return choice()();
}
