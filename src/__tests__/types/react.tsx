import { createClient, endpoint, type } from "tagfetch"
import { TagfetchProvider, useMutation, useQuery } from "tagfetch/react"
import { same } from "./core.js"

type Todo = {
  id: number
  title: string
}

const listTodos = endpoint("GET", "/todos", {
  query: type<{ page?: number }>(),
  response: type<Todo[]>(),
  tags: ({ query }) => ["todos", "page", query?.page ?? 1],
})
const getTodo = endpoint("GET", "/todos/:id", { response: type<Todo>(), tags: ({ path }) => ["todos", path.id] })
const search = endpoint("POST", "/search", { body: type<string>(), response: type<Todo[]>(), tags: ["search"] })
const addTodo = endpoint("POST", "/todos", { body: type<{ title: string }>(), response: type<Todo>() })

export function Todos() {
  const todos = useQuery(listTodos, { query: { page: 1 } })
  const add = useMutation(addTodo, {
    optimistic: (cache, { body }) => {
      same<typeof body, { title: string }>(true)
      cache.setData(listTodos, {}, (all) => [...all, { id: 0, ...body }])
    },
  })

  // @ts-expect-error the data may not be there yet
  todos.data.length
  if (todos.isLoading) {
    same<typeof todos.data, undefined>(true)
    return <p>Loading</p>
  }
  if (todos.error) {
    same<typeof todos.data, Todo[] | undefined>(true)
    return <p>{todos.error.message}</p>
  }
  return (
    <button
      disabled={add.isPending}
      onClick={async () => {
        const added = await add.mutate({ body: { title: "Buy milk" } }, { headers: { "Idempotency-Key": "1" } })
        same<typeof added, Todo>(true)
        console.log(added)
      }}
    >
      {todos.data.map((todo) => todo.title)}
      {add.error?.message}
    </button>
  )
}

export function Mistakes() {
  // @ts-expect-error the path is missing
  useQuery(getTodo)
  // @ts-expect-error a save isn't something to show
  useQuery(addTodo, { body: { title: "a" } })
  // @ts-expect-error a GET doesn't save anything
  useMutation(listTodos)
  same<Exclude<ReturnType<typeof found>["data"], undefined>, Todo[]>(true)
  const found = () => useQuery(search, { body: "a" })
  // @ts-expect-error a POST with tags doesn't either
  useMutation(search)
  // @ts-expect-error components share this data, so one of them can't choose the headers
  useQuery(getTodo, { path: { id: 1 } }, { headers: { "X-A": "1" } })
  // @ts-expect-error a header is text
  useMutation(addTodo).mutate({ body: { title: "a" } }, { headers: { "X-A": 1 } })
  useMutation(addTodo).mutate({ body: { title: "a" } }, {})
  // @ts-expect-error a save on screen can't be cancelled
  useMutation(addTodo).mutate({ body: { title: "a" } }, { signal: new AbortController().signal })
  // @ts-expect-error headers belong to each call
  useMutation(addTodo, { headers: { "X-A": "1" } })
  // @ts-expect-error `optimistic` belongs to useMutation
  useMutation(addTodo).mutate({ body: { title: "a" } }, { optimistic: () => {} })
  // @ts-expect-error the title is missing
  useMutation(addTodo).mutate({ body: {} })
  return null
}

export const app = (
  <TagfetchProvider client={createClient({ baseURL: "https://api.example.com" })}>
    <Todos />
  </TagfetchProvider>
)
