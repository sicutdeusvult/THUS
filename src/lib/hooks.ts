import { useCallback, useEffect, useRef, useState } from 'react'

export interface Async<T> { data: T | null; error: string | null; loading: boolean; reload: () => void }

/** Run an async call when `deps` change; the latest call wins, an older one that answers late is dropped. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true })
  const [tick, setTick] = useState(0); const latest = useRef(0)
  useEffect(() => {
    const mine = ++latest.current; setState(s => ({ ...s, loading: true, error: null }))
    fn().then(data => { if (mine === latest.current) setState({ data, error: null, loading: false }) })
      .catch(e => { if (mine === latest.current) setState({ data: null, error: e instanceof Error ? e.message : String(e), loading: false }) })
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
  const [tick, setTick] = useState(0); const key = JSON.stringify(deps); const latestFn = useRef(fn); latestFn.current = fn; const [loadedKey, setLoadedKey] = useState(key)
  useEffect(() => {
    let stopped = false; let busy = false; let timer: ReturnType<typeof setTimeout> | undefined
    setState(s => keep || loadedKey === key ? { ...s, loading: true, error: null } : { data: null, error: null, loading: true }); setLoadedKey(key)
    const run = async () => {
      if (stopped || busy) return
      busy = true
      try { const data = await latestFn.current(); if (!stopped) setState({ data, error: null, loading: false }) }
      catch (e) { if (!stopped) setState(s => ({ data: s.data, error: e instanceof Error ? e.message : String(e), loading: false })) }
      finally { busy = false; if (!stopped && ms > 0) timer = setTimeout(() => { if (document.visibilityState === 'visible') void run() }, ms) }
    }
    const seen = () => { if (document.visibilityState === 'visible' && !busy) { clearTimeout(timer); void run() } }
    void run(); if (ms > 0) document.addEventListener('visibilitychange', seen)
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', seen) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick, ms, keep])
  const reload = useCallback(() => setTick(t => t + 1), [])
  return { ...(loadedKey === key || keep ? state : { data: null, error: null, loading: true }), reload }
}
