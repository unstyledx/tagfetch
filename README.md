# tagfetch

A small typed fetch client with a cache, plugins, token refresh and React hooks. It has no runtime dependencies.

- **Define each endpoint once.** Its URL, types, tags and what it invalidates live in one place.
- **Saves refresh the right data.** A save names tags, and everything with those tags loads again.
- **Works without React too.** Every call is a promise.
- **You only ship what you import.** Token refresh, retry and the hooks each have their own import.

## Install

```sh
npm install tagfetch
```

It needs React 18 or 19 for the hooks, Node 22 or later, TypeScript 5.5 or later if you use TypeScript, and browsers from about 2023 on. It comes as ES modules only.

## Quick start

**1. Define your endpoints**

<!-- examples/api.ts -->
```ts
import { endpoint, type } from "tagfetch"

export type Todo = { id: number; title: string; done: boolean }

export const listTodos = endpoint("GET", "/todos", {
  query: type<{ page?: number }>(),
  response: type<Todo[]>(),
  tags: ["todos"],
})

export const getTodo = endpoint("GET", "/todos/:id", {
  response: type<Todo>(),
  tags: ({ path }) => ["todos", `todo:${path.id}`],
})

export const addTodo = endpoint("POST", "/todos", {
  body: type<{ title: string }>(),
  response: type<Todo>(),
  invalidates: ["todos"],
})

export const updateTodo = endpoint("PATCH", "/todos/:id", {
  body: type<{ title?: string; done?: boolean }>(),
  response: type<Todo>(),
  invalidates: ["todos"],
})
```

**2. Create the client**

<!-- examples/client.ts -->
```ts
import { createClient } from "tagfetch"
import { authRefresh } from "tagfetch/auth-refresh"
import { retry } from "tagfetch/retry"
import { session } from "./session.js"

export const client = createClient({
  baseURL: "https://api.example.com",
  plugins: [
    authRefresh({
      getToken: () => session.accessToken,
      refresh: session.refresh,
      onExpired: logOut,
    }),
    retry(),
  ],
})

export function logOut() {
  session.accessToken = null
  client.clear() // the next user must not see this user's data
  // Go to the login page here.
}
```

<!-- examples/session.ts -->
```ts
// Your app owns the token. tagfetch only asks for it.
export const session = {
  accessToken: null as string | null,

  async refresh(): Promise<string | null> {
    // Plain fetch, never the client: a call through the client would wait for itself.
    const response = await fetch("https://api.example.com/auth/refresh", {
      method: "POST",
      credentials: "include",
    })
    if (response.status === 401) return null // the session is over
    if (!response.ok) throw new Error("The token refresh failed") // not over, so try again later
    const { accessToken } = await response.json()
    session.accessToken = accessToken
    return accessToken
  },
}
```

**3. Give it to the hooks**

<!-- examples/App.tsx -->
```tsx
import { TagfetchProvider } from "tagfetch/react"
import { client } from "./client.js"
import { Todos } from "./Todos.js"

export function App() {
  return (
    <TagfetchProvider client={client}>
      <Todos />
    </TagfetchProvider>
  )
}
```

**4. Read and save**

<!-- examples/Todos.tsx -->
```tsx
import { useMutation, useQuery } from "tagfetch/react"
import { addTodo, listTodos } from "./api.js"

export function Todos() {
  const todos = useQuery(listTodos, { query: { page: 1 } })
  const add = useMutation(addTodo)

  if (todos.isLoading) return <p>Loading</p>
  if (todos.error) return <p>{todos.error.message}</p>

  return (
    <>
      {todos.data.map((todo) => (
        <p key={todo.id}>{todo.title}</p>
      ))}
      <button disabled={add.isPending} onClick={() => add.mutate({ body: { title: "Buy milk" } })}>
        Add
      </button>
      {add.error && <p>{add.error.message}</p>}
    </>
  )
}
```

After a save, the list loads again by itself, because `addTodo` invalidates `todos`.

`mutate` also returns a promise. You can ignore it and show `add.error`, or await it, and then it throws.

## Endpoints

`endpoint(method, url, options)`

| Option | For | What it does |
|---|---|---|
| `query` | all | The shape of the query values |
| `body` | saves | The shape of the body. It is sent as JSON, except `FormData` |
| `response` | all | The shape of the response |
| `tags` | GET | Labels for the cached data, as a list or a function of the input |
| `invalidates` | saves | Tags that load again after a success, as a list or a function of the input |
| `freshFor` | GET | Overrides the client's `freshFor` |
| `keepFor` | GET | Overrides the client's `keepFor` |
| `timeout` | all | Overrides the client's `timeout` |
| `key` | GET | Extra text for the cache key |

A path value is a whole piece of the URL, such as `:id` in `/todos/:id`. TypeScript reports it when one is missing. Values are encoded, so they can't change the path or the host.

Give each GET URL one endpoint. Two GET endpoints with the same URL share one cache entry, unless their `key` differs.

## Checking data

`type<Todo>()` only tells TypeScript the shape. To check real data, pass a schema from any library that supports [Standard Schema](https://standardschema.dev), such as Zod, Valibot or ArkType.

<!-- examples/checked.ts -->
```ts
import { endpoint, ValidationError } from "tagfetch"
import { z } from "zod"
import { client } from "./client.js"

const Todo = z.object({ id: z.number(), title: z.string(), done: z.boolean() })

const addCheckedTodo = endpoint("POST", "/todos", {
  body: z.object({ title: z.string().min(1) }),
  response: Todo,
  invalidates: ["todos"],
})

export async function add(title: string) {
  try {
    return await client.fetch(addCheckedTodo, { body: { title } })
  } catch (error) {
    if (error instanceof ValidationError && error.stage === "request") {
      return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    }
    throw error
  }
}
```

A wrong body, query or path value is never sent. A wrong response throws and is never cached.

## Outside React

<!-- examples/outside-react.ts -->
```ts
import { HttpError } from "tagfetch"
import { addTodo, getTodo } from "./api.js"
import { client } from "./client.js"

export async function titleOf(id: number) {
  try {
    const todo = await client.fetch(getTodo, { path: { id } })
    return todo.title
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return "Not found"
    throw error
  }
}

export async function addAndRefresh(title: string) {
  await client.fetch(addTodo, { body: { title } }) // refetches what is on screen with the tag "todos"
  client.invalidate({ url: "/stats" }) // the same by hand, for every page of a URL
}

export function rename(id: number, title: string) {
  client.setData(getTodo, { path: { id } }, (todo) => ({ ...todo, title })) // changes the cache only
  return client.getData(getTodo, { path: { id } })
}
```

`client.fetch` returns cached data for a GET while it is fresh. Pass `{ signal }` as the third argument to cancel a call.

## Errors

| Error | When | Fields |
|---|---|---|
| `HttpError` | The server answered 4xx or 5xx | `status`, `body` |
| `NetworkError` | There was no answer | |
| `TimeoutError` | It took longer than `timeout` | |
| `ValidationError` | The data didn't fit its schema, or a path or query value can't be used | `stage`, `issues` |

A call you cancel throws the standard `AbortError`. No error from tagfetch holds the token or the request headers. For that reason a `NetworkError` doesn't include the original error. Your browser's network tab shows the details.

## The cache

| Client option | Default | Meaning |
|---|---|---|
| `freshFor` | 30 seconds | Data is used without a new request. After that, the next use shows it and loads it again in the background |
| `keepFor` | 5 minutes | How long unused data stays |
| `maxEntries` | 500 | How many responses are kept. The one used longest ago goes first. Data on screen or loading always stays |
| `timeout` | 30 seconds | How long one try may take |

- `client.invalidate({ tag: "todos" })` marks data as old. What is on screen loads again at once.
- `client.invalidate({ url: "/todos" })` does the same for every page of a URL.
- `client.clear()` empties the cache. **Call it on logout.** What is still on screen loses its data and loads again.
- `client.getData(endpoint, input)` and `client.setData(endpoint, input, update)` read and change cached data without a request.

One response counts as one entry, however large it is. For very large responses, set `keepFor: 0` on the endpoint.

### Show a save before the server answers

<!-- examples/DoneButton.tsx -->
```tsx
import { useMutation } from "tagfetch/react"
import { getTodo, listTodos, updateTodo } from "./api.js"

export function DoneButton({ id }: { id: number }) {
  const update = useMutation(updateTodo, {
    // Shown at once, and undone if the save fails.
    optimistic: (cache, { path, body }) => {
      cache.setData(getTodo, { path }, (todo) => ({ ...todo, ...body }))
      cache.setData(listTodos, { query: { page: 1 } }, (todos) =>
        todos.map((todo) => (todo.id === path.id ? { ...todo, ...body } : todo)),
      )
    },
  })

  return <button onClick={() => update.mutate({ path: { id }, body: { done: true } })}>Done</button>
}
```

If the save fails, tagfetch puts the old data back and loads it again. `client.fetch` takes the same `optimistic` option as its third argument. The functions you pass to `setData` can run more than once, so they must only use their input. Each page of a list needs its own `setData`.

### Headers that change the response

Headers aren't part of the cache key. If one changes the response, add it to `key`:

<!-- examples/language.ts -->
```ts
import { createClient, endpoint, type } from "tagfetch"

export const settings = { language: "en" }

export const client = createClient({
  baseURL: "https://api.example.com",
  plugins: [
    {
      name: "language",
      handle(request, next) {
        const headers = new Headers(request.headers)
        headers.set("Accept-Language", settings.language)
        return next({ ...request, headers, credentials: "include" }) // any fetch option works here
      },
    },
  ],
})

export const getHelp = endpoint("GET", "/help", {
  response: type<string>(),
  key: () => settings.language, // the URL is the same, so the key has to tell the languages apart
})
```

## Plugins

A plugin has a name and a function that wraps the request. Plugins run in the order of the list. Data that comes from the cache skips them.

<!-- examples/logger.ts -->
```ts
import type { Plugin } from "tagfetch"

export const logger = (log: (line: string) => void = console.log): Plugin => ({
  name: "logger",
  async handle(request, next) {
    const started = Date.now()
    const response = await next(request)
    // `endpoint` is the URL as you defined it, without values. Never log `request.headers`.
    log(`${request.endpoint} ${response.status} ${Date.now() - started} ms`)
    return response
  },
})
```

Don't change `request`. Pass a copy to `next`, and call `next` again to send it again. A plugin sees a 4xx or 5xx as a normal response. If it reads the body, it has to read `response.clone()`.

### `retry()`

```ts
retry({ times: 3, methods: ["GET", "PUT"] }) // only add methods that are safe to repeat
```

By default it tries a GET twice more, after about 1 and 2 seconds, on network errors, 429 and 5xx. It follows the server's `Retry-After`, however long that is. A server on another domain has to list that header in `Access-Control-Expose-Headers`, or the browser hides it. Timeouts and other errors are not tried again.

### `authRefresh()`

It adds the token to requests for your `baseURL`. On a 401 it calls your `refresh` once, also when many requests fail together, and sends them again.

- `getToken` returns the current token, or `null` when nobody is logged in.
- `refresh` gets a new token, saves it and returns it. Return `null` when the session is over. If it throws, the waiting calls throw the same error and the session goes on. It gives up after 30 seconds.
- `onExpired` runs once when the session is over.
- `headers` replaces the default `Authorization: Bearer <token>`:

  ```ts
  headers: (token) => ({ "X-Auth-Token": token })
  ```

  With your own `headers`, a redirect fails the request. fetch would send your header along to the new address.
- `shouldRefresh` replaces the default check for status 401. It can read the body:

  ```ts
  shouldRefresh: async (response) => {
    if (response.status !== 400) return false
    const body = await response.json()
    return body.code === "TOKEN_EXPIRED"
  }
  ```

  Be careful with 403. It usually means "you're not allowed", not "your token is old". If you add it, every page a user may not see starts a refresh.

**Two browser tabs** each do their own refresh. If your server accepts each refresh token only once, let one tab at a time refresh:

<!-- examples/two-tabs.ts -->
```ts
import { authRefresh } from "tagfetch/auth-refresh"

const getToken = () => localStorage.getItem("token")

/** For servers that accept each refresh token only once: only one tab at a time refreshes. */
export const oneRefreshForAllTabs = authRefresh({
  getToken,
  refresh: () => {
    const oldToken = getToken()
    return navigator.locks.request("token-refresh", async () => {
      const token = getToken()
      if (token !== oldToken) return token // another tab was faster

      const response = await fetch("https://api.example.com/auth/refresh", { method: "POST" })
      if (response.status === 401) return null
      if (!response.ok) throw new Error("The token refresh failed")
      const { accessToken } = await response.json()
      localStorage.setItem("token", accessToken)
      return accessToken as string
    })
  },
})
```

`localStorage` is only an example here. Any script on your page can read it, so follow what your security rules say about storing tokens.

## Other domains

Endpoints can use a full URL, but only for origins that you allow. `authRefresh` never sends the token there.

```ts
createClient({ baseURL: "https://api.example.com", allowedOrigins: ["https://files.example.com"] })
```

## Another way to send requests

`transport` replaces fetch. It gets the request and must return a `Response` for every status.

```ts
createClient({ baseURL, transport: (request) => myFetch(request.url, request) })
```

## Not in version 1

Infinite scroll, server rendering, saving the cache to disk, refetching on window focus, Suspense and devtools. React Native may work, but it isn't tested.

## License

MIT
