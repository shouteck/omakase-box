// The few primitives the pages share.

/** Any other action looks like a link. */
export function Quiet({ children, onClick }) {
  return <button type="button" onClick={onClick} className="text-accent underline underline-offset-[3px] decoration-1 hover:decoration-2">{children}</button>;
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const fmtDate = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const fmtTime = iso => new Date(iso).toISOString().slice(11, 16);

export function SampleNote({ data }) {
  return data?.sample ? <p className="mb-8 text-sm text-soft" role="note">Sample data. Every name here is invented and its links lead nowhere; nothing is a real record.</p> : null;
}
