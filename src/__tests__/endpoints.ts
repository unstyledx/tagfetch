import { endpoint, type } from "tagfetch"
import type { Todo } from "./fixtures/todos.js"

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
  body: type<Partial<Omit<Todo, "id">>>(),
  response: type<Todo>(),
  invalidates: ({ path }) => [["todos", path.id], ["todos", "page"]],
})
