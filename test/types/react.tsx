// Never runs. See errors.ts.
import { createClient, endpoint, type } from "tagfetch"
import { TagfetchProvider, useMutation, useQuery } from "tagfetch/react"

interface Todo {
  id: number
  title: string
}

const listTodos = endpoint("GET", "/todos", { query: type<{ page?: number }>(), response: type<Todo[]>() })
const getTodo = endpoint("GET", "/todos/:id", { response: type<Todo>() })
const addTodo = endpoint("POST", "/todos", { body: type<{ title: string }>(), response: type<Todo>() })

export function Todos() {
  const todos = useQuery(listTodos, { query: { page: 1 } })
  const add = useMutation(addTodo, {
    optimistic: (cache, { body }) => cache.setData(listTodos, {}, (all) => [...all, { id: 0, ...body }]),
  })

  // @ts-expect-error the data may not be there yet
  todos.data.length
  if (todos.isLoading) return <p>Loading</p>
  if (todos.error) return <p>{todos.error.message}</p>
  return (
    <button
      disabled={add.isPending}
      onClick={async () => {
        const added: Todo = await add.mutate({ body: { title: "Buy milk" } })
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
  // @ts-expect-error the title is missing
  useMutation(addTodo).mutate({ body: {} })
  return null
}

export const app = (
  <TagfetchProvider client={createClient({ baseURL: "https://api.example.com" })}>
    <Todos />
  </TagfetchProvider>
)
