import type { Schema, SchemaInput, SchemaOutput } from "./schema.js"

export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE"
export type Method = "GET" | WriteMethod

type AnySchema = Schema<any, any>

type NamesIn<Segment extends string> = Segment extends `:${infer Name}` ? Name : never

/** "/todos/:id/notes/:noteId" gives "id" | "noteId". */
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

type BodyPart<Body> = Body extends AnySchema
  ? { body: SchemaInput<Body> }
  : { body?: never }

type Flat<T> = { [Key in keyof T]: T[Key] } & {}

/** What a caller passes for an endpoint: its path, query and body values. */
export type InputOf<Url extends string, Query, Body> = Flat<
  PathPart<Url> & QueryPart<Query> & BodyPart<Body>
>

type OutputOf<Response> = Response extends AnySchema ? SchemaOutput<Response> : unknown

type Tags<Input> = readonly string[] | ((input: Input) => readonly string[])

interface SharedOptions<Query, Response> {
  /** The shape of the query values. */
  query?: Query
  /** The shape of the response. */
  response?: Response
  /** Milliseconds before a request fails with TimeoutError. */
  timeout?: number
}

export interface ReadOptions<Input, Query, Response> extends SharedOptions<Query, Response> {
  /** Labels that `invalidates` and `client.invalidate({ tag })` can refer to. */
  tags?: Tags<Input>
  /** Extra text for the cache key, for anything the URL does not show, such as the language. */
  key?: (input: Input) => string
  /** Milliseconds during which cached data is used without a new request. */
  freshFor?: number
  /** Milliseconds that unused data stays in the cache. */
  keepFor?: number
}

export interface WriteOptions<Input, Query, Body, Response> extends SharedOptions<Query, Response> {
  /** The shape of the body. */
  body?: Body
  /** Tags whose data is refetched after this endpoint succeeds. */
  invalidates?: Tags<Input>
}

export interface Endpoint<M extends Method = Method, Input = any, Output = unknown> {
  readonly method: M
  readonly url: string
  readonly options: ReadOptions<any, Schema, Schema> & WriteOptions<any, Schema, Schema, Schema>
  /** Only for TypeScript. It has no value when the app runs. */
  readonly "~types"?: { readonly input: Input; readonly output: Output }
}

/** The input is optional when nothing in it is required. */
export type InputArgs<Input, Options = never> = {} extends Input
  ? [input?: Input, options?: Options]
  : [input: Input, options?: Options]

/** Describes one URL of the API. Define each endpoint once and use it everywhere. */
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

/** Query values belong in `query`, where they are encoded and become part of the cache key. */
export function assertPlainURL(url: string): void {
  if (!/^(\/|https?:\/\/)/.test(url)) {
    throw new Error(`"${url}" must start with "/" or be a full http(s) URL.`)
  }
  if (/[?#]/.test(url)) {
    throw new Error(`"${url}" must not contain "?" or "#". Put query values in \`query\`.`)
  }
}

/** The name used in error messages, such as "GET /todos/:id". It holds no real values. */
export function nameOf(endpoint: Endpoint): string {
  return `${endpoint.method} ${endpoint.url}`
}
