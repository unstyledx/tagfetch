import type { HeaderValues } from "./request.js"
import type { Schema } from "./schema.js"

type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE"
type Method = "GET" | WriteMethod

type AnySchema = Schema<any, any>

type NamesIn<Segment extends string> = Segment extends `:${infer Name}` ? Name : never

type PathNames<Url extends string> = Url extends `${infer Segment}/${infer Rest}`
  ? NamesIn<Segment> | PathNames<Rest>
  : NamesIn<Url>

type InputOf<Url extends string, Query, Body> = ([PathNames<Url>] extends [never]
  ? { path?: never }
  : { path: { [Name in PathNames<Url>]: string | number } }) &
  (Query extends Schema<infer Values, any>
    ? {} extends Values
      ? { query?: Values }
      : { query: Values }
    : { query?: never }) &
  (Body extends Schema<infer Value, any> ? { body: Value } : { body?: never })

type OutputOf<Response> = Response extends Schema<any, infer Output> ? Output : unknown

export type Tag = string | number | boolean | null

export type Invalidated = readonly (Tag | readonly Tag[])[]

type SharedOptions<Input, Query, Response> = {
  /** Schema of the query values, or `type<T>()`. */
  query?: Query
  /** Schema of the response, or `type<T>()`. Default: unknown. */
  response?: Response
  /** Headers for this endpoint. They win over the client's. A function gets the input and is read again for each call. */
  headers?: HeaderValues | ((input: Input) => HeaderValues)
  /** Milliseconds before one try fails with TimeoutError. Default: the client's `timeout`. */
  timeout?: number
}

type WithBody<Body> = {
  /** Schema of the body, or `type<T>()`. Sent as JSON, except FormData, File, Blob and URLSearchParams. */
  body?: Body
}

type ReadOptions<Input, Query, Response, Parse = "blob" | undefined> = SharedOptions<Input, Query, Response> & {
  /** The key in the cache. Holds everything that makes the answer differ, from general to specific. */
  tags: readonly [Tag, ...Tag[]] | ((input: Input) => readonly Tag[])
  /** Milliseconds that cached data is used without a new request. Default: the client's `freshFor`. */
  freshFor?: number
  /** Milliseconds that unused data stays in the cache. Default: the client's `keepFor`. */
  keepFor?: Parse extends "blob" ? never : number
  /** "blob" gives you the response as a Blob, for a file. The cache forgets it once it leaves the screen. */
  parse?: Parse
}

type SaveOptions<Input, Query, Body, Response> = SharedOptions<Input, Query, Response> &
  WithBody<Body> & {
    /** Tags whose data loads again after a success. `["todos", 5]` as one item means only todo 5. */
    invalidates?: Invalidated | ((input: Input) => Invalidated)
  }

export type Endpoint<Kind extends "read" | "save" = "read" | "save", Input = any, Output = unknown> = {
  readonly method: Method
  readonly url: string
  readonly options: Partial<ReadOptions<any, Schema, Schema>> & SaveOptions<any, Schema, Schema, Schema>
  readonly "~types"?: { readonly kind: Kind; readonly input: Input; readonly output: Output }
}

export type InputArgs<Input, Options = never> = {} extends Input
  ? [input?: Input, options?: Options]
  : [input: Input, options?: Options]

export function endpoint<
  const Url extends string,
  Query extends AnySchema | undefined = undefined,
  Body extends AnySchema | undefined = undefined,
  Response extends AnySchema | undefined = undefined,
>(
  method: WriteMethod,
  url: Url,
  options?: SaveOptions<InputOf<Url, Query, Body>, Query, Body, Response> & {
    // Written like this, editors still show the line about `tags`.
    [Key in keyof Pick<Endpoint["options"], "tags" | "parse">]?: never
  },
): Endpoint<"save", InputOf<Url, Query, Body>, OutputOf<Response>>
// Last, because TypeScript 7 only reports the errors of the last one, and forgotten tags are the likeliest.
export function endpoint<
  const M extends Method,
  const Url extends string,
  Query extends AnySchema | undefined = undefined,
  Body extends (M extends "GET" ? undefined : AnySchema | undefined) = undefined,
  Parse extends "blob" | undefined = undefined,
  Response extends (Parse extends "blob" ? undefined : AnySchema | undefined) = undefined,
>(
  method: M,
  url: Url,
  options: ReadOptions<InputOf<Url, Query, Body>, Query, Response, Parse> & WithBody<Body> & { invalidates?: never },
): Endpoint<"read", InputOf<Url, Query, Body>, Parse extends "blob" ? Blob : OutputOf<Response>>
export function endpoint(method: Method, url: string, options: Endpoint["options"] = {}): Endpoint {
  if (!/^(\/|https?:\/\/)/.test(url)) {
    throw new Error(`"${url}" must start with "/" or be a full http(s) URL.`)
  }
  if (/[?#]/.test(url)) {
    throw new Error(`"${url}" must not contain "?" or "#". Put query values in \`query\`.`)
  }
  if (method === "GET" && !options.tags) {
    throw new Error(`GET ${url} needs \`tags\`. They are its key in the cache.`)
  }
  if (options.tags && options.invalidates) {
    throw new Error(`${method} ${url} can't have both \`tags\`, for reading, and \`invalidates\`, for saving.`)
  }
  return { method, url, options }
}

export function nameOf(endpoint: Endpoint): string {
  return `${endpoint.method} ${endpoint.url}`
}
