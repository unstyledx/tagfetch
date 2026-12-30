import {
  createClient,
  endpoint,
  type,
  type Endpoint,
  type HttpError,
  type Issue,
  type Plugin,
  type Schema,
  type TagfetchRequest,
  type ValidationError,
} from "tagfetch"
import { authRefresh } from "tagfetch/auth-refresh"
import { retry } from "tagfetch/retry"

export declare function same<A, B>(
  _: (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false,
): void

type Todo = {
  id: number
  title: string
}

const listTodos = endpoint("GET", "/todos", {
  query: type<{ page?: number }>(),
  response: type<Todo[]>(),
  tags: ({ query }) => {
    same<typeof query, { page?: number } | undefined>(true)
    return ["todos", "page", query?.page ?? 1]
  },
})
const getTodo = endpoint("GET", "/todos/:id", {
  response: type<Todo>(),
  tags: ({ path }) => {
    same<typeof path, { id: string | number }>(true)
    return ["todos", path.id]
  },
})
const getNote = endpoint("GET", "/todos/:id/notes/:noteId", { tags: ["note"], headers: { "X-A": "1" } })
const search = endpoint("GET", "https://search.example.com/find", {
  query: type<{ text: string }>(),
  tags: () => ["search"],
  headers: ({ query }) => {
    same<typeof query, { text: string }>(true)
    return { "X-A": query.text }
  },
})
const searchByPost = endpoint("POST", "/search/:kind", {
  body: type<{ text: string }>(),
  response: type<Todo[]>(),
  tags: ({ path, body }) => {
    same<typeof path, { kind: string | number }>(true)
    same<typeof body, { text: string }>(true)
    return ["search", path.kind, body.text]
  },
  freshFor: 0,
  keepFor: 0,
})
const getPhoto = endpoint("GET", "/photos/:id", {
  parse: "blob",
  tags: ({ path }) => {
    same<typeof path, { id: string | number }>(true)
    return ["photo", path.id]
  },
  freshFor: 0,
})
const getReport = endpoint("POST", "/reports", { body: type<{ year: number }>(), parse: "blob", tags: ["report"] })
const addTodo = endpoint("POST", "/todos", {
  body: type<{ title: string }>(),
  response: type<Todo>(),
  headers: ({ body }) => {
    same<typeof body, { title: string }>(true)
    return { "X-A": body.title }
  },
  invalidates: ({ body }) => {
    same<typeof body, { title: string }>(true)
    return [body.title, null, ["todos", 5, true]]
  },
})

export async function calls() {
  const client = createClient({
    baseURL: "https://api.example.com",
    freshFor: 0,
    keepFor: 0,
    timeout: 1,
    maxEntries: 1,
    headers: () => ({ "X-A": "1" }),
    plugins: [
      authRefresh({ getToken: () => null, refresh: async () => null }),
      authRefresh({
        getToken: async () => null,
        refresh: () => null,
        headers: (token) => {
          same<typeof token, string>(true)
          return { "X-Token": token }
        },
      }),
      retry({ times: 1 }),
      // @ts-expect-error saves are never repeated
      retry({ methods: ["PUT"] }),
    ],
  })

  same<Awaited<ReturnType<typeof one>>, Todo>(true)
  const one = () => client.fetch(getTodo, { path: { id: 5 } })
  await client.fetch(getNote, { path: { id: 5, noteId: "a" } })
  // @ts-expect-error the path is missing
  await client.fetch(getTodo)
  // @ts-expect-error noteId is missing
  await client.fetch(getNote, { path: { id: 5 } })
  // @ts-expect-error the name is wrong
  await client.fetch(getTodo, { path: { ID: 5 } })
  // @ts-expect-error this URL has no path values
  await client.fetch(listTodos, { path: { id: 5 } })

  same<Awaited<ReturnType<typeof all>>, Todo[]>(true)
  const all = () => client.fetch(listTodos)
  await client.fetch(listTodos, { query: { page: 1 } })
  await client.fetch(search, { query: { text: "a" } })
  // @ts-expect-error the page is a number
  await client.fetch(listTodos, { query: { page: "1" } })
  // @ts-expect-error the text is required
  await client.fetch(search)

  same<Awaited<ReturnType<typeof photo>>, Blob>(true)
  const photo = () => client.fetch(getPhoto, { path: { id: 5 } })
  same<Awaited<ReturnType<typeof report>>, Blob>(true)
  const report = () => client.fetch(getReport, { body: { year: 2026 } })
  // @ts-expect-error there is no such value
  endpoint("GET", "/a", { tags: ["a"], parse: "json" })
  // @ts-expect-error a file is always a Blob
  endpoint("GET", "/a", { tags: ["a"], parse: "blob", response: type<string>() })
  // @ts-expect-error a file isn't kept
  endpoint("GET", "/a", { tags: ["a"], parse: "blob", keepFor: 1 })
  // @ts-expect-error a file needs tags too
  endpoint("GET", "/a", { parse: "blob" })
  // @ts-expect-error a save doesn't give you a file
  endpoint("POST", "/a", { parse: "blob" })
  // @ts-expect-error a save doesn't give you a file
  endpoint("POST", "/a", { parse: "blob", invalidates: ["a"] })
  const slowBlob = { parse: "blob", timeout: 1 } as const
  // @ts-expect-error also when the options aren't written in place
  endpoint("POST", "/a", slowBlob)
  same<Endpoint["options"]["parse"], "blob" | undefined>(true)

  await client.fetch(addTodo, { body: { title: "a" } })
  // @ts-expect-error the body is required
  await client.fetch(addTodo)
  // @ts-expect-error the title is text
  await client.fetch(addTodo, { body: { title: 1 } })
  // @ts-expect-error a GET has no body
  await client.fetch(listTodos, { body: {} })
  const withBody = { query: { page: 1 }, body: {} }
  // @ts-expect-error also when the input isn't written in place
  await client.fetch(listTodos, withBody)
  const withQuery = { path: { id: 5 }, query: { page: 1 } }
  // @ts-expect-error this endpoint has no query
  await client.fetch(getTodo, withQuery)
  // @ts-expect-error a GET has no body
  endpoint("GET", "/a", { tags: ["a"], body: type<string>() })
  // @ts-expect-error a GET needs tags
  endpoint("GET", "/a")
  // @ts-expect-error a GET needs tags
  endpoint("GET", "/a", { response: type<string>() })
  // @ts-expect-error a GET needs tags
  endpoint("GET", "/a", { invalidates: ["a"] })
  // @ts-expect-error an empty list says nothing
  endpoint("GET", "/a", { tags: [] })
  endpoint("GET", "/a", { tags: ["a", 1, true, false, null] })
  // @ts-expect-error an object can't be a tag
  endpoint("GET", "/a", { tags: ["a", { page: 1 }] })
  // @ts-expect-error JSON can't hold it
  endpoint("GET", "/a", { tags: ["a", 1n] })
  // @ts-expect-error a date has to be text
  endpoint("GET", "/a", { tags: ["a", new Date()] })
  // @ts-expect-error the same goes for what a save invalidates
  endpoint("POST", "/a", { invalidates: ["a", new Date()] })
  // @ts-expect-error also inside an item
  endpoint("POST", "/a", { invalidates: [["a", { page: 1 }]] })
  // @ts-expect-error also from a function
  endpoint("POST", "/a", { invalidates: () => [["a", { page: 1 }]] })
  // @ts-expect-error a save isn't kept
  endpoint("POST", "/a", { keepFor: 1 })
  // @ts-expect-error the endpoint's headers can't be waited for either
  endpoint("GET", "/a", { tags: ["a"], headers: async () => ({ "X-A": "1" }) })
  // @ts-expect-error a page that can be missing needs a default
  endpoint("GET", "/a", { query: type<{ page?: number }>(), tags: ({ query }) => ["a", query?.page] })
  // @ts-expect-error an endpoint reads or saves, never both
  endpoint("GET", "/a", { tags: ["a"], invalidates: ["a"] })
  // @ts-expect-error an endpoint reads or saves, never both
  endpoint("POST", "/a", { tags: ["a"], invalidates: ["a"] })
  // @ts-expect-error a save isn't cached
  endpoint("POST", "/a", { invalidates: ["a"], freshFor: 1 })
  // @ts-expect-error a header is text
  endpoint("POST", "/a", { headers: { "X-A": 1 } })
  // @ts-expect-error a header is text
  createClient({ baseURL: "https://a.b", headers: { "X-A": 1 } })
  // @ts-expect-error a Headers object would send nothing
  createClient({ baseURL: "https://a.b", headers: new Headers() })
  // @ts-expect-error the client's function gets no input
  createClient({ baseURL: "https://a.b", headers: (input: object) => ({ "X-A": String(input) }) })
  // @ts-expect-error the headers can't be waited for
  createClient({ baseURL: "https://a.b", headers: async () => ({ "X-A": "1" }) })
  const readonlyTags: readonly string[] = ["a"]
  endpoint("GET", "/a", { tags: () => readonlyTags })
  const both = { tags: ["a"], invalidates: ["a"] } as const
  // @ts-expect-error also when the options aren't written in place
  endpoint("POST", "/a", both)
  const listOfText = { tags: ["a"] }
  // @ts-expect-error it would read, so it isn't a save
  endpoint("POST", "/a", listOfText)
  // @ts-expect-error there is no such method
  endpoint("FETCH", "/a")

  const unknownResult = await client.fetch(getNote, { path: { id: 1, noteId: 2 } })
  same<typeof unknownResult, unknown>(true)

  const cached = client.getData(getTodo, { path: { id: 5 } })
  same<typeof cached, Todo | undefined>(true)
  client.setData(getTodo, { path: { id: 5 } }, (todo) => ({ ...todo, title: "b" }))
  // @ts-expect-error the title is missing
  client.setData(getTodo, { path: { id: 5 } }, () => ({ id: 5 }))
  // @ts-expect-error the name is wrong
  client.setData(getTodo, { path: { ID: 5 } }, (todo) => todo)
  const found = client.getData(searchByPost, { path: { kind: "a" }, body: { text: "a" } })
  same<typeof found, Todo[] | undefined>(true)
  // @ts-expect-error saves aren't cached
  client.getData(addTodo, { body: { title: "a" } })
  // @ts-expect-error saves aren't cached
  client.setData(addTodo, { body: { title: "a" } }, (todo) => todo)

  const { signal } = new AbortController()
  await client.fetch(getTodo, { path: { id: 5 } }, { signal })
  await client.fetch(addTodo, { body: { title: "a" } }, {
    signal,
    optimistic(cache, { body }) {
      same<typeof body, { title: string }>(true)
      cache.setData(listTodos, {}, (todos) => [...todos, { id: 0, ...body }])
    },
  })
  await client.fetch(getTodo, { path: { id: 5 } }, { headers: { "X-A": "1" } })
  // @ts-expect-error a call takes fixed values only
  await client.fetch(getTodo, { path: { id: 5 } }, { headers: () => ({ "X-A": "1" }) })
  const wanted = { path: { kind: "a" }, body: { text: "a" } }
  // @ts-expect-error a POST that reads has nothing to show early either
  await client.fetch(searchByPost, wanted, { optimistic: () => {} })
  // @ts-expect-error a GET has nothing to show early
  await client.fetch(getTodo, { path: { id: 5 } }, { optimistic: () => {} })
  client.invalidate(["todos", ["todos", 5]])
  // @ts-expect-error it needs a list
  client.invalidate("todos")
  // @ts-expect-error it needs a list
  client.invalidate({ tag: "todos" })
  // @ts-expect-error `clear` is for everything
  client.invalidate()
  // @ts-expect-error a date has to be text
  client.invalidate([["todos", new Date()]])
}

declare const dateSchema: Schema<string, Date>
const event = endpoint("PUT", "/event", { body: dateSchema, response: dateSchema })
export const saveEvent = (client: ReturnType<typeof createClient>) => client.fetch(event, { body: "2027-01-01" })
same<Awaited<ReturnType<typeof saveEvent>>, Date>(true)

// Other libraries describe the same shape in their own types.
declare const foreignSchema: {
  "~standard": {
    version: 1
    vendor: "other"
    validate: (value: unknown) => { value: Date } | { issues: { message: string; path?: { key: string }[] }[] }
    types?: { input: string; output: Date }
  }
}
const foreign = endpoint("PUT", "/event", { body: foreignSchema, response: foreignSchema })
export const saveForeign = (client: ReturnType<typeof createClient>) => client.fetch(foreign, { body: "2027-01-01" })
same<Awaited<ReturnType<typeof saveForeign>>, Date>(true)
// @ts-expect-error the date is text
export const wrongForeign = (client: ReturnType<typeof createClient>) => client.fetch(foreign, { body: 5 })

export const logger: Plugin = {
  name: "logger",
  async handle(request, next) {
    same<typeof request, TagfetchRequest>(true)
    const response = await next(request)
    same<typeof response, Response>(true)
    return response
  },
}

same<Pick<HttpError, "status" | "body">, { readonly status: number; readonly body: unknown }>(true)
same<ValidationError["stage"], "request" | "response">(true)
same<ValidationError["issues"], readonly Issue[]>(true)
same<Issue, { readonly path: readonly PropertyKey[]; readonly message: string }>(true)
