import { abortable, after } from "./async.js"
import { TimeoutError } from "./errors.js"
import { httpError, type Plugin, type TagfetchRequest } from "./request.js"

type Token = string | null | undefined

export interface AuthRefreshOptions {
  /** Reads the current token. Return null when nobody is logged in. */
  getToken: () => Token | Promise<Token>
  /**
   * Gets a new token, saves it in your app and returns it. Return null when the session is over.
   * Use plain `fetch` in here: a call through the same client would wait for itself.
   */
  refresh: () => Token | Promise<Token>
  /** Runs once when the session is over. */
  onExpired?: () => void
  /** The headers that carry the token. Default: `Authorization: Bearer <token>`. */
  headers?: (token: string) => Record<string, string>
  /** Says whether a response means "the token is old". Default: status 401. */
  shouldRefresh?: (response: Response) => boolean | Promise<boolean>
}

const refreshTimeout = 30_000

/** Adds the token to requests, and gets a new one when the server says it is too old. */
export function authRefresh(options: AuthRefreshOptions): Plugin {
  const { getToken, refresh, onExpired, shouldRefresh = (response) => response.status === 401 } = options
  let refreshing: Promise<Token> | undefined
  // The token of a session that is over. Without it, every later call would start a new refresh.
  let deadToken: string | undefined
  // How many refreshes have ended, and why the last one failed, if it did.
  let ended = 0
  let failure: { error: unknown } | undefined

  async function refreshOnce(oldToken: string): Promise<Token> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stuck = new Promise<never>((_, reject) => {
      const error = new TimeoutError(`The token refresh took longer than ${refreshTimeout} ms.`)
      timer = after(refreshTimeout, () => reject(error))
    })
    try {
      const token = await Promise.race([refresh(), stuck])
      if (!token) {
        deadToken = oldToken
        onExpired?.()
      }
      failure = undefined
      return token
    } catch (error) {
      failure = { error }
      throw error
    } finally {
      ended++
      clearTimeout(timer)
    }
  }

  /** Finds a token that is newer than the one that was refused, or null if there is none. */
  async function newerToken(oldToken: string, endedBefore: number, signal: AbortSignal): Promise<Token> {
    const current = await getToken()
    if (current !== oldToken) return current // another request refreshed it, or the user logged out
    if (oldToken === deadToken) return null
    if (!refreshing && failure && ended > endedBefore) throw failure.error // it failed while this request was on its way
    refreshing ??= refreshOnce(oldToken).finally(() => (refreshing = undefined))
    return abortable(refreshing, signal)
  }

  function withToken(request: TagfetchRequest, token: string): TagfetchRequest {
    const headers = new Headers(request.headers)
    const extra = options.headers?.(token) ?? { Authorization: `Bearer ${token}` }
    for (const [name, value] of Object.entries(extra)) {
      try {
        headers.set(name, value)
      } catch {
        // The built-in message repeats the value, and that would put the token in an error.
        throw new Error(`authRefresh: the value for the "${name}" header has characters that headers can't hold.`)
      }
    }
    // On a redirect to another domain, fetch drops Authorization but keeps every other header.
    return { ...request, headers, ...(options.headers && { redirect: "error" }) }
  }

  return {
    name: "auth-refresh",
    async handle(request, next) {
      // The token is only for the client's own API, even when other origins are allowed.
      if (new URL(request.url).origin !== new URL(request.baseURL).origin) return next(request)

      const send = async (token: Token) => {
        const response = await next(token ? withToken(request, token) : request)
        return { response, refused: await shouldRefresh(response.clone()) }
      }

      const endedBefore = ended
      const token = await getToken()
      let { response, refused } = await send(token)
      if (refused && token) {
        const newToken = await newerToken(token, endedBefore, request.signal)
        if (newToken) ({ response, refused } = await send(newToken))
      }
      // `shouldRefresh` can refuse a 200. That answer must not be taken for data.
      if (refused && response.ok) throw await httpError(request.endpoint, response)
      return response
    },
  }
}
