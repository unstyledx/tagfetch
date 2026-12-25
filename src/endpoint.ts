import type { Schema, SchemaInput, SchemaOutput } from "./schema.js"

export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE"
export type Method = "GET" | WriteMethod

type AnySchema = Schema<any, any>

type NamesIn<Segment extends string> = Segment extends `:${infer Name}` ? Name : never

type PathNames<Url extends string> = Url extends `${infer Segment}/${infer Rest}`
  ? NamesIn<Segment> | PathNames<Rest>
  : NamesIn<Url>

type PathPart<Url extends string> = [PathNames<Url>] extends [never]
  ? { path?: never }
  : { path: { [Name in PathNames<Url>]: string | number } }

type QueryPart<Query> = Query extends AnySchema
  ? {} extends SchemaInput<Query>
    ? { query?: SchemaInput<Query> }
    : { query: SchemaInput<Query> }
  : { query?: never }

type BodyPart<Body> = Body extends AnySchema ? { body: SchemaInput<Body> } : { body?: never }

type InputOf<Url extends string, Query, Body> = PathPart<Url> & QueryPart<Query> & BodyPart<Body>

type OutputOf<Response> = Response extends AnySchema ? SchemaOutput<Response> : unknown

type Tags<Input> = readonly string[] | ((input: Input) => readonly string[])

interface SharedOptions<Query, Response> {
  /** Schema of the query values, or `type<T>()`. */
  query?: Query
  /** Schema of the response, or `type<T>()`. Default: unknown. */
  response?: Response
  /** Milliseconds before one try fails with TimeoutError. Default: the client's `timeout`. */
  timeout?: number
}

interface ReadOptions<Input, Query, Response> extends SharedOptions<Query, Response> {
  /** Labels that `invalidates` and `client.invalidate({ tag })` refer to. */
  tags?: Tags<Input>
  /** Extra text for the cache key, for anything the URL does not show. */
  key?: (input: Input) => string
  /** Milliseconds that cached data is used without a new request. Default: the client's `freshFor`. */
  freshFor?: number
  /** Milliseconds that unused data stays in the cache. Default: the client's `keepFor`. */
  keepFor?: number
}

interface WriteOptions<Input, Query, Body, Response> extends SharedOptions<Query, Response> {
  /** Schema of the body, or `type<T>()`. Sent as JSON, except FormData. */
  body?: Body
  /** Tags whose data loads again after a success. */
  invalidates?: Tags<Input>
}

export interface Endpoint<M extends Method = Method, Input = any, Output = unknown> {
  readonly method: M
  readonly url: string
  readonly options: ReadOptions<any, Schema, Schema> & WriteOptions<any, Schema, Schema, Schema>
  readonly "~types"?: { readonly input: Input; readonly output: Output }
}

export type InputArgs<Input, Options = never> = {} extends Input
  ? [input?: Input, options?: Options]
  : [input: Input, options?: Options]

export function endpoint<
  const Url extends string,
  Query extends AnySchema | undefined = undefined,
  Response extends AnySchema | undefined = undefined,
>(
  method: "GET",
  url: Url,
  options?: ReadOptions<InputOf<Url, Query, undefined>, Query, Response>,
): Endpoint<"GET", InputOf<Url, Query, undefined>, OutputOf<Response>>
export function endpoint<
  const M extends WriteMethod,
  const Url extends string,
  Query extends AnySchema | undefined = undefined,
  Body extends AnySchema | undefined = undefined,
  Response extends AnySchema | undefined = undefined,
>(
  method: M,
  url: Url,
  options?: WriteOptions<InputOf<Url, Query, Body>, Query, Body, Response>,
): Endpoint<M, InputOf<Url, Query, Body>, OutputOf<Response>>
export function endpoint(method: Method, url: string, options: Endpoint["options"] = {}): Endpoint {
  assertPlainURL(url)
  return { method, url, options }
}

export function assertPlainURL(url: string): void {
  if (!/^(\/|https?:\/\/)/.test(url)) {
    throw new Error(`"${url}" must start with "/" or be a full http(s) URL.`)
  }
  if (/[?#]/.test(url)) {
    throw new Error(`"${url}" must not contain "?" or "#". Put query values in \`query\`.`)
  }
}

export function nameOf(endpoint: Endpoint): string {
  return `${endpoint.method} ${endpoint.url}`
}
