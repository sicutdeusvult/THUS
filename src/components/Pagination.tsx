/** Shared, accessible page controls. Cursor-backed lists can supply `hasNext` without inventing a total page count. */
export function Pagination({ page, size, total, busy = false, onChange, hasNext, cursor = false }: { page: number; size: number; total: number; busy?: boolean; onChange: (page: number) => void; hasNext?: boolean; cursor?: boolean }) {
  const pages = Math.max(1, Math.ceil(total / size))
  if (page === 0 && (cursor ? !hasNext : pages <= 1)) return null
  return <nav className="pagination" aria-label="Pagination">
    <button type="button" className="btn btn-ghost" disabled={busy || page === 0} onClick={() => onChange(page - 1)} aria-label="Previous page">← <span>Previous</span></button>
    <span className="pagination-label" aria-live="polite"><strong>Page {page + 1}{cursor ? '' : ` of ${pages}`}</strong><span>{cursor ? `${total.toLocaleString('en-US')} indexed` : `${Math.min(page * size + 1, total)}–${Math.min((page + 1) * size, total)} of ${total.toLocaleString('en-US')}`}</span></span>
    <button type="button" className="btn btn-ghost" disabled={busy || !(hasNext ?? page + 1 < pages)} onClick={() => onChange(page + 1)} aria-label="Next page"><span>Next</span> →</button>
  </nav>
}
