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
