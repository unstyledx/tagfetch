# tagfetch: guide for AI agents

This guide belongs to the installed version. Every example that names a file is run by the tests.

## Rules

- Define every endpoint once with `endpoint()`. Never write a URL in a component.
- Define endpoints at the top level of a file, not inside a component.
- Put `tags` on GET endpoints and `invalidates` on endpoints that save.
- Give each GET URL one endpoint. Two with the same URL share cached data.
- Import plugins from their own path: `tagfetch/auth-refresh` and `tagfetch/retry`. Import hooks from `tagfetch/react`.
- Path values go in `path`, query values in `query`, and the body in `body`. Never put `?` in an endpoint's URL.
- Handle `isLoading` first, then `error`. After that TypeScript knows that `data` is there.
- Call `client.clear()` on logout.
- Never log or store a token. Never log `request.headers`.
- Inside `authRefresh`'s `refresh`, use plain `fetch`. A call through the same client would wait for itself.
- Don't add 403 to `shouldRefresh`, unless the API really uses it for old tokens.
- Only add a method to `retry` when the server can safely get the same request twice.
- Functions passed to `setData` must only use their input. They can run more than once.
- These don't exist, so don't use them: `queryKey`, `enabled`, `refetch`, `isFetching`, `onSuccess`, `mutateAsync`, `client.get()`.

## Add an endpoint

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
  await client.fetch(addTodo, { body: { title } }) // refetches what is on screen with the tag "todos"
  client.invalidate({ url: "/stats" }) // the same by hand, for every page of a URL
}

export function rename(id: number, title: string) {
  client.setData(getTodo, { path: { id } }, (todo) => ({ ...todo, title })) // changes the cache only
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
    // `endpoint` is the URL as you defined it, without values. Never log `request.headers`.
    log(`${request.endpoint} ${response.status} ${Date.now() - started} ms`)
    return response
  },
})
```

## What to do instead of options you may expect

| You want | Do this |
|---|---|
| Load only when a value is known | Put `useQuery` in a child component, and render it once the value is there |
| Load again by hand | `client.invalidate({ url: "/todos" })` or `client.invalidate({ tag: "todos" })` |
| Do something after a save | `await add.mutate({ body })` inside `try` |
| Add a header | A plugin that passes `{ ...request, headers }` to `next` |
| Send cookies to another domain | A plugin that passes `{ ...request, credentials: "include" }` to `next` |

## Error messages

- `Missing path value "id" for GET /todos/:id`: pass `{ path: { id } }`, and check that the value isn't undefined.
- `... is not in allowedOrigins`: add the origin to `allowedOrigins` in `createClient`, if the app should call it.
- `useQuery and useMutation only work inside <TagfetchProvider client={client}>`: wrap the app in the provider.
