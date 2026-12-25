import { sleep } from "./async.js"
import type { Method } from "./endpoint.js"
import { NetworkError } from "./errors.js"
import type { Plugin } from "./request.js"

export interface RetryOptions {
  /** How many more tries after the first one. Default: 2. */
  times?: number
  /** Only add methods that are safe to repeat on your server. Default: ["GET"]. */
  methods?: readonly Method[]
}

/** Tries again after a network error, a 429 or a 5xx. Timeouts and other errors are final. */
export function retry({ times = 2, methods = ["GET"] }: RetryOptions = {}): Plugin {
  return {
    name: "retry",
    async handle(request, next) {
      const tries = (methods as readonly string[]).includes(request.method) ? times : 0

      for (let tried = 0; ; tried++) {
        // About 1 second, then 2, then 4. The randomness keeps many users from retrying together.
        let wait = 1000 * 2 ** tried * (0.8 + Math.random() * 0.4)
        try {
          const response = await next(request)
          const canRetry = response.status === 429 || response.status >= 500
          if (tried >= tries || !canRetry) return response
          wait = serverWait(response) ?? wait
        } catch (error) {
          if (tried >= tries || !(error instanceof NetworkError)) throw error
        }
        await sleep(wait, request.signal)
      }
    },
  }
}

/** Reads Retry-After, which holds either seconds or a date. */
function serverWait(response: Response): number | undefined {
  const value = response.headers.get("Retry-After")
  if (!value) return undefined
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isNaN(ms) ? undefined : Math.max(0, ms)
}
