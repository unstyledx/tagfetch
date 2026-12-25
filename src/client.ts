import { createCache, type Optimistic } from "./cache.js"
import type { Endpoint, InputArgs, Method } from "./endpoint.js"
import { createSend, type RequestInput, type RequestOptions } from "./request.js"
import { parseBaseURL } from "./url.js"

export interface ClientOptions extends RequestOptions {
  /** Milliseconds during which cached data is used without a new request. Default: 30 seconds. */
  freshFor?: number
  /** Milliseconds that unused data stays in the cache. Default: 5 minutes. */
  keepFor?: number
  /** How many responses the cache holds. Data in use is never dropped for this. Default: 500. */
  maxEntries?: number
}

/**
 * Changes cached data before the server answers. The change is undone if the save fails.
 * The functions given to `setData` can run more than once, so they must only use their input.
 */
export type OptimisticUpdate<Input> = (cache: Pick<Client, "setData">, input: Input) => void

export type FetchOptions<M extends Method = Method, Input = any> = {
  /** Cancels the call, which then throws the signal's AbortError. */
  signal?: AbortSignal
} & (M extends "GET" ? { optimistic?: never } : { optimistic?: OptimisticUpdate<Input> })

export interface Client {
  /** Calls an endpoint. A GET returns cached data while it is fresh. Throws when the call fails. */
  fetch<M extends Method, Input, Output>(
    endpoint: Endpoint<M, Input, Output>,
    ...args: InputArgs<Input, FetchOptions<M, Input>>
  ): Promise<Output>

  /** Marks data as old. What is on screen loads again now, the rest when it is next needed. */
  invalidate(target: { tag: string } | { url: string }): void

  /** Reads cached data. Returns undefined when there is none. Never sends a request. */
  getData<Input, Output>(
    endpoint: Endpoint<"GET", Input, Output>,
    ...args: InputArgs<Input>
  ): Output | undefined

  /** Changes cached data. When there is none, `update` is not called. Never saves anything. */
  setData<Input, Output>(
    endpoint: Endpoint<"GET", Input, Output>,
    input: NoInfer<Input>,
    update: (data: NoInfer<Output>) => NoInfer<Output>,
  ): void

  /** Empties the cache. Call it on logout, so the next user can't see this user's data. */
  clear(): void
}

export function createClient(options: ClientOptions): Client {
  const cache = createCache(createSend(options), {
    baseURL: parseBaseURL(options.baseURL),
    freshFor: options.freshFor ?? 30_000,
    keepFor: options.keepFor ?? 300_000,
    maxEntries: options.maxEntries ?? 500,
  })

  // Endpoints have already checked their types for the caller, so from here on they are plain data.
  const client = {
    ...cache, // the hooks also use the cache's own functions, which the Client type leaves out
    getData: (endpoint: Endpoint, input: RequestInput = {}) => cache.getData(endpoint, input),
    fetch: (endpoint: Endpoint, input: RequestInput = {}, options: LooseFetchOptions = {}) =>
      endpoint.method === "GET"
        ? cache.read(endpoint, input, options.signal)
        : cache.write(endpoint, input, options.signal, options.optimistic),
  }
  return client as unknown as Client
}

type LooseFetchOptions = { signal?: AbortSignal; optimistic?: Optimistic }
