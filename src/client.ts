import type { Endpoint, InputArgs, Method } from "./endpoint.js"
import { createSend, type RequestInput, type RequestOptions } from "./request.js"

export interface ClientOptions extends RequestOptions {}

export interface FetchOptions {
  /** Cancels the call, which then throws the signal's AbortError. */
  signal?: AbortSignal
}

export interface Client {
  fetch<M extends Method, Input, Output>(
    endpoint: Endpoint<M, Input, Output>,
    ...args: InputArgs<Input, FetchOptions>
  ): Promise<Output>
}

export function createClient(options: ClientOptions): Client {
  const send = createSend(options)
  const client = {
    fetch: (endpoint: Endpoint, input: RequestInput = {}, { signal }: FetchOptions = {}) =>
      send(endpoint, input, signal ?? new AbortController().signal),
  }
  // Endpoints have already checked their types for the caller, so from here on they are plain data.
  return client as Client
}
