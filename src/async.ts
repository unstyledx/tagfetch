// A longer setTimeout fires at once.
const longestWait = 2 ** 31 - 1

export function after(ms: number, run: () => void): ReturnType<typeof setTimeout> | undefined {
  return ms > longestWait ? undefined : setTimeout(run, ms)
}

export function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    signal.addEventListener("abort", abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

export async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await abortable(new Promise<void>((resolve) => (timer = after(ms, resolve))), signal)
  } finally {
    clearTimeout(timer)
  }
}
