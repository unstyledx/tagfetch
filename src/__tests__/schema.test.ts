import { http, HttpResponse } from "msw/http"
import { endpoint, type, ValidationError, type Schema } from "tagfetch"
import { expect } from "vitest"
import { z } from "zod"
import { todos } from "./fixtures/todos.js"
import { baseURL } from "./handlers.js"
import { test } from "./test.js"

const Todo = z.object({ id: z.number(), title: z.string(), done: z.boolean() })

const getTodo = endpoint("GET", "/todos/:id", { response: Todo, tags: ["todo"] })
const addTodo = endpoint("POST", "/todos", {
  body: z.object({ title: z.string().min(1) }),
  response: Todo,
})

test("a wrong body stops the request", async ({ client, sent }) => {
  const error = await client.fetch(addTodo, { body: { title: "" } }).catch((error: ValidationError) => error)

  expect(error).toBeInstanceOf(ValidationError)
  expect(error).toMatchObject({ stage: "request", issues: [{ path: ["title"] }] })
  expect((error as ValidationError).message).toMatch(/^The body of POST \/todos is not valid\. title: /)
  expect(sent).toEqual([])
})

test("a wrong query stops the request", async ({ client, sent }) => {
  const list = endpoint("GET", "/todos", { query: z.object({ page: z.number() }), tags: ["todos"] })
  const error = await client.fetch(list, { query: { page: "1" as never } }).catch((error: ValidationError) => error)

  expect(error).toMatchObject({ name: "ValidationError", stage: "request", issues: [{ path: ["page"] }] })
  expect((error as ValidationError).message).toMatch(/^The query of GET \/todos is not valid\. page: /)
  expect(sent).toEqual([])
})

test("a wrong response throws and names the endpoint and field", async ({ client, server }) => {
  server.use(http.get(`${baseURL}/todos/1`, () => HttpResponse.json({ id: "1", title: "a", done: true })))
  const error = await client.fetch(getTodo, { path: { id: 1 } }).catch((error: ValidationError) => error)

  expect(error).toBeInstanceOf(ValidationError)
  expect(error).toMatchObject({ stage: "response", issues: [{ path: ["id"] }] })
  expect((error as ValidationError).message).toMatch(/GET \/todos\/:id.*id: /)
})

test("without a response schema, the parsed JSON comes back", async ({ client }) => {
  const plain = endpoint("GET", "/todos", { tags: ["todos"] })
  await expect(client.fetch(plain)).resolves.toEqual(todos)
})

test("type<T>() doesn't check the response", async ({ client, server }) => {
  server.use(http.get(`${baseURL}/todos/1`, () => HttpResponse.json({ wrong: true })))
  const typed = endpoint("GET", "/todos/:id", { response: type<z.infer<typeof Todo>>(), tags: ["todo"] })
  await expect(client.fetch(typed, { path: { id: 1 } })).resolves.toEqual({ wrong: true })
})

test("broken JSON throws ValidationError", async ({ client, server }) => {
  server.use(
    http.get(`${baseURL}/todos/1`, () =>
      new HttpResponse('{"id": 1', { headers: { "Content-Type": "application/json" } }),
    ),
  )
  await expect(client.fetch(getTodo, { path: { id: 1 } })).rejects.toMatchObject({
    name: "ValidationError",
    stage: "response",
    message: "The response is not valid JSON (GET /todos/:id).",
    issues: [{ path: [], message: "The response is not valid JSON" }],
  })
})

test("the caller gets what the schema returns, and the server gets it too", async ({ client, sent }) => {
  const list = endpoint("GET", "/todos", {
    query: z.object({ page: z.number().default(1) }),
    response: z.array(Todo).transform((todos) => todos.length),
    tags: ["todos"],
  })
  await expect(client.fetch(list, { query: {} })).resolves.toBe(2)
  expect(sent).toEqual(["GET /todos?page=1"])
})

test("a query without required values can be left out", async ({ client, sent }) => {
  const list = endpoint("GET", "/todos", { query: z.object({ page: z.number().optional() }), tags: ["todos"] })
  await client.fetch(list)
  expect(sent).toEqual(["GET /todos"])
})

test("works with any library that follows Standard Schema, also when it checks later", async ({ client, sent }) => {
  const never: Schema<string> = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: async () => ({ issues: [{ message: "wrong", path: [{ key: "a" }, 0] }, { message: "too long" }] }),
    },
  }
  const save = endpoint("PUT", "/anything", { body: never })
  await expect(client.fetch(save, { body: "x" })).rejects.toMatchObject({
    issues: [
      { path: ["a", 0], message: "wrong" },
      { path: [], message: "too long" },
    ],
    message: "The body of PUT /anything is not valid. a.0: wrong; too long",
  })
  expect(sent).toEqual([])
})

test("type<T>() follows Standard Schema too, so other libraries can use it", () => {
  const { version, vendor, validate } = type<string>()["~standard"]
  expect({ version, vendor, result: validate("x") }).toEqual({ version: 1, vendor: "tagfetch", result: { value: "x" } })
})
