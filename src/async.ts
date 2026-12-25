/** setTimeout can't count further than about 24.8 days. Longer waits would end at once. */
const longestWait = 2 ** 31 - 1

/** Like setTimeout, but a wait that is too long (or Infinity) never ends. */
export function after(ms: number, run: () => void): ReturnType<typeof setTimeout> | undefined {
  return ms > longestWait ? undefined : setTimeout(run, ms)
}

/** Settles like `promise`, or rejects as soon as `signal` is aborted. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    signal.addEventListener("abort", abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

/** Waits, or rejects as soon as `signal` is aborted. */
export async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await abortable(new Promise<void>((resolve) => (timer = after(ms, resolve))), signal)
  } finally {
    clearTimeout(timer)
  }
}
