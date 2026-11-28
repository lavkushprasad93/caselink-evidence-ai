import { useCallback, useEffect, useMemo, useState } from 'react'

export interface AsyncState<T> {
  data: T | null
  error: Error | null
  loading: boolean
  reload: () => void
}

interface Result<T> {
  deps: object
  request: object
  data: T | null
  error: Error | null
}

const sameDeps = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

/**
 * Run an async loader when the dependencies change, and again on reload().
 *
 * "Loading" is derived from whether the latest result belongs to the latest request, so nothing
 * needs to be set synchronously inside the effect. After reload() the previous data stays visible
 * while the new request runs, but data from different dependencies (for example another case id)
 * is never shown.
 */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [tick, setTick] = useState(0)
  const [tracked, setTracked] = useState({ deps, token: {} as object })
  // React's documented pattern for "reset when an input changes": compare during render.
  let depsToken = tracked.token
  if (!sameDeps(tracked.deps, deps)) {
    depsToken = {}
    setTracked({ deps, token: depsToken })
  }
  const request = useMemo(() => ({ tick, depsToken }), [depsToken, tick])
  const [result, setResult] = useState<Result<T> | null>(null)

  useEffect(() => {
    let current = true
    load().then(
      (data) => current && setResult({ deps: depsToken, request, data, error: null }),
      (error: unknown) =>
        current &&
        setResult({ deps: depsToken, request, data: null, error: error instanceof Error ? error : new Error(String(error)) }),
    )
    return () => {
      current = false
    }
    // `load` is intentionally not a dependency: callers pass a new closure on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  const fresh = result !== null && result.deps === depsToken
  return {
    data: fresh ? result.data : null,
    error: fresh ? result.error : null,
    loading: result === null || result.request !== request,
    reload,
  }
}
