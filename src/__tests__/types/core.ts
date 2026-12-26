import {
  createClient,
  endpoint,
  type,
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

const listTodos = endpoint("GET", "/todos", { query: type<{ page?: number }>(), response: type<Todo[]>() })
const getTodo = endpoint("GET", "/todos/:id", {
  response: type<Todo>(),
  tags: ({ path }) => {
    same<typeof path, { id: string | number }>(true)
    return [`todo:${path.id}`]
  },
  key: ({ path }) => {
    same<typeof path, { id: string | number }>(true)
    return ""
  },
})
const getNote = endpoint("GET", "/todos/:id/notes/:noteId")
const search = endpoint("GET", "https://search.example.com/find", { query: type<{ text: string }>() })
const addTodo = endpoint("POST", "/todos", {
  body: type<{ title: string }>(),
  response: type<Todo>(),
  invalidates: ({ body }) => [body.title],
})

export async function calls() {
  const client = createClient({
    baseURL: "https://api.example.com",
    freshFor: 0,
    keepFor: 0,
    timeout: 1,
    maxEntries: 1,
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
      retry({ methods: ["GET", "PUT"] }),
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
  endpoint("GET", "/a", { body: type<string>() })
  // @ts-expect-error a GET changes nothing, so it has nothing to invalidate
  endpoint("GET", "/a", { invalidates: ["a"] })
  // @ts-expect-error a save isn't cached, so it has no tags
  endpoint("POST", "/a", { tags: ["a"] })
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
  // @ts-expect-error a GET has nothing to show early
  await client.fetch(getTodo, { path: { id: 5 } }, { optimistic: () => {} })
  client.invalidate({ tag: "todos" })
  client.invalidate({ url: "/todos" })
  // @ts-expect-error it needs a tag or a URL
  client.invalidate({})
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
