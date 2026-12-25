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
