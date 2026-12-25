import { abortable, after } from "./async.js"
import { nameOf, type Endpoint } from "./endpoint.js"
import { HttpError, NetworkError, TimeoutError, ValidationError } from "./errors.js"
import { check } from "./schema.js"
import { buildURL, parseBaseURL } from "./url.js"

export interface TagfetchRequest extends Omit<RequestInit, "method" | "headers" | "signal"> {
  readonly url: string
  readonly method: string
  readonly headers: Headers
  readonly signal: AbortSignal
  readonly endpoint: string
  readonly baseURL: string
}

export type Next = (request: TagfetchRequest) => Promise<Response>

export interface Plugin {
  readonly name: string
  handle(request: TagfetchRequest, next: Next): Promise<Response>
}

export interface RequestOptions {
  /** Address of the API, such as "https://api.example.com/v1". */
  baseURL: string
  /** Wrap every request, in this order. Default: none. */
  plugins?: readonly Plugin[]
  /** Sends the request and returns a Response for every status. Default: fetch. */
  transport?: (request: TagfetchRequest) => Promise<Response>
  /** Other origins that endpoints may call. Default: none. */
  allowedOrigins?: readonly string[]
  /** Milliseconds before one try fails with TimeoutError. Default: 30 seconds. */
  timeout?: number
}

export interface RequestInput {
  readonly path?: Readonly<Record<string, unknown>>
  readonly query?: Readonly<Record<string, unknown>>
  readonly body?: unknown
}

export type Send = (endpoint: Endpoint, input: RequestInput, signal: AbortSignal) => Promise<unknown>

export function createSend(options: RequestOptions): Send {
  const { plugins = [], transport = (request) => fetch(request.url, request) } = options
  const baseURL = parseBaseURL(options.baseURL)
  const origins = new Set([baseURL, ...(options.allowedOrigins ?? [])].map((url) => new URL(url).origin))

  function runPlugins(index: number, request: TagfetchRequest, timeout: number): Promise<Response> {
    const plugin = plugins[index]
    if (!plugin) return attempt(request, timeout)
    return plugin.handle(request, (changed) => runPlugins(index + 1, changed, timeout))
  }

  async function attempt(request: TagfetchRequest, timeout: number): Promise<Response> {
    const { origin } = new URL(request.url)
    if (!origins.has(origin)) {
      throw new Error(`${request.endpoint} was not sent, because ${origin} is not in allowedOrigins.`)
    }
    const caller = request.signal
    caller.throwIfAborted()

    const controller = new AbortController()
    const cancel = () => controller.abort(caller.reason)
    caller.addEventListener("abort", cancel, { once: true })
    const timer = after(timeout, () => controller.abort())
    try {
      const answer = transport({ ...request, signal: controller.signal }).then(readFully)
      return await abortable(answer, controller.signal)
    } catch {
      if (caller.aborted) throw caller.reason
      if (controller.signal.aborted) {
        throw new TimeoutError(`${request.endpoint} took longer than ${timeout} ms.`)
      }
      // The original error is left out, because some transports put the headers in it.
      throw new NetworkError(
        request.redirect === "error"
          ? `${request.endpoint} got no answer, or a redirect that was not followed.`
          : `${request.endpoint} got no answer.`,
      )
    } finally {
      clearTimeout(timer)
      caller.removeEventListener("abort", cancel)
    }
  }

  return async function send(endpoint, input, signal) {
    const name = nameOf(endpoint)
    const { options: shapes } = endpoint
    const query = await check(shapes.query, input.query ?? {}, "request", `The query of ${name}`)
    const body = await check(shapes.body, input.body, "request", `The body of ${name}`)
    const url = buildURL(baseURL, endpoint, input.path, query as RequestInput["query"])

    const headers = new Headers()
    const isForm = body instanceof FormData
    if (body !== undefined && !isForm) headers.set("Content-Type", "application/json")
    const request: TagfetchRequest = {
      url: url.href,
      method: endpoint.method,
      headers,
      signal,
      endpoint: name,
      baseURL,
      ...(body !== undefined && { body: isForm ? body : JSON.stringify(body) }),
    }

    const response = await runPlugins(0, request, shapes.timeout ?? options.timeout ?? 30_000)
    if (!response.ok) throw await httpError(name, response)
    const text = await response.text()
    let data: unknown
    try {
      data = parse(response, text)
    } catch {
      const message = "The response is not valid JSON"
      throw new ValidationError(`${message} (${name}).`, "response", [{ path: [], message }])
    }
    return check(shapes.response, data, "response", `The response of ${name}`)
  }
}

// Reads the body here, so that the timeout covers it too.
async function readFully(response: Response): Promise<Response> {
  const body = await response.arrayBuffer()
  return new Response(body.byteLength ? body : null, response)
}

function parse(response: Response, text: string): unknown {
  if (!text) return undefined
  const isJSON = /[/+]json\b/i.test(response.headers.get("Content-Type") ?? "")
  return isJSON ? JSON.parse(text) : text
}

export async function httpError(name: string, response: Response): Promise<HttpError> {
  const text = await response.text()
  let body: unknown = text
  try {
    body = parse(response, text)
  } catch {
  }
  return new HttpError(`${name} failed with status ${response.status}.`, response.status, body)
}
