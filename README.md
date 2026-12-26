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

After a save, the list loads again by itself, because `addTodo` invalidates `todos`.

`mutate` also returns a promise. You can ignore it and show `add.error`, or await it, and then it throws.

## Docs

The full docs are at **[leanparts.vercel.app/tagfetch](https://leanparts.vercel.app/tagfetch/)**:

- **[Overview](https://leanparts.vercel.app/tagfetch/):** what it solves, and what it doesn't do.
- **[APIs](https://leanparts.vercel.app/tagfetch/api/):** every function, hook, option and type.
- **[Recipes](https://leanparts.vercel.app/tagfetch/recipes/):** common tasks, such as refreshing a token or uploading a file.

**AI agents** find a guide for the installed version in `node_modules/tagfetch/AGENTS.md`.

## License

MIT
