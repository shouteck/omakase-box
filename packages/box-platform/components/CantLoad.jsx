'use client';
// A page or list that could not be read: one line and one button. While it tries again, "Loading…" takes the place of the
// title and the button, in the same height, so nothing jumps.
export default function CantLoad({ title, onRetry, trying = false }) {
  return (
    <div className="box empty" data-cant-load>
      <div style={{ minHeight: 76, display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 20 }}>
        {trying ? <div className="soft" aria-live="polite">Loading…</div> : (
          <>
            <div className="b" role="status">{title}</div>
            <button type="button" className="btn s" onClick={onRetry}>Try again</button>
          </>
        )}
      </div>
    </div>
  );
}
