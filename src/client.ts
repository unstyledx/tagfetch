import { createCache, type Optimistic } from "./cache.js"
import type { Endpoint, InputArgs, Method } from "./endpoint.js"
import { createSend, type RequestInput, type RequestOptions } from "./request.js"
import { parseBaseURL } from "./url.js"

export interface ClientOptions extends RequestOptions {
  /** Milliseconds that cached data is used without a new request. Default: 30 seconds. */
  freshFor?: number
  /** Milliseconds that unused data stays in the cache. Default: 5 minutes. */
  keepFor?: number
  /** Cached responses to keep. Those in use are never dropped. Default: 500. */
  maxEntries?: number
}

export type OptimisticUpdate<Input> = (cache: Pick<Client, "setData">, input: Input) => void

export type FetchOptions<M extends Method = Method, Input = any> = {
  /** Cancels the call, which then throws AbortError. */
  signal?: AbortSignal
} & (M extends "GET"
  ? { optimistic?: never }
  : {
      /** Changes cached data before the server answers. Undone if the save fails. */
      optimistic?: OptimisticUpdate<Input>
    })

export interface Client {
  fetch<M extends Method, Input, Output>(
    endpoint: Endpoint<M, Input, Output>,
    ...args: InputArgs<Input, FetchOptions<M, Input>>
  ): Promise<Output>

  invalidate(target: { tag: string } | { url: string }): void

  getData<Input, Output>(
    endpoint: Endpoint<"GET", Input, Output>,
    ...args: InputArgs<Input>
  ): Output | undefined

  setData<Input, Output>(
    endpoint: Endpoint<"GET", Input, Output>,
    input: NoInfer<Input>,
    update: (data: NoInfer<Output>) => NoInfer<Output>,
  ): void

  clear(): void
}

export function createClient(options: ClientOptions): Client {
  const cache = createCache(createSend(options), {
    baseURL: parseBaseURL(options.baseURL),
    freshFor: options.freshFor ?? 30_000,
    keepFor: options.keepFor ?? 300_000,
    maxEntries: options.maxEntries ?? 500,
  })

  const client = {
    ...cache,
    getData: (endpoint: Endpoint, input: RequestInput = {}) => cache.getData(endpoint, input),
    fetch: (endpoint: Endpoint, input: RequestInput = {}, options: LooseFetchOptions = {}) =>
      endpoint.method === "GET"
        ? cache.read(endpoint, input, options.signal)
        : cache.write(endpoint, input, options.signal, options.optimistic),
  }
  return client as unknown as Client
}

type LooseFetchOptions = { signal?: AbortSignal; optimistic?: Optimistic }
