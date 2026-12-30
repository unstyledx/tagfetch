# tagfetch: guide for AI agents

This guide belongs to the installed version. Every example that names a file is run by the tests.

## Rules

- Define every endpoint once with `endpoint()`. Never write a URL in a component.
- Define endpoints at the top level of a file, not inside a component.
- Put `tags` on endpoints that read, whatever the method. Every GET needs them. Without `tags`, an endpoint saves and is never cached. Never use `tags` and `invalidates` together.
- Tags are the only key in the cache. Put everything in them that makes the answer differ: the page, the ID, a filter, the language. A forgotten one shows wrong data without an error.
- Order tags from general to specific, and give each endpoint its own: `["todos", "page", 2]` and `["todos", 5]`. Never `["todos", 2]` for a page, because that is todo 2.
- A tag is text, a number, `true`, `false` or `null`, and `5` isn't `"5"`. Never `undefined`, so give optional values a default: `query?.page ?? 1`.
- If a tag reads something outside the input, such as the language, call `client.invalidate` after it changes. Never put the current time or a random value in a tag. A component then fails with "Maximum update depth exceeded".
- `invalidates` and `client.invalidate` take a list of items. `["todos", "stats"]` reloads both groups. `[["todos", 5]]` reloads only todo 5. As a function, `invalidates` runs before the save is sent, so it can only use the input.
- Import plugins from their own path: `tagfetch/auth-refresh` and `tagfetch/retry`. Import hooks from `tagfetch/react`.
- Path values go in `path`, query values in `query`, and the body in `body`. Never put `?` in an endpoint's URL.
- To send a file, pass the `File`, `Blob` or `FormData` itself as `body`. Inside an object or a list it's sent as `{}`.
- To download a file, put `parse: "blob"` and `tags` on the endpoint, whatever the method. The data is a `Blob`. Never add `response` or `keepFor` to it.
- A file is only cached while a component shows it. For a download button use `client.fetch`, because `useMutation` doesn't take an endpoint with `tags`.
- `timeout` is 30 seconds for the whole file. Set a longer one on endpoints that send or download large files.
- Handle `isLoading` first, then `error`. After that TypeScript knows that `data` is there.
- Call `client.clear()` on logout.
- Never log or store a token. Never log `request.headers`.
- Inside `authRefresh`'s `refresh`, use plain `fetch`. A call through the same client would wait for itself.
- Don't add 403 to `shouldRefresh`, unless the API really uses it for old tokens.
- Headers on the client only go to the origin of `baseURL`. Never put a secret in a header if the API redirects to other domains, except in `Authorization`.
- Functions passed to `setData` must only use their input. They can run more than once.
- These don't exist, so don't use them: `queryKey`, `key`, `enabled`, `refetch`, `isFetching`, `onSuccess`, `mutateAsync`, `client.get()`.

## Add an endpoint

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

## Send a header that changes the answer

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

## Set up the client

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

## Read and save data in a component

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

## Show a save before the server answers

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

## Show, send and replace a file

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

## Use it outside React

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

## Check real data with a schema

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

## Write a plugin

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

## What to do instead of options you may expect

| You want | Do this |
|---|---|
| Load only when a value is known | Put `useQuery` in a child component, and render it once the value is there |
| Load again by hand | `client.invalidate(["todos"])`, or `client.invalidate([[]])` for everything |
| Do something after a save | `await add.mutate({ body })` inside `try` |
| Add a header | `headers` on the client, on the endpoint, in the third argument of `client.fetch` or in the second one of `mutate`. Never in `useQuery`. Those of a call go with its one request only, so put a header that the server always needs on the endpoint |
| Ask the server every time | `freshFor: 0` on the endpoint, and `keepFor: 0` to keep nothing either |
| Send a request on to another domain | A plugin that changes `url`, for an origin in `allowedOrigins`. The client's headers go along, so remove those that the other server shouldn't get |
| Send cookies to another domain | A plugin that passes `{ ...request, credentials: "include" }` to `next` |

## Error messages

- `Missing path value "id" for GET /todos/:id`: pass `{ path: { id } }`, and check that the value isn't undefined.
- ``GET /todos needs `tags` ``: add `tags`. They are its key in the cache.
- `... is not in allowedOrigins`: add the origin to `allowedOrigins` in `createClient`, if the app should call it.
- `useQuery and useMutation only work inside <TagfetchProvider client={client}>`: wrap the app in the provider.
