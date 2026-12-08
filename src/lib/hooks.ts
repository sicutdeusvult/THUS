import { useCallback, useEffect, useRef, useState } from 'react'

export interface Async<T> { data: T | null; error: string | null; loading: boolean; reload: () => void }

/** Run an async call when `deps` change; the latest call wins, an older one that answers late is dropped. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true })
  const [tick, setTick] = useState(0); const latest = useRef(0)
  useEffect(() => {
    const mine = ++latest.current; setState(s => ({ ...s, loading: true, error: null }))
    fn().then(data => { if (mine === latest.current) setState({ data, error: null, loading: false }) })
      .catch(e => { if (mine === latest.current) setState({ data: null, error: String(e?.message || e), loading: false }) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])
  const reload = useCallback(() => setTick(t => t + 1), [])
  return { ...state, reload }
}

/** A value that follows `value` only after it has stopped changing for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/** Whether the visitor asked their device for less motion. */
export const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Copy text; answers whether it worked (an old browser or a page that is not secure cannot). */
export async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { /* fall through */ }
  try { const el = document.createElement('textarea'); el.value = text; el.style.position = 'fixed'; el.style.opacity = '0'; document.body.appendChild(el); el.select(); const ok = document.execCommand('copy'); el.remove(); return ok } catch { return false }
}

/** Like useAsync, and asked again every `ms` while the page is in front. What was read stays on the page while the next answer is on its
 *  way, and a failed refresh keeps the last good reading (the error is still given, so the page can say that it is stale).
 *  When `deps` change the page starts empty again, unless `keep` is set: a list that is sorted another way keeps its rows on the page
 *  until the new order has arrived. */
export function usePolled<T>(fn: () => Promise<T>, deps: unknown[], ms: number, keep = false): Async<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true })
  const [tick, setTick] = useState(0); const latest = useRef(0); const key = JSON.stringify(deps)
  useEffect(() => { setState(s => (keep ? { ...s, loading: true } : { data: null, error: null, loading: true })) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const mine = ++latest.current
    fn().then(data => { if (mine === latest.current) setState({ data, error: null, loading: false }) })
      .catch(e => { if (mine === latest.current) setState(s => ({ data: s.data, error: String(e?.message || e), loading: false })) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick])
  useEffect(() => {
    if (!(ms > 0)) return
    const t = setInterval(() => { if (document.visibilityState === 'visible') setTick(n => n + 1) }, ms)
    const seen = () => { if (document.visibilityState === 'visible') setTick(n => n + 1) }
    document.addEventListener('visibilitychange', seen); return () => { clearInterval(t); document.removeEventListener('visibilitychange', seen) }
  }, [ms, key])
  const reload = useCallback(() => setTick(t => t + 1), [])
  return { ...state, reload }
}
