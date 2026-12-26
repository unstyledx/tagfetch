import { createCache, type Optimistic } from "./cache.js"
import type { Endpoint, InputArgs, Invalidated } from "./endpoint.js"
import { createSend, type HeaderValues, type RequestInput, type RequestOptions } from "./request.js"

export type ClientOptions = RequestOptions & {
  /** Milliseconds that cached data is used without a new request. Default: 30 seconds. */
  freshFor?: number
  /** Milliseconds that unused data stays in the cache. Default: 5 minutes. */
  keepFor?: number
  /** Cached responses to keep. Those in use are never dropped. Default: 500. */
  maxEntries?: number
}

export type FetchOptions<Kind extends "read" | "save" = "read" | "save", Input = any> = {
  /** Cancels the call, which then throws AbortError. */
  signal?: AbortSignal
  /** Headers for this call. They win over the endpoint's and the client's, and go along when cached data loads again. */
  headers?: HeaderValues
} & (Kind extends "read"
  ? { optimistic?: never }
  : {
      /** Changes cached data before the server answers. Undone if the save fails. */
      optimistic?: (cache: Pick<Client, "setData">, input: Input) => void
    })

export type Client = {
  fetch<Kind extends "read" | "save", Input, Output>(
    endpoint: Endpoint<Kind, Input, Output>,
    ...args: InputArgs<Input, FetchOptions<Kind, Input>>
  ): Promise<Output>

  invalidate(items: Invalidated): void

  getData<Input, Output>(
    endpoint: Endpoint<"read", Input, Output>,
    ...args: InputArgs<Input>
  ): Output | undefined

  setData<Input, Output>(
    endpoint: Endpoint<"read", Input, Output>,
    input: NoInfer<Input>,
    update: (data: NoInfer<Output>) => NoInfer<Output>,
  ): void

  clear(): void
}

export function createClient(options: ClientOptions): Client {
  const cache = createCache(createSend(options), {
    freshFor: options.freshFor ?? 30_000,
    keepFor: options.keepFor ?? 300_000,
    maxEntries: options.maxEntries ?? 500,
  })

  const client = {
    ...cache,
    getData: (endpoint: Endpoint, input: RequestInput = {}) => cache.getData(endpoint, input),
    fetch: (
      endpoint: Endpoint,
      input: RequestInput = {},
      { signal, headers, optimistic }: { signal?: AbortSignal; headers?: HeaderValues; optimistic?: Optimistic } = {},
    ) =>
      endpoint.options.tags
        ? cache.read(endpoint, input, signal, headers)
        : cache.write(endpoint, input, signal, headers, optimistic),
  }
  return client as unknown as Client
}
