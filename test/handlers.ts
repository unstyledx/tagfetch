import { http, HttpResponse } from "msw/http"
import { todos, type Todo } from "./fixtures/todos.js"

export const baseURL = "https://api.test"

/** How the fake server answers unless a test says otherwise with `server.use(...)`. */
export const handlers = [
  http.get(`${baseURL}/todos`, () => HttpResponse.json(todos)),

  http.get(`${baseURL}/todos/:id`, ({ params }) => {
    const todo = todos.find(({ id }) => id === Number(params.id))
    return todo ? HttpResponse.json(todo) : HttpResponse.json({ reason: "no such todo" }, { status: 404 })
  }),

  http.post(`${baseURL}/todos`, async ({ request }) => {
    const { title } = (await request.json()) as { title: string }
    return HttpResponse.json({ id: 3, title, done: false }, { status: 201 })
  }),

  http.patch(`${baseURL}/todos/:id`, async ({ params, request }) => {
    const todo = todos.find(({ id }) => id === Number(params.id))
    return HttpResponse.json({ ...todo, ...((await request.json()) as Partial<Todo>) })
  }),
]
