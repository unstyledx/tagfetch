# tagfetch

A small typed fetch client with a cache, plugins, token refresh and React hooks. It has no runtime dependencies.

- **Define each endpoint once.** Its URL, types, headers, and what it reads or invalidates live in one place.
- **One rule for the cache.** An endpoint with `tags` reads, and the tags are its key in the cache. One without saves, and names the tags that load again.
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
  tags: ({ query }) => ["todos", "page", query?.page ?? 1],
})

export const getTodo = endpoint("GET", "/todos/:id", {
  response: type<Todo>(),
  tags: ({ path }) => ["todos", path.id],
})

export const addTodo = endpoint("POST", "/todos", {
  body: type<{ title: string }>(),
  response: type<Todo>(),
  invalidates: ["todos"],
})

export const updateTodo = endpoint("PATCH", "/todos/:id", {
  body: type<{ title?: string; done?: boolean }>(),
  response: type<Todo>(),
  invalidates: ({ path }) => [["todos", path.id], ["todos", "page"]],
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
  client.clear()
}
```

<!-- examples/session.ts -->
```ts
export const session = {
  accessToken: null as string | null,

  async refresh(): Promise<string | null> {
    const oldToken = session.accessToken
    // Plain fetch, because a call through the client would wait for itself.
    const response = await fetch("https://api.example.com/auth/refresh", {
      method: "POST",
      credentials: "include",
    })
    if (response.status === 401) return null
    if (!response.ok) throw new Error("The token refresh failed")
    const { accessToken } = await response.json()
    if (session.accessToken !== oldToken) return session.accessToken // logged out meanwhile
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

After a save, the list loads again by itself, because `addTodo` invalidates `todos`, and the list's tags start with it.

`mutate` also returns a promise. You can ignore it and show `add.error`, or await it, and then it throws.

## Endpoints

`endpoint(method, url, options)`

| Option | For | What it does |
|---|---|---|
| `query` | all | The shape of the query values |
| `body` | all but GET | The shape of the body. It is sent as JSON, except [files](#files) |
| `response` | all | The shape of the response |
| `tags` | reads | The key in the cache, as a list or a function of the input. A GET always needs it |
| `invalidates` | saves | Tags that load again after a success, as a list or a function of the input |
| `freshFor` | reads | Overrides the client's `freshFor` |
| `keepFor` | reads | Overrides the client's `keepFor` |
| `parse` | reads | `"blob"` gives you the response as a `Blob`. See [Files](#files) |
| `headers` | all | Headers for this endpoint, as fixed values or a function. See [Headers](#headers) |
| `timeout` | all | Overrides the client's `timeout` |

A path value is a whole piece of the URL, such as `:id` in `/todos/:id`. TypeScript reports it when one is missing. Values are encoded, so they can't change the path or the host.

### Reading and saving

`tags` decides, not the method:

- **With `tags`, an endpoint reads.** Its answer is cached, and `useQuery` takes it. This also works for a search that is sent as a POST.
- **Without `tags`, it saves.** Its answer is never cached, and `useMutation` takes it. `invalidates` is optional. As a function, it runs before the save is sent, so a mistake in it stops the save.

```ts
endpoint("POST", "/search", {
  body: type<{ text: string }>(),
  tags: ({ body }) => ["search", body.text],
})
```

### Tags are the key

Nothing else counts for the cache: not the URL, not the query and not the headers. So the tags must hold everything that makes the answer differ, from general to specific, such as `["todos", "page", 2]`.

- **A forgotten page shows wrong data.** With only `["todos"]`, page 2 gets the answer of page 1, without an error.
- **Two endpoints with the same tags share one entry.** Give each endpoint its own tags. With `["todos", 1]` for the first page, it would mix up with todo 1.
- **`5` and `"5"` are different tags.** Use the type that your code passes everywhere.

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

## Files

This component shows a photo and replaces it:

<!-- examples/Photo.tsx -->
```tsx
import { useEffect, useState } from "react"
import { endpoint, type } from "tagfetch"
import { useMutation, useQuery } from "tagfetch/react"

const getPhoto = endpoint("GET", "/photos/:id", {
  parse: "blob",
  tags: ({ path }) => ["photo", path.id],
})

const savePhoto = endpoint("PUT", "/photos/:id", {
  body: type<File>(),
  invalidates: ({ path }) => [["photo", path.id]],
})

export function Photo({ id }: { id: number }) {
  const photo = useQuery(getPhoto, { path: { id } })
  const save = useMutation(savePhoto)
  const [address, setAddress] = useState<string>()

  useEffect(() => {
    if (!photo.data) return
    const url = URL.createObjectURL(photo.data)
    setAddress(url)
    return () => URL.revokeObjectURL(url) // frees the memory
  }, [photo.data])

  if (photo.isLoading) return <p>Loading</p>
  if (photo.error) return <p>{photo.error.message}</p>

  return (
    <>
      <img src={address} alt="" />
      <input
        type="file"
        aria-label="New photo"
        disabled={save.isPending}
        onClick={({ currentTarget }) => (currentTarget.value = "")} // so that the same file can be tried again
        onChange={({ target }) => target.files?.[0] && save.mutate({ path: { id }, body: target.files[0] })}
      />
      {save.error && <p>{save.error.message}</p>}
    </>
  )
}
```

Give it a key, as in `<Photo key={id} id={id} />`, so that another photo starts without the error and address of the last one.

**Sending:** a `File`, `Blob`, `FormData` or `URLSearchParams` as the body is sent as it is, with its own `Content-Type`. Everything else is sent as JSON, so a file inside an object or a list is lost. Use `FormData` for that.

**Downloading:** with `parse: "blob"`, the endpoint gives you a `Blob`, whatever the server sends. It takes no `response` and no `keepFor`. Without `parse`, an answer is read as JSON or text, which breaks a file. An `HttpError` still has the server's message in `body`.

**A file is only cached while a component shows it.** During that time, `freshFor` counts as for other data: another component or `client.fetch` gets the same file without a new download. For a download button, use `client.fetch`, because `useMutation` doesn't take an endpoint with `tags`:

```ts
const pdf = await client.fetch(getInvoice, { path: { id: 7 } })
```

The `timeout` of 30 seconds covers the whole file, so set a longer one for large files.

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
  await client.fetch(addTodo, { body: { title } })
  client.invalidate(["stats"])
}

export function rename(id: number, title: string) {
  client.setData(getTodo, { path: { id } }, (todo) => ({ ...todo, title }))
  return client.getData(getTodo, { path: { id } })
}
```

`setData` changes the cache only and sends nothing.

`client.fetch` returns cached data while it is fresh, if the endpoint has `tags`. The third argument takes `signal`, to cancel a call, and `headers`.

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

- `client.invalidate(["todos"])` marks data as old. What is on screen loads again at once, the rest when it is used next.
- `client.clear()` empties the cache. **Call it on logout.** What is still on screen loses its data and loads again.
- `client.getData(endpoint, input)` and `client.setData(endpoint, input, update)` read and change cached data without a request.

One response counts as one entry, however large it is. For very large responses, set `keepFor: 0` on the endpoint. [Files](#files) don't need it.

`freshFor: 0` asks the server at every use. Calls at the same time still share one request, and a screen still shows the old data until the new data is there. Add `keepFor: 0` to also forget the data as soon as nothing uses it.

### What a tag reloads

`invalidates` and `client.invalidate` take the same list. Each item is looked up by itself and compared from the start of the tags, so the order of tags counts:

```ts
client.invalidate(["todos"]) // every list and every todo
client.invalidate(["todos", "stats"]) // the same, and everything that starts with "stats"
client.invalidate([["todos", 5]]) // only todo 5
client.invalidate([[]]) // everything
client.invalidate([]) // nothing
```

An empty list as an item matches all tags, because every list of tags starts with nothing. So `[[]]` marks everything as old: what is on screen loads again and stays visible until the new data is in, unlike with `client.clear()`.

### Show a save before the server answers

<!-- examples/DoneButton.tsx -->
```tsx
import { useMutation } from "tagfetch/react"
import { getTodo, listTodos, updateTodo } from "./api.js"

export function DoneButton({ id }: { id: number }) {
  const update = useMutation(updateTodo, {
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

## Headers

Set headers on the client, on an endpoint or on one call:

```ts
createClient({ baseURL, headers: () => ({ "Accept-Language": settings.language }) })
endpoint("GET", "/report", { tags: ["report"], headers: { Accept: "text/csv" } })
client.fetch(getReport, {}, { headers: { "X-Source": "menu" } })
add.mutate({ body: { title } }, { headers: { "Idempotency-Key": id } })
```

`useQuery` takes no headers, because several components can share its data.

- **The same header twice:** the call wins over the endpoint, and the endpoint over the client. Plugins run last, so they win over all three.
- **Functions:** on the client and on an endpoint, a function is read again for each call that goes to the server. A repeat, by `retry` or after a token refresh, sends the same values. An endpoint's function gets the input, like `tags`. A call takes fixed values.
- **When data loads again:** the headers of a `client.fetch` call go with the one request that it starts. The cache doesn't keep them. They aren't sent if the cache has the answer, or if the call joins a request that is already on its way. If the server always needs a header, put it on the endpoint.
- **`Content-Type`:** tagfetch sets it for you. Don't set it on the client, because that breaks file uploads.
- **Other domains:** the client's headers only go to the origin of your `baseURL`. Headers of an endpoint or a call go wherever that request goes. **Take care with a plugin that changes the address:** if it sends a request on to another domain in `allowedOrigins`, the client's headers go along. If that server shouldn't get them, remove them in the plugin.
- **Redirects:** fetch follows them and sends your headers along, also to another domain. It only drops `Authorization` there. Don't put a secret in another header if your API redirects to addresses you don't control.

Headers don't count for the cache. If a header of the client or an endpoint changes the answer, add its value to the tags:

<!-- examples/language.ts -->
```ts
import { createClient, endpoint, type } from "tagfetch"

const settings = { language: "en" }

export const client = createClient({
  baseURL: "https://api.example.com",
  headers: () => ({ "Accept-Language": settings.language }),
})

export const getHelp = endpoint("GET", "/help", {
  response: type<string>(),
  tags: () => ["help", settings.language],
})

export function setLanguage(language: string) {
  settings.language = language
  client.invalidate(["help"]) // components on screen read their tags again and load the new language
}
```

React doesn't notice a change of `settings.language` by itself. `client.invalidate` tells it: a component on screen reads its tags again and loads the data for the new ones. The English text stays in the cache under its own tags.

A header on one call can't be in the tags. On an endpoint that reads, only use it for something that leaves the answer the same.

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
    // `endpoint` holds no values and no token, unlike `url` and `headers`.
    log(`${request.endpoint} ${response.status} ${Date.now() - started} ms`)
    return response
  },
})
```

Don't change `request`. Pass a copy to `next`. It can hold any option of fetch, such as `credentials`. To retry, call `next` again. A plugin sees a 4xx or 5xx as a normal response. If it reads the body, it has to read `response.clone()`.

### `retry()`

```ts
retry({ times: 3 })
```

It repeats endpoints that read, so those with `tags`, and never a save. If your own plugin calls `retry().handle`, pass on the `next` that it got. By default it tries twice more, after about 1 and 2 seconds, on network errors, 429 and 5xx. It follows the server's `Retry-After`, however long that is. A server on another domain has to list that header in `Access-Control-Expose-Headers`, or the browser hides it. Timeouts and other errors are not tried again.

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

export const oneRefreshForAllTabs = authRefresh({
  getToken,
  refresh: () => {
    const oldToken = getToken()
    return navigator.locks.request("token-refresh", async () => {
      const token = getToken()
      if (token !== oldToken) return token // another tab was faster

      const response = await fetch("https://api.example.com/auth/refresh", {
        method: "POST",
        credentials: "include",
      })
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
