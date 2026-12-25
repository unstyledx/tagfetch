import { getEventListeners } from "node:events"
import { http, HttpResponse } from "msw/http"
import { delay } from "msw/utils/delay"
import { createClient, endpoint, HttpError, NetworkError, TimeoutError, type, type Plugin } from "tagfetch"
import { describe, expect, vi } from "vitest"
import { addTodo, getTodo, listTodos } from "./endpoints.js"
import { todos } from "./fixtures/todos.js"
import { baseURL } from "./handlers.js"
import { test } from "./test.js"

describe("sending", () => {
  test("returns the parsed response", async ({ client }) => {
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
    await expect(client.fetch(getTodo, { path: { id: 2 } })).resolves.toEqual(todos[1])
  })

  test("sends query values and a JSON body", async ({ client, sent }) => {
    await client.fetch(listTodos, { query: { page: 2 } })
    const added = await client.fetch(addTodo, { body: { title: "Read" } })

    expect(added).toEqual({ id: 3, title: "Read", done: false })
    expect(sent).toEqual(["GET /todos?page=2", "POST /todos"])
  })

  test("says that a body is JSON, and only when there is one", async ({ client, server }) => {
    const types: (string | null)[] = []
    server.events.on("request:start", ({ request }) => void types.push(request.headers.get("Content-Type")))
    await client.fetch(listTodos)
    await client.fetch(addTodo, { body: { title: "Read" } })
    expect(types).toEqual([null, "application/json"])
  })

  test("keeps the path of the base URL", async ({ server, sent }) => {
    server.use(http.get(`${baseURL}/v1/todos`, () => HttpResponse.json([])))
    for (const end of ["", "/", "//"]) await createClient({ baseURL: `${baseURL}/v1${end}` }).fetch(listTodos)
    expect(sent).toEqual(["GET /v1/todos", "GET /v1/todos", "GET /v1/todos"])
  })

  test("sends FormData as it is", async ({ client, server }) => {
    const upload = endpoint("POST", "/files", { body: type<FormData>(), response: type<string>() })
    server.use(
      http.post(`${baseURL}/files`, async ({ request }) =>
        HttpResponse.text(String((await request.formData()).get("name"))),
      ),
    )
    const body = new FormData()
    body.set("name", "photo")
    await expect(client.fetch(upload, { body })).resolves.toBe("photo")
  })

  test("returns text as text and an empty body as undefined", async ({ client, server }) => {
    server.use(
      http.get(`${baseURL}/text`, () => HttpResponse.text("123")),
      http.delete(`${baseURL}/todos/1`, () => new HttpResponse(null, { status: 204 })),
    )
    await expect(client.fetch(endpoint("GET", "/text"))).resolves.toBe("123")
    await expect(client.fetch(endpoint("DELETE", "/todos/1"))).resolves.toBeUndefined()
  })

  test("returns text when the answer doesn't say what it is", async () => {
    const client = createClient({ baseURL, transport: async () => new Response(new Blob(["123"])) })
    await expect(client.fetch(endpoint("GET", "/text"))).resolves.toBe("123")
  })

  test("leaves no timer and no listener behind", async ({ clock: _ }) => {
    const client = createClient({ baseURL, transport: async () => Response.json("data") })
    const { signal } = new AbortController()
    await client.fetch(addTodo, { body: { title: "Read" } }, { signal })
    expect(vi.getTimerCount()).toBe(0)
    expect(getEventListeners(signal, "abort")).toEqual([])
  })
})

describe("errors", () => {
  test("a 404 throws HttpError with the status and body", async ({ client }) => {
    const error = await client.fetch(getTodo, { path: { id: 9 } }).catch((error) => error)

    expect(error).toBeInstanceOf(HttpError)
    expect(error).toMatchObject({
      status: 404,
      body: { reason: "no such todo" },
      message: "GET /todos/:id failed with status 404.",
    })
  })

  test("a JSON type with a prefix is parsed too", async ({ client, server }) => {
    server.use(
      http.get(`${baseURL}/todos`, () =>
        new HttpResponse('{"title":"Nope"}', {
          status: 400,
          headers: { "Content-Type": "application/problem+json" },
        }),
      ),
    )
    await expect(client.fetch(listTodos)).rejects.toMatchObject({ status: 400, body: { title: "Nope" } })
  })

  test("an error page that claims to be JSON still gives an HttpError", async ({ client, server }) => {
    server.use(
      http.get(`${baseURL}/todos`, () =>
        new HttpResponse("<h1>Bad gateway</h1>", {
          status: 502,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    )
    await expect(client.fetch(listTodos)).rejects.toMatchObject({
      name: "HttpError",
      body: "<h1>Bad gateway</h1>",
    })
  })

  test("no answer throws NetworkError", async ({ client, server }) => {
    server.use(http.get(`${baseURL}/todos`, () => HttpResponse.error()))
    const error = await client.fetch(listTodos).catch((error) => error)
    expect(error).toBeInstanceOf(NetworkError)
    expect(error.message).toBe("GET /todos got no answer.")
  })

  test("a slow answer throws TimeoutError after 30 seconds", async ({ client, server, clock }) => {
    server.use(http.get(`${baseURL}/todos`, () => delay("infinite")))
    const result = client.fetch(listTodos).catch((error) => error)

    await clock.tick(29_999)
    await expect(Promise.race([result, "still waiting"])).resolves.toBe("still waiting")
    await clock.tick(1)
    const error = await result
    expect(error).toBeInstanceOf(TimeoutError)
    expect((error as Error).message).toBe("GET /todos took longer than 30000 ms.")
  })

  test("the timeout also covers a body that gets stuck", async () => {
    const client = createClient({
      baseURL,
      timeout: 20,
      transport: async () => new Response(new ReadableStream()),
    })
    await expect(client.fetch(listTodos)).rejects.toBeInstanceOf(TimeoutError)
  })

  test("an endpoint can have its own timeout, and Infinity means none", async ({ server }) => {
    server.use(http.get(`${baseURL}/report`, async () => (await delay(60), HttpResponse.json("ok"))))
    const client = createClient({ baseURL, timeout: 20 })

    await expect(client.fetch(endpoint("GET", "/report"))).rejects.toBeInstanceOf(TimeoutError)
    await expect(client.fetch(endpoint("GET", "/report", { timeout: Infinity }))).resolves.toBe("ok")
  })

  test("a call you cancel throws AbortError", async ({ client, server }) => {
    server.use(http.get(`${baseURL}/todos`, () => delay("infinite")))
    const controller = new AbortController()
    const result = client.fetch(listTodos, {}, { signal: controller.signal })
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
  })

  test("a save you cancel throws AbortError", async ({ client, server }) => {
    server.use(http.post(`${baseURL}/todos`, () => delay("infinite")))
    const controller = new AbortController()
    const result = client.fetch(addTodo, { body: { title: "x" } }, { signal: controller.signal })
    setTimeout(() => controller.abort())
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
  })

  test("a call that is cancelled before it starts sends nothing", async ({ client, sent }) => {
    const signal = AbortSignal.abort()
    await expect(client.fetch(listTodos, {}, { signal })).rejects.toMatchObject({ name: "AbortError" })
    await expect(client.fetch(addTodo, { body: { title: "x" } }, { signal })).rejects.toMatchObject({
      name: "AbortError",
    })
    expect(sent).toEqual([])
  })

  test("a call that is cancelled while a plugin works sends nothing", async ({ sent }) => {
    const controller = new AbortController()
    const slow: Plugin = {
      name: "slow",
      async handle(request, next) {
        controller.abort()
        return next(request)
      },
    }
    const client = createClient({ baseURL, plugins: [slow] })
    const saving = client.fetch(addTodo, { body: { title: "x" } }, { signal: controller.signal })
    await expect(saving).rejects.toMatchObject({ name: "AbortError" })
    expect(sent).toEqual([])
  })
})

describe("plugins", () => {
  test("run in the order of the list and can change request and response", async ({ server }) => {
    const steps: string[] = []
    const step = (name: string): Plugin => ({
      name,
      async handle(request, next) {
        steps.push(`${name} before`)
        const headers = new Headers(request.headers)
        headers.append("X-Steps", name)
        const response = await next({ ...request, headers })
        steps.push(`${name} after ${response.status}`)
        return response
      },
    })
    server.use(
      http.get(`${baseURL}/todos`, ({ request }) => HttpResponse.json(request.headers.get("X-Steps"))),
    )
    const client = createClient({ baseURL, plugins: [step("a"), step("b")] })

    await expect(client.fetch(listTodos)).resolves.toBe("a, b")
    expect(steps).toEqual(["a before", "b before", "b after 200", "a after 200"])
  })

  test("see error statuses as responses, and can send again", async ({ server }) => {
    server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status: 503 }), { once: true }))
    const again: Plugin = {
      name: "again",
      async handle(request, next) {
        const response = await next(request)
        return response.status === 503 ? next(request) : response
      },
    }
    const client = createClient({ baseURL, plugins: [again] })
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
  })
})

test("the transport can be replaced", async ({ sent }) => {
  const client = createClient({
    baseURL,
    transport: async (request) => Response.json({ sentTo: request.url }),
  })
  await expect(client.fetch(getTodo, { path: { id: 1 } })).resolves.toEqual({
    sentTo: `${baseURL}/todos/1`,
  })
  expect(sent).toEqual([])
})
